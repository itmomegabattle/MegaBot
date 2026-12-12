package ru.itmomegabattle.megabot.compatibility;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedQueue;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class GoogleCalendarTransportTests {
	@Test
	void retriesWithSameReplacementIdAndTreatsRepeatedCancellationAsSuccess() throws Exception {
		var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		var statuses = new ConcurrentLinkedQueue<>(List.of(410, 0, 410, 409, 200, 410, 204, 410, 404));
		var requests = new ConcurrentLinkedQueue<String>();
		var json = new JsonMapper();
		server.createContext("/calendar/v3/", exchange -> {
			try (exchange) {
				var path = exchange.getRequestURI().getPath();
				if ("POST".equals(exchange.getRequestMethod())) {
					path += ":" + json.readTree(exchange.getRequestBody()).path("id").asText();
				}
				requests.add(exchange.getRequestMethod() + " " + path);
				int status = statuses.remove();
				if (status != 0) exchange.sendResponseHeaders(status, -1);
			}
		});
		server.start();
		try {
			var transport = new GoogleCalendarTransport(HttpClient.newHttpClient(), json,
					URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/calendar/v3/"));
			var payload = Map.<String, Object>of("summary", "Synthetic meeting");
			assertThatThrownBy(() -> transport.sync("fixture-token", "test-calendar", "old", "new", false, payload))
					.hasMessage("calendar_request_failed");
			assertThat(transport.sync("fixture-token", "test-calendar", "old", "new", false, payload)).isEqualTo("new");
			assertThat(transport.sync("fixture-token", "test-calendar", "old", "new", true, Map.of())).isEqualTo("old");
			assertThat(transport.sync("fixture-token", "test-calendar", "old", "new", true, Map.of())).isEqualTo("old");
			assertThat(requests).containsExactly("PATCH /calendar/v3/calendars/test-calendar/events/old",
					"POST /calendar/v3/calendars/test-calendar/events:new",
					"PATCH /calendar/v3/calendars/test-calendar/events/old",
					"POST /calendar/v3/calendars/test-calendar/events:new",
					"PATCH /calendar/v3/calendars/test-calendar/events/new",
					"DELETE /calendar/v3/calendars/test-calendar/events/old",
					"DELETE /calendar/v3/calendars/test-calendar/events/new",
					"DELETE /calendar/v3/calendars/test-calendar/events/old",
					"DELETE /calendar/v3/calendars/test-calendar/events/new");
		} finally {
			server.stop(0);
		}
	}
}
