// Alias-request handlers for §7A custom invite doors (INVITE-001).
//
// A member can REQUEST a custom `/j/<alias>` door; nothing is live until an
// admin approves it. The member surface is GET/POST /api/finance/referral/
// invite/alias (the proxy alias GET/POST /api/v1/referral/invite/alias); the
// admin surface is GET /api/referral/admin/alias-requests and POST
// /api/referral/admin/alias-requests/review, gated by referral.alias.view /
// referral.alias.review (seeded in 20273200000001_invite_alias_rbac.sql).
//
// Money posture: NON-money. An alias is a second name for the SAME person —
// the web resolver redirects with the owner's canonical CODE, so attribution,
// per-code caps and the grace window keep keying on the code. Nothing here
// touches the ledger; the only numbers written are clicks (reviewer signal).
//
// Responses are BARE JSON (no {data} wrapper), matching the other referral
// handlers. Collisions are 409 with a machine-readable `reason` so the app can
// show one sentence instead of a stack trace.
package invite

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/go-common/timeutil"
)

// inviteAliasBaseURL is the deployed frontend-web origin that serves
// /j/<slug> (frontend-web/app/j/[slug]/route.ts). The mobile app resolves the
// same origin through EXPO_PUBLIC_* fallbacks to
// INVITE_WEB_ORIGIN in src/features/referral/constants/share.ts — keep the two
// in step. A member's shareable alias URL is built only while the request is
// APPROVED; before that the field is "" because there is genuinely nothing to
// open yet.
const inviteAliasBaseURL = "https://www.spotlightng.com/j/"

// aliasLiveStates is the status filter the admin queue accepts — the table's
// own CHECK set minus 'pending' handled by default.
var aliasQueueStates = map[string]bool{"pending": true, "approved": true, "rejected": true, "revoked": true}

// aliasRequestInput is the POST /invite/alias body. At least one platform with
// a handle is required (reviewer context: who is asking for this door);
// followers are optional claimed reach, context only.
type aliasRequestInput struct {
	Alias     string          `json:"alias"`
	Platforms []PlatformInput `json:"platforms"`
	Note      string          `json:"note"`
}

// aliasPayload is the reviewer-context JSON stored in
// referral_alias_requests.payload — shown verbatim in the queue, never parsed
// by anything that moves money.
type aliasPayload struct {
	Platforms []PlatformInput `json:"platforms"`
	Note      string          `json:"note,omitempty"`
}

// aliasStatusResponse is the member GET body. Empty strings mean "not set",
// not "unknown"; url is populated only while approved.
type aliasStatusResponse struct {
	Status      string  `json:"status"`
	Alias       string  `json:"alias"`
	URL         string  `json:"url"`
	Clicks      int     `json:"clicks"`
	ReasonCode  *string `json:"reason_code,omitempty"`
	Code        string  `json:"code"`
	SubmittedAt *string `json:"submitted_at,omitempty"`
	ReviewedAt  *string `json:"reviewed_at,omitempty"`
}

// aliasAdminRow is one queue row for GET /api/referral/admin/alias-requests.
type aliasAdminRow struct {
	ID         string          `json:"id"`
	UserID     string          `json:"user_id"`
	Alias      string          `json:"alias"`
	Status     string          `json:"status"`
	Payload    json.RawMessage `json:"payload"`
	Code       string          `json:"code"`
	Clicks     int             `json:"clicks"`
	ReasonCode *string         `json:"reason_code,omitempty"`
	ReviewedBy *string         `json:"reviewed_by,omitempty"`
	ReviewedAt *string         `json:"reviewed_at,omitempty"`
	CreatedAt  string          `json:"created_at"`
}

// reviewAliasInput is the POST .../review body: one decision per call.
type reviewAliasInput struct {
	ID         string `json:"id"`
	Decision   string `json:"decision"`
	ReasonCode string `json:"reason_code"`
}

// GetAlias handles GET /api/finance/referral/invite/alias — the caller's alias
// and its review state. Which row represents "my alias": an approved door wins
// (it is what visitors actually open), then a pending request, then the newest
// decided row as the most recent verdict.
func (h *Handler) GetAlias(c *gin.Context) {
	userID := ginutil.UserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthenticated"})
		return
	}
	ctx := c.Request.Context()
	const q = `
		SELECT alias, status, reason_code, clicks, created_at, reviewed_at
		FROM public.referral_alias_requests
		WHERE user_id = $1
		ORDER BY CASE status WHEN 'approved' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
		         created_at DESC
		LIMIT 1`
	var (
		alias, status string
		reasonCode    *string
		clicks        int
		createdAt     time.Time
		reviewedAt    *time.Time
	)
	err := h.db.QueryRow(ctx, q, userID).Scan(&alias, &status, &reasonCode, &clicks, &createdAt, &reviewedAt)
	resp := aliasStatusResponse{Status: "none", Code: h.canonicalCode(ctx, userID)}
	if errors.Is(err, pgx.ErrNoRows) {
		c.JSON(http.StatusOK, resp)
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	resp.Status = status
	resp.Alias = alias
	resp.Clicks = clicks
	resp.ReasonCode = reasonCode
	resp.SubmittedAt = ptrStr(timeutil.RFC3339(createdAt))
	if reviewedAt != nil {
		resp.ReviewedAt = ptrStr(timeutil.RFC3339(*reviewedAt))
	}
	if status == "approved" {
		resp.URL = inviteAliasBaseURL + alias
	}
	c.JSON(http.StatusOK, resp)
}

// RequestAlias handles POST /api/finance/referral/invite/alias — file a
// request for a custom alias. Validation order: normalise + shape-check the
// alias, validate the platform context, THEN open the transaction that checks
// the one-open-request rule and the namespace. 202, not 201: nothing the
// caller can open exists until an admin approves.
func (h *Handler) RequestAlias(c *gin.Context) {
	userID := ginutil.UserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthenticated"})
		return
	}
	var in aliasRequestInput
	if err := c.ShouldBindJSON(&in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body", "reason": "invalid_body"})
		return
	}
	alias := NormalizeAliasRequest(in.Alias)
	if alias == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "alias must be 3-30 chars of a-z, 0-9 or hyphen", "reason": "alias_invalid"})
		return
	}
	if code := ValidatePlatforms(in.Platforms); code != "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "platform context invalid", "reason": code})
		return
	}
	payload, err := json.Marshal(buildAliasPayload(in))
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}

	ctx := c.Request.Context()
	tx, err := h.db.Begin(ctx)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// One OPEN request per member: resubmitting while pending is a queue flood.
	const openQ = `SELECT 1 FROM public.referral_alias_requests WHERE user_id = $1 AND status = 'pending' LIMIT 1`
	var openRow string
	if err := tx.QueryRow(ctx, openQ, userID).Scan(&openRow); err == nil {
		c.JSON(http.StatusConflict, gin.H{"error": "you already have a request awaiting review", "reason": "request_open"})
		return
	} else if !errors.Is(err, pgx.ErrNoRows) {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}

	// Namespace scan: a /j/<slug> resolves from FOUR places, so a requested
	// alias colliding with any of them would either shadow a real code or 404
	// forever. Codes fold UPPER (mixed-case legacy rows, REF-008); the caller's
	// own approved alias is excluded so re-aliasing never 409s on itself.
	const clashQ = `
		SELECT EXISTS(SELECT 1 FROM public.referral_links        WHERE UPPER(code) = UPPER($2))
		    OR EXISTS(SELECT 1 FROM public.finance_referral_codes WHERE UPPER(code) = UPPER($2))
		    OR EXISTS(SELECT 1 FROM public.platform_users         WHERE referral_code IS NOT NULL AND UPPER(referral_code) = UPPER($2))
		    OR EXISTS(SELECT 1 FROM public.referral_alias_requests WHERE status = 'approved' AND alias = $2 AND user_id <> $1)`
	var clash bool
	if err := tx.QueryRow(ctx, clashQ, userID, alias).Scan(&clash); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	if clash {
		c.JSON(http.StatusConflict, gin.H{"error": "that link name is already taken", "reason": "alias_taken"})
		return
	}

	const insQ = `
		INSERT INTO public.referral_alias_requests (user_id, alias, payload)
		VALUES ($1, $2, $3)
		RETURNING created_at`
	var createdAt time.Time
	if err := tx.QueryRow(ctx, insQ, userID, alias, payload).Scan(&createdAt); err != nil {
		if isUniqueViolation(err) {
			// Lost the race against the caller's own second tab: the pending
			// partial unique is the only constraint an INSERT of a pending row
			// can violate.
			c.JSON(http.StatusConflict, gin.H{"error": "you already have a request awaiting review", "reason": "request_open"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	if err := tx.Commit(ctx); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	c.JSON(http.StatusAccepted, aliasStatusResponse{
		Status:      "pending",
		Alias:       alias,
		URL:         "",
		Code:        h.canonicalCode(ctx, userID),
		SubmittedAt: ptrStr(timeutil.RFC3339(createdAt)),
	})
}

// ListAliasRequests handles GET /api/referral/admin/alias-requests — the
// review queue, oldest-first (FIFO: the request that has waited longest is the
// one a reviewer owes an answer), capped at 200 rows like the reassignments
// list. `status` filters (default pending); `alias` is a substring probe.
func (h *Handler) ListAliasRequests(c *gin.Context) {
	status := strings.ToLower(strings.TrimSpace(c.Query("status")))
	if status == "" {
		status = "pending"
	}
	if !aliasQueueStates[status] {
		c.JSON(http.StatusBadRequest, gin.H{"error": "unknown status filter", "reason": "invalid_status"})
		return
	}
	ctx := c.Request.Context()
	const q = `
		SELECT r.id, r.user_id, r.alias, r.status, r.payload, r.clicks,
		       r.reason_code, r.reviewed_by, r.reviewed_at, r.created_at,
		       COALESCE(rl.code, frc.code, pu.referral_code, '') AS code
		FROM public.referral_alias_requests r
		LEFT JOIN LATERAL (
			SELECT code FROM public.referral_links
			WHERE referrer_id = r.user_id ORDER BY created_at DESC LIMIT 1
		) rl ON true
		LEFT JOIN LATERAL (
			SELECT code FROM public.finance_referral_codes
			WHERE user_id = r.user_id ORDER BY created_at DESC LIMIT 1
		) frc ON true
		LEFT JOIN LATERAL (
			SELECT referral_code AS code FROM public.platform_users WHERE id = r.user_id
		) pu ON true
		WHERE r.status = $1
		ORDER BY r.created_at ASC
		LIMIT 200`
	rows, err := h.db.Query(ctx, q, status)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	defer rows.Close()

	out := make([]aliasAdminRow, 0)
	for rows.Next() {
		var (
			r          aliasAdminRow
			payload    []byte
			reasonCode *string
			reviewedBy *string
			reviewedAt *time.Time
			createdAt  time.Time
		)
		if err := rows.Scan(&r.ID, &r.UserID, &r.Alias, &r.Status, &payload, &r.Clicks,
			&reasonCode, &reviewedBy, &reviewedAt, &createdAt, &r.Code); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
			return
		}
		r.Payload = json.RawMessage(payload)
		r.ReasonCode = reasonCode
		r.ReviewedBy = reviewedBy
		if reviewedAt != nil {
			r.ReviewedAt = ptrStr(timeutil.RFC3339(*reviewedAt))
		}
		r.CreatedAt = timeutil.RFC3339(createdAt)
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	c.JSON(http.StatusOK, out)
}

// ReviewAliasRequest handles POST /api/referral/admin/alias-requests/review —
// approve, reject, or revoke. One decision per call, applied in one
// transaction; a second admin's click on an already-decided row is 409
// wrong_state, never a silent re-decision of history.
func (h *Handler) ReviewAliasRequest(c *gin.Context) {
	adminID := ginutil.UserID(c)
	if adminID == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthenticated"})
		return
	}
	var in reviewAliasInput
	if err := c.ShouldBindJSON(&in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid body", "reason": "invalid_body"})
		return
	}
	requestID, err := uuid.Parse(strings.TrimSpace(in.ID))
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "id must be a request id", "reason": "invalid_id"})
		return
	}
	decision := strings.ToLower(strings.TrimSpace(in.Decision))
	if decision != "approve" && decision != "reject" && decision != "revoke" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "decision must be approve, reject or revoke", "reason": "invalid_decision"})
		return
	}
	reasonCode := strings.TrimSpace(in.ReasonCode)

	ctx := c.Request.Context()
	tx, err := h.db.Begin(ctx)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	// FOR UPDATE: two admins approving different requests for one alias string
	// serialize here; the loser sees the winner's row and fails the namespace
	// scan instead of committing two live doors.
	const lockQ = `SELECT user_id, alias, status FROM public.referral_alias_requests WHERE id = $1 FOR UPDATE`
	var ownerID, alias, status string
	err = tx.QueryRow(ctx, lockQ, requestID).Scan(&ownerID, &alias, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		c.JSON(http.StatusNotFound, gin.H{"error": "no such request", "reason": "not_found"})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}

	switch decision {
	case "approve":
		if status != "pending" {
			c.JSON(http.StatusConflict, gin.H{"error": "request was already decided", "reason": "wrong_state"})
			return
		}
		// Re-run the FULL collision check at decision time: a code for this
		// string may have been minted since the request was filed, and another
		// member's request may have been approved meanwhile. The caller's own
		// approved alias is excluded — approving retires it in the same tx.
		const clashQ = `
			SELECT EXISTS(SELECT 1 FROM public.referral_links        WHERE UPPER(code) = UPPER($2))
			    OR EXISTS(SELECT 1 FROM public.finance_referral_codes WHERE UPPER(code) = UPPER($2))
			    OR EXISTS(SELECT 1 FROM public.platform_users         WHERE referral_code IS NOT NULL AND UPPER(referral_code) = UPPER($2))
			    OR EXISTS(SELECT 1 FROM public.referral_alias_requests WHERE status = 'approved' AND alias = $2 AND user_id <> $1)`
		var clash bool
		if err := tx.QueryRow(ctx, clashQ, ownerID, alias).Scan(&clash); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
			return
		}
		if clash {
			c.JSON(http.StatusConflict, gin.H{"error": "that link name is already taken", "reason": "alias_taken"})
			return
		}
		// One live door per person: retire whatever approved alias the member
		// already holds. reviewed_by stays untouched — replacing a door is not
		// a new verdict on the old one.
		const retireQ = `
			UPDATE public.referral_alias_requests
			   SET status = 'revoked', updated_at = now()
			 WHERE user_id = $1 AND status = 'approved'`
		if _, err := tx.Exec(ctx, retireQ, ownerID); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
			return
		}
		status = "approved"
		reasonCode = ""
	case "reject":
		if status != "pending" {
			c.JSON(http.StatusConflict, gin.H{"error": "request was already decided", "reason": "wrong_state"})
			return
		}
		status = "rejected"
	case "revoke":
		if status != "approved" {
			c.JSON(http.StatusConflict, gin.H{"error": "only an approved alias can be revoked", "reason": "wrong_state"})
			return
		}
		status = "revoked"
	}

	const decideQ = `
		UPDATE public.referral_alias_requests
		   SET status = $2, reason_code = NULLIF($3, ''), reviewed_by = $4, reviewed_at = now(), updated_at = now()
		 WHERE id = $1
		RETURNING reviewed_at`
	var reviewedAt time.Time
	if err := tx.QueryRow(ctx, decideQ, requestID, status, reasonCode, adminID).Scan(&reviewedAt); err != nil {
		if isUniqueViolation(err) {
			// Two admins approved two requests for the same alias in the same
			// instant; the partial unique made the second commit fail. The row
			// stays pending — the reviewer retries and gets alias_taken.
			c.JSON(http.StatusConflict, gin.H{"error": "that link name is already taken", "reason": "alias_taken"})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	if err := tx.Commit(ctx); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	resp := gin.H{
		"id":          requestID.String(),
		"user_id":     ownerID,
		"alias":       alias,
		"status":      status,
		"reviewed_at": timeutil.RFC3339(reviewedAt),
	}
	if reasonCode != "" {
		resp["reason_code"] = reasonCode
	}
	c.JSON(http.StatusOK, resp)
}

// canonicalCode resolves the member's own referral code the way the money path
// does — referral_links first (the canonical generator), then the legacy
// finance_referral_codes seed — so the member GET and the admin queue can show
// WHAT the alias points at. "" means no code exists yet.
func (h *Handler) canonicalCode(ctx context.Context, userID string) string {
	var code string
	if err := h.db.QueryRow(ctx,
		`SELECT code FROM public.referral_links WHERE referrer_id = $1 ORDER BY created_at DESC LIMIT 1`,
		userID).Scan(&code); err == nil {
		return code
	}
	if err := h.db.QueryRow(ctx,
		`SELECT code FROM public.finance_referral_codes WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
		userID).Scan(&code); err == nil {
		return code
	}
	return ""
}

// buildAliasPayload normalises the reviewer context before it is stored:
// platform names fold lowercase, handles lose padding, the note is dropped
// when empty. Stored verbatim afterwards — the queue shows what was submitted.
func buildAliasPayload(in aliasRequestInput) aliasPayload {
	out := aliasPayload{Platforms: make([]PlatformInput, 0, len(in.Platforms))}
	for _, p := range in.Platforms {
		entry := PlatformInput{
			Platform:  strings.ToLower(strings.TrimSpace(p.Platform)),
			Handle:    strings.TrimSpace(p.Handle),
			Followers: p.Followers,
		}
		out.Platforms = append(out.Platforms, entry)
	}
	out.Note = strings.TrimSpace(in.Note)
	return out
}

// isUniqueViolation reports a Postgres unique-constraint failure (23505) —
// the partial unique indexes are the tie-breaker whenever two writers race.
func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

func ptrStr(s string) *string { return &s }
