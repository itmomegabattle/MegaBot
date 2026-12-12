package ru.itmomegabattle.megabot.compatibility;

import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

@Repository
class GoogleCalendarJobs {
	private final JdbcClient jdbc;

	GoogleCalendarJobs(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	Optional<Lease> claim() {
		return jdbc.sql("""
				with candidate as (
					select j.id from integration_jobs j
					where j.provider='google_calendar' and j.entity_type='meeting'
					and ((j.status in ('pending','retry') and j.available_at<=clock_timestamp())
					     or (j.status='processing' and j.leased_until<=clock_timestamp()))
					and not exists (
						select 1 from integration_jobs older
						where older.provider=j.provider and older.entity_type=j.entity_type and older.entity_id=j.entity_id
						and older.entity_version<j.entity_version and older.status in ('pending','retry','processing')
					)
					order by j.available_at,j.id for update of j skip locked limit 1
				)
				update integration_jobs j set status='processing',attempts=j.attempts+1,
					lease_token=:token,leased_until=clock_timestamp()+interval '60 seconds',updated_at=clock_timestamp()
				from candidate where j.id=candidate.id
				returning j.id,j.entity_id,j.lease_token
				""").param("token", UUID.randomUUID().toString())
				.query((row, index) -> new Lease(row.getString(1), row.getString(2), row.getString(3))).optional();
	}

	@Transactional
	public boolean complete(Lease lease, String calendarId, String eventId, long version) {
		if (!finish(lease, "completed")) return false;
		jdbc.sql("""
				insert into calendar_links(meeting_id,calendar_id,external_event_id,synced_version,last_success_at)
				values (:meeting,:calendar,:event,:version,clock_timestamp())
				on conflict (meeting_id) do update set external_event_id=excluded.external_event_id,
					synced_version=excluded.synced_version,last_success_at=excluded.last_success_at,last_error_code=null
				where calendar_links.calendar_id=excluded.calendar_id
				and calendar_links.synced_version<=excluded.synced_version
				""").param("meeting", lease.meetingId()).param("calendar", calendarId)
				.param("event", eventId).param("version", version).update();
		jdbc.sql("""
				update integration_jobs set status='completed',last_error_code=null,updated_at=clock_timestamp()
				where provider='google_calendar' and entity_type='meeting' and entity_id=:meeting
				and entity_version<=:version and status in ('pending','retry')
				""").param("meeting", lease.meetingId()).param("version", version).update();
		return true;
	}

	boolean retry(Lease lease) {
		return finish(lease, "retry");
	}

	private boolean finish(Lease lease, String status) {
		return jdbc.sql("""
				update integration_jobs set status=:status,lease_token=null,leased_until=null,updated_at=clock_timestamp(),
					available_at=case when :status='retry' then clock_timestamp()+interval '30 seconds' else available_at end,
					last_error_code=case when :status='retry' then 'calendar_sync_failed' else null end
				where id=:id and lease_token=:token and status='processing' and leased_until>clock_timestamp()
				and provider='google_calendar' and entity_type='meeting'
				""").param("status", status).param("id", lease.id()).param("token", lease.token()).update() == 1;
	}

	record Lease(String id, String meetingId, String token) {}
}
