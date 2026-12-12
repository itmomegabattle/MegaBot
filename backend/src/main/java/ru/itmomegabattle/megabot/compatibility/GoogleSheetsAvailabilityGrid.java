package ru.itmomegabattle.megabot.compatibility;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.regex.Pattern;
import ru.itmomegabattle.megabot.availability.AvailabilityService.SheetsDay;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

final class GoogleSheetsAvailabilityGrid {
	private static final Pattern DATE = Pattern.compile("(?:^|\\s)([0-9]{1,2})[./-]([0-9]{1,2})(?:[./-]([0-9]{2,4}))?");
	private static final Pattern HOUR = Pattern.compile("(?:^|\\s)([0-9]{1,2}):0{1,2}(?:$|\\s)");
	private final List<Column> columns;
	private final int hourRow;

	GoogleSheetsAvailabilityGrid(JsonNode formatted, LocalDate weekStart) {
		int dateRow = -1;
		int bestDates = 0;
		int bestHours = 0;
		int hoursAt = -1;
		int width = 0;
		for (int row = 0; row < Math.min(8, formatted.size()); row++) {
			var values = formatted.path(row);
			int dates = 0;
			int hours = 0;
			width = Math.max(width, values.size());
			for (int col = 0; col < values.size(); col++) {
				var value = values.path(col);
				if (date(value, weekStart) != null) dates++;
				if (minute(value) != null) hours++;
			}
			if (dates > 0 && dates >= bestDates) { bestDates = dates; dateRow = row; }
			if (hours > bestHours) { bestHours = hours; hoursAt = row; }
		}
		if (dateRow < 0 || hoursAt < 0) throw new IllegalArgumentException("sheets_slot_headers_missing");
		this.hourRow = hoursAt;
		var discovered = new ArrayList<Column>();
		LocalDate carried = null;
		for (int col = 0; col < width; col++) {
			var explicit = date(formatted.path(dateRow).path(col), weekStart);
			if (explicit != null) carried = explicit;
			var minute = minute(formatted.path(hoursAt).path(col));
			if (carried != null && minute != null && !carried.isBefore(weekStart) && carried.isBefore(weekStart.plusWeeks(5))) {
				discovered.add(new Column(col, carried, minute));
			}
		}
		if (discovered.isEmpty()) throw new IllegalArgumentException("sheets_slot_columns_missing");
		this.columns = List.copyOf(discovered);
	}

	int firstDataRow() { return hourRow + 1; }

	Map<LocalDate, List<Integer>> coveredDays(JsonNode row) {
		var days = new TreeMap<LocalDate, List<Integer>>();
		for (var column : columns) {
			var slots = days.computeIfAbsent(column.date(), ignored -> new ArrayList<>());
			if (selected(row.path(column.index()))) slots.add(column.minute());
		}
		days.replaceAll((date, slots) -> slots.stream().distinct().sorted().toList());
		return days;
	}

	private static Integer minute(JsonNode value) {
		var match = HOUR.matcher(value.asText());
		if (!match.find()) return null;
		int hour = Integer.parseInt(match.group(1));
		return hour < 24 ? hour * 60 : null;
	}

	private static LocalDate date(JsonNode value, LocalDate anchor) {
		if (value.isIntegralNumber() && value.canConvertToInt() && value.intValue() > 20000 && value.intValue() < 100000) {
			return LocalDate.of(1899, 12, 30).plusDays(value.intValue());
		}
		var match = DATE.matcher(value.asText());
		if (!match.find()) return null;
		int day = Integer.parseInt(match.group(1));
		int month = Integer.parseInt(match.group(2));
		var yearText = match.group(3);
		var dates = new ArrayList<LocalDate>();
		int year = anchor.getYear();
		for (int candidate = year - 1; candidate <= year + 1; candidate++) {
			if (yearText != null && Integer.parseInt(yearText) != (yearText.length() == 2 ? candidate % 100 : candidate)) continue;
			try { dates.add(LocalDate.of(candidate, month, day)); }
			catch (DateTimeException invalid) { /* Validate the next candidate year. */ }
		}
		return dates.stream().min(Comparator.comparingLong(date -> Math.abs(ChronoUnit.DAYS.between(anchor, date)))).orElse(null);
	}

	static boolean selected(JsonNode value) {
		return switch (value.asText().strip().toLowerCase(Locale.ROOT)) {
			case "true", "истина", "да", "1", "✓", "✅" -> true;
			default -> false;
		};
	}

	Column slotAt(int index) {
		return columns.stream().filter(column -> column.index() == index).findFirst().orElse(null);
	}

	Map<Integer, GoogleSheetsReader.SlotCell> exportSlots(Map<LocalDate, SheetsDay> days, ObjectMapper json) {
		var cells = new TreeMap<Integer, GoogleSheetsReader.SlotCell>();
		for (var column : columns) {
			var day = days.get(column.date());
			if (day == null) continue;
			var note = json.createObjectNode().put("date", column.date().toString())
					.put("minute", column.minute()).put("status", day.status()).put("weekVersion", Long.toString(day.weekVersion()));
			boolean selected = day.startMinutes().contains(column.minute());
			note.put("selected", selected);
			cells.put(column.index(), new GoogleSheetsReader.SlotCell(selected, json.writeValueAsString(note)));
		}
		return cells;
	}

	record Column(int index, LocalDate date, int minute) {}
}
