package transport

// The admin pooling surface (WP-C2): list / detail / void under
// /api/finance/admin/transport/pools, which the admin console calls directly (no proxy).
//
// This lives in its OWN file, not in admin.go, for two reasons: the coordinator is editing
// admin.go concurrently for an unrelated fix, and the pooling rail is the one part of the
// admin plane whose reads are derived rather than selected — a pool's settlement state and
// journal come from trip_pool_participants and ledger_entries, not from a column. Keeping it
// separate makes that dependency visible instead of buried among the CRUD handlers.
//
// Auth is the admin chain finance_routes.go already runs for this group (authenticated user
// → user_id → optional admin key → RBAC slug), and the slugs are the contract's own:
// `mobility.pooling.view` for the two reads, `mobility.pooling.manage` for the void. The
// service answers "who is this" only as the audit actor; nothing here trusts a body to name
// an admin.

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"

	"spotlight/backend/go-common/ginutil"
)

// PoolList is GET /admin/transport/pools → { pools, nextCursor }.
//
// `nextCursor` is always present and null on the last page, so the console's loop terminates
// on a value rather than on the absence of a key. An empty page answers 200 with `[]`, never
// 404: "no pools match" is an answer.
func (h *AdminHandler) PoolList(c *gin.Context) {
	exceptionOnly := false
	if s := strings.TrimSpace(c.Query("exceptionOnly")); s != "" {
		v, err := strconv.ParseBool(s)
		if err != nil {
			c.JSON(http.StatusBadRequest, gin.H{keyError: "exceptionOnly must be true or false", "code": CodeInvalidState})
			return
		}
		exceptionOnly = v
	}
	limit, _ := poolIntParam(c.Query("limit"))
	rows, next, err := h.svc.ListPools(c.Request.Context(), PoolAdminListQuery{
		State:         c.Query("state"),
		TripID:        c.Query("tripId"),
		ExceptionOnly: exceptionOnly,
		Limit:         limit,
		Cursor:        c.Query("cursor"),
	})
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pools": rows, "nextCursor": next})
}

// PoolDetail is GET /admin/transport/pools/:id → PoolAdminDetail, including
// `journalEntries`.
//
// That key is the reason this handler exists: the console renders a ledger trail per pool,
// and before it the screen could only say the endpoint does not return journalEntries yet.
// A 404 here means the pool id is not one this platform has, which is exactly what the
// operator needs to know before escalating.
func (h *AdminHandler) PoolDetail(c *gin.Context) {
	d, err := h.svc.PoolDetail(c.Request.Context(), c.Param("id"))
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, d)
}

type poolVoidBody struct {
	Reason string `json:"reason"`
}

// PoolVoid is POST /admin/transport/pools/:id/void → { pool, releasedKobo }.
//
// The reason is mandatory and lands in the audit event verbatim, which is why an empty body
// is a 400 instead of a defaulted string: a void an operator cannot explain later is the
// thing this endpoint exists to prevent. A SETTLED pool answers 409 — its commission is
// already revenue and belongs to the refund rail — and a pool that is already CANCELLED
// answers 409 rather than posting a second release for money already returned.
func (h *AdminHandler) PoolVoid(c *gin.Context) {
	var body poolVoidBody
	if err := c.ShouldBindJSON(&body); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{keyError: "a void needs a reason of at least 3 characters", "code": CodeInvalidState})
		return
	}
	pool, released, err := h.svc.VoidPool(c.Request.Context(), ginutil.UserID(c), c.Param("id"), body.Reason, ginutil.IdempotencyKey(c))
	if err != nil {
		respondPoolErr(c, err)
		return
	}
	c.JSON(http.StatusOK, gin.H{"pool": pool, "releasedKobo": released})
}
