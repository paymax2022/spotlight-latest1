# vendor/ — copies, not sources

| File | Authored at | Sync command |
|---|---|---|
| `layout-core.ts` | `frontend-web/src/lib/rendering/blend/layout-core.ts` | `scripts/sync-template-layout.sh` |

Do not edit a file in this directory: the drift pin
(`tests/admin/contests/template-layout-sync.test.ts`) compares it byte for byte
against the source the compositor runs, and CI `frontend-admin (type-check)` is
not where that failure should be explained. Edit the source, run the sync
script, commit both halves together.

Why a copy at all: each frontend is its own Railway Docker build context, so a
shared repo-root package would ship in neither image.
