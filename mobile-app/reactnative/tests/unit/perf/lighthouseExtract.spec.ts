// Closes the last ephemeral link in the performance gate.
//
// docs/performance/PERFORMANCE_AUDIT.md §11 promises that every number in the
// evidence file is reproducible, but until now the Lighthouse -> JSON step lived
// only in /tmp: a run record was machine-extracted by an ad-hoc python script that
// no CI checkout contains. That is how the committed `runs` array lost 13 records
// on 2026-12-16 — the regeneration logic existed in one place, in one session.
//
// scripts/perf/extract-lighthouse.mjs is that logic, in-repo. This spec pins the
// field contract and the three things most likely to be silently wrong: the
// unused-JavaScript denominators (audited bytes vs transferred bytes, audit §12.3),
// the simulated/observed split (a throttled estimate is not a measurement, and the
// `largest-contentful-paint` numericValue is the throttled one), and the behaviour when
// an audit is absent for a route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRun } from '../../../scripts/perf/extract-lighthouse.mjs';

// A minimal report shaped like Lighthouse 12.8.2's JSON output: the audits this
// extractor reads, with values chosen so every derived number is checkable by hand.
const report = {
  fetchTime: '2026-12-16T10:00:00.000Z',
  requestedUrl: 'http://127.0.0.1:8097/login',
  configSettings: { formFactor: 'mobile' },
  categories: {
    performance: { score: 0.3249 },
    accessibility: { score: 0.85 },
    'best-practices': { score: 0.96 },
    seo: { score: 0.82 },
  },
  audits: {
    'first-contentful-paint': { numericValue: 3312.8, displayValue: '3.3 s', score: 0.11, scoreDisplayMode: 'numeric' },
    'largest-contentful-paint': { numericValue: 17360.7, displayValue: '17.4 s', score: 0.05, scoreDisplayMode: 'numeric' },
    'speed-index': { numericValue: 7696.9, displayValue: '7.7 s', score: 0.5, scoreDisplayMode: 'numeric' },
    'total-blocking-time': { numericValue: 3035, displayValue: '3,035 ms', score: 0.02, scoreDisplayMode: 'numeric' },
    'cumulative-layout-shift': { numericValue: 0.001, displayValue: '0', score: 1, scoreDisplayMode: 'numeric' },
    interactive: { numericValue: 17391, displayValue: '17.4 s', score: 0.1, scoreDisplayMode: 'numeric' },
    'bootup-time': { numericValue: 4700, displayValue: '4.7 s', score: 0.3, scoreDisplayMode: 'numeric' },
    'mainthread-work-breakdown': { numericValue: 6300, displayValue: '6.3 s', score: 0.2, scoreDisplayMode: 'numeric' },
    'max-potential-fid': { numericValue: 933, displayValue: '933 ms', score: 0.4, scoreDisplayMode: 'numeric' },
    'server-response-time': { numericValue: 1.42, displayValue: '1 ms', score: 1, scoreDisplayMode: 'numeric' },
    'dom-size': { numericValue: 77, displayValue: '77 elements', score: 1, scoreDisplayMode: 'numeric' },
    'total-byte-weight': { numericValue: 2506272, displayValue: 'Total weight: 2,448 KiB', score: 1, scoreDisplayMode: 'numeric' },
    'resource-summary': {
      score: 1,
      scoreDisplayMode: 'numeric',
      details: { items: [
        { resourceType: 'total', transferSize: 2491583 },
        { resourceType: 'script', transferSize: 2015791 },
        { resourceType: 'font', transferSize: 474827 },
        { resourceType: 'document', transferSize: 1225 },
        // an image row and a third-party row are deliberately absent: not every
        // route has them, and the extractor must not throw
      ] },
    },
    'long-tasks': { details: { items: [
      { duration: 400 }, { duration: 933.4 }, { duration: 120.2 }, { duration: 700 }, { duration: 55 }, { duration: 300 },
    ] } },
    'network-requests': { details: { items: new Array(101).fill({}) } },
    'errors-in-console': { numericValue: null, details: { items: [{}, {}] } },
    'unused-javascript': {
      numericValue: 1200,
      displayValue: '1,454 KiB',
      score: 0.2,
      scoreDisplayMode: 'numeric',
      details: { items: [
        { wastedBytes: 1000000, totalBytes: 1300000 },
        { wastedBytes: 488985, totalBytes: 626021 },
      ] },
    },
    // informational audits must never land in failingAudits
    'is-on-https': { score: 0, scoreDisplayMode: 'informative' },
    'metrics': { details: { items: [{
      observedFirstContentfulPaint: 1801, observedLoad: 902, observedLargestContentfulPaint: 2298,
    }] } },
    'modern-image-formats': { score: null, scoreDisplayMode: 'notApplicable' },
  },
};

test('a run record carries the committed field set, derived from the report', () => {
  const r = buildRun(report, 'final-login');
  assert.deepEqual(Object.keys(r).sort(), [
    'consoleErrors', 'domElements', 'failingAudits', 'formFactor', 'longTasksMs', 'measuredAtUtc', 'name',
    'observedUnthrottledMs', 'requestCount', 'scores', 'serverResponseMs', 'simulated', 'simulatedMs',
    'totalByteWeight', 'transferBytes', 'unusedJavaScript', 'url',
  ].sort());
  assert.equal(r.name, 'final-login');
  assert.equal(r.url, 'http://127.0.0.1:8097/login');
  assert.equal(r.formFactor, 'mobile');
  assert.equal(r.measuredAtUtc, '2026-12-16T10:00:00.000Z');
  assert.equal(r.scores.performance, 0.325, 'scores are rounded to three decimals');
  assert.equal(r.scores.seo, 0.82);
});

test('simulated metrics are Lighthouse displayValue strings, not raw numbers', () => {
  const { simulated } = buildRun(report, 'x');
  assert.equal(simulated.LCP, '17.4 s');
  assert.equal(simulated.TBT, '3,035 ms');
  assert.equal(simulated.scriptEval, '4.7 s');
});

test('observedUnthrottledMs holds only numbers the trace really observed', () => {
  const r = buildRun(report, 'x');
  assert.deepEqual(Object.keys(r.observedUnthrottledMs).sort(), ['FCP', 'LCP', 'Load']);
  assert.equal(r.observedUnthrottledMs.FCP, 1801);
  assert.equal(r.observedUnthrottledMs.Load, 902);
  // 2298 is the unthrottled trace reading of LCP. The simulated estimate for the same run
  // is 17360.7, and it used to be stored here — which is exactly the "17 s unthrottled"
  // claim about a 2.3 s page that this split exists to prevent.
  assert.equal(r.observedUnthrottledMs.LCP, 2298);
});

test('simulatedMs keeps the throttled audit numbers that budgets.json is written against', () => {
  const s = buildRun(report, 'x').simulatedMs;
  assert.deepEqual(Object.keys(s).sort(), ['FCP', 'LCP', 'SpeedIndex', 'TBT', 'TTI']);
  assert.equal(s.LCP, 17360.7);
  assert.equal(s.TBT, 3035);
  assert.equal(s.TTI, 17391);
  assert.equal(s.FCP, 3312.8);
  assert.equal(s.SpeedIndex, 7696.9);
});

test('unused JavaScript reports both denominators and they differ', () => {
  const u = buildRun(report, 'x').unusedJavaScript;
  assert.equal(u.wastedBytes, 1488985);
  assert.equal(u.wastedKiB, 1454);
  assert.equal(u.auditedScriptBytes, 1926021);
  assert.equal(u.scriptBytesTransferred, 2015791);
  // 1,488,985 / 1,926,021 = 77.31 % and / 2,015,791 = 73.87 %: the audit's own
  // denominator is the higher of the two, and §12.3 of the audit tabulates that one
  assert.equal(u.unusedShareOfAuditedPct, 77.3);
  assert.equal(u.unusedSharePct, 73.9);
});

test('long tasks are capped at five and ordered longest first', () => {
  assert.deepEqual(buildRun(report, 'x').longTasksMs, [933, 700, 400, 300, 120]);
});

test('absent resource rows and missing audits read as null, never as a zero budget win', () => {
  const r = buildRun(report, 'x');
  assert.equal(r.transferBytes.image, null, 'no image row in resource-summary');
  assert.equal(r.transferBytes.thirdParty, null);
  const bare = buildRun({ categories: {}, audits: {}, configSettings: {} }, 'bare');
  assert.equal(bare.scores.performance, 0);
  assert.equal(bare.totalByteWeight, null);
  assert.equal(bare.requestCount, 0);
  assert.equal(bare.unusedJavaScript.unusedSharePct, 0);
  assert.deepEqual(bare.failingAudits, []);
});

test('failingAudits keeps numeric/binary scores below 0.9 and drops informational ones', () => {
  const failing = buildRun(report, 'x').failingAudits;
  assert.ok(failing.includes('largest-contentful-paint'));
  assert.ok(failing.includes('unused-javascript'));
  assert.ok(!failing.includes('is-on-https'), 'informative audits are not budget failures');
  assert.ok(!failing.includes('cumulative-layout-shift'), 'score 1 passes');
  assert.ok(!failing.includes('modern-image-formats'), 'null score is not a failure');
});

test('a variant label is only written when supplied', () => {
  assert.equal('variant' in buildRun(report, 'x'), false);
  assert.equal(buildRun(report, 'x', 'my tree').variant, 'my tree');
});
