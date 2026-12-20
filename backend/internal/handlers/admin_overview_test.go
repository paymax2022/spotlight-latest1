package handlers

// Guards for the admin overview registry (overviewSpecs).
//
// The registry is hand-written SQL plus hand-written links, and both fail
// SILENTLY: a status string that no row can ever hold counts 0 forever ("all
// clear" while the queue fills), and a link to a route with no page lands on the
// "Module In Transition" catch-all instead of somewhere an admin can act. Each
// test below pins one of those ways the dashboard can lie.

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Must match GROUP_ORDER in frontend-admin/src/features/dashboard/AdminDashboard.tsx;
// a group outside it sorts to the bottom of the page.
var overviewGroups = map[string]bool{
	"Money": true, "Commerce": true, "Travel": true, "Health": true, "Community": true, "Programs": true,
}

var countSQL = regexp.MustCompile(`(?is)^\s*SELECT\s+count\(\*\)\s+FROM\s+public\.([a-z_][a-z0-9_]*)(\s+WHERE\s+.+)?$`)

func TestOverviewSpecs_Structure(t *testing.T) {
	seen := map[string]bool{}
	for _, s := range overviewSpecs {
		if s.Key == "" || seen[s.Key] {
			t.Errorf("registry key %q is empty or duplicated", s.Key)
		}
		seen[s.Key] = true

		if s.Label == "" || s.Volume == "" || s.Attn == "" {
			t.Errorf("%s: label, volume label and attention label are all required", s.Key)
		}
		if !overviewGroups[s.Group] {
			t.Errorf("%s: group %q is not one the dashboard orders", s.Key, s.Group)
		}
		if s.Severity != "critical" && s.Severity != "warn" {
			t.Errorf("%s: severity %q must be critical|warn", s.Key, s.Severity)
		}
		// A queue with nowhere to resolve it must SAY so; a link and a "no screen"
		// note together (or neither) would contradict each other.
		if (s.AttnHref == "") == (s.AttnNote == "") {
			t.Errorf("%s: set exactly one of AttnHref (a screen resolves it) or AttnNote (none does)", s.Key)
		}
		for name, q := range map[string]string{"volume": s.VolSQL, "attention": s.AttnSQL} {
			if !countSQL.MatchString(q) {
				t.Errorf("%s: %s SQL must be a single `SELECT count(*) FROM public.<table> [WHERE ...]`: %s", s.Key, name, q)
			}
			if strings.ContainsAny(q, ";") {
				t.Errorf("%s: %s SQL must be one statement", s.Key, name)
			}
		}
	}
}

// A link to a route with no page.tsx falls into app/admin/[...slug] — the legacy
// bridge — so the admin is told there is work and sent somewhere they cannot do it.
func TestOverviewSpecs_LinksResolveToRealAdminPages(t *testing.T) {
	root := filepath.Join("..", "..", "..", "frontend-admin", "app")
	if _, err := os.Stat(root); err != nil {
		t.Skip("frontend-admin not in this checkout — cannot resolve dashboard links")
	}
	check := func(key, field, href string) {
		if !strings.HasPrefix(href, "/admin/") {
			t.Errorf("%s: %s %q must start with /admin/", key, field, href)
			return
		}
		path := href
		if i := strings.IndexAny(path, "?#"); i >= 0 {
			path = path[:i]
		}
		page := filepath.Join(root, filepath.FromSlash(path), "page.tsx")
		if _, err := os.Stat(page); err != nil {
			t.Errorf("%s: %s %q has no page (%s) — it would open the legacy bridge, not the queue", key, field, href, page)
		}
	}
	for _, s := range overviewSpecs {
		check(s.Key, "href", s.Href)
		if s.AttnHref != "" { // "" is the explicit no-screen case, covered by the Structure test
			check(s.Key, "attention href", s.AttnHref)
		}
	}
}

// FX KYC is an approval queue with a working review screen. Without a registry
// row its pending/review submissions exist only on /admin/fx/kyc, so the
// dashboard reports an all-clear while the queue fills.
func TestOverviewSpecs_FxKycQueueIsRegistered(t *testing.T) {
	var spec *moduleSpec
	for i := range overviewSpecs {
		if overviewSpecs[i].Key == "fx-kyc" {
			spec = &overviewSpecs[i]
			break
		}
	}
	if spec == nil {
		t.Fatal("fx-kyc is not registered — FX KYC submissions never reach Needs attention")
	}
	if spec.AttnHref != "/admin/fx/kyc" {
		t.Errorf("attention href %q, want /admin/fx/kyc", spec.AttnHref)
	}
	if spec.Severity != "critical" {
		t.Errorf("severity %q, want critical — FX tier access is blocked until reviewed", spec.Severity)
	}
	for _, status := range []string{"'pending'", "'review'"} {
		if !strings.Contains(spec.AttnSQL, status) {
			t.Errorf("attention SQL %q omits %s, a status the KYC page can decide", spec.AttnSQL, status)
		}
	}
	if !strings.Contains(spec.AttnSQL, "orch_fx_customer_verifications") {
		t.Errorf("attention SQL %q does not read the FX KYC queue", spec.AttnSQL)
	}
}

// THE STANDARD, ENFORCED. Every queue where the platform waits on a human admin
// is a registry row, and this ledger is the list a reviewer cannot forget.
//
// It exists because the Programs group used to be invisible: the console appended
// its own rows with attention hardcoded to 0, so Open Mic songs, Open Mic
// applications, audition registrations and contest approvals reported "cleared"
// forever while they filled. Adding a review screen, a decide endpoint, or a new
// module with a decision state therefore requires a row here; the doc test below
// additionally requires the rule to be written down.
// See docs/ops/admin-needs-attention-standard.md.
func TestOverviewSpecs_DecisionQueuesAreRegistered(t *testing.T) {
	byKey := map[string]moduleSpec{}
	for _, s := range overviewSpecs {
		byKey[s.Key] = s
	}

	// key, the screen that resolves it, and how the attention SQL must express the queue.
	//   contains  — fragments that must appear anywhere in AttnSQL
	//   absent    — status literals that must not appear at all (the queue is a
	//               whitelist, so a decided state must never be matched)
	//   excluded  — status literals that must sit INSIDE the `NOT IN (...)` list
	//               (the queue is a blacklist, so anything not excluded — including
	//               a status invented next quarter — counts as outstanding)
	ledger := []struct {
		key, href, severity string
		contains            []string
		absent              []string
		excluded            []string
	}{
		// An Open Mic edition is identified three ways, exactly as the app does
		// (frontend-web/src/features/openmic/edition-identity.ts).
		{key: "open-mic-submissions", href: "/admin/open-mic", severity: "warn",
			contains: []string{"competition_entries", "one_beat_one_verse", "open_mic"},
			excluded: []string{"'draft'", "'awaiting_payment'", "'correction_requested'",
				"'clean_version_requested'", "'published_for_voting'", "'rejected'", "'disqualified'", "'winner'"}},
		// The Applications review endpoint writes 'approved' | 'rejected';
		// 'pending' is therefore the only state left that is the admin's to clear.
		{key: "open-mic-applications", href: "/admin/open-mic", severity: "warn",
			contains: []string{"competition_enrollments", "status='pending'"},
			absent:   []string{"'approved'", "'rejected'"}},
		// PATCH /api/admin/academy/applications/[id] writes approved|rejected and,
		// on approval, creates the instalment plan and enrols the learner.
		{key: "academy-applications", href: "/admin/academy/film", severity: "warn",
			contains: []string{"academy_applications", "status='pending'"},
			absent:   []string{"'approved'", "'rejected'"}},
		// registration_status is an enum: pending|confirmed|cancelled|attended. No
		// console page reads the table, so this row must carry a note, not a link.
		{key: "auditions", href: "", severity: "warn",
			contains: []string{"audition_registrations", "status='pending'"},
			absent:   []string{"'confirmed'", "'attended'", "'cancelled'"}},
		// Maker-checker: held until a second admin signs, so a published result is
		// not yet one person's word. Critical, not warn.
		{key: "contest-approvals", href: "/admin/voting/approvals", severity: "critical",
			contains: []string{"contest_admin_approvals", "status='pending_approval'"},
			absent:   []string{"'executed'", "'rejected'", "'cancelled'"}},
		// Regression pins for queues that were already here.
		{key: "registration", href: "/admin/registration", severity: "warn",
			contains: []string{"'submitted'", "'under_review'"}},
		{key: "sme-pitch", href: "/admin/sme-pitch", severity: "warn",
			contains: []string{"'submitted'", "'under_review'"}},
		{key: "academy-tutors", href: "/admin/academy/tutors", severity: "warn",
			contains: []string{"status='pending'"}},
		{key: "academy-questions", href: "/admin/academy/question-bank", severity: "warn",
			contains: []string{"status='review'"}},
		{key: "stem-schools", href: "/admin/schools", severity: "warn",
			contains: []string{"'PENDING'", "'UNDER_REVIEW'"}},
		// The fund integrity sentinel: a halt is the platform closing its own money path,
		// and a dark sweep means nobody is watching member cash. Both read the durable
		// singleton the sentinel writes, not one process's memory.
		{key: "trading-fund-halt", href: "/admin/trading/fund", severity: "critical",
			contains: []string{"trading_fund_health", "state='halted'"},
			absent:   []string{"'never_swept'", "'clean'"}},
		{key: "trading-sentinel", href: "/admin/trading/fund", severity: "warn",
			contains: []string{"trading_fund_health", "swept_at", "interval '3 hours'", "public.trading_fund_orders"},
			absent:   []string{"state='halted'"}},
	}

	for _, want := range ledger {
		s, ok := byKey[want.key]
		if !ok {
			t.Errorf("%s is missing from overviewSpecs — the dashboard cannot report a queue it does not read", want.key)
			continue
		}
		if s.Severity != want.severity {
			t.Errorf("%s: severity %q, want %q", want.key, s.Severity, want.severity)
		}
		if want.href == "" {
			if s.AttnHref != "" {
				t.Errorf("%s: has no working screen but links %q — send the admin somewhere they can act", want.key, s.AttnHref)
			}
			if s.AttnNote == "" {
				t.Errorf("%s: a queue with no screen must say so in AttnNote", want.key)
			}
		} else if s.AttnHref != want.href {
			t.Errorf("%s: attention href %q, want %q", want.key, s.AttnHref, want.href)
		}
		for _, frag := range want.contains {
			if !strings.Contains(s.AttnSQL, frag) {
				t.Errorf("%s: attention SQL omits %s — the screen acts on it, so the queue would never match:\n  %s", want.key, frag, s.AttnSQL)
			}
		}
		for _, lit := range want.absent {
			if strings.Contains(s.AttnSQL, lit) {
				t.Errorf("%s: attention SQL counts %s, a state that is not the admin's to wait on:\n  %s", want.key, lit, s.AttnSQL)
			}
		}
		for _, lit := range want.excluded {
			if !excludedByNotIn(s.AttnSQL, lit) {
				t.Errorf("%s: attention SQL must exclude %s inside its `NOT IN (...)` blacklist — leaving it out of a whitelist would silently stop counting work:\n  %s", want.key, lit, s.AttnSQL)
			}
		}
	}
}

// excludedByNotIn reports whether the literal sits inside the attention SQL's
// `NOT IN (...)` list — the blacklist holding drafts, artist-side states and
// finished decisions out of the queue.
func excludedByNotIn(sql, lit string) bool {
	for _, part := range strings.Split(sql, "NOT IN (")[1:] {
		end := strings.Index(part, ")")
		if end < 0 {
			continue
		}
		if strings.Contains(part[:end], lit) {
			return true
		}
	}
	return false
}

// The written rule is part of the guard: a registry row that is not in the
// standard's ledger means the doc has fallen behind the code, and the doc is what
// tells the next contributor a queue belongs here at all.
func TestOverviewSpecs_AreLedgedInTheStandardDoc(t *testing.T) {
	path := filepath.Join("..", "..", "..", "docs", "ops", "admin-needs-attention-standard.md")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read the standard (%s): every admin decision queue must be documented there: %v", path, err)
	}
	doc := string(data)
	for _, s := range overviewSpecs {
		if !strings.Contains(doc, "`"+s.Key+"`") {
			t.Errorf("%s (%s) is not ledged in docs/ops/admin-needs-attention-standard.md", s.Key, s.Label)
		}
	}
}

// ---- live-DB: the predicates against the real, migrated schema ----------------
// Skipped unless TEST_DATABASE_URL is set (never falls back to DATABASE_URL).
// A table that does not exist FAILS here: CI replays every migration, so an absent
// table is a real defect. For a developer database that lags the newest
// migrations, OVERVIEW_GUARD_ALLOW_MISSING=1 downgrades it to a log line.

var (
	eqLiteral = regexp.MustCompile(`(?i)\b([a-z_][a-z0-9_]*)\s*=\s*'([^']*)'`)
	inList    = regexp.MustCompile(`(?is)\b([a-z_][a-z0-9_]*)\s+IN\s*\(([^)]*)\)`)
	quoted    = regexp.MustCompile(`'([^']*)'`)
)

type colLiteral struct{ col, lit string }

func literalsIn(sql string) []colLiteral {
	var out []colLiteral
	for _, m := range eqLiteral.FindAllStringSubmatch(sql, -1) {
		out = append(out, colLiteral{strings.ToLower(m[1]), m[2]})
	}
	for _, m := range inList.FindAllStringSubmatch(sql, -1) {
		for _, q := range quoted.FindAllStringSubmatch(m[2], -1) {
			out = append(out, colLiteral{strings.ToLower(m[1]), q[1]})
		}
	}
	return out
}

func overviewLivePool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set — skipping live-DB overview predicate check")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	if err := pool.Ping(context.Background()); err != nil {
		t.Fatalf("ping: %v", err)
	}
	return pool
}

// allowedValues returns the values a column may hold according to its CHECK
// constraints or enum type. known=false means the column is unconstrained, so the
// literal cannot be verified.
func allowedValues(ctx context.Context, pool *pgxpool.Pool, table, col string) (defs []string, enum []string, err error) {
	rows, err := pool.Query(ctx, `
		SELECT pg_get_constraintdef(oid) FROM pg_constraint
		WHERE conrelid = to_regclass('public.' || $1) AND contype = 'c'
		  AND pg_get_constraintdef(oid) ~* ('\m' || $2 || '\M')`, table, col)
	if err != nil {
		return nil, nil, err
	}
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			rows.Close()
			return nil, nil, err
		}
		defs = append(defs, d)
	}
	rows.Close()

	erows, err := pool.Query(ctx, `
		SELECT e.enumlabel FROM information_schema.columns c
		JOIN pg_type t ON t.typname = c.udt_name
		JOIN pg_enum e ON e.enumtypid = t.oid
		WHERE c.table_schema='public' AND c.table_name=$1 AND c.column_name=$2`, table, col)
	if err != nil {
		return nil, nil, err
	}
	defer erows.Close()
	for erows.Next() {
		var l string
		if err := erows.Scan(&l); err != nil {
			return nil, nil, err
		}
		enum = append(enum, l)
	}
	return defs, enum, nil
}

func TestOverviewSpecs_PredicatesMatchTheRealSchema(t *testing.T) {
	pool := overviewLivePool(t)
	allowMissing := os.Getenv("OVERVIEW_GUARD_ALLOW_MISSING") == "1"
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	for _, s := range overviewSpecs {
		for name, q := range map[string]string{"volume": s.VolSQL, "attention": s.AttnSQL} {
			m := countSQL.FindStringSubmatch(q)
			if m == nil {
				continue // reported by TestOverviewSpecs_Structure
			}
			table := m[1]

			var n int64
			if err := pool.QueryRow(ctx, q).Scan(&n); err != nil {
				if allowMissing && strings.Contains(err.Error(), "42P01") {
					t.Logf("%s/%s: table %s absent on this database (allowed)", s.Key, name, table)
					continue
				}
				t.Errorf("%s/%s: query fails — it would render as \"—\" forever: %v\n  %s", s.Key, name, err, q)
				continue
			}

			for _, cl := range literalsIn(q) {
				defs, enum, err := allowedValues(ctx, pool, table, cl.col)
				if err != nil {
					t.Errorf("%s/%s: reading constraints for %s.%s: %v", s.Key, name, table, cl.col, err)
					continue
				}
				switch {
				case len(enum) > 0:
					ok := false
					for _, l := range enum {
						ok = ok || l == cl.lit
					}
					if !ok {
						t.Errorf("%s/%s: %s.%s = %q is not in enum %v — this queue can never be non-zero", s.Key, name, table, cl.col, cl.lit, enum)
					}
				case len(defs) > 0:
					ok := false
					for _, d := range defs {
						ok = ok || strings.Contains(d, "'"+cl.lit+"'")
					}
					if !ok {
						t.Errorf("%s/%s: %s.%s = %q is not allowed by its CHECK (%s) — this queue can never be non-zero", s.Key, name, table, cl.col, cl.lit, strings.Join(defs, " | "))
					}
				default:
					t.Logf("%s/%s: %s.%s has no CHECK/enum — %q is unverifiable", s.Key, name, table, cl.col, cl.lit)
				}
			}
		}
	}
}

// The wire format the dashboard reads: every registry row is served, a queue with
// no screen carries its note and an empty href, and one with a screen carries no note.
func TestAdminOverview_Handler_ServesTheRegistry(t *testing.T) {
	pool := overviewLivePool(t)
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/v1/admin/overview", nil)

	NewAdminOverviewHandler(pool).Overview(c)

	if w.Code != http.StatusOK {
		t.Fatalf("status %d: %s", w.Code, w.Body.String())
	}
	var body struct {
		Success bool `json:"success"`
		Modules []struct {
			Key       string `json:"key"`
			Attention struct {
				Value *int64 `json:"value"`
				Href  string `json:"href"`
				Note  string `json:"note"`
			} `json:"attention"`
		} `json:"modules"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !body.Success || len(body.Modules) != len(overviewSpecs) {
		t.Fatalf("want %d modules, got success=%v len=%d", len(overviewSpecs), body.Success, len(body.Modules))
	}
	for i, m := range body.Modules {
		spec := overviewSpecs[i]
		if m.Key != spec.Key {
			t.Fatalf("row %d: key %q, want %q (order must follow the registry)", i, m.Key, spec.Key)
		}
		if (m.Attention.Href == "") != (spec.AttnNote != "") || m.Attention.Note != spec.AttnNote {
			t.Errorf("%s: href=%q note=%q does not match the registry", m.Key, m.Attention.Href, m.Attention.Note)
		}
	}
}

// The trading fund's two Money rows, pinned individually because their whole point is that
// they answer DIFFERENT questions about the same singleton row: "is the fund closed?" and
// "is anything still watching it?". A deployment where the sentinel never started must light
// the second one, not the first — and must not look clean.
func TestOverviewSpecs_FundIntegrityIsRegistered(t *testing.T) {
	byKey := map[string]moduleSpec{}
	for _, s := range overviewSpecs {
		byKey[s.Key] = s
	}
	halt, ok := byKey["trading-fund-halt"]
	if !ok {
		t.Fatal("trading-fund-halt is missing — a fund closed by the sentinel would not reach Needs attention")
	}
	dark, ok := byKey["trading-sentinel"]
	if !ok {
		t.Fatal("trading-sentinel is missing — a stopped sentinel would report an all-clear forever")
	}
	for _, s := range []moduleSpec{halt, dark} {
		if s.Group != "Money" {
			t.Errorf("%s: group %q, want Money — this is member cash", s.Key, s.Group)
		}
		for name, q := range map[string]string{"volume": s.VolSQL, "attention": s.AttnSQL} {
			if !strings.Contains(q, "public.trading_fund_health") {
				t.Errorf("%s: %s SQL %q does not read the sentinel's durable verdict", s.Key, name, q)
			}
		}
	}
	// A halt is money-shaped: it is the platform refusing NEW member deposits.
	if halt.Severity != "critical" {
		t.Errorf("trading-fund-halt severity %q, want critical", halt.Severity)
	}
	// 'never_swept' must never be counted as a halt. Conflating them pages an operator about
	// corruption on a deployment that has simply not swept yet — and hides the real message,
	// which is "start the sentinel".
	if strings.Contains(halt.AttnSQL, "never_swept") {
		t.Errorf("trading-fund-halt counts an unrun sentinel as a halt:\n  %s", halt.AttnSQL)
	}
	// The staleness row must not fire where the module was never used, or every environment
	// with trading switched off carries a permanent warn tile.
	if !strings.Contains(dark.AttnSQL, "public.trading_fund_orders") {
		t.Errorf("trading-sentinel %q counts staleness with no evidence the fund has activity", dark.AttnSQL)
	}
	if !strings.Contains(dark.AttnSQL, "swept_at") {
		t.Errorf("trading-sentinel %q does not bound staleness by the last sweep", dark.AttnSQL)
	}
}

// The two fund rows, executed as written against the real migrated schema and the real
// singleton row. The registry's whole value is that THREE states are distinguishable from a
// count: clean, halted, and never-swept — and the counts must also notice a sentinel that
// stopped ticking, which no in-process check can see after the process that knew is gone.
//
// LIVE-DB (TEST_DATABASE_URL only). This drives public.trading_fund_health directly and
// restores the seed row; it does not run a wallet sweep, so it can live here rather than in
// the wallet suite that owns the shared fund projection.
func TestLiveDB_OverviewFundHealthPredicates(t *testing.T) {
	pool := overviewLivePool(t)
	byKey := map[string]moduleSpec{}
	for _, s := range overviewSpecs {
		byKey[s.Key] = s
	}
	halt, dark := byKey["trading-fund-halt"], byKey["trading-sentinel"]
	if halt.Key == "" || dark.Key == "" {
		t.Skip("reported by TestOverviewSpecs_FundIntegrityIsRegistered")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	if _, err := pool.Exec(ctx, `
		INSERT INTO public.trading_fund_health (id, state, swept_at, reason)
		VALUES (true, 'never_swept', '1970-01-01T00:00:00+00', 'the fund sentinel has not swept yet')
		ON CONFLICT (id) DO NOTHING`); err != nil {
		t.Fatalf("seed trading_fund_health (is the migration applied?): %v", err)
	}
	t.Cleanup(func() {
		cctx, cc := context.WithTimeout(context.Background(), 20*time.Second)
		defer cc()
		_, _ = pool.Exec(cctx, `
			UPDATE public.trading_fund_health
			   SET state='never_swept', swept_at='1970-01-01T00:00:00+00', reason='the fund sentinel has not swept yet',
			       unit_drift=0, aum_drift_kobo=0, mints_unbacked=0, unposted_obligations=0, orphan_legs=0,
			       orphan_kobo=0, snapshot_error=''
			 WHERE id=true`)
		_, _ = pool.Exec(cctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key = 'overview:ghost'`)
	})

	count := func(sql string) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, sql).Scan(&n); err != nil {
			t.Fatalf("registry query %q: %v", sql, err)
		}
		return n
	}
	// sweptSQL is a full expression, not a duration: the last shape silently turned
	// setRow("clean", 5) into now()-0 hours, which is how a staleness test can pass while
	// proving nothing. Call sites read as the instant the row claims.
	setRow := func(state, sweptSQL string) {
		t.Helper()
		if _, err := pool.Exec(ctx, `UPDATE public.trading_fund_health
			SET state=$1, swept_at=`+sweptSQL+`, reason=CASE WHEN $1='clean' THEN '' ELSE 'fund integrity: orphan legs=1' END
			WHERE id=true`, state); err != nil {
			t.Fatalf("set row state=%s swept=%s: %v", state, sweptSQL, err)
		}
	}
	const epoch = "'1970-01-01T00:00:00+00'"
	const fresh = "now()"
	stale := func(hours int) string { return fmt.Sprintf("now() - interval '%d hours'", hours) }
	// Each tile also carries a VOLUME query, and the console renders it as the module's status
	// line. 'never_swept' belongs in NEITHER: an un-started sentinel is not "open to deposits"
	// (the fund is open because nobody looked), and it is certainly not "the sentinel reported".
	vols := func(what string, wantHalt, wantSentinel int) {
		t.Helper()
		if n := count(halt.VolSQL); n != wantHalt {
			t.Errorf("%s: volume %q = %d, want %d", what, halt.Volume, n, wantHalt)
		}
		if n := count(dark.VolSQL); n != wantSentinel {
			t.Errorf("%s: volume %q = %d, want %d", what, dark.Volume, n, wantSentinel)
		}
	}
	withOrders := func(yes bool) {
		t.Helper()
		if yes {
			if _, err := pool.Exec(ctx, `
				INSERT INTO public.trading_fund_orders (user_id, kind, cash_kobo, units_delta, nav_per_unit_kobo, idempotency_key)
				VALUES (gen_random_uuid(), 'subscribe', 1000, 1000, 1000000, 'overview:ghost')
				ON CONFLICT (idempotency_key) DO NOTHING`); err != nil {
				t.Fatalf("seed order anchor: %v", err)
			}
			return
		}
		if _, err := pool.Exec(ctx, `DELETE FROM public.trading_fund_orders WHERE idempotency_key='overview:ghost'`); err != nil {
			t.Fatalf("clear order anchor: %v", err)
		}
	}

	// 1. Trading unused: nothing to halt, nobody to watch. The EXISTS anchor is what keeps a
	//    disabled module from carrying a permanent warn tile.
	withOrders(false)
	setRow("never_swept", epoch)
	if n := count(halt.AttnSQL); n != 0 {
		t.Errorf("halt count %d with no sweep at all — 'never looked' is not 'found drift'", n)
	}
	if n := count(dark.AttnSQL); n != 0 {
		t.Errorf("dark count %d on a fund with no orders — the tile would never clear", n)
	}
	vols("never swept, no orders", 0, 0)

	// 2. Members have money in the fund and the sentinel has never swept: the dark row fires
	//    and the halt row does not. This is the case a missing seed row would hide entirely
	//    (no row => count(*) = 0 => the dashboard reports all clear).
	withOrders(true)
	setRow("never_swept", epoch)
	if n := count(dark.AttnSQL); n != 1 {
		t.Errorf("dark count %d, want 1 — money is in the fund and nobody has scanned it", n)
	}
	if n := count(halt.AttnSQL); n != 0 {
		t.Errorf("halt count %d on an unrun sentinel, want 0", n)
	}
	vols("never swept, money in the fund", 0, 0)

	// 3. A halt: fresh swept_at, so exactly one tile lights. A halted fund is not open to
	//    deposits, but the sentinel HAS reported — that is what separates it from scenario 2.
	setRow("halted", fresh)
	if n, d := count(halt.AttnSQL), count(dark.AttnSQL); n != 1 || d != 0 {
		t.Errorf("halted fund reported halt=%d dark=%d, want 1/0", n, d)
	}
	vols("halted, fresh verdict", 0, 1)

	// 4. A dead ticker whose last word was "clean": the fund looks healthy by the only verdict
	//    on record, and that is precisely the lie the staleness row exists to catch.
	setRow("clean", stale(5))
	if n, d := count(halt.AttnSQL), count(dark.AttnSQL); n != 0 || d != 1 {
		t.Errorf("a sentinel that stopped 5h ago reported halt=%d dark=%d, want 0/1", n, d)
	}
	vols("stale clean verdict", 1, 1)

	// 5. A halt that ALSO went stale lights both tiles. They name different fixes — reconcile
	//    the money vs. restart the runner — so neither may shadow the other.
	setRow("halted", stale(5))
	if n, d := count(halt.AttnSQL), count(dark.AttnSQL); n != 1 || d != 1 {
		t.Errorf("a stale halt reported halt=%d dark=%d, want 1/1 — one incident must not hide the other", n, d)
	}
	vols("stale halt", 0, 1)

	// 6. A fresh clean sweep clears both.
	setRow("clean", fresh)
	if n, d := count(halt.AttnSQL), count(dark.AttnSQL); n != 0 || d != 0 {
		t.Errorf("a current clean verdict reported halt=%d dark=%d, want 0/0", n, d)
	}
	vols("clean, fresh verdict", 1, 1)

	// 7. The schema refuses the two ways this table could lie: an untriageable halt (no
	//    reason) and a state outside the vocabulary the rows count.
	if _, err := pool.Exec(ctx, `UPDATE public.trading_fund_health SET state='halted', reason='' WHERE id=true`); err == nil {
		t.Error("a halted row with no reason was accepted — the halt would reach the dashboard with nothing to triage")
	} else if !strings.Contains(err.Error(), "23514") && !strings.Contains(err.Error(), "violates check constraint") {
		t.Errorf("expected a CHECK violation, got %v", err)
	}
	if _, err := pool.Exec(ctx, `UPDATE public.trading_fund_health SET state='fine' WHERE id=true`); err == nil {
		t.Error("state='fine' was accepted — the registry counts a fixed vocabulary")
	}
	// A rejected write must not half-apply. If the statement left a trace, the CHECK guarded
	// the row rather than the column, and a real sweep failure could still corrupt the verdict.
	var after string
	if err := pool.QueryRow(ctx, `SELECT state FROM public.trading_fund_health WHERE id=true`).Scan(&after); err != nil {
		t.Fatalf("read back after the rejected writes: %v", err)
	}
	if after != "clean" {
		t.Errorf("row reads %q after two rejected updates, want the scenario-6 verdict clean", after)
	}
	setRow("clean", fresh)
}
