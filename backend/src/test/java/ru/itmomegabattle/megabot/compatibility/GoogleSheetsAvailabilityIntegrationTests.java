package ru.itmomegabattle.megabot.compatibility;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.temporal.TemporalAdjusters;
import java.util.HexFormat;
import java.util.concurrent.atomic.AtomicInteger;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.testcontainers.junit.jupiter.Testcontainers;
import ru.itmomegabattle.megabot.TestcontainersConfiguration;
import ru.itmomegabattle.megabot.team.UserEntity;
import ru.itmomegabattle.megabot.team.UserRepository;
import tools.jackson.databind.ObjectMapper;

@Import(TestcontainersConfiguration.class)
@SpringBootTest(properties = {"GOOGLE_SHEETS_SPREADSHEET_ID=test_availability",
		"GOOGLE_SHEETS_PRIMARY_SHEET_ID=12", "GOOGLE_SHEETS_WEBHOOK_SECRET=fixture-sheets-key"})
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Testcontainers(disabledWithoutDocker = true)
class GoogleSheetsAvailabilityIntegrationTests {
	@Autowired MockMvc mvc;
	@Autowired JdbcTemplate jdbc;
	@Autowired UserRepository users;
	@Autowired GoogleSheetsAvailabilityImport importer;
	@Autowired ObjectMapper json;
	@Autowired Clock clock;
	@Autowired ru.itmomegabattle.megabot.availability.AvailabilityService availability;
	@Autowired GoogleSheetsAvailabilityJobs jobs;
	@Autowired org.springframework.jdbc.core.simple.JdbcClient jdbcClient;

	@org.junit.jupiter.params.ParameterizedTest
	@org.junit.jupiter.params.provider.ValueSource(ints = {2, 3, 4, 5})
	void exportsAndReimportsLastVisibleWeekWithoutApplyingOtherColumns(int weekCount) throws Exception {
		long telegram = 68000L + weekCount;
		users.saveAndFlush(new UserEntity(telegram, "fixture_week_" + weekCount, "Fixture", "organizer"));
		var monday = LocalDate.now(clock.withZone(ZoneId.of("Europe/Moscow")))
				.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
		var sheet = json.createObjectNode();
		sheet.putObject("properties").put("sheetId", 12).put("title", "ОСНОВА");
		var rows = sheet.putArray("data").addObject().putArray("rowData");
		var headers = rows.addObject().putArray("values");
		headers.addObject().put("formattedValue", "Name");
		var hours = rows.addObject().putArray("values");
		hours.addObject();
		var cells = rows.addObject().putArray("values");
		cells.addObject().put("formattedValue", "Fixture");
		for (int week = 0; week < 5; week++) {
			var date = monday.plusWeeks(week);
			headers.addObject().put("formattedValue", date.getDayOfMonth() + "." + date.getMonthValue() + "." + date.getYear());
			hours.addObject().put("formattedValue", "17:00");
			cells.addObject().putObject("effectiveValue").put("boolValue", false);
		}
		sheet.putArray("developerMetadata").addObject().put("metadataKey", "megabotTelegramId")
				.put("metadataValue", Long.toString(telegram)).putObject("location").putObject("dimensionRange")
				.put("dimension", "ROWS").put("startIndex", 2).put("endIndex", 3);
		var response = json.createObjectNode().put("spreadsheetId", "test_availability");
		response.putArray("sheets").add(sheet);
		var snapshot = new java.util.concurrent.atomic.AtomicReference<>(json.writeValueAsBytes(response));
		var writes = new java.util.concurrent.LinkedBlockingQueue<tools.jackson.databind.JsonNode>();
		var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		server.createContext("/v4/spreadsheets/test_availability:batchUpdate", exchange -> {
			try (exchange) {
				writes.add(json.readTree(exchange.getRequestBody()));
				exchange.sendResponseHeaders(200, 2);
				exchange.getResponseBody().write(new byte[]{'{', '}'});
			}
		});
		server.createContext("/v4/spreadsheets/test_availability", exchange -> {
			try (exchange) {
				var bytes = snapshot.get();
				exchange.sendResponseHeaders(200, bytes.length);
				exchange.getResponseBody().write(bytes);
			}
		});
		jdbc.update("""
				insert into app_settings(setting_key,setting_value,version)
				values ('availability',cast(? as jsonb),1)
				""", """
				{"weekCount":%d,"activeDays":[0,1,2,3,4],"firstHour":17,"lastHour":23}
				""".formatted(weekCount));
		try {
			server.start();
			var target = "fixture-week-" + weekCount;
			var userId = jdbc.queryForObject("select id from users where telegram_id=?", String.class, telegram);
			var lastWeek = monday.plusWeeks(weekCount - 1);
			jdbc.update("""
					insert into integration_jobs(id,provider,entity_type,entity_id,entity_version,payload,available_at,status)
					values (?,'google_sheets','availability_export',?,0,cast(? as jsonb),now(),'pending')
					""", target + "-export", target, json.writeValueAsString(json.createObjectNode()
							.put("userId", userId).put("weekStart", lastWeek.toString())));
			var reader = new GoogleSheetsReader(HttpClient.newHttpClient(),
					URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/v4/spreadsheets/"), json);
			var exporter = new GoogleSheetsAvailabilityExport(jobs, availability, jdbcClient, json, clock, reader,
					() -> "fixture-token", "test_availability", "ОСНОВА", 12, "A1:ZZ200");
			exporter.poll();
			assertThat(jdbc.queryForObject("select status from integration_jobs where id=?", String.class, target + "-export"))
					.isEqualTo("completed");
			var exportedRequests = writes.remove().path("requests");
			assertThat(exportedRequests.size()).isEqualTo(1);
			var update = exportedRequests.path(0).path("updateCells");
			assertThat(update.path("start").path("columnIndex").asInt()).isEqualTo(weekCount);
			var note = update.path("rows").path(0).path("values").path(0).path("note").asText();
			for (int column = 1; column < cells.size(); column++) {
				((tools.jackson.databind.node.ObjectNode) cells.path(column)).putObject("effectiveValue").put("boolValue", true);
			}
			((tools.jackson.databind.node.ObjectNode) cells.path(weekCount)).put("note", note);
			snapshot.set(json.writeValueAsBytes(response));
			java.util.function.Function<tools.jackson.databind.JsonNode, GoogleSheetsAvailabilityImport.Grid> read =
					event -> reader.read("test_availability", "ОСНОВА", 12, "A1:ZZ200", "fixture-token");
			var wrongVersion = ((tools.jackson.databind.node.ObjectNode) json.readTree(note))
					.put("weekVersion", "1");
			var stale = target + "-stale-export";
			queueSlotEdit(stale, telegram, weekCount + 1, json.writeValueAsString(wrongVersion));
			assertThat(importer.processOne(read)).isTrue();
			assertThat(jdbc.queryForObject("select last_error_code from integration_jobs where id=? and status='failed'",
					String.class, stale)).isEqualTo("sheets_version_conflict");
			queueSlotEdit(target, telegram, weekCount + 1, note);
			assertThat(importer.processOne(read)).isTrue();
			assertThat(jdbc.queryForObject("select status from integration_jobs where id=?", String.class, target))
					.isEqualTo("completed");
			if (weekCount < 5) {
				var outside = target + "-outside";
				queueSlotEdit(outside, telegram, weekCount + 2, "");
				assertThat(importer.processOne(read)).isTrue();
				assertThat(jdbc.queryForObject("select last_error_code from integration_jobs where id=? and status='failed'",
						String.class, outside)).isEqualTo("sheets_version_conflict");
			}
			assertThat(jdbc.queryForList("""
					select w.week_start from availability_weeks w join users u on u.id=w.user_id
					where u.telegram_id=?
					""", LocalDate.class, telegram)).containsExactly(monday.plusWeeks(weekCount - 1));
			assertThat(jdbc.queryForList("""
					select s.start_minute from availability_slots s join availability_days d on d.id=s.day_id
					join availability_weeks w on w.id=d.week_id join users u on u.id=w.user_id
					where u.telegram_id=?
					""", Integer.class, telegram)).containsExactly(1020);
			jdbc.update("""
					insert into availability_weeks(id,user_id,week_start,out_of_week,version)
					values (?,?,?,true,2)
					""", target + "-out", userId, monday);
			jdbc.update("""
					insert into availability_days(id,week_id,week_start,day_date,status)
					select ?,w.id,w.week_start,w.week_start+1,'unavailable' from availability_weeks w
					where w.user_id=? and w.week_start=?
					""", target + "-unavailable", userId, monday.plusWeeks(weekCount - 1));
			var days = availability.readSheetsDays(userId);
			assertThat(days.get(monday).status()).isEqualTo("out_of_week");
			assertThat(days.get(lastWeek.plusDays(1)).status()).isEqualTo("unavailable");
			assertThat(days.get(lastWeek.plusDays(2)).status()).isEqualTo("unanswered");
			var exported = new GoogleSheetsAvailabilityGrid(read.apply(null).formatted(), monday).exportSlots(days, json);
			assertThat(exported).hasSize(weekCount);
			assertThat(exported.get(1).selected()).isFalse();
			assertThat(json.readTree(exported.get(1).note()).path("status").asText()).isEqualTo("out_of_week");
			assertThat(exported.get(weekCount).selected()).isTrue();
		} finally {
			server.stop(0);
			jdbc.update("delete from app_settings where setting_key='availability'");
		}
	}

	private void queueSlotEdit(String id, long telegram, int column, String note) {
		jdbc.update("""
				insert into integration_jobs(id,provider,entity_type,entity_id,entity_version,payload,available_at,status)
				values (?,'google_sheets','availability_webhook',?,0,cast(? as jsonb),now(),'pending')
				""", id, id, json.writeValueAsString(json.createObjectNode().put("telegramId", Long.toString(telegram))
						.put("column", column).put("oldValue", "FALSE").put("value", "TRUE").put("baselineNote", note)));
	}

	@Test
	void signedEditRetriesThenAppliesOnlyTheMetadataMatchedRow() throws Exception {
		users.saveAndFlush(new UserEntity(67001L, "fixture_org", "Organizer", "organizer"));
		users.saveAndFlush(new UserEntity(67002L, "fixture_other", "Other", "organizer"));
		var monday = LocalDate.now(clock.withZone(ZoneId.of("Europe/Moscow")))
				.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
		var snapshot = json.readTree("""
				{"data":[{"rowData":[
					{"values":[{},{"formattedValue":"%d.%d.%d"}]},
					{"values":[{},{"formattedValue":"17:00"}]},
					{}, {},
					{"values":[{"formattedValue":"Other"},{"formattedValue":"TRUE","effectiveValue":{"boolValue":true}}]},
					{"values":[{"formattedValue":"Other"},{"formattedValue":"TRUE","effectiveValue":{"boolValue":true}}]}
				]}],"developerMetadata":[{"metadataKey":"megabotTelegramId","metadataValue":"67001",
					"location":{"dimensionRange":{"dimension":"ROWS","startIndex":5,"endIndex":6}}},
					{"metadataKey":"megabotTelegramId","metadataValue":"67002",
					"location":{"dimensionRange":{"dimension":"ROWS","startIndex":4,"endIndex":5}}}]}
				""".formatted(monday.getDayOfMonth(), monday.getMonthValue(), monday.getYear()));
		var body = """
				{"eventId":"fixture-edit","spreadsheetId":"test_availability","sheetId":12,"row":5,
				 "telegramId":"67001","column":2,"columns":1,"oldValue":"FALSE","value":"TRUE"}
				""";
		postSignedEdit(body);

		var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		var calls = new AtomicInteger();
		var sheet = json.createObjectNode().setAll((tools.jackson.databind.node.ObjectNode) snapshot);
		sheet.putObject("properties").put("sheetId", 12).put("title", "ОСНОВА");
		var response = json.createObjectNode().put("spreadsheetId", "test_availability");
		response.putArray("sheets").add(sheet);
		var gridResponse = new java.util.concurrent.atomic.AtomicReference<>(json.writeValueAsBytes(response));
		var exportCalls = new AtomicInteger();
		var writes = new java.util.concurrent.LinkedBlockingQueue<tools.jackson.databind.JsonNode>();
		server.createContext("/v4/spreadsheets/test_availability:batchUpdate", exchange -> {
			try (exchange) {
				writes.add(json.readTree(exchange.getRequestBody()));
				if (exportCalls.incrementAndGet() == 1) {
					exchange.sendResponseHeaders(503, -1);
				} else {
					exchange.sendResponseHeaders(200, 2);
					exchange.getResponseBody().write(new byte[]{'{', '}'});
				}
			}
		});
		server.createContext("/v4/spreadsheets/test_availability", exchange -> {
			try (exchange) {
				var query = exchange.getRequestURI().getQuery();
				if (!"GET".equals(exchange.getRequestMethod())
						|| !"Bearer fixture-token".equals(exchange.getRequestHeaders().getFirst("Authorization"))
						|| !query.contains("ranges='ОСНОВА'!A1:ZZ200") || !query.contains("effectiveValue")) {
					exchange.sendResponseHeaders(400, -1);
				} else if (calls.incrementAndGet() == 1) {
					exchange.sendResponseHeaders(503, -1);
				} else {
					var bytes = gridResponse.get();
					exchange.sendResponseHeaders(200, bytes.length);
					exchange.getResponseBody().write(bytes);
				}
			}
		});
		server.start();
		try {
			var reader = new GoogleSheetsReader(HttpClient.newHttpClient(),
					URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/v4/spreadsheets/"), json);
			java.util.function.Function<tools.jackson.databind.JsonNode, GoogleSheetsAvailabilityImport.Grid> read =
					event -> reader.read("test_availability", "ОСНОВА", 12, "A1:ZZ200", "fixture-token");
			assertThat(importer.processOne(read)).isTrue();
			assertThat(jdbc.queryForObject("select status from integration_jobs where entity_id='fixture-edit'", String.class))
					.isEqualTo("retry");
			jdbc.update("update integration_jobs set available_at=now() where entity_id='fixture-edit'");
			org.springframework.test.util.ReflectionTestUtils.setField(availability, "sheetsExportEnabled", true);
			try {
				assertThat(importer.processOne(read)).isTrue();
			} finally {
				org.springframework.test.util.ReflectionTestUtils.setField(availability, "sheetsExportEnabled", false);
			}
			assertThat(importer.processOne(read)).isFalse();
			jdbc.update("""
					insert into integration_jobs(id,provider,entity_type,entity_id,entity_version,payload,available_at,status,created_at)
					select 'fixture-delayed',provider,entity_type,'fixture-delayed',entity_version,payload,
						now(),'pending',now()-interval '1 hour'
					from integration_jobs where entity_id='fixture-edit'
					""");
			assertThat(importer.processOne(read)).isTrue();
			assertThat(jdbc.queryForObject("""
					select last_error_code from integration_jobs where id='fixture-delayed' and status='failed'
					""", String.class)).isEqualTo("sheets_version_conflict");
			assertThat(calls.get()).isEqualTo(3);
			jdbc.update("""
					insert into integration_jobs(id,provider,entity_type,entity_id,entity_version,payload,available_at,status)
					select 'fixture-conflict',provider,entity_type,'fixture-conflict',entity_version,payload,now(),'pending'
					from integration_jobs where entity_id='fixture-edit'
					""");
			assertThat(importer.processOne(event -> {
				var grid = read.apply(event);
				assertThat(jdbc.update("""
						update availability_weeks set version=version+1
						where week_start=? and user_id=(select id from users where telegram_id=67001)
						""", monday)).isEqualTo(1);
				return grid;
			})).isTrue();
			assertThat(jdbc.queryForObject("""
					select last_error_code from integration_jobs where id='fixture-conflict' and status='failed'
					""", String.class)).isEqualTo("sheets_version_conflict");
			assertThat(importer.processOne(read)).isFalse();
			jdbc.update("""
					insert into integration_jobs(id,provider,entity_type,entity_id,entity_version,payload,available_at,status)
					select 'fixture-old-cell',provider,entity_type,'fixture-old-cell',entity_version,
						payload,now(),'pending'
					from integration_jobs where entity_id='fixture-edit'
					""");
			assertThat(importer.processOne(read)).isTrue();
			assertThat(jdbc.queryForObject("""
					select last_error_code from integration_jobs where id='fixture-old-cell' and status='failed'
					""", String.class)).isEqualTo("sheets_version_conflict");
			jdbc.update("""
					insert into integration_jobs(id,provider,entity_type,entity_id,entity_version,payload,available_at,status)
					select 'fixture-range',provider,entity_type,'fixture-range',entity_version,
						payload || '{"rows":2}'::jsonb,now(),'pending'
					from integration_jobs where entity_id='fixture-edit'
					""");
			assertThat(importer.processOne(read)).isTrue();
			assertThat(jdbc.queryForObject("""
					select last_error_code from integration_jobs where id='fixture-range' and status='failed'
					""", String.class)).isEqualTo("sheets_version_conflict");
			var exporter = new GoogleSheetsAvailabilityExport(jobs, availability, jdbcClient, json, clock,
					reader, () -> "fixture-token", "test_availability", "ОСНОВА", 12, "A1:ZZ200");
			var exportId = jdbc.queryForObject("""
					select j.id from integration_jobs j join users u on u.id=j.payload->>'userId'
					where j.entity_type='availability_export' and u.telegram_id=67001
					""", String.class);
			exporter.poll();
			assertThat(jdbc.queryForObject("""
					select status from integration_jobs where id=?
					""", String.class, exportId)).isEqualTo("retry");
			jdbc.update("update integration_jobs set available_at=now() where id=?", exportId);
			exporter.poll();
			exporter.poll();
			assertThat(jdbc.queryForObject("""
					select status from integration_jobs where id=?
					""", String.class, exportId)).isEqualTo("completed");
			var failedWrite = writes.remove();
			var successfulWrite = writes.remove();
			assertThat(writes).isEmpty();
			assertThat(successfulWrite).isEqualTo(failedWrite);
			var update = successfulWrite.path("requests").path(0).path("updateCells");
			assertThat(update.path("start").path("rowIndex").asInt()).isEqualTo(5);
			assertThat(update.path("start").path("columnIndex").asInt()).isEqualTo(1);
			var cell = update.path("rows").path(0).path("values").path(0);
			assertThat(cell.path("userEnteredValue").path("boolValue").asBoolean()).isTrue();
			var note = cell.path("note").asText();
			assertThat(json.readTree(note).path("weekVersion").asText()).isEqualTo("2");
			var editedCell = (tools.jackson.databind.node.ObjectNode) sheet.path("data").path(0).path("rowData")
					.path(5).path("values").path(1);
			editedCell.put("note", note).put("formattedValue", "FALSE").putObject("effectiveValue").put("boolValue", false);
			gridResponse.set(json.writeValueAsBytes(response));

			jdbc.update("""
					insert into integration_jobs(id,provider,entity_type,entity_id,entity_version,payload,available_at,status)
					select 'fixture-export-conflict',provider,entity_type,entity_id,entity_version+1,payload,now(),'pending'
					from integration_jobs where id=?
					""", exportId);
			exporter.poll();
			assertThat(writes).isEmpty();
			assertThat(jdbc.queryForObject("""
					select last_error_code from integration_jobs where id='fixture-export-conflict'
					and status='failed'
					""", String.class)).isEqualTo("sheets_version_conflict");

			var editedEvent = (tools.jackson.databind.node.ObjectNode) json.readTree(body);
			editedEvent.put("eventId", "fixture-return").put("oldValue", "TRUE").put("value", "FALSE").put("baselineNote", note);
			postSignedEdit(json.writeValueAsString(editedEvent));
			assertThat(importer.processOne(read)).isTrue();
			assertThat(jdbc.queryForObject("""
					select status from integration_jobs where entity_id='fixture-return'
					""", String.class)).isEqualTo("completed");
		} finally {
			server.stop(0);
		}
		assertThat(jdbc.queryForObject("select status from integration_jobs where entity_id='fixture-edit'", String.class))
				.isEqualTo("completed");
		assertThat(jdbc.queryForList("""
				select u.telegram_id from availability_weeks w join users u on u.id=w.user_id
				where w.week_start=? and u.telegram_id in (67001,67002)
				""", Long.class, monday)).containsExactly(67001L);
		assertThat(jdbc.queryForList("""
				select s.start_minute from availability_slots s join availability_days d on d.id=s.day_id
				join availability_weeks w on w.id=d.week_id join users u on u.id=w.user_id
				where d.day_date=? and u.telegram_id=67001
				""", Integer.class, monday)).isEmpty();
	}

	private void postSignedEdit(String body) throws Exception {
		var timestamp = Long.toString(System.currentTimeMillis());
		var mac = Mac.getInstance("HmacSHA256");
		mac.init(new SecretKeySpec("fixture-sheets-key".getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
		var signature = HexFormat.of().formatHex(mac.doFinal((timestamp + "." + body).getBytes(StandardCharsets.UTF_8)));
		mvc.perform(post("/api/integrations/google-sheets/webhook").contentType("application/json").content(body)
				.header("X-MegaBot-Timestamp", timestamp).header("X-MegaBot-Signature", signature))
				.andExpect(status().isOk()).andExpect(jsonPath("$.queued").value(true));
	}
}
