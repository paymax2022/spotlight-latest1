#!/usr/bin/env node
/**
 * Lighthouse report JSON -> a run record for
 * docs/performance/data/mobile-lighthouse-2026-12-16.json (`runs[]`).
 *
 * This file exists because the extraction step used to live only in /tmp. The
 * committed evidence array was rebuilt by hand twice on 2026-12-16 and one of those
 * passes wiped 13 run records; a number whose generator is not in the repo is not
 * reproducible, so the generator is now here and its contract is pinned by
 * tests/unit/perf/lighthouseExtract.spec.ts.
 *
 * Usage:
 *   node scripts/perf/extract-lighthouse.mjs /tmp/lh-out                  # every *.report.json
 *   node scripts/perf/extract-lighthouse.mjs a.report.json b.report.json   # explicit files
 *   node scripts/perf/extract-lighthouse.mjs /tmp/lh-out --pretty
 *
 * Field decisions that are easy to get wrong and are therefore deliberate:
 *   - A run measured with `--throttling-method=simulate` yields the same metric three ways,
 *     and they differ by an order of magnitude, so they get three blocks: `simulated`
 *     (Lighthouse's throttled displayValue strings — the numbers shown in the report),
 *     `simulatedMs` (the same metrics as numbers, which is what budgets.json is written
 *     against), and `observedUnthrottledMs` (what the trace actually did on this machine,
 *     unthrottled). On the final tree those are LCP 17.4 s / 17,360.7 ms / 2,298 ms.
 *     Merging them is how a "we measured 1.8 s" claim gets made about a 17 s page — and
 *     note that `largest-contentful-paint`'s `numericValue` is the *simulated* number, so
 *     it must not be read as an observed one; the observed readings live in `metrics`.
 *   - `unusedJavaScript` reports BOTH denominators: `unusedShareOfAuditedPct` (what the
 *     `unused-javascript` audit itself inspected — the column in PERFORMANCE_AUDIT.md
 *     §12.3) and `unusedSharePct` (share of transferred script).
 *   - `scores` are Lighthouse's own 0–1 fractions; every table in the audit and every
 *     milestone in budgets.json uses the 0–100 form.
 *   - A missing audit or a missing resource-summary row yields `null`, never `0`. A
 *     budget that reads an unmeasured payload as zero passes vacuously.
 */
import fs from 'node:fs';
import path from 'node:path';

const round = (n, p = 0) => (n == null ? n : Number(Number(n).toFixed(p)));

const audit = (r, k) => (r.audits?.[k] ?? {});
const num = (r, k) => audit(r, k).numericValue ?? null;
const disp = (r, k) => audit(r, k).displayValue ?? null;
const items = (r, k) => audit(r, k).details?.items ?? [];

/**
 * One Lighthouse run -> the run-record shape stored in docs/performance/data/.
 *
 * The record is a JSON document whose fields grow with the audit, and `variant` exists only on
 * a labelled run (see the tail of this function), so the seam is typed as an open record. The
 * strictness that matters lives in the schema assertions of the specs that read it.
 *
 * @param {any} report
 * @param {string} name
 * @param {string} [variant]
 * @returns {Record<string, any>}
 */
export function buildRun(report, name, variant) {
  const summary = {};
  for (const it of items(report, 'resource-summary')) summary[it.resourceType] = it.transferSize ?? null;

  const unused = items(report, 'unused-javascript');
  const wastedBytes = unused.reduce((s, i) => s + (i.wastedBytes ?? 0), 0);
  const auditedScriptBytes = unused.reduce((s, i) => s + (i.totalBytes ?? 0), 0);
  const scriptBytesTransferred = summary.script ?? null;

  const longTasks = items(report, 'long-tasks')
    .map((i) => i.duration ?? 0)
    .sort((a, b) => b - a)
    .slice(0, 5)
    .map((d) => round(d));

  const trace = items(report, 'metrics')[0] ?? {};

  const record = {
    name,
    url: report.requestedUrl ?? report.finalUrl ?? null,
    formFactor: report.configSettings?.formFactor ?? null,
    scores: Object.fromEntries(
      ['performance', 'accessibility', 'best-practices', 'seo'].map((k) => [k, round(report.categories?.[k]?.score ?? 0, 3)]),
    ),
    simulated: {
      FCP: disp(report, 'first-contentful-paint'),
      LCP: disp(report, 'largest-contentful-paint'),
      SpeedIndex: disp(report, 'speed-index'),
      TBT: disp(report, 'total-blocking-time'),
      CLS: disp(report, 'cumulative-layout-shift'),
      TTI: disp(report, 'interactive'),
      scriptEval: disp(report, 'bootup-time'),
      mainThread: disp(report, 'mainthread-work-breakdown'),
      maxPotentialFID: disp(report, 'max-potential-fid'),
    },
    simulatedMs: {
      FCP: round(num(report, 'first-contentful-paint'), 1),
      LCP: round(num(report, 'largest-contentful-paint'), 1),
      SpeedIndex: round(num(report, 'speed-index'), 1),
      TBT: round(num(report, 'total-blocking-time'), 1),
      TTI: round(num(report, 'interactive'), 1),
    },
    observedUnthrottledMs: {
      FCP: trace.observedFirstContentfulPaint ?? null,
      LCP: trace.observedLargestContentfulPaint ?? null,
      Load: trace.observedLoad ?? null,
    },
    transferBytes: {
      total: summary.total ?? null,
      script: scriptBytesTransferred,
      font: summary.font ?? null,
      image: summary.image ?? null,
      document: summary.document ?? null,
      thirdParty: summary['third-party'] ?? null,
    },
    totalByteWeight: num(report, 'total-byte-weight'),
    domElements: num(report, 'dom-size'),
    serverResponseMs: round(num(report, 'server-response-time') ?? 0, 2),
    longTasksMs: longTasks,
    failingAudits: Object.entries(report.audits ?? {})
      .filter(([, v]) => v?.score != null && v.score < 0.9 && ['binary', 'numeric'].includes(v.scoreDisplayMode))
      .map(([k]) => k),
    unusedJavaScript: {
      wastedBytes,
      wastedKiB: round(wastedBytes / 1024),
      estSavingsMs: num(report, 'unused-javascript'),
      display: disp(report, 'unused-javascript'),
      scriptBytesTransferred,
      auditedScriptBytes,
      unusedSharePct: round((100 * wastedBytes) / (scriptBytesTransferred || 1), 1),
      unusedShareOfAuditedPct: round((100 * wastedBytes) / (auditedScriptBytes || 1), 1),
    },
    requestCount: items(report, 'network-requests').length,
    consoleErrors: items(report, 'errors-in-console').length,
    measuredAtUtc: report.fetchTime ?? null,
  };
  if (variant) record.variant = variant;
  return record;
}

function collect(argv) {
  const pretty = argv.includes('--pretty');
  const targets = argv.filter((a) => !a.startsWith('--'));
  const files = [];
  for (const t of targets) {
    if (fs.existsSync(t) && fs.statSync(t).isDirectory()) {
      files.push(...fs.readdirSync(t).filter((f) => f.endsWith('.report.json')).sort().map((f) => path.join(t, f)));
    } else if (fs.existsSync(t)) {
      files.push(t);
    } else {
      console.error(`no such report or directory: ${t}`);
      process.exit(2);
    }
  }
  if (!files.length) {
    console.error('usage: extract-lighthouse.mjs <reportDir|report.json ...> [--pretty]');
    process.exit(2);
  }
  return { files, pretty };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { files, pretty } = collect(process.argv.slice(2));
  const runs = files.map((f) => buildRun(JSON.parse(fs.readFileSync(f, 'utf8')), path.basename(f).replace(/\.report\.json$/, '')));
  process.stdout.write(`${JSON.stringify(runs, null, pretty ? 2 : 0)}\n`);
  process.stderr.write(`${runs.length} run records from ${files.length} reports\n`);
}
