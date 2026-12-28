#!/usr/bin/env python3
"""Meter check for a repository that must stay inside the GitHub free tier.

Reads the surfaces that actually generate an invoice and prints a verdict:

  * Actions compute  — monthly usage rows (minutes, gross/discount/net dollars)
  * Actions storage  — artifact + cache bytes for this repository
  * Budgets          — the cap object, including `prevent_further_usage`
  * Private-repo exposure — the only place GitHub-hosted minutes are metered

Why net dollars matter more than minutes: GitHub Free includes a fixed amount of
compute per month (measured on this account as exactly 2,000 Linux minutes =
$12.00 at $0.006/min). Minutes on PUBLIC repositories are discounted to zero and
do not consume it. Only private-repo GitHub-hosted minutes draw from the credit,
and any excess is what raises the invoice that can lock Actions org-wide.

Token requirements: the billing routes need an org-admin-capable token. A
workflow's GITHUB_TOKEN cannot read them, so CI uses the cheap repo-level checks
only and prints what it could not see. Run `free_guard.py --full` from a
workstation with `gh auth login`.

Exit codes: 0 within limits, 1 soft warning, 2 over the hard ceiling.
"""

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timezone

LINUX_USD_PER_MIN = 0.006
# GitHub Free / GitHub Free for organizations: included compute usage per month.
FREE_INCLUDED_USD = 12.00
FREE_CACHE_GB = 10.0     # per repository, beyond this is billed
FREE_ARTIFACT_GB = 0.5   # 500 MB

SOFT = 0.70   # warn at 70 % of the included credit
HARD = 0.95   # fail at 95 %


def gh(*args, method="GET"):
    cmd = ["gh", "api", "-X", method, *args]
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        return None, r.stderr.strip().splitlines()[0] if r.stderr else "error"
    try:
        return json.loads(r.stdout), None
    except json.JSONDecodeError:
        return None, "non-JSON response"


def detect_scope(owner):
    """Which billing route the owner actually has: "org" or "user".

    `GET /users/{login}` is public and answers for both users and organizations,
    and it is the only way to know: a user-owned repository has no
    `orgs/<login>/settings/billing/usage` route at all, so a script that assumes
    "org" spends the weekly hygiene run printing a 404 warning instead of numbers.
    """
    if not owner:
        print("note: no owner given (--owner or ORG); assuming --scope org")
        return "org"
    data, err = gh(f"users/{owner}")
    if data is None:
        print(f"note: could not read the owner type ({err}); assuming --scope org")
        return "org"
    kind = "org" if str(data.get("type", "")).lower() == "organization" else "user"
    print(f"owner @{owner} is a {data.get('type') or 'user'} -> billing route scope={kind}")
    return kind


def month_rows(scope, owner):
    if scope == "org":
        path = f"orgs/{owner}/settings/billing/usage"
    else:
        path = "users/{login}/settings/billing/usage".format(login=owner)
    data, err = gh(path)
    if data is None:
        return None, err
    rows = data.get("usageItems", data if isinstance(data, list) else [])
    return rows, None


def report_actions(scope, owner, ceiling_usd):
    rows, err = month_rows(scope, owner)
    if rows is None:
        print(f"::warning::billing usage unreadable with this token ({err})")
        print("           run: gh api "
              f"{'orgs/%s/settings/billing/usage' % owner if scope == 'org' else 'settings/billing/usage'}")
        return 0
    worst = 0
    print(f"{'month':10s} {'sku':18s} {'minutes':>9s} {'net$':>8s}  billable")
    for it in rows:
        sku = str(it.get("sku", "?"))
        date = str(it.get("date", ""))[:10]
        qty = float(it.get("quantity") or 0)
        net = float(it.get("netAmount") or 0)
        if "Actions" not in sku:
            continue
        mins = qty if "minute" in str(it.get("unitType", "")).lower() else 0
        print(f"{date:10s} {sku:18s} {mins:9.0f} {net:8.3f}  {'YES' if net > 0 else 'no'}")
        if "Linux" in sku and date >= datetime.now(timezone.utc).strftime("%Y-%m-01"):
            spend = mins * LINUX_USD_PER_MIN
            ratio = spend / ceiling_usd if ceiling_usd else 0
            if net > 0:
                worst = 2
                print(f"::error::this month already produced a payable invoice: ${net:.3f}")
            elif ratio >= HARD:
                worst = max(worst, 2)
                print(f"::error::{spend:.2f}$ of {ceiling_usd:.2f}$ included compute ({ratio:.0%})")
            elif ratio >= SOFT:
                worst = max(worst, 1)
                print(f"::warning::{spend:.2f}$ of {ceiling_usd:.2f}$ included compute ({ratio:.0%})")
    return worst


def report_budgets(scope, owner):
    if scope == "org":
        path = f"orgs/{owner}/settings/billing/budgets"
    else:
        path = f"users/{owner}/settings/billing/budgets"
    data, err = gh(path)
    if data is None:
        print(f"::warning::budgets unreadable ({err})")
        return 0
    print("\nbudgets (the cap surface):")
    for b in data.get("budgets", []):
        sku = b.get("budget_product_sku")
        if sku not in ("actions", "packages", "codespaces", "git_lfs"):
            continue
        print(f"  {sku:11s} amount=${b.get('budget_amount')} "
              f"prevent_further_usage={b.get('prevent_further_usage')} "
              f"scope={b.get('budget_scope')} entity={b.get('budget_entity_name')}")
    return 0


def report_cache(repo, limit_gb):
    data, err = gh(f"repos/{repo}/actions/cache/usage")
    if data is None:
        print(f"::warning::cache usage unreadable ({err})")
        return 0
    gb = float(data.get("active_caches_size_in_bytes") or 0) / 1024 ** 3
    n = int(data.get("active_caches_count") or 0)
    print(f"\ncache: {gb:.2f} GB in {n} caches (cap {FREE_CACHE_GB} GB per repository, then billed)")
    if gb >= limit_gb:
        print(f"::error::{gb:.2f} GB >= --limit-gb {limit_gb}")
        return 2
    if gb >= limit_gb * SOFT:
        print(f"::warning::{gb:.2f} GB approaching the cap")
        return 1
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scope", default=os.environ.get("FREE_GUARD_SCOPE", ""),
                    help="org | user; empty (default) detects the owner's type")
    ap.add_argument("--owner", default=os.environ.get("ORG") or os.environ.get("GITHUB_REPOSITORY_OWNER", ""))
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    ap.add_argument("--ceiling-usd", type=float, default=FREE_INCLUDED_USD)
    ap.add_argument("--limit-gb", type=float, default=FREE_CACHE_GB)
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--check-cache", action="store_true")
    a = ap.parse_args()
    # Resolved once, before either billing call: "org" against a user-owned
    # repository asks for a route that does not exist, and a wrong route is
    # indistinguishable from a permission problem in the output — both are 404.
    scope = a.scope or detect_scope(a.owner)

    rc = 0
    did = False
    if a.report or not (a.check_cache):
        did = True
        rc = max(rc, report_actions(scope, a.owner, a.ceiling_usd))
        rc = max(rc, report_budgets(scope, a.owner))
    if a.check_cache or (a.report and a.repo):
        did = True
        rc = max(rc, report_cache(a.repo, a.limit_gb))
    if not did:
        ap.print_help()
        return 64
    print(f"\nfree_guard rc={rc} "
          f"(0 inside the free tier, 1 within {SOFT:.0%} of it, 2 at or over the ceiling)")
    return rc


if __name__ == "__main__":
    sys.exit(main())
