#!/usr/bin/env python3
"""Decide whether a commit's CI is green enough to release.

release.yml calls this instead of embedding the verdict in bash-in-YAML, which
cannot be unit-tested. Same split as changed-modules.py / test-changed-modules.py.

The gate waits on two things by the mechanism that actually reports them
(spec Decision C):
  1. every check-run NAME that .github/required-checks.txt requires for main (its
     @main section, resolved by scripts/ci/required-checks.py) reaches
     completed/success — GET commits/{sha}/check-runs, --paginate MANDATORY
     (one commit here returns 50 check-runs; an unpaged read is a false green).
  2. the integration-verify WORKFLOW RUN for that SHA reaches
     completed/success — GET actions/runs?head_sha={sha}, filtered to that
     path and event == "push". It has no single check-run name to wait on.
     A train whose push run is absent, in flight, or CANCELLED may instead be
     satisfied by that same workflow's `pull_request` run, but only when the PR
     head's TREE is byte-identical to the merge commit's (see
     `pick_reusable_integ`) — the merge cadence here is ~24 min and the push run
     takes ~42, and its group has cancel-in-progress: true, so waiting for the
     second copy is what superseded six trains on 2026-12-01. A green run can
     satisfy; a red, skipped or in-flight one can never BLOCK anything.

Both are read from TWO indexes of the same facts, because on 2026-12-02 one of them
lied: `0b84626b4`'s `ci.yml` push run `46935202392` was created AND started at 17:58:25Z,
five seconds before that train's first gate poll, and `actions/runs?head_sha=` still
answered zero rows for it through the whole 5-minute absence budget, so the train voted
`failed` and deployed nothing while CI went green at 18:24:56Z. (Its neighbour
`d99186454` halted on the same text 30 minutes earlier and was RIGHT to — that run really
did finish `failure`. The point is that the reason line cannot tell the two apart, which
is what this repair is for.) So before an absence is allowed to settle, the run ids the
commit's own check-runs print in their URLs are fetched by primary key
(`find_missing_runs`). A run that is genuinely absent survives that read unchanged — the
rows are API rows, filtered by `latest_run` like any other — and every quiet verdict
below still has to prove itself.

Verdicts, all real on this repo:
  proceed         every required name green + integration-verify green
  noop_docs_only  a push produced no ci.yml run AND every file the commit
                  changed sits inside ci.yml's paths-ignore
                  ['**.md','docs/**'] — so there was nothing to build
  superseded      a required check reported cancelled AND main's tip is a
                  different commit, so that newer push owns this release — OR
                  every gate is green but main's tip is a different commit that
                  changes deployable paths, so this train is about to deploy a
                  tree main has already moved past
  failed          something reported failure/timed_out/action_required, or a
                  quiet verdict could not prove itself
  timeout         the budget ran out with gates still unsettled
  waiting         internal: keep polling

Only `proceed` deploys. `noop_docs_only` and `superseded` exit 0 and deploy
nothing, which makes them the two ways this gate can end a release in silence —
so neither is taken from an absence any more. "No ci.yml run" used to be read as
"docs-only" on the strength of ci.yml's paths-ignore alone, but a commit that
DOES touch deployable code and never got a run looks identical from a run list,
and under that inference it exited 0, deployed nothing, and no later push ever
revisited its SHA. A cancellation was likewise assumed to mean a newer commit
owns the release, even when this commit is still main's tip and nothing will.
So the commit's file list is read before `noop_docs_only` is granted and main's
tip before `superseded`, and either fact being unreadable fails loudly.

`noop_docs_only` is valid ONLY for a push. On a workflow_dispatch rollback the
SHA may be old enough that its runs are past retention, and reading that as
"docs-only" would silently skip the rollback the operator asked for — so a
dispatch with no CI run fails loudly unless skip_gates was passed. A push
event can never set skip_gates.

Usage:
  release-gates.py --sha <sha> --event push --repo <owner/repo>
  release-gates.py --sha <sha> --event workflow_dispatch --skip-gates
"""

import argparse
import importlib.util
import json
import os
import pathlib
import re
import subprocess
import sys
import time
from typing import NamedTuple

ROOT = pathlib.Path(__file__).resolve().parents[2]
CI_WORKFLOW = ".github/workflows/ci.yml"
INTEG_WORKFLOW = ".github/workflows/integration-verify.yml"
REQUIRED_CHECKS = str(ROOT / ".github/required-checks.txt")
# `https://github.com/<o>/<r>/actions/runs/<run id>/job/<job id>` — the shape every
# workflow-job check-run prints in `html_url`. See `harvest_run_ids`.
RUN_ID_RE = re.compile(r"/actions/runs/(\d+)")

# One parser for required-checks.txt, shared with the drift test and the apply script.
# This gate is the reader with the most to lose from a private parse: the file's @all /
# @<branch> directives are section headers, not check names, and a gate that waited on a
# check literally named "@main" would poll until it returned `timeout` for every release.
_rc_spec = importlib.util.spec_from_file_location(
    "required_checks_parser", ROOT / "scripts/ci/required-checks.py"
)
required_checks = importlib.util.module_from_spec(_rc_spec)
_rc_spec.loader.exec_module(required_checks)

# `skipped` satisfies: module lanes are gated on the router and report skipped
# when their module did not change, and GitHub itself treats a skipped
# required check as satisfied.
GREEN = frozenset({"success", "skipped", "neutral"})
BAD = frozenset({"failure", "timed_out", "action_required", "startup_failure"})
POLL_SECONDS = 30

# The verdicts allowed to exit 0 without deploying anything. Pinned by
# test-release-gates.py: a third entry here is a new way to stop a release
# quietly, which is what this file's proof-carrying verdicts exist to prevent.
SILENT = ("proceed", "noop_docs_only", "superseded")

# ci.yml's `on.push.paths-ignore`, copied. The copy is checked against the
# workflow file by test-release-gates.py, so editing one without the other goes
# red in CI instead of silently changing which pushes can deploy.
DOCS_IGNORE_GLOBS = ("**.md", "docs/**")

_UNSET = object()


class Verdict(NamedTuple):
    decision: str
    reason: str
    unsettled: tuple


def is_docs_path(path):
    """One changed file against DOCS_IGNORE_GLOBS, matched the way GitHub does:
    `**.md` is any file ending in .md at any depth, `docs/**` is anything under
    docs/ — including a non-markdown file there, because that is what the filter
    ignores and this gate has to agree with the filter, not with a theory of what
    counts as documentation.
    """
    return path.endswith(".md") or path.startswith("docs/")


def all_docs(paths):
    """True only for a NON-EMPTY list that is entirely inside the ignore set.

    Empty proves nothing — it is also what a commit whose file list could not be
    read looks like — so it is the caller's job to treat it as unknown, not to
    fall through to "docs-only".
    """
    return bool(paths) and all(is_docs_path(p) for p in paths)


def same_sha(left, right):
    """Equal as SHAs, tolerating either side arriving abbreviated."""
    left, right = (left or "").lower(), (right or "").lower()
    return bool(left) and bool(right) and (
        left == right or left.startswith(right) or right.startswith(left))


def listing(paths, limit=8):
    shown = ", ".join(f"`{p}`" for p in paths[:limit])
    if len(paths) > limit:
        shown += f", +{len(paths) - limit} more"
    return shown


def superseded(reason, main_tip, sha):
    """`superseded` exits 0 and deploys nothing, so it must name its successor."""
    if not main_tip:
        return Verdict("failed",
                       f"{reason} — but main's current commit could not be read, so no "
                       "newer push is proven to own this release.", ())
    if same_sha(main_tip, sha):
        return Verdict("failed",
                       f"{reason} — but this commit IS still main's tip, so no newer push "
                       "owns this release and nothing will revisit it. Re-run CI for this "
                       "SHA, or dispatch a release with skip_gates.", ())
    return Verdict("superseded", f"{reason}; main is now at {main_tip[:9]}", ())


def required_names(path=REQUIRED_CHECKS, branch="main"):
    """Check-run names that must be green on ``branch``'s tip before anything deploys.

    Resolved through the shared parser, so this gate waits on exactly what branch
    protection requires rather than on its own reading of the file. A malformed file
    raises instead of returning a short list: a missing name here is a gate that
    quietly stops gating.
    """
    file = pathlib.Path(path)
    sections = required_checks.parse_sections(
        file.read_text(encoding="utf-8"), file.name
    )
    return required_checks.contexts_for(sections, branch, file.name)


def latest_by_name(check_runs):
    latest = {}
    for row in check_runs:
        name = row.get("name")
        if not name:
            continue
        prev = latest.get(name)
        # A re-run creates a NEW check-run id, so the greatest id is the latest
        # attempt. "Any green attempt wins" would let a re-run hide the failure
        # that prompted it.
        if prev is None or int(row.get("id") or 0) > int(prev.get("id") or 0):
            latest[name] = row
    return latest


def latest_run(runs, path):
    match = [r for r in runs if r.get("path") == path and r.get("event") == "push"]
    if not match:
        return None
    return max(match, key=lambda r: int(r.get("id") or 0))


def harvest_run_ids(check_runs, already=()):
    """The workflow-run ids that the commit's own check-runs point at.

    A job check-run carries `html_url` = `…/actions/runs/<run>/job/<job>`, so the run
    that produced it is named by data this gate ALREADY fetches for predicate #1. That
    is what makes a blind `?head_sha=` list query recoverable rather than fatal:
    `commits/{sha}/check-runs` and `actions/runs?head_sha=` are different indexes over
    the same facts, and only one of them was measured to lag.

    Non-workflow check-run producers (a Code Scanning alert, an app with no run) simply
    have no matching url and contribute nothing. The result is a SET, so the ten jobs of
    one run collapse to the one run they belong to.
    """
    ids = set(already)
    for row in check_runs:
        for key in ("html_url", "details_url"):
            found = RUN_ID_RE.search(str(row.get(key) or ""))
            if found:
                ids.add(int(found.group(1)))
                break
    return ids


def find_missing_runs(sha, check_runs, fetch_run_by_id, state, log):
    """Rows for runs the list query hid, fetched by the ids the check-runs name.

    Called ONLY while `latest_run(runs, CI_WORKFLOW)` is None, so a release whose run
    list answers normally costs zero extra requests — this is a repair for a query that
    lied, not a second way to poll.

    Why the rows are safe to merge straight into `runs`: they come from the API, and
    `latest_run` still applies its own `path ==` and `event == "push"` filters to them.
    Nothing here decides that a run is green; it only makes the run visible so the
    ordinary logic can. A row whose `head_sha` is not this commit is dropped, and a
    fetch that raises is logged and dropped — like `find_reusable`, an unavailable extra
    fact must lengthen the wait, never grant a verdict.

    Caching keeps the cost bounded across a 75-minute budget. A run's `path` never
    changes, so ids of runs this gate does not read are asked about once and then
    skipped forever; ids of the two workflows it does read are re-fetched every poll,
    because their `status`/`conclusion` is the thing that is still moving. Freezing
    results here is the bug that cost train `46674958984` ten minutes in `find_reusable`.
    """
    extra = []
    state["run_ids"] = harvest_run_ids(check_runs, state.get("run_ids", ()))
    wanted = (CI_WORKFLOW, INTEG_WORKFLOW)
    for rid in sorted(state["run_ids"]):
        known = state["run_paths"].get(rid)
        if known is not None and known not in wanted:
            continue
        try:
            row = fetch_run_by_id(rid)
        except Exception as err:  # noqa: BLE001 - see the docstring: never fatal here.
            log(f"  run {rid} could not be read ({type(err).__name__}: "
                f"{str(err)[:120]}); ignoring it")
            continue
        if not row or not row.get("path"):
            continue
        if not same_sha(row.get("head_sha") or "", sha):
            continue
        state["run_paths"][rid] = row["path"]
        if row["path"] in wanted:
            extra.append(row)
    if extra:
        log("  recovered run(s) the head_sha query did not list: "
            + ", ".join(f"#{r['id']} {r['path']} {r.get('status')}/{r.get('conclusion')}"
                        for r in extra))
    return extra


def pick_reusable_integ(runs, push_tree, trees):
    """The newest completed/success `pull_request` verification of THIS EXACT TREE.

    Why this exists, measured on run `46557704876` (`8b19f8cd1`, pushed 02:00:05Z):
    all 14 required contexts were green by 02:19:50Z, and the gate still polled to
    02:42:42Z waiting for `.github/workflows/integration-verify.yml` to re-verify on
    `main` a tree that the same workflow's `pull_request` run had already passed.
    Six trains died that way on 2026-12-01: a merge lands roughly every 24 minutes and
    the second verification takes 42, because integration-verify's group is
    `integ-${{ github.ref }}` with `cancel-in-progress: true`
    (.github/workflows/integration-verify.yml) — the next main push cancels this one.

    The key is the TREE, not the commit or the PR number. A squash merge that carried
    base drift is different content, and different content is not what was verified.

    One-directional by construction: a green run here can satisfy predicate #2, but a
    red or in-flight one never blocks anything — the `push` run stays authoritative, so
    a train that would have gone red still goes red. The latest attempt per head commit
    decides, mirroring `latest_by_name`: a re-run must not be able to hide the failure
    that prompted it. A `skipped` PR run proves nothing and is refused, even though a
    skipped PUSH run satisfies (that one is ci.yml's own router saying "no such module").
    """
    if not push_tree:
        return None
    latest = {}
    for row in runs or ():
        if row.get("path") != INTEG_WORKFLOW or row.get("event") != "pull_request":
            continue
        head = row.get("head_sha")
        if not head:
            continue
        prev = latest.get(head)
        if prev is None or int(row.get("id") or 0) > int(prev.get("id") or 0):
            latest[head] = row
    known = trees or {}
    match = [r for r in latest.values()
             if r.get("status") == "completed"
             and r.get("conclusion") == "success"
             and known.get(r.get("head_sha")) == push_tree]
    if not match:
        return None
    return max(match, key=lambda r: int(r.get("id") or 0))


def _cached(cache, key, fn):
    """Read an immutable fact at most once per train."""
    if key not in cache:
        cache[key] = fn(key)
    return cache[key]


def find_reusable(sha, runs, fetch_tree, fetch_pr_head, fetch_runs, state,
                  log=lambda *_: None):
    """Gather the facts `pick_reusable_integ` needs and answer it, or return None.

    Separate from the filter because getting here means spending API calls, and two of
    the three are per-commit constants: a squash-merged commit and its PR head are
    different SHAs, so the verification lives under a head this train's own
    `fetch_runs(sha)` cannot see. `commits/{sha}/pulls` is how it is found.

    Every failure is swallowed into None. This is an optimisation of a wait that is
    already correct, so a 500 on an extra evidence call must lengthen the wait and not
    stop the release — while a None here can never grant anything, which is why
    swallowing is safe in this direction and would not be inside `classify`.
    """
    try:
        push_tree = _cached(state["trees"], sha, fetch_tree)
        if not push_tree:
            return None
        rows = list(runs)
        # Cached by hand rather than through _cached so a raise leaves nothing stored:
        # the next poll gets to retry a transient 500 instead of inheriting a failure.
        if fetch_pr_head is not None and sha not in state["heads"]:
            state["heads"][sha] = fetch_pr_head(sha) or ()
        for head in state["heads"].get(sha, ()):
            if head:
                # Deliberately NOT cached, unlike the tree and the PR head: a run list is
                # the one fact here that changes while this loop is running, and the
                # entire point of reuse is the poll on which a `pull_request` verification
                # turns green. Caching it froze train `46674958984` (`90f174b4a`,
                # 2026-12-01): the PR run closed/success at 15:27:20Z, the first read had
                # already stored it as in_progress, and the gate then waited a further
                # 10m44s for a push run it no longer needed. One extra request per head
                # per 30s poll, only while the ordinary answer is missing.
                rows.extend(fetch_runs(head) or ())
        heads = {r.get("head_sha") for r in rows
                 if r.get("path") == INTEG_WORKFLOW
                 and r.get("event") == "pull_request" and r.get("head_sha")}
        trees = dict(state["trees"])
        for head in heads:
            trees[head] = _cached(state["trees"], head, fetch_tree)
        return pick_reusable_integ(rows, push_tree, trees)
    except Exception as err:  # noqa: BLE001 - see the docstring: never fatal here.
        log(f"  reuse lookup unavailable ({type(err).__name__}: "
            f"{str(err)[:160]}); waiting for the push run instead")
        return None


def classify(check_runs, runs, required, event, absence_settled,
             changed_paths=None, main_tip=None, sha="", main_tip_paths=None,
             reusable_integ=None):
    """Pure verdict logic. No I/O, no clock — the test drives it with fixtures.

    `changed_paths` (this commit's files) and `main_tip` (the commit at the head
    of main) are what the two silent verdicts are granted on, so they arrive
    optional and are only demanded on the branches that need them. Either being
    None there is a failure, never a fallback: the silence is the bug.

    `main_tip_paths` is the successor commit's own file list, and it is what keeps
    `superseded` honest in the other direction: refusing to ship because main moved
    is only safe if the newer commit really does carry this content. It is required
    on the proceed path of a push and ignored everywhere else.
    """
    latest = latest_by_name(check_runs)
    ci_run = latest_run(runs, CI_WORKFLOW)

    if ci_run is None:
        if not absence_settled:
            return Verdict("waiting", f"no {CI_WORKFLOW} run for this SHA yet", ())
        if event != "push":
            return Verdict("failed",
                           f"no {CI_WORKFLOW} run for this SHA, and this is a "
                           "workflow_dispatch. The commit may be old enough that its "
                           "runs are past retention. Re-dispatch with skip_gates=true "
                           "to assert CI was green when this SHA was main.", ())
        if changed_paths is None:
            return Verdict("failed",
                           f"no {CI_WORKFLOW} run for this SHA, and the commit's changed "
                           "files could not be read to check whether that is legitimate.", ())
        if not changed_paths:
            return Verdict("failed",
                           f"no {CI_WORKFLOW} run for this SHA, and the commit reported no "
                           "changed files at all, which says nothing about it.", ())
        if all_docs(changed_paths):
            return Verdict("noop_docs_only",
                           f"no {CI_WORKFLOW} run because all {len(changed_paths)} file(s) "
                           f"this commit changed sit inside its own paths-ignore "
                           f"{list(DOCS_IGNORE_GLOBS)}: {listing(changed_paths)}. "
                           "Nothing to build, nothing to deploy.", ())
        deployable = [p for p in changed_paths if not is_docs_path(p)]
        return Verdict("failed",
                       f"no {CI_WORKFLOW} run for a push that changes deployable paths: "
                       f"{listing(deployable)}. Nothing verified this tree, so it will not "
                       "deploy — and it will not be called docs-only either.", ())

    if ci_run.get("conclusion") == "cancelled":
        return superseded(f"the {CI_WORKFLOW} run was cancelled", main_tip, sha)

    cancelled = sorted(n for n in required
                       if latest.get(n, {}).get("conclusion") == "cancelled")
    if cancelled:
        return superseded("a required check reported cancelled: " + ", ".join(cancelled),
                          main_tip, sha)

    bad, unsettled = [], []
    for name in required:
        row = latest.get(name)
        if row is None or row.get("status") != "completed":
            unsettled.append(name)
        elif row.get("conclusion") in BAD:
            bad.append(f"{name} ({row.get('conclusion')})")
        elif row.get("conclusion") not in GREEN:
            unsettled.append(f"{name} ({row.get('conclusion')})")

    integ = latest_run(runs, INTEG_WORKFLOW)
    reused = False
    if integ is None or integ.get("status") != "completed":
        # A `pull_request` verification of this exact tree satisfies predicate #2
        # without waiting out a second 42-minute run that the next merge will cancel.
        if reusable_integ is not None:
            reused = True
        else:
            unsettled.append(f"{INTEG_WORKFLOW} run")
    elif integ.get("conclusion") == "cancelled":
        if reusable_integ is not None:
            reused = True
        else:
            return superseded(f"{INTEG_WORKFLOW} was cancelled", main_tip, sha)
    elif integ.get("conclusion") in BAD:
        bad.append(f"{INTEG_WORKFLOW} ({integ.get('conclusion')})")
    elif integ.get("conclusion") not in GREEN:
        unsettled.append(f"{INTEG_WORKFLOW} ({integ.get('conclusion')})")

    # The reason line is the only record of WHY predicate #2 was satisfied, and a
    # borrowed green must never read like a locally-earned one: the reader has to be
    # able to tell "this tree was verified on main" from "this tree was verified as
    # PR #<n>'s head, and the merge carried it unchanged".
    integ_note = (
        f"{INTEG_WORKFLOW} green"
        if not reused
        else f"{INTEG_WORKFLOW} reused: pull_request run "
             f"#{reusable_integ.get('id')} verified this exact tree"
    )

    if bad:
        return Verdict("failed", "red: " + ", ".join(bad), tuple(unsettled))
    if unsettled:
        return Verdict("waiting", f"{len(unsettled)} gate(s) unsettled", tuple(unsettled))

    # A GREEN VERDICT IS ALSO A CLAIM ABOUT WHICH TREE GETS DEPLOYED.
    #
    # Every rule above proves this commit was verified; none of them proved this
    # commit is still the newest thing on main. It can stop being true while CI runs
    # — a merge lands, `ci.yml`'s concurrency group (`cancel-in-progress: true`)
    # kills this commit's lanes, and a re-run of an older failed train re-queues a
    # tree that is two commits behind, whose green rows are the OLD attempt's. Then
    # this gate used to answer `proceed` and deploy it, and the deploy it overwrote
    # was the newer train's work. So the tip is checked on the `proceed` path too.
    #
    # `push` only. A `workflow_dispatch` rollback deliberately names an old sha, so
    # main's tip differs by definition and this rule would refuse every rollback.
    if event == "push" and main_tip and not same_sha(main_tip, sha):
        if main_tip_paths is None:
            return Verdict("failed",
                           f"this commit is green but is no longer main's tip "
                           f"({main_tip[:9]}), and the successor commit's changed files "
                           "could not be read — so it cannot be shown that a newer push "
                           "will ship this content. Nothing deploys; re-dispatch with "
                           "skip_gates to release this SHA on purpose.", ())
        if not main_tip_paths:
            return Verdict("failed",
                           f"this commit is green but is no longer main's tip "
                           f"({main_tip[:9]}), and that successor reported no changed "
                           "files at all, which says nothing about whether it will ship "
                           "this tree.", ())
        if all_docs(main_tip_paths):
            # The one case where deploying is still right: main moved, but only
            # documentation moved. The successor's own train answers
            # `noop_docs_only` and deploys NOTHING, so refusing here would strand
            # this tree until some later code commit happened to carry it — a
            # longer silence than the one this rule exists to close.
            return Verdict("proceed",
                           f"{len(required)} required checks green + {integ_note}; "
                           f"main's tip {main_tip[:9]} is newer but docs-only "
                           f"({listing(main_tip_paths)}), so no later push would ship "
                           "this tree", ())
        return superseded(
            "all gates are green for this commit, but main has moved on to a commit "
            "that changes deployable paths: " + listing(main_tip_paths, 3),
            main_tip, sha)

    return Verdict("proceed",
                   f"{len(required)} required checks green + {integ_note}", ())


def pages(blob):
    """`gh api --paginate` CONCATENATES object-valued pages ({...}{...}); it only
    merges into one array when each page is itself an array. Both endpoints used
    here return objects, so the concatenation must be walked, not json.load'd.
    """
    decoder = json.JSONDecoder()
    idx, end = 0, len(blob)
    while idx < end:
        while idx < end and blob[idx].isspace():
            idx += 1
        if idx >= end:
            break
        obj, idx = decoder.raw_decode(blob, idx)
        yield obj


def gh(url):
    proc = subprocess.run(["gh", "api", "--paginate", url],
                          capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"gh api {url} failed ({proc.returncode}): "
                           f"{proc.stderr.strip()[:400]}")
    return proc.stdout


def make_fetchers(repo):
    def fetch_check_runs(sha):
        rows = []
        for page in pages(gh(f"repos/{repo}/commits/{sha}/check-runs")):
            rows.extend(page.get("check_runs") or [])
        return rows

    def fetch_runs(sha):
        rows = []
        for page in pages(gh(f"repos/{repo}/actions/runs?head_sha={sha}&per_page=100")):
            rows.extend(page.get("workflow_runs") or [])
        return rows

    def fetch_run_by_id(run_id):
        """One workflow run, addressed by id instead of searched by SHA.

        `GET repos/{repo}/actions/runs/{run_id}` returns the same object shape the list
        query does — `path`, `event`, `head_sha`, `status`, `conclusion` — and it is a
        primary-key read, so it does not depend on the search index that was measured
        answering zero rows for `0b84626b4` while run `46935202392` was running.
        """
        for page in pages(gh(f"repos/{repo}/actions/runs/{run_id}")):
            if page.get("id"):
                return page
        return None

    def fetch_commit_files(sha):
        """The commit's own changed paths — what ci.yml's paths-ignore is applied
        to, and therefore the only honest evidence that a missing run is fine.
        Paginated because GitHub splits the file list into pages like anything
        else; a commit here that is docs-only is far from the 300-file cap.
        """
        names = []
        for page in pages(gh(f"repos/{repo}/commits/{sha}?per_page=100")):
            names.extend(f.get("filename") for f in (page.get("files") or [])
                         if f.get("filename"))
        return names

    def fetch_main_tip():
        for page in pages(gh(f"repos/{repo}/commits/main")):
            if page.get("sha"):
                return page["sha"]
        return None

    def fetch_tree(commit):
        """The TREE of a commit — the bytes a verification actually ran against.

        This, not the commit SHA, is what makes a green run transferable: a squash
        merge re-commits the same content under a new SHA, and `commit.tree.sha` is
        the only field that says so. One object per page, so the first page that
        carries it answers.
        """
        for page in pages(gh(f"repos/{repo}/commits/{commit}")):
            tree = (page.get("commit") or {}).get("tree") or {}
            if tree.get("sha"):
                return tree["sha"]
        return None

    def fetch_pr_head(commit):
        """Head SHAs of the pull requests GitHub files this commit under.

        For a squash merge the commit is NOT the PR head, but GitHub still associates
        them (verified live on `45bbee5d1` -> #1211 head `279b56a71`), which is what
        lets the gate find the `pull_request` verification run at all. Returns a LIST:
        a commit can be carried by more than one PR, and a re-opened PR by more than
        one head. `commits/{sha}/pulls` answers with a JSON array, which — unlike the
        object-valued endpoints — arrives already merged into one page by --paginate.
        """
        heads = []
        for page in pages(gh(f"repos/{repo}/commits/{commit}/pulls")):
            for pr in (page if isinstance(page, list) else [page]):
                head = ((pr or {}).get("head") or {}).get("sha")
                if head:
                    heads.append(head)
        return heads

    return (fetch_check_runs, fetch_runs, fetch_commit_files, fetch_main_tip,
            fetch_tree, fetch_pr_head, fetch_run_by_id)


def wait(sha, required, event, budget_s, absence_budget_s,
         fetch_check_runs, fetch_runs,
         fetch_commit_files=None, fetch_main_tip=None,
         fetch_tree=None, fetch_pr_head=None, fetch_run_by_id=None,
         sleep=time.sleep, clock=time.monotonic, log=print):
    start = clock()
    absence_deadline = start + absence_budget_s
    paths = tip = tip_paths = _UNSET
    # Cache for the reuse evidence that IS a per-commit constant: a commit's tree and the
    # PR heads filed against it never change. Its run RESULTS are not cached — see
    # `find_reusable`, where a frozen in-flight row cost train `46674958984` ten minutes.
    # `run_paths` is cached for the same reason: a run's workflow file never changes.
    state = {"trees": {}, "heads": {}, "run_paths": {}}
    while True:
        now = clock()
        settled = now >= absence_deadline
        check_runs = fetch_check_runs(sha)
        runs = fetch_runs(sha)
        # The absence branch of `classify` is the one place this gate reads a QUERY
        # RESULT as a fact about the world ("nothing verified this tree"), and on
        # 2026-12-02 that query answered empty twice for SHAs whose ci.yml run was
        # already running. Before the absence is allowed to settle, ask the other index
        # for the same commit: the check-runs fetched one line above name their own run.
        if fetch_run_by_id is not None and latest_run(runs, CI_WORKFLOW) is None:
            runs = list(runs) + find_missing_runs(sha, check_runs, fetch_run_by_id,
                                                  state, log)
        # Each fact is read once, and only on a SHA that is heading for a verdict
        # that needs it — a healthy release keeps polling the two calls it always
        # made. If these guards and classify()'s branches ever drift apart,
        # classify() receives None and fails; a missed fetch cannot re-open the
        # silence this replaced.
        if paths is _UNSET and settled and event == "push" \
                and latest_run(runs, CI_WORKFLOW) is None:
            paths = fetch_commit_files(sha) if fetch_commit_files else None
        # Main's tip is the exception to "once": the drift it detects happens WHILE
        # this train's CI runs, so a tip read on the first poll is exactly the value
        # that proves nothing. One extra API call per 30s poll for a whole release is
        # what it costs to know which tree is newest. This replaces the old lazy read
        # that fetched the tip only when something reported `cancelled`: over-fetching
        # costs a request, under-fetching hands classify() a None and lets a quiet
        # verdict rest on a guess.
        tip = fetch_main_tip() if fetch_main_tip is not None else None
        # The successor's file list is only interesting while it IS a successor, and
        # is re-read whenever the tip changes so a later merge cannot inherit an
        # earlier successor's diff.
        if tip and event == "push" and not same_sha(tip, sha) \
                and fetch_commit_files is not None:
            tip_paths = fetch_commit_files(tip)
        else:
            tip_paths = None
        # Reuse is the LAST RESORT of an unsatisfied predicate #2, and it is only
        # paid for when the ordinary answer is missing. The three conditions mirror
        # the branches in classify() that cannot answer on their own; if they ever
        # drift, classify() simply gets None and waits as it does today, so the
        # mismatch costs a slower release and never a borrowed green.
        reusable = None
        if fetch_tree is not None:
            push_integ = latest_run(runs, INTEG_WORKFLOW)
            if (push_integ is None or push_integ.get("status") != "completed"
                    or push_integ.get("conclusion") == "cancelled"):
                reusable = find_reusable(sha, runs, fetch_tree, fetch_pr_head,
                                         fetch_runs, state, log)
        verdict = classify(check_runs, runs, required, event, settled,
                           changed_paths=None if paths is _UNSET else paths,
                           main_tip=tip, sha=sha,
                           main_tip_paths=None if tip_paths is _UNSET else tip_paths,
                           reusable_integ=reusable)
        if verdict.decision != "waiting":
            return verdict
        elapsed = int(now - start)
        if elapsed > budget_s:
            return Verdict("timeout",
                           f"CI did not settle within {budget_s // 60} minutes "
                           f"({verdict.reason})",
                           verdict.unsettled)
        log(f"  +{elapsed}s — {verdict.reason}"
            + (f": {', '.join(verdict.unsettled)}" if verdict.unsettled else ""))
        sleep(POLL_SECONDS)


def summary(verdict, sha):
    lines = [f"### Release gate: **{verdict.decision}**", "",
             f"- commit: `{sha}`", f"- reason: {verdict.reason}"]
    if verdict.unsettled:
        lines.append("- unsettled: " + ", ".join(f"`{u}`" for u in verdict.unsettled))
    return "\n".join(lines) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--sha", required=True)
    ap.add_argument("--event", required=True, choices=["push", "workflow_dispatch"])
    ap.add_argument("--skip-gates", action="store_true",
                    help="rollback only: assert CI was green when this SHA was main")
    # Matches release.yml's call, so a local run and the real gate cannot diverge.
    ap.add_argument("--budget-minutes", type=int, default=75)
    ap.add_argument("--absence-budget-minutes", type=int, default=5)
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    args = ap.parse_args(argv)

    # A push event cannot carry inputs, so skip_gates on a push is not a
    # rollback — it is a bypass, and the point of this change is that the
    # normal path has none.
    if args.skip_gates and args.event != "workflow_dispatch":
        print("::error::--skip-gates is a rollback input; a push event can never set it",
              file=sys.stderr)
        return 2

    if args.skip_gates:
        verdict = Verdict("proceed",
                          "operator asserted CI was green when this SHA was main", ())
    else:
        if not args.repo:
            print("::error::--repo or GITHUB_REPOSITORY is required", file=sys.stderr)
            return 2
        (fetch_check_runs, fetch_runs, fetch_commit_files, fetch_main_tip,
         fetch_tree, fetch_pr_head, fetch_run_by_id) = make_fetchers(args.repo)
        verdict = wait(args.sha, required_names(), args.event,
                       args.budget_minutes * 60, args.absence_budget_minutes * 60,
                       fetch_check_runs, fetch_runs,
                       fetch_commit_files, fetch_main_tip,
                       fetch_tree, fetch_pr_head, fetch_run_by_id)

    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as fh:
            fh.write(f"verdict={verdict.decision}\n")
    text = summary(verdict, args.sha)
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if path:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(text)
    print(text)

    # The silent verdicts exit 0: a newer commit owns the release, or this
    # commit's own diff says there was nothing to build. Neither is a failure and
    # neither deploys — every downstream job tests `verdict == 'proceed'`. Both
    # had to prove it above, because that silence is also the only way a release
    # can stop without anyone being told.
    return 0 if verdict.decision in SILENT else 1


if __name__ == "__main__":
    sys.exit(main())
