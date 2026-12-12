package ru.itmomegabattle.megabot.migration;

import java.nio.file.Files;
import java.nio.file.Path;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

/** Explicit local entry point for rehearsing the migration against an isolated database. */
@Component
@Profile("local")
@ConditionalOnProperty(name = "megabot.legacy-staging.local-import", havingValue = "true")
class LocalLegacyImportRunner implements ApplicationRunner {
    private final LegacySnapshotStaging staging;

    LocalLegacyImportRunner(LegacySnapshotStaging staging) {
        this.staging = staging;
    }

    @Override
    public void run(ApplicationArguments args) throws Exception {
        var snapshot = Path.of(required(args, "legacy-snapshot"));
        var checkout = Path.of(required(args, "legacy-checkout"));
        var reportPath = Path.of(required(args, "legacy-export-report"));
        var runtime = option(args, "legacy-runtime");
        var runtimeChecksum = option(args, "legacy-runtime-checksum");
        if ((runtime == null) != (runtimeChecksum == null))
            throw new IllegalArgumentException("legacy_runtime_requires_checksum");
        var calendar = option(args, "legacy-source-calendar-id");
        var parser = JsonMapper.builder().enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
                .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
        var reportBytes = read(reportPath, 65536);
        if (reportBytes.length > 65536) throw new IllegalArgumentException("legacy_export_report_too_large");
        var report = parser.readTree(reportBytes);
        if (report == null || !"megabot-ready-snapshot-v1".equals(report.path("format").asText())
                || !report.path("passed").isBoolean() || !report.path("passed").asBoolean()
                || !report.path("readySnapshot").isBoolean() || !report.path("readySnapshot").asBoolean()
                || !report.path("revision").isIntegralNumber() || !report.path("revision").canConvertToLong())
            throw new IllegalArgumentException("legacy_export_report_invalid");
        var original = read(snapshot, 64 * 1024 * 1024);
        var archive = staging.stage(original, report.path("fileChecksum").asText(),
                report.path("digest").asText(), report.path("revision").longValue());
        if (staging.reconcile(archive.runId()).differences() != 0)
            throw new IllegalArgumentException("legacy_archive_reconciliation_failed");
        if (!staging.verifyNodePreflight(archive.runId(), checkout, snapshot))
            throw new IllegalArgumentException("legacy_node_preflight_rejected");
        if (runtime != null)
            staging.archiveRuntime(archive.runId(), read(Path.of(runtime), 64 * 1024 * 1024), runtimeChecksum);
        if (staging.reviewMappedTarget(archive.runId()).values().stream().anyMatch(count -> count != 0))
            throw new IllegalArgumentException("legacy_run_has_rejects");
        staging.insertMappedTarget(archive.runId(), calendar);
    }

    private static String required(ApplicationArguments args, String option) {
        var value = option(args, option);
        if (value == null) throw new IllegalArgumentException("Missing option: " + option);
        return value;
    }

    private static String option(ApplicationArguments args, String option) {
        if (!args.containsOption(option)) return null;
        var values = args.getOptionValues(option);
        if (values == null || values.size() != 1 || values.getFirst().isBlank())
            throw new IllegalArgumentException("Invalid option: " + option);
        return values.getFirst();
    }

    private static byte[] read(Path path, int limit) throws java.io.IOException {
        try (var content = Files.newInputStream(path)) {
            return content.readNBytes(limit + 1);
        }
    }
}
