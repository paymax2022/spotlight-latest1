package handlers

// The admin overview: one call that answers "what needs me today?" across every
// module, instead of a dashboard that counts contestants.
// WHY THIS IS NOT A LOOP OVER A TEMPLATE. Each module spells its queue
// differently, and the differences are invisible until a filter silently matches
// nothing. Verified against the live CHECK constraints:
//	cf_withdrawals            'PENDING'                   (upper)
//	restaurant_withdrawals    'pending'                   (lower)
//	stays_property            'PENDING_REVIEW'            (upper)
//	stays_hotelier_kyb        'submitted'                 (lower)
//	referral_payouts          'queued'                    (not "pending" at all)
//	crypto_withdrawals        'requested','pending_review'
//	insurance_claim           'FNOL_SUBMITTED','UNDER_ASSESSMENT'
//	creator_payouts           'REQUESTED'                 (column is `state`)
//	escrow_disputes           'OPEN'   vs  disputes 'open'
// A generic WHERE status='pending' would report ZERO outstanding work for
// crowdfunding, stays, referrals, crypto, insurance and creators — a dashboard
// confidently showing an all-clear while the queues fill. Every predicate below
// is written per module and taken from that module's own constraint.
// UNKNOWN IS NOT ZERO. A query that fails (table absent on a partially migrated
// environment, permission denied, timeout) yields a nil value, which the console
// renders as "—". It must never render as 0: "nothing to do" and "we could not
// look" are opposite messages, and collapsing them is how an operations console
// starts lying.
// THE INCLUSION RULE — this registry is the whole standard. Anything an admin can
// be asked to DECIDE lives here, and nowhere else:
//   - IN:  a human must approve, reject, verify, publish, settle or moderate, and
//          a state machine is holding an item until they do.
//   - OUT: states waiting on the END USER ('needs_more_info', 'correction_requested',
//          'CHANGES_REQUESTED'), drafts never submitted, and pure volume metrics.
//   - A queue with no working screen is still registered, with AttnNote instead of
//     AttnHref — hiding it is how "not reported" becomes "assumed clear".
// Adding a review screen, a new approve endpoint, or a new module with a decision
// state therefore REQUIRES a row here; admin_overview_test.go pins the ledger so
// the omission fails CI rather than landing as a silent blind spot. The dashboard
// renders this list and adds nothing to "Needs attention" of its own.
// See docs/ops/admin-needs-attention-standard.md.

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	goredis "github.com/redis/go-redis/v9"

	"spotlight/backend/internal/domain"
	"spotlight/backend/internal/platform/buildinfo"
	"spotlight/backend/internal/services"
)

// queryTimeout caps EACH count independently. The whole endpoint is only as slow
// as its slowest query because they run concurrently, and one wedged table can
// never hold the dashboard hostage.
const overviewQueryTimeout = 4 * time.Second

// overviewConcurrency bounds simultaneous queries so a dashboard refresh cannot
// exhaust the shared pool that the money path also uses.
const overviewConcurrency = 8

type moduleSpec struct {
	Key      string
	Label    string
	Group    string
	Href     string
	Volume   string // human label for the headline number
	VolSQL   string
	Attn     string // human label for the work queue
	AttnSQL  string
	AttnHref string // the page where an admin RESOLVES the queue; "" only with AttnNote
	Severity string // "critical" (money/compliance) | "warn" (content/ops)
	// AttnNote is set INSTEAD of AttnHref when the queue is real but no working
	// review screen exists yet. The dashboard shows the count and this note rather
	// than a link to a page that cannot act (or to the legacy bridge).
	AttnNote string
}

// specs is the registry. Adding a module means adding one row — and verifying
// its predicate against that module's CHECK constraint, not assuming. Fields are
// NAMED on purpose: with positional literals, two swapped SQL strings compile and
// silently report each other's counts. admin_overview_test.go enforces that every
// status literal is accepted by its column and every link resolves to a real page.
//
// WHAT BELONGS HERE: a queue where a human admin must decide something, that has a
// screen able to resolve it. "Waiting on admin" is narrower than "not finished":
// a needs_more_info / CHANGES_REQUESTED row is waiting on the user, and a draft is
// not submitted yet — counting those would show work nobody can do.
var overviewSpecs = []moduleSpec{
	// ------------------------------- Money --------------------------------
	{Key: "kyc-verify", Label: "Identity verification", Group: "Money", Href: "/admin/finance",
		Volume: "Sessions approved", VolSQL: `SELECT count(*) FROM public.verification_session WHERE status='APPROVED'`,
		Attn: "Needs a human review", AttnSQL: `SELECT count(*) FROM public.verification_session WHERE status='NEEDS_REVIEW'`,
		AttnNote: "Verification is fully automated — no admin review surface (ADR-PR808)", Severity: "critical"},
	// FX KYC is a human decision: pending/review rows wait on a reviewer before the
	// customer's FX tier lifts. The queue is served by GET /api/finance/admin/fx/
	// verifications and decided from /admin/fx/kyc; without this row the dashboard
	// showed an all-clear while applications sat unreviewed.
	{Key: "fx-kyc", Label: "FX KYC", Group: "Money", Href: "/admin/fx/kyc",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.orch_fx_customer_verifications WHERE status='approved'`,
		Attn: "Awaiting review", AttnSQL: `SELECT count(*) FROM public.orch_fx_customer_verifications WHERE status IN ('pending','review')`,
		AttnHref: "/admin/fx/kyc", Severity: "critical"},
	{Key: "trading-kyc", Label: "Trading KYC", Group: "Money", Href: "/admin/trading/kyc",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.trading_kyc WHERE status='APPROVED'`,
		Attn: "Awaiting review", AttnSQL: `SELECT count(*) FROM public.trading_kyc WHERE status IN ('SUBMITTED','UNDER_REVIEW')`,
		AttnHref: "/admin/trading/kyc", Severity: "critical"},
	// The AI-trading fund's integrity sentinel. TWO rows for one table on purpose: "the fund
	// is closed to new deposits" and "nothing is still watching the fund" are different
	// incidents with different fixes, and one row would let a ticker that stopped read as a
	// healthy fund. Both read the durable singleton the sentinel writes — not one process's
	// memory — so neither signal disappears when the pod that learned it restarts.
	{Key: "trading-fund-halt", Label: "Trading fund halted", Group: "Money", Href: "/admin/trading/fund",
		Volume: "Open to deposits", VolSQL: `SELECT count(*) FROM public.trading_fund_health WHERE state='clean'`,
		Attn: "Fund closed by the integrity sentinel", AttnSQL: `SELECT count(*) FROM public.trading_fund_health WHERE state='halted'`,
		AttnHref: "/admin/trading/fund", Severity: "critical"},
	// The sentinel sweeps hourly, so anything past three hours is a stopped runner rather than
	// a slow one. The EXISTS keeps a deployment where the trading module was never used from
	// carrying a permanent warn tile: no orders means no member money to watch.
	{Key: "trading-sentinel", Label: "Fund integrity scan", Group: "Money", Href: "/admin/trading/fund",
		Volume: "Sentinel has reported", VolSQL: `SELECT count(*) FROM public.trading_fund_health WHERE state IN ('clean','halted')`,
		Attn: "No sweep in 3 hours", AttnSQL: `SELECT count(*) FROM public.trading_fund_health WHERE swept_at < now() - interval '3 hours' AND EXISTS (SELECT 1 FROM public.trading_fund_orders)`,
		AttnHref: "/admin/trading/fund", Severity: "warn"},
	{Key: "adjustments", Label: "Wallet adjustments", Group: "Money", Href: "/admin/payments-finance/adjustments",
		Volume: "Executed", VolSQL: `SELECT count(*) FROM public.admin_adjustments WHERE status='executed'`,
		Attn: "Awaiting a second approver", AttnSQL: `SELECT count(*) FROM public.admin_adjustments WHERE status='pending_approval'`,
		AttnHref: "/admin/payments-finance/adjustments", Severity: "critical"},
	{Key: "crowdfunding", Label: "Crowdfunding", Group: "Money", Href: "/admin/crowdfunding",
		Volume: "Disputes open", VolSQL: `SELECT count(*) FROM public.cf_disputes WHERE status IN ('OPEN','INVESTIGATING','ESCALATED')`,
		Attn: "Withdrawals pending", AttnSQL: `SELECT count(*) FROM public.cf_withdrawals WHERE status='PENDING'`,
		AttnHref: "/admin/crowdfunding/withdrawals", Severity: "critical"},
	{Key: "cf-review", Label: "Campaign review", Group: "Money", Href: "/admin/crowdfunding/review",
		Volume: "Live campaigns", VolSQL: `SELECT count(*) FROM public.campaigns WHERE review_status='ACTIVE'`,
		Attn: "Awaiting review", AttnSQL: `SELECT count(*) FROM public.campaigns WHERE review_status='PENDING_REVIEW'`,
		AttnHref: "/admin/crowdfunding/review", Severity: "warn"},
	{Key: "cf-featured", Label: "Featured requests", Group: "Money", Href: "/admin/crowdfunding/featured",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.cf_feature_requests WHERE status='APPROVED'`,
		Attn: "Awaiting a decision", AttnSQL: `SELECT count(*) FROM public.cf_feature_requests WHERE status='PENDING'`,
		AttnHref: "/admin/crowdfunding/featured", Severity: "warn"},
	{Key: "cf-refunds", Label: "Crowdfunding refunds", Group: "Money", Href: "/admin/crowdfunding/finance",
		Volume: "Refunded", VolSQL: `SELECT count(*) FROM public.cf_refund_requests WHERE status='REFUNDED'`,
		Attn: "Refund requests", AttnSQL: `SELECT count(*) FROM public.cf_refund_requests WHERE status='REFUND_REQUESTED'`,
		AttnHref: "/admin/crowdfunding/finance", Severity: "critical"},
	{Key: "cf-fraud", Label: "Crowdfunding fraud", Group: "Money", Href: "/admin/crowdfunding/fraud",
		Volume: "Resolved", VolSQL: `SELECT count(*) FROM public.cf_fraud_alerts WHERE status='RESOLVED'`,
		Attn: "Alerts to investigate", AttnSQL: `SELECT count(*) FROM public.cf_fraud_alerts WHERE status IN ('OPEN','INVESTIGATING')`,
		AttnHref: "/admin/crowdfunding/fraud", Severity: "critical"},
	{Key: "cf-compliance", Label: "Data-subject requests", Group: "Money", Href: "/admin/crowdfunding/compliance",
		Volume: "Completed", VolSQL: `SELECT count(*) FROM public.cf_data_requests WHERE status='COMPLETED'`,
		Attn: "Requests to fulfil", AttnSQL: `SELECT count(*) FROM public.cf_data_requests WHERE status IN ('PENDING','IN_PROGRESS')`,
		AttnHref: "/admin/crowdfunding/compliance", Severity: "critical"},
	// requested is a pre-park state; the page only acts on pending_review.
	{Key: "crypto", Label: "Crypto", Group: "Money", Href: "/admin/crypto",
		Volume: "Withdrawals confirmed", VolSQL: `SELECT count(*) FROM public.crypto_withdrawals WHERE status='confirmed'`,
		Attn: "Awaiting AML review", AttnSQL: `SELECT count(*) FROM public.crypto_withdrawals WHERE status='pending_review'`,
		AttnHref: "/admin/crypto/withdrawals", Severity: "critical"},
	{Key: "referral", Label: "Referrals", Group: "Money", Href: "/admin/referral",
		Volume: "Payouts paid", VolSQL: `SELECT count(*) FROM public.referral_payouts WHERE status='paid'`,
		Attn: "Payouts queued", AttnSQL: `SELECT count(*) FROM public.referral_payouts WHERE status='queued'`,
		AttnHref: "/admin/referral-rewards", Severity: "critical"},
	{Key: "referral-ambassadors", Label: "Referral ambassadors", Group: "Money", Href: "/admin/referral/ambassadors/queue",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.referral_ambassadors WHERE status='approved'`,
		Attn: "Applications", AttnSQL: `SELECT count(*) FROM public.referral_ambassadors WHERE status='applied'`,
		AttnHref: "/admin/referral/ambassadors/queue", Severity: "warn"},
	{Key: "referral-aml", Label: "Referral AML flags", Group: "Money", Href: "/admin/referral/compliance",
		Volume: "Cleared", VolSQL: `SELECT count(*) FROM public.referral_aml_flags WHERE status='cleared'`,
		Attn: "Flags to review", AttnSQL: `SELECT count(*) FROM public.referral_aml_flags WHERE status IN ('open','reviewing')`,
		AttnHref: "/admin/referral/compliance", Severity: "critical"},
	{Key: "payouts", Label: "Platform payouts", Group: "Money", Href: "/admin/payments-finance",
		Volume: "Completed", VolSQL: `SELECT count(*) FROM public.payouts WHERE status='completed'`,
		Attn: "Pending release", AttnSQL: `SELECT count(*) FROM public.payouts WHERE status='pending'`,
		AttnHref: "/admin/payments-finance", Severity: "critical"},
	{Key: "escrow", Label: "Social escrow", Group: "Money", Href: "/admin/social-escrow/dashboard",
		Volume: "Disputes resolved", VolSQL: `SELECT count(*) FROM public.escrow_disputes WHERE state='RESOLVED'`,
		Attn: "Disputes open", AttnSQL: `SELECT count(*) FROM public.escrow_disputes WHERE state='OPEN'`,
		AttnHref: "/admin/social-escrow/disputes", Severity: "critical"},
	{Key: "disputes", Label: "Disputes desk", Group: "Money", Href: "/admin/finance/disputes",
		Volume: "In review", VolSQL: `SELECT count(*) FROM public.disputes WHERE status='in_review'`,
		Attn: "Open, unassigned", AttnSQL: `SELECT count(*) FROM public.disputes WHERE status='open'`,
		AttnHref: "/admin/finance/disputes", Severity: "critical"},
	{Key: "insurance", Label: "Insurance claims", Group: "Money", Href: "/admin/insurance/dashboard",
		Volume: "Policies live", VolSQL: `SELECT count(*) FROM public.insurance_policy WHERE state='ACTIVE'`,
		Attn: "Claims to assess", AttnSQL: `SELECT count(*) FROM public.insurance_claim WHERE state IN ('FNOL_SUBMITTED','UNDER_ASSESSMENT')`,
		AttnHref: "/admin/insurance/claims", Severity: "critical"},

	// ------------------------------ Commerce ------------------------------
	// Business verification (KYB) and merchant onboarding. kyb_status is read RAW:
	// the onboarding page derives its own status in Go where draft and never-
	// submitted both read "pending", which would count work that does not exist.
	{Key: "restaurant-kyb", Label: "Restaurant business verification", Group: "Commerce", Href: "/admin/restaurant/onboarding",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.restaurants WHERE kyb_status='approved'`,
		Attn: "Submitted, awaiting verification", AttnSQL: `SELECT count(*) FROM public.restaurants WHERE kyb_status IN ('submitted','under_review')`,
		AttnHref: "/admin/restaurant/onboarding", Severity: "critical"},
	{Key: "merchant-onboarding", Label: "Merchant onboarding", Group: "Commerce", Href: "/admin/merchant-onboarding",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.onb_application WHERE status='APPROVED'`,
		Attn: "Applications to review", AttnSQL: `SELECT count(*) FROM public.onb_application WHERE status IN ('SUBMITTED','UNDER_REVIEW')`,
		AttnHref: "/admin/merchant-onboarding", Severity: "critical"},
	{Key: "business", Label: "Business registry", Group: "Commerce", Href: "/admin/business",
		Volume: "Verified or registered", VolSQL: `SELECT count(*) FROM public.business_profiles WHERE status IN ('verified','registered')`,
		Attn: "Verifications awaiting review", AttnSQL: `SELECT count(*) FROM public.business_profiles WHERE status IN ('submitted','under_review')`,
		AttnHref: "/admin/business", Severity: "critical"},
	{Key: "restaurant", Label: "Restaurant", Group: "Commerce", Href: "/admin/restaurant",
		Volume: "Withdrawals paid", VolSQL: `SELECT count(*) FROM public.restaurant_withdrawals WHERE status='paid'`,
		// Nothing ever writes 'pending': the only INSERT sets 'processing', which is
		// the state an admin settles from (Mark paid / Reverse). Counting 'pending'
		// alone read 0 while cash-outs waited.
		Attn: "Withdrawals to settle", AttnSQL: `SELECT count(*) FROM public.restaurant_withdrawals WHERE status IN ('pending','processing')`,
		AttnHref: "/admin/restaurant/withdrawals", Severity: "critical"},
	{Key: "restaurant-listings", Label: "Restaurant listings", Group: "Commerce", Href: "/admin/restaurant/moderation",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.restaurants WHERE listing_review_status='APPROVED'`,
		Attn: "Listings awaiting review", AttnSQL: `SELECT count(*) FROM public.restaurants WHERE listing_review_status='PENDING'`,
		AttnHref: "/admin/restaurant/moderation", Severity: "warn"},
	{Key: "marketplace", Label: "Marketplace", Group: "Commerce", Href: "/admin/marketplace",
		Volume: "Live listings", VolSQL: `SELECT count(*) FROM public.mkt_listings WHERE status='active'`,
		Attn: "Awaiting moderation", AttnSQL: `SELECT count(*) FROM public.mkt_listings WHERE status='pending_review'`,
		AttnHref: "/admin/marketplace/moderation", Severity: "warn"},
	{Key: "mkt-verification", Label: "Marketplace seller verification", Group: "Commerce", Href: "/admin/marketplace/users",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.mkt_verification_requests WHERE status='approved'`,
		Attn: "Verification requests", AttnSQL: `SELECT count(*) FROM public.mkt_verification_requests WHERE status='pending'`,
		AttnHref: "/admin/marketplace/users", Severity: "critical"},
	{Key: "mkt-appeals", Label: "Marketplace appeals", Group: "Commerce", Href: "/admin/marketplace/appeals",
		Volume: "Decided", VolSQL: `SELECT count(*) FROM public.mkt_appeals WHERE status IN ('decided','executed','closed')`,
		Attn: "Appeals to decide", AttnSQL: `SELECT count(*) FROM public.mkt_appeals WHERE status IN ('opened','under_review')`,
		AttnHref: "/admin/marketplace/appeals", Severity: "critical"},
	{Key: "mkt-flags", Label: "Marketplace flags", Group: "Commerce", Href: "/admin/marketplace/flags",
		Volume: "Actioned", VolSQL: `SELECT count(*) FROM public.mkt_flags WHERE status='actioned'`,
		Attn: "Open flags", AttnSQL: `SELECT count(*) FROM public.mkt_flags WHERE status='open'`,
		AttnHref: "/admin/marketplace/flags", Severity: "warn"},
	{Key: "featured-placement", Label: "Featured placement", Group: "Commerce", Href: "/admin/featured-placement",
		Volume: "Active campaigns", VolSQL: `SELECT count(*) FROM public.featured_campaign WHERE state='ACTIVE'`,
		Attn: "Campaigns under review", AttnSQL: `SELECT count(*) FROM public.featured_campaign WHERE state='UNDER_REVIEW'`,
		AttnHref: "/admin/featured-placement", Severity: "warn"},
	{Key: "realtor", Label: "Realtor listings", Group: "Commerce", Href: "/admin/realtor/moderation",
		Volume: "Published", VolSQL: `SELECT count(*) FROM public.realtor_listings WHERE status='published'`,
		Attn: "Awaiting verification", AttnSQL: `SELECT count(*) FROM public.realtor_listings WHERE status='pending_verification'`,
		AttnHref: "/admin/realtor/moderation", Severity: "warn"},
	{Key: "property-roles", Label: "Property role verification", Group: "Commerce", Href: "/admin/property-roles",
		Volume: "Verified", VolSQL: `SELECT count(*) FROM public.property_role_profiles WHERE verification_status='verified'`,
		Attn: "Awaiting verification", AttnSQL: `SELECT count(*) FROM public.property_role_profiles WHERE verification_status='pending' AND status <> 'suspended'`,
		AttnHref: "/admin/property-roles", Severity: "warn"},

	// ------------------------------- Travel -------------------------------
	{Key: "stays", Label: "Stays", Group: "Travel", Href: "/admin/stays/dashboard",
		Volume: "Active properties", VolSQL: `SELECT count(*) FROM public.stays_property WHERE status='ACTIVE'`,
		Attn: "Properties to review", AttnSQL: `SELECT count(*) FROM public.stays_property WHERE status='PENDING_REVIEW'`,
		AttnHref: "/admin/stays/moderation", Severity: "warn"},
	{Key: "stays-kyb", Label: "Stays hotelier business verification", Group: "Travel", Href: "/admin/stays/dashboard",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.stays_hotelier_kyb WHERE status='approved'`,
		Attn: "Submitted, awaiting verification", AttnSQL: `SELECT count(*) FROM public.stays_hotelier_kyb WHERE status='submitted'`,
		AttnHref: "/admin/stays/kyc", Severity: "critical"},
	{Key: "mobility-drivers", Label: "Mobility driver verification", Group: "Travel", Href: "/admin/mobility/drivers",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.drivers WHERE verification_status='approved'`,
		Attn: "Awaiting verification", AttnSQL: `SELECT count(*) FROM public.drivers WHERE verification_status IN ('submitted','under_review')`,
		AttnHref: "/admin/mobility/drivers", Severity: "critical"},
	{Key: "bus-operators", Label: "Bus operator verification", Group: "Travel", Href: "/admin/mobility/bus",
		Volume: "Verified", VolSQL: `SELECT count(*) FROM public.bus_providers WHERE verification_status='verified'`,
		Attn: "Operators pending", AttnSQL: `SELECT count(*) FROM public.bus_providers WHERE verification_status='pending'`,
		AttnHref: "/admin/mobility/bus", Severity: "warn"},
	// --------------------------- Ride pooling (WP-D) --------------------------
	//
	// A pool is a money state machine with five places a commuter, a driver or an
	// operator can be left holding nothing while the platform believes they are
	// done, so it gets one row each rather than one "pooling problems" row: the
	// counts are answered by different screens and the remediation is different
	// every time — answer the request, re-drive the settlement, or void the pool,
	// which is what an unanswered window, an answered pool that never confirmed and
	// a pool behind a called-off ride each end up needing. Every predicate
	// here is checked against the live CHECK constraints by
	// TestOverviewSpecs_PredicatesMatchTheRealSchema and executed for real by
	// TestLiveDB_OverviewPoolingPredicates (pool_overview_live_db_test.go).
	//
	// Note what the participant side of these EXISTS clauses does NOT say. The
	// registry allows exactly one `SELECT count(*) FROM public.<table>` per row and
	// validates every `col = 'literal'` against THAT table, so a subquery on
	// trip_pool_participants.state inside a trip_pools row would be judged against
	// trip_pools' state enum and read as a contradiction. "Owed money" is therefore
	// stated the way the ledger states it: due_kobo was set, and no receipt exists.
	{Key: "pooling-approvals", Label: "Ride pool join requests", Group: "Travel", Href: "/admin/transport/pools",
		Volume: "Pools open for joins", VolSQL: `SELECT count(*) FROM public.trip_pools WHERE state='OPEN'`,
		// The driver never answered and the window has shut, so the commuter is
		// charged nothing and told nothing. The expiry sweep only closes pools with no
		// APPROVED joiner, which means a pool that DOES have one sits here until a
		// human voids it — that is the queue.
		Attn:     "Window shut, requests unanswered",
		AttnSQL:  `SELECT count(*) FROM public.trip_pools WHERE state='OPEN' AND join_deadline_at IS NOT NULL AND join_deadline_at < NOW() AND EXISTS (SELECT 1 FROM public.trip_pool_participants m WHERE m.pool_id = trip_pools.id AND m.role='joiner' AND m.decided_at IS NULL)`,
		AttnHref: "/admin/transport/pools", Severity: "warn"},
	// --------------------- the pool that nobody will ever confirm ---------------------
	//
	// decide confirms a pool when its last outstanding request is answered
	// (pooling_service.go's `confirm := left == 0`), so an OPEN pool with an
	// approved commuter and no undecided request cannot get to CONFIRMED by
	// itself any more: the edge it needed has already been walked. Nothing closes
	// it either — expireStalePools deliberately skips any pool holding money, and
	// pooling-approvals above only matches pools that still have an unanswered
	// request. Staging has one today: seats 2/2, one approved commuter, window
	// shut two days, 102038 kobo of driver commission parked, close_reason NULL.
	//
	// The remediation is a human with the void dialog, which is why this is an
	// attention row and not a sweeper: a pool whose pickup time passed days ago
	// must not be revived into a live ride by a background job.
	{Key: "pooling-confirm", Label: "Pool answered but never confirmed", Group: "Travel", Href: "/admin/transport/pools",
		Volume: "Pools confirmed", VolSQL: `SELECT count(*) FROM public.trip_pools WHERE state='CONFIRMED'`,
		Attn:     "Answered pool stuck OPEN",
		AttnSQL:  `SELECT count(*) FROM public.trip_pools WHERE state='OPEN' AND EXISTS (SELECT 1 FROM public.trip_pool_participants m WHERE m.pool_id = trip_pools.id AND m.role='joiner' AND m.decision='approved') AND NOT EXISTS (SELECT 1 FROM public.trip_pool_participants m WHERE m.pool_id = trip_pools.id AND m.role='joiner' AND m.decided_at IS NULL)`,
		AttnHref: "/admin/transport/pools", Severity: "critical"},
	{Key: "pooling-settlement", Label: "Pool settlement release", Group: "Travel", Href: "/admin/transport/pools",
		Volume: "Trips with a pool", VolSQL: `SELECT count(*) FROM public.trips WHERE EXISTS (SELECT 1 FROM public.trip_pools q WHERE q.trip_id = trips.id)`,
		// The ride ended and at least one commuter still has no money record. This is
		// the stranded-escrow state D-15 names: the reconciler re-drives it, and when
		// it cannot (no escrow row, driver swap, cash rail) the pool stays visible here
		// instead of being marked settled.
		Attn:     "Ride finished, participants unsettled",
		AttnSQL:  `SELECT count(*) FROM public.trips WHERE settlement_status IN ('settlement_pending','settlement_failed') AND phase='completed' AND EXISTS (SELECT 1 FROM public.trip_pools q JOIN public.trip_pool_participants m ON m.pool_id = q.id WHERE q.trip_id = trips.id AND m.state='APPROVED' AND m.paid_at IS NULL)`,
		AttnHref: "/admin/transport/pools", Severity: "critical"},
	{Key: "pooling-void-hold", Label: "Voided pool refunds", Group: "Travel", Href: "/admin/transport/pools",
		Volume: "Pools closed", VolSQL: `SELECT count(*) FROM public.trip_pools WHERE state='CANCELLED'`,
		// A pool taken down after commuters were aboard — driver replaced, A cancelled,
		// A closed it late — has holds or escrow that must go back. The void path is a
		// human action with a dialog, not a sweeper, so an unrefunded commuter lives
		// only here.
		//
		// The seat filter is decision='approved', not state IN ('APPROVED','VOIDED'):
		// a request stores the projection it was shown (pooling_service.go's `previewOf`
		// prices the candidate "as if APPROVED"), so due_kobo is non-NULL on rows that
		// never held money — an unanswered or refused request would flood this queue.
		// And 'approved' survives the state churn: a WITHDRAWN or VOIDED commuter's money
		// was taken too, so it belongs here; a state list is what would miss them.
		// (Writing it as a state list is also unverifiable here — this row's outer table
		// is trip_pools, so the registry guard reads any state literal against
		// trip_pools.state; see the group comment above.)
		Attn:     "Voided pool still owes a commuter",
		AttnSQL:  `SELECT count(*) FROM public.trip_pools WHERE state='CANCELLED' AND close_reason IN ('CANCELLED','DRIVER_REPLACED','OWNER_CLOSED') AND EXISTS (SELECT 1 FROM public.trip_pool_participants m WHERE m.pool_id = trip_pools.id AND m.decision = 'approved' AND m.due_kobo IS NOT NULL AND m.receipt_ref IS NULL)`,
		AttnHref: "/admin/transport/pools", Severity: "critical"},
	// --------------------- the pool whose ride was called off ---------------------
	//
	// Cancelling a ride leaves trip_pools alone, so the pool keeps its state and its
	// pledge behind a journey nobody made. pool_settlement.go's settlePool REFUSES to
	// drive that money (ErrPoolTripNotRidden) rather than capture a commission and
	// pay out escrow for a ride that never happened — which is right, and which
	// leaves a live hold with no automatic exit: the reconciler retries every tick,
	// is refused every tick, and says so only in a log line.
	//
	// No other row in this group matches it, so without one the state is invisible:
	// a healthy CONFIRMED pool has intact locked totals and no receipt gap, and
	// pooling-void-hold only looks at state='CANCELLED'. The remediation is the same
	// human action pooling-confirm asks for — the void dialog, which returns the
	// holds — and it is a person's call because voiding someone's ride is not
	// something a sweeper gets to guess.
	//
	// trips.phase is read inside an EXISTS, so the live guard judges that literal
	// against trip_pools — which has no phase column, by design (the pooling
	// migration notes that pool state is deliberately not folded into trips.phase) —
	// and logs it as unverifiable instead of failing. The two pool-state literals
	// beside it are the ones this row can get wrong, and they are checked.
	{Key: "pooling-dead-ride", Label: "Pool on a cancelled ride", Group: "Travel", Href: "/admin/transport/pools",
		Volume: "Pools awaiting a ride", VolSQL: `SELECT count(*) FROM public.trip_pools WHERE state IN ('CONFIRMED','IN_TRIP')`,
		Attn:     "Ride called off, pool still live",
		AttnSQL:  `SELECT count(*) FROM public.trip_pools WHERE state IN ('CONFIRMED','IN_TRIP') AND EXISTS (SELECT 1 FROM public.trips t WHERE t.id = trip_pools.trip_id AND t.phase IN ('cancelled','no_show'))`,
		AttnHref: "/admin/transport/pools", Severity: "critical"},
	// --------------------- the seat nobody reserved money for ---------------------
	//
	// WP-C's half of the settlement design never shipped. pool_settlement.go:26 declares
	// the escrow namespace a joiner's money is meant to sit in — `pool:<pool>:p:<participant>`
	// — findPoolSettlement reads it at :920, and no production code ever inserts a row under
	// it; admin_pooling.go says so of its own accord ("The second is empty today — no
	// pooling code writes a settlement row under it"). So settlePool's switch falls to
	// :846 for every approved joiner of a non-cash pool and returns "money was never
	// reserved for it": the ride is driven, the fare is never collected, the pool stays
	// CONFIRMED, and the reconciler retries that refusal every tick with nothing but a log
	// line to show for it. The wallet rail is the DEFAULT booking rail
	// (20260623000000_transport_mobility.sql:34), so this is not an edge configuration.
	//
	// No older row covers a pool in this state: pooling-void-hold and pooling-settlement
	// want the ride finished or the pool closed, and pooling-invariant wants state='SETTLED'.
	//
	// The seat filter cannot name what the code checks, and this is the reason rather than
	// a style choice: a row may read exactly one table (countSQL in admin_overview_test.go)
	// and the live guard judges every `col = 'literal'` against THAT table, so with
	// trip_pools outermost a participant `state = 'APPROVED'` is read as trip_pools.state,
	// where it is not a legal value. decision='approved' AND left_at IS NULL selects the
	// same rows — decide writes 'approved' only by moving the seat to APPROVED, and both
	// exits from APPROVED (pooling_service.go:3487 withdraw, :3779 void) stamp left_at —
	// while due_kobo alone would flood the queue with unanswered requests, whose projection
	// the preview already priced as if approved.
	{Key: "pooling-escrow-gap", Label: "Pool seat with no escrow", Group: "Travel", Href: "/admin/transport/pools",
		Volume: "Live pools carrying a second fare", VolSQL: `SELECT count(*) FROM public.trip_pools WHERE state IN ('CONFIRMED','IN_TRIP') AND EXISTS (SELECT 1 FROM public.trip_pool_participants m WHERE m.pool_id = trip_pools.id AND m.role='joiner' AND m.decision='approved' AND m.left_at IS NULL)`,
		Attn:     "Seat approved, money never reserved",
		AttnSQL:  `SELECT count(*) FROM public.trip_pools WHERE state IN ('CONFIRMED','IN_TRIP') AND EXISTS (SELECT 1 FROM public.trips t WHERE t.id = trip_pools.trip_id AND t.payment_method <> 'cash' AND t.phase NOT IN ('cancelled','no_show')) AND EXISTS (SELECT 1 FROM public.trip_pool_participants m WHERE m.pool_id = trip_pools.id AND m.role='joiner' AND m.decision='approved' AND m.left_at IS NULL AND m.paid_at IS NULL AND NOT EXISTS (SELECT 1 FROM public.settlements se WHERE se.reference = 'pool:' || trip_pools.id::text || ':p:' || m.id::text))`,
		AttnHref: "/admin/transport/pools", Severity: "critical"},
	{Key: "pooling-invariant", Label: "Pool money integrity", Group: "Travel", Href: "/admin/transport/pools",
		Volume: "Pools settled", VolSQL: `SELECT count(*) FROM public.trip_pools WHERE state='SETTLED'`,
		// The trip mirror says done, so a non-zero count here means the guard was
		// bypassed or a receipt write was lost between two statements: the settlement
		// identity (Σ driver legs = gross − commission_locked) cannot be vouched for
		// on this pool any more. Same seat filter as the row above — only a seat that
		// was actually approved can falsify the identity, and a participant-state
		// literal cannot be written in a trip_pools-main query without the guard
		// reading it as trip_pools.state. Nothing automated clears it; it is
		// reconcile-by-hand work, which is why it is critical.
		Attn:     "Settled pool with an unreceipted share",
		AttnSQL:  `SELECT count(*) FROM public.trip_pools WHERE state='SETTLED' AND EXISTS (SELECT 1 FROM public.trip_pool_participants m WHERE m.pool_id = trip_pools.id AND m.decision = 'approved' AND m.due_kobo IS NOT NULL AND m.receipt_ref IS NULL)`,
		AttnHref: "/admin/transport/pools", Severity: "critical"},

	// ------------------------------- Health -------------------------------
	// Applications are decided over POST /providers/applications/:id/decision, but
	// no admin screen calls it — count shown, no link.
	{Key: "health", Label: "Health providers", Group: "Health", Href: "/admin/health/vet/dashboard",
		Volume: "Approved providers", VolSQL: `SELECT count(*) FROM public.health_provider_applications WHERE state='APPROVED'`,
		Attn: "Applications to review", AttnSQL: `SELECT count(*) FROM public.health_provider_applications WHERE state IN ('SUBMITTED','UNDER_REVIEW')`,
		Severity: "warn",
		AttnNote: "No review screen yet — applications are decided over the API only"},
	{Key: "doctor-verification", Label: "Doctor verification (MDCN)", Group: "Health", Href: "/admin/health/doctor/verification",
		Volume: "Verified", VolSQL: `SELECT count(*) FROM public.doctor_verifications WHERE status='approved'`,
		Attn: "Awaiting verification", AttnSQL: `SELECT count(*) FROM public.doctor_verifications WHERE status='pending'`,
		AttnHref: "/admin/health/doctor/verification", Severity: "critical"},
	{Key: "vet-credentials", Label: "Vet credential verification", Group: "Health", Href: "/admin/health/vet/verification",
		Volume: "Verified", VolSQL: `SELECT count(*) FROM public.health_verification_records WHERE status='VERIFIED'`,
		Attn: "Awaiting verification", AttnSQL: `SELECT count(*) FROM public.health_verification_records WHERE status='PENDING'`,
		AttnHref: "/admin/health/vet/verification", Severity: "critical"},
	{Key: "telemedicine", Label: "Telemedicine payouts", Group: "Health", Href: "/admin/telemedicine/dashboard",
		Volume: "Paid", VolSQL: `SELECT count(*) FROM public.doctor_payouts WHERE status='paid'`,
		Attn: "Pending", AttnSQL: `SELECT count(*) FROM public.doctor_payouts WHERE status='pending'`,
		AttnHref: "/admin/telemedicine/dashboard", Severity: "critical"},

	// ------------------------------ Community -----------------------------
	{Key: "creators", Label: "Creators", Group: "Community", Href: "/admin/creators/dashboard",
		Volume: "Payouts paid", VolSQL: `SELECT count(*) FROM public.creator_payouts WHERE state='PAID'`,
		Attn: "Payout requests", AttnSQL: `SELECT count(*) FROM public.creator_payouts WHERE state='REQUESTED'`,
		AttnHref: "/admin/creators/payouts", Severity: "critical"},
	{Key: "events", Label: "Events", Group: "Community", Href: "/admin/events/approval",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.events WHERE state='APPROVED'`,
		Attn: "Events awaiting approval", AttnSQL: `SELECT count(*) FROM public.events WHERE state='SUBMITTED'`,
		AttnHref: "/admin/events/approval", Severity: "warn"},

	// ------------------------------ Programs ------------------------------
	{Key: "registration", Label: "Registrations", Group: "Programs", Href: "/admin/registration",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.registrations WHERE status='approved'`,
		Attn: "Awaiting review", AttnSQL: `SELECT count(*) FROM public.registrations WHERE status IN ('submitted','under_review')`,
		AttnHref: "/admin/registration", Severity: "warn"},
	// STEM status columns are free text (no CHECK) and the Go code compares them
	// case-insensitively, so these two normalise case instead of trusting it.
	{Key: "stem-schools", Label: "STEM school verification", Group: "Programs", Href: "/admin/schools",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.stem_schools WHERE upper(verification_status)='APPROVED'`,
		Attn: "Awaiting verification", AttnSQL: `SELECT count(*) FROM public.stem_schools WHERE upper(verification_status) IN ('PENDING','UNDER_REVIEW')`,
		AttnHref: "/admin/schools", Severity: "warn"},
	{Key: "stem-submissions", Label: "STEM submissions", Group: "Programs", Href: "/admin/stem/submissions",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.stem_applications_v2 WHERE lower(status)='approved'`,
		Attn: "Awaiting review", AttnSQL: `SELECT count(*) FROM public.stem_applications_v2 WHERE lower(status) IN ('submitted','under_review')`,
		AttnHref: "/admin/stem/submissions", Severity: "warn"},
	{Key: "sme-pitch", Label: "SME pitch applications", Group: "Programs", Href: "/admin/sme-pitch",
		Volume: "Selected", VolSQL: `SELECT count(*) FROM public.sme_pitch_applications WHERE status='selected'`,
		Attn: "Awaiting review", AttnSQL: `SELECT count(*) FROM public.sme_pitch_applications WHERE status IN ('submitted','under_review')`,
		AttnHref: "/admin/sme-pitch", Severity: "warn"},
	{Key: "academy-tutors", Label: "Academy tutors", Group: "Programs", Href: "/admin/academy/tutors",
		Volume: "Verified", VolSQL: `SELECT count(*) FROM public.academy_tutors WHERE status='verified'`,
		Attn: "Awaiting verification", AttnSQL: `SELECT count(*) FROM public.academy_tutors WHERE status='pending'`,
		AttnHref: "/admin/academy/tutors", Severity: "warn"},
	{Key: "academy-questions", Label: "Academy question bank", Group: "Programs", Href: "/admin/academy/question-bank",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.academy_question_items WHERE status='approved'`,
		Attn: "Awaiting review", AttnSQL: `SELECT count(*) FROM public.academy_question_items WHERE status='review'`,
		AttnHref: "/admin/academy/question-bank", Severity: "warn"},

	// ---- The programme queues that used to be invisible. -----------------------
	// Before these rows, the Programs group reported how many CONTESTANTS existed
	// while the decisions sitting in its own tables — songs handed in for review,
	// applications to approve, results waiting on a second admin — were counted by
	// nothing. The old dashboard papered over that by hardcoding the attention value
	// to 0 client-side, which is the one thing a queue may never be fed.

	// An Open Mic edition is identified the way the app identifies one
	// (frontend-web/src/features/openmic/edition-identity.ts): contest_type, or the
	// registration category, or a known slug. The attention predicate is a
	// BLACKLIST on purpose: an unrecognised status is assumed to still need an
	// admin, because a whitelist would silently drop a status added next quarter
	// and the queue would read zero forever. `approved` stays in the queue — an
	// accepted song is heard by nobody until it is published for voting, so
	// treating approval as done is how a track gets accepted and never reaches
	// voters (see frontend-admin/src/features/openmic/submission-queue.ts).
	{Key: "open-mic-submissions", Label: "Open Mic songs", Group: "Programs", Href: "/admin/open-mic",
		Volume: "Songs handed in", VolSQL: `SELECT count(*) FROM public.competition_entries WHERE status <> 'draft' AND competition_id IN (SELECT id FROM public.contests WHERE contest_type='one_beat_one_verse' OR category='open_mic' OR slug IN ('open-mic-competition','open-mic','open-mic-2026'))`,
		Attn: "Awaiting a decision", AttnSQL: `SELECT count(*) FROM public.competition_entries WHERE status NOT IN ('draft','awaiting_payment','correction_requested','clean_version_requested','published_for_voting','rejected','disqualified','winner') AND competition_id IN (SELECT id FROM public.contests WHERE contest_type='one_beat_one_verse' OR category='open_mic' OR slug IN ('open-mic-competition','open-mic','open-mic-2026'))`,
		AttnHref: "/admin/open-mic", Severity: "warn"},
	// Applications are the step BEFORE a song exists: an artist is enrolled, their
	// eligibility and payment are on the row, and nothing moves until an admin
	// approves. Vocabulary is 'pending'|'approved'|'rejected' — the review endpoint
	// (frontend-web/app/api/admin/open-mic/applications/[id]/review) is the source.
	{Key: "open-mic-applications", Label: "Open Mic applications", Group: "Programs", Href: "/admin/open-mic",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.competition_enrollments WHERE status='approved' AND competition_id IN (SELECT id FROM public.contests WHERE contest_type='one_beat_one_verse' OR category='open_mic' OR slug IN ('open-mic-competition','open-mic','open-mic-2026'))`,
		Attn: "Applications to review", AttnSQL: `SELECT count(*) FROM public.competition_enrollments WHERE status='pending' AND competition_id IN (SELECT id FROM public.contests WHERE contest_type='one_beat_one_verse' OR category='open_mic' OR slug IN ('open-mic-competition','open-mic','open-mic-2026'))`,
		AttnHref: "/admin/open-mic", Severity: "warn"},
	// academy_applications carries both the Academy and the Film Academy (TMFA)
	// intake — talent_category='film_production' separates the film cohort, which
	// is how GetMenuCounts already counts it. Approval is not a label: the PATCH
	// route creates the instalment plan and enrolls the learner.
	{Key: "academy-applications", Label: "Academy applications", Group: "Programs", Href: "/admin/academy/film",
		Volume: "Approved", VolSQL: `SELECT count(*) FROM public.academy_applications WHERE status='approved'`,
		Attn: "Awaiting review", AttnSQL: `SELECT count(*) FROM public.academy_applications WHERE status='pending'`,
		AttnHref: "/admin/academy/film", Severity: "warn"},
	// Audition registrations DO need a human (the enum is
	// 'pending'|'confirmed'|'cancelled'|'attended') and nothing in the console reads
	// that table. Registered with a note, not hidden: an admin must be able to see
	// the backlog exists even where there is no screen to clear it from.
	{Key: "auditions", Label: "Audition registrations", Group: "Programs", Href: "/admin/competitions",
		Volume: "Confirmed", VolSQL: `SELECT count(*) FROM public.audition_registrations WHERE status='confirmed'`,
		Attn: "Registrations awaiting confirmation", AttnSQL: `SELECT count(*) FROM public.audition_registrations WHERE status='pending'`,
		Severity: "warn",
		AttnNote: "No review screen yet — the console has no page that reads audition_registrations, so these cannot be actioned from the dashboard"},
	// Maker-checker: a results publish, vote reversal or vote adjustment is held
	// until a SECOND admin signs it (contest_admin_approvals refuses checker_id =
	// initiator_id). Until then the published result is exactly what one person
	// decided — which is why this is critical, not a warn.
	{Key: "contest-approvals", Label: "Contest decision approvals", Group: "Programs", Href: "/admin/voting/approvals",
		Volume: "Decisions executed", VolSQL: `SELECT count(*) FROM public.contest_admin_approvals WHERE status='executed'`,
		Attn: "Awaiting a second admin", AttnSQL: `SELECT count(*) FROM public.contest_admin_approvals WHERE status='pending_approval'`,
		AttnHref: "/admin/voting/approvals", Severity: "critical"},
}

type overviewValue struct {
	Label string `json:"label"`
	// Value is a POINTER on purpose: nil marshals to JSON null and renders as
	// "—". Making it a plain int64 would turn every failed lookup into a
	// confident zero.
	Value *int64 `json:"value"`
}

type overviewAttention struct {
	overviewValue

	Href     string `json:"href"`
	Severity string `json:"severity"`
	Note     string `json:"note,omitempty"`
}

type overviewModule struct {
	Key       string            `json:"key"`
	Label     string            `json:"label"`
	Group     string            `json:"group"`
	Href      string            `json:"href"`
	Volume    overviewValue     `json:"volume"`
	Attention overviewAttention `json:"attention"`
}

// AdminOverviewHandler serves the cross-module operations overview.
type AdminOverviewHandler struct{ pool *pgxpool.Pool }

func NewAdminOverviewHandler(pool *pgxpool.Pool) *AdminOverviewHandler {
	return &AdminOverviewHandler{pool: pool}
}

// Overview runs every module's two counts concurrently and returns them all,
// degraded entries included. It returns 200 with nulls rather than 500 on a
// partial failure: an operations console that goes blank because one module's
// table is missing is worse than one that shows fifteen modules and one "—".
func (h *AdminOverviewHandler) Overview(c *gin.Context) {
	if h.pool == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"success": false, "error": "database pool unavailable"})
		return
	}

	out := make([]overviewModule, len(overviewSpecs))
	sem := make(chan struct{}, overviewConcurrency)
	var wg sync.WaitGroup

	for i, spec := range overviewSpecs {
		wg.Add(1)
		go func(i int, s moduleSpec) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()

			out[i] = overviewModule{
				Key: s.Key, Label: s.Label, Group: s.Group, Href: s.Href,
				Volume: overviewValue{Label: s.Volume, Value: h.count(c.Request.Context(), s.VolSQL)},
				Attention: overviewAttention{
					overviewValue{Label: s.Attn, Value: h.count(c.Request.Context(), s.AttnSQL)},
					s.AttnHref, s.Severity, s.AttnNote,
				},
			}
		}(i, spec)
	}
	wg.Wait()

	c.JSON(http.StatusOK, gin.H{
		"success":      true,
		"generated_at": time.Now().UTC().Format(time.RFC3339),
		"modules":      out,
	})
}

// count returns nil on ANY failure — a missing table (42P01 on a partially
// migrated environment), a permission error, or a timeout. The caller renders
// nil as "unknown", never as zero.
func (h *AdminOverviewHandler) count(ctx context.Context, sql string) *int64 {
	ctx, cancel := context.WithTimeout(ctx, overviewQueryTimeout)
	defer cancel()

	var n int64
	if err := h.pool.QueryRow(ctx, sql).Scan(&n); err != nil {
		return nil
	}
	return &n
}

// Ops and admin auxiliary handlers: platform health probes, the legacy admin
// dashboard endpoints, analytics and the audit-log read surface.

type AdminHandler struct {
	service services.AdminService
}

func NewAdminHandler(service services.AdminService) *AdminHandler {
	return &AdminHandler{service: service}
}

func (h *AdminHandler) MenuCounts(c *gin.Context) {
	counts, err := h.service.GetMenuCounts()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "could not load admin counts"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "counts": counts})
}

type AnalyticsHandler struct{ service services.AnalyticsService }

func NewAnalyticsHandler(service services.AnalyticsService) *AnalyticsHandler {
	return &AnalyticsHandler{service: service}
}

func (h *AnalyticsHandler) Summary(c *gin.Context) {
	analytics, err := h.service.GetChatAnalytics()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "could not load chatbot analytics"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "analytics": analytics})
}

type AuditHandler struct{ svc services.AuditService }

func NewAuditHandler(svc services.AuditService) *AuditHandler { return &AuditHandler{svc: svc} }

func auditFilterFromQuery(c *gin.Context) domain.AuditFilter {
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "100"))
	return domain.AuditFilter{
		Limit:      limit,
		ActorUser:  c.Query("actorUser"),
		TargetUser: c.Query("targetUser"),
		Module:     c.Query("module"),
		Action:     c.Query("action"),
		Severity:   c.Query("severity"),
		DateFrom:   c.Query("dateFrom"),
		DateTo:     c.Query("dateTo"),
		Status:     c.Query("status"),
		Email:      c.Query("email"),
	}
}

func (h *AuditHandler) AuditLogs(c *gin.Context) {
	rows, err := h.svc.ListAuditLogs(auditFilterFromQuery(c))
	if err != nil {
		log.Printf("[audit.logs] internal error: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "internal error"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "logs": rows})
}

func (h *AuditHandler) LoginActivity(c *gin.Context) {
	rows, err := h.svc.ListLoginActivity(auditFilterFromQuery(c))
	if err != nil {
		log.Printf("[audit.login_activity] internal error: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "internal error"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "activity": rows})
}

func (h *AuditHandler) SecurityEvents(c *gin.Context) {
	rows, err := h.svc.ListSecurityEvents(auditFilterFromQuery(c))
	if err != nil {
		log.Printf("[audit.security_events] internal error: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "internal error"})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, "events": rows})
}

func (h *AuditHandler) ExportAuditLogs(c *gin.Context) {
	rows, err := h.svc.ListAuditLogs(auditFilterFromQuery(c))
	if err != nil {
		log.Printf("[audit.export] internal error: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "internal error"})
		return
	}
	payload, err := json.MarshalIndent(rows, "", "  ")
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"success": false, "error": "export failed"})
		return
	}
	c.Header("Content-Disposition", "attachment; filename=audit-logs.json")
	c.Data(http.StatusOK, "application/json", payload)
}

type HealthHandler struct {
	pool *pgxpool.Pool

	// Redis component for /readyz (E2E-FR-050). redisRequired comes from
	// REDIS_REQUIRED: Redis is a latency optimization with DB-unique fallbacks,
	// so by default a Redis outage reports "degraded" and the probe stays 200;
	// only when the operator marks Redis required does a ping failure 503.
	redis         *goredis.Client
	redisRequired bool

	// Probe hooks — nil means "ping the real client". Overridable in tests so
	// the up/down/degraded matrix can run without live infra.
	pingDB    func(ctx context.Context) error
	pingRedis func(ctx context.Context) error

	// Readiness verdict is probed at most once per readyProbeInterval and
	// cached between probes — otherwise every LB/uptime/k8s probe issues its
	// own pool.Ping, which under a saturated pool queues, times out, and flaps
	// the pod exactly when load is highest. The same window covers the Redis
	// ping — one probe per component, never more — but the two probes do NOT
	// share a deadline: a stalled component must not truncate its sibling's
	// verdict (see Ready).
	mu          sync.Mutex
	lastReady   bool
	lastReason  string
	lastDB      string
	lastRedis   string
	lastProbeAt time.Time
}

const readyProbeInterval = 2 * time.Second

// readyProbeTimeout is each component's OWN budget for one probe. It is not
// shared between the two pings: with one deadline, whichever component stalls
// first decides the other's verdict, and a database outage gets misreported as
// a Redis one. See the note in Ready for the live instance.
const readyProbeTimeout = 2 * time.Second

// Readiness component verdicts, emitted under "components" in the payload.
const (
	componentUp            = "up"
	componentDown          = "down"
	componentDegraded      = "degraded"       // down, but not a required component
	componentNotConfigured = "not_configured" // client never wired — nothing to ping

	keyReadyStatus     = "status"
	keyReadyReason     = "reason"
	keyReadyComponents = "components"
)

func NewHealthHandler() *HealthHandler { return &HealthHandler{} }

// WithPool supplies the shared DB pool for the readiness probe. The pool is
// created late in router construction, after /healthz-worthy liveness routes
// are registered, so it arrives via a setter rather than the constructor.
func (h *HealthHandler) WithPool(pool *pgxpool.Pool) *HealthHandler {
	h.pool = pool
	return h
}

// WithRedis supplies the shared Redis client for the readiness probe and
// whether Redis is a required component (REDIS_REQUIRED). A nil client reports
// the component "not_configured" and never affects the verdict.
func (h *HealthHandler) WithRedis(client *goredis.Client, required bool) *HealthHandler {
	h.redis = client
	h.redisRequired = required
	return h
}

func (h *HealthHandler) PublicHealth(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"success": true, "service": "backend", "status": "ok"})
}

// Ready is the readiness probe backing /readyz. Distinct from liveness: the
// process must also be able to serve DB-backed traffic. A nil pool (dev/test
// boots without DATABASE_URL) reports not-ready — on deployed tiers a failed
// pool is fatal at boot anyway, so this state is only reachable locally.
//
// Per-component verdicts (E2E-FR-050) are reported under "components":
//   - db:    up | down | not_configured — always a REQUIRED component; a
//     failure (or nil pool) fails readiness with 503.
//   - redis: up | degraded | down | not_configured — optional by default.
//     When wired but unreachable it reports "degraded" (still 200 — every
//     Redis consumer has a DB-unique or nil-safe fallback, so an outage is a
//     latency loss, not a serving outage). Only when WithRedis(required=true)
//     — REDIS_REQUIRED=true — does a Redis failure report "down" and fail the
//     probe with 503.
//
// The DB+Redis ping pair is rate-limited (see the struct comment): concurrent
// probes within readyProbeInterval share the previous verdict rather than each
// acquiring a pool connection. The mutex is held across the pair, so at most one
// pair is ever in flight — and the two probes inside it run concurrently, each
// on its own readyProbeTimeout, so neither can spend the other's deadline.
func (h *HealthHandler) Ready(c *gin.Context) {
	if h.pool == nil {
		c.JSON(http.StatusServiceUnavailable, gin.H{
			"success": false, keyReadyStatus: "not_ready", keyReadyReason: "database pool not configured",
			keyReadyComponents: gin.H{"db": componentNotConfigured, "redis": h.redisComponentLabel()},
		})
		return
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	if time.Since(h.lastProbeAt) < readyProbeInterval {
		h.writeReady(c, h.lastReady, h.lastReason, h.lastDB, h.lastRedis)
		return
	}
	// Each component gets its OWN child context, and the two run concurrently.
	// Sharing one deadline serializes the truth: a Postgres dial that stalls to
	// the budget leaves nothing for the Redis ping, which then returns
	// context deadline exceeded and is reported as `redis: degraded` — a verdict
	// about the database, dressed as one about Redis, and an operator acts on it.
	// Live instance (2026-12-20/21 Supabase outage): staging alternated
	// degraded/up with nothing but the DB dial's duration (2.40–2.50 s reads said
	// degraded, 0.65–2.22 s said up) while Redis answered every PING. Running the
	// pair concurrently keeps the worst case at one budget instead of two, which
	// matters because the platform load balancer polls this path.
	dbCtx, cancelDB := context.WithTimeout(c.Request.Context(), readyProbeTimeout)
	redisCtx, cancelRedis := context.WithTimeout(c.Request.Context(), readyProbeTimeout)
	var (
		wg          sync.WaitGroup
		dbErr       error
		redisStatus string
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		defer cancelDB()
		dbErr = h.probeDB(dbCtx)
	}()
	go func() {
		defer wg.Done()
		defer cancelRedis()
		redisStatus = h.probeRedis(redisCtx)
	}()
	wg.Wait()
	h.lastProbeAt = time.Now()

	reason := ""
	if dbErr != nil {
		reason = "database ping failed"
	}
	h.lastDB = componentUp
	if dbErr != nil {
		h.lastDB = componentDown
	}
	h.lastRedis = redisStatus
	h.lastReady = dbErr == nil && redisStatus != componentDown
	if redisStatus == componentDown {
		if reason != "" {
			reason += "; "
		}
		reason += "redis ping failed (required component)"
	}
	h.lastReason = reason
	h.writeReady(c, h.lastReady, h.lastReason, h.lastDB, h.lastRedis)
}

// probeDB pings Postgres, honoring the test override hook.
func (h *HealthHandler) probeDB(ctx context.Context) error {
	if h.pingDB != nil {
		return h.pingDB(ctx)
	}
	return h.pool.Ping(ctx)
}

// probeRedis returns the component verdict for Redis. "down" is only produced
// when the component is required; otherwise an unreachable Redis is "degraded".
func (h *HealthHandler) probeRedis(ctx context.Context) string {
	if h.redis == nil {
		return componentNotConfigured
	}
	ping := h.pingRedis
	if ping == nil {
		ping = func(ctx context.Context) error { return h.redis.Ping(ctx).Err() }
	}
	if err := ping(ctx); err != nil {
		if h.redisRequired {
			return componentDown
		}
		return componentDegraded
	}
	return componentUp
}

// redisComponentLabel reports the Redis verdict without probing — used on the
// early-return path where no probe has run (nil pool).
func (h *HealthHandler) redisComponentLabel() string {
	if h.redis == nil {
		return componentNotConfigured
	}
	return "unknown"
}

func (h *HealthHandler) writeReady(c *gin.Context, ready bool, reason, db, redisStatus string) {
	components := gin.H{"db": db, "redis": redisStatus}
	if components["db"] == "" {
		components["db"] = "unknown"
	}
	if components["redis"] == "" {
		components["redis"] = h.redisComponentLabel()
	}
	if !ready {
		c.JSON(http.StatusServiceUnavailable, gin.H{"success": false, keyReadyStatus: "not_ready", keyReadyReason: reason, keyReadyComponents: components})
		return
	}
	c.JSON(http.StatusOK, gin.H{"success": true, keyReadyStatus: "ready", keyReadyComponents: components})
}

func (h *HealthHandler) GenericHealth(c *gin.Context) {
	c.JSON(http.StatusOK, gin.H{"success": true})
}

// Build reports which commit this process is serving — PublicHealth's body is a
// fixed string, byte-identical on every build, so it cannot distinguish
// "deployed" from "did not deploy".
// Exposes ONLY build identity (commit, branch, dirty flag, process start): the
// endpoint is unauthenticated, so no config/environment/dependency inventory.
// Reports commit "" with source "unknown" rather than inventing a value — a
// wrong commit would be believed.
func (h *HealthHandler) Build(c *gin.Context) {
	dir, err := os.Getwd()
	if err != nil {
		dir = "."
	}
	c.JSON(http.StatusOK, buildinfo.CurrentRelease(c.Request.Context(), dir))
}
