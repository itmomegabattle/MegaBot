package ru.itmomegabattle.megabot.compatibility;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.util.concurrent.ConcurrentLinkedQueue;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.ActiveProfiles;
import org.testcontainers.junit.jupiter.Testcontainers;
import ru.itmomegabattle.megabot.TestcontainersConfiguration;
import tools.jackson.databind.ObjectMapper;

@Import(TestcontainersConfiguration.class)
@SpringBootTest
@ActiveProfiles("test")
@Testcontainers(disabledWithoutDocker = true)
class GoogleCalendarWorkerIntegrationTests {
	@Autowired JdbcClient jdbc;
	@Autowired ObjectMapper json;
	@Autowired GoogleCalendarJobs jobs;

	@Test
	void retriesWithLatestMeetingAndCancelsTheSameExternalEvent() throws Exception {
		jdbc.sql("insert into users(id,username,real_name,role,registered) values ('fixture-host','fixture_host','Fixture Host','organizer',true)").update();
		jdbc.sql("""
				insert into meetings(id,kind,title,starts_at,duration_minutes,zone_id,host_id,audience_mode,status,version)
				values ('fixture-meeting','meeting','First',now()+interval '1 day',60,'Europe/Moscow','fixture-host','selected','scheduled',1)
				""").update();
		jdbc.sql("insert into meeting_invitations(meeting_id,user_id) values ('fixture-meeting','fixture-host')").update();
		addJob(1, "First");
		var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
		var requests = new ConcurrentLinkedQueue<String>();
		server.createContext("/", exchange -> {
			try (exchange) {
				var method = exchange.getRequestMethod();
				int status;
				if ("PATCH".equals(method)) {
					var body = json.readTree(exchange.getRequestBody());
					requests.add(body.path("summary").asText());
					status = requests.size() == 1 ? 429 : 200;
				} else {
					requests.add(method + " " + exchange.getRequestURI().getPath());
					status = 204;
				}
				exchange.sendResponseHeaders(status, -1);
			}
		});
		server.start();
		try {
			var transport = new GoogleCalendarTransport(HttpClient.newHttpClient(), json,
					URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/"));
			var worker = new GoogleCalendarWorker(jobs, jdbc, json, "fixture-calendar", transport, () -> "fixture-token");
			worker.poll();
			assertThat(status(1)).isEqualTo("retry");
			jdbc.sql("update meetings set title='Second',version=2 where id='fixture-meeting'").update();
			addJob(2, "Second");
			worker.poll();
			assertThat(status(2)).isEqualTo("pending");
			jdbc.sql("update integration_jobs set available_at=now() where id='fixture-1'").update();
			worker.poll();
			assertThat(status(1)).isEqualTo("completed");
			assertThat(status(2)).isEqualTo("completed");
			var id = GoogleCalendarEvent.externalId("fixture-meeting");
			assertThat(jdbc.sql("select external_event_id from calendar_links").query(String.class).single()).isEqualTo(id);
			jdbc.sql("update meetings set status='cancelled',version=3 where id='fixture-meeting'").update();
			addJob(3, "Second");
			worker.poll();
			assertThat(status(3)).isEqualTo("completed");
			assertThat(jdbc.sql("select synced_version from calendar_links").query(Long.class).single()).isEqualTo(3L);
			assertThat(requests).containsExactly("First", "Second", "DELETE /calendars/fixture-calendar/events/" + id);
		} finally {
			server.stop(0);
		}
	}

	private void addJob(int version, String title) {
		var payload = """
				{"meeting":{"id":"fixture-meeting","kind":"meeting","title":"%s","startsAt":"2026-12-05T16:00:00Z",
				 "durationMinutes":60,"zoneId":"Europe/Moscow","audienceMode":"selected"}}
				""".formatted(title);
		jdbc.sql("""
				insert into integration_jobs(id,provider,entity_type,entity_id,entity_version,payload,available_at,status)
				values (:id,'google_calendar','meeting','fixture-meeting',:version,cast(:payload as jsonb),now(),'pending')
				""").param("id", "fixture-" + version).param("version", version).param("payload", payload).update();
	}

	private String status(int version) {
		return jdbc.sql("select status from integration_jobs where id=:id").param("id", "fixture-" + version)
				.query(String.class).single();
	}
}
