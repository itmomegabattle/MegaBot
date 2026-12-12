package ru.itmomegabattle.megabot.migration;

import static org.assertj.core.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;
import jakarta.servlet.http.Cookie;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.junit.jupiter.Testcontainers;
import ru.itmomegabattle.megabot.TestcontainersConfiguration;
import ru.itmomegabattle.megabot.auth.SessionService;

@Import(TestcontainersConfiguration.class)
@SpringBootTest(properties = "megabot.legacy-staging.enabled=true")
@AutoConfigureMockMvc
@ActiveProfiles("test")
@Testcontainers(disabledWithoutDocker = true)
class LegacySnapshotStagingIntegrationTests {
    @Autowired JdbcTemplate jdbc;
    @Autowired LegacySnapshotStaging staging;
    @Autowired PlatformTransactionManager transactions;
    @Autowired MockMvc mvc;
    @Autowired SessionService sessions;
    // Deliberately external/unverified Node state hash: archive integrity must not imply approval.
    static final String STATE_HASH = "a".repeat(64);
    static final String SOURCE = """
            {"users":[{"id":"synthetic","realName":"Ёжик 🐈"}],"meetings":[],"tasks":[],
             "settings":{"databaseRevision":7,"notificationDeliveries":[{"status":"unknown","text":"PRIVATE_SOURCE"}]},
             "availabilities":{"synthetic":{"weekStart":"2020-12-28","slots":{"0":[17]}}},
             "extension":{"must":"survive"}}
            """;

    @BeforeEach void clear() {
        jdbc.execute("""
                truncate migration_runs,users,faculties,competencies,work_events,app_settings,availability_week_metadata,
                    notification_deliveries,outbox_events,integration_jobs,audit_events cascade
                """);
    }
    static byte[] bytes(String value) { return value.getBytes(StandardCharsets.UTF_8); }
    static String sha(byte[] value) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value)); }
        catch (Exception error) { throw new AssertionError(error); }
    }
    LegacySnapshotStaging.Archive stage(byte[] source) { return staging.stage(source, sha(source), STATE_HASH, 7); }
    int count(String table) { return jdbc.queryForObject("select count(*) from " + table, Integer.class); }
    void emptyArchive() {
        for (var table : List.of("migration_runs", "legacy_snapshot_sources", "legacy_staging_records")) assertThat(count(table)).as(table).isZero();
    }

    @Test void archivalServiceRequiresExplicitOptIn() {
        var runner = new ApplicationContextRunner().withUserConfiguration(LegacySnapshotStaging.class)
                .withBean(JdbcTemplate.class, () -> jdbc);
        runner.run(context -> assertThat(context).doesNotHaveBean(LegacySnapshotStaging.class));
        runner.withPropertyValues("megabot.legacy-staging.enabled=false").run(context -> assertThat(context).doesNotHaveBean(LegacySnapshotStaging.class));
        runner.withPropertyValues("megabot.legacy-staging.enabled=true").run(context -> assertThat(context).hasSingleBean(LegacySnapshotStaging.class));
    }

    @Test
    @EnabledIfSystemProperty(named = "megabot.test.node-preflight", matches = "true")
    void recordsActualNodePreflightOnlyForTheSealedArchive(@TempDir Path directory) throws Exception {
        var taskFields = ",\"title\":\"Synthetic\",\"description\":\"\",\"sow\":\"\",\"priority\":\"normal\","
                + "\"tips\":[\"First\",\"Second\"],\"status\":\"completed\",\"assignedTo\":[\"profile\"],"
                + "\"competency\":\"Shared\",\"createdAt\":\"2026-10-01T00:00:00.000Z\","
                + "\"completedAt\":\"2026-10-02T00:00:00.000Z\",\"completedBy\":\"profile\",\"creatorId\":\"legacy-author\"}";
        var state = "{\"users\":[{\"id\":\"profile\",\"username\":\"sample\",\"realName\":\"Sample\",\"avatarSeed\":\"sample\","
                + "\"avatarDataUrl\":\"data:image/png;base64,iVBORw0KGgo=\","
                + "\"role\":\"faculty_helper\",\"facultyId\":\"legacy-faculty\",\"telegramId\":\"9223372036854775807\","
                + "\"birthday\":\"29.02\",\"competencies\":[\"Shared\"],\"primaryCompetency\":\"Shared\","
                + "\"active\":false,\"deactivatedAt\":\"2026-10-01T00:00:00.000Z\",\"deactivatedBy\":\"legacy-author\"}],"
                + "\"meetings\":[{\"id\":\"legacy-meeting\",\"title\":\"Synthetic Meeting\",\"date\":\"9.10.2026\","
                + "\"time\":\"9:05\",\"duration\":1.5,\"hostId\":\"profile\",\"participants\":[\"profile\"],"
                + "\"status\":\"completed\",\"audiencePolicy\":\"snapshot\",\"audienceUserIds\":[\"profile\"],"
                + "\"eventId\":\"legacy-event\",\"attendeeIds\":[\"profile\"],\"rsvpByUser\":{\"profile\":\"no\"}}],\"tasks\":["
                + "{\"id\":\"recent\",\"deadline\":\"9.10.2026\"" + taskFields + ","
                + "{\"id\":\"historical\",\"deadline\":\"2010-07-01\"" + taskFields
                + "],\"competencies\":[\"Shared\"],\"facultyCompetencies\":[\"Shared\"],"
                + "\"faculties\":[{\"id\":\"legacy-faculty\",\"name\":\"Legacy Faculty\"}],"
                + "\"events\":[{\"id\":\"legacy-event\",\"name\":\"Legacy Event\",\"status\":\"archived\","
                + "\"startsAt\":\"9.10.2026\",\"endsAt\":\"2026-10-12\",\"createdBy\":\"profile\",\"createdAt\":\"2026-10-01T00:00:00.000Z\"}],"
                + "\"availabilities\":{\"profile\":{\"userId\":\"profile\",\"weekStart\":\"2025-12-29\","
                + "\"slots\":{\"3\":[0,23],\"7\":[]},\"hardUnavailableDays\":[4],\"outWeekIndexes\":[2],"
                + "\"weekVersions\":{\"2026-01-19\":9}}},\"messages\":{},\"settings\":{\"databaseRevision\":7,"
                + "\"availabilityWeekStart\":\"2025-12-29\",\"availabilityWeekNames\":[\"Эта неделя\",\"Old label\"],"
                + "\"availabilityWeekMetadata\":{\"2026-01-19\":{\"name\":\"Dated\"}},"
                + "\"availabilityWeekCount\":3,\"availabilityActiveDays\":[0,6],\"availabilityStartHour\":12,\"availabilityEndHour\":20}}";
        var checksum = sha(bytes(state));
        var envelope = "{\"format\":1,\"revision\":7,\"checksum\":\"" + checksum + "\",\"state\":" + state + "}";
        var run = staging.stage(bytes(envelope), sha(bytes(envelope)), checksum, 7);
        var snapshot = Files.writeString(directory.resolve("snapshot.json"), envelope);
        var checkout = Path.of("..").toAbsolutePath().normalize();
        assertThatThrownBy(() -> staging.verifyNodePreflight(run.runId(), checkout, snapshot))
                .hasMessage("legacy_archive_not_ready");
        assertThat(staging.reconcile(run.runId()).differences()).isZero();
        assertThatThrownBy(() -> staging.normalizeTaskDeadlines(run.runId())).hasMessage("legacy_archive_not_verified");
        Files.writeString(snapshot, envelope.substring(0, envelope.length() - 1) + ",\"other\":true}");
        assertThatThrownBy(() -> staging.verifyNodePreflight(run.runId(), checkout, snapshot))
                .hasMessage("legacy_node_preflight_archive_mismatch");
        assertThat(jdbc.queryForObject("select statistics->>'nodeStateChecksumVerified' from migration_runs", String.class))
                .isEqualTo("false");
        Files.writeString(snapshot, envelope);
        assertThat(staging.verifyNodePreflight(run.runId(), checkout, snapshot)).isTrue();
        assertThat(jdbc.queryForObject("select statistics->'nodePreflight'->>'fileChecksum' from migration_runs", String.class))
                .isEqualTo(sha(bytes(envelope)));
        assertThat(jdbc.queryForObject("select status from migration_runs", String.class)).isEqualTo("started");
        var expected = new LegacySnapshotStaging.TaskDeadline("recent", "9.10.2026", Instant.parse("2026-10-09T20:59:59.999Z"));
        assertThat(staging.normalizeTaskDeadlines(run.runId())).containsExactly(expected);
        assertThat(staging.normalizeTaskDeadlines(run.runId())).containsExactly(expected);
        assertThat(jdbc.queryForList("select source_key,reason_code from migration_rejects"))
                .containsExactly(java.util.Map.of("source_key", "historical", "reason_code", "legacy_task_deadline_clock_review"));
        assertThat(count("tasks")).isZero();
        assertThat(count("outbox_events")).isZero();
        assertThatThrownBy(() -> staging.insertTargetCatalog(run.runId()))
                .isInstanceOf(org.springframework.transaction.IllegalTransactionStateException.class);
        var transaction = new TransactionTemplate(transactions);
        var firstIds = transaction.execute(status -> {
            staging.insertTargetCatalog(run.runId());
            staging.insertTargetUsers(run.runId());
            staging.insertTargetAvailability(run.runId());
            staging.insertTargetAvailabilitySettings(run.runId());
            assertThat(jdbc.queryForObject("""
                    select setting_value = '{"weekCount":3,"activeDays":[0,6],"firstHour":12,"lastHour":20}'::jsonb
                    from app_settings where setting_key='availability'
                    """, Boolean.class)).isTrue();
            assertThat(jdbc.queryForList("select week_start::text || ':' || title from availability_week_metadata", String.class))
                    .containsExactly("2026-01-19:Dated");
            assertThat(jdbc.queryForList("select day_date::text || ':' || status from availability_days order by day_date", String.class))
                    .containsExactly("2026-01-01:available", "2026-01-02:unavailable", "2026-01-05:unanswered");
            assertThat(jdbc.queryForList("select start_minute from availability_slots order by start_minute", Integer.class))
                    .containsExactly(0, 1380);
            assertThat(jdbc.queryForObject("select out_of_week from availability_weeks where week_start='2026-01-12'", Boolean.class)).isTrue();
            assertThat(jdbc.queryForObject("select version from availability_weeks where week_start='2026-01-19'", Long.class)).isEqualTo(9);
            staging.insertTargetEvents(run.runId());
            staging.insertTargetMeetings(run.runId());
            assertThat(jdbc.queryForMap("select status,event_id,duration_minutes,audience_mode from meetings where id='legacy-meeting'"))
                    .containsEntry("status", "completed").containsEntry("event_id", "legacy-event")
                    .containsEntry("duration_minutes", 90).containsEntry("audience_mode", "selected");
            assertThat(jdbc.queryForObject("select starts_at from meetings where id='legacy-meeting'", java.sql.Timestamp.class).toInstant())
                    .isEqualTo(Instant.parse("2026-10-09T06:05:00Z"));
            assertThat(jdbc.queryForMap("select user_id,rsvp,responded_at,legacy_source from meeting_invitations"))
                    .containsEntry("user_id", "profile").containsEntry("rsvp", "no")
                    .containsEntry("responded_at", null).containsEntry("legacy_source", true);
            assertThat(jdbc.queryForMap("select status,created_by from work_events where id='legacy-event'"))
                    .containsEntry("status", "archived").containsEntry("created_by", "profile");
            assertThat(jdbc.queryForObject("select starts_at from work_events where id='legacy-event'", java.sql.Timestamp.class).toInstant())
                    .isEqualTo(Instant.parse("2026-10-08T21:00:00Z"));
            var avatarBytes = java.util.Base64.getDecoder().decode("iVBORw0KGgo=");
            assertThat(jdbc.queryForMap("select mime,content,checksum from user_avatars where user_id='profile'"))
                    .containsEntry("mime", "image/png").containsEntry("checksum", sha(avatarBytes));
            assertThat(jdbc.queryForObject("select content from user_avatars where user_id='profile'", byte[].class))
                    .containsExactly(avatarBytes);
            assertThat(jdbc.queryForMap("""
                    select telegram_id,birthday_day,birthday_month,birthday_year,active,deactivated_by
                    from users where id='profile'
                    """)).containsEntry("telegram_id", Long.MAX_VALUE)
                    .containsEntry("birthday_day", 29).containsEntry("birthday_month", 2)
                    .containsEntry("birthday_year", null).containsEntry("active", false).containsEntry("deactivated_by", null);
            assertThat(jdbc.queryForMap("select faculty_id,faculty_role from faculty_memberships where user_id='profile'"))
                    .containsEntry("faculty_id", "legacy-faculty").containsEntry("faculty_role", "helper");
            assertThat(jdbc.queryForMap("""
                    select c.scope,uc.is_primary from user_competencies uc join competencies c on c.id=uc.competency_id
                    where uc.user_id='profile'
                    """)).containsEntry("scope", "faculty").containsEntry("is_primary", true);
            assertThat(jdbc.queryForObject("select name from faculties where id='legacy-faculty'", String.class))
                    .isEqualTo("Legacy Faculty");
            assertThat(jdbc.queryForList("select scope from competencies order by scope", String.class))
                    .containsExactly("core", "faculty");
            status.setRollbackOnly();
            return jdbc.queryForList("select id from competencies order by scope", String.class);
        });
        assertThat(count("faculties")).isZero();
        assertThat(count("users")).isZero();
        assertThat(count("user_avatars")).isZero();
        assertThat(count("work_events")).isZero();
        assertThat(count("meetings")).isZero();
        assertThat(count("meeting_invitations")).isZero();
        assertThat(count("availability_weeks")).isZero();
        assertThat(count("availability_days")).isZero();
        assertThat(count("availability_slots")).isZero();
        assertThat(count("availability_week_metadata")).isZero();
        transaction.executeWithoutResult(status -> {
            staging.insertTargetCatalog(run.runId());
            assertThat(jdbc.queryForList("select id from competencies order by scope", String.class)).isEqualTo(firstIds);
            status.setRollbackOnly();
        });
        var taskState = state.replace("2010-07-01", "2026-10-10").replace("\"databaseRevision\":7", "\"databaseRevision\":9")
                .replace("{\"id\":\"historical\",", "{\"id\":\"historical\",\"facultyId\":\"legacy-faculty\",\"version\":4,"
                        + "\"facultyWorkflow\":{\"schema\":1,\"phase\":\"completed\","
                        + "\"submission\":{\"version\":1,\"text\":\"Result\",\"submittedBy\":\"profile\",\"submittedAt\":\"2026-10-01T12:00:00.000Z\"},"
                        + "\"history\":[{\"version\":2,\"action\":\"start\",\"actorId\":\"profile\",\"at\":\"2026-10-01T10:00:00.000Z\"},"
                        + "{\"version\":3,\"action\":\"submit\",\"actorId\":\"profile\",\"at\":\"2026-10-01T12:00:00.000Z\",\"submissionVersion\":1,\"text\":\"Result\"},"
                        + "{\"version\":4,\"action\":\"accept\",\"actorId\":\"legacy-author\",\"at\":\"2026-10-02T00:00:00.000Z\",\"submissionVersion\":1}]},")
                .replace("\"messages\":{}", "\"messages\":{\"profile\":[{\"id\":\"legacy-message\",\"userId\":\"profile\","
                        + "\"sender\":\"bot\",\"text\":\"Archived history\",\"timestamp\":\"2026-10-01T09:00:00.000Z\","
                        + "\"buttons\":[{\"text\":\"Example\",\"action\":\"historical\"}]}]}")
                .replace("{\"id\":\"legacy-meeting\",", "{\"id\":\"legacy-meeting\",\"googleCalendarEventId\":\"legacy-calendar-event\",")
                .replace("\"databaseRevision\":9", "\"databaseRevision\":9,\"pendingImportantNotifications\":["
                        + "{\"id\":\"old-notice\",\"text\":\"Archived only\",\"silent\":false,\"attempts\":1,"
                        + "\"createdAt\":\"2026-10-01T09:00:00.000Z\"}]")
                .replace("{\"id\":\"recent\",", "{\"id\":\"recent\",\"reminders\":["
                        + "{\"id\":\"legacy-reminder\",\"type\":\"repeat\",\"value\":2,\"unit\":\"days\","
                        + "\"lastSentAt\":\"2026-10-02T00:00:00.000Z\"}],"
                        + "\"assigneeNotes\":{\"profile\":{\"coordinator\":\"Current note\",\"updatedAt\":\"2026-10-01T10:00:00.000Z\","
                        + "\"history\":[{\"id\":\"legacy-comment\",\"authorId\":\"deleted-author\","
                        + "\"side\":\"coordinator\",\"text\":\"Discussion\",\"createdAt\":\"2026-10-01T09:00:00.000Z\"}]}},"
                        + "\"completionComments\":{\"profile\":\"Done\"},");
        var taskChecksum = sha(bytes(taskState));
        var taskEnvelope = "{\"format\":1,\"revision\":9,\"checksum\":\"" + taskChecksum + "\",\"state\":" + taskState + "}";
        var taskRun = staging.stage(bytes(taskEnvelope), sha(bytes(taskEnvelope)), taskChecksum, 9);
        Files.writeString(snapshot, taskEnvelope);
        assertThat(staging.reconcile(taskRun.runId()).differences()).isZero();
        staging.verifyNodePreflight(taskRun.runId(), checkout, snapshot);
        var runtime = bytes("{\"version\":2,\"panels\":{},\"pendingSheetExports\":[\"profile\"],\"slotDrafts\":{}}");
        assertThat(staging.archiveRuntime(taskRun.runId(), runtime, sha(runtime))).isEqualTo(1);
        assertThat(staging.archiveRuntime(taskRun.runId(), runtime, sha(runtime))).isEqualTo(1);
        var changedRuntime = bytes("{\"version\":2,\"panels\":{},\"pendingSheetExports\":[]}");
        assertThatThrownBy(() -> staging.archiveRuntime(taskRun.runId(), changedRuntime, sha(runtime)))
                .hasMessage("legacy_runtime_checksum_mismatch");
        assertThatThrownBy(() -> staging.archiveRuntime(taskRun.runId(), changedRuntime, sha(changedRuntime)))
                .hasMessage("legacy_runtime_identity_conflict");
        assertThat(jdbc.queryForObject("select original_bytes from legacy_runtime_archives where migration_run_id=?",
                byte[].class, taskRun.runId())).containsExactly(runtime);
        assertThatThrownBy(() -> jdbc.update("update legacy_runtime_archives set pending_sheet_exports=0"))
                .isInstanceOf(DataAccessException.class);
        assertThatThrownBy(() -> staging.insertMappedTarget(taskRun.runId(), "source-calendar"))
                .hasMessage("legacy_target_review_required");
        assertThat(staging.reviewMappedTarget(taskRun.runId()))
                .containsExactlyInAnyOrderEntriesOf(java.util.Map.of("users", 0, "events", 0, "meetings", 0, "tasks", 0));
        transaction.executeWithoutResult(status -> {
            staging.insertTargetCatalog(taskRun.runId());
            staging.insertTargetUsers(taskRun.runId());
            staging.insertTargetTasks(taskRun.runId());
            assertThat(jdbc.queryForMap("select status,legacy_deadline,creator_id,completed_by from tasks where id='recent'"))
                    .containsEntry("status", "completed").containsEntry("legacy_deadline", "9.10.2026")
                    .containsEntry("creator_id", null).containsEntry("completed_by", "profile");
            assertThat(jdbc.queryForList("select text from task_tips where task_id='recent' order by position", String.class))
                    .containsExactly("First", "Second");
            assertThat(count("task_assignees")).isEqualTo(2);
            assertThat(count("task_competencies")).isEqualTo(2);
            assertThat(jdbc.queryForMap("""
                    select task_id,type,value,unit,active,enabled,next_due_at,last_sent_at
                    from task_reminders where id='legacy-reminder'
                    """)).containsEntry("task_id", "recent").containsEntry("type", "repeat").containsEntry("value", 2)
                    .containsEntry("unit", "days").containsEntry("active", false).containsEntry("enabled", true)
                    .containsEntry("next_due_at", null)
                    .containsEntry("last_sent_at", java.sql.Timestamp.from(Instant.parse("2026-10-02T00:00:00Z")));
            assertThat(count("task_reminder_occurrences")).isZero();
            assertThat(jdbc.queryForMap("select task_id,author_id,target_assignee_id,side,text,created_at from task_comments where id='legacy-comment'"))
                    .containsEntry("task_id", "recent").containsEntry("author_id", null)
                    .containsEntry("target_assignee_id", "profile").containsEntry("side", "coordinator").containsEntry("text", "Discussion")
                    .containsEntry("created_at", java.sql.Timestamp.from(Instant.parse("2026-10-01T09:00:00Z")));
            assertThat(jdbc.queryForMap("select author_id,text,task_version from task_comments where task_id='recent' and kind='completion'"))
                    .containsEntry("author_id", "profile").containsEntry("text", "Done").containsEntry("task_version", 0L);
            assertThat(jdbc.queryForMap("select target_assignee_id,text,created_at from task_comments where legacy_source='node_current_note'"))
                    .containsEntry("target_assignee_id", "profile").containsEntry("text", "Current note")
                    .containsEntry("created_at", java.sql.Timestamp.from(Instant.parse("2026-10-01T10:00:00Z")));
            assertThat(count("outbox_events")).isZero();
            status.setRollbackOnly();
        });
        assertThat(count("tasks")).isZero();
        assertThat(count("task_reminders")).isZero();
        assertThat(count("task_comments")).isZero();
        jdbc.update("insert into competencies(id,name,scope) values ('existing','Shared','core')");
        assertThatThrownBy(() -> transaction.executeWithoutResult(status -> staging.insertTargetCatalog(run.runId())))
                .isInstanceOf(DataAccessException.class);
        assertThat(count("faculties")).isZero();
        assertThat(jdbc.queryForList("select id from competencies", String.class)).containsExactly("existing");
        assertThat(count("outbox_events")).isZero();
        var invalidState = state.replace("iVBORw0KGgo=", "!invalid!").replace("\"databaseRevision\":7", "\"databaseRevision\":8")
                .replace("{\"id\":\"recent\",", "{\"id\":\"recent\",\"competencies\":[\"Absent competency\"],")
                .replace("\"createdBy\":\"profile\",\"createdAt\":\"2026-10-01T00:00:00.000Z\"", "\"createdBy\":\"profile\"")
                .replace("\"availabilityWeekMetadata\":{\"2026-01-19\":{\"name\":\"Dated\"}},", "")
                .replace("\"audiencePolicy\":\"snapshot\",", "");
        var invalidChecksum = sha(bytes(invalidState));
        var invalidEnvelope = "{\"format\":1,\"revision\":8,\"checksum\":\"" + invalidChecksum + "\",\"state\":" + invalidState + "}";
        var invalidRun = staging.stage(bytes(invalidEnvelope), sha(bytes(invalidEnvelope)), invalidChecksum, 8);
        Files.writeString(snapshot, invalidEnvelope);
        assertThat(staging.reconcile(invalidRun.runId()).differences()).isZero();
        staging.verifyNodePreflight(invalidRun.runId(), checkout, snapshot);
        assertThat(staging.reviewMeetings(invalidRun.runId())).isEqualTo(1);
        assertThat(staging.reviewMeetings(invalidRun.runId())).isEqualTo(1);
        assertThat(jdbc.queryForList("select reason_code from migration_rejects where migration_run_id=? and source_type='meetings'", String.class, invalidRun.runId()))
                .containsExactly("legacy_meeting_audience_requires_review");
        transaction.executeWithoutResult(status -> {
            staging.insertTargetAvailabilitySettings(invalidRun.runId());
            assertThat(jdbc.queryForList("select week_start::text || ':' || title from availability_week_metadata", String.class))
                    .containsExactly("2026-01-05:Old label");
            status.setRollbackOnly();
        });
        assertThat(staging.reviewUsers(invalidRun.runId())).isEqualTo(1);
        assertThat(staging.reviewUsers(invalidRun.runId())).isEqualTo(1);
        assertThat(jdbc.queryForList("select source_key,reason_code from migration_rejects where migration_run_id=? and source_type='users'", invalidRun.runId()))
                .containsExactly(java.util.Map.of("source_key", "profile", "reason_code", "invalid_legacy_avatar_data"));
        assertThat(staging.reviewEvents(invalidRun.runId())).isEqualTo(1);
        assertThat(staging.reviewEvents(invalidRun.runId())).isEqualTo(1);
        assertThat(jdbc.queryForList("select reason_code from migration_rejects where migration_run_id=? and source_type='events'", String.class, invalidRun.runId()))
                .containsExactly("legacy_event_missing_created_at");
        assertThatThrownBy(() -> transaction.executeWithoutResult(status -> staging.insertTargetEvents(invalidRun.runId())))
                .hasMessage("legacy_event_timestamp_requires_review");
        assertThatThrownBy(() -> transaction.executeWithoutResult(status -> staging.insertTargetUsers(invalidRun.runId())))
                .hasMessage("legacy_user_profile_requires_review");
        assertThat(count("users")).isZero();
        assertThat(staging.reviewMappedTarget(invalidRun.runId()))
                .containsExactlyInAnyOrderEntriesOf(java.util.Map.of("users", 1, "events", 1, "meetings", 1, "tasks", 2));
        assertThat(staging.reviewMappedTarget(invalidRun.runId()))
                .containsExactlyInAnyOrderEntriesOf(java.util.Map.of("users", 1, "events", 1, "meetings", 1, "tasks", 2));
        assertThat(jdbc.queryForObject("select count(*) from migration_rejects where migration_run_id=?", Integer.class, invalidRun.runId()))
                .isEqualTo(5);
        assertThat(jdbc.queryForObject("""
                select reason_code from migration_rejects where migration_run_id=? and source_type='tasks' and source_key='recent'
                """, String.class, invalidRun.runId())).isEqualTo("legacy_task_competency_missing");
        assertThatThrownBy(() -> staging.insertMappedTarget(invalidRun.runId())).hasMessage("legacy_run_has_rejects");

        jdbc.update("delete from competencies where id='existing'");
        jdbc.update("insert into app_settings(setting_key,setting_value) values ('availability','{}')");
        assertThatThrownBy(() -> staging.insertMappedTarget(taskRun.runId(), "source-calendar")).isInstanceOf(DataAccessException.class);
        for (var table : List.of("users", "faculties", "meetings", "tasks", "task_comments", "outbox_events"))
            assertThat(count(table)).as(table).isZero();
        assertThat(jdbc.queryForObject("select statistics->>'mappedTargetInserted' from migration_runs where id=?", String.class, taskRun.runId()))
                .isNull();
        jdbc.update("delete from app_settings where setting_key='availability'");

        jdbc.execute("create function test_skip_avatar() returns trigger language plpgsql as 'begin return null; end;'");
        jdbc.execute("create trigger test_skip_avatar before insert on user_avatars for each row execute function test_skip_avatar()");
        try {
            assertThatThrownBy(() -> staging.insertMappedTarget(taskRun.runId(), "source-calendar")).hasMessage("legacy_target_count_mismatch");
            assertThat(count("users")).isZero();
            assertThat(count("tasks")).isZero();
        } finally {
            jdbc.execute("drop trigger test_skip_avatar on user_avatars");
            jdbc.execute("drop function test_skip_avatar()");
        }
        jdbc.execute("create function test_change_task() returns trigger language plpgsql as 'begin new.title := ''changed''; return new; end;'");
        jdbc.execute("create trigger test_change_task before insert on tasks for each row execute function test_change_task()");
        try {
            assertThatThrownBy(() -> staging.insertMappedTarget(taskRun.runId(), "source-calendar")).hasMessage("legacy_target_hash_mismatch");
            assertThat(count("tasks")).isZero();
            assertThat(count("users")).isZero();
        } finally {
            jdbc.execute("drop trigger test_change_task on tasks");
            jdbc.execute("drop function test_change_task()");
        }
        jdbc.execute("create function test_change_rsvp() returns trigger language plpgsql as 'begin new.rsvp := ''yes''; return new; end;'");
        jdbc.execute("create trigger test_change_rsvp before insert on meeting_invitations for each row execute function test_change_rsvp()");
        try {
            assertThatThrownBy(() -> staging.insertMappedTarget(taskRun.runId(), "source-calendar")).hasMessage("legacy_target_hash_mismatch");
            assertThat(count("meetings")).isZero();
            assertThat(count("meeting_invitations")).isZero();
        } finally {
            jdbc.execute("drop trigger test_change_rsvp on meeting_invitations");
            jdbc.execute("drop function test_change_rsvp()");
        }
        assertThatThrownBy(() -> staging.insertMappedTarget(taskRun.runId())).hasMessage("legacy_source_calendar_required");
        assertThat(count("meetings")).isZero();
        assertThat(count("calendar_links")).isZero();
        jdbc.execute("create function test_shift_slot() returns trigger language plpgsql as 'begin if new.start_minute=0 then new.start_minute:=60; end if; return new; end;'");
        jdbc.execute("create trigger test_shift_slot before insert on availability_slots for each row execute function test_shift_slot()");
        try {
            assertThatThrownBy(() -> staging.insertMappedTarget(taskRun.runId(), "source-calendar"))
                    .hasMessage("legacy_target_hash_mismatch");
            assertThat(count("availability_slots")).isZero();
        } finally {
            jdbc.execute("drop trigger test_shift_slot on availability_slots");
            jdbc.execute("drop function test_shift_slot()");
        }
        assertThat(staging.insertMappedTarget(taskRun.runId(), "source-calendar")).isTrue();
        assertThat(staging.insertMappedTarget(taskRun.runId(), "source-calendar")).isFalse();
        assertThatThrownBy(() -> staging.insertMappedTarget(taskRun.runId(), "other-calendar"))
                .hasMessage("legacy_calendar_identity_conflict");
        assertThat(jdbc.queryForMap("select calendar_id,external_event_id,synced_version,last_success_at from calendar_links"))
                .containsEntry("calendar_id", "source-calendar").containsEntry("external_event_id", "legacy-calendar-event")
                .containsEntry("synced_version", -1L).containsEntry("last_success_at", null);
        assertThat(jdbc.queryForObject("""
                select statistics->'mappedTargetCounts' = '{"users":1,"avatars":1,"meetings":1,"tasks":2,"events":1,"faculties":1,"botMessages":1}'::jsonb
                from migration_runs where id=?
                """, Boolean.class, taskRun.runId())).isTrue();
        assertThat(count("users")).isEqualTo(1);
        assertThat(jdbc.queryForObject("""
                select length(statistics->'mappedTargetHashesV1'->>'task_content') from migration_runs where id=?
                """, Integer.class, taskRun.runId())).isEqualTo(64);
        assertThat(count("meetings")).isEqualTo(1);
        assertThat(count("tasks")).isEqualTo(2);
        assertThat(jdbc.queryForObject("""
                select legacy_faculty_workflow->>'phase' from tasks where id='historical'
                """, String.class)).isEqualTo("completed");
        assertThat(jdbc.queryForObject("""
                select jsonb_array_length(legacy_faculty_workflow->'history') from tasks where id='historical'
                """, Integer.class)).isEqualTo(3);
        assertThat(count("task_comments")).isEqualTo(3);
        assertThat(count("outbox_events")).isZero();
        assertThat(count("integration_jobs")).isZero();
        assertThat(count("notification_deliveries")).isZero();
        var yearlessState = state.replace("\"9.10.2026\"", "\"9.10\"")
                .replace("\"databaseRevision\":7", "\"databaseRevision\":10");
        var yearlessHash = sha(bytes(yearlessState));
        var yearlessEnvelope = "{\"format\":1,\"revision\":10,\"checksum\":\"" + yearlessHash + "\",\"state\":" + yearlessState + "}";
        var yearless = bytes(yearlessEnvelope);
        var rejected = staging.stage(yearless, sha(yearless), yearlessHash, 10);
        assertThat(staging.reconcile(rejected.runId()).differences()).isZero();
        Files.writeString(snapshot, yearlessEnvelope);
        assertThat(staging.verifyNodePreflight(rejected.runId(), checkout, snapshot)).isFalse();
        assertThat(jdbc.queryForObject("select status from migration_runs where id=?", String.class, rejected.runId())).isEqualTo("rejected");
        assertThat(jdbc.queryForObject("select reason_code from migration_rejects where migration_run_id=?", String.class, rejected.runId()))
                .isEqualTo("invalid_legacy_date");
        assertThat(jdbc.queryForMap("select user_id,sender,text,occurred_at from bot_messages where id='legacy-message'"))
                .containsEntry("user_id", "profile").containsEntry("sender", "bot").containsEntry("text", "Archived history")
                .containsEntry("occurred_at", java.sql.Timestamp.from(Instant.parse("2026-10-01T09:00:00Z")));
        jdbc.update("insert into users(id,username,real_name,role,registered) values ('test-reviewer','reviewer','Reviewer','admin',true)");
        var cookie = new Cookie("megabot_session", sessions.rotateFor("test-reviewer").rawToken());
        mvc.perform(get("/api/state").cookie(cookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.tasks.length()").value(2))
                .andExpect(jsonPath("$.meetings[0].id").value("legacy-meeting"))
                .andExpect(jsonPath("$.meetings[0].rsvpByUser.profile").value("no"))
                .andExpect(jsonPath("$.events[0].id").value("legacy-event"))
                .andExpect(jsonPath("$.settings.availabilityWeekCount").value(3));
        assertThat(jdbc.queryForObject("""
                select statistics->'archivedRuntimeCounts' = '{"pendingImportantNotifications":1}'::jsonb
                from migration_runs where id=?
                """, Boolean.class, taskRun.runId())).isTrue();
    }

    @Test void deadlineNormalizationRequiresAnUnambiguousFullDate() {
        for (var invalid : List.of("09.10", "09.10.26", "2026-02-29", "31.04.2026", "0000-01-01"))
            assertThatThrownBy(() -> LegacySnapshotStaging.normalizeDeadline(invalid)).hasMessage("invalid_legacy_task_deadline");
        assertThat(LegacySnapshotStaging.normalizeDeadline("2028-02-29")).isEqualTo(Instant.parse("2028-02-29T20:59:59.999Z"));
    }

    @Test void reconciliationComparesOriginalWithoutApprovingOrProducingWork() {
        var archive = stage(bytes(SOURCE));
        assertThat(staging.reconcile(archive.runId())).isEqualTo(new LegacySnapshotStaging.Reconciliation(4, 4, 0));
        assertThat(staging.reconcile(archive.runId()).differences()).isZero();
        assertThat(jdbc.queryForObject("select sealed from legacy_snapshot_sources", Boolean.class)).isTrue();
        assertThatThrownBy(() -> jdbc.update("update legacy_snapshot_sources set sealed=false"))
                .hasMessageContaining("immutable_legacy_snapshot_source");
        assertThat(stage(bytes(SOURCE)).reused()).isTrue();
        assertThat(jdbc.queryForObject("select status from migration_runs", String.class)).isEqualTo("started");
        for (var table : List.of("migration_rejects", "users", "notification_deliveries", "outbox_events", "integration_jobs")) assertThat(count(table)).isZero();
        clear();
        var recovery = "{\"format\":1,\"revision\":7,\"checksum\":\"" + STATE_HASH + "\",\"state\":" + SOURCE + "}";
        assertThat(staging.reconcile(stage(bytes(recovery)).runId()).differences()).isZero();
    }

    @Test void extraRecordIsDurablyRejectedWithoutExposingSourceAndCannotBeReapproved() {
        var archive = stage(bytes(SOURCE));
        jdbc.update("insert into legacy_staging_records values (?,'state_field','injected','{}')", archive.runId());
        assertThat(staging.reconcile(archive.runId())).isEqualTo(new LegacySnapshotStaging.Reconciliation(4, 5, 1));
        assertThat(jdbc.queryForObject("select status from migration_runs", String.class)).isEqualTo("rejected");
        assertThat(jdbc.queryForObject("select sealed from legacy_snapshot_sources", Boolean.class)).isFalse();
        assertThat(jdbc.queryForObject("select source_fragment from migration_rejects", String.class)).isNull();
        assertThatThrownBy(() -> staging.reconcile(archive.runId())).hasMessage("legacy_run_not_started");
        assertThat(count("migration_rejects")).isEqualTo(1);
    }

    @Test void reconciliationRollbackIsAtomicAndTerminalRunsAreProtected() {
        var archive = stage(bytes(SOURCE));
        jdbc.update("insert into legacy_staging_records values (?,'state_field','injected','{}')", archive.runId());
        assertThatThrownBy(() -> new TransactionTemplate(transactions).executeWithoutResult(status -> {
            staging.reconcile(archive.runId()); jdbc.execute("select 1/0");
        })).isInstanceOf(DataAccessException.class);
        assertThat(count("migration_rejects")).isZero();
        assertThat(jdbc.queryForObject("select status from migration_runs", String.class)).isEqualTo("started");
        jdbc.update("update migration_runs set status='validated'");
        assertThatThrownBy(() -> staging.reconcile(archive.runId())).hasMessage("legacy_run_not_started");
        assertThatThrownBy(() -> staging.reconcile("missing")).hasMessage("legacy_run_not_found");
    }

    @Test void missingAndChangedFragmentsAreDetectedIndependentlyOfStoredCounts() {
        for (var corruption : List.of("delete from legacy_staging_records where source_type='users'",
                "update legacy_staging_records set source_fragment='{}' where source_type='users'")) {
            clear(); var archive = stage(bytes(SOURCE));
            // Synthetic fixture only: simulate privileged corruption of otherwise immutable rows.
            jdbc.execute("alter table legacy_staging_records disable trigger user");
            try { jdbc.execute(corruption); }
            finally { jdbc.execute("alter table legacy_staging_records enable trigger user"); }
            assertThat(staging.reconcile(archive.runId()).differences()).isEqualTo(1);
            assertThat(count("migration_rejects")).isEqualTo(1);
        }
    }

    @Test void originalNumericPrecisionSurvivesStagingAndIndependentReconciliation() {
        var source = SOURCE.replace("\"must\":\"survive\"", "\"number\":0.12345678901234567890123456789");
        var archive = stage(bytes(source));
        assertThat(staging.reconcile(archive.runId()).differences()).isZero();
        assertThat(jdbc.queryForObject("select status from migration_runs", String.class)).isEqualTo("started");
    }

    @Test void reconciliationBlocksConcurrentInsertAndCommitKeepsArchiveSealed() throws Exception {
        var archive = stage(bytes(SOURCE));
        try (var worker = Executors.newSingleThreadExecutor()) {
            new TransactionTemplate(transactions).executeWithoutResult(status -> {
                assertThat(staging.reconcile(archive.runId()).differences()).isZero();
                var blocked = worker.submit(() -> {
                    try {
                        new TransactionTemplate(transactions).executeWithoutResult(other -> {
                            jdbc.execute("set local lock_timeout='500ms'");
                            jdbc.update("insert into legacy_staging_records values (?,'state_field','concurrent','{}')", archive.runId());
                        });
                        return "unexpected_insert";
                    } catch (DataAccessException failure) {
                        assertThat(failure.getMostSpecificCause()).isInstanceOf(java.sql.SQLException.class);
                        return ((java.sql.SQLException) failure.getMostSpecificCause()).getSQLState();
                    }
                });
                try { assertThat(blocked.get(30, TimeUnit.SECONDS)).isEqualTo("55P03"); }
                catch (Exception failure) { throw new AssertionError(failure); }
                assertThat(count("legacy_staging_records")).isEqualTo(4);
                assertThat(count("migration_rejects")).isZero();
            });
            assertThatThrownBy(() -> jdbc.update(
                    "insert into legacy_staging_records values (?,'state_field','concurrent','{}')", archive.runId()))
                    .hasMessageContaining("legacy_archive_sealed");
        }
        assertThat(staging.reconcile(archive.runId()).differences()).isZero();
    }

    @Test void callerRollbackKeepsArchiveOpenForReconciliation() {
        var archive = stage(bytes(SOURCE));
        new TransactionTemplate(transactions).executeWithoutResult(status -> {
            assertThat(staging.reconcile(archive.runId()).differences()).isZero();
            status.setRollbackOnly();
        });
        assertThat(jdbc.queryForObject("select sealed from legacy_snapshot_sources", Boolean.class)).isFalse();
        jdbc.update("insert into legacy_staging_records values (?,'state_field','after_rollback','{}')", archive.runId());
        assertThat(staging.reconcile(archive.runId()).differences()).isEqualTo(1);
    }

    @Test void reconciliationRejectsCallerWithAnOlderTransactionSnapshot() {
        var archive = stage(bytes(SOURCE));
        var caller = new TransactionTemplate(transactions);
        caller.setIsolationLevel(org.springframework.transaction.TransactionDefinition.ISOLATION_REPEATABLE_READ);
        assertThatThrownBy(() -> caller.execute(status -> staging.reconcile(archive.runId())))
                .hasMessage("legacy_reconciliation_requires_read_committed");
        assertThat(jdbc.queryForObject("select sealed from legacy_snapshot_sources", Boolean.class)).isFalse();
    }

    @Test void concurrentMismatchAssessmentsCommitExactlyOneReject() throws Exception {
        var archive = stage(bytes(SOURCE));
        jdbc.update("insert into legacy_staging_records values (?,'state_field','extra','{}')", archive.runId());
        var ready = new CountDownLatch(2); var start = new CountDownLatch(1);
        java.util.concurrent.Callable<String> assess = () -> {
            ready.countDown();
            if (!start.await(30, TimeUnit.SECONDS)) throw new AssertionError("assessment_start_timeout");
            try { assertThat(staging.reconcile(archive.runId()).differences()).isEqualTo(1); return "rejected"; }
            catch (IllegalArgumentException terminal) { return terminal.getMessage(); }
        };
        try (var workers = Executors.newFixedThreadPool(2)) {
            var first = workers.submit(assess); var second = workers.submit(assess);
            try {
                assertThat(ready.await(30, TimeUnit.SECONDS)).isTrue(); start.countDown();
                assertThat(List.of(first.get(30, TimeUnit.SECONDS), second.get(30, TimeUnit.SECONDS)))
                        .containsExactlyInAnyOrder("rejected", "legacy_run_not_started");
            } finally { start.countDown(); }
        }
        assertThat(count("migration_rejects")).isEqualTo(1);
        assertThat(jdbc.queryForObject("select status from migration_runs", String.class)).isEqualTo("rejected");
    }

    @Test void preservesOriginalBytesOpaqueFieldsAndDoesNotApproveOrProduceWork() {
        var source = bytes(SOURCE); var copy = source.clone();
        var result = stage(source);
        assertThat(result.reused()).isFalse(); assertThat(result.stagedRecords()).isEqualTo(4);
        assertThat(source).isEqualTo(copy);
        assertThat(jdbc.queryForObject("select original_bytes from legacy_snapshot_sources", byte[].class)).isEqualTo(copy);
        assertThat(jdbc.queryForObject("select file_checksum from legacy_snapshot_sources", String.class)).isEqualTo(sha(copy));
        assertThat(jdbc.queryForObject("select status from migration_runs", String.class)).isEqualTo("started");
        assertThat(jdbc.queryForObject("select statistics->>'nodeStateChecksumVerified' from migration_runs", String.class)).isEqualTo("false");
        assertThat(jdbc.queryForObject("select source_fragment->>'must' from legacy_staging_records where source_key='extension'", String.class)).isEqualTo("survive");
        for (var table : List.of("users", "meetings", "tasks", "notification_deliveries", "outbox_events", "integration_jobs", "audit_events", "migration_rejects"))
            assertThat(count(table)).as(table).isZero();
    }

    @Test void duplicateArchiveIsIdempotentAndOriginalIsImmutableInPostgres() {
        var first = stage(bytes(SOURCE)); var repeat = stage(bytes(SOURCE));
        assertThat(repeat.runId()).isEqualTo(first.runId()); assertThat(repeat.reused()).isTrue();
        assertThat(count("migration_runs")).isEqualTo(1); assertThat(count("legacy_staging_records")).isEqualTo(4);
        assertThatThrownBy(() -> jdbc.update("update legacy_snapshot_sources set original_bytes=original_bytes")).isInstanceOf(DataAccessException.class);
        assertThatThrownBy(() -> jdbc.update("delete from legacy_staging_records")).isInstanceOf(DataAccessException.class);
        assertThatThrownBy(() -> jdbc.update("delete from migration_runs")).isInstanceOf(DataAccessException.class);
        assertThatThrownBy(() -> jdbc.update("update migration_runs set source_revision='8'")).isInstanceOf(DataAccessException.class);
        jdbc.update("update migration_runs set status='validated'");
        assertThat(stage(bytes(SOURCE)).reused()).isTrue();
        assertThat(jdbc.queryForObject("select status from migration_runs", String.class)).isEqualTo("validated");
        assertThat(jdbc.queryForObject("select original_bytes from legacy_snapshot_sources", byte[].class)).isEqualTo(bytes(SOURCE));
    }

    @Test void sameLedgerIdentityCannotReplaceFileOrReuseUnrelatedLedgerRun() {
        var original = stage(bytes(SOURCE));
        assertThatThrownBy(() -> stage(bytes(SOURCE + " "))).isInstanceOf(IllegalArgumentException.class).hasMessage("legacy_source_identity_conflict");
        assertThat(stage(bytes(SOURCE)).runId()).isEqualTo(original.runId());
        clear();
        jdbc.update("insert into migration_runs(id,source_revision,source_checksum,status) values ('existing','7',?,'validated')", STATE_HASH);
        assertThatThrownBy(() -> stage(bytes(SOURCE))).isInstanceOf(IllegalArgumentException.class).hasMessage("legacy_run_without_archive");
        assertThat(count("migration_runs")).isEqualTo(1); assertThat(count("legacy_snapshot_sources")).isZero();
        assertThat(jdbc.queryForObject("select status from migration_runs", String.class)).isEqualTo("validated");
    }

    @Test void malformedBytesMetadataDuplicateJsonAndEntityIdsFailBeforeWrites() {
        for (var source : List.of(bytes("{"), bytes(SOURCE + "{}"), bytes("\uFEFF" + SOURCE),
                bytes(SOURCE.replace("\"databaseRevision\":7", "\"databaseRevision\":7,\"databaseRevision\":7")),
                bytes(SOURCE.replace("\"users\":[{\"id\":\"synthetic\",\"realName\":\"Ёжик 🐈\"}]", "\"users\":[{\"id\":\"same\"},{\"id\":\"same\"}]")),
                new byte[] {123,34,(byte)255,34,58,49,125})) {
            assertThatThrownBy(() -> stage(source)).isInstanceOf(IllegalArgumentException.class);
            emptyArchive();
        }
        assertThatThrownBy(() -> staging.stage(bytes(SOURCE), "0".repeat(64), STATE_HASH, 7)).hasMessage("legacy_file_checksum_mismatch");
        assertThatThrownBy(() -> staging.stage(bytes(SOURCE), sha(bytes(SOURCE)), STATE_HASH, 8)).hasMessage("legacy_source_revision_mismatch");
        assertThatThrownBy(() -> staging.stage(bytes(SOURCE), sha(bytes(SOURCE)), "bad", 7)).hasMessage("invalid_legacy_source_metadata");
        emptyArchive();
    }

    @Test void recoveryEnvelopeMustMatchExternalRevisionAndChecksum() {
        var recovery = "{\"format\":1,\"revision\":7,\"checksum\":\"" + STATE_HASH + "\",\"state\":" + SOURCE + "}";
        assertThat(stage(bytes(recovery)).stagedRecords()).isEqualTo(4);
        assertThat(jdbc.queryForObject("select source_kind from legacy_snapshot_sources", String.class)).isEqualTo("recovery-record-v1");
        for (var invalid : List.of(recovery.replace("\"format\":1", "\"format\":2"), recovery.replace("\"revision\":7", "\"revision\":8"), recovery.replace(STATE_HASH, "b".repeat(64)))) {
            clear(); assertThatThrownBy(() -> stage(bytes(invalid))).hasMessage("invalid_legacy_recovery_envelope"); emptyArchive();
        }
    }

    @Test void failedBatchAndCallerTransactionRollbackLeaveNoPartialArchiveAndPermitRetry() {
        jdbc.execute("alter table legacy_staging_records add constraint reject_fixture_users check(source_type<>'users')");
        try { assertThatThrownBy(() -> stage(bytes(SOURCE))).isInstanceOf(DataAccessException.class); }
        finally { jdbc.execute("alter table legacy_staging_records drop constraint reject_fixture_users"); }
        emptyArchive();
        assertThatThrownBy(() -> new TransactionTemplate(transactions).executeWithoutResult(status -> {
            stage(bytes(SOURCE)); jdbc.execute("select 1/0");
        })).isInstanceOf(DataAccessException.class);
        emptyArchive(); assertThat(stage(bytes(SOURCE)).reused()).isFalse();
    }

    @Test void concurrentSameSourceCreatesOneArchiveAndReturnsSameRun() throws Exception {
        var start = new CountDownLatch(1);
        try (var workers = Executors.newFixedThreadPool(2)) {
            var one = workers.submit(() -> { start.await(); return stage(bytes(SOURCE)); });
            var two = workers.submit(() -> { start.await(); return stage(bytes(SOURCE)); });
            start.countDown();
            var first = one.get(30, TimeUnit.SECONDS); var second = two.get(30, TimeUnit.SECONDS);
            assertThat(first.runId()).isEqualTo(second.runId()); assertThat(first.reused()).isNotEqualTo(second.reused());
        }
        assertThat(count("migration_runs")).isEqualTo(1); assertThat(count("legacy_snapshot_sources")).isEqualTo(1);
        assertThat(count("legacy_staging_records")).isEqualTo(4);
    }

    @Test void databaseRejectsIncorrectByteChecksumIndependentlyOfJava() {
        jdbc.update("insert into migration_runs(id,source_revision,source_checksum,status) values ('direct','7',?,'started')", STATE_HASH);
        assertThatThrownBy(() -> jdbc.update("insert into legacy_snapshot_sources(migration_run_id,file_checksum,source_kind,original_bytes) values ('direct',?,'sheets-backup-state',?)", "0".repeat(64), bytes(SOURCE)))
                .isInstanceOf(DataAccessException.class);
        assertThat(count("legacy_snapshot_sources")).isZero();
    }

    @Test void postgresJsonbTextAdmissionRejectsNulAndUnpairedSurrogatesButPreservesValidUnicode() {
        for (var invalid : List.of("\"\\u0000\"", "\"\\ud800\"", "\"\\udc00\"", "{\"\\u0000\":1}"))
            assertThatThrownBy(() -> jdbc.queryForObject("select cast(? as jsonb)::text", String.class, invalid))
                    .isInstanceOf(DataAccessException.class);
        for (var valid : List.of("\"Ёжик 🐈 é\"", "\"\\\\u0000\"", "\"\\ud7ff\\ue000\""))
            assertThat(jdbc.queryForObject("select cast(? as jsonb)::text", String.class, valid)).isNotBlank();
        emptyArchive();
    }
}
