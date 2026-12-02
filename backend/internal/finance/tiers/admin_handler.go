package tiers

import (
	"context"
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"spotlight/backend/go-common/httperr"
)

// TierReader is the read seam AdminGetTier needs (satisfied by *Service).
type TierReader interface {
	GetUserTier(ctx context.Context, userID string) (Tier, error)
}

// noProfileMessage is module-authored copy, not a driver string: Sanitize passes
// 4xx text through verbatim only when it carries no internal signature, so this
// stays the sentence an admin reads.
const noProfileMessage = "this account has no wallet profile, so no tier is recorded"

// AdminGetTier handles GET /finance/admin/tiers/:user_id (read-only).
// It returns the RAW tier and limits; interpretation is the caller's:
// Tier 0 limits 0/0 = wallet disabled, Tier 3 limits 0/0 = unlimited.
//
// Tier comes from user_profiles.kyc_tier, so an account with no user_profiles row
// makes the SELECT return zero rows. That is a data state, not a server fault:
// it answers 404 with the reason instead of a 500 "internal server error", which
// the admin user page showed as an unexplained failure for every such account
// (seed and imported platform_users rows, and any signup whose profile insert
// failed). Wallet/debit gates still fail closed — Service.GetUserTier returns Tier0
// with a non-nil error unchanged, and only this admin read interprets it.
func AdminGetTier(r TierReader) gin.HandlerFunc {
	return func(c *gin.Context) {
		t, err := r.GetUserTier(c.Request.Context(), c.Param("user_id"))
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				c.JSON(http.StatusNotFound, gin.H{"error": httperr.Sanitize(c, http.StatusNotFound, noProfileMessage)})
				return
			}
			c.JSON(http.StatusInternalServerError, gin.H{"error": httperr.Msg(c, http.StatusInternalServerError, err)})
			return
		}
		cfg := GetConfig(t)
		c.JSON(http.StatusOK, gin.H{
			"tier":                int(t),
			"dailyDebitLimitKobo": cfg.DailyDebitLimitKobo,
			"maxBalanceKobo":      cfg.MaxBalanceKobo,
		})
	}
}
