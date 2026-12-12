package ru.itmomegabattle.megabot.compatibility;

import java.net.URI;
import java.net.http.HttpClient;
import java.nio.file.Path;
import java.time.Clock;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.util.function.Supplier;
import org.springframework.http.HttpStatus;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import ru.itmomegabattle.megabot.availability.AvailabilityService;
import ru.itmomegabattle.megabot.common.ApiException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

@Component
@EnableScheduling
@ConditionalOnProperty(name = "megabot.sheets.availability-export-enabled", havingValue = "true")
class GoogleSheetsAvailabilityExport {
	private static final String TYPE = "availability_export";
	private final GoogleSheetsAvailabilityJobs jobs;
	private final AvailabilityService availability;
	private final JdbcClient jdbc;
	private final ObjectMapper json;
	private final Clock clock;
	private final GoogleSheetsReader sheets;
	private final Supplier<String> token;
	private final String spreadsheet;
	private final String title;
	private final int sheetId;
	private final String range;

	@Autowired
	GoogleSheetsAvailabilityExport(GoogleSheetsAvailabilityJobs jobs, AvailabilityService availability, JdbcClient jdbc,
			ObjectMapper json, Clock clock,
			@Value("${GOOGLE_SERVICE_ACCOUNT_FILE:}") String credentials,
			@Value("${GOOGLE_SHEETS_SPREADSHEET_ID:}") String spreadsheet,
			@Value("${GOOGLE_SHEETS_PRIMARY_SHEET_TITLE:ОСНОВА}") String title,
			@Value("${GOOGLE_SHEETS_PRIMARY_SHEET_ID:-1}") int sheetId,
			@Value("${GOOGLE_SHEETS_SCAN_RANGE:A1:ZZ200}") String range) {
		this(jobs, availability, jdbc, json, clock, client(), credentials, spreadsheet, title, sheetId, range);
	}

	private GoogleSheetsAvailabilityExport(GoogleSheetsAvailabilityJobs jobs, AvailabilityService availability,
			JdbcClient jdbc, ObjectMapper json, Clock clock, HttpClient http, String credentials,
			String spreadsheet, String title, int sheetId, String range) {
		this(jobs, availability, jdbc, json, clock,
				new GoogleSheetsReader(http, URI.create("https://sheets.googleapis.com/v4/spreadsheets/"), json),
				new GoogleServiceAccountToken(http, json, Path.of(credentials), clock,
						"https://www.googleapis.com/auth/spreadsheets")::get, spreadsheet, title, sheetId, range);
		if (credentials.isBlank()) throw new IllegalArgumentException("missing_sheets_export_credentials");
	}

	GoogleSheetsAvailabilityExport(GoogleSheetsAvailabilityJobs jobs, AvailabilityService availability, JdbcClient jdbc,
			ObjectMapper json, Clock clock, GoogleSheetsReader sheets, Supplier<String> token,
			String spreadsheet, String title, int sheetId, String range) {
		if (spreadsheet.isBlank() || title.isBlank() || sheetId < 0) {
			throw new IllegalArgumentException("missing_sheets_export_settings");
		}
		this.jobs = jobs;
		this.availability = availability;
		this.jdbc = jdbc;
		this.json = json;
		this.clock = clock;
		this.sheets = sheets;
		this.token = token;
		this.spreadsheet = spreadsheet;
		this.title = title;
		this.sheetId = sheetId;
		this.range = range;
	}

	private static HttpClient client() {
		return HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
	}

	@Scheduled(fixedDelay = 1000)
	void poll() {
		jobs.claim(TYPE).ifPresent(lease -> {
			try {
				jobs.apply(lease, TYPE, () -> exportWeek(lease));
			} catch (ApiException conflict) {
				jobs.conflict(lease);
			} catch (RuntimeException failure) {
				jobs.retry(lease);
			}
		});
	}

	private void exportWeek(GoogleSheetsAvailabilityJobs.Lease lease) {
		var event = json.readTree(lease.payload());
		var user = event.path("userId").asText();
		var week = LocalDate.parse(event.path("weekStart").asText());
		var telegram = jdbc.sql("""
				select telegram_id from users where id=:id and active and role in ('admin','organizer')
				and telegram_id is not null
				""").param("id", user).query(Long.class).optional();
		var days = availability.readSheetsDays(user);
		if (telegram.isEmpty() || !days.containsKey(week)) return;
		var accessToken = token.get();
		var grid = sheets.read(spreadsheet, title, sheetId, range, accessToken);
		var monday = LocalDate.now(clock.withZone(ZoneId.of("Europe/Moscow")))
				.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
		var layout = new GoogleSheetsAvailabilityGrid(grid.formatted(), monday);
		var rows = grid.telegramIds().entrySet().stream()
				.filter(entry -> entry.getValue().equals(telegram.get()) && entry.getKey() >= layout.firstDataRow()).toList();
		if (rows.size() != 1) throw new IllegalStateException("sheets_export_row_not_unique");
		var cells = layout.exportSlots(days.entrySet().stream()
				.filter(day -> !day.getKey().isBefore(week) && day.getKey().isBefore(week.plusWeeks(1)))
				.collect(java.util.stream.Collectors.toMap(java.util.Map.Entry::getKey, java.util.Map.Entry::getValue)), json);
		int row = rows.getFirst().getKey();
		cells.forEach((column, target) -> checkCell(grid, row, column, target));
		if (!cells.isEmpty()) sheets.writeRow(spreadsheet, sheetId, row, cells, accessToken);
	}

	private void checkCell(GoogleSheetsAvailabilityImport.Grid grid, int row, int column,
			GoogleSheetsReader.SlotCell target) {
		var current = grid.raw().path(row).path(column);
		boolean selected = GoogleSheetsAvailabilityGrid.selected(current);
		var note = grid.notes().path(row).path(column).asText();
		if (note.isEmpty()) {
			if (!current.asText().isBlank() && selected != target.selected()) throw conflict();
			return;
		}
		try {
			var previous = json.readTree(note);
			var next = json.readTree(target.note());
			if (previous == null || !previous.path("date").equals(next.path("date"))
					|| !previous.path("minute").equals(next.path("minute"))
					|| !previous.path("selected").isBoolean()
					|| (previous.path("selected").asBoolean() != selected && selected != target.selected())) {
				throw conflict();
			}
		} catch (JacksonException invalid) {
			throw conflict();
		}
	}

	private static ApiException conflict() {
		return new ApiException(HttpStatus.CONFLICT, "stale_version", "Ячейку изменили после последнего экспорта.");
	}
}
