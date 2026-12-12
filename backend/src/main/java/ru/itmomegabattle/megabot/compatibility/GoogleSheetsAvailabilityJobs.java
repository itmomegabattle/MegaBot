package ru.itmomegabattle.megabot.compatibility;

import java.time.OffsetDateTime;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

@Repository
class GoogleSheetsAvailabilityJobs {
	private final JdbcClient jdbc;

	GoogleSheetsAvailabilityJobs(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	Optional<Lease> claim() {
		return claim("availability_webhook");
	}

	Optional<Lease> claim(String type) {
		return jdbc.sql("""
				with candidate as (
					select j.id from integration_jobs j
					where j.provider='google_sheets' and j.entity_type=:type
					and ((j.status in ('pending','retry') and j.available_at<=clock_timestamp())
					     or (j.status='processing' and j.leased_until<=clock_timestamp()))
					and (:type='availability_webhook' or not exists (
						select 1 from integration_jobs older where older.provider=j.provider
						and older.entity_type=j.entity_type and older.entity_id=j.entity_id
						and older.entity_version<j.entity_version and older.status in ('pending','retry','processing')))
					order by j.available_at,j.id for update of j skip locked limit 1
				)
				update integration_jobs j set status='processing',attempts=j.attempts+1,
					lease_token=:token,leased_until=clock_timestamp()+interval '60 seconds',updated_at=clock_timestamp()
				from candidate where j.id=candidate.id
				returning j.id,j.lease_token,j.payload::text,j.created_at
				""").param("type", type).param("token", UUID.randomUUID().toString())
				.query((row, index) -> new Lease(row.getString(1), row.getString(2), row.getString(3),
						row.getObject(4, OffsetDateTime.class))).optional();
	}

	@Transactional
	public boolean apply(Lease lease, Runnable writeAvailability) {
		return apply(lease, "availability_webhook", writeAvailability);
	}

	@Transactional
	public boolean apply(Lease lease, String type, Runnable writeAvailability) {
		boolean owns = jdbc.sql("""
				select 1 from integration_jobs where id=:id and lease_token=:token and status='processing'
				and provider='google_sheets' and entity_type=:type
				and leased_until>clock_timestamp() for update
				""").param("id", lease.id()).param("token", lease.token()).param("type", type)
				.query(Integer.class).optional().isPresent();
		if (!owns) return false;
		writeAvailability.run();
		int completed = jdbc.sql("""
				update integration_jobs set status='completed',lease_token=null,leased_until=null,last_error_code=null,
					updated_at=clock_timestamp()
				where id=:id and lease_token=:token and status='processing' and leased_until>clock_timestamp()
				""").param("id", lease.id()).param("token", lease.token()).update();
		if (completed != 1) throw new IllegalStateException("sheets_job_lease_expired");
		return true;
	}

	boolean retry(Lease lease) {
		return jdbc.sql("""
				update integration_jobs set status='retry',available_at=clock_timestamp()+interval '30 seconds',
					lease_token=null,leased_until=null,last_error_code='sheets_read_failed',updated_at=clock_timestamp()
				where id=:id and lease_token=:token and status='processing' and leased_until>clock_timestamp()
				""").param("id", lease.id()).param("token", lease.token()).update() == 1;
	}

	void conflict(Lease lease) {
		jdbc.sql("""
				update integration_jobs set status='failed',lease_token=null,leased_until=null,
					last_error_code='sheets_version_conflict',updated_at=clock_timestamp()
				where id=:id and lease_token=:token and status='processing' and leased_until>clock_timestamp()
				""").param("id", lease.id()).param("token", lease.token()).update();
	}

	record Lease(String id, String token, String payload, OffsetDateTime queuedAt) {}
}
