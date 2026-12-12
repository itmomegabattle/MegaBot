package ru.itmomegabattle.megabot.compatibility;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.util.Map;
import java.util.concurrent.LinkedBlockingQueue;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

class GoogleSheetsWriteTests {
	@Test
	void sendsOnlySelectedCellCoordinatesAndKeepsCheckboxFormatting() throws Exception {
		var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		var json = new JsonMapper();
		var requests = new LinkedBlockingQueue<JsonNode>();
		server.createContext("/v4/spreadsheets/fixture:batchUpdate", exchange -> {
			try (exchange) {
				if (!"POST".equals(exchange.getRequestMethod())
						|| !"Bearer fixture-token".equals(exchange.getRequestHeaders().getFirst("Authorization"))) {
					exchange.sendResponseHeaders(400, -1);
					return;
				}
				requests.add(json.readTree(exchange.getRequestBody()));
				exchange.sendResponseHeaders(200, 2);
				exchange.getResponseBody().write(new byte[]{'{', '}'});
			}
		});
		server.start();
		try {
			var client = new GoogleSheetsReader(HttpClient.newHttpClient(),
					URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/v4/spreadsheets/"), json);
			client.writeRow("fixture", 42, 4, Map.of(7, new GoogleSheetsReader.SlotCell(false, "unavailable")),
					"fixture-token");
			var updates = requests.remove().path("requests");
			assertThat(updates.size()).isEqualTo(1);
			var update = updates.path(0).path("updateCells");
			assertThat(update.path("start")).isEqualTo(json.readTree("""
					{"sheetId":42,"rowIndex":4,"columnIndex":7}
					"""));
			assertThat(update.path("fields").asText()).isEqualTo("userEnteredValue,note");
			assertThat(update.path("rows").path(0).path("values").path(0)).isEqualTo(json.readTree("""
					{"userEnteredValue":{"boolValue":false},"note":"unavailable"}
					"""));
		} finally {
			server.stop(0);
		}
	}
}
