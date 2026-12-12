package ru.itmomegabattle.megabot.compatibility;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;
import tools.jackson.databind.ObjectMapper;

final class GoogleCalendarTransport {
	private final HttpClient http;
	private final ObjectMapper json;
	private final URI api;

	GoogleCalendarTransport(HttpClient http, ObjectMapper json, URI api) {
		this.http = http;
		this.json = json;
		this.api = api;
	}

	String sync(String token, String calendarId, String eventId, String replacementId,
			boolean cancelled, Map<String, Object> body) {
		String events = "calendars/" + segment(calendarId) + "/events";
		String event = events + "/" + segment(eventId);
		if (cancelled) {
			int deleted = request(token, "DELETE", event, null);
			if (deleted == 404 || deleted == 410) {
				int replacementStatus = request(token, "DELETE", events + "/" + segment(replacementId), null);
				if (replacementStatus != 404 && replacementStatus != 410) requireSuccess(replacementStatus);
			} else {
				requireSuccess(deleted);
			}
			return eventId;
		}
		int patched = request(token, "PATCH", event, body);
		if (patched != 404 && patched != 410) {
			requireSuccess(patched);
			return eventId;
		}
		if (patched == 410) eventId = replacementId;
		var create = new LinkedHashMap<>(body);
		create.put("id", eventId);
		int inserted = request(token, "POST", events, create);
		if (inserted == 409) {
			requireSuccess(request(token, "PATCH", events + "/" + segment(eventId), body));
		} else {
			requireSuccess(inserted);
		}
		return eventId;
	}

	private int request(String token, String method, String path, Map<String, Object> body) {
		var builder = HttpRequest.newBuilder(api.resolve(path + "?sendUpdates=none")).timeout(Duration.ofSeconds(10))
				.header("Authorization", "Bearer " + token);
		var publisher = body == null ? HttpRequest.BodyPublishers.noBody()
				: HttpRequest.BodyPublishers.ofByteArray(json.writeValueAsBytes(body));
		if (body != null) builder.header("Content-Type", "application/json");
		try {
			return http.send(builder.method(method, publisher).build(), HttpResponse.BodyHandlers.discarding()).statusCode();
		} catch (InterruptedException interrupted) {
			Thread.currentThread().interrupt();
			throw new IllegalStateException("calendar_request_interrupted");
		} catch (IOException failed) {
			throw new IllegalStateException("calendar_request_failed");
		}
	}

	private static void requireSuccess(int status) {
		if (status < 200 || status >= 300) throw new IllegalStateException("calendar_http_" + status);
	}

	private static String segment(String value) {
		if (value.isBlank() || ".".equals(value) || "..".equals(value)) throw new IllegalArgumentException("invalid_calendar_path");
		return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
	}
}
