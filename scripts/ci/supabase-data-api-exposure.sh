#!/usr/bin/env bash
# supabase-data-api-exposure.sh — refuse a local Supabase stack whose Data API roles hold
# no privilege on the tables the migrations created, and print the measurement that proves it.
#
# READS ONLY. This step issues no GRANT, no REVOKE, no ALTER DEFAULT PRIVILEGES and no DDL.
# Its predecessor (scripts/ci/supabase-privilege-parity.sh, deleted in this commit) repaired
# grants; repairing is the wrong verb here — see "WHY IT MEASURES INSTEAD OF REPAIRING".
#
# THE FAILURE THIS GUARD EXISTS FOR (runner runs 46298324125 then 46321605492)
# On Node 22 the nine live integration specs finally executed, and all nine died on the first
# object they touched:
#
#   code: '42501'  message: 'permission denied for table registrations'
#   hint: 'Grant the required privileges to the current role with: GRANT SELECT, INSERT ON
#          public.registrations TO service_role;'
#
# Trip five did not fix that, because its diagnosis was wrong. The parity step counted residue
# with `array_to_string(relacl,' ') not like '%service_role=%'` — a match on the grantee NAME —
# and a post-cutover ACL still contains the literal text `service_role=`, because the role keeps
# TRUNCATE, REFERENCES, TRIGGER and MAINTAIN. Measured on the runner's own image:
#
#   {postgres=arwdDxtm/postgres,anon=Dxtm/postgres,authenticated=Dxtm/postgres,
#    service_role=Dxtm/postgres}
#
# The a/r/w/d bits — SELECT, INSERT, UPDATE, DELETE — are gone. So that census printed
# `no_service_role=0` for 1,410 tables that were every one of them unreachable through the Data
# API. Trip six's log refuted the parity story from the other side too: the step printed its
# repair summary, the specs still reported 42501, and the tables were not owner-only, so the
# NULL-ACL loop the repair keyed on had nothing to repair.
#
# WHAT ACTUALLY REMOVED THE PRIVILEGES (reproduced, not inferred)
# Supabase stopped auto-exposing new tables to the Data API: announced 2026-04-28, default for
# new projects 2026-05-30, enforced on every existing project 2026-10-30 (supabase discussion
# #45329). The CLI implements it locally. Inside the 2.114.0 binary the boot sequence is gated
# on `api.auto_expose_new_tables` and otherwise runs this embedded script, quoted verbatim:
#
#   bmL=`
#   alter default privileges for role postgres in schema public
#     revoke select, insert, update, delete on tables from anon, authenticated, service_role;
#   alter default privileges for role postgres in schema public
#     revoke usage, select on sequences from anon, authenticated, service_role;
#   alter default privileges for role postgres in schema public
#     revoke execute on functions from anon, authenticated, service_role;
#   `
#
# with caller `if ($.isSome(I) && I.value) return; yield* L8H(…, "revoke-api-privileges.sql", bmL)`
# — the revoke runs unless the setting is explicitly true. Our supabase/config.toml declares no
# such key, so the runner's fresh stack revoked the default privileges of role `postgres` in
# schema `public` before `db push` created its 1,410 tables, and every table inherited the
# revocation instead of the platform's historic grant.
#
# MEASURED, end to end, on a throwaway replica (project repro158 in /tmp/sb-repro: CLI 2.114.0,
# image public.ecr.aws/supabase/postgres:17.6.1.158, PostgREST 16.1, this repository's 763
# migrations, [analytics] disabled because logflare would not go healthy):
#
#   without the knob  this step prints `defaults: tables expose 0 of 12`, and every table and
#                     sequence lands in the gap census; POST /rest/v1/registrations answers
#                     403 {"code":"42501", …}.
#   with SUPABASE_API_AUTO_EXPOSE_NEW_TABLES=true, the same step on the same image prints
#                     `defaults: tables expose 12 of 12`
#                     `tables: total=1410 missing-service-insert=0 missing-service-select=0
#                      missing-anon-select=284`
#                     `sequences: total=13 missing-service-usage=0`
#                     `functions: total=1157 missing-service-exec=1`
#                     `verdict: exposed (defaults=12 of 12, tables-missing-service-insert=0)`
#   and `npm run test:integration` against that stack is 9 files, 43 tests, 0 skipped, in 30s,
#   with zero occurrences of 42501.
#
# The surviving gaps are deliberate, and they are the proof the knob is safe to flip. The one
# function lacking EXECUTE is `reject_contest_photo_asset_mutation`, revoked by
# supabase/migrations/20272100000000_contest_photo_assets_and_jobs.sql:375. The 284 tables
# denying anon SELECT are the ones this repository locks down on purpose — 31 `REVOKE … ON
# TABLE … FROM …;` statements across 7 migrations (`grep -rniE 'revoke[^;]*on table[^;]*;'
# supabase/migrations/*.sql`), plus 5 migrations of the `rls_backend_only_lockdown` family
# that revoke anon and authenticated inside a `DO $…$` loop over a table-name array. Their
# resulting ACL is `{postgres=arwdDxtm/postgres, service_role=arwdDxtm/postgres}`, which is
# exactly the shape measured on the replica. Migrations apply after `supabase start`, so a
# migration's own REVOKE always outranks the boot-time default.
#
# The 42501 hint quoted above comes from that patched image, not from PostgREST and not from our
# code: inside supabase_db_repro158, `set role service_role; select id from public.<table>;`
# prints the same two lines. The hint is heuristic rather than a diagnosis — on the same
# container an INSERT that lacked only INSERT was answered with `HINT: … GRANT SELECT ON
# public.hint_probe_h TO service_role;` — which is a second reason this step measures privilege
# bits instead of reading hints.
#
# WHY IT MEASURES INSTEAD OF REPAIRING
# A blanket `grant … to anon, authenticated` over every table would silently undo the deliberate
# lockdowns above and turn refusal-asserting specs into false greens. frontend-web/tests/
# integration/photo-jobs.test.ts asserts BOTH directions on the same objects: anon's four RPC
# calls must be refused (`:371` matches the error against `42501|permission denied`), while
# anon's SELECT on `contest_photo_assets` and `contest_photo_jobs` must answer an EMPTY set
# with `error === null` (`:375-386`), which only holds if the SELECT grant really exists — a
# RLS deny-by-omission and a missing privilege look identical unless the error is asserted.
# A repair that widens privileges cannot see that difference; a measurement can. So this step
# refuses with the remedy in its message and writes nothing, ever.
#
# SECRETS: the database URL is a bearer credential, so it is never echoed; psql reads it from the
# environment.

set -uo pipefail

DB="${SUPABASE_DB_URL:-}"

for a in "$@"; do
  case "$a" in
    --help|-h)
      sed -n '2,6p' "$0"
      echo "usage: supabase-data-api-exposure.sh"
      echo "  reads \$SUPABASE_DB_URL, prints the Data API posture, writes nothing"
      echo "  exit 0 exposed | 1 not exposed | 2 could not measure"
      exit 0 ;;
    *) echo "unknown argument: $a (this step takes none — it only measures)" >&2; exit 64 ;;
  esac
done

if [ -z "$DB" ]; then
  echo "::error::SUPABASE_DB_URL is unset. This step must run after" \
       "scripts/ci/start-supabase-stack.sh, which publishes it." >&2
  exit 1
fi

if ! command -v psql > /dev/null 2>&1; then
  echo "::error::psql is not on PATH in this job; the exposure census needs it." >&2
  exit 1
fi

# One psql, one statement, no transaction (there is nothing to make atomic). `-t -A` prints raw
# tuples, which is what makes every line below greppable in the job log; without them each value
# arrives inside psql's `?column?` border and a `(1 row)` footer. ON_ERROR_STOP turns a broken
# query into an exit code instead of a silently missing line — and a missing line is exit 2 here,
# not exit 0.
#
# Everything comes from ONE statement so the defaults posture, the effective gap and the verdict
# cannot drift apart: the previous script's census and its repair disagreed about what "granted"
# meant, which is how it printed 0 residue on an unreachable database.
out="$(psql "$DB" -t -A -X -q -v ON_ERROR_STOP=1 --no-psqlrc <<'SQL'
with table_owner as (
  -- ALTER DEFAULT PRIVILEGES is per-role and per-schema, so the posture that governs this
  -- repository is the default of the role `supabase db push` creates tables AS — not the role
  -- this census happens to connect as, and not a database-wide average.
  select pg_get_userbyid(c.relowner) as rol
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r','p')
   group by 1 order by count(*) desc limit 1
), defaults as (
  select d.defaclobjtype as objtype, d.defaclacl as acl
    from pg_default_acl d
    join pg_roles r on r.oid = d.defaclrole
    join pg_namespace n on n.oid = d.defaclnamespace
   where n.nspname = 'public' and r.rolname = (select rol from table_owner)
), granted_pairs as (
  -- The four Data API privileges times the three API roles = 12. aclexplode's own column names
  -- are used (grantee, grantor, privilege_type, is_grantable): aliasing them positionally would
  -- silently compare an oid against 'SELECT'. grantee 0 is PUBLIC and grantee 1 is ALL, and both
  -- reach anon, authenticated and service_role.
  select distinct g.rolname, a.privilege_type
    from defaults d, lateral aclexplode(d.acl) a
    cross join (values ('anon'), ('authenticated'), ('service_role')) as g(rolname)
    left join pg_roles r on r.oid = a.grantee
   where d.objtype = 'r'
     and a.privilege_type in ('SELECT','INSERT','UPDATE','DELETE')
     and (a.grantee = 0 or a.grantee = 1 or r.rolname = g.rolname)
), rel as (
  select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r','p')
), seq as (
  select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'S'
), fn as (
  select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
)
select line from (
  select 1 as ord,
         'owner: public relations owned by ' || (select rol from table_owner)
         || ' = ' || (select count(*)::text from rel) as line

  union all
  -- The raw default ACL text, one row per object type, so the log shows what the bootstrap
  -- actually left behind rather than only this step's reading of it.
  select 2, 'defaults: role=' || (select rol from table_owner)
         || ' namespace=public type=' || objtype::text
         || ' acl=' || coalesce(acl::text, '(no row)')
    from defaults

  union all
  select 3, 'defaults: tables expose ' || count(*)::text || ' of 12 Data API privileges'
    from granted_pairs

  union all
  -- The effect, measured the way the executor sees it. has_*_privilege reports the privileges a
  -- role really holds — through defaults, direct grants, membership and PUBLIC alike — which is
  -- why it replaced a name match on the ACL text. Sequences and functions are counted from their
  -- own CTEs so the privilege call can never be handed a toast row.
  select 4, 'tables: total=' || count(*)::text
         || ' missing-service-insert=' || count(*) filter (where not has_table_privilege('service_role', oid, 'insert'))::text
         || ' missing-service-select=' || count(*) filter (where not has_table_privilege('service_role', oid, 'select'))::text
         || ' missing-anon-select=' || count(*) filter (where not has_table_privilege('anon', oid, 'select'))::text
    from rel

  union all
  select 5, 'sequences: total=' || count(*)::text
         || ' missing-service-usage=' || count(*) filter (where not has_sequence_privilege('service_role', oid, 'usage'))::text
    from seq

  union all
  select 6, 'functions: total=' || count(*)::text
         || ' missing-service-exec=' || count(*) filter (where not has_function_privilege('service_role', oid, 'execute'))::text
    from fn

  union all
  -- Named tables, because a 42501 names an object and a reader greps for that name.
  select 7, 'probe: ' || c.relname
         || ' service_role-select=' || has_table_privilege('service_role', c.oid, 'select')::text
         || ' service_role-insert=' || has_table_privilege('service_role', c.oid, 'insert')::text
         || ' anon-select=' || has_table_privilege('anon', c.oid, 'select')::text
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public'
     and c.relname in ('registrations','contest_photo_jobs','contest_photo_assets','user_profiles')

  union all
  -- One line, both halves: the posture (why) and the gap (what the specs hit). A healthy default
  -- with a real gap is not exposed — that combination means the tables predate the last grant.
  select 8, 'verdict: ' || case when (select count(*) from granted_pairs) = 12
                                  and (select count(*) from rel r
                                        where not has_table_privilege('service_role', r.oid, 'insert')) = 0
                                then 'exposed' else 'not exposed' end
         || ' (defaults=' || (select count(*) from granted_pairs)::text || ' of 12'
         || ', tables-missing-service-insert=' || (select count(*) from rel r
                where not has_table_privilege('service_role', r.oid, 'insert'))::text || ')' as line
) measured
 order by ord, line;
SQL
)"
rc=$?

if [ "$rc" -ne 0 ]; then
  echo "::error::the exposure census query failed (psql exit $rc). Nothing was written — this" \
       "step is read-only." >&2
  exit 1
fi

# The census first, the decision after: a reader of the job log sees the numbers behind the
# verdict, not only the verdict.
printf '%s\n' "$out"

# Two independent readings of the same statement: the measurement lines and the verdict line.
# The numbers decide; the verdict word must agree with them. A step that trusted only the word
# would be repeating the mistake this script replaces — the parity census printed
# `no_service_role=0` because its predicate measured the grantee name, not the privilege bits, so
# its verdict was confidently wrong rather than absent.
defaults="$(printf '%s\n' "$out" | sed -n 's/^defaults: tables expose \([0-9][0-9]*\) of 12.*/\1/p' | head -1)"
gap="$(printf '%s\n' "$out" | sed -n 's/^tables: total=[0-9][0-9]* missing-service-insert=\([0-9][0-9]*\).*/\1/p' | head -1)"
if [ -z "$defaults" ] || [ -z "$gap" ]; then
  echo "::error::the census did not print both numbers, so the step cannot tell exposed from" \
       "unmeasured. Refusing rather than passing." >&2
  exit 2
fi

verdict_line="$(printf '%s\n' "$out" | grep '^verdict: ' | head -1)"
case "$verdict_line" in
  'verdict: exposed'*) word="exposed" ;;
  'verdict: not exposed'*) word="not-exposed" ;;
  *) word="" ;;
esac

want="not-exposed"
if [ "$defaults" = "12" ] && [ "$gap" = "0" ]; then
  want="exposed"
fi

if [ "$word" != "$want" ]; then
  echo "::error::the census contradicts itself: defaults=$defaults of 12 and" \
       "tables-missing-service-insert=$gap imply $want, the verdict line says \"${verdict_line:-absent}\"." \
       "Refusing rather than guessing." >&2
  exit 2
fi

if [ "$want" = "exposed" ]; then
  echo "data-api exposure: OK — anon, authenticated and service_role reach every migrated table"
  exit 0
fi

cat >&2 <<EOM
::error::the stack booted with the 2026-10-30 Data API default (defaults=$defaults of 12 table
   privileges, $gap of the public tables deny service_role INSERT). Supabase's CLI runs
   its embedded revoke-api-privileges.sql at boot unless api.auto_expose_new_tables is true, so
   every table the migrations create is missing SELECT, INSERT, UPDATE and DELETE for anon,
   authenticated and service_role. The live integration specs will answer 42501 instead of
   exercising RLS, and the canary will refuse the run.
   Remedy, in order of preference:
     1. export SUPABASE_API_AUTO_EXPOSE_NEW_TABLES=true for the \`supabase start\` step. That is
        the compatibility knob the platform shipped for exactly this transition; it restores the
        pre-cutover default and cannot undo a migration's own REVOKE, because migrations apply
        after boot.
     2. Add explicit GRANTs in a migration for the tables the Data API must serve. That is the
        durable answer, and it is what the HOSTED project needs for every table created after
        2026-10-30 — including the ones this repository created after that date.
EOM
exit 1
