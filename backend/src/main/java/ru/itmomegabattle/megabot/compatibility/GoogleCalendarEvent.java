package ru.itmomegabattle.megabot.compatibility;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;

final class GoogleCalendarEvent {
	private GoogleCalendarEvent() {}

	static String externalId(String meetingId) {
		try {
			var digest = MessageDigest.getInstance("SHA-256").digest(meetingId.getBytes(StandardCharsets.UTF_8));
			return "megabot" + HexFormat.of().formatHex(digest, 0, 16);
		} catch (NoSuchAlgorithmException impossible) {
			throw new IllegalStateException("SHA-256 is unavailable", impossible);
		}
	}

	static Map<String, Object> body(JsonNode meeting, String organizer, String workEvent, String competency,
			List<String> audience) {
		var zone = ZoneId.of(meeting.path("zoneId").asText());
		var start = Instant.parse(meeting.path("startsAt").asText()).atZone(zone);
		var end = start.plusMinutes(meeting.path("durationMinutes").asInt());
		var kind = meeting.path("kind").asText();
		var all = "all".equals(meeting.path("audienceMode").asText());
		var description = new ArrayList<String>();
		if ("setup".equals(kind)) {
			description.add("Тип: монтаж площадки");
			description.add("Мероприятие: " + (workEvent.isBlank() ? "не указано" : workEvent));
		}
		if ("vibe".equals(kind)) description.add("Тип: Вайбик — неформальная встреча с командой");
		addLine(description, "Описание: ", meeting.path("description").asText());
		addLine(description, "Повестка: ", meeting.path("topic").asText());
		addLine(description, "Направление: ", competency);
		description.add("Формат: " + switch (kind) {
			case "setup" -> "монтаж, приглашена вся команда";
			case "vibe" -> "неформальная встреча";
			default -> all ? "общее собрание" : "выбранные участники";
		});
		description.add("Организатор: " + (organizer.isBlank() ? "не указан" : organizer));
		description.add("Участники: " + (all ? "вся команда (" + audience.size() + ")"
				: audience.isEmpty() ? "не указаны" : String.join(", ", audience)));
		var id = meeting.path("id").asText();
		description.add("MegaBot ID: " + id);
		return Map.of("summary", meeting.path("title").asText(), "description", String.join("\n", description),
				"start", Map.of("dateTime", start.toOffsetDateTime().toString(), "timeZone", zone.getId()),
				"end", Map.of("dateTime", end.toOffsetDateTime().toString(), "timeZone", zone.getId()),
				"transparency", "opaque", "extendedProperties", Map.of("private", Map.of("megabotMeetingId", id)));
	}

	private static void addLine(List<String> description, String label, String value) {
		if (!value.isBlank()) description.add(label + value);
	}
}
