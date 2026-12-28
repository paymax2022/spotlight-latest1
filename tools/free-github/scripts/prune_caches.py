#!/usr/bin/env python3
"""Delete stale Actions caches for one repository.

Cache storage is 10 GB per repository on every plan, and usage beyond it is
billed — this repo measured 8.01 GB across 42 caches, i.e. 80 % of the cap with
a monorepo that has four node workspaces and a Go module. Entries also expire on
their own after 7 days without access, so a prune that runs on the same cadence
only has to remove what a bad key strategy made immortal.

Default is a dry run. `--apply` is required to delete anything.

  GH_TOKEN=... python3 prune_caches.py --repo owner/name --older-than-days 7
  GH_TOKEN=... python3 prune_caches.py --repo owner/name --older-than-days 7 --apply
"""

import argparse
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone


def gh(path, method="GET"):
    r = subprocess.run(["gh", "api", "-X", method, path],
                       capture_output=True, text=True)
    if r.returncode != 0:
        return None
    try:
        return json.loads(r.stdout)
    except json.JSONDecodeError:
        return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
    ap.add_argument("--older-than-days", type=int, default=7)
    ap.add_argument("--apply", action="store_true")
    a = ap.parse_args()
    if not a.repo:
        print("::error::--repo owner/name is required", file=sys.stderr)
        return 64

    page = 1
    victims = []
    total_bytes = 0
    total_count = 0
    while True:
        d = gh(f"repos/{a.repo}/actions/caches?per_page=100&page={page}")
        if not d:
            break
        tc = int(d.get("total_count") or 0)
        caches = d.get("actions_caches") or []
        if page == 1:
            print(f"{tc} caches listed for {a.repo}")
        for c in caches:
            key = c.get("key", "?")
            sid = c.get("id")
            size = int(c.get("size_in_bytes") or 0)
            if sid is None:
                print(f"::warning::cache {key} has no id field in this response shape")
                continue
            total_bytes += size
            total_count += 1
            last = c.get("last_accessed_at") or c.get("created_at")
            try:
                when = datetime.fromisoformat(last.replace("Z", "+00:00"))
            except Exception:
                continue
            if when < datetime.now(timezone.utc) - timedelta(days=a.older_than_days):
                victims.append((sid, key, size))
        if total_count >= tc or not caches:
            break
        page += 1

    print(f"live caches seen: {total_count} "
          f"({total_bytes / 1024**3:.2f} GB)")
    for sid, key, size in victims:
        print(f"  id={sid} {size / 1024**2:8.1f} MB  {key[:72]}")

    if not victims:
        print("nothing older than the cutoff")
        return 0
    if not a.apply:
        print(f"DRY RUN — {len(victims)} caches would be deleted. Add --apply.")
        return 0
    for sid, key, _ in victims:
        r = subprocess.run(["gh", "api", "-X", "DELETE",
                            f"repos/{a.repo}/actions/caches/{sid}"],
                           capture_output=True, text=True)
        print(f"  deleted id={sid} rc={r.returncode}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
