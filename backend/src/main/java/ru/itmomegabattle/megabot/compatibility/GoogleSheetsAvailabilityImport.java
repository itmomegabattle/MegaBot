package ru.itmomegabattle.megabot.compatibility;

import java.time.Clock;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import ru.itmomegabattle.megabot.availability.AvailabilityService;
import ru.itmomegabattle.megabot.common.ApiException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ArrayNode;

@Service
class GoogleSheetsAvailabilityImport {
	private static final ZoneId MOSCOW = ZoneId.of("Europe/Moscow");
	private final GoogleSheetsAvailabilityJobs jobs;
	private final AvailabilityService availability;
	private final JdbcClient jdbc;
	private final ObjectMapper json;
	private final Clock clock;

	GoogleSheetsAvailabilityImport(GoogleSheetsAvailabilityJobs jobs, AvailabilityService availability,
			JdbcClient jdbc, ObjectMapper json, Clock clock) {
		this.jobs = jobs;
		this.availability = availability;
		this.jdbc = jdbc;
		this.json = json;
		this.clock = clock;
	}

	boolean processOne(Function<JsonNode, Grid> readSheet) {
		var claimed = jobs.claim();
		if (claimed.isEmpty()) return false;
		var lease = claimed.get();
		try {
			var event = json.readTree(lease.payload());
			var monday = monday();
			long telegramId = event.path("telegramId").asLong();
			if (telegramId <= 0) throw conflict("В правке нет идентификатора участника.");
			var user = jdbc.sql("""
					select id from users where active and role in ('admin','organizer') and telegram_id=:telegramId
					""").param("telegramId", telegramId).query(String.class).optional()
					.orElseThrow(() -> conflict("Участник правки недоступен."));
			var versions = jdbc.sql("""
					select week_start,case when updated_at > :queuedAt then -1 else version end as version
					from availability_weeks where user_id=:user and week_start>=:week and week_start<:last
					""").param("user", user).param("week", monday).param("last", monday.plusWeeks(5))
					.param("queuedAt", lease.queuedAt())
					.query((row, index) -> Map.entry(row.getObject(1, LocalDate.class), row.getLong(2)))
					.list().stream().collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue));
			var patch = patch(readSheet.apply(event), event, monday, telegramId);
			long version = versions.getOrDefault(patch.week(), 0L);
			checkExportBaseline(event.path("baselineNote"), patch.slot(), version);
			if (!monday.equals(monday())) {
				jobs.retry(lease);
				return true;
			}
			jobs.apply(lease, () -> availability.applySheetsWeek(
					user, patch.week(), version,
					patch.days(), patch.baseline()));
		} catch (ApiException rejected) {
			if ("stale_version".equals(rejected.code()) || "invalid_week".equals(rejected.code())) jobs.conflict(lease);
			else jobs.retry(lease);
		} catch (RuntimeException failed) {
			jobs.retry(lease);
		}
		return true;
	}

	private LocalDate monday() {
		return LocalDate.now(clock.withZone(MOSCOW)).with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
	}

	private void checkExportBaseline(JsonNode note, GoogleSheetsAvailabilityGrid.Column slot, long version) {
		if (!note.isMissingNode() && !note.isString()) throw conflict("Исходная версия ячейки недействительна.");
		if (note.asText().isEmpty()) return;
		try {
			var baseline = json.readTree(note.asText());
			if (baseline == null || !baseline.isObject() || version < 0
					|| !slot.date().toString().equals(baseline.path("date").asText())
					|| !baseline.path("minute").isIntegralNumber() || !baseline.path("minute").canConvertToInt()
					|| baseline.path("minute").asInt() != slot.minute()
					|| !Long.toString(version).equals(baseline.path("weekVersion").asText())) {
				throw conflict("Исходная версия ячейки устарела.");
			}
		} catch (JacksonException invalid) {
			throw conflict("Исходная версия ячейки недействительна.");
		}
	}

	private static Patch patch(Grid grid, JsonNode event, LocalDate monday, long telegramId) {
		var layout = new GoogleSheetsAvailabilityGrid(grid.formatted(), monday);
		var slot = layout.slotAt(event.path("column").asInt() - 1);
		if (slot == null || !event.has("oldValue") || !event.has("value")
				|| event.path("rows").asInt(1) != 1 || event.path("columns").asInt(1) != 1
				|| event.path("resetDay").asBoolean()) {
			throw conflict("Для диапазона нет исходных значений.");
		}
		var rows = grid.telegramIds().entrySet().stream()
				.filter(entry -> entry.getValue() == telegramId && entry.getKey() >= layout.firstDataRow()).toList();
		if (rows.size() != 1) throw conflict("Участник не найден однозначно в таблице.");
		int row = rows.getFirst().getKey();
		if (!(grid.raw().path(row) instanceof ArrayNode rowCells) || slot.index() >= rowCells.size()
				|| GoogleSheetsAvailabilityGrid.selected(rowCells.path(slot.index()))
				!= GoogleSheetsAvailabilityGrid.selected(event.path("value"))) {
			throw conflict("Ячейка уже изменена.");
		}
		var prior = rowCells.deepCopy();
		prior.set(slot.index(), event.path("oldValue"));
		var date = slot.date();
		var week = date.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
		return new Patch(week, slot, Map.of(date, layout.coveredDays(rowCells).get(date)),
				Map.of(date, layout.coveredDays(prior).get(date)));
	}

	private static ApiException conflict(String message) {
		return new ApiException(HttpStatus.CONFLICT, "stale_version", message);
	}

	record Grid(JsonNode formatted, JsonNode raw, Map<Integer, Long> telegramIds, JsonNode notes) {}
	private record Patch(LocalDate week, GoogleSheetsAvailabilityGrid.Column slot, Map<LocalDate, List<Integer>> days,
			Map<LocalDate, List<Integer>> baseline) {}
}
