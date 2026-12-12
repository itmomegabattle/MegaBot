package ru.itmomegabattle.megabot.compatibility;

import java.net.URI;
import java.net.http.HttpClient;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

@Component
@EnableScheduling
@ConditionalOnProperty(name = "megabot.calendar.sync-enabled", havingValue = "true")
class GoogleCalendarWorker {
	private final GoogleCalendarJobs jobs;
	private final JdbcClient jdbc;
	private final ObjectMapper json;
	private final GoogleCalendarTransport transport;
	private final Supplier<String> token;
	private final String calendarId;

	@Autowired
	GoogleCalendarWorker(GoogleCalendarJobs jobs, JdbcClient jdbc, ObjectMapper json, Clock clock,
			@Value("${GOOGLE_SERVICE_ACCOUNT_FILE:}") String credentials,
			@Value("${GOOGLE_CALENDAR_ID:}") String calendarId) {
		if (credentials.isBlank() || calendarId.isBlank()) throw new IllegalArgumentException("missing_calendar_settings");
		this.jobs = jobs;
		this.jdbc = jdbc;
		this.json = json;
		this.calendarId = calendarId.strip();
		var http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
		this.transport = new GoogleCalendarTransport(http, json, URI.create("https://www.googleapis.com/calendar/v3/"));
		this.token = new GoogleServiceAccountToken(http, json, Path.of(credentials.strip()), clock,
				"https://www.googleapis.com/auth/calendar.events")::get;
	}

	GoogleCalendarWorker(GoogleCalendarJobs jobs, JdbcClient jdbc, ObjectMapper json, String calendarId,
			GoogleCalendarTransport transport, Supplier<String> token) {
		this.jobs = jobs;
		this.jdbc = jdbc;
		this.json = json;
		this.calendarId = calendarId;
		this.transport = transport;
		this.token = token;
	}

	@Scheduled(fixedDelay = 1000)
	void poll() {
		jobs.claim().ifPresent(lease -> {
			try {
				sync(lease);
			} catch (RuntimeException failed) {
				jobs.retry(lease);
			}
		});
	}

	private void sync(GoogleCalendarJobs.Lease lease) {
		var state = jdbc.sql("""
				select j.payload::text,m.version,l.calendar_id,l.external_event_id,m.status,
				    concat(h.real_name,case when coalesce(h.username,'')<>'' then ' ('||h.username||')' else '' end),
				    coalesce(e.name,''),coalesce(c.name,''),
				    array(select concat(u.real_name,case when coalesce(u.username,'')<>'' then ' ('||u.username||')' else '' end)
				          from meeting_invitations i join users u on u.id=i.user_id
				          where i.meeting_id=m.id order by u.real_name,u.id)
				from meetings m join integration_jobs j on j.entity_id=m.id and j.entity_version=m.version
				    and j.provider='google_calendar' and j.entity_type='meeting'
				join users h on h.id=m.host_id
				left join work_events e on e.id=m.event_id
				left join competencies c on c.id=m.competency_id
				left join calendar_links l on l.meeting_id=m.id
				where m.id=:meeting
				""").param("meeting", lease.meetingId()).query((row, index) -> new State(row.getString(1),
				row.getLong(2), row.getString(3), row.getString(4), "cancelled".equals(row.getString(5)),
				row.getString(6), row.getString(7), row.getString(8),
				List.of((String[]) row.getArray(9).getArray()))).single();
		if (state.calendar() != null && !calendarId.equals(state.calendar())) {
			throw new IllegalStateException("calendar_link_targets_other_calendar");
		}
		var eventId = state.eventId() == null ? GoogleCalendarEvent.externalId(lease.meetingId()) : state.eventId();
		var replacement = GoogleCalendarEvent.externalId(lease.meetingId() + ":" + eventId);
		Map<String, Object> body = Map.of();
		if (!state.cancelled()) {
			body = GoogleCalendarEvent.body(json.readTree(state.payload()).path("meeting"), state.host(),
					state.event(), state.competency(), state.audience());
		}
		var syncedId = transport.sync(token.get(), calendarId, eventId, replacement, state.cancelled(), body);
		jobs.complete(lease, calendarId, syncedId, state.version());
	}

	private record State(String payload, long version, String calendar, String eventId, boolean cancelled,
			String host, String event, String competency, List<String> audience) {}
}
