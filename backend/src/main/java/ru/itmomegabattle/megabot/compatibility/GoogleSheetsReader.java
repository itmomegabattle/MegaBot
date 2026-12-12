package ru.itmomegabattle.megabot.compatibility;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Map;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

final class GoogleSheetsReader {
	private static final String FIELDS = "spreadsheetId,sheets(properties(sheetId,title),developerMetadata,"
			+ "data(startRow,startColumn,rowData(values(formattedValue,effectiveValue,note))))";
	private final HttpClient http;
	private final URI api;
	private final ObjectMapper json;

	GoogleSheetsReader(HttpClient http, URI api, ObjectMapper json) {
		this.http = http;
		this.api = api;
		this.json = json;
	}

	GoogleSheetsAvailabilityImport.Grid read(String spreadsheet, String title, Integer sheetId,
			String scanRange, String token) {
		if (!spreadsheet.matches("[A-Za-z0-9_-]+") || !scanRange.matches("A1:[A-Z]{1,3}[1-9][0-9]{0,3}")) {
			throw new IllegalArgumentException("invalid_sheets_scan_settings");
		}
		var range = "'" + title.replace("'", "''") + "'!" + scanRange;
		var uri = api.resolve(spreadsheet + "?ranges=" + encode(range) + "&fields=" + encode(FIELDS));
		var response = request(HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(15))
				.header("Authorization", "Bearer " + token).GET().build());
		var sheets = response.path("sheets");
		var sheet = sheets.path(0);
		var properties = sheet.path("properties");
		var returnedId = properties.path("sheetId");
		if (!spreadsheet.equals(response.path("spreadsheetId").asText()) || sheets.size() != 1
				|| !title.equals(properties.path("title").asText())
				|| (sheetId != null && (!returnedId.isIntegralNumber() || returnedId.asInt() != sheetId))) {
			throw new IllegalStateException("unexpected_sheets_response");
		}
		return GoogleSheetsSnapshot.decode(json, sheet);
	}

	private JsonNode request(HttpRequest request) {
		try {
			var response = http.send(request, HttpResponse.BodyHandlers.ofString());
			if (response.statusCode() != 200) throw new IllegalStateException("sheets_http_" + response.statusCode());
			return json.readTree(response.body());
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
			throw new IllegalStateException("sheets_read_interrupted");
		} catch (IOException failed) {
			throw new IllegalStateException("sheets_read_failed");
		}
	}

	void writeRow(String spreadsheet, int sheetId, int row, Map<Integer, SlotCell> cells, String token) {
		if (!spreadsheet.matches("[A-Za-z0-9_-]+") || sheetId < 0 || row < 0 || cells.isEmpty()
				|| cells.keySet().stream().anyMatch(column -> column < 0)) {
			throw new IllegalArgumentException("invalid_sheets_write_settings");
		}
		var payload = json.createObjectNode();
		var requests = payload.putArray("requests");
		cells.forEach((column, cell) -> {
			var update = requests.addObject().putObject("updateCells");
			update.put("fields", "userEnteredValue,note");
			update.putObject("start").put("sheetId", sheetId).put("rowIndex", row).put("columnIndex", column);
			var data = update.putArray("rows").addObject().putArray("values").addObject();
			data.putObject("userEnteredValue").put("boolValue", cell.selected());
			data.put("note", cell.note());
		});
		request(HttpRequest.newBuilder(api.resolve("./" + spreadsheet + ":batchUpdate")).timeout(Duration.ofSeconds(15))
				.header("Authorization", "Bearer " + token).header("Content-Type", "application/json")
				.POST(HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(payload))).build());
	}

	record SlotCell(boolean selected, String note) {}

	private static String encode(String value) {
		return URLEncoder.encode(value, StandardCharsets.UTF_8);
	}
}
