import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { inspectLegacySnapshot, legacyPreflightReport } from './legacy-snapshot-validation.js';

function readUtf8(path: string, limit: number, tooLarge: string) {
  if (fs.statSync(path).size > limit) throw new Error(tooLarge);
  const bytes = fs.readFileSync(path);
  if (bytes.length > limit) throw new Error(tooLarge);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

let rejectChecksum: string | undefined;
try {
  const args = process.argv.slice(2);
  const reportReject = args.length === 7 && args[6] === '--report-reject-checksum';
  const verifyReport = args.length === 10 && args[6] === '--verify-report' && Boolean(args[7])
    && args[8] === '--archive-file-checksum' && /^[a-f0-9]{64}$/.test(args[9]);
  if ((args.length !== 6 && !verifyReport && !reportReject) || args[0] !== '--dry-run' || args[2] !== '--checksum' || args[4] !== '--revision'
    || !/^(0|[1-9][0-9]*)$/.test(args[5])) throw new Error('invalid_dry_run_arguments');
  // Preserve BOM as a character so JSON admission rejects it; never silently change archived bytes.
  const raw = readUtf8(args[1], 64 * 1024 * 1024, 'snapshot_too_large');
  if (reportReject) rejectChecksum = createHash('sha256').update(raw).digest('hex');
  const report = legacyPreflightReport(inspectLegacySnapshot(raw, args[3], Number(args[5])));
  if (verifyReport) {
    if (report.fileChecksum !== args[9]) throw new Error('archive_file_checksum_mismatch');
    const expected = readUtf8(args[7], 64 * 1024, 'preflight_report_too_large');
    let parsed: unknown;
    try { parsed = JSON.parse(expected); } catch { throw new Error('invalid_preflight_report'); }
    if (!isDeepStrictEqual(parsed, report)) throw new Error('preflight_report_mismatch');
  }
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  const code = error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'snapshot_read_failed';
  console.error(JSON.stringify({ passed: false, code, fileChecksum: rejectChecksum }));
  process.exitCode = 1;
}
