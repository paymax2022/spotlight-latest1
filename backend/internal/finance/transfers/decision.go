package transfers

import (
	"errors"
	"net/http"
	"strings"

	"spotlight/backend/go-common/fsm"
	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/tiers"
	"spotlight/backend/internal/services"
)

// Typed error sentinels for the money path.
// Each maps to an exact HTTP status in HTTPStatusForError so the handler never
// has to string-match. Iron rule: fail-closed — anything unrecognised is 500.

var (
	// ErrSelfTransfer — sender == recipient (422).
	ErrSelfTransfer = errors.New("transfers: self-transfer not allowed")
	// ErrRecipientNotFound — no Paymax user for the supplied phone (404).
	ErrRecipientNotFound = errors.New("transfers: recipient not found")
	// ErrAmbiguousRecipient — two or more accounts carry the same number (409).
	// Refusing is mandatory: a wallet credit cannot be clawed back, so guessing
	// between them risks paying a stranger permanently.
	ErrAmbiguousRecipient = errors.New("transfers: more than one account uses this phone number")
	// ErrInvalidAccount — a well-formed enquiry resolved to nothing: the
	// provider lookup found no such account (404).
	ErrInvalidAccount = errors.New("transfers: invalid bank account")
	// ErrInvalidAccountNumber — the request itself is malformed (bad NUBAN
	// shape or a missing destination field) → 400, distinct from the 404
	// lookup-miss sentinel above.
	ErrInvalidAccountNumber = errors.New("transfers: malformed bank account number or bank code")
	// ErrMissingIdempotencyKey — money mutation without an Idempotency-Key (400).
	ErrMissingIdempotencyKey = errors.New("transfers: Idempotency-Key required")
	// ErrInvalidAmount — non-positive kobo amount (400).
	ErrInvalidAmount = errors.New("transfers: amount must be a positive kobo integer")
	// ErrPinNotSet — money movement attempted before a transaction PIN exists (403).
	ErrPinNotSet = errors.New("transfers: transaction PIN not set")
	// ErrPinInvalid — wrong PIN supplied (403).
	ErrPinInvalid = errors.New("transfers: invalid transaction PIN")
	// ErrPinLocked — too many failed PIN attempts (403).
	ErrPinLocked = errors.New("transfers: transaction PIN locked — try again later")

	// ErrPinCurrentRequired fires when a PIN exists and the caller omitted the
	// current PIN. It must never reach pinStore.Verify: verifying "" fails and
	// burns one of the 5 lockout attempts — a client forgetting the field could
	// otherwise lock the user out entirely.
	ErrPinCurrentRequired = errors.New("transfers: current transaction PIN is required to change it")
	// ErrProviderUnavailable — no disbursement provider configured / all failed (502).
	ErrProviderUnavailable = errors.New("transfers: no disbursement provider available")
	// ErrIdempotencyKeyConflict — the caller's Idempotency-Key is already used
	// by ANOTHER account's transfer (409). Replay lookups are scoped to the
	// caller, so a foreign key cannot replay a stranger's transfer back; the
	// surviving unique-violation on insert is the durable proof of the clash.
	ErrIdempotencyKeyConflict = errors.New("transfers: idempotency key already used by another transfer")
	// ErrPayoutLegInFlight — a provider payout leg for this transfer is already
	// running under the per-transfer advisory lock (409). Surfaced by
	// claim-then-act retries so a concurrent duplicate can never double-call
	// the provider; it does NOT mean the transfer failed — the in-flight leg
	// will land it.
	ErrPayoutLegInFlight = errors.New("transfers: a payout attempt for this transfer is already in progress")
	// ErrPayoutAlreadyFired — the transfer is provider_initiated, meaning a
	// payout was ALREADY fired at the provider (provider_transfer_ref is the
	// receipt), and the provider does not report a confirmed failure. Refusing
	// to re-fire is the only safe answer: providers do not dedupe on our
	// reference, so a blind retry is a second real payout (409).
	ErrPayoutAlreadyFired = errors.New("transfers: payout already fired at provider — awaiting provider outcome; refusing to re-fire")
	// ErrPayoutAccountMissing — the stored transfer row carries no full
	// destination account number (written before bank_transfers.account_number
	// existed, so only last4 is on file). The payout leg fails closed on these:
	// sending the 4-digit fragment would wedge or misroute the payout, so the
	// row stays held for manual reconciliation (409).
	ErrPayoutAccountMissing = errors.New("transfers: full destination account number is not on file — held for reconciliation")
	// ErrUnknownProvider — the request named a payout rail the registry does not
	// have (400). This is a malformed request, not a lookup miss: bank_transfers
	// has a CHECK that still admits the retired 'monnify' value and
	// bank_transfer_recipients has no constraint on the column at all, so an
	// unguarded write persists a rail nothing can route. A stored provider the
	// registry cannot resolve makes service.go's payout re-fire refuse
	// permanently, with the debit already parked in suspense. The contracts
	// (openapi.yaml:3576, :3602) promise the API never writes such a value; this
	// sentinel is how that promise is kept.
	ErrUnknownProvider = errors.New("transfers: requested payment provider is not configured")
)

// errMap maps a money-path error to its acceptance-gate HTTP status (locked by
// the go-live gates). Unknown errors fall through to 500 — fail closed.
var errMap = httperr.New(http.StatusInternalServerError, // 500 — fail closed
	httperr.R(http.StatusUnprocessableEntity, ErrSelfTransfer),                                                                                             // 422
	httperr.R(http.StatusPaymentRequired, ledger.ErrInsufficientFunds),                                                                                     // 402
	httperr.R(http.StatusForbidden, tiers.ErrWalletDisabled, tiers.ErrDailyLimitExceeded),                                                                  // 403
	httperr.R(http.StatusNotFound, ErrRecipientNotFound, ErrInvalidAccount),                                                                                // 404
	httperr.R(http.StatusConflict, ErrAmbiguousRecipient, ErrIdempotencyKeyConflict, ErrPayoutLegInFlight, ErrPayoutAlreadyFired, ErrPayoutAccountMissing), // 409 — refuse, do not guess
	httperr.R(http.StatusBadRequest, ErrMissingIdempotencyKey, ErrInvalidAmount, ErrInvalidAccountNumber, ErrUnknownProvider),                              // 400
	httperr.R(http.StatusForbidden, ErrPinNotSet, ErrPinInvalid),                                                                                           // 403
	httperr.R(http.StatusBadRequest, ErrPinCurrentRequired),                                                                                                // 400 — malformed request, NOT a failed guess
	httperr.R(http.StatusForbidden, ErrPinLocked),                                                                                                          // 403
	httperr.R(http.StatusBadGateway, ErrProviderUnavailable),                                                                                               // 502
)

func HTTPStatusForError(err error) int {
	return errMap.Code(err)
}

// ErrorCode returns a stable machine-readable code for the API envelope.
func ErrorCode(err error) string {
	switch {
	case errors.Is(err, ErrSelfTransfer):
		return "self_transfer_not_allowed"
	case errors.Is(err, ledger.ErrInsufficientFunds):
		return "insufficient_funds"
	case errors.Is(err, tiers.ErrWalletDisabled):
		return "wallet_disabled"
	case errors.Is(err, tiers.ErrDailyLimitExceeded):
		return "daily_limit_exceeded"
	case errors.Is(err, ErrRecipientNotFound):
		return "recipient_not_found"
	case errors.Is(err, ErrAmbiguousRecipient):
		return "ambiguous_recipient"
	case errors.Is(err, ErrInvalidAccount):
		return "invalid_account"
	case errors.Is(err, ErrInvalidAccountNumber):
		return "invalid_account_number"
	case errors.Is(err, ErrMissingIdempotencyKey):
		return "idempotency_key_required"
	case errors.Is(err, ErrIdempotencyKeyConflict):
		return "idempotency_key_conflict"
	case errors.Is(err, ErrPayoutLegInFlight):
		return "payout_leg_in_flight"
	case errors.Is(err, ErrPayoutAlreadyFired):
		return "payout_already_fired"
	case errors.Is(err, ErrPayoutAccountMissing):
		return "payout_account_missing"
	case errors.Is(err, ErrInvalidAmount):
		return "invalid_amount"
	case errors.Is(err, ErrPinNotSet):
		return "pin_not_set"
	case errors.Is(err, ErrPinInvalid):
		return "pin_invalid"
	case errors.Is(err, ErrPinCurrentRequired):
		return "pin_current_required"
	case errors.Is(err, ErrPinLocked):
		return "pin_locked"
	case errors.Is(err, ErrProviderUnavailable):
		return "provider_unavailable"
	case errors.Is(err, ErrUnknownProvider):
		return "unknown_provider"
	default:
		return "internal_error"
	}
}

// ValidateWalletTransferRequest runs the DB-free pre-flight checks for a P2P
// transfer. Returns a typed sentinel so the handler maps it to the right status.
func ValidateWalletTransferRequest(req WalletTransferRequest) error {
	if strings.TrimSpace(req.IdempotencyKey) == "" {
		return ErrMissingIdempotencyKey
	}
	if req.AmountKobo <= 0 {
		return ErrInvalidAmount
	}
	if req.EffectiveRecipient() == "" {
		return ErrRecipientNotFound
	}
	return nil
}

// ValidateBankTransferRequest runs the DB-free pre-flight checks for a payout.
func ValidateBankTransferRequest(req BankTransferRequest) error {
	if strings.TrimSpace(req.IdempotencyKey) == "" {
		return ErrMissingIdempotencyKey
	}
	if req.AmountKobo <= 0 {
		return ErrInvalidAmount
	}
	if !looksLikeNUBAN(req.AccountNumber) || strings.TrimSpace(req.BankCode) == "" {
		// Malformed request shape → 400, not the 404 lookup-miss sentinel.
		return ErrInvalidAccountNumber
	}
	return nil
}

// ProviderIsRoutable decides whether a caller-supplied rail name may be used and
// therefore persisted. "" means "no preference — take the registry default" and is
// always allowed, so the money rails keep working for every client that omits the
// field. Any other spelling must be an exact match for a registered provider:
// disbursement.failoverOrder skips names it does not know, so an unregistered
// preferred rail does not fail the payout — it silently mislabels it. That is why
// the name is refused at the door instead of being normalized away.
//
// The comparison is deliberately strict (no TrimSpace, no EqualFold): a value
// written to the column has to round-trip back through registry.ByName on the
// payout and webhook paths, and a stored ' Paystack' would not.
func ProviderIsRoutable(registered []string, preferred string) bool {
	if preferred == "" {
		return true
	}
	for _, name := range registered {
		if name == preferred {
			return true
		}
	}
	return false
}

// looksLikeNUBAN does the cheap structural check (10 numeric digits). Full
// resolution still happens against the provider; this just rejects obvious junk
// before we touch the money path.
func looksLikeNUBAN(acct string) bool {
	acct = strings.TrimSpace(acct)
	if len(acct) != 10 {
		return false
	}
	for _, r := range acct {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// MaskPhone reveals only the trailing 4 digits of a phone number. Used by the
// resolve endpoint so a caller can confirm the recipient without learning the
// full number of an arbitrary user.
func MaskPhone(phone string) string {
	if len(phone) < 7 {
		return "****"
	}
	return strings.Repeat("*", len(phone)-4) + phone[len(phone)-4:]
}

// Recipient resolution.
// Stored phones are NOT normalised — the same subscriber appears as
// "8159491618", "08159491618" or "+2348159491618" depending on which signup
// path wrote the row. Matching the raw string meant a recipient simply could
// not be found unless the sender happened to type the stored spelling.

// RecipientCandidate is one user_profiles row the NSN lookup returned. Phone is
// the value as STORED, so the masked echo shows the recipient the number they
// actually registered.
type RecipientCandidate struct {
	UserID   string
	FullName string
	Phone    string
}

// NormalizeRecipientPhone reduces a phone number to its 10-digit national
// significant number. It delegates to services.NormalizePhone — the same
// function the sign-in path uses, so the two paths can never disagree about
// who owns a number. Returns "" for a non-Nigerian-mobile shape; callers MUST
// treat that as "no match".
func NormalizeRecipientPhone(raw string) string {
	return services.NormalizePhone(strings.TrimSpace(raw))
}

// ChooseRecipient picks the single account behind a normalised NSN.
// Re-normalises every row in Go rather than trusting the SQL filter. The index
// expression is right(digits,10), which will happily take the last ten digits
// of a fourteen-digit foreign number; NormalizeRecipientPhone rejects that
// shape. Go is authoritative, so a row it cannot normalise back to the
// requested NSN was never a real candidate and is discarded.
// Returns ErrAmbiguousRecipient — and a ZERO candidate — when two distinct
// accounts survive that check. Two accounts sharing a number is a data defect;
// resolving it by picking one would move money to a stranger irreversibly.
func ChooseRecipient(nsn string, rows []RecipientCandidate) (RecipientCandidate, error) {
	if nsn == "" {
		return RecipientCandidate{}, ErrRecipientNotFound
	}
	var match RecipientCandidate
	found := false
	for _, r := range rows {
		if NormalizeRecipientPhone(r.Phone) != nsn {
			continue // SQL matched more loosely than we do — not a candidate
		}
		if found && r.UserID != match.UserID {
			return RecipientCandidate{}, ErrAmbiguousRecipient
		}
		match, found = r, true
	}
	if !found {
		return RecipientCandidate{}, ErrRecipientNotFound
	}
	return match, nil
}

// ReversalEntry is the balanced pair that restores a user's wallet when a bank
// transfer fails or is reversed. The user-side entry is REVERSAL_DEBIT (which
// the ledger projection counts as +balance), the suspense-side is
// REVERSAL_CREDIT (drains the hold). Corrections are reversing entries only —
// we never UPDATE a balance or post a fresh CREDIT that would misread history.
type ReversalEntry struct {
	Reference         string
	IdempotencyKey    string
	AmountKobo        int64
	UserAccountID     string
	SuspenseAccountID string
	UserEntryType     ledger.EntryType
	SuspenseEntryType ledger.EntryType
	Description       string
}

// BuildReversalEntry constructs the reversing pair for a terminal (failed /
// reversed) bank transfer. The idempotency key is namespaced by terminal status
// so success vs fail can never collide and a duplicate webhook is a no-op at the
// ledger unique-constraint layer.
func BuildReversalEntry(reference, userAccountID, suspenseAccountID string, amountKobo int64, baseIdempotencyKey string, terminal BankTransferStatus) ReversalEntry {
	return ReversalEntry{
		Reference:         reference,
		IdempotencyKey:    baseIdempotencyKey + ":reversal:" + string(terminal),
		AmountKobo:        amountKobo,
		UserAccountID:     userAccountID,
		SuspenseAccountID: suspenseAccountID,
		UserEntryType:     ledger.EntryReversalDebit,
		SuspenseEntryType: ledger.EntryReversalCredit,
		Description:       "bank transfer reversal: " + string(terminal),
	}
}

// ClassifyWebhookStatus maps a Paystack transfer status string to our internal
// enum, and reports whether this status releases reserved funds (failed /
// reversed) and whether the status is one we recognise at all.
func ClassifyWebhookStatus(providerStatus string) (status BankTransferStatus, releasesFunds bool, known bool) {
	switch providerStatus {
	case "successful", "success":
		return BankTransferSuccessful, false, true
	case "failed", "failure":
		return BankTransferFailed, true, true
	case "reversed", "reversal":
		return BankTransferReversed, true, true
	default:
		return "", false, false
	}
}

// NextStatusOnProviderError returns the status a transfer should hold after the
// provider call errors during initiation. Funds stay reserved — never lost,
// never double-debited — until a webhook or reconciliation resolves it.
// For a wallet-source transfer the hold is funds_reserved; for a bank-source
// transfer that has already been funded into provider_clearing, the hold is
// funded (the clearing balance is the parked money).
func NextStatusOnProviderError(current BankTransferStatus) BankTransferStatus {
	if current == BankTransferFunded {
		return BankTransferFunded
	}
	return BankTransferFundsReserved
}

// Per-leg idempotency key derivation.
// Every money leg of a transfer derives a distinct idempotency key from the
// base key (or reference) suffixed by the leg name, so the ledger unique
// constraint makes a duplicate webhook a benign no-op and success vs reversal
// can never collide. These are pure and unit-tested.

// Leg names for the bank-transfer money path.
const (
	LegReserve  = "reserve"  // wallet→bank: DR wallet → CR suspense
	LegFund     = "fund"     // bank→bank: DR provider_clearing → CR suspense
	LegSettle   = "settle"   // success: DR suspense(amount) → CR settlement
	LegFeeRev   = "fee"      // success: DR suspense(fee) → CR paymax_revenue
	LegReversal = "reversal" // failure/reversed: restore source from suspense
)

// LegKey derives the per-leg idempotency key from a base key and the leg name.
func LegKey(base, leg string) string {
	return base + ":" + leg
}

// CanAdvanceBankToBank guards the bank→bank state machine. A transfer may only
// move forward along: awaiting_funding → funded → provider_initiated →
// successful, with failed/reversed reachable as terminal states. Returns false
// for an illegal (backwards or skipping) transition so the funding webhook can't
// re-fund or re-initiate. Equal states (idempotent replay) return false (no-op).
func CanAdvanceBankToBank(from, to BankTransferStatus) bool {
	return bankToBankMoves.Can(from, to)
}

var bankToBankMoves = fsm.Table[BankTransferStatus]{
	BankTransferAwaitingFunding:   fsm.Set(BankTransferFunded, BankTransferFailed, BankTransferReversed),
	BankTransferFunded:            fsm.Set(BankTransferProviderInitiated, BankTransferFailed, BankTransferReversed),
	BankTransferProviderInitiated: fsm.Set(BankTransferSuccessful, BankTransferFailed, BankTransferReversed),
}
