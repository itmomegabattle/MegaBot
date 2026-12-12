package ru.itmomegabattle.megabot.migration;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.DateTimeException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.time.format.ResolverStyle;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Disabled by default; archives untrusted source, never validates or applies a migration. */
@Service
@ConditionalOnProperty(name = "megabot.legacy-staging.enabled", havingValue = "true")
public class LegacySnapshotStaging {
    private final JdbcTemplate jdbc;
    private final JsonMapper json = JsonMapper.builder().enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS, DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS).build();

    LegacySnapshotStaging(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    public record Archive(String runId, boolean reused, int stagedRecords) {}
    public record Reconciliation(int expectedRecords, int actualRecords, int differences) {}
    public record TaskDeadline(String sourceId, String legacyDeadline, Instant dueAt) {}
    private static final ZoneId MOSCOW = ZoneId.of("Europe/Moscow");
    private static final LocalTime END_OF_DAY = LocalTime.MAX.truncatedTo(java.time.temporal.ChronoUnit.MILLIS);
    private static final DateTimeFormatter DOTTED_DATE =
            DateTimeFormatter.ofPattern("d.M.uuuu", java.util.Locale.ROOT).withResolverStyle(ResolverStyle.STRICT);
    private record Identity(String status, long revision, String stateChecksum, String fileChecksum, String kind, boolean sealed) {}
    private record Row(String type, String key, String fragment) {}

    /** Runs target validation in a transaction that can commit rejects without inserting target rows. */
    @Transactional
    public Map<String, Integer> reviewMappedTarget(String runId) {
        lockVerifiedArchive(runId);
        var findings = Map.of("users", reviewUsers(runId), "events", reviewEvents(runId),
                "meetings", reviewMeetings(runId), "tasks", reviewTasks(runId));
        jdbc.update("""
                update migration_runs set statistics=statistics || cast(? as jsonb) where id=?
                """, json.writeValueAsString(Map.of("mappedTargetReviewV1", findings)), runId);
        return findings;
    }

    /** Archives the separately exported chat runtime state without replaying it. */
    @Transactional
    public int archiveRuntime(String runId, byte[] original, String fileChecksum) {
        lockVerifiedArchive(runId);
        if (original == null || original.length < 2 || original.length > 64 * 1024 * 1024 || !hash(fileChecksum))
            throw reject("invalid_legacy_runtime_metadata");
        var bytes = original.clone();
        if (!checksum(bytes).equals(fileChecksum)) throw reject("legacy_runtime_checksum_mismatch");
        JsonNode root;
        try {
            var raw = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
            root = json.readTree(raw);
        } catch (CharacterCodingException | RuntimeException invalid) {
            throw reject("invalid_legacy_runtime_json");
        }
        if (root == null || !root.isObject() || !integerEquals(root.path("version"), 2) || !root.path("panels").isObject())
            throw reject("invalid_legacy_runtime_format");
        var pending = root.path("pendingSheetExports");
        if (!pending.isMissingNode() && !pending.isArray()) throw reject("invalid_legacy_sheet_exports");
        var ids = new HashSet<String>();
        for (var id : pending)
            if (!id.isString() || id.asText().isBlank() || !ids.add(id.asText())) throw reject("invalid_legacy_sheet_exports");
        jdbc.update("""
                insert into legacy_runtime_archives(migration_run_id,file_checksum,original_bytes,pending_sheet_exports)
                values (?,?,?,?) on conflict(migration_run_id) do nothing
                """, runId, fileChecksum, bytes, ids.size());
        if (!fileChecksum.equals(jdbc.queryForObject("select file_checksum from legacy_runtime_archives where migration_run_id=?",
                String.class, runId))) throw reject("legacy_runtime_identity_conflict");
        return ids.size();
    }

    /** Imports the mapped entities together. The full migration still requires runtime reconciliation. */
    @Transactional
    boolean insertMappedTarget(String runId) {
        return insertMappedTarget(runId, null);
    }

    @Transactional
    boolean insertMappedTarget(String runId, String sourceCalendarId) {
        lockVerifiedArchive(runId);
        var previous = jdbc.queryForObject("select statistics::text from migration_runs where id=?", String.class, runId);
        var marker = json.readTree(previous);
        var calendarHash = sourceCalendarId == null ? "" : checksum(sourceCalendarId.getBytes(StandardCharsets.UTF_8));
        if (trueFlag(marker, "mappedTargetInserted")) {
            if (!calendarHash.equals(marker.path("mappedCalendarHash").asText("")))
                throw reject("legacy_calendar_identity_conflict");
            return false;
        }
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
                select exists(select 1 from migration_rejects where migration_run_id=?)
                """, Boolean.class, runId))) throw reject("legacy_run_has_rejects");
        var review = marker.path("mappedTargetReviewV1");
        if (!review.isObject() || !Set.of("users", "events", "meetings", "tasks").stream()
                .allMatch(entity -> integerEquals(review.path(entity), 0)))
            throw reject("legacy_target_review_required");

        insertTargetCatalog(runId);
        insertTargetUsers(runId);
        insertTargetMessages(runId);
        insertTargetEvents(runId);
        insertTargetAvailability(runId);
        insertTargetMeetings(runId);
        insertCalendarLinks(runId, sourceCalendarId);
        insertTargetTasks(runId);
        insertTargetAvailabilitySettings(runId);
        var counts = verifyMappedCounts(runId);
        var hashes = verifyMappedHashes(runId);
        var runtime = verifyRuntimeQuarantine(runId);
        jdbc.update("""
                update migration_runs set statistics=statistics || cast(? as jsonb) where id=?
                """, json.writeValueAsString(Map.of("mappedTargetInserted", true, "mappedTargetCounts", counts,
                "mappedTargetHashesV1", hashes, "archivedRuntimeCounts", runtime, "mappedCalendarHash", calendarHash)), runId);
        return true;
    }

    private void insertTargetMessages(String runId) {
        jdbc.update("""
                insert into bot_messages(id,user_id,sender,text,buttons,occurred_at)
                select message->>'id',owner,message->>'sender',message->>'text',
                    message->'buttons',(message->>'timestamp')::timestamptz
                from legacy_staging_records
                cross join lateral jsonb_each(source_fragment) as owners(owner,messages)
                cross join lateral jsonb_array_elements(messages) as entries(message)
                where migration_run_id=? and source_type='state_field' and source_key='messages'
                """, runId);
    }

    private void insertCalendarLinks(String runId, String sourceCalendarId) {
        int expected = jdbc.queryForObject("""
                select count(*) from legacy_staging_records where migration_run_id=? and source_type='meetings'
                    and nullif(source_fragment->>'googleCalendarEventId','') is not null
                """, Integer.class, runId);
        if (expected == 0) return;
        if (sourceCalendarId == null || sourceCalendarId.isBlank()) throw reject("legacy_source_calendar_required");
        int inserted = jdbc.update("""
                insert into calendar_links(meeting_id,calendar_id,external_event_id,synced_version)
                select source_key,?,source_fragment->>'googleCalendarEventId',-1
                from legacy_staging_records where migration_run_id=? and source_type='meetings'
                    and nullif(source_fragment->>'googleCalendarEventId','') is not null
                """, sourceCalendarId, runId);
        if (expected != inserted) throw reject("legacy_calendar_link_count_mismatch");
    }

    private Map<String, Integer> verifyRuntimeQuarantine(String runId) {
        var report = json.readTree(jdbc.queryForObject("""
                select (statistics->'nodePreflight'->'runtimeInventory')::text from migration_runs where id=?
                """, String.class, runId));
        if (report == null || !"legacy-runtime-quarantine-v1".equals(report.path("format").asText())
                || !report.path("replayAllowed").isBoolean() || report.path("replayAllowed").asBoolean())
            throw reject("legacy_runtime_quarantine_mismatch");
        var recorded = report.path("collections");
        var counts = new java.util.TreeMap<String, Integer>();
        jdbc.query("""
                select key,jsonb_array_length(value)
                from legacy_staging_records cross join lateral jsonb_each(source_fragment)
                where migration_run_id=? and source_type='state_field' and source_key='settings'
                    and key in ('pendingImportantNotifications','notificationDeliveries','telegramInbox','idempotencyRecords')
                """, row -> {
                    var key = row.getString(1);
                    var count = row.getInt(2);
                    if (!integerEquals(recorded.path(key).path("rows"), count))
                        throw reject("legacy_runtime_quarantine_mismatch");
                    counts.put(key, count);
                }, runId);
        if (!recorded.isObject() || recorded.size() != counts.size())
            throw reject("legacy_runtime_quarantine_mismatch");
        return counts;
    }

    private Map<String, String> verifyMappedHashes(String runId) {
        var hashes = new java.util.TreeMap<String, String>();
        jdbc.query("""
                with source as (
                    select source_type,source_key,source_fragment as f
                    from legacy_staging_records where migration_run_id=?
                ), comparison as (
                    select 'task_content' as entity, source_key,
                        jsonb_build_array(source_key,f->>'title',f->>'description',f->>'sow',f->>'priority',
                            f->>'status',f->>'deadline',nullif(f->>'eventId',''),nullif(f->>'facultyId',''),
                            coalesce((f->>'version')::bigint,0),(f->'facultyWorkflow')-'drafts'::text) as expected,
                        jsonb_build_array(t.id,t.title,t.description,t.sow,t.priority,t.status,t.legacy_deadline,
                            t.event_id,t.faculty_id,t.version,t.legacy_faculty_workflow) as actual
                    from source join tasks t on t.id=source_key where source_type='tasks'
                    union all
                    select 'avatar_bytes',source_key,
                        jsonb_build_array(source_key,lower(split_part(substring(f->>'avatarDataUrl',6),';',1)),
                            encode(sha256(decode(payload || repeat('=', (4-length(payload)%4)%4),'base64')),'hex')),
                        jsonb_build_array(a.user_id,a.mime,encode(sha256(a.content),'hex'))
                    from source join user_avatars a on a.user_id=source_key
                    cross join lateral (select split_part(f->>'avatarDataUrl',',',2) as payload) b
                    where source_type='users' and nullif(f->>'avatarDataUrl','') is not null
                    union all
                    select 'faculty_content',source_key,jsonb_build_array(source_key,f->>'name'),jsonb_build_array(id,name)
                    from source join faculties on id=source_key where source_type='faculties'
                    union all
                    select 'user_content',source_key,
                        jsonb_build_array(source_key,f->>'username',f->>'realName',f->>'role',(f->>'telegramId')::bigint,
                            coalesce((f->>'registered')::boolean,false),
                            coalesce((f->>'active')::boolean,nullif(f->>'deactivatedAt','') is null)),
                        jsonb_build_array(u.id,u.username,u.real_name,u.role,u.telegram_id,u.registered,u.active)
                    from source join users u on u.id=source_key where source_type='users'
                    union all
                    select 'event_content',source_key,
                        jsonb_build_array(source_key,f->>'name',f->>'description',f->>'status',(f->>'createdAt')::timestamptz),
                        jsonb_build_array(e.id,e.name,e.description,e.status,e.created_at)
                    from source join work_events e on e.id=source_key where source_type='events'
                    union all
                    select 'meeting_content',source_key,
                        jsonb_build_array(source_key,f->>'title',coalesce(f->>'kind','meeting'),f->>'status',
                            f->>'hostId',f->>'eventId',((f->>'duration')::numeric*60)::int,f->>'topic',f->>'description'),
                        jsonb_build_array(m.id,m.title,m.kind,m.status,m.host_id,m.event_id,m.duration_minutes,m.topic,m.description)
                    from source join meetings m on m.id=source_key where source_type='meetings'
                    union all
                    select 'task_assignees',source_key,
                        jsonb_build_array(source_key,array(
                            select id from jsonb_array_elements_text(nullif(f->'assignedTo','null'::jsonb)) ids(id)
                            order by id collate "C")),
                        jsonb_build_array(source_key,array(
                            select user_id from task_assignees where task_id=source_key order by user_id collate "C"))
                    from source where source_type='tasks'
                    union all
                    select 'meeting_invitations',source_key,
                        jsonb_build_array(source_key,array(
                            select jsonb_build_array(id,coalesce(f->'rsvpByUser'->>id,
                                case when jsonb_exists(f->'attendeeIds',id) then 'yes' else 'unanswered' end),
                                true,null::text)
                            from jsonb_array_elements_text(f->'audienceUserIds') ids(id) order by id collate "C")),
                        jsonb_build_array(source_key,array(
                            select jsonb_build_array(user_id,rsvp,legacy_source,responded_at)
                            from meeting_invitations where meeting_id=source_key order by user_id collate "C"))
                    from source where source_type='meetings'
                    union all
                    select 'bot_message_history',message->>'id',
                        jsonb_build_array(owner,message->>'sender',message->>'text',message->'buttons',
                            (message->>'timestamp')::timestamptz),
                        jsonb_build_array(b.user_id,b.sender,b.text,b.buttons,b.occurred_at)
                    from source
                    cross join lateral jsonb_each(case when source_type='state_field' and source_key='messages' then f end) as owners(owner,messages)
                    cross join lateral jsonb_array_elements(messages) as entries(message)
                    join bot_messages b on b.id=message->>'id'
                    union all
                    select 'availability_slots',owner,
                        jsonb_build_array(owner,array(
                            select jsonb_build_array((availability->>'weekStart')::date+day_index::int,hour::int*60)
                            from jsonb_each(availability->'slots') as days(day_index,hours)
                            cross join lateral jsonb_array_elements_text(hours) as slots(hour)
                            order by day_index::int,hour::int)),
                        jsonb_build_array(owner,array(
                            select jsonb_build_array(d.day_date,s.start_minute)
                            from availability_weeks w join availability_days d on d.week_id=w.id
                            join availability_slots s on s.day_id=d.id
                            where w.user_id=owner order by d.day_date,s.start_minute))
                    from source
                    cross join lateral jsonb_each(case when source_type='state_field' and source_key='availabilities'
                        then f end) as owners(owner,availability)
                )
                select entity,
                    encode(sha256(convert_to(jsonb_agg(expected order by source_key collate "C")::text,'UTF8')),'hex'),
                    encode(sha256(convert_to(jsonb_agg(actual order by source_key collate "C")::text,'UTF8')),'hex')
                from comparison group by entity
                """, row -> {
                    if (!row.getString(2).equals(row.getString(3))) throw reject("legacy_target_hash_mismatch");
                    hashes.put(row.getString(1), row.getString(3));
                }, runId);
        return hashes;
    }

    private Map<String, Integer> verifyMappedCounts(String runId) {
        var report = json.readTree(jdbc.queryForObject("""
                select (statistics->'nodePreflight'->'counts')::text from migration_runs where id=?
                """, String.class, runId));
        var counts = new java.util.TreeMap<String, Integer>();
        jdbc.query("""
                with source as (
                    select source_type,source_key from legacy_staging_records where migration_run_id=?
                )
                select 'users',count(*) from source join users on id=source_key where source_type='users'
                union all select 'avatars',count(*) from source join user_avatars on user_id=source_key where source_type='users'
                union all select 'meetings',count(*) from source join meetings on id=source_key where source_type='meetings'
                union all select 'tasks',count(*) from source join tasks on id=source_key where source_type='tasks'
                union all select 'events',count(*) from source join work_events on id=source_key where source_type='events'
                union all select 'faculties',count(*) from source join faculties on id=source_key where source_type='faculties'
                union all select 'botMessages',count(*) from legacy_staging_records
                    cross join lateral jsonb_each(source_fragment) as owners(owner,messages)
                    cross join lateral jsonb_array_elements(messages) as entries(message)
                    join bot_messages b on b.id=message->>'id' and b.user_id=owner
                    where migration_run_id=? and source_type='state_field' and source_key='messages'
                """, row -> {
                    String entity = row.getString(1);
                    int actual = row.getInt(2);
                    var expected = report.path(entity);
                    if (expected.isMissingNode() && Set.of("events", "faculties").contains(entity) && actual == 0) {
                        counts.put(entity, 0);
                        return;
                    }
                    if (!integerEquals(expected, actual)) throw reject("legacy_target_count_mismatch");
                    counts.put(entity, actual);
                }, runId, runId);
        return counts;
    }

    /** Derives task deadline candidates from the immutable fragments under the run lock. */
    @Transactional
    public List<TaskDeadline> normalizeTaskDeadlines(String runId) {
        lockVerifiedArchive(runId);
        var tasks = jdbc.query("""
                select source_key, source_fragment->>'deadline' from legacy_staging_records
                where migration_run_id=? and source_type='tasks' order by source_key
                """, (row, index) -> new TaskDeadline(row.getString(1), row.getString(2), null), runId);
        return normalizeTaskDeadlines(runId, tasks);
    }

    // The catalog is a dependency of the eventual atomic target import.
    @Transactional(propagation = Propagation.MANDATORY)
    void insertTargetCatalog(String runId) {
        lockVerifiedArchive(runId);
        jdbc.update("""
                insert into faculties(id,name)
                select source_key, source_fragment->>'name'
                from legacy_staging_records where migration_run_id=? and source_type='faculties'
                """, runId);
        jdbc.update("""
                insert into competencies(id,name,scope)
                select 'legacy_comp_' || scope || '_' || encode(sha256(convert_to(name,'UTF8')),'hex'), name, scope
                from legacy_staging_records
                cross join lateral jsonb_array_elements_text(source_fragment) as values_list(name)
                cross join lateral (select case source_key when 'competencies' then 'core' else 'faculty' end as scope) c
                where migration_run_id=? and source_type='state_field'
                    and source_key in ('competencies','facultyCompetencies')
                """, runId);
    }

    private void lockVerifiedArchive(String runId) {
        var ready = jdbc.queryForList("""
                select r.id from migration_runs r join legacy_snapshot_sources s on s.migration_run_id=r.id
                where r.id=? and r.status='started' and s.sealed
                    and r.statistics->'nodeStateChecksumVerified' = 'true'::jsonb
                    and r.statistics->'nodePreflight'->>'fileChecksum'=s.file_checksum
                for update of r
                """, String.class, runId);
        if (ready.isEmpty()) throw reject("legacy_archive_not_verified");
    }

    @Transactional(propagation = Propagation.MANDATORY)
    void insertTargetUsers(String runId) {
        lockVerifiedArchive(runId);
        var avatars = new ArrayList<Avatar>();
        if (reviewUsers(runId, avatars) > 0) throw reject("legacy_user_profile_requires_review");
        jdbc.update("""
                insert into users(id,telegram_id,username,real_name,role,registered,active,
                    birthday_day,birthday_month,birthday_year,joined_at,last_seen_at,deactivated_at,deactivated_by)
                select u.source_key, (f->>'telegramId')::bigint, f->>'username', f->>'realName', f->>'role',
                    coalesce((f->>'registered')::boolean,false),
                    coalesce((f->>'active')::boolean, nullif(f->>'deactivatedAt','') is null),
                    nullif(b[1],'')::smallint, nullif(b[2],'')::smallint, nullif(b[3],'')::smallint,
                    nullif(f->>'joinedAt','')::timestamptz, nullif(f->>'lastSeenAt','')::timestamptz,
                    nullif(f->>'deactivatedAt','')::timestamptz, author.source_key
                from legacy_staging_records u
                cross join lateral (select u.source_fragment as f) fragment
                cross join lateral (
                    select string_to_array(case when f->>'birthday' like '%-%'
                        then substring(f->>'birthday',9,2) || '.' || substring(f->>'birthday',6,2)
                            || '.' || substring(f->>'birthday',1,4)
                        else f->>'birthday' end, '.') as b
                ) birthday
                left join legacy_staging_records author on author.migration_run_id=u.migration_run_id
                    and author.source_type='users' and author.source_key=f->>'deactivatedBy'
                where u.migration_run_id=? and u.source_type='users'
                """, runId);
        jdbc.update("""
                insert into faculty_memberships(user_id,faculty_id,faculty_role)
                select source_key,f->>'facultyId',case f->>'role'
                    when 'faculty_responsible' then 'responsible' when 'faculty_helper' then 'helper' else 'member' end
                from legacy_staging_records cross join lateral (select source_fragment as f) fragment
                where migration_run_id=? and source_type='users' and nullif(f->>'facultyId','') is not null
                """, runId);
        jdbc.update("""
                insert into user_competencies(user_id,competency_id,is_primary)
                select source_key, 'legacy_comp_' || scope || '_' || encode(sha256(convert_to(name,'UTF8')),'hex'),
                    coalesce(name = f->>'primaryCompetency',false)
                from legacy_staging_records cross join lateral (select source_fragment as f) fragment
                cross join lateral jsonb_array_elements_text(f->'competencies') as membership(name)
                cross join lateral (select case when f->>'role' in ('faculty_responsible','faculty_helper')
                    then 'faculty' else 'core' end as scope) catalog
                where migration_run_id=? and source_type='users'
                """, runId);
        jdbc.batchUpdate("insert into user_avatars(user_id,mime,content,checksum) values (?,?,?,?)", avatars, 100,
                (statement, avatar) -> {
                    statement.setString(1, avatar.userId());
                    statement.setString(2, avatar.mime());
                    statement.setBytes(3, avatar.bytes());
                    statement.setString(4, checksum(avatar.bytes()));
                });
    }

    /** Records review findings in a transaction separate from the eventual target write. */
    @Transactional
    public int reviewUsers(String runId) {
        lockVerifiedArchive(runId);
        return reviewUsers(runId, new ArrayList<>());
    }

    private record Avatar(String userId, String mime, byte[] bytes) {}

    private int reviewUsers(String runId, List<Avatar> avatars) {
        var invalid = jdbc.queryForList("""
                select source_key from legacy_staging_records
                where migration_run_id=? and source_type='users'
                    and ((source_fragment->>'active'='false' and nullif(source_fragment->>'deactivatedAt','') is null)
                      or (source_fragment->>'active'='true' and nullif(source_fragment->>'deactivatedAt','') is not null)
                      or (nullif(source_fragment->>'primaryCompetency','') is not null and
                          not coalesce(jsonb_exists(source_fragment->'competencies',source_fragment->>'primaryCompetency'), false)))
                """, String.class, runId);
        for (var key : invalid) recordReject(runId, "users", key, "legacy_user_profile_requires_review", "Legacy profile requires review");
        var sources = jdbc.queryForList("""
                select source_key, source_fragment->>'avatarDataUrl' as avatar
                from legacy_staging_records where migration_run_id=? and source_type='users'
                    and nullif(source_fragment->>'avatarDataUrl','') is not null
                """, runId);
        int rejects = invalid.size();
        for (var source : sources) {
            var key = (String) source.get("source_key");
            try {
                var url = (String) source.get("avatar");
                var comma = url.indexOf(',');
                if (comma < 0 || url.length() > 300000) throw reject("invalid_legacy_avatar_data");
                var prefix = url.substring(0, comma).toLowerCase(java.util.Locale.ROOT);
                if (!Set.of("data:image/jpeg;base64", "data:image/png;base64", "data:image/webp;base64").contains(prefix))
                    throw reject("invalid_legacy_avatar_data");
                var bytes = Base64.getDecoder().decode(url.substring(comma + 1));
                if (bytes.length == 0) throw reject("invalid_legacy_avatar_data");
                avatars.add(new Avatar(key, prefix.substring(5, prefix.indexOf(';')), bytes));
            } catch (IllegalArgumentException invalidAvatar) {
                recordReject(runId, "users", key, "invalid_legacy_avatar_data", "Legacy avatar requires review");
                rejects++;
            }
        }
        return rejects;
    }

    private List<TaskDeadline> normalizeTaskDeadlines(String runId, List<TaskDeadline> tasks) {
        var candidates = new ArrayList<TaskDeadline>();
        for (var task : tasks) {
            try {
                candidates.add(new TaskDeadline(task.sourceId(), task.legacyDeadline(), normalizeDeadline(task.legacyDeadline())));
            } catch (IllegalArgumentException invalid) {
                recordReject(runId, "tasks", task.sourceId(), invalid.getMessage(), "Legacy task deadline requires review");
            }
        }
        return List.copyOf(candidates);
    }

    private void recordReject(String runId, String type, String key, String code, String summary) {
        jdbc.update("""
                insert into migration_rejects(id,migration_run_id,source_type,source_key,reason_code,reason_summary)
                select ?,?,?,?,?,? where not exists (
                    select 1 from migration_rejects
                    where migration_run_id=? and source_type=? and source_key=? and reason_code=?
                )
                """, "legacy_reject_" + UUID.randomUUID(), runId, type, key, code, summary,
                runId, type, key, code);
    }

    @Transactional
    public int reviewTasks(String runId) {
        int dueDates = normalizeTaskDeadlines(runId).size();
        return taskCount(runId) - dueDates + reviewTaskHistory(runId);
    }

    private int taskCount(String runId) {
        return jdbc.queryForObject("""
                select count(*) from legacy_staging_records where migration_run_id=? and source_type='tasks'
                """, Integer.class, runId);
    }

    private int reviewTaskHistory(String runId) {
        var invalid = jdbc.queryForList("""
                select source_key from legacy_staging_records
                where migration_run_id=? and source_type='tasks'
                    and (nullif(source_fragment->>'createdAt','') is null
                        or (source_fragment->>'status'='completed') <> (nullif(source_fragment->>'completedAt','') is not null)
                        or (source_fragment->>'status'='cancelled') <> (nullif(source_fragment->>'cancelledAt','') is not null))
                """, String.class, runId);
        for (var key : invalid)
            recordReject(runId, "tasks", key, "legacy_task_history_requires_review", "Legacy task history requires review");
        var missingCompetencies = jdbc.queryForList("""
                select distinct t.source_key
                from legacy_staging_records t cross join lateral (select t.source_fragment as f) fragment
                cross join lateral jsonb_array_elements_text(coalesce(f->'competencies',
                    case when nullif(f->>'competency','') is null then '[]'::jsonb else jsonb_build_array(f->>'competency') end)) as names(name)
                where t.migration_run_id=? and t.source_type='tasks' and not exists (
                    select 1 from legacy_staging_records catalog
                    where catalog.migration_run_id=t.migration_run_id and catalog.source_type='state_field'
                        and catalog.source_key=case when nullif(f->>'facultyId','') is null then 'competencies' else 'facultyCompetencies' end
                        and jsonb_exists(catalog.source_fragment,name)
                )
                """, String.class, runId);
        for (var key : missingCompetencies)
            recordReject(runId, "tasks", key, "legacy_task_competency_missing", "Legacy competency is absent in the task catalog");
        var comments = jdbc.queryForList("""
                select distinct source_key from legacy_staging_records
                cross join lateral jsonb_each(source_fragment->'assigneeNotes') as notes(owner,note)
                cross join lateral jsonb_array_elements(note->'history') as entries(comment)
                where migration_run_id=? and source_type='tasks' and nullif(comment->>'createdAt','') is null
                """, String.class, runId);
        for (var key : comments)
            recordReject(runId, "tasks", key, "legacy_comment_timestamp_requires_review", "Legacy comment timestamp requires review");
        int currentNoteIssues = 0;
        for (var note : currentNotes(runId)) {
            if (note.updatedAt() == null || (note.lastHistoryAt() != null && !note.updatedAt().isAfter(note.lastHistoryAt()))) {
                recordReject(runId, "tasks", note.taskId(), "legacy_current_note_timestamp_requires_review",
                        "Legacy current note cannot be ordered after comment history");
                currentNoteIssues++;
            }
        }
        return invalid.size() + missingCompetencies.size() + comments.size() + currentNoteIssues;
    }

    private record CurrentNote(String taskId, String owner, String side, String body, Instant updatedAt, Instant lastHistoryAt) {}

    private List<CurrentNote> currentNotes(String runId) {
        return jdbc.query("""
                select source_key,owner,side,current_note.body,nullif(note->>'updatedAt','')::timestamptz,history.created_at
                from legacy_staging_records
                cross join lateral jsonb_each(source_fragment->'assigneeNotes') as notes(owner,note)
                cross join lateral (values ('executor',note->>'executor'),('coordinator',note->>'coordinator')) as current_note(side,body)
                left join lateral (
                    select entry->>'text' as body,nullif(entry->>'createdAt','')::timestamptz as created_at
                    from jsonb_array_elements(note->'history') as history(entry)
                    where entry->>'side'=side
                    order by created_at desc nulls last,entry->>'id' desc limit 1
                ) history on true
                where migration_run_id=? and source_type='tasks' and nullif(current_note.body,'') is not null
                    and current_note.body is distinct from history.body
                """, (row, index) -> new CurrentNote(row.getString(1),row.getString(2),row.getString(3),row.getString(4),
                row.getTimestamp(5) == null ? null : row.getTimestamp(5).toInstant(),
                row.getTimestamp(6) == null ? null : row.getTimestamp(6).toInstant()), runId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    void insertTargetTasks(String runId) {
        var deadlines = normalizeTaskDeadlines(runId);
        if (reviewTaskHistory(runId) > 0 || deadlines.size() != taskCount(runId))
            throw reject("legacy_tasks_require_review");
        for (var task : deadlines) {
            jdbc.update("""
                    insert into tasks(id,title,description,sow,priority,status,event_id,faculty_id,creator_id,
                        due_at,legacy_deadline,completed_by,time_spent_minutes,completed_at,cancelled_at,cancelled_by,
                        version,created_at,updated_at,legacy_faculty_workflow)
                    select source_key,f->>'title',f->>'description',f->>'sow',f->>'priority',f->>'status',
                        nullif(f->>'eventId',''),nullif(f->>'facultyId',''),
                        (select u.source_key from legacy_staging_records u where u.migration_run_id=t.migration_run_id
                            and u.source_type='users' and u.source_key=f->>'creatorId'),
                        ?,?,(select u.source_key from legacy_staging_records u where u.migration_run_id=t.migration_run_id
                            and u.source_type='users' and u.source_key=f->>'completedBy'),
                        (f->>'timeSpentMinutes')::int,nullif(f->>'completedAt','')::timestamptz,
                        nullif(f->>'cancelledAt','')::timestamptz,
                        (select u.source_key from legacy_staging_records u where u.migration_run_id=t.migration_run_id
                            and u.source_type='users' and u.source_key=f->>'cancelledBy'),
                        coalesce((f->>'version')::bigint,0),(f->>'createdAt')::timestamptz,
                        greatest((f->>'createdAt')::timestamptz,nullif(f->>'completedAt','')::timestamptz,
                            nullif(f->>'cancelledAt','')::timestamptz), (f->'facultyWorkflow')-'drafts'::text
                    from legacy_staging_records t cross join lateral (select source_fragment as f) fragment
                    where t.migration_run_id=? and source_type='tasks' and source_key=?
                    """, java.sql.Timestamp.from(task.dueAt()), task.legacyDeadline(), runId, task.sourceId());
        }
        jdbc.update("""
                insert into task_assignees(task_id,user_id)
                select source_key, assignee.id
                from legacy_staging_records
                cross join lateral jsonb_array_elements_text(nullif(source_fragment->'assignedTo','null'::jsonb)) assignee(id)
                where migration_run_id=? and source_type='tasks'
                """, runId);
        for (var note : currentNotes(runId)) {
            var key = json.writeValueAsBytes(List.of(note.taskId(),note.owner(),note.side()));
            jdbc.update("""
                    insert into task_comments(id,task_id,target_assignee_id,side,text,legacy_source,created_at)
                    values (?,?,?,?,?,'node_current_note',?)
                    """, "legacy_current_note_" + checksum(key), note.taskId(), note.owner(), note.side(),
                    note.body(), java.sql.Timestamp.from(note.updatedAt()));
        }
        jdbc.update("""
                insert into task_tips(task_id,position,text)
                select source_key, tip.position-1, tip.body
                from legacy_staging_records
                cross join lateral jsonb_array_elements_text(source_fragment->'tips') with ordinality tip(body,position)
                where migration_run_id=? and source_type='tasks'
                """, runId);
        jdbc.update("""
                insert into task_competencies(task_id,competency_id)
                select source_key,'legacy_comp_' || scope || '_' || encode(sha256(convert_to(name,'UTF8')),'hex')
                from legacy_staging_records cross join lateral (select source_fragment as f) fragment
                cross join lateral jsonb_array_elements_text(coalesce(f->'competencies',
                    case when nullif(f->>'competency','') is null then '[]'::jsonb else jsonb_build_array(f->>'competency') end)) names(name)
                cross join lateral (select case when nullif(f->>'facultyId','') is null then 'core' else 'faculty' end as scope) catalog
                where migration_run_id=? and source_type='tasks'
                """, runId);
        jdbc.update("""
                insert into task_reminders(id,task_id,type,value,unit,anchor_at,sent_at,last_sent_at,active,enabled)
                select reminder->>'id',t.id,reminder->>'type',(reminder->>'value')::int,reminder->>'unit',
                    case when reminder->>'type'='repeat' then t.created_at else t.due_at end,
                    nullif(reminder->>'sentAt','')::timestamptz,
                    nullif(reminder->>'lastSentAt','')::timestamptz,false,true
                from legacy_staging_records s join tasks t on t.id=s.source_key
                cross join lateral jsonb_array_elements(s.source_fragment->'reminders') as entries(reminder)
                where s.migration_run_id=? and s.source_type='tasks'
                """, runId);
        jdbc.update("""
                insert into task_comments(id,task_id,author_id,target_assignee_id,side,text,legacy_source,created_at)
                select comment->>'id',s.source_key,author.source_key,owner,comment->>'side',comment->>'text',
                    'node_snapshot',(comment->>'createdAt')::timestamptz
                from legacy_staging_records s
                cross join lateral jsonb_each(s.source_fragment->'assigneeNotes') as notes(owner,note)
                cross join lateral jsonb_array_elements(note->'history') as entries(comment)
                left join legacy_staging_records author on author.migration_run_id=s.migration_run_id
                    and author.source_type='users' and author.source_key=comment->>'authorId'
                where s.migration_run_id=? and s.source_type='tasks'
                """, runId);
        jdbc.update("""
                insert into task_comments(id,task_id,author_id,side,text,kind,task_version,legacy_source,created_at)
                select 'legacy_completion_' || encode(sha256(convert_to(jsonb_build_array(t.id,owner)::text,'UTF8')),'hex'),
                    t.id,owner,'executor',body,'completion',
                    case when owner=t.completed_by and t.status='completed' then t.version end,
                    'node_snapshot',coalesce(t.completed_at,t.created_at)
                from legacy_staging_records s join tasks t on t.id=s.source_key
                cross join lateral jsonb_each_text(s.source_fragment->'completionComments') as completion(owner,body)
                where s.migration_run_id=? and s.source_type='tasks'
                """, runId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    void insertTargetAvailability(String runId) {
        lockVerifiedArchive(runId);
        jdbc.update("""
                with source as (
                    select key as user_id, value as f, (value->>'weekStart')::date as anchor
                    from legacy_staging_records cross join lateral jsonb_each(source_fragment)
                    where migration_run_id=? and source_type='state_field' and source_key='availabilities'
                ), day_slots as (
                    select user_id, anchor + key::integer as day_date, value as hours
                    from source cross join lateral jsonb_each(f->'slots')
                ), unavailable as (
                    select user_id, anchor + value::integer as day_date
                    from source cross join lateral jsonb_array_elements_text(f->'hardUnavailableDays')
                ), days as (
                    select user_id, day_date, hours,
                        case when u.day_date is not null then 'unavailable'
                            when jsonb_array_length(s.hours)>0 then 'available' else 'unanswered' end as status
                    from day_slots s full join unavailable u using(user_id,day_date)
                ), out_weeks as (
                    select user_id, anchor + value::integer * 7 as week_start
                    from source cross join lateral jsonb_array_elements_text(f->'outWeekIndexes')
                ), versioned as (
                    select user_id, key::date as week_start, value::bigint as version
                    from source cross join lateral jsonb_each_text(f->'weekVersions')
                ), weeks as (
                    select user_id, date_trunc('week',day_date::timestamp)::date as week_start from days
                    union select user_id,week_start from out_weeks
                    union select user_id,week_start from versioned
                ), inserted_weeks as (
                    insert into availability_weeks(id,user_id,week_start,out_of_week,version,updated_at)
                    select 'legacy_week_' || encode(sha256(convert_to(w.user_id,'UTF8')),'hex') || '_' || to_char(w.week_start,'YYYY-MM-DD'),
                        w.user_id,w.week_start,o.week_start is not null,coalesce(v.version,0),
                        coalesce(nullif(source.f->>'updatedAt','')::timestamptz,now())
                    from weeks w join source using(user_id)
                    left join out_weeks o using(user_id,week_start)
                    left join versioned v using(user_id,week_start)
                    returning id,user_id,week_start,updated_at
                ), inserted_days as (
                    insert into availability_days(id,week_id,week_start,day_date,status,updated_at)
                    select w.id || '_' || to_char(d.day_date,'YYYY-MM-DD'),w.id,w.week_start,d.day_date,d.status,w.updated_at
                    from days d join inserted_weeks w on w.user_id=d.user_id and d.day_date between w.week_start and w.week_start+6
                    returning id,week_id,day_date
                )
                insert into availability_slots(day_id,start_minute)
                select d.id, hour.value::integer * 60
                from inserted_days d join inserted_weeks w on w.id=d.week_id
                join day_slots s on s.user_id=w.user_id and s.day_date=d.day_date
                cross join lateral jsonb_array_elements_text(s.hours) hour
                """, runId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    void insertTargetAvailabilitySettings(String runId) {
        lockVerifiedArchive(runId);
        jdbc.update("""
                insert into app_settings(setting_key,setting_value,version)
                select 'availability',jsonb_build_object(
                    'weekCount',coalesce((f->>'availabilityWeekCount')::int,2),
                    'activeDays',coalesce(f->'availabilityActiveDays','[0,1,2,3,4]'::jsonb),
                    'firstHour',coalesce((f->>'availabilityStartHour')::int,17),
                    'lastHour',greatest(coalesce((f->>'availabilityStartHour')::int,17),
                        coalesce((f->>'availabilityEndHour')::int,23))),1
                from legacy_staging_records cross join lateral (select source_fragment as f) fragment
                where migration_run_id=? and source_type='state_field' and source_key='settings'
                """, runId);
        jdbc.update("""
                with settings as (
                    select source_fragment as f from legacy_staging_records
                    where migration_run_id=? and source_type='state_field' and source_key='settings'
                ), dated as (
                    select key::date as week_start, value->>'name' as title, value->>'description' as description
                    from settings cross join lateral jsonb_each(f->'availabilityWeekMetadata')
                ), positional as (
                    select anchor + offset_ * 7 as week_start,
                        nullif(f->'availabilityWeekNames'->>offset_,
                            case when offset_=0 then 'Эта неделя' else 'Неделя ' || (offset_+1) end) as title,
                        f->'availabilityWeekDescriptions'->>offset_ as description
                    from settings
                    cross join lateral (select nullif(f->>'availabilityWeekStart','')::date as anchor) a
                    cross join lateral generate_series(0,greatest(
                        coalesce(jsonb_array_length(f->'availabilityWeekNames'),0),
                        coalesce(jsonb_array_length(f->'availabilityWeekDescriptions'),0))-1) offsets(offset_)
                    where anchor is not null and not exists (select 1 from dated)
                )
                insert into availability_week_metadata(week_start,title,description)
                select week_start,title,description from dated
                union all
                select week_start,title,description from positional
                where nullif(title,'') is not null or nullif(description,'') is not null
                """, runId);
    }

    @Transactional(propagation = Propagation.MANDATORY)
    void insertTargetEvents(String runId) {
        lockVerifiedArchive(runId);
        if (reviewEventTimestamps(runId) > 0) throw reject("legacy_event_timestamp_requires_review");
        jdbc.update("""
                insert into work_events(id,name,description,starts_at,ends_at,status,created_by,created_at,updated_at)
                select e.source_key, f->>'name', f->>'description',
                    (case when f->>'startsAt' like '%.%' then to_date(f->>'startsAt','DD.MM.YYYY')
                        else nullif(f->>'startsAt','')::date end)::timestamp at time zone 'Europe/Moscow',
                    (case when f->>'endsAt' like '%.%' then to_date(f->>'endsAt','DD.MM.YYYY')
                        else nullif(f->>'endsAt','')::date end)::timestamp at time zone 'Europe/Moscow',
                    f->>'status', author.source_key, nullif(f->>'createdAt','')::timestamptz,
                    nullif(f->>'createdAt','')::timestamptz
                from legacy_staging_records e
                cross join lateral (select e.source_fragment as f) fragment
                left join legacy_staging_records author on author.migration_run_id=e.migration_run_id
                    and author.source_type='users' and author.source_key=f->>'createdBy'
                where e.migration_run_id=? and e.source_type='events'
                """, runId);
    }

    @Transactional
    public int reviewEvents(String runId) {
        lockVerifiedArchive(runId);
        return reviewEventTimestamps(runId);
    }

    private int reviewEventTimestamps(String runId) {
        var missing = jdbc.queryForList("""
                select source_key from legacy_staging_records
                where migration_run_id=? and source_type='events' and nullif(source_fragment->>'createdAt','') is null
                """, String.class, runId);
        for (var key : missing)
            recordReject(runId, "events", key, "legacy_event_missing_created_at", "Legacy event creation timestamp requires review");
        return missing.size();
    }

    static Instant normalizeDeadline(String raw) {
        var local = parseLegacyDate(raw, "invalid_legacy_task_deadline").atTime(END_OF_DAY);
        // The Node source uses a fixed +03:00. Historical mismatches require review.
        if (!MOSCOW.getRules().getValidOffsets(local).equals(List.of(ZoneOffset.ofHours(3))))
            throw reject("legacy_task_deadline_clock_review");
        return local.toInstant(ZoneOffset.ofHours(3));
    }

    private static LocalDate parseLegacyDate(String raw, String code) {
        if (raw == null || !raw.matches("(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{1,2}\\.[0-9]{1,2}\\.[0-9]{4})"))
            throw reject(code);
        LocalDate date;
        try {
            date = LocalDate.parse(raw, raw.contains(".") ? DOTTED_DATE : DateTimeFormatter.ISO_LOCAL_DATE);
        } catch (DateTimeException invalid) {
            throw reject(code);
        }
        if (date.getYear() < 100) throw reject(code);
        return date;
    }

    @Transactional
    public int reviewMeetings(String runId) {
        lockVerifiedArchive(runId);
        return scanMeetings(runId, new ArrayList<>());
    }

    private record TargetMeeting(JsonNode source, Instant startsAt, int minutes, String kind,
                                 List<LegacyMeetingRsvps.Invitation> invitations) {}

    private int scanMeetings(String runId, List<TargetMeeting> candidates) {
        var users = new HashSet<>(jdbc.queryForList("""
                select source_key from legacy_staging_records where migration_run_id=? and source_type='users'
                """, String.class, runId));
        var sources = jdbc.queryForList("""
                select source_fragment::text from legacy_staging_records where migration_run_id=? and source_type='meetings'
                order by source_key
                """, String.class, runId);
        int rejects = 0;
        for (var source : sources) {
            var row = json.readTree(source);
            try {
                var participants = row.path("participants");
                var audience = row.path("audienceUserIds");
                if (!"snapshot".equals(row.path("audiencePolicy").asText()) || !audience.isArray())
                    throw reject("legacy_meeting_audience_requires_review");
                var ids = new ArrayList<String>();
                for (var id : audience) ids.add(id.asText());
                var invitations = LegacyMeetingRsvps.plan(row, ids, users);
                if (!row.path("title").isString() || (!participants.isArray() && !"all".equals(participants.asText())))
                    throw reject("invalid_legacy_meeting_fields");
                var kind = row.path("kind").asText("meeting");
                int minutes = row.path("duration").decimalValue().multiply(java.math.BigDecimal.valueOf(60)).intValueExact();
                if ("setup".equals(kind) ? minutes < 60 || minutes > 720 || minutes % 60 != 0 || row.path("eventId").isMissingNode()
                        : minutes < 30 || minutes > 360 || minutes % 30 != 0)
                    throw reject("legacy_meeting_duration_requires_review");
                var local = parseLegacyDate(row.path("date").asText(), "invalid_legacy_meeting_date")
                        .atTime(LocalTime.parse(row.path("time").asText(), DateTimeFormatter.ofPattern("H:mm", java.util.Locale.ROOT)));
                if (!MOSCOW.getRules().getValidOffsets(local).equals(List.of(ZoneOffset.ofHours(3))))
                    throw reject("legacy_meeting_clock_requires_review");
                var competency = row.path("competency").asText("");
                if (!competency.isBlank() && !Boolean.TRUE.equals(jdbc.queryForObject("""
                        select exists(select 1 from legacy_staging_records
                            where migration_run_id=? and source_type='state_field' and source_key='competencies'
                              and jsonb_exists(source_fragment,?))
                        """, Boolean.class, runId, competency))) throw reject("legacy_meeting_competency_requires_review");
                candidates.add(new TargetMeeting(row, local.toInstant(ZoneOffset.ofHours(3)), minutes, kind, invitations));
            } catch (DateTimeException | ArithmeticException invalid) {
                recordReject(runId, "meetings", row.path("id").asText(), "invalid_legacy_meeting_time", "Legacy meeting requires review");
                rejects++;
            } catch (IllegalArgumentException invalid) {
                recordReject(runId, "meetings", row.path("id").asText(), invalid.getMessage(), "Legacy meeting requires review");
                rejects++;
            }
        }
        return rejects;
    }

    @Transactional(propagation = Propagation.MANDATORY)
    void insertTargetMeetings(String runId) {
        lockVerifiedArchive(runId);
        var meetings = new ArrayList<TargetMeeting>();
        if (scanMeetings(runId, meetings) > 0) throw reject("legacy_meetings_require_review");
        for (var meeting : meetings) {
            var row = meeting.source();
            var id = row.path("id").asText();
            var competency = row.path("competency").asText("");
            var mode = !competency.isBlank() ? "block" : row.path("participants").isArray() ? "selected" : "all";
            jdbc.update("""
                    insert into meetings(id,kind,title,event_id,starts_at,duration_minutes,zone_id,host_id,
                        audience_mode,competency_id,topic,description,status)
                    values (?,?,?,?,?,?,'Europe/Moscow',?,?,nullif(?,''),
                        ?,?,?)
                    """, id, meeting.kind(), row.path("title").asText(), row.path("eventId").asText(null),
                    java.sql.Timestamp.from(meeting.startsAt()), meeting.minutes(), row.path("hostId").asText(), mode,
                    competency.isBlank() ? "" : "legacy_comp_core_" + checksum(competency.getBytes(StandardCharsets.UTF_8)),
                    row.path("topic").asText(null), row.path("description").asText(null), row.path("status").asText());
            jdbc.batchUpdate("insert into meeting_invitations(meeting_id,user_id,rsvp,legacy_source) values (?,?,?,true)",
                    meeting.invitations(), 100, (statement, invitation) -> {
                        statement.setString(1, id);
                        statement.setString(2, invitation.userId());
                        statement.setString(3, invitation.response());
                    });
        }
    }

    /** Local operator entry point. The checkout and Node executable are trusted tooling. */
    @Transactional
    public boolean verifyNodePreflight(String runId, Path checkout, Path snapshot) {
        var sources = jdbc.query("""
                select r.status, r.source_revision, r.source_checksum, s.file_checksum, s.source_kind, s.sealed
                from migration_runs r join legacy_snapshot_sources s on s.migration_run_id=r.id
                where r.id=? for update of r
                """, (row, index) -> new Identity(row.getString(1), row.getLong(2), row.getString(3),
                row.getString(4), row.getString(5), row.getBoolean(6)), runId);
        if (sources.isEmpty()) throw reject("legacy_run_without_archive");
        var source = sources.getFirst();
        if (!source.status().equals("started") || !source.sealed()) throw reject("legacy_archive_not_ready");

        var result = runNodePreflight(checkout, snapshot, source);
        JsonNode report = result.report();
        if (result.exitCode() != 0) {
            var code = report == null ? "" : report.path("code").asText();
            if (result.exitCode() != 1 || report == null || !report.path("passed").isBoolean()
                    || report.path("passed").asBoolean() || !code.matches("[a-z_]{1,100}") || code.equals("snapshot_read_failed"))
                throw reject("legacy_node_preflight_failed");
            if (!source.fileChecksum().equals(report.path("fileChecksum").asText()))
                throw reject("legacy_node_preflight_archive_mismatch");
            recordReject(runId, "snapshot", source.fileChecksum(), code, "Node snapshot validation failed");
            jdbc.update("update migration_runs set status='rejected',finished_at=now() where id=?", runId);
            return false;
        }
        if (report == null || !"legacy-preflight-v1".equals(report.path("format").asText())
                || !trueFlag(report, "passed") || !trueFlag(report, "dryRun") || !trueFlag(report, "integrityOnly")
                || !integerEquals(report.path("revision"), source.revision())
                || !source.kind().equals(report.path("sourceKind").asText())
                || !source.stateChecksum().equals(report.path("checksum").asText())
                || !source.fileChecksum().equals(report.path("fileChecksum").asText()))
            throw reject("legacy_node_preflight_archive_mismatch");

        jdbc.update("update migration_runs set statistics=statistics || cast(? as jsonb) where id=?",
                json.writeValueAsString(Map.of("nodeStateChecksumVerified", true, "nodePreflight", report)), runId);
        return true;
    }

    private static boolean trueFlag(JsonNode report, String field) {
        var value = report.path(field);
        return value.isBoolean() && value.asBoolean();
    }

    private record NodePreflight(int exitCode, JsonNode report) {}

    private NodePreflight runNodePreflight(Path checkout, Path snapshot, Identity source) {
        try {
            var output = Files.createTempFile("megabot-node-preflight-", ".json");
            try {
                var process = new ProcessBuilder("node", "--import", "tsx", "scripts/legacy-snapshot-dry-run.ts",
                        "--dry-run", snapshot.toAbsolutePath().toString(), "--checksum", source.stateChecksum(),
                        "--revision", Long.toString(source.revision()), "--report-reject-checksum")
                        .directory(checkout.toAbsolutePath().toFile()).redirectOutput(output.toFile())
                        .redirectErrorStream(true).start();
                try {
                    if (!process.waitFor(60, TimeUnit.SECONDS))
                        throw reject("legacy_node_preflight_failed");
                } finally {
                    if (process.isAlive()) process.destroyForcibly();
                }
                try (var stream = Files.newInputStream(output)) {
                    byte[] bytes = stream.readNBytes(65537);
                    if (bytes.length > 65536) throw reject("legacy_node_preflight_output_too_large");
                    return new NodePreflight(process.exitValue(), json.readTree(bytes));
                }
            } finally {
                Files.deleteIfExists(output);
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw reject("legacy_node_preflight_interrupted");
        } catch (IOException | tools.jackson.core.JacksonException invalid) {
            throw reject("legacy_node_preflight_failed");
        }
    }

    /** Seals an exact archive without approving a migration. */
    @Transactional
    public Reconciliation reconcile(String runId) {
        // Comparison must see inserts that committed while the source lock was being acquired.
        if (!"read committed".equals(jdbc.queryForObject("show transaction_isolation", String.class)))
            throw reject("legacy_reconciliation_requires_read_committed");
        var statuses = jdbc.queryForList("select status from migration_runs where id=? for update", String.class, runId);
        if (statuses.isEmpty()) throw reject("legacy_run_not_found");
        if (!statuses.getFirst().equals("started")) throw reject("legacy_run_not_started");
        // The insert trigger takes a conflicting source lock before checking the seal.
        var sources = jdbc.queryForList("select migration_run_id from legacy_snapshot_sources where migration_run_id=? for update", String.class, runId);
        if (sources.isEmpty()) throw reject("legacy_run_without_archive");
        var result = jdbc.queryForObject("""
                with source as (
                    select convert_from(original_bytes,'UTF8')::jsonb as root, source_kind
                    from legacy_snapshot_sources where migration_run_id=?
                ), fields as (
                    select field.* from source cross join lateral jsonb_each(
                        case when source_kind='recovery-record-v1' then root->'state' else root end
                    ) field
                ), expected as (
                    select key as source_type, entity->>'id' as source_key, entity as fragment
                    from fields cross join lateral jsonb_array_elements(
                        case when key in ('users','meetings','tasks','events','faculties') then value else '[]'::jsonb end
                    ) entity
                    union all
                    select 'state_field',key,value from fields
                    where key not in ('users','meetings','tasks','events','faculties')
                ), actual as (
                    select source_type,source_key,source_fragment as fragment
                    from legacy_staging_records where migration_run_id=?
                )
                select (select count(*) from expected), (select count(*) from actual),
                    count(*) filter(where expected.fragment is distinct from actual.fragment)
                from expected full join actual using(source_type,source_key)
                """, (row, index) -> new Reconciliation(row.getInt(1), row.getInt(2), row.getInt(3)), runId, runId);
        if (result.differences() > 0) {
            jdbc.update("insert into migration_rejects(id,migration_run_id,source_type,reason_code,reason_summary) values (?,?,'archive','legacy_archive_mismatch','Staged records differ from original source')",
                    "legacy_reject_" + UUID.randomUUID(), runId);
        } else {
            jdbc.update("update legacy_snapshot_sources set sealed=true where migration_run_id=? and not sealed", runId);
        }
        jdbc.update("""
                update migration_runs set statistics=statistics || cast(? as jsonb),
                    status=case when ? then 'rejected' else status end,
                    finished_at=case when ? then now() else finished_at end where id=?
                """, json.writeValueAsString(Map.of("archiveReconciliation", result)), result.differences() > 0, result.differences() > 0, runId);
        return result;
    }

    /** State checksum is externally supplied Node evidence, NOT a Java reserialization hash. */
    @Transactional
    public Archive stage(byte[] original, String fileChecksum, String stateChecksum, long revision) {
        if (original == null || original.length < 2 || original.length > 64 * 1024 * 1024
                || !hash(fileChecksum) || !hash(stateChecksum) || revision < 0 || revision > 9007199254740991L)
            throw reject("invalid_legacy_source_metadata");
        var bytes = original.clone();
        if (!checksum(bytes).equals(fileChecksum)) throw reject("legacy_file_checksum_mismatch");
        JsonNode root;
        try {
            var raw = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
            if (raw.startsWith("\uFEFF")) throw reject("legacy_bom_not_supported");
            root = json.readTree(raw);
        } catch (CharacterCodingException | RuntimeException invalid) {
            throw reject("invalid_legacy_source_json"); // No provider/raw payload in errors.
        }
        if (root == null || !root.isObject()) throw reject("invalid_legacy_source_root");
        boolean recovery = root.has("format");
        var state = recovery ? root.path("state") : root;
        if (!state.isObject() || !state.path("settings").isObject()
                || !integerEquals(state.path("settings").path("databaseRevision"), revision))
            throw reject("legacy_source_revision_mismatch");
        if (recovery && (!integerEquals(root.path("format"), 1) || !integerEquals(root.path("revision"), revision)
                || !root.path("checksum").isString() || !root.path("checksum").asText().equals(stateChecksum)))
            throw reject("invalid_legacy_recovery_envelope");
        var rows = rows(state);
        String kind = recovery ? "recovery-record-v1" : "sheets-backup-state";
        String candidate = "legacy_run_" + UUID.randomUUID();
        int inserted = jdbc.update("insert into migration_runs(id,source_revision,source_checksum,status) values (?,?,?,'started') on conflict(source_revision,source_checksum) do nothing",
                candidate, Long.toString(revision), stateChecksum);
        String runId = jdbc.queryForObject("select id from migration_runs where source_revision=? and source_checksum=? for update", String.class, Long.toString(revision), stateChecksum);
        var sources = jdbc.queryForList("select file_checksum,source_kind from legacy_snapshot_sources where migration_run_id=?", runId);
        if (!sources.isEmpty()) {
            var source = sources.getFirst();
            if (!fileChecksum.equals(source.get("file_checksum")) || !kind.equals(source.get("source_kind")))
                throw reject("legacy_source_identity_conflict");
            return new Archive(runId, true, jdbc.queryForObject("select count(*) from legacy_staging_records where migration_run_id=?", Integer.class, runId));
        }
        if (inserted != 1) throw reject("legacy_run_without_archive");
        jdbc.update("insert into legacy_snapshot_sources(migration_run_id,file_checksum,source_kind,original_bytes) values (?,?,?,?)", runId, fileChecksum, kind, bytes);
        jdbc.batchUpdate("insert into legacy_staging_records(migration_run_id,source_type,source_key,source_fragment) values (?,?,?,cast(? as jsonb))", rows, 200,
                (statement, row) -> { statement.setString(1, runId); statement.setString(2, row.type()); statement.setString(3, row.key()); statement.setString(4, row.fragment()); });
        jdbc.update("update migration_runs set statistics=cast(? as jsonb) where id=?",
                json.writeValueAsString(Map.of("archiveOnly", true, "stagedRecords", rows.size(), "nodeStateChecksumVerified", false)), runId);
        return new Archive(runId, false, rows.size());
    }

    private List<Row> rows(JsonNode state) {
        var rows = new ArrayList<Row>();
        var entities = Set.of("users", "meetings", "tasks", "events", "faculties");
        for (var required : List.of("users", "meetings", "tasks"))
            if (!state.path(required).isArray()) throw reject("invalid_legacy_entity_collection");
        for (var entry : state.properties()) {
            String type = entry.getKey(); var value = entry.getValue();
            if (type.isBlank()) throw reject("invalid_legacy_source_key");
            if (entities.contains(type)) {
                if (!value.isArray()) throw reject("invalid_legacy_entity_collection");
                var ids = new HashSet<String>();
                for (var row : value) {
                    var id = row.path("id");
                    if (!row.isObject() || !id.isString() || id.asText().isBlank() || !ids.add(id.asText())) throw reject("invalid_legacy_entity_id");
                    rows.add(new Row(type, id.asText(), row.toString()));
                }
            } else {
                // Preserve unknown fields, dictionaries, ordering and runtime queues as opaque source.
                rows.add(new Row("state_field", type, value.toString()));
            }
        }
        return List.copyOf(rows);
    }

    private static boolean integerEquals(JsonNode value, long expected) { return value.isIntegralNumber() && value.canConvertToLong() && value.longValue() == expected; }
    private static boolean hash(String value) { return value != null && value.matches("[a-f0-9]{64}"); }
    private static IllegalArgumentException reject(String code) { return new IllegalArgumentException(code); }
    private static String checksum(byte[] bytes) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)); }
        catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException("sha256_unavailable"); }
    }
}
