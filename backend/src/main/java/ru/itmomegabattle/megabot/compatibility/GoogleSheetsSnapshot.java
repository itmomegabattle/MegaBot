package ru.itmomegabattle.megabot.compatibility;

import java.util.HashMap;
import java.util.Map;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

final class GoogleSheetsSnapshot {
	private GoogleSheetsSnapshot() {}

	static GoogleSheetsAvailabilityImport.Grid decode(ObjectMapper json, JsonNode sheet) {
		var blocks = sheet.path("data");
		var block = blocks.path(0);
		var rows = block.path("rowData");
		if (blocks.size() != 1 || block.path("startRow").asInt() != 0
				|| block.path("startColumn").asInt() != 0 || !rows.isArray()) {
			throw new IllegalArgumentException("unexpected_sheets_grid");
		}
		var formatted = json.createArrayNode();
		var raw = json.createArrayNode();
		var notes = json.createArrayNode();
		for (var row : rows) {
			var display = formatted.addArray();
			var effective = raw.addArray();
			var cellNotes = notes.addArray();
			for (var cell : row.path("values")) {
				cellNotes.add(cell.path("note").asText());
				display.add(cell.path("formattedValue").asText());
				var value = cell.path("effectiveValue");
				if (value.has("errorValue")) {
					throw new IllegalArgumentException("sheets_grid_cell_error");
				}
				if (value.has("boolValue")) effective.add(value.path("boolValue").asBoolean());
				else if (value.has("numberValue")) effective.add(value.path("numberValue"));
				else effective.add(value.path("stringValue").asText());
			}
		}
		Map<Integer, Long> ids = new HashMap<>();
		for (var metadata : sheet.path("developerMetadata")) {
			var range = metadata.path("location").path("dimensionRange");
			if (!metadata.path("metadataKey").asText().equals("megabotTelegramId")
					|| !range.path("dimension").asText().equals("ROWS")) continue;
			int row = range.path("startIndex").asInt(0);
			long id = metadata.path("metadataValue").asLong();
			if (row < 0 || range.path("endIndex").asInt() != row + 1 || id <= 0
					|| ids.putIfAbsent(row, id) != null) {
				throw new IllegalArgumentException("invalid_sheets_row_identity");
			}
		}
		return new GoogleSheetsAvailabilityImport.Grid(formatted, raw, Map.copyOf(ids), notes);
	}
}
