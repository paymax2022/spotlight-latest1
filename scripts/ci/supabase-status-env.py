#!/usr/bin/env python3
"""Read ONE field out of `supabase status -o json`.

usage: supabase-status-env.py --field api_url [--json-file PATH]

Why this exists as its own file: runner run 46295588784 (PR #1200, 2026-11-29)
booted the whole stack successfully — every migration applied, "Started supabase
local development setup" — and then the lane died because this repo's start
script asked for `api_url` while Supabase CLI 2.114.0 prints `API_URL`. The key
list the failure message dumped is the proof:

    ['ANON_KEY', 'API_URL', 'DB_URL', 'FUNCTIONS_URL', 'GRAPHQL_URL',
     'INBUCKET_URL', 'JWT_SECRET', 'MAILPIT_URL', 'MCP_URL', 'PUBLISHABLE_KEY',
     'REST_URL', 'S3_PROTOCOL_ACCESS_KEY_ID', 'S3_PROTOCOL_ACCESS_KEY_SECRET',
     'S3_PROTOCOL_REGION', 'SECRET_KEY', 'SERVICE_ROLE_KEY', 'STORAGE_S3_URL',
     'STUDIO_URL']

So the field name is normalised case-insensitively here instead of being guessed:
a CLI that renames these again fails loudly at one place, with the keys it did
find, rather than looking like "the stack will not boot".

Exit codes: 0 prints exactly one line (the value); 2 refuses. A refusal must
never print an empty value on stdout, because the caller does
`api_url="$(…)"` — an empty stdout with rc 0 is the bug being fixed.
"""

import argparse
import json
import sys


def fail(msg):
    print(f"::error::supabase status: {msg}", file=sys.stderr)
    sys.exit(2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--field", required=True)
    ap.add_argument("--json-file", help="default: read stdin")
    args = ap.parse_args()

    try:
        if args.json_file:
            with open(args.json_file, "r", encoding="utf-8", errors="replace") as fh:
                raw = fh.read()
        else:
            raw = sys.stdin.read()
    except OSError as e:
        fail(f"cannot read {args.json_file}: {e.strerror or e}")

    if not raw.strip():
        fail("empty output — `supabase status -o json` printed nothing, so the "
             "stack is not reporting itself and the caller must not guess")

    try:
        doc = json.loads(raw)
    except ValueError as e:
        # The CLI's deprecation notices ("WARN: config section [inbucket] is
        # deprecated") go to stderr, so a WARN inside stdout means a real change.
        fail(f"stdout is not JSON ({e}); first 160 bytes: {raw[:160]!r}")

    if not isinstance(doc, dict):
        fail(f"top level is {type(doc).__name__}, not an object")

    flat = {str(k).lower(): v for k, v in doc.items()}
    want = args.field.strip().lower()
    if not want:
        fail("--field was blank; a blank field gates nothing")
    if want not in flat:
        fail(f"no {args.field!r} in the status output; keys present: {sorted(flat)}")

    value = "" if flat[want] is None else str(flat[want]).strip()
    if not value:
        fail(f"{args.field!r} is present but empty — the specs would then skip "
             "themselves green")
    if "\n" in value or "\r" in value:
        fail(f"{args.field!r} contains a newline; the caller reads one line")

    print(value)


if __name__ == "__main__":
    main()
