#!/usr/bin/env bash
# supabase-privilege-parity.sh — give a runner-local Supabase stack the table,
# sequence and function grants that the Supabase platform itself installs, and print
# the census that shows what was missing.
#
# WHY THIS EXISTS (run 46298324125, the evidence, not a theory)
# On Node 22 the nine integration specs finally ran and reported legible failures. All
# nine failed the same way, on the first object each one touched:
#
#   code: '42501'  message: 'permission denied for table registrations'
#   hint: 'Grant the required privileges to the current role with: GRANT SELECT, INSERT ON
#          public.registrations TO service_role;'
#
# — quoted verbatim from the step log. The same class of denial names five other tables in
# that run (contests, connect_contests, user_profiles, academy_applications,
# finance_referral_codes): 22 `permission denied for table …` lines, `Failed Suites 8`, and
# one suite whose two tests each failed the same way. Not an app bug: read the ACLs out of a working stack and the
# picture is different. On the laptop's development stack (image
# public.ecr.aws/supabase/postgres:17.6.1.084), every one of those tables carries
#
#   postgres=arwdDxtm/postgres ; anon=arwdDxtm/postgres ;
#   authenticated=arwdDxtm/postgres ; service_role=arwdDxtm/postgres
#
# because the image's own bootstrap SQL runs, at first boot, in
# /docker-entrypoint-initdb.d/init-scripts/00000000000000-initial-schema.sql:
#
#   alter default privileges in schema public grant all on tables
#       to postgres, anon, authenticated, service_role;
#   alter default privileges in schema public grant all on functions
#       to postgres, anon, authenticated, service_role;
#   alter default privileges in schema public grant all on sequences
#       to postgres, anon, authenticated, service_role;
#
# Those statements are the platform contract the app is written against — the repo's own
# migrations argue about it out loud ("this schema carries ALTER DEFAULT PRIVILEGES that
# hand EXECUTE to anon, so we revoke it explicitly",
# supabase/migrations/20272100000000_contest_photo_assets_and_jobs.sql:360). Whatever the
# pinned 2.114.0 / postgres:17.6.1.158 combination does differently, a lane whose nine
# suites die on 42501 is testing nothing about the application, so this script restores
# the contract and says so in the log.
#
# WHY ONLY OBJECTS WITH A NULL ACL ARE TOUCHED
# `relacl IS NULL` means "no explicit privileges recorded; owner only". That is the
# signature of a default that never applied. An object with a NON-null ACL was written to
# by a migration — and in this repository a REVOKE is exactly what writes one: counting
# `revoke … from public` statements over the 763 files in supabase/migrations, with SQL
# comments stripped and each statement bounded by its semicolon, gives 78 occurrences in 26
# files (58 files hold at least one REVOKE of any kind, 166 REVOKE statements in all), and
# 20271007200000_realtor_shortlet_revoke_guest_update.sql exists specifically to pull
# privileges back from guests. Re-granting over those would undo a deliberate security
# decision and would make a spec that asserts a refusal pass for the wrong reason. So the
# repair is scoped to NULL-ACL objects, the objects it skips are counted, and the objects
# that already carry an explicit ACL but still deny service_role are listed instead of fixed.
#
# SECRETS: the database URL is a bearer credential, so it is never echoed; psql gets it
# from the environment.

set -uo pipefail

DB="${SUPABASE_DB_URL:-}"
MODE="repair"
for a in "$@"; do
  case "$a" in
    --check-only) MODE="check" ;;
    --help|-h)
      sed -n '1,4p' "$0"
      echo "usage: supabase-privilege-parity.sh [--check-only]"
      echo "  reads \$SUPABASE_DB_URL; --check-only reports and exits 1 on a gap"
      exit 0 ;;
    *) echo "unknown argument: $a (expected --check-only)" >&2; exit 64 ;;
  esac
done

if [ -z "$DB" ]; then
  echo "::error::SUPABASE_DB_URL is unset. This step must run after" \
       "scripts/ci/start-supabase-stack.sh, which publishes it." >&2
  exit 1
fi

if ! command -v psql > /dev/null 2>&1; then
  echo "::error::psql is not on PATH in this job; the parity census needs it." >&2
  exit 1
fi

# `pg_default_acl` is a PER-DATABASE catalog, and that is the whole reason this script
# exists. Measured on one container, two databases:
#
#   postgres        -> 27 default-privilege rows
#   parity_scratch  ->  0 default-privilege rows
#
# So the image's `alter default privileges in schema public grant all on tables to
# postgres, anon, authenticated, service_role` bootstrap governs only the database it ran
# in. Anything the CLI creates in a different database — which is what run 46298324125
# shows for the runner stack — inherits nothing, and every migration-made table lands
# owner-only. Hence the nine suites' 42501s, and hence the census printed below rather
# than a comment claiming it.
owner_only_count() {
  psql "$DB" -t -A -X --no-psqlrc -c \
    "select (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r','p','S') and c.relacl is null)
       + (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proacl is null)"
}

if [ "$MODE" = "check" ]; then
  # Report only. An earlier draft of this branch fell through to the repair block below,
  # so `--check-only` fixed what it was supposed to be measuring and then printed 0 —
  # a green that proved the wrong thing.
  echo "check-only: no grants are applied by this run"
  gap="$(owner_only_count)"
  echo "check-only: public objects with no ACL recorded at all (owner-only) = ${gap:-unreadable}"
  case "$gap" in
    ''|*[!0-9]*) echo "::error::the owner-only residue query did not return a number." >&2; exit 2 ;;
  esac
  [ "$gap" = "0" ] || { echo "::error::$gap public objects carry no ACL at all, which means" \
    "service_role/anon/authenticated have no table access and the live specs will report" \
    "42501 instead of exercising RLS. Run this script without --check-only." >&2; exit 1; }
  exit 0
fi

# One psql, one transaction, so a half-applied grant set cannot be followed by a suite
# run. `-t -A` (tuples only, unaligned) is what makes the census lines greppable: without
# them every value arrives inside psql's `?column?` table border and a `(1 row)` footer,
# which is fine for a human and useless for the `grep 'default-privilege rows'` a later
# reader will run against the job log.
psql "$DB" -t -A -X -q -v ON_ERROR_STOP=1 --no-psqlrc <<'SQL'
begin;

-- Who we are, what the bootstrap left this database, and who owns the objects. Three
-- separate facts, each printed rather than assumed, because each one is a different
-- explanation for a 42501: a missing default, a per-database catalog, or tables owned by
-- a role this connection cannot grant through.
select 'connected as ' || current_user || ' database ' || current_database();

select 'default-privilege rows in THIS database: ' || count(*)
       || ' (relations in public: ' || count(*) filter
            (where defaclobjtype = 'r' and defaclnamespace = 'public'::regnamespace) || ')'
  from pg_default_acl;

select 'defaults: role=' || r.rolname || ' namespace=' || coalesce(n.nspname, d.defaclnamespace::text)
       || ' objecttype=' || d.defaclobjtype::text
  from pg_default_acl d
  join pg_roles r on r.oid = d.defaclrole
  left join pg_namespace n on n.oid = d.defaclnamespace
 where d.defaclobjtype in ('r','S','f')
 order by 1;

select 'owner census: ' || pg_get_userbyid(c.relowner) || ' kind=' || c.relkind::text
       || ' count=' || count(*)::text
       || ' owner_only=' || (count(*) filter (where c.relacl is null))::text
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
 where n.nspname = 'public' and c.relkind in ('r','p','S')
 group by pg_get_userbyid(c.relowner), c.relkind
 order by pg_get_userbyid(c.relowner), c.relkind;

create temp table parity_before as
  select 'relation'::text as kind, c.oid as obj, c.relname as name, c.relacl as acl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r','p')
  union all
  select 'sequence', c.oid, c.relname, c.relacl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'S'
  union all
  select 'function', p.oid, p.proname, p.proacl
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public';

select 'before: ' || kind || ' total=' || count(*)
       || ' explicit_acl=' || count(*) filter (where acl is not null)
       || ' no_service_role=' || count(*) filter
            (where coalesce(array_to_string(acl, ' '), '') not like '%service_role=%')
  from parity_before group by kind order by kind;

-- The repair. NULL ACL only, for the reason in the header.
do $$
declare
  r record;
  done_relations int := 0;
  done_sequences int := 0;
  done_functions int := 0;
  not_ours int := 0;
begin
  for r in select c.oid::regclass as obj, c.relkind
              from pg_class c join pg_namespace n on n.oid = c.relnamespace
             where n.nspname = 'public' and c.relkind in ('r','p','S') and c.relacl is null
  loop
    begin
      if r.relkind = 'S' then
        execute format('grant usage, select on sequence %s to anon, authenticated, service_role', r.obj);
        done_sequences := done_sequences + 1;
      else
        execute format('grant all on table %s to anon, authenticated, service_role', r.obj);
        done_relations := done_relations + 1;
      end if;
    exception when insufficient_privilege then
      not_ours := not_ours + 1;
    end;
  end loop;

  for r in select p.oid::regprocedure as obj, p.proname
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proacl is null
  loop
    begin
      execute format('grant execute on function %s to anon, authenticated, service_role', r.obj);
      done_functions := done_functions + 1;
    exception when insufficient_privilege then
      not_ours := not_ours + 1;
    end;
  end loop;

  raise notice 'parity: repaired tables=% sequences=% functions=% skipped_not_owned=%',
    done_relations, done_sequences, done_functions, not_ours;
end
$$;

-- Proof after, plus the residue that this step deliberately does NOT fix.
select 'after: ' || kind || ' total=' || count(*)
       || ' explicit_acl=' || count(*) filter (where acl is not null)
       || ' no_service_role=' || count(*) filter
            (where coalesce(array_to_string(acl, ' '), '') not like '%service_role=%')
  from (
    select 'relation'::text as kind, c.oid as obj, c.relname as name, c.relacl as acl
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r','p')
    union all
    select 'sequence', c.oid, c.relname, c.relacl
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'S'
    union all
    select 'function', p.oid, p.proname, p.proacl
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
  ) a group by kind order by kind;

-- Objects an explicit ACL still keeps from service_role. Listed, not fixed: a migration
-- wrote that ACL on purpose. Capped, because the point is a name a reader can grep.
select 'left alone (explicit ACL without service_role): ' || kind || ' ' || name
  from (
    select 'relation'::text as kind, c.relname as name, c.relacl as acl
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r','p') and c.relacl is not null
    union all
    select 'function', p.proname, p.proacl
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proacl is not null
  ) x
 where array_to_string(acl, ' ') not like '%service_role=%'
 order by 1 limit 15;

commit;
SQL
rc=$?

if [ "$rc" -ne 0 ]; then
  echo "::error::privilege parity failed (psql exit $rc). Nothing was applied — the whole" \
       "block is one transaction." >&2
  exit "$rc"
fi

# Repair mode ends by re-running the same residue count the --check-only branch uses, so
# the step proves its own work instead of trusting the NOTICE above it. This is not
# decoration: the first version of this script ran the repair even when asked only to
# check, which turned `--check-only` into a green that measured nothing.
gap="$(owner_only_count)"
echo "after repair: public objects with no ACL recorded at all (owner-only) = ${gap:-unreadable}"
case "$gap" in
  ''|*[!0-9]*) echo "::error::the owner-only residue query did not return a number." >&2; exit 2 ;;
esac
[ "$gap" = "0" ] || { echo "::error::$gap objects are still owner-only after the repair, which" \
  "means they are owned by a role this connection cannot grant through. The owner census" \
  "above names that role; widening the grant is not the fix." >&2; exit 1; }

exit 0
