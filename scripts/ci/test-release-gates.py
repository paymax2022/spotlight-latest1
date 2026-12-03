#!/usr/bin/env python3
"""Pins the verdict logic of release-gates.py. Runs in ci.yml's secret-hygiene job.

release-gates.py is the only thing between a push to main and a production deploy,
and it decides by polling an API — so its verdicts are driven here by fixtures
instead of being discovered during a release. Sub-second, no network.
"""

import contextlib
import importlib.util
import inspect
import io
import os
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("rg", ROOT / "scripts/ci/release-gates.py")
rg = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rg)

failures = []
# Distinguishes "the caller did not supply this fact" from "the fact is None/empty",
# which is the whole difference between an unreadable successor and a successor with
# no files at all. release-gates.py keeps its own private sentinel for the same reason.
_UNSET = object()
CI = rg.CI_WORKFLOW
INTEG = rg.INTEG_WORKFLOW
REQ = rg.required_names()


def check(name, got, want):
    if got != want:
        failures.append(f"{name}: got {got!r}, want {want!r}")


def cr(name, conclusion="success", status="completed", id=1):
    return {"name": name, "conclusion": conclusion, "status": status, "id": id}


def run(path, conclusion="success", status="completed", event="push", id=1,
        head_sha=None):
    row = {"path": path, "conclusion": conclusion, "status": status,
           "event": event, "id": id}
    # `head_sha` is what the tree-keyed reuse path resolves to a TREE, so it stays
    # optional here and the pre-existing fixtures keep the shape they were written
    # against.
    if head_sha:
        row["head_sha"] = head_sha
    return row


# The commit this gate is judging, and the two facts the quiet verdicts now have
# to prove instead of assume.
SHA = "a" * 40
OTHER = "b" * 40
DOCS = ["docs/devops/deployment-matrix.md", "README.md"]
CODE = ["backend/internal/telemedicine/service.go", "README.md"]


def green_set():
    """The fixture that means 'everything this commit needs is green'."""
    return ([cr(n, id=i) for i, n in enumerate(REQ, start=1)],
            [run(CI, id=900), run(INTEG, id=901)])


def decide(check_runs, runs, event="push", absence_settled=True,
           paths=None, tip=None, sha=SHA, tip_paths=_UNSET,
           reusable_integ=_UNSET):
    # Passed only when supplied, so the pre-existing cases keep driving the
    # signature they were written against and a new failure names the NEW behaviour
    # instead of aborting the whole suite on the first line.
    extra = {} if tip_paths is _UNSET else {"main_tip_paths": tip_paths}
    if reusable_integ is not _UNSET:
        extra["reusable_integ"] = reusable_integ
    return rg.classify(check_runs, runs, REQ, event, absence_settled,
                       changed_paths=paths, main_tip=tip, sha=sha, **extra)


class _Clock:
    """Deterministic time so `wait` can be driven to a timeout without sleeping."""

    def __init__(self, step):
        self.now = 0.0
        self.step = step
        self.sleeps = 0

    def __call__(self):
        self.now += self.step
        return self.now

    def sleep(self, _seconds):
        self.sleeps += 1


def quiet(argv):
    """Run main() with both streams captured AND the runner's output files
    detached — otherwise the test appends a stray `verdict=proceed` line to the
    real GITHUB_OUTPUT of whichever ci.yml job runs it."""
    saved = {k: os.environ.pop(k, None) for k in ("GITHUB_OUTPUT", "GITHUB_STEP_SUMMARY")}
    try:
        with contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()):
            return rg.main(argv)
    finally:
        for k, v in saved.items():
            if v is not None:
                os.environ[k] = v


# --- the happy path ----------------------------------------------------------
crs, runs = green_set()
check("all green -> proceed", decide(crs, runs).decision, "proceed")

# --- unsettled states must WAIT, not pass ------------------------------------
# Would break if classify() treated a missing required name as satisfied.
check("missing required name -> waiting",
      decide(crs[:-1], runs).decision, "waiting")
# Would break if classify() read status only, or conclusion only.
check("in_progress -> waiting",
      decide([cr(REQ[0], status="in_progress", conclusion=None)] + crs[1:], runs).decision,
      "waiting")

# --- red must FAIL -----------------------------------------------------------
# Would break if classify() let one red name ride along with eight green ones.
check("one failure -> failed",
      decide([cr(REQ[0], conclusion="failure")] + crs[1:], runs).decision, "failed")
check("integ run failed -> failed",
      decide(crs, [run(CI, id=900), run(INTEG, conclusion="failure", id=901)]).decision,
      "failed")

# --- cancelled means a NEWER commit owns this release ------------------------
# Would break if classify() reported cancelled as failed: that would page a human
# about a release that was correctly superseded.
check("required name cancelled -> superseded",
      decide([cr(REQ[0], conclusion="cancelled")] + crs[1:], runs, tip=OTHER).decision,
      "superseded")
check("ci run cancelled -> superseded",
      decide(crs, [run(CI, conclusion="cancelled", id=900), run(INTEG, id=901)],
             tip=OTHER).decision, "superseded")
check("integ run cancelled -> superseded",
      decide(crs, [run(CI, id=900), run(INTEG, conclusion="cancelled", id=901)],
             tip=OTHER).decision, "superseded")

# THE OTHER HALF OF THE SILENCE. `superseded` exits 0 and deploys nothing, so it
# is only honest if a newer commit really does own the release. Two ways that can
# be false: the cancelled commit is still main's tip (nothing superseded it, and
# no later push will ever revisit it), or main's tip could not be read at all.
# Would break if classify() kept asserting a successor it never checked for.
check("cancelled while still main's tip -> failed",
      decide([cr(REQ[0], conclusion="cancelled")] + crs[1:], runs, tip=SHA).decision,
      "failed")
check("cancelled with an unreadable tip -> failed",
      decide([cr(REQ[0], conclusion="cancelled")] + crs[1:], runs, tip=None).decision,
      "failed")
check("superseded names the successor",
      OTHER[:9] in decide([cr(REQ[0], conclusion="cancelled")] + crs[1:], runs,
                          tip=OTHER).reason, True)

# --- THE THIRD SILENCE: a green train whose tree main has already moved past ---
# Cancellation was the only path to `superseded`, so a stale-but-green train was
# allowed to deploy. That is not hypothetical: `gh run rerun <old failed train>`
# re-queues a commit two behind main, its gates then read green (they are the OLD
# attempt's green rows), and the gate returns `proceed` — shipping a stale tree and
# overwriting whatever the newer train put there. So the tip is compared on the
# proceed path too. Would break if classify() still reached `proceed` on a moved tip.
check("green but main moved on -> superseded",
      decide(*green_set(), tip=OTHER, tip_paths=CODE).decision, "superseded")
check("stale-tree supersession names the successor",
      OTHER[:9] in decide(*green_set(), tip=OTHER, tip_paths=CODE).reason, True)
# `superseded` is only honest if the newer commit really will ship this content. A
# DOCS-only successor produces its own train, whose gate answers `noop_docs_only`
# and deploys nothing — so refusing here would strand the code forever, which is a
# worse silence than the one being fixed. Would break if the rule ignored the
# successor's diff.
check("successor is docs-only -> still proceed",
      decide(*green_set(), tip=OTHER, tip_paths=DOCS).decision, "proceed")
check("proceed says the successor was docs-only",
      "docs-only" in decide(*green_set(), tip=OTHER, tip_paths=DOCS).reason, True)
# Same two guards the other quiet verdicts already carry: an unreadable fact and an
# empty one are not evidence, and neither may decide a deploy silently.
check("successor diff unreadable -> failed",
      decide(*green_set(), tip=OTHER, tip_paths=None).decision, "failed")
check("successor diff empty -> failed",
      decide(*green_set(), tip=OTHER, tip_paths=[]).decision, "failed")
# Still main's tip -> nothing superseded it, so the normal release is untouched.
check("green with tip equal to this sha -> proceed",
      decide(*green_set(), tip=SHA, tip_paths=[]).decision, "proceed")
# A rollback dispatches an OLD sha on purpose: main's tip is different by
# definition, so the drift rule must be push-only or it would refuse every rollback.
# Would break if the rule read the tip without reading `event`.
check("dispatch of an old sha is not called stale",
      decide(*green_set(), event="workflow_dispatch", tip=OTHER,
             tip_paths=CODE).decision, "proceed")
# Red stays red: a stale tree that ALSO failed a required check must page a human
# about the failure, not bury it under a benign supersession.
check("stale + red -> failed, not superseded",
      decide([cr(REQ[0], conclusion="failure")] + crs[1:], runs, tip=OTHER,
             tip_paths=CODE).decision, "failed")

# --- a non-required lane going red must NOT stop a release -------------------
# `security` (CodeQL/gitleaks/trivy) and ci-optimized.yml both fire on a main push
# and are in .github/required-checks.txt's absence. Would break if classify()
# iterated all check-runs instead of only the required names.
check("non-required red -> proceed",
      decide(crs + [cr("security / codeql", conclusion="failure", id=99)], runs).decision,
      "proceed")

# --- a docs-only push is PROVEN from the commit's own diff -------------------
# ci.yml ignores ['**.md','docs/**'] on push to main, so a docs-only commit
# legitimately produces zero check-runs. It used to be inferred from that
# absence alone — and a commit that DOES touch code but lost its CI run looks
# identical from the run list, so it too would exit 0 and deploy nothing, with
# nothing later ever revisiting that SHA. Would break if classify() went back to
# reading "no ci.yml run" as "docs-only".
check("no ci run, absence not settled -> waiting",
      decide([], [], absence_settled=False, paths=DOCS).decision, "waiting")
check("docs diff, settled, push -> noop_docs_only",
      decide([], [], absence_settled=True, paths=DOCS).decision, "noop_docs_only")
check("noop names the diff it read",
      DOCS[1] in decide([], [], absence_settled=True, paths=DOCS).reason, True)
# THE ONE THAT MATTERS: same shape as the line above, one deployable path added.
check("code diff, settled, push -> failed",
      decide([], [], absence_settled=True, paths=CODE).decision, "failed")
check("failure names the deployable path",
      CODE[0] in decide([], [], absence_settled=True, paths=CODE).reason, True)
# A diff that cannot be read, and a diff that is empty, prove nothing in either
# direction. Both must be loud: silence is the failure being fixed.
check("unreadable diff, settled, push -> failed",
      decide([], [], absence_settled=True, paths=None).decision, "failed")
check("empty diff, settled, push -> failed",
      decide([], [], absence_settled=True, paths=[]).decision, "failed")
# And each says which of the two happened, because "no ci.yml run and no changed
# files" is a different thing to go and look at than "the API would not answer".
check("unreadable diff says it could not read the files",
      "could not be read" in decide([], [], absence_settled=True, paths=None).reason,
      True)
check("empty diff says it saw no files",
      "no changed files" in decide([], [], absence_settled=True, paths=[]).reason,
      True)
# THE DANGEROUS ONE. On a dispatch the SHA may be old enough that its runs are past
# retention; reading that as "docs-only" would silently skip the rollback the
# operator asked for. Would break if classify() ignored `event`.
check("no ci run, settled, dispatch -> failed",
      decide([], [], event="workflow_dispatch", absence_settled=True,
             paths=DOCS).decision, "failed")

# --- the ignore list is a checked copy, not a hand-synced one ----------------
# classify() decides with ci.yml's own paths-ignore. If someone edits the
# workflow and not the gate, every docs-only push changes verdict on a silent
# release and nothing else notices. Would break on that drift.
_push_block = re.search(r"\n  push:\n(.*?)\n  pull_request:",
                        (ROOT / ".github/workflows/ci.yml").read_text(encoding="utf-8"),
                        re.S).group(1)
check("ci.yml paths-ignore matches the gate's copy",
      re.findall(r"^\s*-\s*'([^']+)'", _push_block, re.M), list(rg.DOCS_IGNORE_GLOBS))
for path, want in [("docs/devops/a.md", True), ("README.md", True),
                   ("docs/a/b/c.md", True), ("notes.md", True),
                   ("backend/internal/x.go", False), (".github/workflows/ci.yml", False),
                   ("CLAUDE.md", True),
                   # `docs/**` is what ci.yml ignores, so a non-markdown file under
                   # docs/ really does skip CI. The predicate mirrors the filter, not
                   # a theory of what counts as documentation — anything else drifts.
                   ("docs/x.go", True)]:
    check(f"is_docs_path({path!r})", rg.is_docs_path(path), want)

# --- integration-verify is waited on as a RUN, not a check-run name ----------
# No check-run named `integration-verify` exists; the workflow produces check-runs
# named for its own jobs. Would break if the gate looked for that name instead.
check("integ run missing -> waiting and names it",
      INTEG + " run" in decide(crs, [run(CI, id=900)]).unsettled, True)
# A skipped run is satisfied: integration-verify has no paths filter, but a
# workflow_dispatch-only run of it would legitimately report skipped.
check("integ run skipped -> proceed",
      decide(crs, [run(CI, id=900), run(INTEG, conclusion="skipped", id=901)]).decision,
      "proceed")
# A pull_request run of the same path is a DIFFERENT commit's evidence.
check("only a pull_request integ run -> waiting",
      decide(crs, [run(CI, id=900),
                   run(INTEG, event="pull_request", id=901)]).decision, "waiting")

# --- re-runs: the LATEST attempt decides, not the greenest -------------------
# A re-run creates a NEW check-run id. "Any green attempt wins" would let a re-run
# hide the very failure that prompted it.
check("older failure + newer success -> proceed",
      decide([cr(REQ[0], conclusion="failure", id=5)] +
             [cr(REQ[0], conclusion="success", id=50)] + crs[1:], runs).decision,
      "proceed")
check("older success + newer failure -> failed",
      decide([cr(REQ[0], conclusion="success", id=5)] +
             [cr(REQ[0], conclusion="failure", id=50)] + crs[1:], runs).decision,
      "failed")
check("latest_run picks the greatest id",
      rg.latest_run([run(CI, conclusion="failure", id=5),
                     run(CI, conclusion="success", id=50)], CI)["id"], 50)

# --- `skipped` satisfies a required name ------------------------------------
# Module lanes are gated on the router and report skipped when their module did
# not change; GitHub itself treats a skipped required check as satisfied.
check("required name skipped -> proceed",
      decide([cr(REQ[0], conclusion="skipped")] + crs[1:], runs).decision, "proceed")

# --- --paginate CONCATENATES object-valued pages ----------------------------
# gh api --paginate merges into one array only when each page IS an array. Both
# endpoints used here return objects, so the blob arrives as `{...}{...}` and
# json.loads() would raise on the second brace. A commit here returns 50
# check-runs, so this path is exercised on the very first real run.
check("pages walks concatenated objects",
      [p["n"] for p in rg.pages('{"n": 1}\n{"n": 2}')], [1, 2])
check("pages handles one page",
      [p["n"] for p in rg.pages('{"n": 1}')], [1])
check("pages handles a trailing newline",
      [p["n"] for p in rg.pages('{"n": 1}\n')], [1])
check("pages handles empty input",
      list(rg.pages("")), [])

# --- the required-checks file itself -----------------------------------------
# Would break if required_names() kept blank lines or comment lines, which would
# make every gate wait forever on a name that can never report. The file is sectioned
# now (@all / @<branch>), so the same failure mode has a new trigger: a leaked section
# directive. And this gate deploys nothing until ALL of these are green, so a private
# parse that missed the five ci-optimized contexts would release under a red secrets
# scan — the count is pinned, not merely observed.
check("required_names count", len(REQ), 14)
check("required_names unique", len(set(REQ)), 14)
check("required_names has no empties", "" in REQ, False)
check("required_names includes actionlint",
      "workflows (actionlint)" in REQ, True)
check("required_names includes the ci-optimized secrets gate",
      "secrets-scan" in REQ, True)
check("required_names excludes section directives",
      [n for n in REQ if n.startswith("@")], [])

# --- wait() must return at once when green, and time out deterministically ---
crs, runs = green_set()
clock = _Clock(0)
got = rg.wait("a" * 40, REQ, "push", 2400, 300,
              lambda sha: crs, lambda sha: runs,
              sleep=clock.sleep, clock=clock, log=lambda *_: None)
check("wait returns immediately on green", got.decision, "proceed")
check("wait did not sleep on green", clock.sleeps, 0)

clock = _Clock(30)  # each iteration advances 30s; POLL_SECONDS is 30
got = rg.wait("a" * 40, REQ, "push", 120, 30,
              lambda sha: [],                      # nothing has reported yet
              lambda sha: [run(CI, status="in_progress", conclusion=None, id=1)],
              sleep=clock.sleep, clock=clock, log=lambda *_: None)
# Would break if wait() ignored budget_s and polled forever — that is a hung
# release job holding the concurrency slot, which blocks every later main push.
check("wait times out", got.decision, "timeout")
check("wait slept 4 times before a 120s budget", clock.sleeps, 4)
check("timeout names the unsettled integ run", INTEG + " run" in got.unsettled, True)

# --- wait() must FETCH the evidence classify() now demands -------------------
# Pure logic that is never wired into the polling loop would fix nothing on a
# real release. 600s steps clear the 300s absence budget on the first poll.
got = rg.wait(SHA, REQ, "push", 2400, 300,
              lambda sha: [], lambda sha: [],
              fetch_commit_files=lambda sha: CODE,
              sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
check("wait reads the diff before calling an absent CI docs-only",
      got.decision, "failed")
got = rg.wait(SHA, REQ, "push", 2400, 300,
              lambda sha: [], lambda sha: [],
              fetch_commit_files=lambda sha: DOCS,
              sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
check("wait still no-ops a genuinely docs-only push",
      got.decision, "noop_docs_only")

cancelled = [cr(REQ[0], conclusion="cancelled", id=1)] + \
            [cr(n, id=i) for i, n in enumerate(REQ[1:], start=2)]
got = rg.wait(SHA, REQ, "push", 2400, 300,
              lambda sha: cancelled,
              lambda sha: [run(CI, id=900), run(INTEG, id=901)],
              fetch_main_tip=lambda: OTHER,
              sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
check("wait fetches main's tip so superseded can name a successor",
      got.decision, "superseded")
got = rg.wait(SHA, REQ, "push", 2400, 300,
              lambda sha: cancelled,
              lambda sha: [run(CI, id=900), run(INTEG, id=901)],
              sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
check("a cancelled check with no tip fetcher is not silently superseded",
      got.decision, "failed")

# And the tip must be re-read EVERY poll, not cached from the first one: the whole
# point is that main moves WHILE this train's CI runs. A commit fetched once at t=0
# still equals the sha, so a cached read would approve the stale deploy the rule
# exists to refuse. CI is therefore unsettled on poll 1 (the gate is still waiting)
# and fully green on poll 2 — which is when the tip has already moved.
class _Polls:
    def __init__(self, crs, runs, after, tip):
        self.crs, self.runs, self.after, self.tip = crs, runs, after, tip
        self.n = 0
        self.tip_calls = 0

    def check_runs(self, _sha):
        self.n += 1
        if self.n < self.after:
            return ([cr(REQ[0], status="in_progress", conclusion=None, id=1)] +
                    self.crs[1:])
        return self.crs

    def runs_for(self, _sha):
        return self.runs

    def main_tip(self):
        self.tip_calls += 1
        return SHA if self.n < self.after else self.tip


crs, runs = green_set()
p = _Polls(crs, runs, 2, OTHER)
got = rg.wait(SHA, REQ, "push", 2400, 300,
              p.check_runs, p.runs_for,
              fetch_commit_files=lambda sha: CODE,
              fetch_main_tip=p.main_tip,
              sleep=_Clock(30).sleep, clock=_Clock(30), log=lambda *_: None)
check("wait re-reads main's tip every poll and supersedes a stale green train",
      got.decision, "superseded")
check("tip was read once per poll", p.tip_calls > 1, True)
# The successor's OWN diff has to be fetched by id, or the docs-only escape hatch is
# unreachable in production and every mid-flight merge strands a release.
seen = []
got = rg.wait(SHA, REQ, "push", 2400, 300,
              lambda sha: crs, lambda sha: runs,
              fetch_commit_files=lambda sha: seen.append(sha) or
              (DOCS if sha == OTHER else CODE),
              fetch_main_tip=lambda: OTHER,
              sleep=_Clock(30).sleep, clock=_Clock(30), log=lambda *_: None)
check("wait reads the successor's files, not just its sha", OTHER in seen, True)
check("docs-only successor does not strand the release", got.decision, "proceed")

# --- the absence branch must not trust ONE index-backed query -----------------
# Measured on 2026-12-02: main trains `d99186454` (created 17:28:40Z) and `0b84626b4`
# (created 17:58:26Z) both halted with
# `failed — no .github/workflows/ci.yml run for a push that changes deployable paths`
# while their ci.yml push runs were already QUEUED AND RUNNING — `46935202392` was
# created and started at 17:58:25Z, five seconds before the gate's first poll, and
# finished green at 18:24:56Z. Nothing deployed. The gate's only evidence that CI
# "never ran" was `GET /actions/runs?head_sha=`, an index-backed search that can answer
# zero rows for a SHA whose runs are demonstrably there; every required check-run the
# same poll read successfully came from that very run, so the commit is NOT anonymous
# to the API — only to that one query.
#
# The fix reads the run ids the check-runs already carry (`.../actions/runs/<id>/job/
# <id>` in `html_url`) and fetches those runs by id, but ONLY while the list query is
# blind about ci.yml. Rows stay real API rows, so `latest_run`'s own `event == "push"`
# and `path` filters still decide: a harvested `pull_request` run or another commit's
# run cannot satisfy predicate #1. Would break if corroboration were made unconditional
# (extra requests on every healthy release), if it accepted a non-push event, if it
# matched on a different head_sha, or if it invented a row instead of fetching one.
HAS_CORROBORATE = (
    hasattr(rg, "harvest_run_ids")
    and "fetch_run_by_id" in inspect.signature(rg.wait).parameters
)
CORR_SEEN = []


def ccheck(name, got, want):
    CORR_SEEN.append(name)
    check(name, got, want)


CI_ID, INTEG_ID, OTHER_RUN = 47004693531, 47004693540, 47004693599


def crn(name, rid, **kw):
    """A check-run row shaped like the real one: same job, same run, plus the URL
    that names the run. `cr()` stays untouched so the pre-existing fixtures keep the
    minimal shape they were written against."""
    row = cr(name, **kw)
    row["html_url"] = (f"https://github.com/o/r/actions/runs/{rid}/job/{rid + 7}")
    return row


def runrow(path, rid, event="push", head_sha=None, conclusion="success",
           status="completed"):
    return {"id": rid, "path": path, "event": event, "status": status,
            "conclusion": conclusion, "head_sha": head_sha or SHA}


if not HAS_CORROBORATE:
    print("SKIP  run-id corroboration is not implemented; the census below goes red"
          " rather than reporting a silent pass")
else:
    # --- harvest_run_ids is pure and reads only what the API printed ------------
    ccheck("harvest reads the run id out of html_url",
           rg.harvest_run_ids([crn(REQ[0], CI_ID)]), {CI_ID})
    ccheck("harvest dedupes every job of one run to one id",
           rg.harvest_run_ids([crn(REQ[0], CI_ID), crn(REQ[1], CI_ID, id=2)]), {CI_ID})
    ccheck("harvest keeps distinct runs apart",
           rg.harvest_run_ids([crn(REQ[0], CI_ID), crn(REQ[1], INTEG_ID, id=2)]),
           {CI_ID, INTEG_ID})
    ccheck("harvest ignores a row with no url",
           rg.harvest_run_ids([cr(REQ[0])]), set())
    ccheck("harvest ignores a url that names no run",
           rg.harvest_run_ids([{"name": REQ[0],
                                "html_url": "https://example.com/not/a/run"}]), set())
    ccheck("harvest falls back to details_url",
           rg.harvest_run_ids([{"name": REQ[0], "details_url":
                                f"https://x/actions/runs/{OTHER_RUN}/job/1"}]),
           {OTHER_RUN})

    def blind_green(id_rows, asks, notes=None):
        def fetch_by_id(rid):
            asks.append(rid)
            return id_rows.get(rid)

        def blind_runs(_sha):
            # Both gate workflows are reachable this way: `verify` is integration-verify's
            # own check-run name, and its url names that run id.
            return ([crn(n, CI_ID, id=i) for i, n in enumerate(REQ, 1)] +
                    [crn("verify", INTEG_ID, id=len(REQ) + 1)])

        return rg.wait(SHA, REQ, "push", 2400, 300,
                       blind_runs,
                       lambda sha: [],                       # the blind query
                       fetch_commit_files=lambda sha: CODE,
                       fetch_main_tip=lambda: SHA,
                       fetch_run_by_id=fetch_by_id,
                       sleep=_Clock(600).sleep, clock=_Clock(600),
                       log=(notes.append if notes is not None else (lambda *_: None)))

    # The halt itself, replayed: same fixtures, no corroboration available.
    halt_rows = ([crn(n, CI_ID, id=i) for i, n in enumerate(REQ, 1)] +
                 [crn("verify", INTEG_ID, id=len(REQ) + 1)])
    got = rg.wait(SHA, REQ, "push", 2400, 300,
                  lambda sha: halt_rows, lambda sha: [],
                  fetch_commit_files=lambda sha: CODE,
                  fetch_main_tip=lambda: SHA,
                  sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
    ccheck("a blind run list still halts the release when no id fetcher exists",
           (got.decision, "no .github/workflows/ci.yml run" in got.reason),
           ("failed", True))

    notes = []
    got = blind_green({CI_ID: runrow(CI, CI_ID), INTEG_ID: runrow(INTEG, INTEG_ID)},
                      [], notes)
    ccheck("the run the check-runs point at satisfies the gate", got.decision, "proceed")
    ccheck("and the job log names the run and workflow it recovered",
           any(str(CI_ID) in n and CI in n for n in notes), True)
    ccheck("recovery is logged as a repair, not as a green",
           any("recovered" in n for n in notes), True)

    # A harvested row is only this commit's push run if the row itself says so.
    got = blind_green({CI_ID: runrow(CI, CI_ID, event="pull_request"),
                       INTEG_ID: runrow(INTEG, INTEG_ID)}, [])
    ccheck("a harvested pull_request ci.yml run cannot stand in for the push",
           got.decision, "failed")
    got = blind_green({CI_ID: runrow(CI, CI_ID, head_sha=OTHER),
                       INTEG_ID: runrow(INTEG, INTEG_ID, head_sha=OTHER)}, [])
    ccheck("a harvested run of a different commit is ignored", got.decision, "failed")
    # An in-flight harvested run must not be read as a finished one. Here the
    # ci.yml run is in_progress AND the first required check with it, which is the
    # only consistent shape: those check-runs are jobs of that run.
    inflight = ([crn(REQ[0], CI_ID, status="in_progress", conclusion=None, id=1)] +
                [crn(n, CI_ID, id=i) for i, n in enumerate(REQ[1:], start=2)] +
                [crn("verify", INTEG_ID, id=len(REQ) + 1)])

    def fetch_inflight(rid):
        return {CI_ID: runrow(CI, CI_ID, status="in_progress", conclusion=None),
                INTEG_ID: runrow(INTEG, INTEG_ID)}.get(rid)

    got = rg.wait(SHA, REQ, "push", 2400, 300, lambda sha: inflight, lambda sha: [],
                  fetch_commit_files=lambda sha: CODE, fetch_main_tip=lambda: SHA,
                  fetch_run_by_id=fetch_inflight,
                  sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
    ccheck("an in-flight harvested run is never read as a finished one",
           got.decision, "timeout")
    ccheck("it waits on the check that is actually running", REQ[0] in got.unsettled,
           True)
    ccheck("and it never claims the run does not exist",
           "no .github/workflows/ci.yml run" in got.reason, False)

    # Cost: the healthy release must not pay a single extra request. The check-runs here
    # DO carry run urls — without them this case proves nothing, because an empty harvest
    # looks identical to a skipped lookup.
    asks = []

    def fetch_by_id(rid):
        asks.append(rid)
        return None

    healthy = ([crn(n, CI_ID, id=i) for i, n in enumerate(REQ, 1)] +
               [crn("verify", INTEG_ID, id=len(REQ) + 1)])
    got = rg.wait(SHA, REQ, "push", 2400, 300,
                  lambda sha: healthy, lambda sha: runs, fetch_run_by_id=fetch_by_id,
                  sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
    ccheck("corroboration costs nothing when the run list already answers",
           (got.decision, asks), ("proceed", []))

    # A run's workflow path never changes, so only the two paths the gate reads are
    # re-fetched; anything else is settled after one look. Would break if the cache
    # stored RESULTS (a run flips in_progress -> success while we poll) instead of the
    # one immutable fact, or if it stopped re-asking about ci.yml.
    seen = []

    def counted(rid):
        seen.append(rid)
        return {CI_ID: runrow(CI, CI_ID, status="in_progress", conclusion=None),
                INTEG_ID: runrow(INTEG, INTEG_ID),
                OTHER_RUN: runrow(".github/workflows/codeql.yml", OTHER_RUN)
                }.get(rid)

    class _TwoPoll:
        """Poll 1: one required check is still running. Poll 2: everything is green."""

        def __init__(self):
            self.n = 0

        def check_runs(self, _sha):
            self.n += 1
            rows = [crn(REQ[0], CI_ID, status="in_progress", conclusion=None, id=1)] \
                + [crn(x, CI_ID, id=i) for i, x in enumerate(REQ[1:], start=2)]
            rows.append(crn("CodeQL (javascript-typescript)", OTHER_RUN, id=900))
            rows.append(crn("verify", INTEG_ID, id=901))
            if self.n >= 2:
                rows[0] = crn(REQ[0], CI_ID, id=1)
            return rows

    tp = _TwoPoll()
    got = rg.wait(SHA, REQ, "push", 2400, 300, tp.check_runs, lambda sha: [],
                  fetch_commit_files=lambda sha: CODE, fetch_main_tip=lambda: SHA,
                  fetch_run_by_id=counted,
                  sleep=_Clock(300).sleep, clock=_Clock(300), log=lambda *_: None)
    ccheck("a foreign run id is fetched once, not every poll",
           seen.count(OTHER_RUN), 1)
    ccheck("the gate's own run is re-read every poll", seen.count(CI_ID) > 1, True)
    ccheck("two polls of a blind list still reach the right verdict",
           got.decision, "proceed")

# --- the 42 minutes are spent TWICE on one tree ------------------------------
# Measured on run `46557704876` (`8b19f8cd1`, pushed 02:00:05Z): every one of the 14
# required contexts had reported success by 02:19:50Z, and the gate still polled to
# 02:42:42Z — waiting for `.github/workflows/integration-verify.yml` to re-run on
# `main` a tree that that same workflow's `pull_request` run had already passed.
# Six trains died that way on 2026-12-01, because a merge lands roughly every 24
# minutes and the second verification takes 42.
#
# Reuse is keyed on the TREE, not on the PR number or the commit message: a squash
# merge whose base drifted after the PR was verified is a DIFFERENT tree and gets no
# discount. And it is one-directional on purpose — a green PR run may RELEASE a train,
# a red or in-flight one may never BLOCK one, because the push run can still go
# green. Would break if reuse widened to a push-event run, to a non-success
# conclusion, to a tree that was never read, or to anything other than the newest
# PR attempt for that path.
HAS_REUSE = (
    hasattr(rg, "pick_reusable_integ")
    and "reusable_integ" in inspect.signature(rg.classify).parameters
    and {"fetch_tree", "fetch_pr_head"} <= set(inspect.signature(rg.wait).parameters)
)
REUSE_SEEN = []


def rcheck(name, got, want):
    REUSE_SEEN.append(name)
    check(name, got, want)


if not HAS_REUSE:
    failures.append(
        "tree-keyed reuse is missing: need pick_reusable_integ(runs, push_tree, "
        "trees), classify(reusable_integ=...), wait(fetch_tree=..., fetch_pr_head=...)")
else:
    PR_HEAD = "c" * 40
    SAME_TREE = "1" * 40
    OTHER_TREE = "2" * 40
    TREES = {SHA: SAME_TREE, PR_HEAD: SAME_TREE, "d" * 40: OTHER_TREE}

    def pid(rows, push_tree=SAME_TREE, trees=TREES):
        got = rg.pick_reusable_integ(rows, push_tree, trees)
        return None if got is None else got.get("id")

    green_pr = run(INTEG, event="pull_request", id=70, head_sha=PR_HEAD)

    # --- what the filter accepts, and what it must refuse ----------------------
    rcheck("green pull_request run of the same tree -> reusable", pid([green_pr]), 70)
    rcheck("different tree -> not reusable",
           pid([run(INTEG, event="pull_request", id=71, head_sha="d" * 40)]), None)
    # An unreadable tree is not evidence of anything, which is the same rule the two
    # silent verdicts already follow. Would break if a missing mapping fell through.
    rcheck("tree unknown -> not reusable",
           pid([run(INTEG, event="pull_request", id=72, head_sha="e" * 40)]), None)
    rcheck("push-event run is not reuse (it is the ordinary path)",
           pid([run(INTEG, id=73, head_sha=SHA)]), None)
    for concl, tag in [("failure", 74), ("cancelled", 75), ("skipped", 76),
                       ("timed_out", 77), (None, 78)]:
        rcheck(f"pull_request run {concl} -> not reusable",
               pid([run(INTEG, event="pull_request", conclusion=concl, id=tag,
                        status="completed" if concl else "in_progress",
                        head_sha=PR_HEAD)]), None)
    # The NEWEST attempt decides, in both directions, exactly like latest_by_name.
    rcheck("older red + newer green -> green wins",
           pid([run(INTEG, event="pull_request", conclusion="failure", id=69,
                    head_sha=PR_HEAD), green_pr]), 70)
    rcheck("older green + newer red -> nothing reusable",
           pid([green_pr, run(INTEG, event="pull_request", conclusion="failure",
                              id=81, head_sha=PR_HEAD)]), None)
    rcheck("greatest id wins among two greens",
           pid([green_pr, run(INTEG, event="pull_request", id=79, head_sha=PR_HEAD)]), 79)
    # The push commit's own tree must be known, or there is nothing to compare.
    rcheck("push tree unknown -> not reusable", pid([green_pr], push_tree=None), None)

    # --- classify(): reuse turns a 22-minute wait into a verdict ---------------
    # Today the same fixtures answer `waiting` (no push integ run) and, for the
    # cancelled shape, `failed` when this commit is still main's tip. Would break if
    # classify() ignored reusable_integ.
    crs, _ = green_set()
    got = decide(crs, [run(CI, id=900)], tip=SHA, tip_paths=[],
                 reusable_integ=green_pr)
    rcheck("no push integ run + reusable green -> proceed", got.decision, "proceed")
    rcheck("proceed says the verification was reused", "reus" in got.reason.lower(),
           True)
    rcheck("proceed names the run it reused", str(green_pr["id"]) in got.reason, True)
    # The cancellation case that closed six trains on 2026-12-01. Tip is still this
    # commit, so `superseded` is a lie and today's answer is `failed`; a green run of
    # the identical tree is the proof that lets it release anyway.
    got = decide(crs, [run(CI, id=900), run(INTEG, conclusion="cancelled", id=901)],
                 tip=SHA, tip_paths=[], reusable_integ=green_pr)
    rcheck("cancelled push integ + tip is this commit + reusable -> proceed",
           got.decision, "proceed")
    # THE SAFETY PROPERTY THAT MUST SURVIVE: reuse shortens the wait, it does not
    # license deploying a tree main has moved past. Would break if reuse returned
    # before the tip-drift rule.
    got = decide(*green_set(), tip=OTHER, tip_paths=CODE, reusable_integ=green_pr)
    rcheck("reusable but main moved to code -> still superseded", got.decision,
           "superseded")
    rcheck("docs-only successor still proceeds",
           decide(*green_set(), tip=OTHER, tip_paths=DOCS,
                  reusable_integ=green_pr).decision, "proceed")
    # Both proceed returns must tell the truth about where the green came from — the
    # docs-only one is the easier of the two to forget, and a reader of the summary is
    # the only audience that can tell a borrowed verification from a local one. With a
    # green PUSH run in the fixture there is nothing to reuse, so this fixture has to
    # drop it, or the assertion would pass for the wrong reason.
    rcheck("docs-only successor names the reused run too",
           "reus" in decide(crs, [run(CI, id=900)], tip=OTHER, tip_paths=DOCS,
                            reusable_integ=green_pr).reason.lower(), True)
    # The other half of the same honesty: a run that earned its own green must not be
    # described as borrowed, or the summary stops being evidence.
    rcheck("a locally green push run is not reported as reuse",
           "reus" in decide(*green_set(), tip=SHA, tip_paths=[],
                            reusable_integ=green_pr).reason.lower(), False)
    # A red push lane stays red: reuse is not an override for a real failure.
    rcheck("required red + reusable -> still failed",
           decide([cr(REQ[0], conclusion="failure")] + crs[1:], [run(CI, id=900)],
                  tip=SHA, tip_paths=[], reusable_integ=green_pr).decision, "failed")
    rcheck("push integ run red + reusable green -> still failed",
           decide(crs, [run(CI, id=900), run(INTEG, conclusion="failure", id=901)],
                  tip=SHA, tip_paths=[], reusable_integ=green_pr).decision, "failed")
    # --- and with nothing reusable, NOTHING may change ------------------------
    # This is the regression guard for the whole feature: every fixture above without
    # `reusable_integ` must answer exactly as the pre-existing suite says. Would
    # break if reuse leaked a proceed into the ordinary path.
    rcheck("absent reuse, no push integ run -> waiting",
           decide(crs, [run(CI, id=900)], tip=SHA, tip_paths=[]).decision, "waiting")
    rcheck("absent reuse, cancelled integ, tip is this sha -> failed",
           decide(crs, [run(CI, id=900), run(INTEG, conclusion="cancelled", id=901)],
                  tip=SHA, tip_paths=[]).decision, "failed")
    rcheck("absent reuse, green push integ -> proceed",
           decide(*green_set(), tip=SHA, tip_paths=[]).decision, "proceed")
    rcheck("reuse does not invent a silent verdict", rg.SILENT,
           ("proceed", "noop_docs_only", "superseded"))

    # --- wait() must FETCH the trees, or the feature is dead code -------------
    # The pure filter is worthless if the polling loop never resolves a tree, which is
    # the mistake this file already guards twice above. Would break if wait() dropped
    # fetch_tree. Both cases run on an ADVANCING clock: a fixture that only terminates
    # when reuse works would hang forever instead of failing if reuse were removed.
    got = rg.wait(SHA, REQ, "push", 2400, 300,
                  lambda sha: crs, lambda sha: [run(CI, id=900), green_pr],
                  fetch_commit_files=lambda sha: CODE,
                  fetch_main_tip=lambda: SHA,
                  fetch_tree=lambda sha: SAME_TREE,
                  sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
    rcheck("wait reuses a same-tree PR verification", got.decision, "proceed")
    asked = []

    def tree_of(sha):
        asked.append(sha)
        return SAME_TREE

    got = rg.wait(SHA, REQ, "push", 2400, 300,
                  lambda sha: crs, lambda sha: [run(CI, id=900), green_pr],
                  fetch_commit_files=lambda sha: CODE,
                  fetch_main_tip=lambda: SHA,
                  fetch_tree=tree_of,
                  sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
    rcheck("wait read the PR head's tree, not just the push sha", PR_HEAD in asked,
           True)
    # Every "nothing was reused" case below has to run the loop to the end of its
    # budget, because `waiting` is not a verdict wait() ever returns: it returns
    # `timeout` with the unsettled names carried through. Asserting on the unsettled
    # list is what proves it was still stuck on predicate #2 and not on a lane.
    def waits_on_integ(got):
        return (got.decision == "timeout"
                and any(INTEG in u for u in got.unsettled))

    # No tree fetcher at all must NOT become a free pass: without evidence the gate
    # keeps waiting exactly as it does today. Would break if a missing fetcher made
    # the push commit's tree default to anything.
    got = rg.wait(SHA, REQ, "push", 2400, 300,
                  lambda sha: crs, lambda sha: [run(CI, id=900), green_pr],
                  fetch_commit_files=lambda sha: CODE,
                  fetch_main_tip=lambda: SHA,
                  sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
    rcheck("no fetch_tree -> keeps waiting, never a borrowed proceed",
           waits_on_integ(got), True)

    # --- the PR's run is filed under a DIFFERENT head_sha ----------------------
    # `actions/runs?head_sha=<merge commit>` cannot see the pull_request verification:
    # a squash merge commits new bytes, so the PR head is another commit entirely.
    # Without `fetch_pr_head` the filter above would only ever fire for a merge commit
    # that GitHub happens to list under both shas, i.e. never. Would break if wait()
    # stopped asking for the PR head, or reused a tree it was never shown.
    def runs_by_sha(commit):
        if commit == SHA:
            return [run(CI, id=900)]
        return [green_pr]

    got = rg.wait(SHA, REQ, "push", 2400, 300,
                  lambda sha: crs, runs_by_sha,
                  fetch_commit_files=lambda sha: CODE,
                  fetch_main_tip=lambda: SHA,
                  fetch_tree=lambda c: SAME_TREE,
                  fetch_pr_head=lambda c: [PR_HEAD],
                  sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
    rcheck("PR head discovered via fetch_pr_head -> reuse works", got.decision,
           "proceed")
    rcheck("a different tree under that head is not reuse",
           waits_on_integ(rg.wait(SHA, REQ, "push", 2400, 300,
                                  lambda sha: crs, runs_by_sha,
                                  fetch_commit_files=lambda sha: CODE,
                                  fetch_main_tip=lambda: SHA,
                                  fetch_tree=lambda c: (SAME_TREE if c == SHA
                                                        else OTHER_TREE),
                                  fetch_pr_head=lambda c: [PR_HEAD],
                                  sleep=_Clock(600).sleep, clock=_Clock(600),
                                  log=lambda *_: None)), True)
    # A failed reuse lookup must never be fatal: the ordinary wait is still correct,
    # and killing a release because an extra evidence call 500'd would turn an
    # optimisation into a new outage. Would break if find_reusable let it raise.
    def boom(_commit):
        raise RuntimeError("gh api repos/x/commits/y/pulls failed (500)")

    rcheck("reuse lookup that raises degrades to the ordinary wait",
           waits_on_integ(rg.wait(SHA, REQ, "push", 2400, 300,
                                  lambda sha: crs, runs_by_sha,
                                  fetch_commit_files=lambda sha: CODE,
                                  fetch_main_tip=lambda: SHA,
                                  fetch_tree=lambda c: SAME_TREE,
                                  fetch_pr_head=boom,
                                  sleep=_Clock(600).sleep, clock=_Clock(600),
                                  log=lambda *_: None)), True)

    # --- an in-flight PR verification buys nothing, and costs nothing twice ----
    # Trees and PR heads are immutable facts of a commit, so re-reading them on every
    # 30 s poll of a 40-minute wait would be pure API burn. Would break if the cache
    # were dropped, or if a run that has not finished could satisfy the predicate.
    seen = []

    def counted(commit):
        seen.append(commit)
        return SAME_TREE

    pending = run(INTEG, event="pull_request", status="in_progress",
                  conclusion=None, id=71, head_sha=PR_HEAD)

    def pr_runs(commit):
        return [run(CI, id=900)] if commit == SHA else [pending]

    got = rg.wait(SHA, REQ, "push", 2400, 300,
                  lambda sha: crs, pr_runs,
                  fetch_commit_files=lambda sha: CODE,
                  fetch_main_tip=lambda: SHA,
                  fetch_tree=counted,
                  fetch_pr_head=lambda c: [PR_HEAD],
                  sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
    rcheck("in-flight PR verification -> keeps waiting", waits_on_integ(got), True)
    rcheck("each commit's tree is read at most once across the whole budget",
           (seen.count(SHA), seen.count(PR_HEAD)), (1, 1))

    # --- the PR run may go green WHILE this train is still waiting -------------
    # Measured on train `46674958984` (squash `90f174b4a`, merged 15:05:34Z): the
    # PR-side integration-verify run `46671268822` reached completed/success at
    # 15:27:20Z, yet the gate kept printing ".github/workflows/integration-verify.yml
    # run" as unsettled until 15:38:04Z and its reason line read "…integration-verify.yml
    # green", NOT "reused". Cause: `find_reusable` cached the PR head's RUNS LIST on the
    # first poll, when that run was still in_progress, and never re-read it. Trees and PR
    # heads are constants of a commit, so caching them is free; a RUN RESULT is not, and a
    # cached negative freezes the exact case reuse exists to serve — merging while the
    # PR-side verify is still running, which is the normal case. Would break if the runs
    # cache came back, or if a mid-wait green still could not satisfy the predicate.
    integ_asks = []

    def pr_runs_moving(commit):
        if commit != PR_HEAD:
            return [run(CI, id=900)]
        integ_asks.append(commit)
        return [pending] if len(integ_asks) == 1 else [green_pr]

    got = rg.wait(SHA, REQ, "push", 2400, 300,
                  lambda sha: crs, pr_runs_moving,
                  fetch_commit_files=lambda sha: CODE,
                  fetch_main_tip=lambda: SHA,
                  fetch_tree=lambda c: SAME_TREE,
                  fetch_pr_head=lambda c: [PR_HEAD],
                  sleep=_Clock(600).sleep, clock=_Clock(600), log=lambda *_: None)
    rcheck("PR verification that closes mid-wait is reused", got.decision, "proceed")
    rcheck("the mid-wait reuse says so in the reason", "reus" in got.reason.lower(),
           True)
    rcheck("the PR head's runs are re-read, not cached once", len(integ_asks) > 1, True)

# --- which verdicts are allowed to exit 0 without deploying ------------------
# The two quiet verdicts are only safe because each now proves itself. A third
# silent verdict would be a new way for a release to stop without anyone being
# told. Would break if someone added one.
check("exactly these verdicts stay silent",
      rg.SILENT, ("proceed", "noop_docs_only", "superseded"))

# --- skip_gates is a ROLLBACK input, never a bypass --------------------------
# A push event cannot carry inputs, so --skip-gates on a push is not a rollback.
# Would break if main() dropped the event check and let any caller assert green.
check("skip-gates on a push is a usage error",
      quiet(["--sha", "a" * 40, "--event", "push", "--skip-gates"]), 2)
check("skip-gates on a dispatch proceeds",
      quiet(["--sha", "a" * 40, "--event", "workflow_dispatch", "--skip-gates"]), 0)
check("missing --repo is a usage error",
      quiet(["--sha", "a" * 40, "--event", "push", "--repo", ""]), 2)

# A section that silently skips looks identical to a section that passes. Would break
# if the reuse block were guarded by a condition that can never become true.
check("tree-keyed reuse cases actually ran", len(REUSE_SEEN) > 0, True)
check("run-id corroboration cases actually ran", len(CORR_SEEN) > 10, True)

if failures:
    print("FAIL")
    for line in failures:
        print("  " + line)
    sys.exit(1)
print(f"ok — release-gates verdict logic pinned ({len(REQ)} required checks, "
      f"{len(REUSE_SEEN)} tree-reuse cases, {len(CORR_SEEN)} corroboration cases)")
