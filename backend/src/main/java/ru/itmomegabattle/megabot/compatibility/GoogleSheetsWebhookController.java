package ru.itmomegabattle.megabot.compatibility;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.time.Instant;
import java.util.Collections;
import java.util.Map;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;
import ru.itmomegabattle.megabot.common.ApiException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.ObjectMapper;

@RestController
class GoogleSheetsWebhookController {
	private static final int MAX_BYTES = 64 * 1024;
	private final JdbcClient jdbc;
	private final ObjectMapper json;
	private final String secret;
	private final String spreadsheet;
	private final String sheetId;
	private final String sheetTitle;

	GoogleSheetsWebhookController(JdbcClient jdbc, ObjectMapper json,
			@Value("${GOOGLE_SHEETS_WEBHOOK_SECRET:}") String secret,
			@Value("${GOOGLE_SHEETS_SPREADSHEET_ID:}") String spreadsheet,
			@Value("${GOOGLE_SHEETS_PRIMARY_SHEET_ID:}") String sheetId,
			@Value("${GOOGLE_SHEETS_PRIMARY_SHEET_TITLE:ОСНОВА}") String sheetTitle) {
		this.jdbc = jdbc;
		this.json = json;
		this.secret = secret.strip();
		this.spreadsheet = spreadsheet.strip();
		this.sheetId = sheetId.strip();
		this.sheetTitle = sheetTitle.strip();
	}

	@PostMapping(value = "/api/integrations/google-sheets/webhook", consumes = "application/json")
	Map<String, Object> receive(HttpServletRequest request) throws IOException {
		if (secret.isEmpty() || spreadsheet.isEmpty()) throw unavailable();
		var body = request.getInputStream().readNBytes(MAX_BYTES + 1);
		if (body.length > MAX_BYTES) throw new ApiException(HttpStatus.PAYLOAD_TOO_LARGE, "sheets_body_too_large", "Слишком большой запрос");
		if (!GoogleSheetsWebhookSignature.valid(secret, header(request, "X-MegaBot-Timestamp"), body,
				header(request, "X-MegaBot-Signature"), Instant.now())) {
			throw new ApiException(HttpStatus.UNAUTHORIZED, "invalid_sheets_signature", "Неверная подпись Google Sheets");
		}
		try {
			var event = json.reader().with(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).readTree(body);
			if (event == null || !event.isObject()) throw malformed();
			var id = event.path("eventId");
			if (!id.isString() || !id.asText().matches("[A-Za-z0-9_-]{1,128}")) throw malformed();
			if (!spreadsheet.equals(event.path("spreadsheetId").asText())) {
				throw new ApiException(HttpStatus.FORBIDDEN, "unexpected_spreadsheet", "Неизвестная таблица");
			}
			boolean primary = sheetId.isEmpty() ? sheetTitle.equals(event.path("sheetTitle").asText())
					: sheetId.equals(event.path("sheetId").asText());
			if (!primary) return Map.of("success", true, "ignored", "not_primary_sheet");
			int inserted = jdbc.sql("""
					insert into integration_jobs(id,provider,entity_type,entity_id,entity_version,payload,available_at,status)
					values (:id,'google_sheets','availability_webhook',:event,0,cast(:payload as jsonb),clock_timestamp(),'pending')
					on conflict (provider,entity_type,entity_id,entity_version) do nothing
					""").param("id", "sheets_" + UUID.randomUUID()).param("event", id.asText())
					.param("payload", json.writeValueAsString(event)).update();
			return inserted == 0 ? Map.of("success", true, "duplicate", true) : Map.of("success", true, "queued", true);
		} catch (JacksonException invalid) {
			throw malformed();
		} catch (DataAccessException failure) {
			throw unavailable();
		}
	}

	private static String header(HttpServletRequest request, String name) {
		var values = Collections.list(request.getHeaders(name));
		return values.size() == 1 ? values.getFirst() : null;
	}

	private static ApiException malformed() {
		return new ApiException(HttpStatus.BAD_REQUEST, "invalid_sheets_event", "Некорректное событие Google Sheets");
	}

	private static ApiException unavailable() {
		return new ApiException(HttpStatus.SERVICE_UNAVAILABLE, "sheets_intake_unavailable", "Приём изменений Google Sheets недоступен");
	}
}
