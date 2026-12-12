package ru.itmomegabattle.megabot.compatibility;

import java.net.URI;
import java.net.http.HttpClient;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
@EnableScheduling
@ConditionalOnProperty(name = "megabot.sheets.availability-import-enabled", havingValue = "true")
class GoogleSheetsAvailabilityWorker {
	private final GoogleSheetsAvailabilityImport importer;
	private final GoogleSheetsReader reader;
	private final GoogleServiceAccountToken token;
	private final String spreadsheet;
	private final String title;
	private final Integer sheetId;
	private final String range;

	GoogleSheetsAvailabilityWorker(GoogleSheetsAvailabilityImport importer, ObjectMapper json, Clock clock,
			@Value("${GOOGLE_SERVICE_ACCOUNT_FILE:}") String credentials,
			@Value("${GOOGLE_SHEETS_SPREADSHEET_ID:}") String spreadsheet,
			@Value("${GOOGLE_SHEETS_PRIMARY_SHEET_TITLE:ОСНОВА}") String title,
			@Value("${GOOGLE_SHEETS_PRIMARY_SHEET_ID:}") String sheetId,
			@Value("${GOOGLE_SHEETS_SCAN_RANGE:A1:ZZ200}") String range) {
		if (credentials.isBlank() || spreadsheet.isBlank() || title.isBlank()) {
			throw new IllegalArgumentException("missing_sheets_import_settings");
		}
		this.importer = importer;
		this.spreadsheet = spreadsheet.strip();
		this.title = title.strip();
		this.sheetId = sheetId.isBlank() ? null : Integer.valueOf(sheetId.strip());
		this.range = range.strip();
		var http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
		this.reader = new GoogleSheetsReader(http, URI.create("https://sheets.googleapis.com/v4/spreadsheets/"), json);
		this.token = new GoogleServiceAccountToken(http, json, Path.of(credentials.strip()), clock,
				"https://www.googleapis.com/auth/spreadsheets.readonly");
	}

	@Scheduled(fixedDelay = 1000)
	void poll() {
		importer.processOne(event -> {
			if (!spreadsheet.equals(event.path("spreadsheetId").asText())) {
				throw new IllegalArgumentException("unexpected_sheets_job_source");
			}
			return reader.read(spreadsheet, title, sheetId, range, token.get());
		});
	}
}
