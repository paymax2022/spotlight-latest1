package app

// Sign-up consent persistence for POST /api/auth/register.
//
// The table is not new: public.user_consents (FOOD-UAT-H-001) is an append-only,
// kind-keyed ledger where the newest row per (user_id, kind) is the effective state
// and the ABSENCE of a row means not consented. This file only adds a second writer
// for a second entry point. The first one lives in internal/restaurant/consent.go,
// behind authenticated routes for the food checkout; the two agree on the column
// semantics — status granted|withdrawn, source naming the entry point, and ip_hash
// holding a SHA-256 hex digest rather than an address, which is what lets a consent
// record double as evidence without becoming a location log.
//
// Written here rather than by reusing the restaurant Service on purpose: that Service
// carries food-order collaborators, and importing it to say "insert a row" would make
// the auth path depend on the Food module for a platform-wide concern. The table is
// generic; the dependency should be too.
//
// No mirror audit row, unlike restaurant's writer: registration already files
// register.success with the same user id (auth_handler.go), so a second event would
// count the same moment twice without adding a fact.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/internal/handlers"
)

// Consent kinds filed at sign-up. 'terms' is the PLATFORM terms and conditions —
// distinct from the referral module's 'earnings_terms', which is a different document
// in the versioned referral_consents table. 'marketing' intentionally reuses the
// existing kind constant from internal/restaurant (ConsentMarketing): one question,
// one answer, whichever screen asked it, so a mailer's eligibility check stays a
// single HasActiveConsent(user, "marketing").
const (
	ConsentTerms     = "terms"
	ConsentMarketing = "marketing"

	consentStatusGranted = "granted"
	consentSourceSignup  = "signup_mobile"
)

// NewSignupConsenter returns the writer auth_handler.Register calls for a
// registration that granted anything.
//
// Returns nil on a nil pool, and the handler then records nothing rather than failing
// signup — the same shape NewSignupAttributor uses, for the same reason: the shared
// pool is built after the auth handler, so this has to be assembled where the pool is.
func NewSignupConsenter(pool *pgxpool.Pool) handlers.SignupConsenter {
	if pool == nil {
		return nil
	}
	return func(ctx context.Context, userID string, in handlers.SignupConsents) error {
		if strings.TrimSpace(userID) == "" {
			return errors.New("signup consent: requires a user")
		}
		agent := strings.TrimSpace(in.UserAgent)
		ipHash := hashConsentIP(in.IP)

		// One statement per granted kind, and ONLY for granted kinds. A withdrawal
		// row here would be indistinguishable from a user who revoked earlier, and an
		// ungranted row would duplicate the no-row-is-already-false rule the reader
		// depends on.
		for _, kind := range consentKinds(in) {
			_, err := pool.Exec(ctx,
				`INSERT INTO user_consents (user_id, kind, status, source, user_agent, ip_hash)
				 VALUES ($1,$2,$3,NULLIF($4,''),NULLIF($5,''),NULLIF($6,''))`,
				userID, kind, consentStatusGranted, consentSourceSignup, agent, ipHash)
			if err != nil {
				// The account exists and the registration will still return 201, so a
				// retry cannot be assumed: name the kind and the user in the log for
				// whoever has to reconcile the ledger afterwards.
				log.Printf("[auth] register: consent %s could not be filed for %s: %v", kind, userID, err)
				return err
			}
		}
		return nil
	}
}

func consentKinds(in handlers.SignupConsents) []string {
	var kinds []string
	if in.Terms {
		kinds = append(kinds, ConsentTerms)
	}
	if in.Marketing {
		kinds = append(kinds, ConsentMarketing)
	}
	return kinds
}

func hashConsentIP(ip string) string {
	ip = strings.TrimSpace(ip)
	if ip == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(ip))
	return hex.EncodeToString(sum[:])
}
