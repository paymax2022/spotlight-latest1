package referrals

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/go-common/ginutil"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/finance/ledger"
)

const (
	keyError           = "error"
	keyReferrerID      = "referrer_id"
	keyReferredUserID  = "referred_user_id"
	msgUnauthenticated = "unauthenticated"
)

// Service manages referral codes and reward processing.
type Service struct {
	db     *pgxpool.Pool
	ledger *ledger.Service
	// reader is the SELECT-only seam LookupCode uses; nil means s.db.
	reader rowQuerier
}

// rowQuerier is the single-row read seam; *pgxpool.Pool satisfies it.
type rowQuerier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// ErrNoCode means the user has no referral code in any table.
var ErrNoCode = errors.New("referrals: no referral code")

func (s *Service) rowReader() rowQuerier {
	if s.reader != nil {
		return s.reader
	}
	return s.db
}

// LookupCode returns the user's canonical referral code WITHOUT writing
// (unlike GetOrCreateCode). It mirrors GetOrCreateCode's convergence rule:
// the first-minted code wins when the two tables diverge. Falls back to
// platform_users.referral_code; returns ErrNoCode when nothing exists.
func (s *Service) LookupCode(ctx context.Context, userID string) (code, source string, err error) {
	rq := s.rowReader()
	var finCode, linkCode string
	var finAt, linkAt time.Time
	haveFin, haveLink := true, true

	if e := rq.QueryRow(ctx,
		`SELECT code, created_at FROM finance_referral_codes WHERE user_id = $1`,
		userID).Scan(&finCode, &finAt); e != nil {
		if !errors.Is(e, pgx.ErrNoRows) {
			return "", "", e
		}
		haveFin = false
	}
	if e := rq.QueryRow(ctx,
		`SELECT code, created_at FROM referral_links WHERE referrer_id = $1`,
		userID).Scan(&linkCode, &linkAt); e != nil {
		if !errors.Is(e, pgx.ErrNoRows) {
			return "", "", e
		}
		haveLink = false
	}
	switch {
	case haveFin && haveLink && finCode != linkCode && linkAt.Before(finAt):
		return linkCode, "referral_links", nil
	case haveFin:
		return finCode, "finance_referral_codes", nil
	case haveLink:
		return linkCode, "referral_links", nil
	}

	var puCode string
	if e := rq.QueryRow(ctx,
		`SELECT COALESCE(referral_code, '') FROM platform_users WHERE id = $1`,
		userID).Scan(&puCode); e != nil {
		if errors.Is(e, pgx.ErrNoRows) {
			return "", "", ErrNoCode
		}
		return "", "", e
	}
	if puCode == "" {
		return "", "", ErrNoCode
	}
	return puCode, "platform_users", nil
}

func NewService(db *pgxpool.Pool, ledger *ledger.Service) *Service {
	return &Service{db: db, ledger: ledger}
}

// GetOrCreateCode returns the user's referral code, creating one if needed.
//
// This service and the rewards engine mint into DIFFERENT tables
// (finance_referral_codes vs referral_links); E2E-FIN-044 makes the
// first-minted code canonical — a divergent row self-repairs to the older
// code, and a link-only code is adopted before a fresh one is drawn.
// Resolution already cross-checks both tables (RewardService.resolveCode), so
// attribution is unaffected by which table's copy a signup used.
func (s *Service) GetOrCreateCode(ctx context.Context, userID string) (*Code, error) {
	const q = `SELECT code, created_at FROM finance_referral_codes WHERE user_id = $1`
	var c Code
	c.UserID = userID
	err := s.db.QueryRow(ctx, q, userID).Scan(&c.Code, &c.CreatedAt)
	if err == nil {
		var linkCode string
		var linkAt time.Time
		if lerr := s.db.QueryRow(ctx,
			`SELECT code, created_at FROM referral_links WHERE referrer_id = $1`,
			userID).Scan(&linkCode, &linkAt); lerr == nil && linkCode != c.Code && linkAt.Before(c.CreatedAt) {
			// Referral_links minted first — converge this row onto it. A
			// unique-violation (code held by another user) leaves the row.
			if _, uerr := s.db.Exec(ctx,
				`UPDATE finance_referral_codes SET code = $2 WHERE user_id = $1`,
				userID, linkCode); uerr == nil {
				c.Code = linkCode
				c.CreatedAt = linkAt
			}
		}
		return &c, nil
	}
	// No row here: adopt the referral_links code if one was minted there first.
	var adopted string
	var adoptedAt time.Time
	if aerr := s.db.QueryRow(ctx,
		`SELECT code, created_at FROM referral_links WHERE referrer_id = $1`,
		userID).Scan(&adopted, &adoptedAt); aerr == nil {
		if ierr := s.db.QueryRow(ctx, `
			INSERT INTO finance_referral_codes (user_id, code)
			VALUES ($1, $2)
			ON CONFLICT (user_id) DO NOTHING
			RETURNING code, created_at`, userID, adopted).Scan(&c.Code, &c.CreatedAt); ierr == nil {
			return &c, nil
		}
		return s.GetOrCreateCode(ctx, userID)
	}
	// GenerateCode() is the shared generator referral_links also uses (REF-004):
	// one alphabet, one length, one case, regardless of which stack issues the
	// code — every writer produces the frontend's SPOT-XXXXXX shape.
	code, err := GenerateCode()
	if err != nil {
		return nil, fmt.Errorf("referrals: generate code: %w", err)
	}
	const insert = `
		INSERT INTO finance_referral_codes (user_id, code)
		VALUES ($1, $2)
		ON CONFLICT (user_id) DO NOTHING
		RETURNING code, created_at`
	if err := s.db.QueryRow(ctx, insert, userID, code).Scan(&c.Code, &c.CreatedAt); err != nil {
		// Race — fetch.
		return s.GetOrCreateCode(ctx, userID)
	}
	return &c, nil
}

// GetSummary returns the referral summary for a user.
func (s *Service) GetSummary(ctx context.Context, userID string) (*Summary, error) {
	code, err := s.GetOrCreateCode(ctx, userID)
	if err != nil {
		return nil, err
	}
	const q = `
		SELECT COUNT(*), COALESCE(SUM(amount_kobo), 0)
		FROM referral_events
		WHERE referrer_id = $1`
	var count int
	var earned int64
	if err := s.db.QueryRow(ctx, q, userID).Scan(&count, &earned); err != nil {
		return nil, fmt.Errorf("referrals: get summary: %w", err)
	}
	return &Summary{
		Code:            code.Code,
		TotalReferrals:  count,
		TotalEarnedKobo: earned,
	}, nil
}

// ResolveCodeToReferrer returns the user ID that owns a referral code.
// REF-008: the comparison is case-INSENSITIVE. Codes generated before this fix
// may be stored in any case (the old generator here emitted lowercase hex; the
// frontend generator emitted uppercase), and normalizeCode() in
// internal/referral/attribution upper-cases whatever the caller typed before
// resolving — a case-sensitive comparison would make every lowercase legacy
// code permanently unresolvable. Matching on UPPER(code) keeps every
// already-issued code (whatever case it happens to be stored in) resolvable,
// while new codes (see GenerateCode) are uppercase-only going forward.
func (s *Service) ResolveCodeToReferrer(ctx context.Context, code string) (string, error) {
	const q = `SELECT user_id FROM finance_referral_codes WHERE UPPER(code) = UPPER($1)`
	normalized := NormalizeCode(code)
	var referrerID string
	if err := s.db.QueryRow(ctx, q, normalized).Scan(&referrerID); err != nil {
		return "", fmt.Errorf("referrals: resolve code %q: %w", code, err)
	}
	return referrerID, nil
}

// ProcessReward credits the referrer and records the event.
// Idempotent: UNIQUE(referrer_id, referred_id) prevents double-reward.
func (s *Service) ProcessReward(ctx context.Context, referrerID, referredID string) error {
	if referrerID == referredID {
		return errors.New("referrals: self-referral blocked")
	}

	idempotencyKey := fmt.Sprintf("referral:reward:%s:%s", referrerID, referredID)

	var existing string
	const checkDup = `SELECT id FROM referral_events WHERE referrer_id=$1 AND referred_id=$2 LIMIT 1`
	_ = s.db.QueryRow(ctx, checkDup, referrerID, referredID).Scan(&existing)
	if existing != "" {
		return nil // already processed
	}

	rewardAcc, err := s.ledger.GetOrCreateStandingAccount(ctx, ledger.AccountReferralReward)
	if err != nil {
		return err
	}
	if err := s.ledger.Credit(ctx, referrerID, "referral:reward:"+referredID, idempotencyKey, rewardAcc.ID, RewardAmountKobo); err != nil {
		if errors.Is(err, ledger.ErrDuplicate) {
			return nil
		}
		return fmt.Errorf("referrals: credit reward: %w", err)
	}

	const insert = `
		INSERT INTO referral_events (referrer_id, referred_id, amount_kobo)
		VALUES ($1, $2, $3)
		ON CONFLICT (referrer_id, referred_id) DO NOTHING`
	_, err = s.db.Exec(ctx, insert, referrerID, referredID, RewardAmountKobo)
	return err
}

const (
	RewardAmountKobo = 50_000 // ₦500 per referral
)

// Code is a user's referral code.
type Code struct {
	UserID    string    `json:"user_id"`
	Code      string    `json:"code"`
	CreatedAt time.Time `json:"created_at"`
}

// Event records when a referral reward was earned.
type Event struct {
	ID         string    `json:"id"`
	ReferrerID string    `json:"referrer_id"`
	ReferredID string    `json:"referred_id"`
	AmountKobo int64     `json:"amount_kobo"`
	CreatedAt  time.Time `json:"created_at"`
}

// Summary is the response for GET /finance/referrals/me.
type Summary struct {
	Code            string `json:"code"`
	TotalReferrals  int    `json:"total_referrals"`
	TotalEarnedKobo int64  `json:"total_earned_kobo"`
}

// Handler exposes referral endpoints.
type Handler struct {
	svc *Service
}

func NewHandler(svc *Service) *Handler {
	return &Handler{svc: svc}
}

// GetMe handles GET /finance/referrals/me
func (h *Handler) GetMe(c *gin.Context) {
	userID := ginutil.UserID(c)
	if userID == "" {
		c.JSON(http.StatusUnauthorized, gin.H{keyError: msgUnauthenticated})
		return
	}
	summary, err := h.svc.GetSummary(c.Request.Context(), userID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{keyError: httperr.Msg(c, http.StatusInternalServerError, err)})
		return
	}
	c.JSON(http.StatusOK, summary)
}

// Referral code shape — generation, normalisation and validation.
// A referral code is READ ALOUD and TYPED IN by hand ("use my code 7KQ4M"), so
// length and legibility are the whole design — of a code the SYSTEM DRAWS. The
// engine used to issue "R" + hex(5 bytes) = 11 characters, which is unusable in
// that setting. Generated codes are 5 characters from a 27-symbol alphabet: A-Z
// and 0-9 minus every character in a confusable pair — the letters O, I, L, S, Z
// and the digits 0, 1, 5, 2. BOTH halves of each pair go: keeping the digit and
// dropping only the letter still leaves a caller unsure which they heard. That is
// 27^5 ≈ 14.3 million codes. Short codes collide far more readily than
// 11-character ones did, so every issuing path must retry on the unique index
// rather than assume success.
//
// An ADMIN-CHOSEN code is a different object and is measured differently. It is
// typed once by the person picking it, and its whole value is that it can say
// something — a campaign ("LIFECHANGER2026"), a flyer handle, a shop name — so
// the custom ceiling is 15 characters over the full A-Z0-9 set. The generator
// keeps the short, legible, read-aloud form. The two lengths are deliberately
// SEPARATE constants: widening what an admin may enter must not silently widen
// what every new account is issued, because the shared ceiling used to be the
// only knob and one number served both jobs.

const (
	// GeneratedCodeLen is the length of a code the system draws for an account.
	// Shorter than CodeMaxLen on purpose: a random string has to be read aloud,
	// a chosen one is remembered by the person who chose it.
	GeneratedCodeLen = 5
	// CodeMaxLen is the ceiling for an ADMIN-CHOSEN code.
	CodeMaxLen = 15
	// CodeMinLen keeps a custom code from being trivially guessable or blank.
	CodeMinLen = 3

	// codeAlphabet is used for GENERATED codes only. It omits every character in
	// a confusable pair — the letters O, I, L, S, Z and the digits 0, 1, 5, 2 —
	// because a random string has no meaning to anchor a misread character
	// against. 27 symbols; 27^5 ~= 14.3 million codes.
	codeAlphabet = "ABCDEFGHJKMNPQRTUVWXY346789"

	// codeAllowed is the WIDER set accepted for an ADMIN-CHOSEN code.
	// The two differ deliberately. Applying the generator's alphabet to custom
	// codes would have made the feature almost useless: O, I, L, S and Z are
	// among the commonest letters, so SALES, GOLD, LAGOS and most human names
	// would be rejected. A chosen code is memorable, and that memorability is
	// what protects it from being misread — the property the restricted alphabet
	// exists to supply for random strings. An admin picking O0 confusion is
	// making an informed trade the generator cannot.
	codeAllowed = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
)

// GenerateCode returns a random code of GeneratedCodeLen characters.
// It uses crypto/rand with rejection-free modular selection via rand.Int, so the
// distribution is uniform over the alphabet — a modulo of raw bytes would bias
// toward the first 256%31 symbols, which for a guessable identifier is a real
// (if small) weakness.
func GenerateCode() (string, error) {
	var b strings.Builder
	b.Grow(GeneratedCodeLen)
	max := big.NewInt(int64(len(codeAlphabet)))
	for range GeneratedCodeLen {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", fmt.Errorf("referrals: generate code: %w", err)
		}
		b.WriteByte(codeAlphabet[n.Int64()])
	}
	return b.String(), nil
}

// NormalizeCode is the single definition of "the same code".
// It must be applied on EVERY path that stores or looks up a code, or the
// uniqueness check becomes a lie: "7kq4m" would pass a duplicate check against a
// stored "7KQ4M" and then resolve to whichever row a lookup happened to find.
func NormalizeCode(raw string) string {
	return strings.ToUpper(strings.TrimSpace(raw))
}

// ValidateCode checks an admin-supplied code's shape: 3-15 characters of A-Z0-9,
// already normalised. It accepts the FULL alphanumeric set, not the narrower one
// the generator draws from, and it is wider than the generator's LENGTH too —
// see GeneratedCodeLen and codeAllowed for why the two differ.
// It does NOT check uniqueness; that needs the database and lives in the service.
func ValidateCode(code string) error {
	if code == "" {
		return errors.New("referral code is required")
	}
	// Counted in runes: a multi-byte character would otherwise pass a byte-length
	// check and store a code longer than the UI can render.
	if n := len([]rune(code)); n < CodeMinLen || n > CodeMaxLen {
		return fmt.Errorf("referral code must be %d-%d characters, got %d", CodeMinLen, CodeMaxLen, n)
	}
	for _, r := range code {
		if !strings.ContainsRune(codeAllowed, r) {
			return fmt.Errorf(
				"referral code may only use A-Z and 0-9 (no spaces or punctuation); %q is not allowed",
				string(r))
		}
	}
	return nil
}

// Admin-chosen referral codes.
// An admin can replace a referrer's generated code with a memorable one
// ("JIDE1" on a flyer). The whole risk of that feature is COLLISION, and the
// check has to be wider than it first appears — see SetLinkCode.

// codeIssueAttempts bounds the retry when a generated code is already taken.
// Bounded, not infinite: if the space were somehow exhausted or the unique index
// were failing for another reason, an unbounded loop would spin forever inside a
// request instead of surfacing the problem.
const codeIssueAttempts = 8

// ErrCodeTaken means the requested code already belongs to someone.
var ErrCodeTaken = errors.New("referrals: code already in use")

// isDuplicateCode reports whether err is a unique violation on a code column.
// It deliberately does not distinguish WHICH unique index fired: on these tables
// the referrer_id conflicts are handled by ON CONFLICT clauses before this is
// reached, so a 23505 arriving here is a code clash.
func isDuplicateCode(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}

// codeOwnerIn returns the user holding code, or "" if it is free. The read handle
// is a parameter so SetLinkCode can ask this INSIDE its own transaction: the
// answer must describe the same snapshot the write then lands on.
//
// THREE NAMESPACES, and that is the point. Attribution resolves a code by
// looking in referral_links FIRST and falling back to the legacy
// finance_referral_codes (see RewardService.resolveCode), and
// platform_users.referral_code is the column the admin user record displays and
// LookupCode reports as source "platform_users" when neither code table has a
// row. A code living in any of the three is therefore a code a registered user is
// using. Checking one or two of them would let an admin hand out a code that
// already belongs to someone else, and every future signup typing that code would
// credit the NEW owner — no error anywhere, just someone else's rewards.
//
// CASE-INSENSITIVELY, also load-bearing. finance_referral_codes holds lowercase
// rows from the generator that ran before REF-004, and both its resolver and its
// unique index (20270218000000) fold case. An exact `code = $1` would call "abcde"
// free, insert "ABCDE" into referral_links, and leave the resolver with two
// candidate rows for what every caller treats as one code — it would then return
// whichever row the planner reaches first.
func codeOwnerIn(ctx context.Context, rq rowQuerier, code string) (string, error) {
	const q = `
		SELECT referrer_id::text FROM public.referral_links
		 WHERE UPPER(code) = $1
		UNION
		SELECT user_id::text FROM public.finance_referral_codes
		 WHERE UPPER(code) = $1
		UNION
		SELECT id::text FROM public.platform_users
		 WHERE referral_code IS NOT NULL AND UPPER(referral_code) = $1
		LIMIT 1`
	var owner string
	err := rq.QueryRow(ctx, q, NormalizeCode(code)).Scan(&owner)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("referrals: check code owner: %w", err)
	}
	return owner, nil
}

// setCodeError translates the one failure that is a normal outcome — the code was
// claimed by someone else between the duplicate read and the write — into the
// typed error the handler maps to a 409. The read is not a lock; the unique
// indexes are the guarantee, so their violation must not surface as a 500.
func setCodeError(err error, what string) error {
	if isDuplicateCode(err) {
		return ErrCodeTaken
	}
	return fmt.Errorf("referrals: %s: %w", what, err)
}

// SetLinkCode assigns an admin-chosen code to a referrer and makes it THE code
// they hold, in every namespace that records one.
// Returns ErrCodeTaken if the code belongs to anyone else, in ANY namespace.
// Re-assigning a referrer their own existing code is a no-op success, so a
// double-submit from the admin UI does not read as a failure.
// SetLinkCode replaces a referrer's code with an admin-chosen one, and records the
// rename in the audit stream so the value it replaced stays readable (see
// OriginalCode). actorID is the admin who asked for it; it is only ever written to
// the audit payload, never used to authorise the call — that is the route's
// permission check.
func (s *RewardService) SetLinkCode(ctx context.Context, referrerID, rawCode, actorID string) (*Link, error) {
	code := NormalizeCode(rawCode)
	if err := ValidateCode(code); err != nil {
		return nil, err
	}

	// Make sure the referrer has a link row to update; also covers "admin edits
	// a user who has never opened the referral screen". The code this returns is
	// the one being replaced, which is the value the audit event has to carry.
	prev, err := s.GetOrCreateLink(ctx, referrerID)
	if err != nil {
		// referral_links.referrer_id is a FK to auth.users, so an account with no
		// auth row — an import, a seeded fixture, a signup that wrote its
		// platform_users row and nothing else — cannot hold a canonical code at all.
		// The admin still sees that account under "All users" and asked to set its
		// code, so write it where it can live rather than failing the save; same
		// uniqueness rule, same audit event, so the two paths cannot drift.
		if isForeignKeyViolation(err) {
			return s.setCodeOnAccountRecord(ctx, referrerID, code, actorID)
		}
		return nil, err
	}

	// One transaction, not three statements. Different surfaces read different
	// tables first — the customer's own referral screen (frontend-web
	// app/api/v1/referrals/me -> getOrCreateCode) and the admin console's read
	// (LookupCode) both prefer the legacy row — so a half-applied edit would
	// leave one person showing two codes, which is the divergence this whole
	// write exists to remove.
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("referrals: set code: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }() // no-op once committed

	owner, err := codeOwnerIn(ctx, tx, code)
	if err != nil {
		return nil, err
	}
	if owner != "" && owner != referrerID {
		return nil, ErrCodeTaken
	}

	const upd = `
		UPDATE public.referral_links SET code = $2
		WHERE referrer_id = $1
		RETURNING id, referrer_id, code, created_at`
	var l Link
	if err := tx.QueryRow(ctx, upd, referrerID, code).Scan(&l.ID, &l.ReferrerID, &l.Code, &l.CreatedAt); err != nil {
		return nil, setCodeError(err, "set code")
	}

	// Converge the copies THIS user already holds. A row that carries no code is
	// deliberately left alone: an admin renaming a code is not the event that
	// starts writing a third column nobody maintains.
	if _, err := tx.Exec(ctx,
		`UPDATE public.finance_referral_codes SET code = $2 WHERE user_id = $1`,
		referrerID, code); err != nil {
		return nil, setCodeError(err, "converge legacy code row")
	}
	if _, err := tx.Exec(ctx, `
		UPDATE public.platform_users SET referral_code = $2, updated_at = now()
		WHERE id = $1 AND referral_code IS NOT NULL AND referral_code <> ''`,
		referrerID, code); err != nil {
		return nil, setCodeError(err, "converge user record code")
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("referrals: set code: commit: %w", err)
	}

	// Only a real rename is worth a row: the admin UI saves on every submit, and a
	// no-op that filed history would make "this user changed their code" a lie.
	// Emitted after COMMIT, like every other emit — the audit stream is best-effort
	// and must not be able to fail the save the admin asked for.
	if prev.Code != code {
		s.emit(ctx, "referral.code.changed", map[string]any{
			"referrer_id": referrerID,
			"from":        prev.Code,
			"to":          code,
			"changed_by":  actorID,
		})
	}
	return &l, nil
}

// setCodeOnAccountRecord is SetLinkCode for an account that cannot hold a
// referral_links row, i.e. one with no auth.users identity behind it. It keeps the
// two rules that make the canonical path safe — the code is claimed by at most one
// account in ANY namespace, and the value it replaced stays readable in the audit
// stream — and changes only where the new value is stored.
//
// The write is unconditional for this account because an admin asked for it: unlike
// the sweep, which must not move a code a user may be sharing, this is the rename.
// It returns the same *Link the handler already serialises (code + referrerId); the
// zero ID and timestamp are honest — there is no link row — and no caller reads them
// on this path.
func (s *RewardService) setCodeOnAccountRecord(ctx context.Context, referrerID, code, actorID string) (*Link, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return nil, fmt.Errorf("referrals: set account-record code: begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }() // no-op once committed

	owner, err := codeOwnerIn(ctx, tx, code)
	if err != nil {
		return nil, err
	}
	if owner != "" && owner != referrerID {
		return nil, ErrCodeTaken
	}

	var before string
	if e := tx.QueryRow(ctx,
		`SELECT COALESCE(referral_code, '') FROM public.platform_users WHERE id = $1`,
		referrerID).Scan(&before); e != nil {
		if !errors.Is(e, pgx.ErrNoRows) {
			return nil, fmt.Errorf("referrals: set account-record code: read: %w", e)
		}
		before = ""
	}

	tag, err := tx.Exec(ctx, `
		UPDATE public.platform_users SET referral_code = $2, updated_at = now()
		WHERE id = $1`,
		referrerID, code)
	if err != nil {
		return nil, setCodeError(err, "set account-record code")
	}
	if tag.RowsAffected() == 0 {
		return nil, fmt.Errorf("referrals: set account-record code: no such account %s", referrerID)
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, fmt.Errorf("referrals: set account-record code: commit: %w", err)
	}

	if before != code {
		s.emit(ctx, "referral.code.changed", map[string]any{
			"referrer_id": referrerID,
			"from":        before,
			"to":          code,
			"changed_by":  actorID,
		})
	}
	return &Link{ReferrerID: referrerID, Code: code}, nil
}
