package pooling

import (
	"errors"
	"fmt"
	"net/http"
)

// ErrorCode is the machine-readable `code` of the contract's PoolingError
// (contracts/transport.openapi.yaml → components.schemas.PoolErrorCode).
// The list below is that enum verbatim: nothing is invented here, and a
// handler must emit one of these twelve strings and nothing else.
type ErrorCode string

const (
	CodeNotFound                 ErrorCode = "POOL_NOT_FOUND"
	CodeNotAuthorized            ErrorCode = "POOL_NOT_AUTHORIZED"
	CodeFull                     ErrorCode = "POOL_FULL"
	CodeStaleVersion             ErrorCode = "POOL_STALE_VERSION"
	CodeStateConflict            ErrorCode = "POOL_STATE_CONFLICT"
	CodeExpired                  ErrorCode = "POOL_EXPIRED"
	CodeRouteInfeasible          ErrorCode = "POOL_ROUTE_INFEASIBLE"
	CodePaymentMethodUnsupported ErrorCode = "POOL_PAYMENT_METHOD_UNSUPPORTED"
	CodeConsentRequired          ErrorCode = "POOL_CONSENT_REQUIRED"
	CodeCommissionUnfunded       ErrorCode = "POOL_COMMISSION_UNFUNDED"
	CodeEligibilityUnknown       ErrorCode = "POOL_ELIGIBILITY_UNKNOWN"
	CodeInviteInvalid            ErrorCode = "POOL_INVITE_INVALID"
)

// ErrorCodes returns the contract enum in contract order. Used by the guard
// test that fails when the contract gains or drops a code.
func ErrorCodes() []ErrorCode {
	return []ErrorCode{
		CodeNotFound, CodeNotAuthorized, CodeFull, CodeStaleVersion, CodeStateConflict,
		CodeExpired, CodeRouteInfeasible, CodePaymentMethodUnsupported,
		CodeConsentRequired, CodeCommissionUnfunded, CodeEligibilityUnknown, CodeInviteInvalid,
	}
}

// HTTPStatus is the status the contract pairs with a code. Two codes appear
// under more than one status in transport.openapi.yaml; this returns the one
// used by the money-bearing route, and the caller may override Error.Status.
// Routes are named, never line-numbered, because the yaml numbering drifts:
//
//	POOL_CONSENT_REQUIRED — 422 on POST /mobility/pools/{id}/requests/{participantId}/decide
//	                        (the recomputed due exceeds the rider's authorisedMaxKobo, so the
//	                        higher charge needs fresh consent), 403 on
//	                        POST /mobility/rides/{id}/pooling/share (A never consented to sharing)
//	POOL_EXPIRED          — 409 on POST /mobility/pools/{id}/join, 410 once the pool row is gone
func (c ErrorCode) HTTPStatus() int {
	switch c {
	case CodeNotFound:
		return http.StatusNotFound
	case CodeNotAuthorized:
		return http.StatusForbidden
	case CodeFull, CodeStaleVersion, CodeStateConflict, CodeExpired:
		return http.StatusConflict
	case CodeInviteInvalid:
		return http.StatusGone
	case CodeCommissionUnfunded:
		return http.StatusPaymentRequired
	case CodeRouteInfeasible, CodePaymentMethodUnsupported, CodeConsentRequired, CodeEligibilityUnknown:
		return http.StatusUnprocessableEntity
	}
	return http.StatusInternalServerError
}

// Rule is a refusal name from the reference implementation (RideSharing.mjs),
// which is what contracts/fixtures/ride-pooling-golden.json `rejections` stores.
// Rules are kept separate from ErrorCode because the contract enum is narrower
// than the reference's rule set; every rule maps onto exactly one code.
type Rule string

const (
	RuleForbidden              Rule = "FORBIDDEN"
	RuleInvalidState           Rule = "INVALID_STATE"
	RuleDuplicateOrSelf        Rule = "DUPLICATE_OR_SELF"
	RuleRouteMismatch          Rule = "ROUTE_MISMATCH"
	RuleInsufficientCommission Rule = "INSUFFICIENT_COMMISSION"
	RuleInvalidBonus           Rule = "INVALID_BONUS"
	RuleInvalidCommission      Rule = "INVALID_COMMISSION"
	RuleInvalidNumber          Rule = "INVALID_NUMBER"
	RuleZeroFare               Rule = "ZERO_FARE"
	RuleNoPendingRequest       Rule = "NO_PENDING_REQUEST"
	RuleUnknownMember          Rule = "UNKNOWN_MEMBER"
	RuleFull                   Rule = "FULL"
)

// Code maps a reference rule onto the contract enum.
//
// The two remaining collisions are deliberate and filed as gaps in
// /tmp/ride/requests/wpA-pool-error-codes.md: DUPLICATE_OR_SELF has no code of
// its own, and ZERO_FARE / INVALID_* are quote-input refusals rather than route
// refusals. INSUFFICIENT_COMMISSION no longer collides with
// POOL_ELIGIBILITY_UNKNOWN: the contract gained POOL_COMMISSION_UNFUNDED (402)
// for a *known* balance that cannot fund the hold, which is exactly what the
// reference rule means, while POOL_ELIGIBILITY_UNKNOWN stays reserved for a
// balance that could not be read at all.
func (r Rule) Code() ErrorCode {
	switch r {
	case RuleForbidden:
		return CodeNotAuthorized
	case RuleInvalidState, RuleDuplicateOrSelf, RuleNoPendingRequest, RuleUnknownMember:
		return CodeStateConflict
	case RuleFull:
		return CodeFull
	case RuleRouteMismatch, RuleZeroFare, RuleInvalidBonus, RuleInvalidCommission, RuleInvalidNumber:
		return CodeRouteInfeasible
	case RuleInsufficientCommission:
		return CodeCommissionUnfunded
	}
	return CodeStateConflict
}

// Error is a pooling failure: the contract code, the HTTP status to answer
// with, and the reference rule that produced it.
type Error struct {
	Code   ErrorCode
	Status int
	Rule   Rule
	Reason string

	// CurrentVersion is the pool's state_version when known, so the client can
	// refetch instead of retrying the same body (PoolError.currentVersion).
	CurrentVersion    int64
	HasCurrentVersion bool
}

func (e *Error) Error() string {
	if e.Rule != "" {
		return fmt.Sprintf("%s: %s (%s)", e.Code, e.Reason, e.Rule)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Reason)
}

// Body is the JSON error response for PoolingError: {error, code} plus
// currentVersion when known. It can carry no float — every field is a string
// or an int64.
func (e *Error) Body() map[string]any {
	b := map[string]any{"error": e.Reason, "code": string(e.Code)}
	if e.HasCurrentVersion {
		b["currentVersion"] = e.CurrentVersion
	}
	return b
}

// newError builds a refusal carrying the contract code that maps to rule r.
func newError(r Rule, format string, args ...any) *Error {
	reason := fmt.Sprintf(format, args...)
	c := r.Code()
	return &Error{Code: c, Status: c.HTTPStatus(), Rule: r, Reason: reason}
}

// errCode builds a refusal for a code this package never derives from a rule
// (state-machine conditions owned by WP-C).
func errCode(c ErrorCode, format string, args ...any) *Error {
	return &Error{Code: c, Status: c.HTTPStatus(), Reason: fmt.Sprintf(format, args...)}
}

// WithCurrentVersion records the pool's observed state_version for the codes the
// contract says must carry it (POOL_STALE_VERSION, POOL_FULL), and returns e so
// a caller can build a refusal in one expression.
func (e *Error) WithCurrentVersion(v int64) *Error {
	e.CurrentVersion = v
	e.HasCurrentVersion = true
	return e
}

// NewError is the constructor WP-C uses for state-machine refusals this package
// cannot derive on its own (pool not OPEN, deadline passed, caller is not A).
func NewError(code ErrorCode, format string, args ...any) *Error {
	return errCode(code, format, args...)
}

// AsError extracts the pooling *Error behind any error, so a caller that has to
// render a refusal can always read Code/Status/Rule instead of re-parsing a
// string. A foreign error (from another package) is surfaced as
// POOL_STATE_CONFLICT with its message rather than dropped.
func AsError(err error) *Error {
	if err == nil {
		return nil
	}
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	return errCode(CodeStateConflict, "%s", err.Error())
}
