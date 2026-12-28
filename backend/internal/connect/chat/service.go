package connectchat

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/calls"
	connectsafety "spotlight/backend/internal/connect/safety"
	connecttrust "spotlight/backend/internal/connect/trust"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Service owns the chat state machine. The single hard rule it enforces:
// a message can only be sent/read inside a conversation backed by a MUTUAL,
// ACTIVE match where the caller is a participant — checked server-side here AND
// re-asserted by the connect_messages RLS insert policy as a DB backstop.
// thresholdLoader is the safety-config dependency SendMessage relies on. It is an
// interface (satisfied by *connecttrust.ConfigReader) so a load FAILURE can be
// exercised in a unit test to prove the fail-closed path (TS-013).
type thresholdLoader interface {
	Load(ctx context.Context) (connecttrust.Thresholds, error)
}

type Service struct {
	db       *pgxpool.Pool
	cfg      thresholdLoader
	shield   *connecttrust.ShieldStore
	safety   *connectsafety.Service
	callRail *calls.Service
}

// NewService wires chat over the pool, the trust config reader + scam-shield,
// and the Phase-0 safety service (audit/case backbone).
func NewService(db *pgxpool.Pool, cfg *connecttrust.ConfigReader, shield *connecttrust.ShieldStore, safety *connectsafety.Service) *Service {
	return &Service{db: db, cfg: cfg, shield: shield, safety: safety}
}

// participantMatch is the result of the authoritative match check.
type participantMatch struct {
	convID    string
	matchID   string
	otherUser string
	state     string
}

// resolveConversation returns the conversation for a match ONLY if the caller is
// a participant of an active mutual match and no block exists. It lazily creates
// the conversation row the first time a matched pair opens chat. This is the
// server-side enforcement of "chat only after match".
// Sibling-owned schema (verified against 20260702000000_connect_phase1_core.sql):
//
//	connect_matches(id, profile_a, profile_b, status, ...)   profile_* → connect_profiles.id
//	connect_profiles(id, user_id UNIQUE → auth.users)
//
// So an auth user_id maps to a participant by joining through connect_profiles.
// `status='matched'` means mutual. Queried defensively — a missing/renamed column
// errors loudly rather than leaking access.
func (s *Service) resolveConversationByMatch(ctx context.Context, q querier, matchID, userID string) (*participantMatch, error) {
	// me_uid / other_uid are the auth user ids of the two participants.
	const matchQ = `SELECT m.id, m.status, pme.user_id, poth.user_id
		FROM connect_matches m
		JOIN connect_profiles pme  ON pme.id IN (m.profile_a, m.profile_b) AND pme.user_id = $2::uuid
		JOIN connect_profiles poth ON poth.id IN (m.profile_a, m.profile_b) AND poth.id <> pme.id
		WHERE m.id = $1::uuid`
	var id, status, me, other string
	if err := q.QueryRow(ctx, matchQ, matchID, userID).Scan(&id, &status, &me, &other); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNoMatch // not found OR caller is not a participant
		}
		return nil, fmt.Errorf("connect: load match: %w", err)
	}
	if status != "matched" {
		return nil, ErrNoMatch
	}
	if blocked, err := s.blockExists(ctx, q, me, other); err != nil {
		return nil, err
	} else if blocked {
		return nil, ErrBlocked
	}
	pm := &participantMatch{matchID: id, otherUser: other, state: StateOpen}

	// Ensure a conversation row exists for this match (idempotent on match_id UNIQUE).
	const upsert = `INSERT INTO connect_conversations (match_id) VALUES ($1::uuid)
		ON CONFLICT (match_id) DO UPDATE SET match_id = EXCLUDED.match_id
		RETURNING id, safety_state`
	if err := q.QueryRow(ctx, upsert, matchID).Scan(&pm.convID, &pm.state); err != nil {
		return nil, fmt.Errorf("connect: ensure conversation: %w", err)
	}
	return pm, nil
}

// resolveConversationByID loads a conversation and authorizes the caller as a
// participant of its (mutual, active) match. Used by list/send when the client
// holds a conversation id.
func (s *Service) resolveConversationByID(ctx context.Context, q querier, convID, userID string) (*participantMatch, error) {
	const cq = `SELECT c.id, c.match_id, c.safety_state, m.status, pme.user_id, poth.user_id
		FROM connect_conversations c
		JOIN connect_matches m     ON m.id = c.match_id
		JOIN connect_profiles pme  ON pme.id IN (m.profile_a, m.profile_b) AND pme.user_id = $2::uuid
		JOIN connect_profiles poth ON poth.id IN (m.profile_a, m.profile_b) AND poth.id <> pme.id
		WHERE c.id = $1::uuid`
	var pm participantMatch
	var status, me, other string
	if err := q.QueryRow(ctx, cq, convID, userID).Scan(&pm.convID, &pm.matchID, &pm.state, &status, &me, &other); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNoMatch // not found OR caller is not a participant
		}
		return nil, fmt.Errorf("connect: load conversation: %w", err)
	}
	if status != "matched" {
		return nil, ErrNoMatch
	}
	if blocked, err := s.blockExists(ctx, q, me, other); err != nil {
		return nil, err
	} else if blocked {
		return nil, ErrBlocked
	}
	pm.otherUser = other
	return &pm, nil
}

func (s *Service) blockExists(ctx context.Context, q querier, a, b string) (bool, error) {
	const bq = `SELECT EXISTS (SELECT 1 FROM connect_blocks
		WHERE (blocker_id = $1::uuid AND blocked_id = $2::uuid)
		   OR (blocker_id = $2::uuid AND blocked_id = $1::uuid))`
	var exists bool
	if err := q.QueryRow(ctx, bq, a, b).Scan(&exists); err != nil {
		return false, fmt.Errorf("connect: block check: %w", err)
	}
	return exists, nil
}

// anyRestricted reports whether ANY of the accounts is under an active
// suspension or ban (TS-009 / EC-005: a severed account loses every contact path).
// It is one query shared by the message path and the call path — the bug this
// helper exists to prevent is two callers disagreeing about what "severed" covers.
func (s *Service) anyRestricted(ctx context.Context, q querier, userIDs ...string) (bool, error) {
	const restrictQ = `SELECT EXISTS(SELECT 1 FROM connect_account_restrictions r
		WHERE r.user_id = ANY($1::uuid[]) AND r.active
		  AND (r.expires_at IS NULL OR r.expires_at > now()))`
	var restricted bool
	if err := q.QueryRow(ctx, restrictQ, userIDs).Scan(&restricted); err != nil {
		return false, fmt.Errorf("connect: restriction check: %w", err)
	}
	return restricted, nil
}

// OpenConversation returns (creating if needed) the conversation for a match,
// enforcing the mutual-match rule. Exposed so the client can fetch a conv id.
func (s *Service) OpenConversation(ctx context.Context, matchID, userID string) (string, string, error) {
	pm, err := s.resolveConversationByMatch(ctx, s.db, matchID, userID)
	if err != nil {
		return "", "", err
	}
	return pm.convID, pm.state, nil
}

// ListMessages returns messages for a conversation the caller participates in.
func (s *Service) ListMessages(ctx context.Context, convID, userID string, limit int) ([]Message, error) {
	if _, err := s.resolveConversationByID(ctx, s.db, convID, userID); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	const q = `SELECT id, conversation_id, sender_id, body, kind, flagged, reason_codes, created_at
		FROM connect_messages WHERE conversation_id = $1::uuid ORDER BY created_at ASC LIMIT $2`
	rows, err := s.db.Query(ctx, q, convID, limit)
	if err != nil {
		return nil, fmt.Errorf("connect: list messages: %w", err)
	}
	defer rows.Close()
	var out []Message
	for rows.Next() {
		var m Message
		if err := rows.Scan(&m.ID, &m.ConversationID, &m.SenderID, &m.Body, &m.Kind,
			&m.Flagged, &m.ReasonCodes, &m.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// SendMessage is the guarded write path. It (1) authorizes the caller as a
// participant of an active mutual match, (2) rejects closed/restricted
// conversations, (3) runs the inline safety detection, (4) persists the message
// (flagged or not), (5) records a scam-shield flag + routes the conversation to
// moderation when flagged. Steps 1-4 are transactional; the shield step opens a
// case via its own tx so a flag is never lost.
func (s *Service) SendMessage(ctx context.Context, convID, userID string, req SendMessageRequest) (*SendResult, error) {
	kind := req.Kind
	if kind == "" {
		kind = "text"
	}
	if !ValidMessageKind(kind) {
		return nil, fmt.Errorf("connect: invalid message kind %q", kind)
	}

	// TS-013 / invariant 12: safety paths fail CLOSED. Missing config rows are a
	// legitimate "no terms configured" state (empty lists, nil error) and may pass;
	// but a genuine load ERROR means we cannot certify the message is safe, so we
	// refuse to deliver it unscanned rather than failing open.
	thresholds, err := s.cfg.Load(ctx)
	if err != nil {
		return nil, ErrSafetyUnavailable
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("connect: begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	pm, err := s.resolveConversationByID(ctx, tx, convID, userID)
	if err != nil {
		return nil, err
	}
	if pm.state != StateOpen {
		return nil, ErrConversationClosed
	}

	// TS-009 / EC-005 / invariant 6: a suspended/banned user's access is severed
	// everywhere — so the conversation is dead if EITHER participant is restricted
	// (the banned sender can't message, and a partner can't message the banned
	// recipient). Checked fail-closed inside the send tx so moderation cuts contact
	// immediately mid-conversation.
	var restricted bool
	if restricted, err = s.anyRestricted(ctx, tx, userID, pm.otherUser); err != nil {
		return nil, err
	}
	if restricted {
		// The cut is immediate, and it covers the room: a severed account must not
		// keep talking on the SFU just because the message never got delivered.
		s.CloseCall(ctx, pm.convID)
		return nil, ErrRestricted
	}

	// Inline safety hook (deterministic, no PII logged).
	det := connecttrust.Scan(req.Body, thresholds)

	// connect_messages.reason_codes is NOT NULL DEFAULT '{}'. Scan returns a nil
	// slice for an unflagged message, and a nil []string encodes as SQL NULL —
	// which would violate the NOT NULL constraint on EVERY normal (unflagged)
	// message. Normalise nil to an empty array so the common path inserts cleanly.
	reasonCodes := det.ReasonCodes
	if reasonCodes == nil {
		reasonCodes = []string{}
	}

	const ins = `INSERT INTO connect_messages
		(conversation_id, sender_id, body, kind, flagged, reason_codes)
		VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6)
		RETURNING id, conversation_id, sender_id, body, kind, flagged, reason_codes, created_at`
	var m Message
	if err := tx.QueryRow(ctx, ins, convID, userID, req.Body, kind, det.Flagged, reasonCodes).Scan(
		&m.ID, &m.ConversationID, &m.SenderID, &m.Body, &m.Kind, &m.Flagged, &m.ReasonCodes, &m.CreatedAt,
	); err != nil {
		return nil, fmt.Errorf("connect: insert message: %w", err)
	}

	// On a flag, move the conversation to 'flagged' and bump flag_count so the
	// moderation queue sees it. State transition is part of the same tx.
	if det.Flagged {
		const flagConv = `UPDATE connect_conversations
			SET safety_state = CASE WHEN safety_state = 'open' THEN 'flagged' ELSE safety_state END,
			    flag_count = flag_count + 1
			WHERE id = $1::uuid`
		if _, err := tx.Exec(ctx, flagConv, convID); err != nil {
			return nil, fmt.Errorf("connect: flag conversation: %w", err)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("connect: commit message: %w", err)
	}

	res := &SendResult{Message: m, Flagged: det.Flagged}

	// A flagged conversation is no longer contact-free: the same cut that stops the
	// next message ends the live room, whoever is standing in it. OpenCall refuses a
	// non-open conversation afterwards, so the room cannot silently come back.
	if det.Flagged {
		s.CloseCall(ctx, pm.convID)
	}

	// Post-commit: record the scam-shield flag (reason codes for moderators) and
	// let it open a case / escalate per config. A shield error is surfaced — a
	// flagged message must never be silently un-routed.
	if det.Flagged {
		res.Warning = det.Warning
		fr, err := s.shield.Flag(ctx, connecttrust.FlagInput{
			ConversationID: convID,
			MessageID:      m.ID,
			SubjectID:      userID,
			Category:       det.PrimaryCategory(),
			ReasonCodes:    det.ReasonCodes,
			Score:          det.Score,
		})
		if err != nil {
			return nil, fmt.Errorf("connect: route flagged message to moderation: %w", err)
		}
		res.Escalated = fr.Escalate || fr.CaseOpened
		if fr.Escalate {
			_, _ = s.db.Exec(ctx,
				`UPDATE connect_conversations SET safety_state = 'under_review'
				 WHERE id = $1::uuid AND safety_state IN ('open','flagged')`, convID)
		}
		_ = s.safety.WriteAudit(ctx, connectsafety.AuditInput{
			ActorID:    userID,
			Action:     "connect.chat.message_flagged",
			EntityType: "connect_conversation",
			EntityID:   convID,
			NewValue:   map[string]any{"reason_codes": det.ReasonCodes, "case_opened": fr.CaseOpened},
		})
	}
	return res, nil
}

// querier abstracts *pgxpool.Pool and pgx.Tx so the same resolver runs in or out
// of a transaction.
type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Conversation safety states (mirror the connect_conversations CHECK constraint).
const (
	StateOpen        = "open"
	StateFlagged     = "flagged"
	StateUnderReview = "under_review"
	StateRestricted  = "restricted"
	StateClosed      = "closed"
)

// Message kinds (mirror the connect_messages CHECK constraint).
var messageKinds = map[string]bool{"text": true, "voice": true, "icebreaker": true}

// ValidMessageKind reports whether k is an allowed message kind.
func ValidMessageKind(k string) bool { return messageKinds[k] }

// Message mirrors a row of public.connect_messages.
type Message struct {
	ID             string    `json:"id"`
	ConversationID string    `json:"conversation_id"`
	SenderID       string    `json:"sender_id"`
	Body           string    `json:"body"`
	Kind           string    `json:"kind"`
	Flagged        bool      `json:"flagged"`
	ReasonCodes    []string  `json:"reason_codes,omitempty"`
	CreatedAt      time.Time `json:"created_at"`
}

// SendMessageRequest is the member body for POST .../messages.
type SendMessageRequest struct {
	Body string `json:"body" binding:"required"`
	Kind string `json:"kind"`
}

// SendResult is returned to the sender. The message is persisted even when
// flagged (so moderators can see it), but the sender receives the inline
// warning and is told whether the conversation was escalated.
type SendResult struct {
	Message   Message `json:"message"`
	Warning   string  `json:"warning,omitempty"`
	Flagged   bool    `json:"flagged"`
	Escalated bool    `json:"escalated"`
}

// ErrNoMatch is returned when a user tries to chat without a mutual, active match.
type chatError string

func (e chatError) Error() string { return string(e) }

const (
	// ErrNoMatch — caller is not a participant of an active mutual match.
	ErrNoMatch = chatError("connect: no mutual match for this conversation")
	// ErrConversationClosed — the conversation is restricted/closed by moderation.
	ErrConversationClosed = chatError("connect: conversation is not open")
	// ErrBlocked — an active block exists between the two participants.
	ErrBlocked = chatError("connect: messaging blocked between these users")
	// ErrRestricted — the sender is suspended/banned (moderation enforcement, TS-009).
	ErrRestricted = chatError("connect: account restricted")
	// ErrSafetyUnavailable — safety config could not be loaded; the send fails
	// closed (message not delivered unscanned) per invariant 12 (TS-013).
	ErrSafetyUnavailable = chatError("connect: safety checks temporarily unavailable")
)

// Handler exposes the member chat endpoints.
type Handler struct{ svc *Service }

// NewHandler wires the chat handler.
func NewHandler(svc *Service) *Handler { return &Handler{svc: svc} }

// errMap maps the chat domain errors to HTTP codes. Match/authorization
// failures are 403 (deny-by-default), not 404, since the caller is authenticated.
var errMap = httperr.New(http.StatusInternalServerError,
	httperr.R(http.StatusForbidden, ErrNoMatch, ErrBlocked, ErrRestricted),
	httperr.R(http.StatusConflict, ErrConversationClosed),
	httperr.R(http.StatusServiceUnavailable, ErrSafetyUnavailable, calls.ErrUnavailable),
	httperr.R(http.StatusBadRequest, calls.ErrInvalid),
)

// OpenConversation — POST /api/v1/connect/matches/:matchId/conversation
// Returns (creating if needed) the conversation for a mutual match. 403 if the
// caller is not a participant of an active match.
func (h *Handler) OpenConversation(c *gin.Context) {
	userID := ginutil.UserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
		return
	}
	convID, state, err := h.svc.OpenConversation(c.Request.Context(), c.Param("matchId"), userID)
	if err != nil {
		c.JSON(errMap.Code(err), gin.H{"error": httperr.Msg(c, errMap.Code(err), err)})
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": gin.H{"conversation_id": convID, "safety_state": state}})
}

// ListMessages — GET /api/v1/connect/conversations/:id/messages (participant-only)
func (h *Handler) ListMessages(c *gin.Context) {
	userID := ginutil.UserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
		return
	}
	limit := 0
	if v := c.Query("limit"); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			limit = n
		}
	}
	msgs, err := h.svc.ListMessages(c.Request.Context(), c.Param("id"), userID, limit)
	if err != nil {
		c.JSON(errMap.Code(err), gin.H{"error": httperr.Msg(c, errMap.Code(err), err)})
		return
	}
	c.JSON(http.StatusOK, gin.H{"data": msgs})
}

// SendMessage — POST /api/v1/connect/conversations/:id/messages
// Blocked unless matched + open + no block; runs the inline AI safety hook.
func (h *Handler) SendMessage(c *gin.Context) {
	userID := ginutil.UserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
		return
	}
	var req SendMessageRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	res, err := h.svc.SendMessage(c.Request.Context(), c.Param("id"), userID, req)
	if err != nil {
		c.JSON(errMap.Code(err), gin.H{"error": httperr.Msg(c, errMap.Code(err), err)})
		return
	}
	c.JSON(http.StatusCreated, gin.H{"data": res})
}
