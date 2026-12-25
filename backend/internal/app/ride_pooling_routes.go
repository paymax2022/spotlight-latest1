package app

// Ride pooling's wiring (WP-C2): the flag publication, the invite link origin, the sweep
// cadence opt-in, and the 22 routes contracts/transport.openapi.yaml declares under the
// mobility-pooling, mobility-driver and mobility-admin tags.
//
// Why a separate file: every other feature rail that outgrew a handful of lines got one
// (see wireTransportCardDirect in transport_card_direct.go), and the coordinator is editing
// finance_routes.go concurrently for an unrelated fix — one call site there, everything else
// here. The registration idiom is the one the sibling /mobility/rides/:id routes use: same
// auth-gated `finance` group, same `mob`/`drv` prefixes, the same admin chain
// (mapsAuth → requireUserID → RequireAdmin) with a per-route RBAC slug, and a
// log.Println at the end of the block so a boot says which rails came up.
//
// The flag gates the MOUNT, exactly as design §7 says ("FEATURE_RIDE_POOLING_ENABLED … gates
// route mounting and the driver accept-sharing action"). The service re-checks the same
// flag on every operation, so a deployment where the mount and the dial disagree still
// refuses; the two gates are not each other's backup by accident, they are the entry point
// and the money path respectively.

import (
	"log"
	"time"

	"github.com/gin-gonic/gin"

	"spotlight/backend/internal/config"
	"spotlight/backend/internal/middleware"
	"spotlight/backend/internal/services"
	"spotlight/backend/internal/transport"
)

// Pooling ops-board perms, seeded and granted by
// supabase/migrations/20273000000001_transport_pooling_rbac.sql — keep these strings in
// exact sync with that migration, as with the other mobility slugs.
const (
	poolingViewPerm   = "mobility.pooling.view"   // pool list + pool detail (reads)
	poolingManagePerm = "mobility.pooling.manage" // void (the only money-touching admin action)
)

// wireRidePooling publishes the pooling dials and mounts the declared routes.
//
// It is called unconditionally from registerFinanceRoutes (inside the transport block, where
// `h` and `ta` exist), because the DIALS must be published even when the routes stay down:
// EligibilityQuery.PoolingEnabled and CommissionHoldInput.PoolingEnabled read the same
// atomics, and WP-B fails the pool channel closed on a lie. With the flag off this function
// sets the dials and mounts nothing, so every pooling path 404s — which is the rollback the
// runbook describes, and why the sweep is the other exit for pools that already exist.
func wireRidePooling(cfg config.Config, rbac services.RBACService, mob, mobPublic, drv, adminTr *gin.RouterGroup, h *transport.Handler, ta *transport.AdminHandler) {
	// Before any route is mounted and before StartStuckSettlementReconciler is reached: the
	// reconciler's pooling tick is opt-in through the cadence call below, and the eligibility
	// gate needs the truth from the first request.
	transport.SetPoolingFlags(cfg.FeatureRidePoolingEnabled, cfg.FeatureRidePoolingShadowEnabled, cfg.FeatureRidePoolingDiscoveryEnabled)
	// The cleartext invite link is minted once, at creation, from the web origin; nothing
	// re-derives it afterwards because only its SHA-256 is stored.
	transport.SetPoolInviteBaseURL(cfg.WebAppBaseURL)

	// Opt the two pooling sweeps in (they ride the existing transport reconciler goroutine,
	// not a third one). A seat held past its join window is user-visible, so the expiry tick
	// is faster than the ride reconcile; the pool grace is its own dial for the same reason.
	//
	// ABOVE the flag check, deliberately: the call IS the opt-in (pool_settlement.go), and
	// the sweeps are the rollback's exit. With the flag off every pooling route is down, so
	// an OPEN pool with a commuter's money behind it can only be closed by the expiry sweep,
	// and a stranded settlement only by the other one. Gating this dial on the flag meant a
	// rollback left those pools and those holds in place forever — admin_pooling.go:875-881
	// already documents the sweep as "the other exit … what the rollback runbook relies on",
	// and the mount was silently taking it away. Neither sweep consults poolFeatureEnabled;
	// both only touch rows a pool already has.
	//
	// The reason it used to sit inside the flag block was a database that never applied the
	// trip_pools migration: ticking there logged 42P01 once a minute forever. That is now
	// answered by the sweep itself — one log line and the reconciler closes its pool branch
	// (transport/service.go runPools), so a never-enabled deployment stays quiet and a
	// rolled-back one keeps draining.
	transport.SetPoolSweepCadence(
		time.Duration(envInt("POOL_EXPIRY_SWEEP_INTERVAL_SECONDS", 60))*time.Second,
		time.Duration(envInt("POOL_SETTLE_GRACE_MINUTES", 10))*time.Minute,
	)
	if !cfg.FeatureRidePoolingEnabled {
		return
	}

	// Rider: the trip-scoped rail. /rides/:id/pooling answers {pooling:null} for a ride that
	// was never offered for sharing, which is what the mobile screen branches on.
	mob.GET("/rides/:id/pooling", h.RidePooling)
	mob.POST("/rides/:id/pooling/consent", h.RidePoolingConsent)
	mob.POST("/rides/:id/pooling/share", h.RidePoolingShare)

	// Rider: discovery and admission. nearby is its own flag (FEATURE_RIDE_POOLING_DISCOVERY)
	// and the service refuses it with 403 POOL_NOT_AUTHORIZED when that dial is off, so the
	// route exists but the answer is honest — a 404 here would look like a broken deep link.
	mob.GET("/pools/nearby", h.NearbyPools)
	// The caller's own live seats. Deliberately gated on the feature flag alone, not on
	// discovery: turning off "show me strangers' rides" must not strand a commuter who already
	// holds a seat, and nearby cannot serve that case anyway because it only lists OPEN pools
	// with a free seat (ride_pooling_routes' own SQL note, poolNearbySQL).
	mob.GET("/pools/mine", h.MyPoolSeats)
	mob.GET("/pools/:id/preview", h.PoolPreviewHandler)
	mob.POST("/pools/:id/join", h.PoolJoin)

	// Rider: invites. The created invite's `url` is single-use-by-construction: the token is
	// returned once and only its hash is stored.
	mob.POST("/pools/:id/invites", h.PoolCreateInvite)
	mob.DELETE("/pools/:id/invites/:inviteId", h.PoolRevokeInvite)
	mob.GET("/pool-invites/:token", h.PoolResolveInvite)
	// The same resolve, unauthenticated. The web landing page the invite URL points at is
	// opened by a commuter who may not have an account or a session yet, and on the authed
	// group that stranger got a 401 on a link that promised them a seat. The token IS the
	// credential here (32 bytes, single-use, SHA-256 at rest, TTL-clamped to the pool's own
	// join window), exactly as /mobility/public/track/:token works for live share. An empty caller
	// means identified:false — a Go-side gate, never a wire field — so other riders' ids are not
	// projected (pooling_service.go:987) and names come back through poolPublicName (:976-981).
	mobPublic.GET("/pool-invites/:token", h.PoolResolveInvite)

	// Rider (organiser A): the request queue and the two exit edges.
	mob.GET("/pools/:id/requests", h.PoolRequests)
	mob.POST("/pools/:id/requests/:participantId/decide", h.PoolDecide)
	mob.POST("/pools/:id/withdraw", h.PoolWithdraw)
	mob.POST("/pools/:id/close", h.PoolClose)

	// Driver. accept-sharing is the action the flag names explicitly (design §7): it is the
	// one move that both makes a pool visible to strangers and reserves the commission.
	// Object-level ownership (is this trip mine?) is answered by the service, not by the
	// route prefix, exactly as the solo /driver/trips/:id rail already works.
	drv.POST("/trips/:id/pooling/participants/:participantId/verify-pin", h.DriverVerifyParticipantPin)
	drv.POST("/trips/:id/accept-sharing", h.DriverAcceptSharing)
	drv.POST("/trips/:id/decline-sharing", h.DriverDeclineSharing)
	drv.GET("/pools/:id", h.DriverPoolDetail)

	// Admin console (the umbrella /api/finance/admin/transport group already carries the
	// auth chain; these add the pooling slugs and nothing else). Void is the only
	// money-touching action, so it is the only one that needs .manage.
	adminTr.GET("/pools", middleware.RequirePermission(rbac, poolingViewPerm), ta.PoolList)
	adminTr.GET("/pools/:id", middleware.RequirePermission(rbac, poolingViewPerm), ta.PoolDetail)
	adminTr.POST("/pools/:id/void", middleware.RequirePermission(rbac, poolingManagePerm), ta.PoolVoid)

	log.Println("[finance] ride pooling routes registered (rider 14 + 1 public resolve, driver 4, admin 3)")
}
