package invite

// Live-DB regression coverage for the §7A alias-request lifecycle (INVITE-001):
// file → pending → approve → live door on the owner's canonical code, with the
// collision scan and the one-open-request rule holding at the DATABASE level
// (the partial unique indexes are the tie-breaker; the handlers only prepare
// the way). SKIPPED whenever TEST_DATABASE_URL is unset — the same convention
// as internal/referral/attribution/resolve_code_live_test.go. Point it at a
// disposable, migrated Postgres (local Supabase):
//	TEST_DATABASE_URL='postgresql://postgres:postgres@127.0.0.1:54322/postgres' \
//	  go test ./internal/referral/invite/... -v
//
// Handlers are invoked directly with a gin test context carrying user_id —
// the same key ginutil.UserID reads — so the test exercises the SQL paths, not
// the auth middleware (which has its own suites).

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	financeledger "spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/referrals"
	"spotlight/backend/internal/testsupport"
)

func liveInvitePool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL not set — skipping live-DB invite-alias test")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	if err := pool.Ping(context.Background()); err != nil {
		t.Fatalf("ping: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func mustInviteExec(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("exec %q: %v", sql, err)
	}
}

func seedInviteUser(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	uid := uuid.NewString()
	mustInviteExec(t, pool, `INSERT INTO auth.users (id, email) VALUES ($1,$2)`,
		uid, "invite-"+uid+"@test.local")
	testsupport.CleanupUser(t, pool, uid)
	return uid
}

// callAlias runs one handler call with a member/admin identity and returns the
// recorder. user_id may be "" for an unauthenticated probe.
func callAlias(handler gin.HandlerFunc, method string, body any, userID string) *httptest.ResponseRecorder {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	var rdr *bytes.Reader
	if body != nil {
		raw, _ := json.Marshal(body)
		rdr = bytes.NewReader(raw)
	} else {
		rdr = bytes.NewReader(nil)
	}
	c.Request = httptest.NewRequest(method, "/x", rdr)
	c.Request.Header.Set("Content-Type", "application/json")
	if userID != "" {
		c.Set("user_id", userID)
	}
	handler(c)
	return w
}

func decodeBody(t *testing.T, w *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode %d: %v — body %q", w.Code, err, w.Body.String())
	}
	return out
}

func fileRequest(t *testing.T, h *Handler, uid, alias string, platforms []PlatformInput) *httptest.ResponseRecorder {
	t.Helper()
	return callAlias(h.RequestAlias, "POST", aliasRequestInput{Alias: alias, Platforms: platforms}, uid)
}

func onePlatform(p, handle string) []PlatformInput {
	return []PlatformInput{{Platform: p, Handle: handle}}
}

func TestAliasRequestLifecycle_LiveDB(t *testing.T) {
	pool := liveInvitePool(t)
	h := NewHandler(pool)
	uid := seedInviteUser(t, pool)
	other := seedInviteUser(t, pool)
	admin := seedInviteUser(t, pool)

	// A real code exists in the namespace before anyone asks for an alias —
	// minted through the Direct Referral Rewards engine, exactly like production.
	fin := financeledger.NewService(financeledger.NewRepository(pool), nil)
	rewardSvc := referrals.NewRewardService(pool, fin)
	link, err := rewardSvc.GetOrCreateLink(context.Background(), other)
	if err != nil {
		t.Fatalf("GetOrCreateLink: %v", err)
	}
	if link.Code == "" {
		t.Fatal("test setup invalid: minted code is empty")
	}

	// 1. No request yet → status none, no URL, empty code (no code minted for uid).
	rec := callAlias(h.GetAlias, "GET", nil, uid)
	if rec.Code != 200 {
		t.Fatalf("GET before request: %d", rec.Code)
	}
	if got := decodeBody(t, rec)["status"]; got != "none" {
		t.Fatalf("GET before request status = %v, want none", got)
	}

	// 2. Shape failure → 400, nothing stored.
	if rec := fileRequest(t, h, uid, "chidi.lagos", onePlatform("instagram", "chidi")); rec.Code != 400 {
		t.Fatalf("POST malformed alias: %d, want 400", rec.Code)
	}

	// 3. No platform context → 400 platform_required (the reviewer needs to see
	//    who is asking; that rule lives server-side, not in the client).
	if rec := fileRequest(t, h, uid, "chidi-lagos", nil); rec.Code != 400 {
		t.Fatalf("POST without platforms: %d, want 400", rec.Code)
	} else if got := decodeBody(t, rec)["reason"]; got != "platform_required" {
		t.Fatalf("POST without platforms reason = %v", got)
	}

	// 4. A collision with an existing CODE → 409 alias_taken, even though the
	//    alias text is well-shaped (folded match: codes are upper, alias lower).
	if rec := fileRequest(t, h, uid, strings.ToLower(link.Code), onePlatform("x", "chidi")); rec.Code != 409 {
		t.Fatalf("POST colliding with code %s: %d, want 409", link.Code, rec.Code)
	} else if got := decodeBody(t, rec)["reason"]; got != "alias_taken" {
		t.Fatalf("collision reason = %v, want alias_taken", got)
	}

	// 5. The clean path: pending, 202, no URL yet — nothing to open until an
	//    admin approves.
	rec = fileRequest(t, h, uid, "  Chidi_Lagos  ", onePlatform("instagram", "chidi.eats"))
	if rec.Code != 202 {
		t.Fatalf("POST valid request: %d, want 202 — body %s", rec.Code, rec.Body.String())
	}
	body := decodeBody(t, rec)
	if body["status"] != "pending" || body["alias"] != "chidi-lagos" || body["url"] != "" {
		t.Fatalf("POST body = %v, want pending/chidi-lagos/empty url", body)
	}

	// 6. One OPEN request per member: a second filing is 409 request_open.
	if rec := fileRequest(t, h, uid, "another-door", onePlatform("youtube", "chidi")); rec.Code != 409 {
		t.Fatalf("POST second pending: %d, want 409", rec.Code)
	} else if got := decodeBody(t, rec)["reason"]; got != "request_open" {
		t.Fatalf("second pending reason = %v, want request_open", got)
	}

	// 7. Member GET shows the pending request.
	rec = callAlias(h.GetAlias, "GET", nil, uid)
	if got := decodeBody(t, rec); got["status"] != "pending" || got["alias"] != "chidi-lagos" || got["url"] != "" {
		t.Fatalf("GET pending = %v", got)
	}

	// 8. Approve → 200 approved; the door goes live with a URL on the web origin.
	reqID := pendingRequestID(t, pool, uid)
	rec = callAlias(h.ReviewAliasRequest, "POST", reviewAliasInput{ID: reqID, Decision: "approve"}, admin)
	if rec.Code != 200 {
		t.Fatalf("approve: %d — body %s", rec.Code, rec.Body.String())
	}
	rec = callAlias(h.GetAlias, "GET", nil, uid)
	if got := decodeBody(t, rec); got["status"] != "approved" || got["url"] != inviteAliasBaseURL+"chidi-lagos" {
		t.Fatalf("GET approved = %v, want url %s", got, inviteAliasBaseURL+"chidi-lagos")
	}

	// 9. A second admin clicking approve on the decided row is 409 wrong_state,
	//    never a silent re-decision of history.
	rec = callAlias(h.ReviewAliasRequest, "POST", reviewAliasInput{ID: reqID, Decision: "approve"}, admin)
	if rec.Code != 409 {
		t.Fatalf("re-approve: %d, want 409", rec.Code)
	} else if got := decodeBody(t, rec)["reason"]; got != "wrong_state" {
		t.Fatalf("re-approve reason = %v, want wrong_state", got)
	}

	// 10. One live door per person: an approved member may file a new request,
	//     and approving the new door retires the old one to revoked.
	rec = fileRequest(t, h, uid, "chidi-abroad", onePlatform("facebook", "chidi.eats"))
	if rec.Code != 202 {
		t.Fatalf("POST second request while approved: %d — body %s", rec.Code, rec.Body.String())
	}
	secondID := pendingRequestID(t, pool, uid)
	rec = callAlias(h.ReviewAliasRequest, "POST", reviewAliasInput{ID: secondID, Decision: "approve"}, admin)
	if rec.Code != 200 {
		t.Fatalf("approve second door: %d — body %s", rec.Code, rec.Body.String())
	}
	var oldStatus, newStatus string
	mustInviteExec2(t, pool,
		`SELECT (SELECT status FROM public.referral_alias_requests WHERE id=$1),
		        (SELECT status FROM public.referral_alias_requests WHERE id=$2)`,
		[]any{reqID, secondID}, &oldStatus, &newStatus)
	if oldStatus != "revoked" || newStatus != "approved" {
		t.Fatalf("retire-on-approve: old=%s new=%s, want revoked/approved", oldStatus, newStatus)
	}

	// 11. Revoke the live door → 200 revoked; the visitor then gets the referral
	//     landing instead of an attributed signup, and revoking again is wrong_state.
	rec = callAlias(h.ReviewAliasRequest, "POST", reviewAliasInput{ID: secondID, Decision: "revoke", ReasonCode: "impersonation_report"}, admin)
	if rec.Code != 200 {
		t.Fatalf("revoke: %d — body %s", rec.Code, rec.Body.String())
	}
	rec = callAlias(h.ReviewAliasRequest, "POST", reviewAliasInput{ID: secondID, Decision: "revoke"}, admin)
	if rec.Code != 409 {
		t.Fatalf("re-revoke: %d, want 409", rec.Code)
	}
}

func TestAliasQueueList_LiveDB(t *testing.T) {
	pool := liveInvitePool(t)
	h := NewHandler(pool)
	uid := seedInviteUser(t, pool)
	other := seedInviteUser(t, pool)

	if rec := fileRequest(t, h, uid, "queue-first", onePlatform("x", "chidi")); rec.Code != 202 {
		t.Fatalf("seed pending #1: %d", rec.Code)
	}
	if rec := fileRequest(t, h, other, "queue-second", onePlatform("snapchat", "chidi")); rec.Code != 202 {
		t.Fatalf("seed pending #2: %d", rec.Code)
	}

	// Default filter is pending, FIFO order (the request that has waited longest
	// is the one a reviewer owes an answer). Each row carries the reviewer
	// context payload and the requester's canonical code (empty here — neither
	// member has minted a code; the queue still renders).
	rec := callAlias(h.ListAliasRequests, "GET", nil, "")
	if rec.Code != 200 {
		t.Fatalf("list: %d — body %s", rec.Code, rec.Body.String())
	}
	var rows []map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
		t.Fatalf("list body: %v — %s", err, rec.Body.String())
	}
	var mine, theirs map[string]any
	for _, r := range rows {
		if r["alias"] == "queue-first" {
			mine = r
		}
		if r["alias"] == "queue-second" {
			theirs = r
		}
	}
	if mine == nil || theirs == nil {
		t.Fatalf("queue missing seeded rows: %v", rows)
	}
	if mine["created_at"].(string) > theirs["created_at"].(string) {
		t.Fatalf("queue order not FIFO: first=%v second=%v", mine["created_at"], theirs["created_at"])
	}
	if _, ok := mine["payload"].(map[string]any); !ok {
		t.Fatalf("queue row payload missing: %v", mine)
	}

	// An unknown status filter is a 400, not an empty list.
	rec = callAlias(h.ListAliasRequests, "GET?status=someday", nil, "")
	if rec.Code != 400 {
		t.Fatalf("list bad filter: %d, want 400", rec.Code)
	}
}

func pendingRequestID(t *testing.T, pool *pgxpool.Pool, uid string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.referral_alias_requests WHERE user_id=$1 AND status='pending' ORDER BY created_at DESC LIMIT 1`,
		uid).Scan(&id); err != nil {
		t.Fatalf("pendingRequestID: %v", err)
	}
	return id
}

func mustInviteExec2(t *testing.T, pool *pgxpool.Pool, sql string, args []any, dest ...any) {
	t.Helper()
	if err := pool.QueryRow(context.Background(), sql, args...).Scan(dest...); err != nil {
		t.Fatalf("query %q: %v", sql, err)
	}
}
