package connectvoting

import (
	"context"
	"errors"
	"log"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// WalletDebiter debits the voter's wallet and credits the given standing account
// (paymax_revenue) — a balanced double-entry, tier-checked fail-closed, keyed by
// idempotencyKey. Implemented by internal/finance/wallet.Service.Debit. We never
// touch the ledger here.
type WalletDebiter interface {
	Debit(ctx context.Context, userID, reference, idempotencyKey, creditAccountID string, amountKobo int64) error
}

// RevenueAccountResolver returns the standing paymax_revenue account id to credit
// for paid-vote revenue. Implemented by the ledger service.
type RevenueAccountResolver interface {
	RevenueAccountID(ctx context.Context) (string, error)
}

// Auditor writes an immutable audit entry (connect_audit_log).
type Auditor interface {
	WriteAudit(ctx context.Context, action, actorID, entityType, entityID string, newValue map[string]any) error
}

// SolicitationFlagger reports paid votes to AML monitoring (best-effort).
type SolicitationFlagger interface {
	FlagPaidVote(ctx context.Context, voterID string, amountKobo int64, ref string) error
}

// CommissionRecorder is the nil-safe seam into the central Commission & Profit
// module (§ profit registry). app-wiring injects a thin adapter over the finance
// commission service; when the commission feature is off (or no recorder is wired)
// the field is nil and recording is a silent no-op. Modeled as a LOCAL interface so
// voting never imports the commission package at compile time (mirrors the
// WalletDebiter / RevenueAccountResolver seams) — the adapter, which lives in
// app-wiring, discards the returned earning row and surfaces only the error.
// This records realized profit ONLY; it never moves money. The paid-vote debit
// above already posts the balanced double-entry into paymax_revenue, so the injected
// recorder is deliberately constructed WITHOUT a ledger — RecordFor never re-posts to
// the ledger (no double count of the revenue account); it appends the immutable
// earning row used by profit reports.
type CommissionRecorder interface {
	RecordFor(ctx context.Context, category, service, subtype string, grossKobo int64,
		sourceModule, sourceRef string, userID *string, idempotencyKey string) error
}

// Sentinel errors.
var (
	ErrMissingIdem     = errors.New("connect: Idempotency-Key required")
	ErrInvalidAmount   = errors.New("connect: amount must be positive kobo")
	ErrContestClosed   = errors.New("connect: contest is not open for voting")
	ErrFreeVoteUsed    = errors.New("connect: free vote already used for this contest")
	ErrVelocity        = errors.New("connect: voting too fast — slow down")
	ErrNotFound        = errors.New("connect: contest not found")
	ErrPaidUnavailable = errors.New("connect: paid voting not enabled for this contest")
	ErrInvalidQuantity = errors.New("connect: quantity must be a positive integer")
)

// Service orchestrates free polls and paid voting. It owns NO balance state —
// paid-vote money movement is delegated to the wallet (ledger); votes are
// immutable projections recorded after the integrity checks (and, for paid
// votes, after a successful idempotent debit).
type Service struct {
	repo         *Repository
	wallet       WalletDebiter
	revenue      RevenueAccountResolver
	audit        Auditor
	solicitation SolicitationFlagger
	commission   CommissionRecorder // optional; nil ⇒ realized-profit recording is a no-op
	// mediaBase is the web app origin used to absolutise stored contest image
	// paths and the contestant-photo reader URL. Empty ⇒ paths are handed out
	// as stored.
	mediaBase string
}

// NewService builds the voting service. solicitation may be nil.
func NewService(repo *Repository, wallet WalletDebiter, revenue RevenueAccountResolver, audit Auditor, solicitation SolicitationFlagger) *Service {
	return &Service{repo: repo, wallet: wallet, revenue: revenue, audit: audit, solicitation: solicitation}
}

// SetCommissionRecorder injects the central profit-recording seam (app-wiring,
// post-construction). Nil is accepted and disables recording.
func (s *Service) SetCommissionRecorder(cr CommissionRecorder) { s.commission = cr }

// SetMediaBaseURL tells the service which origin to hang stored contest image
// paths under (app-wiring, post-construction). See resolveMediaURL.
func (s *Service) SetMediaBaseURL(base string) { s.mediaBase = strings.TrimSpace(base) }

// withMedia rewrites a contest row's image fields for the wire. The scan leaves
// the stored value alone — this is the read boundary that decides the origin.
func (s *Service) withMedia(c *Contest) *Contest {
	if c == nil {
		return nil
	}
	c.BannerImageURL = resolveMediaURL(c.BannerImageURL, s.mediaBase)
	c.LogoURL = resolveMediaURL(c.LogoURL, s.mediaBase)
	return c
}

func (s *Service) withMediaList(list []Contest) []Contest {
	for i := range list {
		s.withMedia(&list[i])
	}
	return list
}

// recordCommissionSafe records realized Spotlight profit for a settled paid vote.
// It is best-effort and MUST NEVER affect the caller's outcome: a nil recorder is a
// no-op, and any error is logged and swallowed so a profit-registry failure can never
// fail or reverse the paid vote. The recorded breakdown is resolved server-side from
// the central rate card; the vote id doubles as the source ref + idempotency key so
// retries / reconciliation never double-count.
func (s *Service) recordCommissionSafe(ctx context.Context, category, service, subtype string, grossKobo int64,
	sourceRef string, userID *string) {
	if s.commission == nil || grossKobo <= 0 {
		return
	}
	if err := s.commission.RecordFor(ctx, category, service, subtype, grossKobo,
		"connect-voting", sourceRef, userID, sourceRef); err != nil {
		log.Printf("[connect-voting] commission record (source=%s gross=%d) failed, continuing: %v", sourceRef, grossKobo, err)
	}
}

// ListContests returns open/closed contests.
func (s *Service) ListContests(ctx context.Context, limit int) ([]Contest, error) {
	list, err := s.repo.ListContests(ctx, limit)
	return s.withMediaList(list), err
}

// ListContestsByStatus returns contests in the given stored statuses (open
// and/or closed). statuses must come from contestStatusFilter.
func (s *Service) ListContestsByStatus(ctx context.Context, limit int, statuses []string) ([]Contest, error) {
	list, err := s.repo.ListContestsByStatus(ctx, limit, statuses)
	return s.withMediaList(list), err
}

// GetContest returns one contest, with its prize ladder attached.
//
// The ladder is a second query, and it is attached HERE rather than inside
// Repository.GetContest because six other callers (Results, FreeVote, PaidVote,
// ListRoster, FreeVoteAllowanceFor, AdminVote) read a contest for its status and
// price, or only to prove it exists — none of them renders a prize, so folding the
// ladder into the repository would make every vote and roster read pay for a query
// it throws away. A contest with no ladder is normal, not an error: the field stays
// empty and mobile hides the section.
func (s *Service) GetContest(ctx context.Context, id string) (*Contest, error) {
	c, err := s.repo.GetContest(ctx, id)
	if err != nil {
		return nil, ErrNotFound
	}
	prizes, err := s.repo.ListContestPrizes(ctx, id)
	if err != nil {
		return nil, err
	}
	c.Prizes = prizes
	return s.withMedia(c), nil
}

// notFoundIfBadUUID refuses a malformed id before it reaches a Postgres uuid
// comparison — the driver error would otherwise surface as a bare 500. A
// malformed id can never name the resource, so the answer is the same
// not-found a well-formed-but-absent id gets (groups.Get / discovery.Swipe
// use the same convention).
func notFoundIfBadUUID(id string) error {
	if _, err := uuid.Parse(id); err != nil {
		return ErrNotFound
	}
	return nil
}

// Results returns the live tally for a contest. A contest that does not exist
// (or whose id is malformed) is a 404 — the same answer GetContest/ListRoster
// give — not an empty 200 that implies a real contest with zero votes.
func (s *Service) Results(ctx context.Context, contestID string) ([]ResultRow, error) {
	if err := notFoundIfBadUUID(contestID); err != nil {
		return nil, err
	}
	if _, err := s.repo.GetContest(ctx, contestID); err != nil {
		return nil, ErrNotFound
	}
	return s.repo.Results(ctx, contestID)
}

// GetStages retrieves all stages for a contest. Unlike Results it must NOT
// existence-check against connect_contests: contest_stages.contest_id
// references the legacy public.contests plane, and the contests→connect_contests
// mirror deliberately skips unrepresentable rows (bridge migration
// 20261223000000) — a legacy contest can own stages without ever having a
// connect_contests row. Only the uuid-shape gate applies here; a well-formed
// but unknown id keeps the pre-existing empty-list answer.
func (s *Service) GetStages(ctx context.Context, contestID string) ([]ContestStage, error) {
	if err := notFoundIfBadUUID(contestID); err != nil {
		return nil, err
	}
	return s.repo.GetStages(ctx, contestID)
}

// votingOpen reports whether a contest currently accepts votes.
func votingOpen(c *Contest, now time.Time) bool {
	if c.Status != "open" {
		return false
	}
	if c.OpensAt != nil && now.Before(*c.OpensAt) {
		return false
	}
	if c.ClosesAt != nil && now.After(*c.ClosesAt) {
		return false
	}
	return true
}

// enforceVelocity blocks bursts that exceed the contest's per-minute cap.
func (s *Service) enforceVelocity(ctx context.Context, c *Contest, voterID string, now time.Time) error {
	if c.VelocityPerMinute <= 0 {
		return nil
	}
	recent, err := s.repo.CountRecentVotes(ctx, c.ID, voterID, now.Add(-time.Minute))
	if err != nil {
		// Fail closed: if we cannot verify velocity, block.
		return ErrVelocity
	}
	if recent >= c.VelocityPerMinute {
		return ErrVelocity
	}
	return nil
}

// FreeVote casts a single free poll vote with integrity guards: contest must be
// open, the user must not have exceeded the free-vote allowance, and the
// per-minute velocity cap is enforced. No money moves.
// ErrNotOnRoster is returned when a vote targets something that is not an
// active contestant of a contest that HAS a roster.
var ErrNotOnRoster = errors.New("voting: option is not an active contestant in this contest")

// checkRosterTarget validates the vote target against the contest's roster.
// Contests without a roster are plain polls whose option_ref is a free-form
// label, so they are left alone. Once a contest has contestants, though, an
// arbitrary option_ref would create a tally row no roster entry can account
// for — a phantom candidate accumulating real votes. Fail-closed: a lookup
// error rejects the vote rather than admitting an unverifiable target.
func (s *Service) checkRosterTarget(ctx context.Context, contestID, optionRef string) error {
	roster, err := s.repo.ListRoster(ctx, contestID, true, "")
	if err != nil {
		return err
	}
	if len(roster) == 0 {
		return nil // poll-style contest, no roster to enforce
	}
	ok, err := s.repo.IsOnRoster(ctx, contestID, optionRef)
	if err != nil {
		return err
	}
	if !ok {
		return ErrNotOnRoster
	}
	return nil
}

func (s *Service) FreeVote(ctx context.Context, contestID, voterID string, req FreeVoteRequest) (*Vote, error) {
	c, err := s.repo.GetContest(ctx, contestID)
	if err != nil {
		return nil, ErrNotFound
	}
	now := time.Now().UTC()
	if !votingOpen(c, now) {
		return nil, ErrContestClosed
	}

	allowance := c.FreeVotesPerUser
	if allowance <= 0 {
		allowance = 1 // default one free vote per user per contest
	}
	// Velocity and roster checks are independent of the cap and cheap to fail
	// fast on — do them before ever taking the claim lock below.
	if err := s.enforceVelocity(ctx, c, voterID, now); err != nil {
		return nil, err
	}
	if err := s.checkRosterTarget(ctx, contestID, req.OptionRef); err != nil {
		return nil, err
	}

	// D-010: the cap check and the insert used to be two separate statements
	// (CountFreeVotes then InsertVote) — two concurrent requests from the same
	// voter could both read a count below the cap before either had inserted,
	// so both got voted and the cap was bypassed. ClaimFreeVote does both
	// inside one transaction, serialized per (contest, voter) by an advisory
	// lock, so the count the second caller reads always reflects the first
	// caller's insert.
	v, granted, err := s.repo.ClaimFreeVote(ctx, &Vote{
		ContestID:  contestID,
		VoterID:    voterID,
		OptionRef:  req.OptionRef,
		Paid:       false,
		Quantity:   1,
		AmountKobo: 0,
	}, allowance)
	if err != nil {
		return nil, ErrFreeVoteUsed // fail closed
	}
	if !granted {
		return nil, ErrFreeVoteUsed
	}
	_ = s.audit.WriteAudit(ctx, "connect.vote.free", voterID, "connect_vote", v.ID, map[string]any{
		"contest_id": contestID, "option_ref": req.OptionRef,
	})
	return v, nil
}

// PaidVote is the money path: it charges the voter's wallet for `quantity` paid
// vote units (price-per-unit from the contest) and records the votes.
// Ordering (correctness > convenience):
//  1. validate input + load contest; paid voting must be enabled and open;
//  2. require an Idempotency-Key;
//  3. resolve total = price_per_unit * quantity SERVER-SIDE;
//  4. velocity guard;
//  5. debit the wallet (tier-checked fail-closed, balanced double-entry,
//     idempotent — a retry is a safe no-op via the ledger unique constraint);
//  6. record the immutable paid vote;
//  7. emit an audit event + fire the AML hook.
func (s *Service) PaidVote(ctx context.Context, contestID, voterID, idemKey string, req PaidVoteRequest) (*Vote, error) {
	if idemKey == "" {
		return nil, ErrMissingIdem
	}
	c, err := s.repo.GetContest(ctx, contestID)
	if err != nil {
		return nil, ErrNotFound
	}
	now := time.Now().UTC()
	if !votingOpen(c, now) {
		return nil, ErrContestClosed
	}
	if c.PaidVoteKobo <= 0 {
		return nil, ErrPaidUnavailable
	}

	qty := req.Quantity
	if qty == 0 {
		qty = 1
	}
	if qty < 0 {
		return nil, ErrInvalidQuantity
	}
	totalKobo := c.PaidVoteKobo * int64(qty)
	if totalKobo <= 0 {
		return nil, ErrInvalidAmount
	}

	// Validate the target BEFORE any money moves: a debit for a vote that then
	// fails validation would have to be reversed.
	if err := s.checkRosterTarget(ctx, contestID, req.OptionRef); err != nil {
		return nil, err
	}

	if err := s.enforceVelocity(ctx, c, voterID, now); err != nil {
		return nil, err
	}

	revAcc, err := s.revenue.RevenueAccountID(ctx)
	if err != nil {
		return nil, err
	}
	ref := "connect:paidvote:" + contestID
	// The client-supplied Idempotency-Key is scoped per (rail, caller) before it
	// touches the global ledger keyspace: a raw key is unique per journal, so
	// the same key arriving from another rail (or another voter) would collide
	// on ledger_entries.idempotency_key and the debit would silently no-op —
	// leaving a paid-vote row with no money behind it. The derived key keeps a
	// genuine retry a no-op while a foreign claim surfaces as a conflict.
	ledgerKey := "connect:paidvote:" + voterID + ":" + idemKey
	// Money mutation — tier-checked, balanced double-entry, idempotent.
	if err := s.wallet.Debit(ctx, voterID, ref, ledgerKey, revAcc, totalKobo); err != nil {
		return nil, err
	}

	v, err := s.repo.InsertVote(ctx, &Vote{
		ContestID:      contestID,
		VoterID:        voterID,
		OptionRef:      req.OptionRef,
		Paid:           true,
		Quantity:       qty,
		AmountKobo:     totalKobo,
		IdempotencyKey: &ledgerKey,
		LedgerRef:      &ref,
	})
	if err != nil {
		// Debit succeeded but projection failed: surface loudly for reconciliation.
		return nil, err
	}

	_ = s.audit.WriteAudit(ctx, "connect.vote.paid", voterID, "connect_vote", v.ID, map[string]any{
		"contest_id": contestID, "option_ref": req.OptionRef, "quantity": qty,
		"amount_kobo": totalKobo, "idempotency_key": idemKey, "ledger_ref": ref,
	})
	if s.solicitation != nil {
		_ = s.solicitation.FlagPaidVote(ctx, voterID, totalKobo, ref)
	}

	// Record realized Spotlight profit into the central Commission & Profit registry.
	// This is the paid-vote settlement point (money has moved: the wallet debit above
	// posted the balanced double-entry into paymax_revenue and the immutable vote row
	// is persisted). Best-effort + idempotent: the vote id doubles as source ref +
	// idempotency key, so retries never double-count. gross = the full amount the voter
	// paid (price_per_unit × quantity). A recorder failure is logged and swallowed — it
	// must NEVER fail or reverse the paid vote (voting's own debit already posted the
	// revenue to the ledger; this appends the earning row only).
	s.recordCommissionSafe(ctx, "Contest", "Voting", "", totalKobo, v.ID, &voterID)
	return v, nil
}

// ListRoster returns a contest's active contestants ranked by total votes.
// viewerID sets each entry's LikedByMe; pass "" when the caller has no
// authenticated viewer.
func (s *Service) ListRoster(ctx context.Context, contestID string, includeInactive bool, viewerID string) ([]RosterEntry, error) {
	if _, err := s.repo.GetContest(ctx, contestID); err != nil {
		return nil, ErrNotFound
	}
	list, err := s.repo.ListRoster(ctx, contestID, includeInactive, viewerID)
	if err != nil {
		return nil, err
	}
	return s.withVideoList(s.withSongList(s.withPhotoList(list))), nil
}

// FreeVoteAllowance reports how many free votes a user has left in a contest.
// Returned alongside a cast vote so the client never has to guess the remaining
// count (or read it from a different voting plane that may disagree).
type FreeVoteAllowance struct {
	Total     int `json:"total"`
	Used      int `json:"used"`
	Remaining int `json:"remaining"`
}

// FreeVoteAllowanceFor computes the caller's remaining free-vote allowance.
func (s *Service) FreeVoteAllowanceFor(ctx context.Context, contestID, voterID string) (FreeVoteAllowance, error) {
	c, err := s.repo.GetContest(ctx, contestID)
	if err != nil {
		return FreeVoteAllowance{}, ErrNotFound
	}
	total := c.FreeVotesPerUser
	if total <= 0 {
		total = 1
	}
	used, err := s.repo.CountFreeVotes(ctx, contestID, voterID)
	if err != nil {
		return FreeVoteAllowance{}, err
	}
	remaining := max(total-used, 0)
	return FreeVoteAllowance{Total: total, Used: used, Remaining: remaining}, nil
}

// GetContestant returns one contestant with its live tally and rank, or
// ErrNotFound when no such contestant exists. viewerID sets LikedByMe; pass
// "" when the caller has no authenticated viewer (e.g. the public share
// resolve path).
func (s *Service) GetContestant(ctx context.Context, contestantID, viewerID string) (*RosterEntry, error) {
	e, err := s.repo.GetRosterEntry(ctx, contestantID, viewerID)
	if err != nil {
		return nil, err
	}
	if e == nil {
		return nil, ErrNotFound
	}
	// Photos, videos and songs are resolved at this boundary, not in the scan: the
	// stored value is a route, and only the service knows this deployment's web
	// origin. Same reason LikeContestant re-reads through here — every caller of
	// GetContestant must see the identical shape.
	return s.withVideo(s.withSong(s.withPhoto(e))), nil
}

// LikeContestant records the caller's like. Idempotent — liking twice is not
// an error. Returns the fresh entry (with the new LikeCount and
// LikedByMe=true) so the client can render the result of its own action
// without a second round trip.
func (s *Service) LikeContestant(ctx context.Context, contestantID, userID string) (*RosterEntry, error) {
	if err := notFoundIfBadUUID(contestantID); err != nil {
		return nil, err
	}
	// A nil entry is a contestant that does not exist — refuse it here rather
	// than letting the like INSERT hit the FK and surface as a 500.
	e, err := s.repo.GetRosterEntry(ctx, contestantID, "")
	if err != nil {
		return nil, err
	}
	if e == nil {
		return nil, ErrNotFound
	}
	if err := s.repo.LikeContestant(ctx, contestantID, userID); err != nil {
		return nil, err
	}
	return s.GetContestant(ctx, contestantID, userID)
}

// UnlikeContestant removes the caller's like, if any. Idempotent.
func (s *Service) UnlikeContestant(ctx context.Context, contestantID, userID string) (*RosterEntry, error) {
	// Malformed uuid must refuse before the DELETE's uuid comparison can
	// error → 500; a well-formed but absent id already 404s via GetContestant.
	if err := notFoundIfBadUUID(contestantID); err != nil {
		return nil, err
	}
	if err := s.repo.UnlikeContestant(ctx, contestantID, userID); err != nil {
		return nil, err
	}
	return s.GetContestant(ctx, contestantID, userID)
}

// ShareResult is what the client needs to build and send the shareable link.
// Path is relative (e.g. "/vote-link/abcd1234"); the client's own configured
// web base URL supplies the scheme+host, the same pattern the referral
// module uses for its invite links. "/vote/..." was NOT used here — the web
// app already owns that path for its own contestSlug/contestantSlug voting
// pages (a separate, pre-existing voting surface — see vote-bridge skill),
// and Next.js refuses two different dynamic segment names at the same route
// position, so this needed its own non-colliding prefix.
type ShareResult struct {
	Token      string `json:"token"`
	Path       string `json:"path"`
	ShareCount int64  `json:"share_count"`
}

// ShareContestant records a share action and returns the token to build a
// link from, plus the contestant's fresh share count.
func (s *Service) ShareContestant(ctx context.Context, contestantID, sharerID string) (*ShareResult, error) {
	if err := notFoundIfBadUUID(contestantID); err != nil {
		return nil, err
	}
	e0, err := s.repo.GetRosterEntry(ctx, contestantID, "")
	if err != nil {
		return nil, err
	}
	if e0 == nil {
		return nil, ErrNotFound
	}
	token, err := s.repo.CreateShare(ctx, contestantID, sharerID)
	if err != nil {
		return nil, err
	}
	e, err := s.repo.GetRosterEntry(ctx, contestantID, "")
	if err != nil {
		return nil, err
	}
	shareCount := int64(0)
	if e != nil {
		shareCount = e.ShareCount
	}
	return &ShareResult{Token: token, Path: "/vote-link/" + token, ShareCount: shareCount}, nil
}

// ErrShareNotFound is returned when a share token does not resolve to any
// contestant — a bad/expired link, not a server error.
var ErrShareNotFound = errors.New("voting: share link not found")

// ResolveShare is the PUBLIC, unauthenticated lookup a share link's landing
// page uses to find out which contestant to show and deep-link to. No
// viewer, so LikedByMe is always false here — the landing page is for
// someone who has not signed in yet.
func (s *Service) ResolveShare(ctx context.Context, token string) (*RosterEntry, error) {
	contestantID, err := s.repo.ResolveShareToken(ctx, token)
	if err != nil {
		return nil, err
	}
	if contestantID == "" {
		return nil, ErrShareNotFound
	}
	e, err := s.repo.GetRosterEntry(ctx, contestantID, "")
	if err != nil {
		return nil, err
	}
	if e == nil {
		return nil, ErrShareNotFound
	}
	// The song belongs on the share landing page: the shared link IS how a voter
	// reaches an artist, and Open Mic's whole point is that the uploaded song is
	// what gets shared. Still public-safe — only statuses in
	// publiclyPlayableSongStatuses were ever selected, and the reader re-checks.
	return s.withVideo(s.withSong(s.withPhoto(e))), nil
}

// ErrNotContestant is returned when a caller asks for a contestant's supporters
// and is not that contestant.
var ErrNotContestant = errors.New("voting: only the contestant can see who voted for them")

// MyVotes returns the caller's own voting history.
func (s *Service) MyVotes(ctx context.Context, voterID, contestID string, paidOnly, freeOnly bool) ([]MyVote, error) {
	if voterID == "" {
		return nil, ErrNotContestant
	}
	list, err := s.repo.MyVotes(ctx, voterID, contestID, paidOnly, freeOnly)
	if err != nil {
		return nil, err
	}
	return s.withVotePhotos(list), nil
}

// Supporters returns who voted for a contestant — to that contestant only.
// The check is ownership, not membership or admin: a contestant may see their
// own supporters and nobody else's. A contestant row with no user_id (imported,
// or promoted from a registration that never linked an account) belongs to
// nobody, so nobody passes the check — which is the right answer rather than a
// list everybody can read.
func (s *Service) Supporters(ctx context.Context, callerID, contestantID string) ([]Supporter, error) {
	if err := notFoundIfBadUUID(contestantID); err != nil {
		return nil, err
	}
	ownerID, contestID, err := s.repo.ContestantOwner(ctx, contestantID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// No such contestant — not-found, same as the other contestant
			// reads, not a 500 from a raw driver error.
			return nil, ErrNotFound
		}
		return nil, err
	}
	if callerID == "" || ownerID == "" || ownerID != callerID {
		return nil, ErrNotContestant
	}
	return s.repo.Supporters(ctx, contestantID, contestID)
}

// MyVote returns a single vote receipt belonging to the caller.
func (s *Service) MyVote(ctx context.Context, voterID, voteID string) (*MyVote, error) {
	if voterID == "" {
		return nil, ErrNotFound
	}
	v, err := s.repo.MyVote(ctx, voterID, voteID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			// Not yours, or not a vote — the same answer either way.
			return nil, ErrNotFound
		}
		return nil, err
	}
	return s.withVotePhoto(v), nil
}

// Notifications returns the caller's derived voting activity feed. See the
// repository method for what this feed can and cannot report, and why.
func (s *Service) Notifications(ctx context.Context, userID string) ([]Notification, error) {
	if userID == "" {
		return []Notification{}, nil
	}
	return s.repo.Notifications(ctx, userID)
}

func (s *Service) createSupportTicket(ctx context.Context, ticket SupportTicket) (*SupportTicket, error) {
	svc := NewSupportService(s.repo.db)
	return svc.CreateSupportTicket(ctx, ticket)
}

func (s *Service) listSupportTickets(ctx context.Context, userID, status string, limit, offset int) ([]SupportTicket, error) {
	svc := NewSupportService(s.repo.db)
	return svc.ListSupportTickets(ctx, userID, status, limit, offset)
}

func (s *Service) getSupportTicket(ctx context.Context, userID, ticketID string) (*SupportTicket, error) {
	svc := NewSupportService(s.repo.db)
	return svc.GetSupportTicket(ctx, userID, ticketID)
}

func (s *Service) updateSupportTicket(ctx context.Context, userID, ticketID, status, priority, description string) (*SupportTicket, error) {
	svc := NewSupportService(s.repo.db)
	return svc.UpdateSupportTicket(ctx, userID, ticketID, status, priority, description)
}

func (s *Service) addTicketMessage(ctx context.Context, userID, ticketID, message string, attachments []string) (*TicketMessage, error) {
	svc := NewSupportService(s.repo.db)
	return svc.AddTicketMessage(ctx, userID, ticketID, message, attachments)
}

func (s *Service) listTicketMessages(ctx context.Context, userID, ticketID string) ([]TicketMessage, error) {
	svc := NewSupportService(s.repo.db)
	return svc.ListTicketMessages(ctx, userID, ticketID)
}

// Contest mirrors a row of public.connect_contests. Status is one of
// draft|open|closed. PaidVoteKobo is the price of ONE paid vote unit in kobo
// (0 = paid voting disabled for the contest).
type Contest struct {
	ID                string     `json:"id"`
	Title             string     `json:"title"`
	Description       *string    `json:"description,omitempty"`
	Status            string     `json:"status"`
	PaidVoteKobo      int64      `json:"paid_vote_kobo"`
	FreeVotesPerUser  int        `json:"free_votes_per_user"`
	VelocityPerMinute int        `json:"velocity_per_minute"`
	OpensAt           *time.Time `json:"opens_at,omitempty"`
	ClosesAt          *time.Time `json:"closes_at,omitempty"`
	CreatedAt         time.Time  `json:"created_at"`
	RulesText         string     `json:"rules_text,omitempty"`
	BannerImageURL    string     `json:"banner_image_url,omitempty"`
	LogoURL           string     `json:"logo_url,omitempty"`
	// Slug is the public.contests record this voting contest was mirrored from,
	// and the key the admin console's contest editor patches ('' when the row was
	// created straight into connect_contests and has no such record).
	Slug string `json:"slug,omitempty"`

	// PrizeText is the contest's headline "price to be won" — the free text the
	// admin console writes to public.contests.prize_pool. It has no column of its
	// own here because the legacy row already owns it and 20261223000000 preserves
	// id across the two planes, so the mirror row can read it (see prizeTextColumn).
	// Omitted when empty: mobile hides the whole prize block rather than rendering
	// an empty section.
	PrizeText string `json:"prize_text,omitempty"`
	// Prizes is the per-position ladder from public.voting_contest_prizes, lowest
	// position first — the structured form of the same promise. Detail reads only:
	// the list query would need a join or an N+1 to fill it, and a card does not
	// show the ladder.
	Prizes []ContestPrize `json:"prizes,omitempty"`

	// Roster/tally summary, populated by the LIST queries only (scanContestWithCounts)
	// so a client rendering a contest card does not have to fetch the whole roster to
	// show "N contestants / M votes" (which would be an N+1 across the list). The
	// detail read leaves both zero: it answers one contestant's tile through
	// GetRosterEntry, and the app derives the contest total by summing that roster, so
	// a second number for the same contest on the same payload is a disagreement
	// waiting to happen. Both are summed from public.contest_vote_tally, never from
	// connect_votes — see THE TALLY SOURCE in repo.go and migration 20273100000000.
	ContestantCount int   `json:"contestant_count"`
	TotalVotes      int64 `json:"total_votes"`

	// Locality: where a local contest belongs. '' on every contest that is not
	// local, and omitted from the payload so an unrelated card gains no keys.
	// These ride the mirror (20272000000000 carries them into
	// connect_contests), which is the only table this repository reads.
	LocalityState   string `json:"locality_state,omitempty"`
	LocalityLGA     string `json:"locality_lga,omitempty"`
	LocalityVillage string `json:"locality_village,omitempty"`
}

// ContestPrize is one row of public.voting_contest_prizes: what finishing at
// `position` wins. Read ascending by position (Repository.ListContestPrizes),
// because contest-details.tsx paints the first entry gold and labels it the winner —
// an unordered read hands the runner-up the top spot and nothing downstream can tell.
//
// ValueKobo is nil when the organizer described the prize without pricing it
// ("a management deal"), which the table explicitly allows; mobile then renders
// the description alone instead of a made-up amount.
type ContestPrize struct {
	Position    int    `json:"position"`
	Description string `json:"description"`
	ValueKobo   *int64 `json:"value_kobo,omitempty"`
}

// Vote mirrors a row of public.connect_votes (immutable). A free vote has
// paid=false and amount_kobo=0; a paid vote carries the ledger ref.
type Vote struct {
	ID             string    `json:"id"`
	ContestID      string    `json:"contest_id"`
	VoterID        string    `json:"voter_id"`
	OptionRef      string    `json:"option_ref"`
	Paid           bool      `json:"paid"`
	Quantity       int       `json:"quantity"`
	AmountKobo     int64     `json:"amount_kobo"`
	IdempotencyKey *string   `json:"-"`
	LedgerRef      *string   `json:"ledger_ref,omitempty"`
	CreatedAt      time.Time `json:"created_at"`
}

// ResultRow is one tallied option in a contest's results.
type ResultRow struct {
	OptionRef  string `json:"option_ref"`
	FreeVotes  int64  `json:"free_votes"`
	PaidVotes  int64  `json:"paid_votes"`
	TotalVotes int64  `json:"total_votes"`
}

// FreeVoteRequest is the body for POST /contests/:id/vote.
type FreeVoteRequest struct {
	OptionRef string `json:"optionRef" binding:"required"`
}

// PaidVoteRequest is the body for POST /contests/:id/paid-vote. Quantity is the
// number of paid vote units; the price-per-unit comes from the contest, never
// the client.
type PaidVoteRequest struct {
	OptionRef string `json:"optionRef" binding:"required"`
	Quantity  int    `json:"quantity"`
}

// Contest expiry loop: closes contests whose voting deadline has passed.
// Nothing ever moved a contest to 'ended'. A finished contest stayed 'active',
// so /api/v1/contests kept listing it and the connect_contests mirror kept it
// 'open' — ListContests then served it to the phone with a LIVE badge. Votes
// were still refused correctly (votingOpen checks the closes_at window, not just
// the status), so this was never a money bug, but every finished contest went on
// advertising itself as running.
// Scheduling decision: the repo has NO pg_cron (the one cron.schedule line in
// supabase/migrations is commented out) and NO asynq periodic scheduler — the
// house pattern for periodic work is a background ticker goroutine
// (symptomsearch.StartRetentionPurge, orchestration.StartReconScheduler). This
// mirrors that pattern.
// The work itself is the SECURITY DEFINER SQL function
// public.close_expired_contests() (migration 20261227000000), service_role-
// executable only; this loop merely invokes it on a schedule.

// DefaultExpiryInterval is how often expired contests are swept. Hourly rather
// than daily: a contest that ends at 09:00 should not still read LIVE at 20:00,
// and the statement is a cheap indexed no-op when nothing has expired.
const DefaultExpiryInterval = time.Hour

// StartExpiryCloser runs close_expired_contests once at startup and then every
// `every` until ctx is cancelled.
// Multi-instance safe: the UPDATE is guarded on status IN ('active','upcoming')
// and a past deadline, so a row can only transition once. Concurrent runs are
// redundant, never harmful — the second sees no matching rows.
func StartExpiryCloser(ctx context.Context, db *pgxpool.Pool, every time.Duration) {
	if db == nil {
		return
	}
	if every <= 0 {
		every = DefaultExpiryInterval
	}
	run := func() {
		cctx, cancel := context.WithTimeout(ctx, time.Minute)
		defer cancel()
		var closed int
		if err := db.QueryRow(cctx, `SELECT public.close_expired_contests()`).Scan(&closed); err != nil {
			// Logged, never fatal: a failed sweep leaves contests reading LIVE for
			// another interval — not a reason to take the process down.
			log.Printf("[connect.voting] contest expiry sweep failed: %v", err)
			return
		}
		if closed > 0 {
			log.Printf("[connect.voting] contest expiry sweep: %d contest(s) past their deadline closed", closed)
		}
	}
	go func() {
		run()
		t := time.NewTicker(every)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-t.C:
				run()
			}
		}
	}()
}
