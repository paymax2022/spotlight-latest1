package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"spotlight/backend/go-common/httperr"
	"spotlight/backend/internal/config"
	"spotlight/backend/internal/domain"
	"spotlight/backend/internal/middleware"
	"spotlight/backend/internal/otp"
	"spotlight/backend/internal/services"
)

type AuthHandler struct {
	attributeReferral ReferralAttributor
	auth              services.AuthService
	rbac              services.RBACService
	audit             services.AuditService

	// Optional session-hardening collaborators (#19). Nil unless wired and the
	// feature flag is on; Login degrades gracefully when absent.
	sessions         services.SessionService
	sessionHardening bool

	// Optional server-issued OTP. Nil unless FEATURE_OTP_EMAIL_ENABLED is on and
	// fully configured; Register behaves exactly as before when absent.
	issueOTP OTPIssuer

	// loginMFA turns a successful password check into a second-factor challenge
	// instead of a session. Off unless FEATURE_OTP_LOGIN_MFA_ENABLED is on AND an
	// issuer exists — a challenge nobody can be sent a code for would lock every
	// user out.
	loginMFA bool

	// verifyOTP and setPassword complete a code-based password reset. Nil leaves
	// ResetPassword refusing, which is what it should have been doing all along.
	verifyOTP   OTPVerifier
	setPassword services.PasswordSetter

	// issueTicket/redeemTicket carry "the code was correct" from the verify step
	// to the set-password step; resolveIdentifier maps email-or-phone to the
	// account email. See the password-reset block below.
	issueTicket       OTPTicketIssuer
	redeemTicket      OTPTicketRedeemer
	resolveIdentifier IdentifierResolver

	// signupGate replaces GoTrue's sign_in_sign_ups limit, which the admin
	// creation path does not enforce. Nil when registration still goes through
	// /auth/v1/signup, where GoTrue applies it itself.
	signupGate SignupGate

	// signupConsent files the T&C / marketing answers from a registration into the
	// durable consent ledger. Nil simply records nothing.
	signupConsent SignupConsenter
}

func NewAuthHandler(auth services.AuthService, rbac services.RBACService, audit services.AuditService) *AuthHandler {
	return &AuthHandler{auth: auth, rbac: rbac, audit: audit}
}

// ReferralAttributor attributes a freshly-created account to a referrer (or to
// the house). Injected as a function because the referral service needs the pgx
// pool, which is built AFTER this handler — the same reason WithSessions exists.
type ReferralAttributor func(ctx context.Context, userID, referralCode string) error

// WithReferralAttribution wires signup attribution. Without it registration still
// works and simply does not attribute, which is how it behaved before.
func (h *AuthHandler) WithReferralAttribution(fn ReferralAttributor) *AuthHandler {
	h.attributeReferral = fn
	return h
}

// WithSessions enables session issuance + suspicious-login evaluation on Login.
func (h *AuthHandler) WithSessions(sessions services.SessionService, enabled bool) *AuthHandler {
	h.sessions = sessions
	h.sessionHardening = enabled
	return h
}

// OTPIssuer sends a verification code to a freshly-registered address.
// A function rather than the otp.Service itself, for the same reason
// ReferralAttributor is: the service needs the shared pgx pool, which is built
// after this handler.
type OTPIssuer func(ctx context.Context, email, name, purpose string, ip string) error

// WithOTPIssuer makes Register send our own verification code.
// Without it Register is unchanged and verification stays entirely with Supabase
// Auth, which is the shipped behaviour.
func (h *AuthHandler) WithOTPIssuer(fn OTPIssuer) *AuthHandler {
	h.issueOTP = fn
	return h
}

// SignupGate reports whether another registration may be attempted from ip.
// It stands in for GoTrue's sign_in_sign_ups budget, which /auth/v1/admin/users
// does not apply. Backed by Postgres rather than the in-process
// middleware.AuthRateLimiter that also guards this route: that one is per
// PROCESS, so every replica grants the full allowance independently, which is
// not what the limit it replaces did.
type SignupGate func(ctx context.Context, ip string) (allowed bool, err error)

// WithSignupGate wires the cross-replica signup budget.
func (h *AuthHandler) WithSignupGate(g SignupGate) *AuthHandler {
	h.signupGate = g
	return h
}

// SignupConsents is what the applicant answered, plus the provenance that turns an
// answer into evidence. IP arrives raw: the ledger stores a hash, never an address
// (see user_consents.ip_hash and the deliberate absence of addresses in this file's
// log lines), so hashing belongs with the writer that owns the column.
type SignupConsents struct {
	Terms     bool
	Marketing bool
	UserAgent string
	IP        string
}

// SignupConsenter records the sign-up consents of a freshly-created account into
// public.user_consents. A function for the same reason ReferralAttributor is: the
// write needs the shared pgx pool, which is built after this handler. The ledger is
// append-only and fail-closed — no row already means not consented — so this is
// called only when something was granted, and only for a real user id. Never the
// duplicate-address decoy.
type SignupConsenter func(ctx context.Context, userID string, in SignupConsents) error

// WithSignupConsent wires consent recording into registration. Without it Register
// behaves exactly as it shipped: an unchecked consent is a client-side gate, not a
// server-side precondition.
func (h *AuthHandler) WithSignupConsent(fn SignupConsenter) *AuthHandler {
	h.signupConsent = fn
	return h
}

// OTPVerifier redeems a code. Injected for the same ordering reason as
// OTPIssuer.
type OTPVerifier func(ctx context.Context, email, purpose, code, ip string) error

// WithOTPVerifier wires code redemption into the password-reset completion.
func (h *AuthHandler) WithOTPVerifier(fn OTPVerifier) *AuthHandler {
	h.verifyOTP = fn
	return h
}

// OTPTicketIssuer mints the single-use proof that a reset code was correct.
type OTPTicketIssuer func(ctx context.Context, email, purpose string) (string, error)

// OTPTicketRedeemer spends that proof.
type OTPTicketRedeemer func(ctx context.Context, email, purpose, ticket, ip string) error

// IdentifierResolver turns what the user typed (an email, or a phone number in
// any common Nigerian format) into the account email, or "" when there is none.
// Phone lookups happen server-side and the email is never returned to the
// caller: a public phone-to-email endpoint would let anyone harvest addresses.
type IdentifierResolver func(ctx context.Context, identifier string) string

// WithOTPTickets splits password reset into "check the code" and "set the
// password". Without it ResetPassword refuses, because it has nothing to prove
// the code was ever checked.
func (h *AuthHandler) WithOTPTickets(issue OTPTicketIssuer, redeem OTPTicketRedeemer) *AuthHandler {
	h.issueTicket = issue
	h.redeemTicket = redeem
	return h
}

// WithIdentifierResolver lets password reset accept a phone number.
func (h *AuthHandler) WithIdentifierResolver(fn IdentifierResolver) *AuthHandler {
	h.resolveIdentifier = fn
	return h
}

// WithLoginMFA makes a correct password produce a code challenge rather than a
// session. Ignored without an issuer: a challenge with no way to receive a code
// is a locked door for every user at once.
func (h *AuthHandler) WithLoginMFA(enabled bool) *AuthHandler {
	h.loginMFA = enabled
	return h
}

// WithPasswordSetter enables the code-based half of password reset.
func (h *AuthHandler) WithPasswordSetter(p services.PasswordSetter) *AuthHandler {
	h.setPassword = p
	return h
}

// mfaActive reports whether Login should challenge instead of returning tokens.
func (h *AuthHandler) mfaActive() bool { return h.loginMFA && h.issueOTP != nil }

func asStr(v any) string {
	if s, ok := v.(string); ok {
		return s
	}
	return ""
}

func asIntFromAny(v any) int {
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case float64:
		return int(n)
	}
	return 0
}

// deviceFingerprint derives a stable, non-PII device hint from request headers.
func deviceFingerprint(c *gin.Context) string {
	ua := strings.TrimSpace(c.Request.UserAgent())
	if fp := strings.TrimSpace(c.GetHeader("X-Device-Fingerprint")); fp != "" {
		return fp
	}
	if ua == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(ua))
	return hex.EncodeToString(sum[:])[:32]
}

func (h *AuthHandler) Register(c *gin.Context) {
	var in domain.RegisterRequest
	if err := c.ShouldBindJSON(&in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid payload"})
		return
	}
	// Signup budget. Only present when registration takes the admin path — on
	// /auth/v1/signup GoTrue applies its own, and a second one here would halve
	// the shipped allowance.
	// Checked BEFORE the account is created, and fails CLOSED: a limiter that
	// answers "allowed" when its store is unreachable reports protection it is
	// not providing.
	if h.signupGate != nil {
		allowed, gerr := h.signupGate(c.Request.Context(), c.ClientIP())
		if gerr != nil {
			log.Printf("[auth] register: signup budget could not be evaluated, refusing: %v", gerr)
			c.JSON(http.StatusTooManyRequests, gin.H{
				"success": false, "code": "signup_rate_limited",
				"error": "Too many registration attempts. Please try again shortly.",
			})
			return
		}
		if !allowed {
			h.audit.LogAction("", "", "register.rate_limited", "auth", "user", "", nil,
				map[string]any{"ip": c.ClientIP()}, c.ClientIP(), c.Request.UserAgent(), "medium")
			c.JSON(http.StatusTooManyRequests, gin.H{
				"success": false, "code": "signup_rate_limited",
				"error": "Too many registration attempts. Please try again shortly.",
			})
			return
		}
	}

	res, err := h.auth.RegisterUser(c.Request.Context(), in)
	if err != nil {
		h.audit.LogAction("", "", "register.failed", "auth", "user", "", nil, map[string]any{"email": in.Email}, c.ClientIP(), c.Request.UserAgent(), "medium")

		// Signups-closed is a project-wide policy, not a fact about this
		// address, so saying so leaks nothing. Every other failure stays generic
		// and unconditional — confirming "already registered" would let anyone
		// test which addresses have accounts — while pointing at the real next
		// steps (sign in / reset password) without confirming either applies.
		if errors.Is(err, services.ErrSignupDisabled) {
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"code":    "signup_disabled",
				"error":   "New registrations are currently closed. Please try again later.",
			})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "We couldn't create this account. Try signing in if you have one, or use Forgot Password — otherwise, double-check your details and try again."})
		return
	}

	// A decoy result means the address already has an account (the service
	// detected GoTrue's email_exists answer). The response below must stay
	// indistinguishable from a fresh unverified signup — any difference is an
	// account-existence oracle — so it is rendered by the same code. Only the
	// side effects differ: no referral attribution against a fabricated user id,
	// and an honest audit action instead of "register.success". The verification
	// code still goes out — the message claims one was emailed, and a real owner
	// who forgot they registered can redeem it to get in.
	if res.AlreadyExisted {
		h.audit.LogAction("", "", "register.duplicate", "auth", "user", "", nil,
			map[string]any{"email": in.Email, "userType": in.UserTypeOrDefault()}, c.ClientIP(), c.Request.UserAgent(), "medium")
	} else {
		// Attribution never blocks signup: the account exists, and a referral credit is
		// not worth failing a registration over. Idempotent on referred_user_id, so a
		// retry is safe.
		if h.attributeReferral != nil && res.UserID != "" {
			if err := h.attributeReferral(c.Request.Context(), res.UserID, in.ReferralCode); err != nil {
				log.Printf("[auth] register: referral attribution failed for %s: %v", res.UserID, err)
			}
		}

		// Consents, same branch and same contract as attribution above: only for a
		// real account, and never at the cost of the registration. This is the one
		// moment the platform gets an explicit answer to "did you accept the terms",
		// so it is recorded while the request that carries it is still here — a
		// client-side call afterwards cannot work on the OTP path, where no session
		// exists yet and an authenticated write would 401 for every new user.
		if h.signupConsent != nil && res.UserID != "" && (in.AcceptsTerms || in.MarketingOptIn) {
			if err := h.signupConsent(c.Request.Context(), res.UserID, SignupConsents{
				Terms:     in.AcceptsTerms,
				Marketing: in.MarketingOptIn,
				UserAgent: c.Request.UserAgent(),
				IP:        c.ClientIP(),
			}); err != nil {
				// No address here either. The user id is enough to find the account
				// in the ledger, and an access log of who consented to what is a list.
				log.Printf("[auth] register: consent recording failed for %s: %v", res.UserID, err)
			}
		}

		h.audit.LogAction(res.UserID, res.UserID, "register.success", "auth", "user", res.UserID, nil,
			map[string]any{"email": in.Email, "userType": in.UserTypeOrDefault()}, c.ClientIP(), c.Request.UserAgent(), "info")
	}

	needsVerification := res.NeedsVerification()
	message := "Registration successful. Enter the code we emailed you to verify your account."
	if !needsVerification {
		message = "Registration successful."
	}

	// Best-effort, exactly like referral attribution above: THE ACCOUNT ALREADY
	// EXISTS. Failing the response here would send the user back to a register
	// form that answers "registration failed" for an account that is genuinely
	// theirs — the worst outcome available. A user who receives no code can ask
	// for one at POST /api/auth/otp/request, which is rate-limited the same way.
	// ⚠️ While Supabase's own confirmation mailer is enabled on the project, a
	// registering user receives TWO codes from two systems, and each is redeemed
	// at a different endpoint. Turning that mailer off is a prerequisite for
	// enabling FEATURE_OTP_EMAIL_ENABLED anywhere real — see
	// docs/runbooks/otp-email-brevo.md.
	if needsVerification && h.issueOTP != nil {
		if err := h.issueOTP(c.Request.Context(), in.Email, in.FullNameOrJoin(), otp.PurposeVerifyEmail, c.ClientIP()); err != nil {
			// No address in the log line: an access log of addresses is a user list.
			log.Printf("[auth] register: verification code could not be issued for user %s: %v", res.UserID, err)
		}
	}

	// The session is carried in THREE shapes on purpose, exactly as Login does:
	// each existing client reads it differently and none should have to change.
	//   session.access_token  — the prod mobile app
	//   tokens.accessToken    — the web gateway's historic shape
	//   access_token          — apps/mobile-starter, which reads it alongside user
	body := gin.H{
		"success":           true,
		"message":           message,
		"needsVerification": needsVerification,
		"user":              gin.H{"id": res.UserID, "email": res.Email, "fullName": in.FullNameOrJoin()},
		"session":           gin.H{"access_token": res.AccessToken, "refresh_token": res.RefreshToken},
		"tokens":            gin.H{"accessToken": res.AccessToken, "refreshToken": res.RefreshToken},
		"access_token":      res.AccessToken,
		"refresh_token":     res.RefreshToken,
	}
	c.JSON(http.StatusCreated, body)
}

// loginTypedIdentifier returns what the caller actually sent, for sentences
// that have to talk about the user's own input ("No account found for …").
//
// It is deliberately NOT the resolved account email: a phone sign-in resolves
// server-side, and echoing the address behind a number would turn the error
// message into the lookup endpoint this design refuses to publish. Truncated
// because the value is user-controlled and ends up rendered on the client.
func loginTypedIdentifier(in domain.LoginRequest) string {
	id := strings.TrimSpace(in.Identifier)
	if id == "" {
		id = strings.TrimSpace(in.Email)
	}
	if id == "" {
		return "your email or phone number"
	}
	if r := []rune(id); len(r) > 120 {
		return string(r[:120])
	}
	return id
}

func (h *AuthHandler) Login(c *gin.Context) {
	var in domain.LoginRequest
	if err := c.ShouldBindJSON(&in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid payload"})
		return
	}
	out, err := h.auth.LoginUser(c.Request.Context(), in)
	if err != nil {
		// LoginUser wraps its errors with the identity it resolved before
		// failing — a phone identifier becomes the account email, and the
		// platform user id is attached once platform_users has answered — so
		// the login_activity row is attributable even on a refusal
		// (E2E-AUTH-007). Falling back to in.Email preserves direct-email
		// callers whose identifier was never resolved.
		failUserID, failEmail := "", in.Email
		if fail, ok := errors.AsType[*services.LoginFailureError](err); ok {
			failUserID = fail.UserID
			if fail.Email != "" {
				failEmail = fail.Email
			}
		}
		// Correct password, unverified address. Answered distinctly so the client
		// can route the user to enter their code instead of reporting a wrong
		// password. See ErrEmailNotConfirmed for why this does not leak account
		// existence.
		if errors.Is(err, services.ErrEmailNotConfirmed) {
			h.audit.LogLogin(failUserID, failEmail, "failed", "email_not_confirmed", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"code":    "email_not_confirmed",
				"error":   "Your email address has not been verified yet.",
			})
			return
		}
		// GoTrue was unreachable/degraded — the service never reached a
		// credential verdict and counted NO strike. This must not look like a
		// wrong password (E2E-FR-049). The row is written too — an outage window
		// is exactly what forensics needs to reconstruct — but with the honest
		// "upstream_error" reason rather than a false invalid_credentials
		// (failure_reason is free text; only status is CHECK-constrained).
		if errors.Is(err, services.ErrAuthUnavailable) {
			h.audit.LogLogin(failUserID, failEmail, "failed", "upstream_error", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusServiceUnavailable, gin.H{
				"success": false,
				"code":    "auth_unavailable",
				"error":   "Sign-in is temporarily unavailable. Please try again shortly.",
			})
			return
		}
		// Everything below is ADR-PR1163: one status, one code and one plain
		// sentence per cause. Each sentence names the thing that is actually
		// wrong, because "invalid credentials" told a locked, suspended,
		// unregistered or mistyped user that their password was wrong — and they
		// responded by retrying a correct password until the lockout deepened.
		//
		// The identifier echoed back is always WHAT THE USER TYPED, never the
		// resolved account email: a phone sign-in must not hand out the address
		// behind the number.
		typed := loginTypedIdentifier(in)
		switch {
		case errors.Is(err, services.ErrInvalidIdentifier):
			h.audit.LogLogin(failUserID, failEmail, "failed", "invalid_identifier", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusBadRequest, gin.H{
				"success": false,
				"code":    "invalid_identifier",
				"error":   "Enter a valid email address or phone number.",
			})
			return
		case errors.Is(err, services.ErrAmbiguousIdentifier):
			h.audit.LogLogin(failUserID, failEmail, "failed", "ambiguous_identifier", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusBadRequest, gin.H{
				"success": false,
				"code":    "ambiguous_identifier",
				"error":   "That phone number is linked to more than one account. Sign in with your email address instead.",
			})
			return
		case errors.Is(err, services.ErrAccountNotFound):
			h.audit.LogLogin(failUserID, failEmail, "failed", "account_not_found", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusUnauthorized, gin.H{
				"success": false,
				"code":    "account_not_found",
				"error":   "No account found for " + typed + ". Check you typed it correctly, or create an account.",
			})
			return
		case errors.Is(err, services.ErrAccountLockedByAdmin):
			// No expiry to wait for — the admin console's "Lock User" action sets
			// status=locked with locked_until NULL. Saying "try again in N
			// minutes" here would send the user back at intervals forever.
			h.audit.LogLogin(failUserID, failEmail, "failed", "account_locked_by_support", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusLocked, gin.H{
				"success": false,
				"code":    "account_locked_by_support",
				"error":   "Your account is locked by our team. Contact support to have it reviewed.",
			})
			return
		case errors.Is(err, services.ErrAccountLocked):
			var until time.Time
			var locked *services.AccountLockedError
			if errors.As(err, &locked) {
				until = locked.Until
			}
			// Counted in minutes rather than printed as a clock time: the API
			// runs in UTC and the user does not, so "locked until 22:20" is a
			// different wall clock for them and reads as a lie.
			minutesLeft := 1
			if d := time.Until(until); d > 0 {
				minutesLeft = int(math.Ceil(d.Minutes()))
			}
			h.audit.LogLogin(failUserID, failEmail, "failed", "account_locked", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusLocked, gin.H{
				"success": false,
				"code":    "account_locked",
				// Deliberately no "reset your password to unlock it now": a
				// successful reset does NOT clear failed_login_attempts/locked_until
				// (ResetPassword never touches platform_users), so promising that
				// here would be a second lie on top of the one being fixed. The
				// lock does expire, so the countdown is the honest instruction.
				// Reported separately as a defect worth fixing.
				"error": "Account locked for " + typed + " after too many failed sign-in attempts. Try again in " +
					strconv.Itoa(minutesLeft) + " minutes.",
			})
			return
		case errors.Is(err, services.ErrAccountSuspended):
			h.audit.LogLogin(failUserID, failEmail, "failed", "account_suspended", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"code":    "account_suspended",
				"error":   "This account is suspended. Contact support to have it reviewed.",
			})
			return
		case errors.Is(err, services.ErrAccountClosed):
			h.audit.LogLogin(failUserID, failEmail, "failed", "account_closed", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusForbidden, gin.H{
				"success": false,
				"code":    "account_closed",
				"error":   "This account was closed. You can create a new one with the same email address.",
			})
			return
		case errors.Is(err, services.ErrIdentityRecordMissing):
			// GoTrue accepted the password but platform_users has no row, so the
			// suspension/lock gate could not run and the session was withheld.
			// That is data drift, not a credential problem — never phrase it as
			// one, and never let it look like the user's fault.
			log.Printf("[auth] login: identity record missing for user %q (session withheld)", failUserID)
			h.audit.LogLogin(failUserID, failEmail, "failed", "identity_record_missing", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusInternalServerError, gin.H{
				"success": false,
				"code":    "account_record_missing",
				"error":   "We can't load your account right now. Try again, or contact support.",
			})
			return
		case errors.Is(err, services.ErrIncorrectPassword):
			remaining := 0
			var wrong *services.WrongPasswordError
			if errors.As(err, &wrong) {
				remaining = wrong.AttemptsRemaining
			}
			reason := "incorrect_password"
			// The exit gets named because the same sentence covers two people: one
			// who mistyped, and one whose sign-up was a decoy because the address
			// already had an account (auth_service.go AlreadyExisted) and so has
			// never had this password stored. "Try again" sends the second one back
			// to the same dead end; the reset path is the way out for both, and it
			// says the same thing either way, so nothing new is disclosed.
			message := "Incorrect password for " + typed + "."
			if remaining > 0 {
				message += " " + strconv.Itoa(remaining) + " attempts left before the account locks."
			}
			message += " Use Forgot password to reset it."
			h.audit.LogLogin(failUserID, failEmail, "failed", reason, c.ClientIP(), c.Request.UserAgent(), map[string]any{})
			c.JSON(http.StatusUnauthorized, gin.H{
				"success": false,
				"code":    "incorrect_password",
				"error":   message,
			})
			return
		}
		// Anything unclassified keeps the historic 401. A cause this switch does
		// not know about must not be dressed up as one it does — but neither may
		// a KNOWN cause land here, which is what
		// TestLogin_AnswersEachCauseWithItsOwnMessage pins.
		h.audit.LogLogin(failUserID, failEmail, "failed", "invalid_credentials", c.ClientIP(), c.Request.UserAgent(), map[string]any{})
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "invalid credentials"})
		return
	}

	// Strip the internal hints BEFORE any branch can return `out` to a client —
	// they must never reach the caller regardless of which flags are on.
	loginUserID, _ := out["__user_id"].(string)
	resolvedEmail, _ := out["__email"].(string)
	delete(out, "__user_id")
	delete(out, "__email")

	// Success is attributed the same way the failure paths are: the resolved
	// account identity, not the raw request fields — identifier logins carry
	// no email (E2E-AUTH-007).
	h.audit.LogLogin(loginUserID, resolvedEmail, "success", "", c.ClientIP(), c.Request.UserAgent(), map[string]any{})

	// Second factor. The password was correct, so GoTrue already minted a
	// session in `out` — it is DISCARDED and a fresh one is minted on code
	// redemption (parking it would mean persisting live tokens while waiting
	// on an email). Fails CLOSED: if the code cannot be sent, no session is
	// returned — an email outage is a total login outage. See the runbook.
	if h.mfaActive() {
		if resolvedEmail == "" {
			// Nothing to send to. Refusing beats returning a session that the
			// second factor was supposed to gate.
			log.Printf("[auth] login: MFA is on but no account email was resolved")
			c.JSON(http.StatusServiceUnavailable, gin.H{
				"success": false, "code": "mfa_send_failed",
				"error": "We could not send your sign-in code. Please try again shortly.",
			})
			return
		}
		if err := h.issueOTP(c.Request.Context(), resolvedEmail, "", otp.PurposeLogin, c.ClientIP()); err != nil {
			log.Printf("[auth] login: second-factor code could not be issued: %v", err)
			c.JSON(http.StatusServiceUnavailable, gin.H{
				"success": false,
				"code":    "mfa_send_failed",
				"error":   "We could not send your sign-in code. Please try again shortly.",
			})
			return
		}
		// No tokens in this response, deliberately: a client that reads
		// access_token opportunistically must not find one here.
		c.JSON(http.StatusOK, gin.H{
			"success":     true,
			"mfaRequired": true,
			"purpose":     otp.PurposeLogin,
			"message":     "Enter the code we emailed you to finish signing in.",
		})
		return
	}

	// Session hardening (#19): issue a tracked session + run suspicious-login
	// detection. Gated by the feature flag; never blocks a valid login.
	if h.sessionHardening && h.sessions != nil {
		userID := loginUserID
		lc := services.LoginContext{
			IPAddress:         c.ClientIP(),
			UserAgent:         c.Request.UserAgent(),
			DeviceFingerprint: deviceFingerprint(c),
		}
		if userID != "" {
			// Evaluate suspicious signals BEFORE recording this device as known.
			_, _ = h.sessions.EvaluateLogin(userID, in.Email, lc)
			tokens := services.IssuedTokens{
				AccessToken:  asStr(out["access_token"]),
				RefreshToken: asStr(out["refresh_token"]),
				ExpiresIn:    asIntFromAny(out["expires_in"]),
			}
			_, _ = h.sessions.IssueSession(userID, tokens, lc)
		}
	}

	c.JSON(http.StatusOK, gin.H{"success": true, "session": out})
}

func (h *AuthHandler) Me(c *gin.Context) {
	u, ok := middleware.GetAuthenticatedUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "unauthenticated"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "user": u})
}

// Logout revokes the caller's session server-side (E2E-SEC-055): the bearer
// token goes to GoTrue's /auth/v1/logout so the session stops validating, and
// the tracked auth_sessions row is revoked when session hardening is on (it is
// the enforcement gate for locally-verified tokens). A GoTrue outage still
// answers 200 — the client's local logout must not depend on upstream health —
// but the failure is logged and carried in the audit row.
func (h *AuthHandler) Logout(c *gin.Context) {
	u, ok := middleware.GetAuthenticatedUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "unauthenticated"})
		return
	}
	token := c.GetString(middleware.AuthTokenContextKey)
	if token == "" {
		if ah := strings.TrimSpace(c.GetHeader("Authorization")); strings.HasPrefix(strings.ToLower(ah), "bearer ") {
			token = strings.TrimSpace(ah[7:])
		}
	}
	revoked := false
	if token != "" {
		if err := h.auth.LogoutUser(token); err != nil {
			log.Printf("[auth] logout: GoTrue session revoke failed for user %s: %v", u.ID, err)
		} else {
			revoked = true
		}
		if h.sessionHardening && h.sessions != nil {
			if sess, err := h.sessions.ValidateAccess(c.Request.Context(), token); err == nil && sess != nil {
				_ = h.sessions.RevokeOne(u.ID, u.ID, sess.ID, "logout")
			}
		}
	}
	h.audit.LogAction(u.ID, u.ID, "logout", "auth", "session", "", nil,
		map[string]any{"upstream_revoked": revoked}, c.ClientIP(), c.Request.UserAgent(), "info")
	c.JSON(http.StatusOK, gin.H{"success": true, "message": "Logged out"})
}

// ── Password reset (emailed one-time code; no reset link) ─────────────────────
//
//  1. POST /request-password-reset       {identifier}                         -> code emailed
//  2. POST /verify-password-reset-otp    {identifier, code}                   -> {resetToken}
//  3. POST /reset-password               {identifier, resetToken, newPassword}
//
// The code is checked in step 2, before the new-password form is shown. Step 2
// converts it into a single-use resetToken (see otp.IssueTicket) so that step 3
// does not need the code again: the code stays single-use, and "verify" and
// "set password" can be separate screens.
//
// Every step answers the same way whether or not an account exists. A phone
// number that matches no account is handled with a placeholder address, so it
// travels the same code path and costs the same as one that does.

// noAccountAddress stands in for an identifier that resolved to no account. It is
// not a deliverable address (the .invalid TLD is reserved by RFC 6761) and no code
// or ticket is ever stored under it, so every check against it fails exactly as a
// wrong code does.
const noAccountAddress = "no-account@reset.invalid"

// resolveResetEmail maps the identifier to an account email, or "" for none.
func (h *AuthHandler) resolveResetEmail(ctx context.Context, identifier string) string {
	id := strings.TrimSpace(identifier)
	if id == "" {
		return ""
	}
	if h.resolveIdentifier != nil {
		return h.resolveIdentifier(ctx, id)
	}
	if services.LooksLikeEmail(id) {
		return strings.ToLower(id)
	}
	return ""
}

// identifierOf reads the identifier from a request, accepting the older "email"
// key so a client that has not been updated keeps working.
func identifierOf(identifier, email string) string {
	if strings.TrimSpace(identifier) != "" {
		return identifier
	}
	return email
}

// resetUnavailable answers when server-issued codes are not wired. There is no
// link to fall back on any more, so saying "sent" would strand the user.
func resetUnavailable(c *gin.Context) {
	c.JSON(http.StatusServiceUnavailable, gin.H{
		"success": false, "error": "feature_disabled", "feature": "otp_email",
	})
}

func (h *AuthHandler) RequestPasswordReset(c *gin.Context) {
	if h.issueOTP == nil {
		resetUnavailable(c)
		return
	}
	var in struct {
		Identifier string `json:"identifier"`
		Email      string `json:"email"`
	}
	if err := c.ShouldBindJSON(&in); err == nil {
		email := h.resolveResetEmail(c.Request.Context(), identifierOf(in.Identifier, in.Email))
		// Product decision (ADR-PR801): THIS step tells the user when nothing matches,
		// so a mistyped address is caught here rather than after a code that never
		// comes. It deliberately discloses whether an email/phone is registered; the
		// per-IP reset limiter on this route is the only brake on harvesting. The
		// verify and reset steps still answer identically for every identifier.
		if h.accountMissing(c.Request.Context(), email) {
			c.JSON(http.StatusNotFound, gin.H{"success": false, "error": "account_not_found"})
			return
		}
		if email != "" {
			// Sent in the background so the response takes the same time whether
			// or not an account matched: a phone number that resolves would
			// otherwise be visibly slower (a mail provider round trip) than one
			// that does not, which is the enumeration oracle this endpoint avoids.
			// The caller cannot act on a failure anyway — the answer below is the
			// same either way — so it is logged, not returned.
			ip := c.ClientIP()
			parent := context.WithoutCancel(c.Request.Context())
			go func() {
				ctx, cancel := context.WithTimeout(parent, 30*time.Second)
				defer cancel()
				if err := h.issueOTP(ctx, email, "", otp.PurposePasswordReset, ip); err != nil {
					log.Printf("[auth] password reset: code could not be issued: %v", err)
				}
			}()
		}
	}
	// Always the same answer, whether or not the account exists.
	c.JSON(http.StatusOK, gin.H{"success": true, "message": "If an account matches, a reset code was sent to its email."})
}

// accountMissing reports that the identifier resolved to nothing, or to an
// address with no account. It is false whenever that cannot be established: no
// checker wired, or the lookup failed. An outage must not tell a real user their
// account does not exist, so it falls back to the neutral answer and sends.
func (h *AuthHandler) accountMissing(ctx context.Context, email string) bool {
	checker, ok := h.setPassword.(services.AccountChecker)
	if !ok || checker == nil {
		return false
	}
	if email == "" {
		return true
	}
	exists, err := checker.AccountExists(ctx, email)
	if err != nil {
		log.Printf("[auth] password reset: account lookup failed: %v", err)
		return false
	}
	return !exists
}

// resetCodeError maps an OTP failure to a response. Shared by the verify and
// reset steps so both speak the same vocabulary.
func resetCodeError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, otp.ErrTooManyAttempts), errors.Is(err, otp.ErrRateLimited):
		c.JSON(http.StatusTooManyRequests, gin.H{"success": false, "error": "too many attempts, request a new code"})
	case errors.Is(err, otp.ErrExpired):
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "code expired, request a new code"})
	default:
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid code"})
	}
}

// VerifyPasswordResetOTP — POST /api/auth/verify-password-reset-otp.
// Checks the emailed code and, only then, returns the resetToken that unlocks the
// set-password step. It does not change any password.
func (h *AuthHandler) VerifyPasswordResetOTP(c *gin.Context) {
	if h.verifyOTP == nil || h.issueTicket == nil {
		resetUnavailable(c)
		return
	}
	var in struct {
		Identifier string `json:"identifier"`
		Email      string `json:"email"`
		Code       string `json:"code"`
	}
	if err := c.ShouldBindJSON(&in); err != nil || strings.TrimSpace(in.Code) == "" ||
		strings.TrimSpace(identifierOf(in.Identifier, in.Email)) == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid request"})
		return
	}
	email := h.resolveResetEmail(c.Request.Context(), identifierOf(in.Identifier, in.Email))
	if email == "" {
		email = noAccountAddress
	}
	if err := h.verifyOTP(c.Request.Context(), email, otp.PurposePasswordReset, strings.TrimSpace(in.Code), c.ClientIP()); err != nil {
		resetCodeError(c, err)
		return
	}
	// The code is consumed. If the ticket cannot be minted the user must start
	// again, and is told so rather than shown a form that can never succeed.
	ticket, err := h.issueTicket(c.Request.Context(), email, otp.PurposePasswordReset)
	if err != nil {
		log.Printf("[auth] password reset: could not issue reset ticket: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{
			"success": false, "error": "could not continue, please request a new code"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "verified": true, "resetToken": ticket})
}

// ResetPassword — POST /api/auth/reset-password.
// Sets the new password. Requires the resetToken from VerifyPasswordResetOTP, so
// it can only be reached after the emailed code was checked.
func (h *AuthHandler) ResetPassword(c *gin.Context) {
	var in struct {
		Identifier  string `json:"identifier"`
		Email       string `json:"email"`
		ResetToken  string `json:"resetToken"`
		NewPassword string `json:"newPassword" binding:"required,min=8"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid payload"})
		return
	}
	if strings.TrimSpace(in.ResetToken) == "" || strings.TrimSpace(identifierOf(in.Identifier, in.Email)) == "" {
		c.JSON(http.StatusBadRequest, gin.H{
			"success": false,
			"error":   "Verify the code we emailed you first.",
		})
		return
	}
	if h.redeemTicket == nil || h.setPassword == nil {
		resetUnavailable(c)
		return
	}

	email := h.resolveResetEmail(c.Request.Context(), identifierOf(in.Identifier, in.Email))
	if email == "" {
		email = noAccountAddress
	}
	if err := h.redeemTicket(c.Request.Context(), email, otp.PurposePasswordReset, strings.TrimSpace(in.ResetToken), c.ClientIP()); err != nil {
		resetCodeError(c, err)
		return
	}

	// The ticket is spent. From here the caller must be told the truth about
	// whether their password actually changed.
	changed, err := h.setPassword.SetPassword(c.Request.Context(), email, in.NewPassword)
	if err != nil {
		if errors.Is(err, services.ErrAccountUnavailable) {
			c.JSON(http.StatusForbidden, gin.H{"success": false, "error": "account unavailable"})
			return
		}
		log.Printf("[auth] reset-password: could not set password: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{
			"success": false, "error": "could not reset your password, please request a new code"})
		return
	}
	// changed == false means no account for that address. Answered as success:
	// the request endpoint deliberately does not disclose whether an account
	// exists, and neither does this one.
	_ = changed

	h.audit.LogAction("", "", "password.reset", "auth", "user", "", nil, nil, c.ClientIP(), c.Request.UserAgent(), "high")
	c.JSON(http.StatusOK, gin.H{"success": true, "message": "Password reset successful"})
}

func (h *AuthHandler) ChangePassword(c *gin.Context) {
	u, ok := middleware.GetAuthenticatedUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "unauthenticated"})
		return
	}
	var in struct {
		CurrentPassword string `json:"currentPassword" binding:"required,min=8"`
		NewPassword     string `json:"newPassword" binding:"required,min=8"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid payload"})
		return
	}
	authz := c.GetHeader("Authorization")
	if len(authz) < 8 {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "missing bearer token"})
		return
	}
	if err := h.auth.ChangePassword(c.Request.Context(), authz[7:], in.CurrentPassword, in.NewPassword); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	h.audit.LogAction(u.ID, u.ID, "password.change", "auth", "user", u.ID, nil, nil, c.ClientIP(), c.Request.UserAgent(), "high")
	c.JSON(http.StatusOK, gin.H{"success": true, "message": "Password changed"})
}

func (h *AuthHandler) CompleteProfile(c *gin.Context) {
	u, ok := middleware.GetAuthenticatedUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "unauthenticated"})
		return
	}
	var in struct {
		ProfileType string         `json:"profileType" binding:"required"`
		Metadata    map[string]any `json:"metadata"`
	}
	if err := c.ShouldBindJSON(&in); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "invalid payload"})
		return
	}
	if err := h.auth.CompleteProfile(c.Request.Context(), u.ID, in.ProfileType, in.Metadata); err != nil {
		// ErrProfileStoreFailed wraps the raw PostgREST error body — table,
		// column and constraint names, which must never reach a client. The
		// detail goes to the log; the client gets a generic failure.
		if errors.Is(err, services.ErrProfileStoreFailed) {
			log.Printf("[auth] complete-profile: profile write failed for %s: %v", u.ID, err)
			c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "internal server error"})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	h.audit.LogAction(u.ID, u.ID, "profile.complete", "auth", "profile", u.ID, nil, map[string]any{"profileType": in.ProfileType}, c.ClientIP(), c.Request.UserAgent(), "info")
	c.JSON(http.StatusOK, gin.H{"success": true})
}

// SessionHandler exposes the self-service + admin session-management surface.
// Every route is gated behind FEATURE_SESSION_HARDENING_ENABLED (default OFF):
// when the flag is off, handlers return 503 feature-disabled (deny-by-default).
type SessionHandler struct {
	sessions services.SessionService
	audit    services.AuditService
	cfg      config.Config
}

func NewSessionHandler(sessions services.SessionService, audit services.AuditService, cfg config.Config) *SessionHandler {
	return &SessionHandler{sessions: sessions, audit: audit, cfg: cfg}
}

func (h *SessionHandler) featureGuard(c *gin.Context) bool {
	if !h.cfg.FeatureSessionHardeningEnabled {
		c.AbortWithStatusJSON(http.StatusServiceUnavailable, gin.H{"success": false, "error": "feature_disabled", "feature": "session_hardening"})
		return false
	}
	return true
}

// ListMySessions handles GET /api/auth/sessions — list the caller's own active sessions.
func (h *SessionHandler) ListMySessions(c *gin.Context) {
	// Auth BEFORE the flag check: answering feature_disabled first let an
	// unauthenticated probe learn whether session hardening is enabled.
	u, ok := middleware.GetAuthenticatedUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "unauthenticated"})
		return
	}
	if !h.featureGuard(c) {
		return
	}
	list, err := h.sessions.ListMySessions(u.ID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "could not load sessions"})
		return
	}
	out := make([]gin.H, 0, len(list))
	for _, s := range list {
		out = append(out, gin.H{
			"id":              s.ID,
			"device":          s.DeviceFingerprint,
			"ip":              s.IPAddress,
			"userAgent":       s.UserAgent,
			"rotationCounter": s.RotationCounter,
			"lastSeenAt":      s.LastSeenAt,
			"expiresAt":       s.ExpiresAt,
			"createdAt":       s.CreatedAt,
		})
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "sessions": out})
}

// RevokeMySession handles DELETE /api/auth/sessions/:id — revoke one of the caller's own sessions.
func (h *SessionHandler) RevokeMySession(c *gin.Context) {
	u, ok := middleware.GetAuthenticatedUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "unauthenticated"})
		return
	}
	if !h.featureGuard(c) {
		return
	}
	id := strings.TrimSpace(c.Param("id"))
	if err := h.sessions.RevokeOne(u.ID, u.ID, id, "self_revoke"); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": httperr.Msg(c, http.StatusBadRequest, err)})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "message": "session revoked"})
}

// RevokeMyAllSessions handles POST /api/auth/sessions/revoke-all — revoke all of the caller's sessions.
func (h *SessionHandler) RevokeMyAllSessions(c *gin.Context) {
	u, ok := middleware.GetAuthenticatedUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "unauthenticated"})
		return
	}
	if !h.featureGuard(c) {
		return
	}
	n, err := h.sessions.RevokeAll(u.ID, u.ID, "self_revoke_all")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "could not revoke sessions"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "revoked": n})
}

// AdminForceLogout handles POST /api/admin/users/:id/force-logout — admin revokes all of a user's sessions.
func (h *SessionHandler) AdminForceLogout(c *gin.Context) {
	actor, ok := middleware.GetAuthenticatedUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "unauthenticated"})
		return
	}
	if !h.featureGuard(c) {
		return
	}
	target := strings.TrimSpace(c.Param("id"))
	if target == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "user id required"})
		return
	}
	n, err := h.sessions.AdminForceLogout(actor.ID, target, "admin_force_logout")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "could not force logout"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "revoked": n})
}

// AdminForcePasswordReset handles POST /api/admin/users/:id/force-password-reset — admin forces a reset + revoke.
func (h *SessionHandler) AdminForcePasswordReset(c *gin.Context) {
	actor, ok := middleware.GetAuthenticatedUser(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"success": false, "error": "unauthenticated"})
		return
	}
	if !h.featureGuard(c) {
		return
	}
	target := strings.TrimSpace(c.Param("id"))
	if target == "" {
		c.JSON(http.StatusBadRequest, gin.H{"success": false, "error": "user id required"})
		return
	}
	if err := h.sessions.AdminForcePasswordReset(actor.ID, target, "admin_force_reset"); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "could not force password reset"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "message": "password reset enforced; sessions revoked"})
}
