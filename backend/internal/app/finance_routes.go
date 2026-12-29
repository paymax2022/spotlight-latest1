package app

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"spotlight/backend/go-common/ginutil"

	"os"
	"spotlight/backend/internal/aicare"
	"spotlight/backend/internal/association"
	"spotlight/backend/internal/business"
	"spotlight/backend/internal/cashtag"
	"spotlight/backend/internal/config"
	"spotlight/backend/internal/crowdfunding"
	cfadminext "spotlight/backend/internal/crowdfunding/adminext"
	cfcreator "spotlight/backend/internal/crowdfunding/creator"
	cfcsr "spotlight/backend/internal/crowdfunding/csr"
	cfengage "spotlight/backend/internal/crowdfunding/engage"
	cfinvestment "spotlight/backend/internal/crowdfunding/investment"
	cfpaystackcheckout "spotlight/backend/internal/crowdfunding/paystackcheckout"
	cfwallet "spotlight/backend/internal/crowdfunding/wallet"
	"spotlight/backend/internal/crypto"
	"spotlight/backend/internal/cryptosvc"
	"spotlight/backend/internal/doctor"
	"spotlight/backend/internal/estate"
	estatepaystackcheckout "spotlight/backend/internal/estate/paystackcheckout"
	"spotlight/backend/internal/finance/commission"
	"spotlight/backend/internal/finance/disputes"
	"spotlight/backend/internal/finance/fx"
	"spotlight/backend/internal/finance/kyc"
	"spotlight/backend/internal/finance/kycverify"
	"spotlight/backend/internal/finance/ledger"
	"spotlight/backend/internal/finance/ratings"
	"spotlight/backend/internal/finance/referrals"
	"spotlight/backend/internal/finance/settlement"
	"spotlight/backend/internal/finance/tiers"
	"spotlight/backend/internal/finance/transfers"
	"spotlight/backend/internal/finance/va"
	"spotlight/backend/internal/finance/wallet"
	"spotlight/backend/internal/fractionalre"
	"spotlight/backend/internal/groups"
	"spotlight/backend/internal/health/consultengine"
	healthportal "spotlight/backend/internal/health/portal"
	healthvet "spotlight/backend/internal/health/vet"
	"spotlight/backend/internal/insurance/embedded"
	"spotlight/backend/internal/integrations"
	"spotlight/backend/internal/integrations/llm"
	"spotlight/backend/internal/integrations/rtc"
	"spotlight/backend/internal/invest"
	"spotlight/backend/internal/maps"
	"spotlight/backend/internal/middleware"
	"spotlight/backend/internal/modules"
	"spotlight/backend/internal/modules/modulegate"
	"spotlight/backend/internal/notifications"
	"spotlight/backend/internal/onboarding"
	"spotlight/backend/internal/orchestration"
	"spotlight/backend/internal/pharmacy"
	platformCrypto "spotlight/backend/internal/platform/crypto"
	"spotlight/backend/internal/platform/queue"
	"spotlight/backend/internal/platform/r2"
	"spotlight/backend/internal/platform/realtime"
	platformRedis "spotlight/backend/internal/platform/redis"
	platformWS "spotlight/backend/internal/platform/ws"
	"spotlight/backend/internal/promotions"
	"spotlight/backend/internal/property"
	propertyroles "spotlight/backend/internal/property/roles"
	providerInterfaces "spotlight/backend/internal/provider"
	"spotlight/backend/internal/provider/cac"
	"spotlight/backend/internal/provider/disbursement"
	"spotlight/backend/internal/provider/dojah"
	"spotlight/backend/internal/provider/paystack"
	"spotlight/backend/internal/realtor"
	"spotlight/backend/internal/referral/commissionsplit"
	"spotlight/backend/internal/repositories"
	"spotlight/backend/internal/restaurant"
	"spotlight/backend/internal/restaurant/paystackcheckout"
	"spotlight/backend/internal/restaurant/taxonomy"
	"spotlight/backend/internal/services"
	staysreservation "spotlight/backend/internal/stays/reservation"
	telemedannouncements "spotlight/backend/internal/telemedadmin/announcements"
	telemedclaims "spotlight/backend/internal/telemedadmin/claims"
	telemedcompliance "spotlight/backend/internal/telemedadmin/compliance"
	telemedfinance "spotlight/backend/internal/telemedadmin/finance"
	telemedonboarding "spotlight/backend/internal/telemedadmin/onboarding"
	telemedprescriptions "spotlight/backend/internal/telemedadmin/prescriptions"
	telemedreviews "spotlight/backend/internal/telemedadmin/reviews"
	telemedsupport "spotlight/backend/internal/telemedadmin/support"
	"spotlight/backend/internal/telemedicine"
	"spotlight/backend/internal/trading"
	tradingwallet "spotlight/backend/internal/trading/wallet"
	"spotlight/backend/internal/transport"
	transportpaystackcheckout "spotlight/backend/internal/transport/paystackcheckout"
	"spotlight/backend/internal/votebridge"
	"spotlight/backend/internal/webhooks"
)

// registerFinanceRoutes wires up all financial module routes under /api/finance/...
// Each route group is gated behind its feature flag.
// If DATABASE_URL is not set, financial routes are skipped entirely.
// It RETURNS the *referrals.RewardService built by the Direct Referral Rewards engine
// (nil when the engine is flag-off or the pool is nil) so router.go can thread the
// emitter into Phase-1 revenue modules wired OUTSIDE this function — currently the
// Marketplace (RegisterMarketplace). Modules built INSIDE this function (the utility
// bills domain) are wired with it directly here.
// Also returns the KYC verification gateway (*kycverify.Service, nil when
// FEATURE_KYC_VERIFY_ENABLED is off or pool is nil) so router.go can thread it
// into registerConnectWalletRoutes — the /api/v1/kyc/tier1 handler needs it to
// run a real Dojah/Smile ID/Youverify check instead of writing an unverified
// pending status.
// the guards parameter merely surfaced the metric on this line.
//
//nolint:gocognit,gocyclo // monolith route registrar was already far over the threshold;
func registerFinanceRoutes(r *gin.Engine, cfg config.Config, supabase *integrations.SupabaseRestClient, rbac services.RBACService, pool *pgxpool.Pool, rtHub *realtime.Hub, guards platformGuards) (*referrals.RewardService, *kycverify.Service) {
	if cfg.DatabaseURL == "" {
		log.Println("[finance] DATABASE_URL not set — skipping financial routes")
		return nil, nil
	}
	if pool == nil {
		log.Println("[finance] no database pool — skipping financial routes")
		return nil, nil
	}

	// Shared by every browser-facing WebSocket hub built below (restaurant,
	// transport, doctor) so their Origin enforcement can never drift from the
	// HTTP CORS allowlist. See platform/ws.New's doc comment for why this is
	// required at all: nhooyr's default check rejects any Origin that isn't
	// byte-identical to this server's own host, which no real frontend ever is.
	wsOriginAllowed := middleware.AllowedOriginChecker(cfg.CORSAllowOrigins, cfg.AppEnv)

	// Direct Referral Rewards engine service, captured below when the flag is on and
	// threaded into the revenue modules that emit purchase events (PRD §2.5/§7.1).
	// Stays nil when FEATURE_REFERRAL_REWARDS_ENABLED is off — every emit is nil-safe.
	var rewardSvc *referrals.RewardService

	// Shared immutable-audit sink (NL-12 / SC-12 / HL-12). Built once here from the
	// same Supabase-backed audit repository the router uses, then threaded into the
	// money-path + health modules that accept an Auditor.
	// The concrete auditService satisfies each module's minimal Auditor interface
	// (identical LogAction signature). Every module remains nil-safe, but wiring the
	// real sink means their audit events actually persist in production.
	auditSink := services.NewAuditService(repositories.NewAuditSupabaseRepository(supabase))

	ctx := context.Background()

	var redisClient *platformRedis.Client
	if cfg.RedisURL != "" {
		rc, err := platformRedis.New(cfg.RedisURL)
		if err != nil {
			log.Printf("[finance] WARN: could not connect to Redis: %v — idempotency cache disabled", err)
		} else {
			redisClient = rc
		}
	}

	// One interface, config-driven adapters; provider keys are server-side here.
	mapsAuth := func() gin.HandlerFunc {
		// RequireAuthContext validates the token and sets user_id/user_email before
		// it calls c.Next(); handlers read those directly, so no post-base mirror.
		return middleware.RequireAuthContext(supabase, rbac)
	}
	var mapSvc *maps.Service
	if cfg.FeatureMapsEnabled {
		ms, err := maps.NewServiceFromDeps(maps.RouteDeps{
			DB:              pool,
			Enabled:         true,
			ConfigPath:      cfg.MapsConfigPath,
			DefaultSurface:  cfg.MapsDefaultSurface,
			Provider:        cfg.MapsProvider,
			BaseURL:         cfg.MapsBaseURL,
			APIKey:          cfg.MapsAPIKey,
			GeoapifyKey:     cfg.MapsGeoapifyKey,
			MapTilerKey:     cfg.MapsMapTilerKey,
			OSRMBaseURL:     cfg.MapsOSRMBaseURL,
			TileStyleURL:    cfg.MapsTileStyleURL,
			GoogleKey:       cfg.MapsGoogleKey,
			MapboxToken:     cfg.MapsMapboxToken,
			Redis:           redisClient,
			AlertWebhook:    cfg.MapsBudgetAlertWebhook,
			RateLimitPerMin: cfg.MapsRateLimitPerMin,
			// MapService v2 (MAPSERVICE.md) — coverage-aware resolution chain.
			V2Enabled:    cfg.FeatureMapsV2Enabled,
			V2ConfigPath: cfg.MapsV2ConfigPath,
			HereKey:      cfg.MapsHereKey,
			GazetteerKey: cfg.MapsGazetteerKey,
		})
		if err != nil {
			log.Printf("[maps] config error: %v — maps disabled", err)
		} else {
			mapSvc = ms
			if cfg.FeatureMapsV2Enabled {
				// Seed coverage tiers + register the OSM contribution batch (best-effort).
				maps.RegisterMapsV2Background(ms, pool)
				// Admin cost/coverage/provider-health + contribution review console.
				maps.RegisterMapsV2Admin(r, pool,
					middleware.RequireAuthContext(supabase, rbac),
					middleware.RequirePermission(rbac, "map.admin.review"))
			}
		}
	}

	ledgerRepo := ledger.NewRepository(pool)
	ledgerSvc := ledger.NewService(ledgerRepo, redisClient)

	// One LiveKit client shared by academy live classes and paid health consults.
	// The constructor no-ops when FEATURE_LIVEKIT_ENABLED is off.
	lkClient := registerLiveKit(r, cfg, rbac, mapsAuth())
	// The free call rail for the modules with no priced session — ride and food
	// here, connect/pharmacy/lab in their own registers. It is deliberately NOT
	// the consult engine: a trip call has no price, no escrow and no health
	// audit. Flag off ⇒ nil ⇒ every module answers 503 instead of inventing a room.
	callRail := callRailFor(cfg)

	// Wires REAL per-module detail (Service, Category, Service bought, Payment
	// method, Status, Provider) into the centralized admin Transactions detail
	// endpoint for the modules that currently have a resolvable reference
	// convention. pool is non-nil here (checked above). See
	// admin_transaction_resolvers.go for what each resolver covers and why
	// marketplace P2P order escrow deliberately has none (ADR-023 retired that
	// posting path — it produces zero ledger_entries rows today).
	ledgerSvc.SetResolvers([]ledger.TransactionDetailResolver{
		NewMarketplaceBoostResolver(pool),
		NewInsurancePremiumResolver(pool),
		NewFXConversionResolver(pool),
		NewUtilityBillResolver(pool),
	})

	// Exposes the authoritative double-entry ledger to the separate trading service
	// so it can post trade CASH legs here. Flag-gated (default OFF) + service-token
	// guarded (fail-closed when the token is unset). Additive — reuses ledgerSvc only.
	RegisterInternalLedgerAPI(r, cfg, ledgerSvc)

	// The Tier-0 checkout allowance (ADR-043) rides on this shared service, so the
	// consumer-purchase gate in restaurant / estate / doctor is enabled by the SAME
	// flag as the top-up that funds it. Enabling one half alone would charge a
	// customer for a purchase that is then refused at escrow.
	// It changes only EnforceCheckoutDebitLimit — withdrawals and transfers keep
	// EnforceWalletDebitLimit and are never relaxed.
	tiersSvc := tiers.NewService(pool).WithCheckoutAllowance(cfg.FeatureCheckoutTopupTier0)
	log.Printf("[tiers] Tier-0 checkout allowance: %t (FEATURE_CHECKOUT_TOPUP_TIER0)", cfg.FeatureCheckoutTopupTier0)
	// The strict daily-cap guard every ledger.DebitGated/PostJournalGated runs
	// inside the debit tx under the wallet advisory lock (F7): wire the SHARED
	// tiers service so the in-tx check and the pooled advisory check can never
	// drift (e.g. if a tier table or rule ever diverges).
	ledgerSvc.SetDebitGuard(tiersSvc.EnforceWalletDebitLimitTx)
	walletSvc := wallet.NewService(ledgerSvc, tiersSvc)
	kycSvc := kyc.NewService(pool)
	referralSvc := referrals.NewService(pool, ledgerSvc)

	var paymentProvider providerInterfaces.PaymentProvider
	var vaProvider providerInterfaces.VirtualAccountProvider
	// paystackClient is the CONCRETE Paystack client, kept alongside the
	// paymentProvider interface var above for callers that need a
	// Paystack-specific capability not on provider.PaymentProvider (namely
	// RefundPayment — see restaurant/paystackcheckout.Gateway).
	var paystackClient *paystack.Client

	if cfg.PaystackSecretKey != "" {
		ps := paystack.NewWithBaseURL(cfg.PaystackSecretKey, cfg.PaystackBaseURL)
		paymentProvider = ps
		vaProvider = ps
		paystackClient = ps
	}

	// Each real client is wrapped with a deterministic mock fallback (mock-first
	// when creds blank / on transport error) so dev/CI run offline. The registry
	// holds them by Name, picks a configurable default, and auto-fails-over.
	var paystackDisb providerInterfaces.DisbursementProvider
	if cfg.PaystackSecretKey != "" {
		paystackDisb = paystack.NewWithBaseURL(cfg.PaystackSecretKey, cfg.PaystackBaseURL)
	}
	disbRegistry := disbursement.NewRegistry(
		disbursement.Config{DefaultProvider: cfg.TransferProviderDefault, FailoverEnabled: cfg.TransferFailoverEnabled},
		disbursement.NewLive("paystack", paystackDisb),
	)

	xferSvc := transfers.NewService(pool, ledgerSvc, tiersSvc, paymentProvider, disbRegistry)
	// Cashtag addressing for wallet recipients (@bisi / $bisi): hand the
	// transfers rail the same cashtag directory Social Pay, Events and creator
	// tips already address with, so one source of truth decides who a handle
	// belongs to. Unwired means handle recipients fail closed as not-found.
	xferSvc.SetCashtagDirectory(cashtag.NewService(pool))
	// Wire the shared audit sink so every transfer action lands in audit_logs
	// (E2E-X-029). Best-effort: the sink swallows its own errors and can never
	// fail a transfer.
	xferSvc.SetAuditor(auditSink)

	// Commission recording for realized transfer profit (nil-safe, flag-gated).
	// The recorder is built WITHOUT a ledger: the transfer's fee credit already
	// posts to ledger.AccountPaymaxRevenue — RecordFor appends the earning ROW
	// only (no double-count). Recording is gated on a real fee (fee > 0).
	// RATE NOTE: the module's actual fee is a small fixed-kobo tier (₦10/₦25/₦50),
	// while the central Finance/Money Transfer config RECORDS 10% of the transfer
	// principal — the recorded figure materially OVER-states the real fee
	// (see docs/commission).
	if cfg.FeatureCommissionEnabled {
		xferSvc.SetCommissionRecorder(commissionRecorderAdapter{svc: withReferralSplit(commission.NewService(commission.NewRepository(pool), nil), pool, cfg)})
		log.Println("[transfers] commission recording wired → Finance/Money Transfer (earning-row only; no ledger re-post)")
	}

	vaSvc := va.NewService(pool, ledgerSvc, vaProvider)
	vaHandler := va.NewHandler(vaSvc)
	// Upgrading a user to Tier 1+ auto-provisions their NGN virtual account with
	// the provider (idempotent; also self-heals via GET /finance/va/me).
	kycSvc.WithVAProvisioner(vaSvc)

	// Operator-tunable Paymax FX markup (ADR-030): the customer-facing fee lives in
	// fx_markup_rates where an admin can change it at runtime (no restart, no
	// cache: resolved per quote). Seeded at 1%. The legacy wallet quote/convert
	// service has no FX provider wired, so only the markup admin surface mounts.
	fxMarkupHandler := fx.NewMarkupHandler(fx.NewMarkupStore(pool))

	// Webhook handler. Signature verification uses the PAYSTACK client directly
	// (its HMAC secret is the Paystack key), so DVA credits, transfer settle and
	// dues/fees/food order fulfilments land.
	var webhookHandler *webhooks.PaystackHandler
	if paystackClient != nil {
		webhookHandler = webhooks.NewPaystackHandler(paystackClient, vaSvc, xferSvc, walletSvc)
	}

	walletHandler := wallet.NewHandler(walletSvc)
	kycHandler := kyc.NewHandler(kycSvc)
	referralHandler := referrals.NewHandler(referralSvc)
	// Transfers handler is flag-aware: each route family returns 503 when its
	// go-live flag is off (FEATURE_WALLET_TRANSFERS_ENABLED / FEATURE_BANK_TRANSFERS_ENABLED).
	transfersHandler := transfers.NewHandler(xferSvc, cfg.FeatureWalletTransfersEnabled, cfg.FeatureBankTransfersEnabled)
	transfersAdminHandler := transfers.NewAdminHandler(xferSvc)

	// Base finance group — all routes require auth. RequireAuthContext validates the
	// bearer token and sets user_id; requireUserID then fail-closes if it's missing.
	// Both are needed: without RequireAuthContext user_id is never set and every
	// finance route 401s even with a valid token.
	finance := r.Group("/api/finance")
	finance.Use(middleware.RequireAuthContext(supabase, rbac))
	finance.Use(requireUserID())
	// ESTD-D028: the only group hosting the support view-as read allow-list
	// (middleware.supportImpersonationReadRoutes). Validates the session, audits
	// the request (fail closed) and swaps the identity to the target user.
	finance.Use(guards.applyImpersonation())

	// The registry decides which modules an environment publishes — without these
	// routes mounted, GET /api/v1/modules/visibility 404s and every client falls
	// back to "unknown ⇒ show everything", so publication state has no effect
	// anywhere. Staging and production were seeded to match their pre-mount
	// behaviour (migration 20261216000000), so this wiring is a no-op on deploy.
	modRegistrySvc := modules.NewService(pool, modules.Environment(cfg.AppEnv), func(envFlag string) bool {
		// The FEATURE_* kill switch for this process, read from the environment. It
		// gates INDEPENDENTLY of publication: a module must be both published for the
		// tier AND flag-enabled here to be visible.
		return os.Getenv(envFlag) == "true"
	})
	modPublic := r.Group("/api/v1")
	modAdmin := r.Group("/api/v1/admin")
	modAdmin.Use(mapsAuth())
	modAdmin.Use(requireUserID())
	modules.Register(modPublic, modAdmin, pool, rbac,
		modules.Environment(cfg.AppEnv), func(envFlag string) bool { return os.Getenv(envFlag) == "true" })

	// Per-user effective access. Authenticated and user-scoped: the id comes from the
	// validated token, never from the client. The unauthenticated /modules/visibility
	// above stays the environment-level list.
	finance.GET("/modules/access", modules.NewHandler(modRegistrySvc).MyAccess)

	// Server-side enforcement, mounted AFTER auth so an unauthenticated caller still
	// gets 401 rather than 503 (and cannot probe which modules exist).
	// DEFAULTS TO OBSERVE-ONLY. With FEATURE_MODULE_GATE_ENFORCE unset it resolves the
	// module for each request and LOGS what it would have refused, refusing nothing.
	// The route map is hand-built from gin Group() registrations and has never met real
	// traffic; a wrong prefix would 503 a working endpoint, so it earns enforcement by
	// running silently first. Unmapped paths and every /admin surface are always allowed.
	finance.Use(modulegate.New(modRegistrySvc, modulegate.Options{
		Enabled: cfg.FeatureModuleGateEnforce,
	}))
	log.Printf("[modules] registry mounted (env=%s); server gate enforce=%v",
		cfg.AppEnv, cfg.FeatureModuleGateEnforce)

	// Routes are always mounted; the handler returns 503 per family when the
	// corresponding go-live flag is off (gate: flag=false → 503). All money
	// mutations require an Idempotency-Key, post balanced ledger entries, and
	// enforce tier limits fail-closed inside the service.
	transferGroup := finance.Group("/transfers")
	// E2E-SEC-058: per-user rate limit on the money-moving initiates (the
	// finding's repro was 15 rapid transfers with no 429). The other GETs and
	// the non-money helpers stay unmetered.
	transferRate := middleware.PerUserRateLimit(redisClient, "finance-transfer", cfg.FinanceTransferRatePerMin)
	// .review/cashtag-security.md MAJOR M1: the resolve oracle is metered like
	// the initiates. The old "GETs stay unmetered" rule predates cashtag
	// addressing, which gave this lookup a short, low-entropy,
	// dictionary-shaped namespace — unmetered, one authenticated account can
	// walk the whole handle wordlist (two cheap indexed reads per hit) in
	// minutes. POST /resolve-account is metered for the same "spends a lookup
	// per call" reason.
	transferGroup.GET("/paymax/resolve", transferRate, transfersHandler.ResolvePaymax)
	transferGroup.POST("/paymax", transferRate, transfersHandler.InitiatePaymax)
	transferGroup.POST("/bank", transferRate, transfersHandler.InitiateBank)
	// Multi-provider bank payout surface (gated by FEATURE_BANK_TRANSFERS_ENABLED
	// inside the handler). Idempotency-Key required on initiates.
	transferGroup.POST("/bank-to-bank", transferRate, transfersHandler.InitiateBankToBank)
	transferGroup.GET("/banks", transfersHandler.ListBanks)
	// resolve-account spends a PSP lookup per call — metering it bounds the
	// cost of an account-number spray the same way the initiates are bounded.
	transferGroup.POST("/resolve-account", transferRate, transfersHandler.ResolveAccount)
	transferGroup.GET("/beneficiaries", transfersHandler.ListBeneficiaries)
	transferGroup.POST("/beneficiaries", transferRate, transfersHandler.SaveBeneficiary)
	transferGroup.DELETE("/beneficiaries/:id", transfersHandler.DeleteBeneficiary)
	transferGroup.GET("/pin/status", transfersHandler.PinStatus)
	// PIN endpoints get a tighter budget: /pin/verify is a brute-force oracle
	// on a 4-6 digit space, so the 30/min transfer budget is too generous.
	pinRate := middleware.PerUserRateLimit(redisClient, "finance-pin", cfg.FinancePinRatePerMin)
	transferGroup.POST("/pin", pinRate, transfersHandler.SetPin)
	transferGroup.POST("/pin/verify", pinRate, transfersHandler.VerifyPin)

	// Mounted on the root engine with requireUserID + RequireAuthContext so the
	// permission middleware can read the caller; per-route RBAC fail-closed.
	transfersAdmin := r.Group("/api/finance/admin/transfers")
	transfersAdmin.Use(mapsAuth()) // RequireAuthContext + mirror user_id
	transfersAdmin.GET("", middleware.RequirePermission(rbac, "finance.admin.transfers"), transfersAdminHandler.List)
	transfersAdmin.GET("/provider-health", middleware.RequirePermission(rbac, "finance.admin.transfers"), transfersAdminHandler.ProviderHealth)
	transfersAdmin.GET("/:id", middleware.RequirePermission(rbac, "finance.admin.transfers"), transfersAdminHandler.Get)
	transfersAdmin.POST("/:id/retry", middleware.RequirePermission(rbac, "finance.admin.transfers"), guards.stepUp("finance.admin.transfers.retry"), transfersAdminHandler.Retry)
	transfersAdmin.POST("/:id/reverse", middleware.RequirePermission(rbac, "finance.admin.transfers"), guards.stepUp("finance.admin.transfers.reverse"), transfersAdminHandler.Reverse)

	// READ-ONLY reporting over ledger_entries — the only source of truth for money
	// movement across every module (there is no per-module transactions table).
	// Deliberately a NEW permission slug, not a reuse of finance.admin.transfers
	// (that slug is scoped to the bank-transfer console, not all ledger activity).
	ledgerAdminHandler := ledger.NewAdminHandler(ledgerSvc)
	ledgerAdmin := r.Group("/api/finance/admin/transactions")
	ledgerAdmin.Use(mapsAuth()) // RequireAuthContext + mirror user_id
	ledgerAdmin.GET("", middleware.RequirePermission(rbac, "finance.admin.transactions.view"), ledgerAdminHandler.ListTransactions)
	ledgerAdmin.GET("/:id", middleware.RequirePermission(rbac, "finance.admin.transactions.view"), ledgerAdminHandler.GetTransaction)

	if cfg.FeatureWalletEnabled {
		walletGroup := finance.Group("/wallet")
		walletGroup.GET("/balance", walletHandler.GetBalance)
		walletGroup.GET("/transactions", walletHandler.ListTransactions)
	}

	if cfg.FeatureVirtualAccountsEnabled {
		vaGroup := finance.Group("/va")
		vaGroup.GET("/me", vaHandler.GetMe)
	}

	if cfg.FeatureReferralsEnabled {
		refGroup := finance.Group("/referrals")
		refGroup.GET("/me", referralHandler.GetMe)

		// Referral Earning System (PRD v1.1 incl. §7A default-referrer/house engine).
		// Member routes under /api/finance/referral/* (auth via finance group's
		// requireUserID); admin routes under /api/referral/admin/* with per-route
		// RBAC (referral.*) applied inside each Register fn. Pool may be nil in
		// REST-only deployments — the aggregators no-op on a nil pool.
		if pool != nil {
			referralMember := finance.Group("/referral")
			referralAdmin := r.Group("/api/referral/admin")
			// RequireAuthContext must run FIRST — it sets the user_id
			// requireUserID fail-closes on (same trap as the finance group).
			referralAdmin.Use(middleware.RequireAuthContext(supabase, rbac))
			referralAdmin.Use(requireUserID())
			RegisterReferral(referralMember, referralAdmin, pool, rbac, cfg.FeatureReferralInviteAliasEnabled) // attribution/house/ledger/config (§7A) + alias requests (INVITE-001, flag-gated)
			RegisterReferralEcon(referralMember, referralAdmin, pool, rbac)  // campaigns/gamification/overrides/merchant
			RegisterReferralTrust(referralMember, referralAdmin, pool, rbac) // risk/compliance/finance/analytics
		}
	}

	// SUPERSEDES the §7A house/reassignment model with a no-network-depth design.
	// Mounted at NEW prefixes on the root engine (leaving the older
	// /api/finance/referral routes above intact — additive brownfield rule):
	//   user    : /v1/referrals/*         (Bearer; object-level authZ)
	//   admin   : /v1/admin/referrals/*   (per-route RBAC referral.admin.*)
	//   internal: /internal/referrals/*   (service-to-service X-Internal-Secret)
	// Gated by FEATURE_REFERRAL_REWARDS_ENABLED + a non-nil pool. Money reuses the
	// finance ledger (balanced double-entry credit; balanced reversal on refund).
	if cfg.FeatureReferralRewardsEnabled && pool != nil {
		// Capture the engine service so the Phase-1 revenue modules (bills, marketplace)
		// can emit PurchaseSettled/PurchaseRefunded into it (PRD §2.5/§7.1). rewardSvc
		// stays nil if the engine returns nil (nil pool), keeping all emits nil-safe.
		rewardSvc = RegisterReferralRewards(r, pool, rbac, mapsAuth(), cfg.ReferralRewardsInternalSecret,
			middleware.PerUserRateLimit(redisClient, "referrals-attribute", cfg.ReferralAttributeRatePerMin))
	}

	// Referral commission-split catch-up: pays referrers for commission_earnings
	// rows written outside commission.Service (frontend-web's utility path inserts
	// them directly, so the ReferralHook never fires). Same flag as the hook;
	// idempotent with it — see commissionsplit.Sweep.
	if cfg.FeatureReferralCommissionSplitEnabled && pool != nil {
		commissionsplit.NewService(pool, ledger.NewService(ledger.NewRepository(pool), nil), true).
			StartSweeper(context.Background(), 5*time.Minute, commissionsplit.SweepOptions{
				MinAge: 2 * time.Minute, Lookback: 7 * 24 * time.Hour, Limit: 200,
			})
	}

	// Member routes under /api/finance/insurance/* (auth via finance group);
	// admin under /api/insurance/admin/* (RBAC insurance.*); provider webhooks
	// under /internal/webhooks/{mycover,octamile} (UNauthenticated — signature
	// verified inside the gateway). Reuses wallet/ledger/settlement/kyc.
	// insuranceSvcs is captured here (function scope, not the if-block below) so
	// the transport/parcel wiring further down can reuse the SAME policy/catalog
	// services for real Goods-in-Transit cover, instead of constructing a second,
	// redundant set. Stays nil when insurance is disabled — every consumer must
	// treat that as "insurance unavailable", never dereference without a check.
	var insuranceSvcs *InsuranceServices
	if cfg.FeatureInsuranceEnabled && pool != nil {
		// Pass the bare finance group: RegisterInsurance/RegisterInsuranceClaims
		// add the "/insurance" segment themselves (same trap as savings below).
		insuranceAdmin := r.Group("/api/insurance/admin")
		// RequireAuthContext must run FIRST — it sets the user_id requireUserID
		// fail-closes on (same trap as the finance group).
		insuranceAdmin.Use(middleware.RequireAuthContext(supabase, rbac))
		insuranceAdmin.Use(requireUserID())
		// Pass the ROOT group: webhooks.Register adds "/internal/webhooks" itself
		// (same double-mount trap as above — a doubled path silently 404s every
		// real provider delivery).
		insuranceWebhooks := r.Group("") // provider-signed, no user auth
		// Backend-owned presigned R2 uploads for application-form identity/evidence
		// creds → the upload endpoint fails closed with 503 (never a fabricated URL).
		// Insurance form images get their OWN bucket so it can be public without
		// exposing the doctor documents and other private objects in R2Bucket.
		// MyCover fetches these URLs server-to-server — and probes them with HEAD,
		// which a SigV4 presigned GET rejects with 403 (the method is part of the
		// signature) — so the URL must be plain and unauthenticated.
		insuranceBucket := cfg.R2InsuranceBucket
		if insuranceBucket == "" {
			insuranceBucket = cfg.R2Bucket
		}
		insurancePublicBase := cfg.R2InsurancePublicBaseURL
		if insurancePublicBase == "" {
			insurancePublicBase = cfg.R2PublicBaseURL
		}
		insurancePresigner := r2.New(r2.Config{
			AccountEndpoint: cfg.R2AccountEndpoint,
			Bucket:          insuranceBucket,
			AccessKeyID:     cfg.R2AccessKeyID,
			SecretAccessKey: cfg.R2SecretAccessKey,
			Region:          cfg.R2Region,
			PublicBaseURL:   insurancePublicBase,
		})
		// Embedded-cover member notifications ride the shared asynq
		// notifications queue (same pattern as investNotifier/freNotifier
		// below); nil-safe — no Redis ⇒ nil notifier ⇒ notifySafe no-ops.
		var embeddedNotifier embedded.Notifier
		if cfg.RedisURL != "" {
			if aClient, qerr := queue.NewClient(cfg.RedisURL); qerr == nil {
				notifSvc := notifications.NewService(aClient)
				embeddedNotifier = embeddedNotifierFunc(func(ctx context.Context, userID, kind, message string) {
					_ = notifSvc.Send(ctx, notifications.Notification{
						UserID:   userID,
						Event:    notifications.EventOrderStatusUpdate,
						Title:    "Insurance cover",
						Body:     message,
						Data:     map[string]any{"kind": kind},
						Channels: []notifications.Channel{notifications.ChannelPush, notifications.ChannelInApp},
					})
				})
			}
		}
		insuranceSvcs = RegisterInsurance(finance, insuranceAdmin, pool, rbac, insurancePresigner, insuranceBucket, cfg) // gateway/catalog/policy/quote/saga/consent
		RegisterInsuranceClaims(finance, insuranceAdmin, insuranceWebhooks, pool, rbac, cfg.LedgerServiceToken,
			auditSink, embeddedNotifier, cfg.FeatureInsuranceProviderImportEnabled) // claims/embedded/webhooks/reconciliation + audit/notify sinks
	}

	// Member /api/finance/stays/* (auth via finance group); ops admin
	// /api/stays/admin/* (RBAC stays.admin.*); hotelier extranet
	// /api/stays/extranet/* (RBAC stays.hotelier.*, object-scoped); supplier
	// webhooks /internal/webhooks/stays-supplier (signature-verified, no user auth).
	// Reuses wallet/ledger/settlement (hold→charge→release saga, Naira payouts).
	if cfg.FeatureStaysEnabled && pool != nil {
		staysMember := finance.Group("/stays")
		staysAdmin := r.Group("/api/stays/admin")
		// staysAdmin/staysExtranet mount on the ROOT engine (not `finance`), so
		// RequireAuthContext is needed here — it sets the user_id requireUserID
		// fail-closes on.
		staysAdmin.Use(middleware.RequireAuthContext(supabase, rbac), requireUserID())
		staysExtranet := r.Group("/api/stays/extranet")
		staysExtranet.Use(middleware.RequireAuthContext(supabase, rbac), requireUserID())
		staysWebhooks := r.Group("/internal/webhooks")                                                // provider-signed, no user auth
		RegisterStays(staysMember, staysAdmin, pool, rbac, cfg, tiersSvc)                             // supply-gateway/search/prebook→book saga/pricing
		RegisterStaysExtranet(staysMember, staysAdmin, staysExtranet, staysWebhooks, pool, rbac, cfg) // ari/extranet/settlement/reviews/webhooks
	}

	// inventory with ledger escrow + guarded state machine + serving resolver) ---
	// Member /api/finance/placement/* (auth via finance group); admin
	// /api/placement/admin/* (per-route RBAC placement.admin.*); PUBLIC (no auth)
	// /api/finance/placement/{landing,events} mounted on the root engine (consumer
	// landing pages can't send a Bearer). Money REUSES the finance ledger: HOLD =
	// wallet.Debit (tier-checked) → PLACEMENT_ESCROW; REFUND = ledger.PostReversal;
	// RECOGNIZE = ledger.PostJournal → PLACEMENT_REVENUE.
	if cfg.FeaturePlacementEnabled && pool != nil {
		placementMember := finance // member.Group("/placement") is created inside RegisterPlacement
		placementAdmin := r.Group("/api/placement/admin")
		// RequireAuthContext populates the user_id that requireUserID fail-closes
		// on — omitting it 401s every route even with a valid token.
		placementAdmin.Use(mapsAuth())
		placementAdmin.Use(requireUserID())
		// BARE /api/finance, not /api/finance/placement: RegisterPlacement adds the
		// "/placement" segment itself — same double-mount trap as savings below.
		placementPublic := r.Group("/api/finance") // unauthenticated landing/events
		RegisterPlacement(placementMember, placementAdmin, placementPublic, pool, rbac, ledgerSvc, walletSvc, tiersSvc)
	}

	// Each module: member /api/finance/<mod>/* (auth via finance group) + admin
	// /api/<mod>/admin/* (RBAC <mod>.admin.*). Reuse scheduler/escrow/cashtag/
	// credential/points shared primitives. NL-1..12 invariants enforced in-module.
	if cfg.FeatureSavingsEnabled && pool != nil {
		// Pass the bare finance group: savings.Handler.Register adds the "/savings"
		// segment itself — passing finance.Group("/savings") double-mounts the
		// routes at /api/finance/savings/savings/*. Same for RegisterSocialPay
		// (E2E-FIN-043).
		RegisterSavings(finance, adminGroupTop5(r, "/api/savings/admin", mapsAuth()), cfg, pool, rbac, auditSink)
	}
	// AI-trading fund (Module-KYC + fund wallet). Mounted at the paths the module
	// documents and the clients call:
	//   member /api/v1/trading/*        — mobile src/features/aitrading/api.ts
	//   admin  /api/v1/admin/trading/*  — frontend-admin tradingAdminService.ts
	// Both groups need RequireAuthContext BEFORE requireUserID: the former mirrors
	// user_id into the gin context, and without it requireUserID 401s every call
	// even with a valid token (the same trap the base finance group documents).
	// cfg.FeatureAITradingEnabled is the stricter SECOND gate, passed through to
	// expose /evaluate + the promotion-ladder admin routes.
	if cfg.FeatureTradingEnabled && pool != nil {
		tMember := r.Group("/api/v1/trading")
		tMember.Use(mapsAuth())
		tMember.Use(requireUserID())
		tAdmin := r.Group("/api/v1/admin/trading")
		tAdmin.Use(mapsAuth())
		tAdmin.Use(requireUserID())
		walSvc, _ := trading.Register(ctx, tMember, tAdmin, pool, rbac, ledgerSvc,
			int64(cfg.TradingFeeBps), int64(cfg.TradingHurdleBps), cfg.FeatureAITradingEnabled)
		// The fund-integrity scan is worthless without a caller — Reconcile and
		// SnapshotNAV both existed with none, the same defect class as
		// risk.Inputs.Circuit. One sweep per hour: snapshot the NAV, cross-check every
		// journal against its ledger leg, and halt new deposits if they disagree.
		tradingwallet.StartFundSentinel(ctx, walSvc, tradingwallet.FundSentinelInterval)
		log.Printf("[trading] mounted /api/v1/trading + /api/v1/admin/trading (fee %dbps, hurdle %dbps, ai=%v)",
			cfg.TradingFeeBps, cfg.TradingHurdleBps, cfg.FeatureAITradingEnabled)
	}
	if cfg.FeatureSocialPayEnabled && pool != nil {
		// E2E-FIN-043: pass the BARE finance group — social.Handler.Register adds
		// "/social" itself, so the canonical /api/finance/social/* now works.
		// RegisterSocialPay additionally re-mounts /api/finance/social/social/*
		// as a backward-compatible alias for already-deployed callers.
		RegisterSocialPay(finance, adminGroupTop5(r, "/api/social/admin", mapsAuth()), pool, rbac, auditSink)
	}
	if cfg.FeatureEventsEnabled && pool != nil {
		// adminGroupTop5 applies authMW BEFORE requireUserID — RequireAuthContext
		// populates ginutil.UserID(c); without it every admin route 401s.
		RegisterEvents(finance.Group("/events"), adminGroupTop5(r, "/api/events/admin", mapsAuth()), cfg, pool, rbac, rtHub, auditSink, paystackClient, webhookHandler)
	}
	if cfg.FeatureLoyaltyEnabled && pool != nil {
		RegisterLoyalty(finance.Group("/loyalty"), adminGroupTop5(r, "/api/loyalty/admin", mapsAuth()), pool, rbac, auditSink)
		RegisterLoyaltyBlack(finance.Group("/loyalty"), adminGroupTop5(r, "/api/loyalty/admin/black", mapsAuth()), pool, rbac, auditSink)
	}
	if cfg.FeatureCreatorsEnabled && pool != nil {
		RegisterCreators(finance.Group("/creators"), adminGroupTop5(r, "/api/creators/admin", mapsAuth()), pool, rbac, cfg, auditSink)
	}
	if cfg.FeatureP2PMarketEnabled && pool != nil {
		RegisterP2PMarket(finance, adminGroupTop5(r, "/api/p2p/admin", mapsAuth()), pool, rbac, auditSink)
	}

	// what Spotlight earns on every service). Rate registry (audited), fee
	// calculator (integer kobo/bps, floor division), idempotent realized-earnings
	// ledger, and profit reports. Member surface /api/finance/commission/* with
	// per-route RBAC (finance.commission.read|manage). Revenue recognition REUSES
	// the finance ledger: DR provider_clearing → CR AccountCommission. ---
	commission.RegisterCommission(
		finance,
		adminGroupTop5(r, "/api/commission/admin", mapsAuth()),
		pool, rbac, ledgerSvc, cfg.FeatureCommissionEnabled,
	)

	// Shared platform (providers/records/rx/consent/scheduling/consult/intake)
	// under FeatureHealthEnabled; each vertical additionally gated by its own
	// flag. Member /api/finance/health/<vertical>/* (auth via finance group);
	// admin /api/health/<vertical>/admin/* (RBAC health.<vertical>.*). Reuses
	// escrow (HELD→RELEASE→REFUND), scheduler, transport last-mile, wallet/ledger.
	// Paid consult sessions (telemedicine, vet, pharmacy, lab). Built BEFORE the
	// health modules so the vet and telemedicine services receive the same
	// engine at construction time; the HTTP surface stays inert until a module
	// books a session, and media fails closed when LiveKit is off.
	var consultRooms *consultengine.Service
	if pool != nil {
		consultRooms = RegisterConsult(r, mapsAuth(), pool, ledgerSvc, lkClient, cfg, auditSink)
		if consultRooms != nil {
			go consultRooms.RunSweeper(context.Background(), 30*time.Second)
		}
	}
	// Compile-time proof that the engine satisfies both module seams. If either
	// interface drifts, this file stops building rather than a booking failing
	// at runtime.
	var (
		_ healthvet.ConsultRoomEngine = consultRooms
		_ telemedicine.ConsultEngine  = consultRooms
	)
	if cfg.FeatureHealthEnabled && pool != nil {
		RegisterHealth(finance, adminGroupTop5(r, "/api/health/admin", mapsAuth()), pool, rbac, cfg, auditSink) // shared platform
		if cfg.FeatureHealthPharmacyEnabled {
			// PHARMACY-001: NOT adminGroupTop5 — that helper applies requireUserID()
			// on the group, which would run BEFORE RegisterHealthPharmacy's own
			// ag.Use(RequireAuthContext(...)) and abort every request with
			// "authentication required" before auth ever ran (Gin group
			// middleware executes in registration order; a group inherits its
			// parent's chain ahead of anything added later). RequireAuthContext
			// already rejects a missing/invalid token itself, so requireUserID()
			// adds nothing here besides that ordering hazard — see
			// health_pharmacy_routes.go's own comment at ag.Use(...).
			pharmacySvc := RegisterHealthPharmacy(finance, r.Group("/api/health/pharmacy/admin"), pool, rbac, auditSink, cfg, supabase, redisClient)
			// Symptom-based medication search addon — its own flag AND'd with
			// the pharmacy flag (FEATURE_PHARMACY_SYMPTOM_SEARCH_ENABLED).
			if cfg.FeaturePharmacySymptomSearchEnabled {
				symptomSvc := RegisterHealthSymptomSearch(ctx, finance, adminGroupTop5(r, "/api/health/pharmacy/admin", mapsAuth()), pool, redisClient, rbac)
				// Order seams (PRD §10 review cases + §5.5 quantity caps): hand
				// the symptom addon's collaborators to the pharmacy order flow.
				// Flag off ⇒ this block never runs ⇒ nil seams ⇒ CreateOrder
				// behavior unchanged.
				WireSymptomOrderSeams(pharmacySvc, symptomSvc, pool)
			}
		}
		if cfg.FeatureHealthLabEnabled {
			// PHARMACY-006-shaped bug: NOT adminGroupTop5 — see the comment on
			// RegisterHealthLab's own ag.Use(RequireAuthContext(...)) call for
			// why (identical ordering hazard to pharmacy's admin group, fixed
			// the same way).
			RegisterHealthLab(finance, r.Group("/api/health/lab/admin"), pool, rbac, auditSink, cfg, supabase)
		}
		// Read-only capabilities for the mobile provider portal (ADR-PR915).
		// Always mounted; answers 503 while FEATURE_PROVIDER_PORTAL_ENABLED is off.
		healthportal.Register(finance, pool, cfg.FeatureProviderPortalEnabled)
		if cfg.FeatureHealthVetEnabled {
			// PHARMACY-006/LAB-003-shaped bug: NOT adminGroupTop5 — see the
			// comment on RegisterHealthVet's own ag.Use(RequireAuthContext(...))
			// call for why (identical ordering hazard, fixed the same way).
			RegisterHealthVet(finance, r.Group("/api/health/vet/admin"), pool, rbac, cfg, supabase, auditSink, consultRooms)
			// Mode-B (assisted) VCN verification: vet gets verified without ever
			// seeing the VCN portal; ops confirms out-of-band; capability granted
			// only on approval. Member /api/finance/health/vet/verification/*,
			// admin /api/health/vet/admin/verification/* (health.vet.review).
			// Same adminGroupTop5 fix applies — this is a second, independent
			// admin group instance sharing the path prefix, not the same
			// middleware chain as RegisterHealthVet's own group above.
			vcnPresigner := r2.New(r2.Config{
				AccountEndpoint: cfg.R2AccountEndpoint,
				Bucket:          cfg.R2Bucket,
				AccessKeyID:     cfg.R2AccessKeyID,
				SecretAccessKey: cfg.R2SecretAccessKey,
				Region:          cfg.R2Region,
			})
			RegisterHealthVCNVerification(finance, r.Group("/api/health/vet/admin"), pool, rbac, supabase, vcnPresigner)
		}
		// AI Symptom Checker (triage & navigation, NOT diagnosis) — reuses the care
		// loop + wallet + clinician-governed red-flag layer. SC-1..SC-12 enforced.
		if cfg.FeatureHealthTriageEnabled {
			RegisterHealthTriage(r, finance, pool, rbac, mapsAuth(), ledgerSvc, mapSvc,
				cfg.AnthropicAPIKey, cfg.RedisURL, cfg.TriageEngine, cfg.InfermedicaAppID,
				cfg.InfermedicaAppKey, cfg.TriageWhatsAppSecret, cfg.FeatureHealthTriageWhatsAppEnabled, auditSink)
		}
	}

	// Reuses wallet ledger (reward credits), KYC/tiers, RBAC academy.*; exam
	// beachhead behind its own sub-flag. Member /api/finance/academy/*,
	// admin /api/academy/admin/* (+ /api/academy for identity/curriculum/commerce).
	if cfg.FeatureAcademyEnabled && pool != nil {
		academyRTC := rtc.NewIssuer(rtc.Config{
			VideoSDKAPIKey: cfg.VideoSDKAPIKey,
			VideoSDKSecret: cfg.VideoSDKSecret,
		})
		// RAILS_MODE seam: select the HTTP fake/sandbox/live adapters for the four
		// unbacked academy rails (BNPL/payout/disburse/billing). nil per-rail ⇒ that
		// package keeps its in-process dev stub (academy_rails_external.go).
		academyBNPL, academyDisburse, academyBilling, academyPayout := academyRails(cfg)
		// Self-hosted LiveKit (FEATURE_LIVEKIT_ENABLED) replaces the dev stub / VideoSDK for live
		// classes when it is configured and valid; flag off leaves the previous provider in place.
		// With the flag on but LiveKit unusable, live classes refuse (they do not fall back to the stub).
		academyLive := academyLiveRoomsFor(cfg, lkClient)
		RegisterAcademy(r, finance, pool, rbac, mapsAuth(), ledgerSvc, academyRTC, academyLive, academyBNPL, academyDisburse, academyBilling, academyPayout, paymentProvider, cfg.FeatureAcademyExamEnabled, cfg.FeatureAcademySpineEnabled, cfg.FeatureAcademyEduPayEnabled, cfg.FeatureAcademyCredentialsEnabled, cfg.FeatureAcademyLiveEnabled, cfg.FeatureAcademySchoolsEnabled, cfg.FeatureAcademyTutorEnabled, cfg.FeatureAcademyFeesEnabled, cfg.FeatureAcademyTuitionEnabled, webhookHandler, cfg.FeatureInternalAcademyAPIEnabled, cfg.LedgerServiceToken)

		// EdTech PLATFORM super-admin oversight (SU-01..SU-12): read-only cross-tenant
		// console backend at /api/academy/admin/platform/*, gated purely by the seeded
		// platform_edtech_admin capability. Behind the academy fees flag (the same flag
		// that lights up the fees data these screens observe). No money path.
		if cfg.FeatureAcademyFeesEnabled {
			RegisterAcademyPlatform(r, pool, rbac, middleware.RequireAuthContext(supabase, rbac))
		}

		// Inbound academy rail webhooks (signature-verified, idempotent), mounted on
		// the unauthenticated /internal/webhooks group. Only when RAILS_MODE is active.
		if m := strings.ToLower(strings.TrimSpace(cfg.RailsMode)); m != "" && m != "off" {
			academyWebhookGroup := r.Group("/internal/webhooks") // provider-signed, no user auth
			awh := newAcademyWebhookHandler(context.Background(), pool, ledgerSvc, cfg)
			registerAcademyWebhooks(academyWebhookGroup, awh)
		}
	}

	if fxMarkupHandler != nil {
		fxAdmin := r.Group("/api/finance/admin/fx")
		fxAdmin.Use(mapsAuth()) // RequireAuthContext + mirror user_id
		fxAdmin.GET("/markup", middleware.RequirePermission(rbac, "finance.admin.fx_markup"), fxMarkupHandler.ListRates)
		fxAdmin.PUT("/markup", middleware.RequirePermission(rbac, "finance.admin.fx_markup"), fxMarkupHandler.SetRate)
		fxAdmin.GET("/markup/audit", middleware.RequirePermission(rbac, "finance.admin.fx_markup"), fxMarkupHandler.ListAudit)
	}

	// Smart order routing across Eversend + VertoFX, spread engine, treasury,
	// unified multi-currency ledger, quote->lock->execute with idempotency.
	if cfg.FeatureFXOrchestrationEnabled {
		orchStore := orchestration.NewSQLStore(pool)

		providers, err := buildFXProviders(&cfg)
		if err != nil {
			log.Fatalf("[fx] failed to build providers: %v", err)
		}
		// Spread rule card comes from public.fx_markup_rates — the SAME table the
		// legacy wallet FX service prices from — so one admin change at
		// PUT /api/finance/admin/fx/markup moves BOTH FX surfaces (ADR-032).
		// Reloaded once per quote, so a change is live with no restart.
		// The in-code rules below are only the bootstrap value used before the first
		// refresh; they are the same rows the migration seeds, so the two agree even
		// in that window. The DB is authoritative from the first quote onward.
		spreadEngine := orchestration.NewSpreadEngine(fx.DefaultMarkupBPS,
			orchestration.SpreadRule{Corridor: "USD-NGN", Tier: "business", BPS: 75, MinBPS: 50, MaxBPS: 150},
			orchestration.SpreadRule{Corridor: "USD-NGN", BPS: 120, MinBPS: 80, MaxBPS: 200},
			orchestration.SpreadRule{Corridor: "USD-XAF", BPS: 150, MinBPS: 100, MaxBPS: 250},
		).WithSource(orchestration.NewSQLSpreadSource(pool))
		floatBuckets := []orchestration.FloatBucket{
			{Provider: "eversend", Currency: "USD", BalanceMinor: 820_000_00, LowWaterMinor: 200_000_00, HighWaterMinor: 1_000_000_00, ExposureLimitMinor: 5_000_000_00},
			{Provider: "eversend", Currency: "NGN", BalanceMinor: 1_800_000_000_00, LowWaterMinor: 250_000_000_00, HighWaterMinor: 9_000_000_000_00, ExposureLimitMinor: 50_000_000_000_00},
		}
		if cfg.FeatureVertoFXEnabled {
			// Seed VertoFX float so it is not scored 0-liquidity / failing CanCover.
			floatBuckets = append(floatBuckets,
				orchestration.FloatBucket{Provider: "vertofx", Currency: "USD", BalanceMinor: 600_000_00, LowWaterMinor: 150_000_00, HighWaterMinor: 800_000_00, ExposureLimitMinor: 4_000_000_00},
				orchestration.FloatBucket{Provider: "vertofx", Currency: "NGN", BalanceMinor: 2_400_000_000_00, LowWaterMinor: 250_000_000_00, HighWaterMinor: 9_000_000_000_00, ExposureLimitMinor: 50_000_000_000_00},
			)
		}
		treasury := orchestration.NewTreasury(floatBuckets)
		// Quote lifecycle: Redis-backed when available (multi-instance safe),
		// else in-memory.
		var quoteStore orchestration.QuoteStore
		if redisClient != nil {
			quoteStore = orchestration.NewRedisQuoteBook(redisClient, 90*time.Second)
		}

		// Rate-integrity feed: versioned, staleness- and spike-guarded rate store
		// (RT-002/RT-005/RT-006). Seeded from the deterministic baseline and kept
		// fresh by a refresher until live provider ticks call Publish directly; a
		// stale corridor rate then blocks quoting fail-closed.
		rateFeed := orchestration.NewRateFeed(orchestration.RateFeedConfig{
			TTL: 30 * time.Minute, MaxDeviationPct: 10, Source: "baseline",
		})
		orchestration.StartRateFeedRefresher(ctx, rateFeed, 5*time.Minute)

		// Limits & velocity: per-tier per-txn/daily/monthly caps + anti-structuring
		// throttle, denominated in USD and normalized via the mid rate (TS-8). Usage
		// is ledger-derived. A hard gate before any conversion is priced.
		limitsEngine := orchestration.NewLimitsEngine("USD",
			orchestration.LimitRule{PerTxnMinMinor: 1_00, PerTxnMaxMinor: 10_000_00, DailyMaxMinor: 20_000_00, MonthlyMaxMinor: 100_000_00, MaxTxnsPerHour: 30},
			map[string]orchestration.LimitRule{
				"business": {PerTxnMinMinor: 1_00, PerTxnMaxMinor: 250_000_00, DailyMaxMinor: 1_000_000_00, MonthlyMaxMinor: 5_000_000_00, MaxTxnsPerHour: 200},
			},
			orchestration.NewStoreUsage(orchStore, "USD"),
		)

		orchSvc := orchestration.NewService(providers, orchStore, orchestration.Options{
			Spread: spreadEngine, Treasury: treasury, QuoteStore: quoteStore, Rates: rateFeed, Limits: limitsEngine, LockWindow: 90 * time.Second,
		}, orchestration.WithDefaultProvider(cfg.FXDefaultProvider))
		// Outbound webhooks (signed) to the caller endpoint, when configured.
		orchSvc.SetEmitter(orchestration.NewWebhookEmitter(cfg.PaymaxWebhookOutURL, cfg.PaymaxWebhookSecret))
		// Automated treasury rebalancing + balance.low alerts.
		orchestration.StartTreasuryMonitor(ctx, orchSvc, time.Minute)
		// Daily reconciliation (ledger-derived source until a provider settlement
		// feed is wired). Emits recon.completed per provider.
		orchestration.StartReconScheduler(ctx, orchSvc, orchestration.NewLedgerSettlementSource(orchStore), 24*time.Hour)

		// Secondary store persists beneficiaries + rate alerts (orch_beneficiaries,
		// orch_rate_alerts). Not money-path; scoped by customer_id in the handlers.
		orchHandler := orchestration.NewHandler(orchSvc).
			WithSecondary(orchestration.NewSecondaryStore(pool)).
			WithBusiness(orchestration.NewBusinessStore(pool)).
			WithCollections(orchestration.NewCollectionStore(pool)).
			WithVerification(orchestration.NewVerificationStore(pool)).
			WithAdminOverview(orchestration.NewAdminOverviewSource(pool)).
			// nil issuer: no card-issuing provider is configured, so the store keeps
			// synthesized card material (the same behaviour as before Maplerad).
			WithCards(orchestration.NewCardStore(pool, nil))

		og := r.Group("/api/v1/fx")
		// RequireAuthContext populates the user_id that requireUserID fail-closes
		// on — omitting it 401s every route even with a valid token.
		og.Use(mapsAuth())
		og.Use(requireUserID())
		og.POST("/quotes", orchHandler.CreateQuote)
		og.POST("/quotes/:id/lock", orchHandler.LockQuote)
		// Money-moving orchestrator writes share the transfer budget; reads
		// (rates, balances, transactions) stay unmetered.
		og.POST("/conversions", transferRate, orchHandler.CreateConversion)
		og.POST("/transfers", transferRate, orchHandler.CreateTransfer)
		og.POST("/collections/virtual-accounts", transferRate, orchHandler.CreateCollection)
		og.GET("/rates", orchHandler.GetRates)
		og.GET("/balances", orchHandler.GetBalances)
		og.GET("/transactions", orchHandler.ListTransactions)
		og.GET("/transactions/:id", orchHandler.GetTransaction)
		// Contract-shaped placeholders so flipping EXPO_PUBLIC_FX_USE_MOCK=false to
		// test the real exchange path doesn't 404 on these not-yet-backed features.
		// None are money-path; replace with persistence-backed handlers when built.
		og.POST("/balances", orchHandler.AddWallet)
		og.GET("/rates/history", orchHandler.GetRateHistory)
		og.GET("/transfers/:reference", orchHandler.GetTransferByReference)
		og.GET("/collections", orchHandler.ListCollections)
		og.GET("/collections/virtual-accounts", orchHandler.ListVirtualAccounts)
		og.GET("/beneficiaries", orchHandler.ListBeneficiaries)
		og.POST("/beneficiaries", transferRate, orchHandler.CreateBeneficiary)
		og.POST("/beneficiaries/validate", orchHandler.ValidateBeneficiary)
		og.PUT("/beneficiaries/:id", orchHandler.UpdateBeneficiary)
		og.PATCH("/beneficiaries/:id", orchHandler.FavoriteBeneficiary)
		og.DELETE("/beneficiaries/:id", orchHandler.DeleteBeneficiary)
		og.POST("/transactions/:id/dispute", orchHandler.DisputeTransaction)
		og.GET("/customers/verification", orchHandler.GetVerification)
		og.POST("/customers", orchHandler.SubmitCustomer)
		og.POST("/customers/verification/restart", orchHandler.RestartVerification)
		og.GET("/rate-alerts", orchHandler.ListRateAlerts)
		og.POST("/rate-alerts", orchHandler.CreateRateAlert)
		og.DELETE("/rate-alerts/:id", orchHandler.DeleteRateAlert)
		// Team, approvals+thresholds, activity/audit, api-keys, webhooks, settings,
		// and notifications persist to the orch_fx_* tables (scoped by business_id =
		// customer id). limits reads real tier config. NOT money-path: no ledger, no
		// idempotency; approvals persist a DECISION only (money stays on the transfer
		// path). Mutations write an immutable audit row; api-keys store a hash only.
		og.GET("/team", orchHandler.ListTeam)
		og.PATCH("/team/:id", orchHandler.UpdateMemberRole)
		og.GET("/approvals", orchHandler.ListApprovals)
		og.POST("/approvals/:id/approve", orchHandler.ApproveApproval)
		og.POST("/approvals/:id/reject", orchHandler.RejectApproval)
		og.GET("/approvals/thresholds", orchHandler.ListApprovalThresholds)
		og.PATCH("/approvals/thresholds/:id", orchHandler.UpdateThreshold)
		og.GET("/activity", orchHandler.ListActivity)
		og.GET("/api-keys", orchHandler.ListAPIKeys)
		og.POST("/api-keys", orchHandler.CreateAPIKey)
		og.POST("/api-keys/:id/rotate", orchHandler.RotateAPIKey)
		og.GET("/webhooks", orchHandler.ListWebhookSettings)
		og.POST("/webhooks", orchHandler.CreateWebhook)
		og.PATCH("/webhooks/:id", orchHandler.UpdateWebhook)
		og.DELETE("/webhooks/:id", orchHandler.DeleteWebhook)
		og.GET("/settings", orchHandler.GetSettings)
		og.PATCH("/settings", orchHandler.UpdateSettings)
		og.PATCH("/settings/notifications", orchHandler.UpdateNotificationPrefs)
		og.POST("/settings/stablecoin-addresses", orchHandler.AddStablecoinAddress)
		og.DELETE("/settings/stablecoin-addresses/:id", orchHandler.RemoveStablecoinAddress)
		og.GET("/limits", orchHandler.GetLimits)
		og.GET("/notifications", orchHandler.ListNotifications)
		og.PATCH("/notifications/:id", orchHandler.MarkNotificationRead)
		og.POST("/notifications/read-all", orchHandler.MarkAllNotificationsRead)
		// FX virtual cards. No card-issuing provider is configured, so the store
		// runs with a nil issuer (synthesized card material); the mobile Cards
		// screens still list, create, fund and control cards from orch_fx_cards.
		og.GET("/cards", orchHandler.ListCards)
		og.POST("/cards", orchHandler.CreateCard)
		og.GET("/cards/:id", orchHandler.GetCard)
		og.GET("/cards/:id/transactions", orchHandler.ListCardTransactions)
		og.POST("/cards/:id/reveal", orchHandler.RevealCard)
		og.POST("/cards/:id/fund", transferRate, orchHandler.FundCard)
		og.POST("/cards/:id/freeze", orchHandler.FreezeCard)
		og.POST("/cards/:id/unfreeze", orchHandler.UnfreezeCard)
		og.POST("/cards/:id/terminate", orchHandler.TerminateCard)
		og.PATCH("/cards/:id/controls", orchHandler.UpdateCardControls)
		// FX console read surface. The overview is the one console page with a real
		// backend: it aggregates the same ledger rows this block serves plus the live
		// treasury snapshot, so the operator sees actual volume instead of the
		// console's in-file sample. Its own read permission keeps an ops viewer from
		// needing the markup-WRITE grant.
		fxOverview := r.Group("/api/finance/admin/fx")
		fxOverview.Use(mapsAuth())
		fxOverview.GET("/overview", middleware.RequirePermission(rbac, "finance.admin.fx_ops"), orchHandler.AdminOverview)
		// KYC review queue: the same rows the customer flow writes, so a submitted
		// application is visible to a reviewer immediately. Decision = approve/reject.
		fxOverview.GET("/verifications", middleware.RequirePermission(rbac, "finance.admin.fx_ops"), orchHandler.AdminListVerifications)
		fxOverview.POST("/verifications/:customerId/decision", middleware.RequirePermission(rbac, "finance.admin.fx_ops"), orchHandler.AdminDecideVerification)
		// Inbound provider webhooks (no auth; provider-signed).
		r.POST("/api/v1/fx/webhooks/:provider", orchHandler.InboundWebhook)
		log.Println("[finance] FX orchestration routes registered at /api/v1/fx")
	}

	if webhookHandler != nil {
		r.POST("/api/webhooks/paystack/go", webhookHandler.Handle)
	}

	// Gated by FEATURE_UTILITY_BILLS_ENABLED inside RegisterUtilityBills (no flag,
	// no money path). Member routes at /api/finance/utilitybills/*; the
	// money-affecting admin actions at /api/finance/admin/utilitybills/* behind
	// RBAC finance.admin.utilitybills. Reuses wallet/ledger/commission — the debit
	// goes through walletSvc, so the tier/daily-limit check fires exactly as it
	// does for every other module rather than being reimplemented here. The
	// hourly requery-sweep job (Phase 3) runs on the same ctx as the other finance jobs.
	RegisterUtilityBills(ctx, r, finance, cfg, pool, rbac, mapsAuth(), ledgerSvc, walletSvc, tiersSvc, auditSink)

	// --- Multi-provider KYC verification gateway (ADR-013) ---
	// Gated by FEATURE_KYC_VERIFY_ENABLED (default off). Builds the adapter
	// registry from config (only providers with non-empty creds are registered;
	// failover skips the rest), the PII cipher (AES-256-GCM), and the domain
	// service depending on provider PORTS only. Member routes are auth'd via the
	// finance group's requireUserID; the webhook group is mounted UNAUTHENTICATED
	// (signature verified inside the handler); admin routes are RBAC-gated
	// (finance.admin.kyc). Tier elevation reuses the KYC core (kyc.Service.Approve).
	// kvSvc (function-scoped, nil unless this block runs) is also returned to
	// router.go so registerConnectWalletRoutes can run a real check for
	// POST /api/v1/kyc/tier1 instead of writing an unverified pending status.
	var kvSvc *kycverify.Service
	if cfg.FeatureKYCVerifyEnabled && pool != nil {
		kvReg := kycverify.BuildRegistry(cfg)

		var kvCipher *platformCrypto.Cipher
		if cfg.KYCPIIEncKey != "" {
			if ci, err := platformCrypto.NewCipherFromBase64Key(cfg.KYCPIIEncKey); err != nil {
				log.Printf("[finance] KYC verify: invalid KYC_PII_ENC_KEY: %v — PII store fails closed", err)
			} else {
				kvCipher = ci
			}
		}

		// Tier elevation reuses the KYC core: a thin adapter over kyc.Service.Approve
		// keeps kycverify decoupled from the kyc package's concrete Profile type.
		var kvElevator kycverify.TierElevator = kycTierElevator{svc: kycSvc}

		kvSvc = kycverify.NewService(kycverify.Deps{
			Pool:     pool,
			Registry: kvReg,
			Cipher:   kvCipher,
			Elevator: kvElevator,
			// Durable audit of admin approve/reject decisions (shared immutable sink).
			AdminAuditor: auditSink,
			Seed: kycverify.RoutingSeed{
				IDNumber:  cfg.KYCRouteIDNumber,
				IDFacial:  cfg.KYCRouteIDFacial,
				Liveness:  cfg.KYCRouteLiveness,
				Document:  cfg.KYCRouteDocument,
				AML:       cfg.KYCRouteAML,
				Threshold: cfg.KYCFacialMatchThreshold,
			},
			FacialThreshold: cfg.KYCFacialMatchThreshold,
			// NIN/BVN ownership gate (FEATURE_KYC_OWNERSHIP_GATE, default off). The
			// phone source is wired whenever the gate is on so a nil source can
			// never make the gate fail open.
			OwnershipGate:      cfg.FeatureKYCOwnershipGate,
			AccountPhoneSource: kycAccountPhoneSource{pool: pool},
			// Persist the provider-verified legal name + DOB onto user_profiles on a
			// PASSED ID-number check (sourced from the provider, never the user).
			// *kyc.Service satisfies kycverify.IdentitySink via SaveVerifiedIdentity.
			IdentitySink: kycSvc,
		})
		kvHandler := kycverify.NewHandler(kvSvc)

		// Member routes (auth via the finance group's requireUserID).
		kvGroup := finance.Group("/kyc")
		// GET /me reads user_profiles.kyc_tier/status directly (kyc.Handler.GetMe)
		// — a plain read, not a verification path.
		kvGroup.GET("/me", kycHandler.GetMe)
		kvGroup.POST("/session", kvHandler.StartSession)
		kvGroup.GET("/session/:id", kvHandler.GetSession)
		kvGroup.GET("/ids/used", kvHandler.UsedIDTypes)
		kvGroup.POST("/consent", kvHandler.RecordConsent)
		kvGroup.POST("/checks/id-number", kvHandler.CheckIDNumber)
		kvGroup.POST("/checks/facial", kvHandler.CheckFacial)
		kvGroup.POST("/checks/liveness", kvHandler.CheckLiveness)
		kvGroup.POST("/checks/document", kvHandler.CheckDocument)
		kvGroup.POST("/checks/aml", kvHandler.CheckAML)
		kvGroup.POST("/sdk-token", kvHandler.SDKToken)

		// Webhooks — UNAUTHENTICATED (signature verified inside the handler),
		// mounted OUTSIDE the auth-required finance group.
		r.POST("/api/kyc/webhooks/:provider", kvHandler.Webhook)

		// Admin console (RBAC finance.admin.kyc). Mounted on the root engine with
		// requireUserID + RequireAuthContext so the permission middleware can read
		// the caller; per-route RBAC fail-closed.
		kvAdmin := r.Group("/api/finance/admin/kyc")
		kvAdmin.Use(mapsAuth()) // RequireAuthContext + mirror user_id
		// Review-queue / case / approve / reject / events were removed when
		// verification became fully automated (ADR-PR808). Only operational
		// config and the per-user snapshot are exposed to admin now.
		kvAdmin.GET("/routing-rules", middleware.RequirePermission(rbac, "finance.admin.kyc"), kvHandler.ListRoutingRules)
		kvAdmin.PUT("/routing-rules/:check_type", middleware.RequirePermission(rbac, "finance.admin.kyc"), kvHandler.UpdateRoutingRule)
		// Per-user KYC snapshot for the admin profile page (see kyc_user_snapshot.go).
		kvAdmin.GET("/users/:id", middleware.RequirePermission(rbac, "finance.admin.kyc"), kycUserSnapshotHandler(
			func(ctx context.Context, id string) (int, string, error) {
				prof, err := kycSvc.GetProfile(ctx, id)
				if err != nil {
					return 0, "", err
				}
				return int(prof.Tier), string(prof.Status), nil
			},
			kvSvc.OpenReviewCaseID,
		))

		log.Println("[finance] KYC verification gateway routes + webhook registered")
	}

	if cfg.FeatureGroupsEnabled {
		groupsSvc := groups.NewService(pool, ledgerSvc).WithTiers(tiersSvc)
		groupsHandler := groups.NewHandler(groupsSvc)
		grp := finance.Group("/groups")
		grp.POST("", groupsHandler.Create)
		grp.GET("", groupsHandler.List)
		grp.GET("/:id", groupsHandler.Get)
		grp.POST("/:id/invite", groupsHandler.Invite)
		grp.POST("/:id/dues", groupsHandler.PayDues)
	}

	if cfg.FeatureAssociationsEnabled {
		assocSvc := association.NewService(pool, ledgerSvc)
		// Membership-card HMAC key. SetCardSigningSecret existed but was called
		// from nowhere, so every card in every environment was signed with the
		// dev constant baked into this repo — forgeable for any known membership
		// id. Outside development a missing secret must stop the process rather
		// than silently fall back to that constant.
		if cfg.AssocCardSigningSecret != "" {
			assocSvc.SetCardSigningSecret(cfg.AssocCardSigningSecret)
		} else if cfg.AppEnv != "development" {
			log.Fatalf("[association] ASSOC_CARD_SIGNING_SECRET is required when APP_ENV=%q — refusing to sign membership cards with the public dev key", cfg.AppEnv)
		} else {
			log.Println("[association] WARNING: ASSOC_CARD_SIGNING_SECRET unset — using the public dev card key (development only)")
		}
		// Device push for in-app notifications (task assignment, events,
		// announcements, meetings, documents). The in-app feed rows are written by
		// the service regardless; this only adds the push, and is skipped when
		// Redis/the queue is unavailable.
		if cfg.RedisURL != "" {
			if pushClient, qerr := queue.NewClient(cfg.RedisURL); qerr == nil {
				assocNotif := notifications.NewService(pushClient)
				assocSvc.SetPusher(func(ctx context.Context, userID, title, body string, data map[string]any) error {
					return deliverToUser(ctx, pool, assocNotif, notifications.Notification{
						UserID: userID,
						Event:  notifications.Event("association.activity"),
						Title:  title,
						Body:   body,
						Data:   data,
					})
				})
				log.Println("[association] device push wired (tasks, events, announcements, meetings, documents)")
			} else {
				log.Printf("[association] push disabled: queue client: %v", qerr)
			}
		}
		// Commission recording for realized dues profit (the RevenueSplit 5%
		// platform fee). Ledger-less recorder — the dues split already posts the
		// fee, so RecordFor appends the earning ROW only. Flag off ⇒ nil-safe no-op.
		if cfg.FeatureCommissionEnabled {
			assocSvc.SetCommissionRecorder(commissionRecorderAdapter{svc: withReferralSplit(commission.NewService(commission.NewRepository(pool), nil), pool, cfg)})
			log.Println("[association] commission recording wired → Community/Group Membership (earning-row only; no ledger re-post)")
		}
		// Backend-owned presigned R2 uploads for organisation logos. The presigner
		// is attached to BOTH sides: the handler mints upload URLs and the service
		// signs stored keys back into viewable URLs on read (bucket not public).
		// Unconfigured creds → presign fails closed with 503.
		assocPresigner := r2.New(r2.Config{
			AccountEndpoint: cfg.R2AccountEndpoint,
			Bucket:          cfg.R2Bucket,
			AccessKeyID:     cfg.R2AccessKeyID,
			SecretAccessKey: cfg.R2SecretAccessKey,
			Region:          cfg.R2Region,
		})
		// Verify the bucket/token can really write before handing out upload URLs
		// (see r2.Presigner.Healthy); a misconfigured R2 then reads as "uploads
		// unavailable" rather than a PUT failure the user can only retry.
		assocPresigner.EnableHealthCheck(nil)
		assocSvc.WithPresigner(assocPresigner)
		// Live group chat: message fan-out to a thread's audience over the WS hub,
		// the same open-source stack the food/mobility/doctor streams use.
		associationHub := platformWS.New(wsOriginAllowed)
		assocHandler := association.NewHandler(assocSvc).
			WithHub(associationHub).
			WithPresigner(assocPresigner, cfg.R2Bucket)
		association.RegisterRoutes(finance.Group("/associations"), assocHandler)
	}

	// Superseded by the top5events module (RegisterEvents, wired earlier in this
	// file under FeatureEventsEnabled — see ~line 359-360), which is the
	// canonical, comprehensive event ticketing + cashless event wallet system the
	// mobile app is built against. The legacy backend/internal/events package
	// (simple ticketing CMS) is intentionally left UNWIRED here but NOT deleted,
	// per the brownfield iron rule (never edit/remove existing Spotlight module
	// files — only router wiring may change). Do not re-add this block without
	// first confirming top5events is not the desired implementation.

	if cfg.FeatureEstateEnabled {
		estateSvc := estate.NewService(pool, redisClient).
			WithLedger(ledgerSvc). // Block 29 dues money path: balanced double-entry
			WithTiers(tiersSvc).   // fail-closed tier-limit check on wallet debit
			// ESTD-D027 maker-checker on high-risk admin actions (default OFF).
			WithDualControl(cfg.FeatureEstateDualControlEnabled).
			// Block 31: KYC-gated elections. Adapts *kyc.Service to the estate
			// KYCVerifier interface; a voter is "verified" at KYC status=verified.
			WithKYC(estate.KYCVerifierFunc(func(ctx context.Context, userID string) (bool, error) {
				p, err := kycSvc.GetProfile(ctx, userID)
				if err != nil {
					return false, err
				}
				return p.Status == kyc.StatusVerified, nil
			})).
			// Block 33: AI note-taking uses claude-sonnet-4-6 (per playbook). An
			// empty API key yields a disabled client → endpoints fail closed.
			WithLLM(llm.NewAnthropicClient(cfg.AnthropicAPIKey).WithModel("claude-sonnet-4-6"))
		if mapSvc != nil {
			estateSvc = estateSvc.WithGeocoder(maps.NewLocationGeocoder(mapSvc))
		}
		// SP-01: gate estate creation behind an approved estate-management merchant.
		// Flag-off (default) preserves historical behaviour: the gate stays nil and
		// CreateEstate is unchanged. When on, a creator without an ACTIVE
		// onb_merchant_profile for the estate_management type is refused (fail closed).
		// Grant-based guard authz (FEATURE_ESTATE_GUARD_GRANTS, default off): off keeps
		// the previous "any resident" gate rule so existing guards are not locked out.
		estateSvc = estateSvc.WithGuardGrants(cfg.FeatureEstateGuardGrants)
		if cfg.FeatureEstateMerchantGate {
			estateSvc = estateSvc.WithEstateMerchantGate(estate.EstateMerchantGateFunc(func(ctx context.Context, userID string) (bool, error) {
				var ok bool
				err := pool.QueryRow(ctx,
					`SELECT EXISTS (SELECT 1 FROM onb_merchant_profile
					 WHERE user_id=$1 AND merchant_type_id='estate_management' AND status='ACTIVE')`,
					userID,
				).Scan(&ok)
				return ok, err
			}))
			log.Println("[estate] FEATURE_ESTATE_MERCHANT_GATE on: CreateEstate requires an approved estate manager")
		}
		// Block 37/43: push delivery. The adapter resolves the recipient's device
		// push tokens and enqueues via the platform notifications queue (asynq).
		// In-app feed rows are persisted by the estate service regardless; only
		// push is skipped when Redis/queue is unavailable.
		if cfg.RedisURL != "" {
			if asynqClient, qerr := queue.NewClient(cfg.RedisURL); qerr == nil {
				notifSvc := notifications.NewService(asynqClient)
				estateSvc = estateSvc.WithNotifier(estate.NotifierFunc(func(ctx context.Context, n estate.EstateNotification) error {
					rows, err := pool.Query(ctx, `SELECT token FROM device_push_tokens WHERE user_id=$1`, n.UserID)
					if err != nil {
						return err
					}
					defer rows.Close()
					var tokens []string
					for rows.Next() {
						var tok string
						if rows.Scan(&tok) == nil {
							tokens = append(tokens, tok)
						}
					}
					// A failed enqueue must not vanish — attempt every
					// device token and surface the aggregate so the caller (and
					// the per-channel log+metric inside Send) can observe it (E2E-FR-051).
					var sendErrs []error
					for _, tok := range tokens {
						if err := notifSvc.Send(ctx, notifications.Notification{
							UserID:    n.UserID,
							Event:     notifications.Event(n.Type),
							Title:     n.Title,
							Body:      n.Body,
							Data:      n.Data,
							Channels:  []notifications.Channel{notifications.ChannelPush},
							PushToken: tok,
						}); err != nil {
							sendErrs = append(sendErrs, err)
						}
					}
					return errors.Join(sendErrs...)
				}))
			}
		}
		// Backend-owned presigned R2 uploads (profile photo / vehicle doc /
		// incident evidence / repair photos / documents); unconfigured creds →
		// the presign endpoint fails closed with 503.
		estatePresigner := r2.New(r2.Config{
			AccountEndpoint: cfg.R2AccountEndpoint,
			Bucket:          cfg.R2Bucket,
			AccessKeyID:     cfg.R2AccessKeyID,
			SecretAccessKey: cfg.R2SecretAccessKey,
			Region:          cfg.R2Region,
		})
		estateSvc = estateSvc.WithVerificationRequired(cfg.FeatureEstateVerificationRequired)
		estateHandler := estate.NewHandler(estateSvc).
			WithPresigner(estatePresigner, cfg.R2Bucket).
			WithPermissionChecker(func(userID, perm string) bool {
				ok, err := rbac.CheckPermission(userID, perm, "global", "")
				return err == nil && ok
			})
		estGroup := finance.Group("/estate")
		// ESTD-D025: refuse mutating /estate/:id/... requests while the estate is
		// pending/suspended/closed. Must stay ABOVE every route registration —
		// Gin only applies group middleware to routes registered after Use.
		estGroup.Use(estateHandler.LifecycleGate())

		// SP-01/SP-02: rate-limit the code-space brute-force surface (guard lookup /
		// admit) and code creation. Estate routes previously carried no rate limit at
		// all, including the SOS/guard endpoints (gap-analysis theme 5).
		estateGuardLimit := middleware.PerUserRateLimit(redisClient, "estate-guard", max(cfg.EstateGuardRatePerMin, 1))
		estateCodeLimit := middleware.PerUserRateLimit(redisClient, "estate-code", max(cfg.EstateCodeRatePerMin, 1))

		// Presigned uploads (Blocks 25/28/35/39)
		estGroup.POST("/:id/uploads/presign", estateHandler.PresignUpload)

		// Core (Block 16/23)
		estGroup.GET("", estateHandler.ListEstates)
		estGroup.POST("", estateHandler.CreateEstate)
		estGroup.POST("/:id/residents", estateHandler.AddResident)
		estGroup.POST("/:id/passes", estateHandler.IssuePass)
		estGroup.POST("/:id/passes/scan", estateHandler.ScanPass)
		estGroup.POST("/:id/elections", estateHandler.CreateElection)
		estGroup.POST("/:id/elections/:electionId/vote", estateHandler.CastVote)
		estGroup.POST("/:id/elections/:electionId/remind", estateHandler.RemindElection)
		estGroup.GET("/:id/elections/:electionId/results", estateHandler.GetResults)
		// Block 31: per-election voter eligibility (KYC / payment / resident type)
		estGroup.GET("/:id/elections/:electionId/eligibility", estateHandler.GetVoterEligibility)
		estGroup.POST("/:id/elections/:electionId/eligibility", estateHandler.SetEligibilityRules)

		// lifecycle, quorum/tie-break outcome, complaints and recounts (EST-UAT-0203…0230).

		// Block 24: Onboarding & property selection
		estGroup.POST("/:id/invite-codes", estateHandler.GenerateInviteCode)
		estGroup.POST("/join/invite", estateHandler.JoinWithInviteCode)
		estGroup.POST("/:id/access-request", estateHandler.RequestAccess)
		estGroup.GET("/:id/access-request/me", estateHandler.GetMyJoinRequest)
		estGroup.GET("/:id/access-requests", estateHandler.ListJoinRequests)
		estGroup.POST("/:id/access-requests/:reqId/review", estateHandler.ReviewJoinRequest)
		estGroup.GET("/:id/properties", estateHandler.ListProperties)
		estGroup.POST("/:id/properties", estateHandler.AddProperty)
		estGroup.POST("/:id/properties/:pid/claim", estateHandler.ClaimOwnership)
		estGroup.POST("/:id/properties/:pid/claims/:claimId/review", estateHandler.ReviewOwnershipClaim)
		estGroup.POST("/:id/properties/:pid/tenancy", estateHandler.CreateTenancyRequest)
		estGroup.POST("/:id/properties/:pid/tenancy/:tid/review", estateHandler.ReviewTenancyRequest)

		// Block 29: Property management
		estGroup.GET("/:id/properties/:pid", estateHandler.GetProperty)
		estGroup.PATCH("/:id/properties/:pid", estateHandler.UpdateProperty)
		estGroup.POST("/:id/properties/:pid/landlord", estateHandler.AssignLandlord)
		estGroup.POST("/:id/properties/:pid/tenant", estateHandler.AssignTenant)
		estGroup.POST("/:id/properties/:pid/occupancy", estateHandler.SetOccupancyStatus)
		estGroup.POST("/:id/properties/:pid/archive", estateHandler.ArchiveProperty)
		estGroup.POST("/:id/properties/:pid/transfer-request", estateHandler.RequestPropertyTransfer)
		estGroup.GET("/:id/properties/:pid/analytics", estateHandler.GetPropertyAnalytics)
		estGroup.GET("/:id/property-transfers", estateHandler.ListTransferRequests)
		estGroup.POST("/:id/property-transfers/:reqId/review", estateHandler.ReviewPropertyTransfer)

		// Block 44: Reports & analytics
		estGroup.GET("/:id/analytics/:type", estateHandler.GetAnalytics)

		// Block 33: AI note-taking
		estGroup.POST("/:id/meetings/:mid/ai-notes", estateHandler.GenerateAINotes)
		estGroup.GET("/:id/ai-notes", estateHandler.ListAINotes)
		estGroup.GET("/:id/ai-notes/:sid", estateHandler.GetAINote)
		estGroup.POST("/:id/ai-notes/:sid/approve", estateHandler.ApproveAINote)

		// Block 41: Admin panel & configuration
		estGroup.GET("/:id/admin/dashboard", estateHandler.GetAdminDashboard)
		estGroup.GET("/:id/admin/residents", estateHandler.AdminListResidents)
		estGroup.POST("/:id/admin/residents/:uid/ban", guards.stepUp("estate.admin.residents.ban"), estateHandler.BanResident)
		estGroup.POST("/:id/admin/residents/:uid/restore", guards.stepUp("estate.admin.residents.restore"), estateHandler.RestoreResident)
		estGroup.GET("/:id/admin/config", estateHandler.GetEstateConfig)
		estGroup.PUT("/:id/admin/rules", estateHandler.SetEstateRules)
		estGroup.PUT("/:id/admin/subscription-plan", guards.stepUp("estate.admin.subscription_plan"), estateHandler.ConfigureSubscriptionPlan)
		estGroup.GET("/:id/admin/audit-log", estateHandler.GetAuditLog)
		estGroup.POST("/:id/admin/run-maintenance", estateHandler.RunMaintenance) // Block 47
		// ESTD-D027: maker-checker approvals + versioned thresholds. Not mounted
		// with the flag off (today's single-actor behaviour).
		if cfg.FeatureEstateDualControlEnabled {
			estGroup.GET("/:id/admin/approvals", estateHandler.ListApprovals)
			estGroup.POST("/:id/admin/approvals", estateHandler.CreateApproval)
			estGroup.GET("/:id/admin/approvals/:rid", estateHandler.GetApproval)
			estGroup.POST("/:id/admin/approvals/:rid/approve", estateHandler.ApproveApproval)
			estGroup.POST("/:id/admin/approvals/:rid/reject", estateHandler.RejectApproval)
			estGroup.GET("/:id/admin/approval-thresholds", estateHandler.GetApprovalThresholds)
		}

		// Block 45: Settings & account
		estGroup.GET("/:id/settings", estateHandler.GetMemberSettings)
		estGroup.PATCH("/:id/settings", estateHandler.UpdateMemberSettings)
		estGroup.DELETE("/:id/account", estateHandler.DeleteAccount)

		// Block 42: Vendor / contractor app
		estGroup.POST("/:id/vendor/onboard", estateHandler.OnboardVendor)
		estGroup.GET("/:id/vendor/profile", estateHandler.GetVendorProfile)
		estGroup.GET("/:id/vendor/earnings", estateHandler.GetVendorEarnings)
		estGroup.GET("/:id/vendor/jobs", estateHandler.ListVendorJobs)
		estGroup.POST("/:id/vendor/assign-job", guards.stepUp("estate.admin.vendor.assign_job"), estateHandler.AssignVendorJob)
		estGroup.POST("/:id/vendor/jobs/:jid/accept", estateHandler.AcceptVendorJob)
		estGroup.POST("/:id/vendor/jobs/:jid/reject", estateHandler.RejectVendorJob)
		estGroup.POST("/:id/vendor/jobs/:jid/checkin", estateHandler.CheckInVendorJob)
		estGroup.POST("/:id/vendor/jobs/:jid/start", estateHandler.StartVendorJob)
		estGroup.POST("/:id/vendor/jobs/:jid/complete", estateHandler.CompleteVendorJob)
		estGroup.POST("/:id/vendor/jobs/:jid/quote", estateHandler.SubmitVendorQuote)
		estGroup.POST("/:id/vendor/jobs/:jid/invoice", estateHandler.SubmitVendorInvoice)
		estGroup.POST("/:id/vendor/jobs/:jid/evidence", estateHandler.SubmitVendorEvidence)
		estGroup.POST("/:id/vendor/jobs/:jid/payout", estateHandler.RequestVendorPayout)

		// Block 32: Meeting management
		estGroup.POST("/:id/meetings", estateHandler.CreateMeeting)
		estGroup.GET("/:id/meetings", estateHandler.ListMeetings)
		estGroup.GET("/:id/meetings/:mid", estateHandler.GetMeeting)
		estGroup.POST("/:id/meetings/:mid/rsvp", estateHandler.RSVPMeeting)
		estGroup.POST("/:id/meetings/:mid/remind", estateHandler.RemindMeeting)
		estGroup.POST("/:id/meetings/:mid/checkin", estateHandler.CheckInMeeting)
		estGroup.POST("/:id/meetings/:mid/start", estateHandler.StartMeeting)
		estGroup.POST("/:id/meetings/:mid/end", estateHandler.EndMeeting)
		estGroup.POST("/:id/meetings/:mid/cancel", estateHandler.CancelMeeting)
		estGroup.POST("/:id/meetings/:mid/reschedule", estateHandler.RescheduleMeeting)
		estGroup.GET("/:id/meetings/:mid/minutes", estateHandler.GetMinutes)
		estGroup.POST("/:id/meetings/:mid/minutes", estateHandler.UploadMinutes)
		estGroup.POST("/:id/meetings/:mid/minutes/approve", estateHandler.ApproveMinutes)
		estGroup.GET("/:id/meetings/:mid/documents", estateHandler.ListMeetingDocuments)
		estGroup.POST("/:id/meetings/:mid/documents", estateHandler.AddMeetingDocument)

		// Block 28: Guard app
		estGroup.GET("/:id/gates", estateHandler.ListGates)
		estGroup.GET("/:id/guard/expected-visitors", estateGuardLimit, estateHandler.GetExpectedVisitors)
		estGroup.GET("/:id/guard/lookup", estateGuardLimit, estateHandler.LookupCode)
		estGroup.POST("/:id/guard/checkin", estateGuardLimit, estateHandler.GuardCheckin)
		estGroup.POST("/:id/guard/checkout", estateGuardLimit, estateHandler.GuardCheckout)
		// SP-02: guard raises a host-approval request for a gated code.
		estGroup.POST("/:id/guard/arrival-request", estateGuardLimit, estateHandler.RequestArrival)
		estGroup.POST("/:id/guard/incident", estateHandler.SubmitIncident)
		estGroup.GET("/:id/guard/incidents", estateHandler.ListIncidents)
		estGroup.POST("/:id/guard/shift-handover", estateHandler.HandoverShift)
		estGroup.POST("/:id/guard/sync", estateHandler.SyncOfflineLogs)

		// Block 27: Extended visitor access codes
		estGroup.POST("/:id/access-codes", estateCodeLimit, estateHandler.CreateAccessCode)
		estGroup.GET("/:id/access-codes", estateHandler.ListAccessCodes)
		estGroup.GET("/:id/access-codes/:cid", estateHandler.GetAccessCode)
		estGroup.POST("/:id/access-codes/:cid/revoke", estateHandler.RevokeCode)
		estGroup.POST("/:id/access-codes/:cid/extend", estateHandler.ExtendCode)
		estGroup.POST("/:id/access-codes/:cid/blacklist", estateHandler.BlacklistVisitor)
		estGroup.GET("/:id/access-codes/:cid/history", estateHandler.GetCheckinHistory)
		// SP-02: the issuing host accepts/declines a pending arrival for their code.
		estGroup.POST("/:id/arrival-requests/:rid/decision", estateHandler.DecideArrival)

		// SP-01: delegated officer roles (estate_admin manages; guards act on grants).
		estGroup.GET("/:id/staff-grants", estateHandler.ListGrants)
		estGroup.POST("/:id/staff-grants", estateHandler.GrantRole)
		estGroup.DELETE("/:id/staff-grants/:uid/:role", estateHandler.RevokeRole)

		// Block 26: Dashboard
		estGroup.GET("/:id/dashboard", estateHandler.GetDashboard)

		// Block 25: Resident profiles
		estGroup.GET("/:id/profile", estateHandler.GetProfile)
		estGroup.PUT("/:id/profile", estateHandler.UpsertProfile)
		estGroup.GET("/:id/profile/household", estateHandler.ListHouseholdMembers)
		estGroup.POST("/:id/profile/household", estateHandler.AddHouseholdMember)
		estGroup.DELETE("/:id/profile/household/:mid", estateHandler.DeleteHouseholdMember)
		estGroup.GET("/:id/profile/staff", estateHandler.ListDomesticStaff)
		estGroup.POST("/:id/profile/staff", estateHandler.AddDomesticStaff)
		estGroup.PATCH("/:id/profile/staff/:sid/status", estateHandler.UpdateStaffStatus)
		estGroup.GET("/:id/profile/vehicles", estateHandler.ListVehicles)
		estGroup.POST("/:id/profile/vehicles", estateHandler.AddVehicle)
		estGroup.POST("/:id/profile/vehicles/:vid/verify", estateHandler.VerifyVehicle)
		estGroup.GET("/:id/profile/id-card", estateHandler.GetResidentCard)

		// Block 29: Dues / Rent (money path — Idempotency-Key required on pay)
		estGroup.GET("/:id/dues/invoices", estateHandler.ListInvoices)
		estGroup.POST("/:id/dues/invoices", guards.stepUp("estate.admin.dues.invoice"), estateHandler.CreateInvoice)
		estGroup.POST("/:id/dues/invoices/:invoiceId/pay", estateHandler.PayDues)
		estGroup.POST("/:id/dues/restrictions", guards.stepUp("estate.admin.dues.restrict"), estateHandler.ApplyRestriction)
		estGroup.POST("/:id/dues/restrictions/:residentId/lift", guards.stepUp("estate.admin.dues.lift_restriction"), estateHandler.LiftRestriction)

		// Paystack-funded dues payment (card / bank-transfer, no wallet, no
		// KYC-tier gate — see estate/paystackcheckout package doc comment).
		// Only mounted when both a Paystack client is configured AND the flag
		// is on — no route exists to reach PayDuesPaystackFunded otherwise.
		if paystackClient != nil && cfg.FeatureEstateDuesPaystackCheckoutEnabled {
			duesCheckoutSvc := estatepaystackcheckout.NewService(paystackClient, estateSvc, estatepaystackcheckout.NewIntentStore(pool))
			estatepaystackcheckout.RegisterEstateDuesPaystackCheckout(estGroup, duesCheckoutSvc)
			if webhookHandler != nil {
				webhookHandler.SetDuesOrderConfirmer(duesOrderConfirmer{svc: duesCheckoutSvc})
			}
			log.Println("[estate] Paystack-funded dues checkout wired (FEATURE_ESTATE_DUES_PAYSTACK_CHECKOUT_ENABLED)")
		}

		// Block 31: Tasks
		estGroup.GET("/:id/tasks", estateHandler.ListTasks)
		estGroup.POST("/:id/tasks", estateHandler.CreateTask)
		estGroup.PATCH("/:id/tasks/:taskId/status", estateHandler.UpdateTaskStatus)

		// Block 32: Maintenance / Repairs
		estGroup.GET("/:id/repairs", estateHandler.ListRepairs)
		estGroup.POST("/:id/repairs", estateHandler.CreateRepair)
		estGroup.GET("/:id/repairs/:repairId/updates", estateHandler.ListRepairUpdates)
		estGroup.POST("/:id/repairs/:repairId/updates", estateHandler.AddRepairUpdate)

		// Block 33: Facilities / Amenities
		estGroup.GET("/:id/facilities", estateHandler.ListFacilities)
		estGroup.POST("/:id/facilities", estateHandler.CreateFacility)
		estGroup.PATCH("/:id/facilities/:facilityId", estateHandler.UpdateFacility)
		estGroup.POST("/:id/facilities/:facilityId/book", estateHandler.BookFacility)
		estGroup.GET("/:id/bookings", estateHandler.ListMyBookings)

		// Block 34: Announcements
		estGroup.GET("/:id/announcements", estateHandler.ListAnnouncements)
		estGroup.POST("/:id/announcements", estateHandler.CreateAnnouncement)
		estGroup.POST("/:id/announcements/:annId/read", estateHandler.MarkAnnouncementRead)

		// Block 35: Emergencies / Incidents
		estGroup.GET("/:id/emergencies", estateHandler.ListEmergencies)
		// EST-UAT-0395: per-user SOS abuse guard. 12/min bounds scripted floods
		// while staying far above any real emergency cadence — it meters a
		// single resident hammering the endpoint, not the estate's right to
		// raise an alert (the budget is per user, per minute, never shared).
		estGroup.POST("/:id/emergencies",
			middleware.PerUserRateLimit(redisClient, "estate-sos", 12), estateHandler.RaiseEmergency)
		estGroup.PATCH("/:id/emergencies/:alertId/status", estateHandler.UpdateEmergencyStatus)

		// Block 36/39: Documents (upload via presigned R2; type/size validated;
		// download via short-lived presigned GET)
		estGroup.GET("/:id/documents", estateHandler.ListDocuments)
		estGroup.POST("/:id/documents", estateHandler.CreateDocument)
		estGroup.GET("/:id/documents/:did/download-url", estateHandler.DocumentDownloadURL)

		// Block 37: Vendors / Artisans
		estGroup.GET("/:id/vendors", estateHandler.ListVendors)
		estGroup.POST("/:id/vendors", estateHandler.CreateVendor)
		estGroup.POST("/:id/vendors/:vendorId/verify", estateHandler.VerifyVendor)

		// Block 40/43/44: Finance dashboard, notifications, reports (aggregates)
		estGroup.GET("/:id/finance/dashboard", estateHandler.FinanceDashboard)
		estGroup.GET("/:id/notifications", estateHandler.Notifications)
		estGroup.GET("/:id/reports", estateHandler.Report)

		// Platform estate oversight admin surface (read-only, estate.admin.* RBAC).
		// Mounted as a sibling group /estate-admin (NOT /estate/admin) to avoid the
		// Gin radix conflict with the /estate/:id/... param routes above. See
		// estate_admin_routes.go for the full rationale.
		RegisterEstateAdmin(finance, pool, rbac, middleware.RequireAuthContext(supabase, rbac))
		RegisterEstatePlatformLifecycle(finance, estateHandler, rbac, cfg.FeatureEstateLifecycleEnabled, cfg.FeatureEstateImportEnabled)
	}

	// Property role registration rollout order, enforced in code: the flag only
	// takes effect once the property_role_registration migration is applied.
	// Probed once at boot; fail closed (no routes, no role entities in context).
	propertyRolesReady := false
	if cfg.FeaturePropertyRolesEnabled {
		propertyRolesReady = rolesTablesReady(context.Background(), pool)
		if !propertyRolesReady {
			log.Println("[property-roles] !!! FEATURE_PROPERTY_ROLES_ENABLED is on but public.property_role_profiles " +
				"is missing or unreachable — apply the property_role_registration migration; role routes NOT registered")
		}
	}

	// Read-mostly cross-module glue: role context across estate/property/agency,
	// portable rent passport, and (with realtor) the stay→gate-pass moat bridge.
	// Owns NO money path. Auth wrapper (mapsAuth) applies RequireAuthContext and
	// mirrors the user id into c.Set("user_id", ...), and leaves the authUser set so
	// RequirePermission can read the caller for the screening lookup.
	if cfg.FeaturePropertySuiteEnabled {
		propertySvc := property.NewService(pool).WithRoles(propertyRolesReady)
		propertyHandler := property.NewHandler(propertySvc)
		propGroup := finance.Group("/property")
		propGroup.Use(mapsAuth())

		// Role / context model (read + metadata switch).
		propGroup.GET("/context", propertyHandler.GetContext)
		propGroup.POST("/context/switch", propertyHandler.SwitchContext)

		// Rent passport (portable trust profile).
		propGroup.GET("/rent-passport/me", propertyHandler.GetMyRentPassport)
		// Landlord/agency screening view of another user — RBAC-gated (fail-closed).
		propGroup.GET("/rent-passport/lookup/:userId",
			middleware.RequirePermission(rbac, "property.manage"),
			propertyHandler.LookupRentPassport)

		log.Println("[property] suite routes registered at /api/finance/property")
	}

	// --- Property role registration (estate manager / developer / agent) ---
	// Self-serve role profiles with an admin-reviewed verification lifecycle.
	// Member: /api/finance/property/roles/*; admin: /api/property/admin/roles/*
	// (RBAC property.roles.review). Owns NO money path. Presigned R2 uploads fail
	// closed (503) when R2 creds are absent.
	if propertyRolesReady {
		rolesPresigner := r2.New(r2.Config{
			AccountEndpoint: cfg.R2AccountEndpoint,
			Bucket:          cfg.R2Bucket,
			AccessKeyID:     cfg.R2AccessKeyID,
			SecretAccessKey: cfg.R2SecretAccessKey,
			Region:          cfg.R2Region,
		})
		rolesHandler := propertyroles.NewHandler(propertyroles.NewService(propertyroles.NewRepository(pool)), rolesPresigner)
		propertyroles.RegisterMember(finance.Group("/property/roles", mapsAuth()), rolesHandler)
		propertyroles.RegisterAdmin(r.Group("/api/property/admin/roles", mapsAuth()), rolesHandler,
			middleware.RequirePermission(rbac, "property.roles.review"))
		log.Println("[property-roles] routes registered at /api/finance/property/roles and /api/property/admin/roles")
	} else {
		log.Println("[property-roles] skipped: FEATURE_PROPERTY_ROLES_ENABLED off, no DB pool, or tables missing")
	}

	// Auto-issues an estate visitor gate pass for a confirmed shortlet/hotel booking
	// whose unit sits inside a managed estate, reusing the estate pass-issuance seam.
	// Gated on FeatureRealtorEnabled (the realtor data plane). Issuance is lazy +
	// idempotent (booking.estate_pass_id), since bookings are created via Supabase
	// RPCs (no Go confirm hook). Skips gracefully when the unit is not in an estate.
	if cfg.FeatureRealtorEnabled {
		// A db-only estate service instance is sufficient for the system pass seam
		// (it needs only the pgx pool + redis); the full estate service with ledger/
		// KYC/LLM wiring lives behind FeatureEstateEnabled and is not required here.
		bridgeEstateSvc := estate.NewService(pool, redisClient)
		staysSvc := realtor.NewStaysService(pool, bridgeEstateSvc)
		staysHandler := realtor.NewStaysHandler(staysSvc)
		realtorMember := finance.Group("/realtor")
		realtorMember.Use(mapsAuth())
		// Non-blocking estate-staff detection: a guard/estate admin (estate.manage)
		// may view ANY booking's gate pass at the gate, while ordinary guests are
		// still served as the booking owner. This must NOT fail closed — unlike
		// RequirePermission it never aborts; it only annotates the request.
		estateStaffProbe := func(c *gin.Context) {
			if u, ok := middleware.GetAuthenticatedUser(c); ok {
				if allowed, _ := rbac.CheckPermission(u.ID, "estate.manage", "global", ""); allowed {
					c.Set("property_estate_staff", true)
				}
			}
			c.Next()
		}
		realtorMember.GET("/stays/:bookingId/gate-pass", estateStaffProbe, staysHandler.GetGatePass)
		log.Println("[realtor] stays gate-pass bridge registered at /api/finance/realtor/stays/:bookingId/gate-pass")
	}

	if cfg.FeatureCrowdfundingEnabled {
		settlementSvcCF := settlement.NewService(pool, ledgerSvc)
		cfSvc := crowdfunding.NewService(pool, ledgerSvc, settlementSvcCF)

		// Commission recording for crowdfunding profit at the campaign Release
		// point (after the 90/10 escrow split posts the 10% platform cut).
		// Ledger-less recorder — RecordFor appends the earning ROW only;
		// best-effort, never fails a release (see recordCommissionSafe).
		// Flag off ⇒ nil-safe no-op.
		if cfg.FeatureCommissionEnabled {
			cfSvc.SetCommissionRecorder(commissionRecorderAdapter{svc: withReferralSplit(commission.NewService(commission.NewRepository(pool), nil), pool, cfg)})
			log.Println("[crowdfunding] commission recording wired → Community/Crowdfunding (earning-row only; no ledger re-post)")
		}

		cfHandler := crowdfunding.NewHandler(cfSvc)
		cfGroup := finance.Group("/crowdfunding")
		cfGroup.GET("/campaigns", cfHandler.ListCampaigns)
		cfGroup.GET("/categories", cfHandler.ListCategories)
		cfGroup.GET("/campaigns/:id", cfHandler.GetDetail)
		cfGroup.POST("/campaigns", cfHandler.SubmitCampaign)
		cfGroup.POST("/campaigns/:id/publish", cfHandler.Publish)
		cfGroup.POST("/campaigns/:id/contribute", cfHandler.Contribute)
		cfGroup.POST("/campaigns/:id/release", cfHandler.Release)
		cfGroup.POST("/campaigns/:id/refund", cfHandler.Refund)

		// Domain packages (parallel build) — each registers its routes on the
		// shared crowdfunding group. All use the ':id' param on /campaigns/:id/*.
		cfwallet.Register(cfGroup, pool, ledgerSvc)
		cfengage.Register(cfGroup, pool)
		cfcreator.Register(cfGroup, pool)
		cfinvestment.Register(cfGroup, pool)
		cfcsr.Register(cfGroup, pool)

		// Paystack-funded contributions (card / bank transfer / USSD): the money is
		// collected by Paystack and escrowed as funding_source='external', so it
		// never touches a wallet and the KYC-tier debit gate is structurally absent
		// here — the rule that rejected FEATURE_CHECKOUT_TOPUP_TIER0 (ADR-042/043).
		// Mounted whenever a Paystack client exists; the rail flag decides only
		// whether NEW checkouts are accepted (paystackcheckout.Service.SetInitiateEnabled).
		// Unmounting the status route on a flag flip would strand every capture made
		// moments earlier, because that poll IS the confirmation path when Paystack
		// cannot reach the webhook. The wallet rail's POST /campaigns/:id/contribute
		// above is unaffected either way.
		if paystackClient != nil {
			// One call, three seams; the auditor is an argument so the durable audit
			// rule cannot be lost by an edit that removes a line.
			mountCrowdfundingContributionCheckout(cfGroup, webhookHandler,
				cfpaystackcheckout.NewService(paystackClient, cfSvc, cfpaystackcheckout.NewIntentStore(pool)),
				auditSink, cfg.FeatureCrowdfundingPaystackCheckoutEnabled)
			log.Printf("[crowdfunding] Paystack-funded contribution checkout wired (initiate=%t; status route and cfcontrib- confirmer always live)",
				cfg.FeatureCrowdfundingPaystackCheckoutEnabled)
		}

		// Admin review group (matches the admin web client's /api/crowdfunding/admin base).
		// RequireAuthContext populates the user_id that requireUserID fail-closes
		// on — omitting it 401s every route even with a valid token.
		// Authorization, not just authentication. Reading the queue and DECIDING on a
		// campaign are separate permissions, mirroring escrow.admin.view /
		// escrow.admin.resolve: an ops reviewer who may triage submissions should not
		// thereby be able to release one to the public or freeze someone's fundraiser.
		// Both are seeded and granted to super-admin and system-admin by
		// 20261229000000_crowdfunding_admin_permissions.sql.
		cfAdmin := r.Group("/api/crowdfunding/admin")
		cfAdmin.Use(middleware.RequireAuthContext(supabase, rbac))
		cfAdmin.Use(requireUserID())
		cfAdmin.GET("/stats", middleware.RequirePermission(rbac, "crowdfunding.admin.review"), cfHandler.AdminStats)
		cfAdmin.GET("/campaigns", middleware.RequirePermission(rbac, "crowdfunding.admin.review"), cfHandler.AdminListPending)
		cfAdmin.GET("/campaigns/:id", middleware.RequirePermission(rbac, "crowdfunding.admin.review"), cfHandler.AdminGetCampaign)
		cfAdmin.POST("/campaigns/:id/decision", middleware.RequirePermission(rbac, "crowdfunding.admin.decide"), cfHandler.AdminDecide)
		cfadminext.RegisterAdmin(cfAdmin, pool, ledgerSvc, kycSvc, rbac)
	}

	// restaurantSvc is hoisted to this outer scope (rather than := inside the block
	// below) so the Disputes routes block further down can wire it into
	// finance/disputes.Service as the food-dispute delegate (FOOD-004) — it stays nil
	// when the module is flag-off, and that block checks for nil before using it.
	var restaurantSvc *restaurant.Service
	if cfg.FeatureRestaurantEnabled {
		settlementSvcR := settlement.NewService(pool, ledgerSvc)
		// WithTiers is NOT optional here: both restaurant money paths (the customer
		// order escrow in PlaceOrder and the merchant withdrawal reserve) refuse with
		// ErrTierGateUnwired when no gate is attached, so an unwired deployment serves
		// 503 on every order rather than escrowing past the KYC daily cap (ADR-033).
		restaurantSvc = restaurant.NewService(pool, settlementSvcR).
			WithLedger(ledgerSvc).
			WithTiers(tiersSvc).
			// Attach the shared audit sink so every order FSM transition lands in
			// audit_logs; best-effort — it can never fail a transition (E2E-X-030).
			WithAudit(auditSink).
			// FOOD-UAT-B-002: payout bank-account add requires the transaction PIN.
			WithStepUp(xferSvc.VerifyPin).
			// The flag gates the MONEY MOVE only (RequestWithdrawal refuses with
			// ErrWithdrawalsDisabled while off); the read/admin routes mount unconditionally
			// below alongside the rest of the restaurant module (FOOD-005). Disburser is left at the
			// NoopDisburser default (nil) — RegistryDisburser does not yet populate the
			// recipient's bank fields on WithdrawalDisburseRequest (see
			// disbursement_adapter.go), so wiring a live provider here would send a real
			// payout call with an empty account number/name. Withdrawals stay reserved in
			// suspense (funds move out of the merchant wallet, but no bank transfer fires)
			// until that gap is closed.
			WithWithdrawals(cfg.FeatureRestaurantWithdrawalsEnabled)

		// Real-time bank account verification on AddBankAccount (soft-fail if no
		// provider answers). With FEATURE_BANK_ACCOUNT_NAME_MATCH on, name-enquiry
		// goes through the resolver (only configured clients — see
		// nameEnquiryResolver); off, it is Paystack alone, exactly as before.
		if cfg.FeatureBankAccountNameMatch {
			if nameEnquiry := newNameEnquiryResolver(paystackDisb); nameEnquiry != nil {
				restaurantSvc = restaurantSvc.WithDisbursementProvider(nameEnquiry)
			}
		} else if paystackDisb != nil {
			restaurantSvc = restaurantSvc.WithDisbursementProvider(paystackDisb)
		}
		// Payout-account holder name must match the owner's verified identity
		// (FEATURE_BANK_ACCOUNT_NAME_MATCH, default off). A match only verifies the
		// account automatically while the KYC ownership gate is on — without it a
		// passed BVN/NIN need not be the caller's own — so with the gate off every
		// new account is held for admin review instead.
		if cfg.FeatureBankAccountNameMatch && !cfg.FeatureKYCOwnershipGate {
			log.Println("[restaurant] bank-account name match ON but FEATURE_KYC_OWNERSHIP_GATE off — every new payout account will be held for review")
		}
		restaurantSvc = restaurantSvc.WithBankNameMatch(cfg.FeatureBankAccountNameMatch, cfg.FeatureKYCOwnershipGate, kycverify.NewRepository(pool))
		// Customer ↔ kitchen ↔ rider voice/video, keyed off the order. Same rail
		// the ride uses; the room name carries the namespace, so a food order can
		// never join a trip's call.
		restaurantSvc = restaurantSvc.WithCalls(callRail)

		// Backend-owned presigned R2 uploads for KYB documents, attached to the
		// service so it both mints owner upload URLs and signs stored keys back into
		// reviewer-viewable URLs (the bucket is private). Unconfigured or failing
		// creds make the presign endpoint answer 503, which the app turns into the
		// paste-a-link fallback rather than a retry loop.
		kybPresigner := r2.New(r2.Config{
			AccountEndpoint: cfg.R2AccountEndpoint,
			Bucket:          cfg.R2Bucket,
			AccessKeyID:     cfg.R2AccessKeyID,
			SecretAccessKey: cfg.R2SecretAccessKey,
			Region:          cfg.R2Region,
		})
		kybPresigner.EnableHealthCheck(nil)
		restaurantSvc = restaurantSvc.WithKYBStorage(kybPresigner)

		// Commission recording for food-delivery profit at settleOrder. Ledger-less
		// recorder — the escrow split already posts the platform cut, so RecordFor
		// appends the earning ROW only; best-effort, never fails an order (see
		// restaurant.recordCommissionSafe). Flag off ⇒ nil-safe no-op.
		if cfg.FeatureCommissionEnabled {
			restaurantSvc.SetCommissionRecorder(commissionRecorderAdapter{svc: withReferralSplit(commission.NewService(commission.NewRepository(pool), nil), pool, cfg)})
			log.Println("[restaurant] commission recording wired → Lifestyle/Restaurant (earning-row only; no ledger re-post)")
		}

		if mapSvc != nil {
			locGeo := maps.NewLocationGeocoder(mapSvc)
			restaurantSvc = restaurantSvc.WithGeocoder(locGeo)
			// Real driving distance + ETA for delivery-fee pricing (Google Distance
			// Matrix when configured; falls back to haversine on error).
			restaurantSvc = restaurantSvc.WithDistancer(locGeo)
		}

		// Real notifications via the asynq queue (push + in-app). Falls back to
		// the module's LogNotifier when Redis/asynq is unavailable so the module
		// never hard-fails on notification delivery.
		{
			var notifSvcR *notifications.Service
			if cfg.RedisURL != "" {
				if aClient, qerr := queue.NewClient(cfg.RedisURL); qerr == nil {
					notifSvcR = notifications.NewService(aClient)
				}
			}
			if notifSvcR == nil {
				// FOOD-UAT-G-012: no queue ⇒ degrade to synchronous email instead of dropping.
				notifSvcR = notifications.NewService(nil).WithSyncEmailFallback(
					notifications.ProviderConfig{ResendAPIKey: cfg.ResendAPIKey, ResendFromEmail: cfg.ResendFromEmail},
					func(ctx context.Context, userID string) (string, error) {
						var email *string
						if err := pool.QueryRow(ctx, `SELECT email FROM auth.users WHERE id=$1::uuid`, userID).Scan(&email); err != nil || email == nil {
							return "", nil
						}
						return *email, nil
					})
			}
			restaurantSvc.SetNotifier(restaurant.NotifierFunc(func(ctx context.Context, n restaurant.Notification) error {
				return notifSvcR.Send(ctx, notifications.Notification{
					UserID:   n.UserID,
					Event:    notifications.Event(n.Event),
					Title:    n.Title,
					Body:     n.Body,
					Data:     n.Data,
					Channels: []notifications.Channel{notifications.ChannelPush, notifications.ChannelInApp},
				})
			}))
		}

		// Real-time per-order channel: status changes, rider location, and chat
		// messages fan out to the order's three participants over the WS hub
		// (Redis pub/sub fans out across instances).
		restaurantHub := platformWS.New(wsOriginAllowed)
		restaurantRT := restaurant.NewRealtime(restaurantHub, redisClient, restaurantSvc.OrderParties)
		restaurantRT.Start(ctx)
		restaurantSvc = restaurantSvc.WithRealtime(restaurantRT)

		restaurantSvc = restaurantSvc.WithDiscounts(cfg.FeatureRestaurantDiscounts)
		// Customer taxonomy browsing needs the taxonomy itself (admin-categories) AND its
		// own switch, so it can be turned off without touching merchant/admin surfaces.
		taxonomyBrowse := cfg.FeatureRestaurantAdminCategories && cfg.FeatureRestaurantTaxonomyBrowse
		restaurantSvc = restaurantSvc.WithTaxonomy(taxonomyBrowse)
		restaurantHandler := restaurant.NewHandler(restaurantSvc).WithRealtime(restaurantHub)
		restGroup := finance.Group("/restaurant")

		// Reads / discovery.
		restGroup.GET("", restaurantHandler.ListRestaurants)
		restGroup.POST("", restaurantHandler.Create)
		restGroup.GET("/mine", restaurantHandler.MyRestaurants) // caller's own stores (static sibling of :id)
		// Static sibling of :id, like /mine. Owner-scoped payout readiness — the
		// bridge between the merchant capability and per-outlet KYB (PY-007).
		restGroup.GET("/payout-readiness", restaurantHandler.PayoutReadiness)
		// Staff. accept is a STATIC sibling of :id and must precede it — and it is
		// intentionally not outlet-scoped: the token names the outlet, and the
		// invitee is not yet staff there, so no per-outlet guard could pass.
		restGroup.POST("/staff/accept", restaurantHandler.AcceptStaffInvite)
		// FOOD-UAT-H-001: marketing/promo consent ledger (static siblings of :id).
		restGroup.POST("/consents", restaurantHandler.RecordConsent)
		restGroup.GET("/consents/:kind", restaurantHandler.GetConsent)
		restGroup.DELETE("/consents/:kind", restaurantHandler.WithdrawConsent)
		restGroup.GET("/lookup/user", restaurantHandler.LookupUser)
		restGroup.GET("/:id/staff", restaurantHandler.ListStaff)
		restGroup.POST("/:id/staff", restaurantHandler.InviteStaff)
		restGroup.PATCH("/:id/staff/:userId", restaurantHandler.SetStaffStatus)
		restGroup.GET("/earnings", restaurantHandler.Earnings) // caller's food-delivery earnings

		// FOOD-005: merchant/rider WITHDRAWAL money path (wallet → saved bank
		// account). Both "bank-accounts" and "withdrawals" are static siblings of
		// :id, like /mine and /earnings above. Bank-account capture (AddBankAccount
		// etc.) is NOT money-path — no ledger post — but a merchant needs a saved
		// account before RequestWithdrawal will accept a bank_account_id.
		restGroup.POST("/bank-accounts", restaurantHandler.AddBankAccount)
		restGroup.POST("/bank-accounts/verify", restaurantHandler.VerifyBankAccount)
		restGroup.GET("/bank-accounts", restaurantHandler.ListBankAccounts)
		restGroup.PATCH("/bank-accounts/:accountId/default", restaurantHandler.SetDefaultBankAccount)
		restGroup.DELETE("/bank-accounts/:accountId", restaurantHandler.DeleteBankAccount)
		// The withdrawal money path itself (withdrawal.go). RequestWithdrawal
		// requires an Idempotency-Key and refuses with 403 ErrWithdrawalsDisabled
		// unless FEATURE_RESTAURANT_WITHDRAWALS_ENABLED is on (see WithWithdrawals
		// above) — the route is always mounted so the flag alone controls the
		// money path, not route (un)availability.
		restGroup.POST("/withdrawals", restaurantHandler.RequestWithdrawal)
		restGroup.GET("/withdrawals", restaurantHandler.ListWithdrawals)
		restGroup.GET("/withdrawals/:withdrawalId", restaurantHandler.GetWithdrawal)

		restGroup.GET("/:id", restaurantHandler.GetRestaurant)
		restGroup.POST("/:id/like", restaurantHandler.LikeRestaurant)
		restGroup.DELETE("/:id/like", restaurantHandler.UnlikeRestaurant)

		// Store management (owner only): edit profile + operational open/close.
		restGroup.PATCH("/:id", restaurantHandler.UpdateRestaurant)
		restGroup.PATCH("/:id/availability", restaurantHandler.RequirePermitValidToOpen(), restaurantHandler.SetAvailability) // FOOD-UAT-H-002: permit gate
		// FOOD-UAT-B-009: owner/staff opening hours, closures, timed pause + effective is-open.
		restaurantHandler.RegisterOwnerHoursRoutes(restGroup)

		// Merchant KYB (Know-Your-Business) onboarding (owner only, PermManageBanking —
		// enforced inside the service, matching every sibling owner route in this
		// group). FOOD-003: these existed in kyb_handler.go/kyb_service.go but were
		// never mounted, so a restaurant owner had no way to ever create a
		// restaurant_kyb row through the live product. Fill business/settlement
		// details, attach documents, then submit for admin review.
		restGroup.GET("/:id/kyb", restaurantHandler.GetKYB)
		restGroup.PUT("/:id/kyb", restaurantHandler.SaveKYB)
		restGroup.POST("/:id/kyb/documents/presign", restaurantHandler.PresignKYBDocument)
		// Store / menu picture uploads: same private-bucket presign flow as the KYB
		// documents, scoped to the store and gated inside the service (logo+banner on the
		// store-management permission, a dish photo on the menu one). kind is logo|banner|menu.
		restGroup.POST("/:id/images/presign", restaurantHandler.PresignStoreImage)
		restGroup.POST("/:id/kyb/documents", restaurantHandler.AddKYBDocument)
		restGroup.POST("/:id/kyb/submit", restaurantHandler.SubmitKYB)
		restGroup.POST("/:id/kyb/withdraw", restaurantHandler.WithdrawKYB) // FOOD-UAT-A-014

		// Menu management (owner only).
		if cfg.FeatureRestaurantAdminCategories {
			restGroup.POST("/:id/menu/categories", taxonomy.ForbidOwnerCategoryWrite)
			restGroup.DELETE("/:id/menu/categories/:categoryId", taxonomy.ForbidOwnerCategoryWrite)
		} else {
			restGroup.POST("/:id/menu/categories", restaurantHandler.CreateCategory)
			restGroup.DELETE("/:id/menu/categories/:categoryId", restaurantHandler.DeleteCategory)
		}
		if cfg.FeatureRestaurantAdminCategories {
			restGroup.POST("/:id/menu/items", restaurantHandler.CreateTaxonomyItem)
		} else {
			restGroup.POST("/:id/menu/items", restaurantHandler.CreateItem)
		}
		restGroup.PATCH("/:id/menu/items/availability/bulk", restaurantHandler.BulkSetAvailability)
		if cfg.FeatureRestaurantDiscounts {
			restGroup.GET("/:id/discounts", restaurantHandler.ListDiscounts)
			restGroup.POST("/:id/discounts", restaurantHandler.CreateDiscount)
			restGroup.PATCH("/:id/discounts/:discountId", restaurantHandler.SetDiscountActive)
			restGroup.DELETE("/:id/discounts/:discountId", restaurantHandler.DeleteDiscount)
		}
		// FOOD-011 / C-005: on-demand modifier-group re-fetch (static "menu" sibling of ":id").
		restGroup.GET("/menu/items/:itemId/modifier-groups", restaurantHandler.ListModifierGroups)
		restGroup.PATCH("/:id/menu/items/:itemId", restaurantHandler.UpdateItem)
		restGroup.DELETE("/:id/menu/items/:itemId", restaurantHandler.DeleteItem)

		// Distance-based delivery-fee preview (before placing the order). Member auth
		// via the finance group's requireUserID. Static "delivery-quote" segment under
		// the ":id" param is fine in Gin v1.10.
		restGroup.POST("/:id/delivery-quote", restaurantHandler.RequireServiceable(), restaurantHandler.DeliveryQuote) // FOOD-UAT-C-003

		// Order placement keeps the restaurant id in the path (existing money path).
		restGroup.POST("/:id/orders", restaurantHandler.RequireServiceable(), restaurantHandler.PlaceOrder) // FOOD-UAT-C-003
		// FOOD-UAT-C-011 / C-007: read-only checkout previews (static siblings of ":id").
		restGroup.POST("/orders/preview-promo", restaurantHandler.PreviewPromo)
		restGroup.POST("/orders/quote", restaurantHandler.Quote)
		restGroup.PATCH("/:id/orders/:orderId/status", restaurantHandler.UpdateStatus)
		restGroup.DELETE("/:id/orders/:orderId", restaurantHandler.CancelOrder)
		// Owner declines a pending/confirmed order with a reason (refunds). Owner-only
		// is enforced in the service, hence the member group, not restAdmin.
		restGroup.POST("/orders/:orderId/reject", restaurantHandler.RejectOrder)

		// Paystack-funded checkout (card / bank-transfer, no wallet, no KYC-tier
		// gate — see paystackcheckout package doc comment for why this is a
		// different, audited design from the rejected FEATURE_CHECKOUT_TOPUP_TIER0).
		// Only mounted when both a Paystack client is configured AND the flag is
		// on — no route exists to reach PlaceOrderPaystackFunded at all otherwise.
		if paystackClient != nil && cfg.FeatureRestaurantPaystackCheckoutEnabled {
			checkoutSvc := paystackcheckout.NewService(paystackClient, restaurantSvc, paystackcheckout.NewIntentStore(pool), settlementSvcR)
			restaurantSvc.SetExternalRefunder(checkoutSvc)
			paystackcheckout.RegisterRestaurantPaystackCheckout(restGroup, checkoutSvc)
			if webhookHandler != nil {
				webhookHandler.SetRestaurantOrderConfirmer(restaurantOrderConfirmer{svc: checkoutSvc})
				webhookHandler.SetFoodChargebackHandler(foodChargebackAdapter{svc: restaurantSvc})
			}
			log.Println("[restaurant] Paystack-funded checkout wired (FEATURE_RESTAURANT_PAYSTACK_CHECKOUT_ENABLED)")
		}

		// Order reads (static "orders" sibling of the ":id" param — allowed in Gin v1.10).
		restGroup.GET("/orders", restaurantHandler.ListOrders)
		restGroup.GET("/orders/:orderId", restaurantHandler.GetOrder)

		// Rider / delivery lifecycle. Marking an order "ready" (via the status
		// endpoint) auto-dispatches to nearby available riders; the first to
		// accept wins, picks up, then confirms handoff with the delivery code.
		restGroup.POST("/orders/:orderId/assign", restaurantHandler.AssignRider)      // manual offer (fallback)
		restGroup.POST("/orders/:orderId/dispatch", restaurantHandler.Redispatch)     // owner re-runs auto-dispatch
		restGroup.POST("/orders/:orderId/accept", restaurantHandler.AcceptDelivery)   // rider claims the delivery
		restGroup.POST("/orders/:orderId/decline", restaurantHandler.DeclineDelivery) // rider declines; auto re-dispatched
		restGroup.POST("/orders/:orderId/pickup", restaurantHandler.ConfirmPickup)    // rider confirms pickup
		// FOOD-UAT-D-007: merchant/counter-staff verify the customer's pickup code (pickup orders)
		// or close a served dine-in table. Owner / ACTIVE staff only (enforced in the service).
		restGroup.POST("/orders/:orderId/verify-customer-pickup", restaurantHandler.VerifyCustomerPickup)
		restGroup.POST("/orders/:orderId/verify-table-close", restaurantHandler.VerifyTableClose)
		restGroup.POST("/orders/:orderId/handoff", restaurantHandler.ConfirmHandoff) // rider confirms drop-off (code)
		restGroup.POST("/orders/:orderId/location", restaurantHandler.PostLocation)
		restGroup.POST("/orders/:orderId/mark-failed", restaurantHandler.MarkDeliveryFailed) // rider reports a failed drop-off
		restGroup.GET("/rider/offers", restaurantHandler.RiderOffers)
		restGroup.GET("/rider/active", restaurantHandler.RiderActive)

		// Communication: chat + realtime channel.
		restGroup.GET("/orders/:orderId/messages", restaurantHandler.ListMessages)
		restGroup.POST("/orders/:orderId/messages", restaurantHandler.SendMessage)
		// Voice/video for the same order the chat thread belongs to (customer,
		// restaurant and assigned rider are the parties; Service.OpenCall checks).
		restGroup.POST("/orders/:orderId/call", restaurantHandler.Call)
		// Live-order WebSocket is mounted on a SEPARATE public group (no requireUserID):
		// browser/RN WS clients can't send a Bearer across the proxy, so it is
		// authenticated by the short-lived HMAC ticket (validated in ServeOrderWS) and
		// still enforces order participation. Registered once here only.
		restPublicWS := r.Group("/api/finance/restaurant")
		restPublicWS.GET("/orders/:orderId/ws", restaurantHandler.ServeOrderWS)
		// User-scoped stream (static sibling of the ":id" param on this prefix).
		// Backs the merchant order queue, which cannot subscribe per-order to an
		// order it has not been told about yet. See ServeUserWS for why this
		// exposes nothing new.
		restPublicWS.GET("/ws", restaurantHandler.ServeUserWS)

		// Purpose-built food dispute rails. disputes_handler.go, its service and its
		// migration (20261019000000_restaurant_disputes.sql) all shipped without any
		// route registration, so the admin console fell back to the GENERIC finance
		// dispute endpoints — which don't carry food-specific context (order parties,
		// refundable ceiling from the escrowed total).
		restGroup.POST("/orders/:orderId/dispute", restaurantHandler.RaiseFoodDispute)
		restGroup.GET("/disputes/:id", restaurantHandler.GetFoodDispute)
		restGroup.POST("/disputes/:id/evidence", restaurantHandler.AttachDisputeEvidence) // F-005b
		restGroup.GET("/disputes/:id/evidence", restaurantHandler.ListDisputeEvidence)
		restGroup.POST("/orders/:orderId/incident", restaurantHandler.ReportRiderIncident) // F-006

		// A host opens a group order, contributors add items, the host finalizes it
		// into a normal order (money path reuses PlaceOrder's escrow + idempotency).
		// Static "group" segment is a sibling of the ":id" param, same as "orders".
		restGroup.POST("/:id/group", restaurantHandler.CreateGroupOrder)
		restGroup.GET("/group/:groupId", restaurantHandler.GetGroupOrder)
		restGroup.POST("/group/:groupId/items", restaurantHandler.AddGroupItem)
		restGroup.POST("/group/:groupId/finalize", restaurantHandler.FinalizeGroupOrder)

		// Ratings.
		restGroup.POST("/orders/:orderId/rate", restaurantHandler.RateOrderHonest)

		// Admin delivery-fee pricing console (RBAC restaurant.admin.pricing). Mounted
		// on the root engine with mapsAuth() so RequirePermission can read the
		// authenticated caller (RequireAuthContext + user_id mirror), then per-route
		// permission middleware fail-closed.
		restAdmin := r.Group("/api/restaurant/admin")
		restAdmin.Use(mapsAuth())
		if cfg.FeatureRestaurantAdminCategories && pool != nil {
			taxonomy.Register(restAdmin, restGroup, taxonomy.NewHandler(taxonomy.NewService(pool)),
				func(permission string) gin.HandlerFunc { return middleware.RequirePermission(rbac, permission) })
			if cfg.FeatureRestaurantTaxonomyBrowse {
				taxonomy.RegisterBrowse(restGroup, taxonomy.NewHandler(taxonomy.NewService(pool)))
			}
		}
		restAdmin.GET("/delivery-config", middleware.RequirePermission(rbac, "restaurant.admin.pricing"), restaurantHandler.GetDeliveryConfig)
		restAdmin.PUT("/delivery-config", middleware.RequirePermission(rbac, "restaurant.admin.pricing"), restaurantHandler.PutDeliveryConfigValidated)

		// Ops-console admin surfaces (dispatch board, onboarding/KYC review, payout
		// reconciliation) consumed by frontend-admin/app/admin/restaurant/*. Each is
		// fail-closed behind its own restaurant.admin.* permission. Reads are thin
		// projections over existing tables; the two mutations drive existing
		// idempotent transitions (manual assign, onboarding is_open gate). Disputes
		// are NOT here — the console reuses /api/finance/{disputes,admin/disputes}.
		// Store & menu management for platform operators (restaurant.manage).
		// These mirror the owner-facing routes on /api/finance/restaurant/:id/* but
		// run under restaurant.WithAdminOverride, which relaxes the ownership check
		// in Service.assertOwner. That check compares the caller against
		// restaurants.owner_id with NO operator exemption, so without these an admin
		// could view a merchant's store in the console but got 403 on every fix —
		// a wrong price, an out-of-stock dish, or force-closing a store that is
		// taking orders it cannot fulfil.
		// RBAC is the security boundary here, not ownership: every route below is
		// fail-closed behind RequirePermission, and WithAdminOverride is set ONLY in
		// these handlers (grep `adminCtx(` in handler_admin_store.go). The store
		// existence check still runs, so a bad id is a 404 for operators too.
		// Mounted under the static "restaurants" segment so they cannot collide with
		// the sibling ":id" params on /orders, /onboarding and /payouts.
		restStore := restAdmin.Group("/restaurants", middleware.RequirePermission(rbac, "restaurant.manage"))
		// The register itself. Distinct from the CUSTOMER discovery endpoint,
		// which filters is_open=TRUE — the admin list must also surface closed
		// shops and listings awaiting review.
		restStore.GET("", restaurantHandler.AdminListRestaurants)
		restStore.GET("/:id", restaurantHandler.AdminGetRestaurant)
		restStore.PATCH("/:id", restaurantHandler.AdminUpdateRestaurant)
		restStore.PATCH("/:id/availability", restaurantHandler.RequirePermitValidToOpen(), restaurantHandler.AdminSetAvailability) // FOOD-UAT-H-002: permit gate
		restStore.POST("/:id/menu/categories", restaurantHandler.AdminCreateCategory)
		restStore.DELETE("/:id/menu/categories/:categoryId", restaurantHandler.AdminDeleteCategory)
		restStore.POST("/:id/menu/items", restaurantHandler.AdminCreateItem)
		restStore.PATCH("/:id/menu/items/:itemId", restaurantHandler.AdminUpdateItem)
		restStore.DELETE("/:id/menu/items/:itemId", restaurantHandler.AdminDeleteItem)

		// Food-specific dispute queue (the generic
		// /api/finance/{disputes,admin/disputes} rails do not cover it).
		restAdmin.GET("/disputes", middleware.RequirePermission(rbac, "restaurant.admin.disputes"), restaurantHandler.AdminListFoodDisputes)
		restAdmin.GET("/rider-incidents", middleware.RequirePermission(rbac, "restaurant.admin.disputes"), restaurantHandler.AdminListRiderIncidents)                                                   // F-006
		restAdmin.POST("/disputes/:id/resolve", middleware.RequirePermission(rbac, "restaurant.admin.disputes"), restaurantHandler.RefundApprovalGate(rbac), restaurantHandler.AdminResolveFoodDispute) // FOOD-UAT-F-002 two-tier refund
		// FOOD-UAT-F-003: admin-editable commission split (global default + per-restaurant overrides).
		// Wave 7 console pages: refund tiers (F-002), consent audit (H-001), permit list (H-002).
		restAdmin.GET("/refund-tiers", middleware.RequirePermission(rbac, "restaurant.admin.disputes"), restaurantHandler.AdminListRefundTiers)
		restAdmin.PUT("/refund-tiers", middleware.RequirePermission(rbac, restaurant.PermRefundLarge), restaurantHandler.AdminSetRefundTier)
		restAdmin.GET("/consents", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminListConsents)
		restAdmin.GET("/permits", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminListPermits)
		restAdmin.GET("/commission", middleware.RequirePermission(rbac, "restaurant.admin.commission"), restaurantHandler.AdminListCommission)
		restAdmin.PUT("/commission", middleware.RequirePermission(rbac, "restaurant.admin.commission"), restaurantHandler.AdminPutCommission)
		restAdmin.DELETE("/commission/:restaurantId", middleware.RequirePermission(rbac, "restaurant.admin.commission"), restaurantHandler.AdminDeleteCommission)

		// Releases scheduled orders whose window has arrived into the normal pipeline.
		// Ops-triggered (a cron/worker can call it too); gated with the dispatch slug
		// because what it actually does is push orders into rider sourcing.
		restAdmin.POST("/activate-scheduled", middleware.RequirePermission(rbac, "restaurant.admin.dispatch"), restaurantHandler.AdminActivateScheduled)

		// Listing moderation (foodhub A6). "listings/pending" is a static sibling of
		// the ":id" params registered elsewhere in this group, which Gin allows.
		restAdmin.GET("/listings/pending", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminModerationQueue)
		// FOOD-011 / C-005: modifier-group + option CRUD (reuses restaurant.admin.onboarding).
		restAdmin.GET("/menu-items/:itemId/modifier-groups", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminListModifierGroups)
		restAdmin.POST("/menu-items/:itemId/modifier-groups", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminCreateModifierGroup)
		restAdmin.PATCH("/modifier-groups/:groupId", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminUpdateModifierGroup)
		restAdmin.DELETE("/modifier-groups/:groupId", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminDeleteModifierGroup)
		restAdmin.POST("/modifier-groups/:groupId/options", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminCreateModifierOption)
		restAdmin.PATCH("/modifier-groups/:groupId/options/:optionId", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminUpdateModifierOption)
		restAdmin.DELETE("/modifier-groups/:groupId/options/:optionId", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminDeleteModifierOption)
		restAdmin.POST("/listings/:id/decision", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminDecideListing)
		// Shops with no identifiable merchant (foodhub §5.4).
		restAdmin.GET("/restaurants/unclaimed", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminUnclaimedRestaurants)
		// The platform-wide ORDER FEED. Until this existed the console read the
		// MEMBER route `/api/finance/restaurant/orders?role=restaurant`, which is
		// scoped to restaurants the CALLER owns — so an operator saw their own
		// (zero) orders rather than the platform's, and that handler ignored the
		// ?status filter entirely. Read-only; order mutations stay on the member,
		// rider and dispatch routes.
		restAdmin.GET("/orders", middleware.RequirePermission(rbac, "restaurant.manage"), restaurantHandler.AdminListOrders)
		restAdmin.GET("/riders", middleware.RequirePermission(rbac, "restaurant.admin.dispatch"), restaurantHandler.AdminListRiders)
		restAdmin.GET("/dispatch/queue", middleware.RequirePermission(rbac, "restaurant.admin.dispatch"), restaurantHandler.AdminDispatchQueue)
		restAdmin.POST("/orders/:id/assign", middleware.RequirePermission(rbac, "restaurant.admin.dispatch"), restaurantHandler.AdminAssignRider)
		// Operator re-dispatch. The member route at
		// /api/finance/restaurant/orders/:orderId/dispatch is owner-gated in its
		// handler, so the ops console's Re-dispatch button could only ever 403.
		// Same idempotent DispatchOrder underneath; RBAC is the boundary.
		restAdmin.POST("/orders/:id/dispatch", middleware.RequirePermission(rbac, "restaurant.admin.dispatch"), restaurantHandler.AdminRedispatch)
		restAdmin.GET("/onboarding", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminListApplications)
		// Payout accounts held because the holder name did not match (FEATURE_BANK_ACCOUNT_NAME_MATCH).
		// Mounted only with the flag on: both read name_match_* columns, which a DB
		// that has not had migration 20271088000000 yet does not have.
		if cfg.FeatureBankAccountNameMatch {
			restAdmin.GET("/bank-accounts/held", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminListHeldBankAccounts)
			restAdmin.POST("/bank-accounts/:id/name-match", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminDecideBankAccountName)
		}
		// Review moderation (FOOD-UAT-G-003).
		restAdmin.GET("/reviews", middleware.RequirePermission(rbac, "restaurant.admin.reviews"), restaurantHandler.AdminListReviews)
		restAdmin.POST("/reviews/:id/hide", middleware.RequirePermission(rbac, "restaurant.admin.reviews"), restaurantHandler.AdminHideReview)
		restAdmin.POST("/reviews/:id/restore", middleware.RequirePermission(rbac, "restaurant.admin.reviews"), restaurantHandler.AdminRestoreReview)
		restAdmin.POST("/reviews/:id/flag", middleware.RequirePermission(rbac, "restaurant.admin.reviews"), restaurantHandler.AdminFlagReview)
		// FOOD-UAT-G-006 / G-007: read-only order trace + GMV / net-revenue / cohort reports.
		restAdmin.GET("/orders/:id/trace", middleware.RequirePermission(rbac, "restaurant.admin.trace"), restaurantHandler.AdminOrderTrace)
		restAdmin.GET("/reports/gmv", middleware.RequirePermission(rbac, "restaurant.admin.reports"), restaurantHandler.AdminReportGMV)
		restAdmin.GET("/reports/net-revenue", middleware.RequirePermission(rbac, "restaurant.admin.reports"), restaurantHandler.AdminReportNetRevenue)
		restAdmin.GET("/reports/cohorts", middleware.RequirePermission(rbac, "restaurant.admin.reports"), restaurantHandler.AdminReportCohorts)
		restAdmin.GET("/reports/export", middleware.RequirePermission(rbac, "restaurant.admin.reports"), restaurantHandler.AdminReportExport)
		// FOOD-UAT-E-008: unlock pickup + delivery code lockouts. The path param MUST
		// be ":id" to match the sibling /orders/:id/* registrations at lines 1989/1994/
		// 2002 above — Gin panics at startup if the same position carries two different
		// param names across sibling routes (reproduced live by Wave 10 verify, bug B1).
		restAdmin.POST("/orders/:id/unlock-codes", middleware.RequirePermission(rbac, "restaurant.admin.unlock_order_code"), restaurantHandler.AdminUnlockOrderCodes)
		// Single wildcard segment handles all three shapes the admin UI may post:
		//   /onboarding/:id/decision  (body {decision, note})
		//   /onboarding/:id/approve   (decision taken from the path)
		//   /onboarding/:id/reject    (decision taken from the path)
		// Registering both a static "decision" and a ":decision" param at the same
		// position would panic in Gin, so the handler resolves the literal below.
		restAdmin.POST("/onboarding/:id/needs-changes", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminNeedsChanges)         // FOOD-UAT-A-008
		restAdmin.POST("/onboarding/:id/:decision", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminDecideApplicationChecked) // FOOD-UAT-A-011: adds name_match_warning
		// Real restaurant/rider payout-run DISBURSEMENT subsystem (money path). List
		// + detail are reads; build aggregates unpaid settlements into a draft run;
		// process posts ONE balanced ledger transfer (DR settlement acct → CR provider
		// wallet) keyed on the run's idempotency_key and requires an Idempotency-Key
		// header. Every route fail-closed behind restaurant.admin.payouts. Static
		// "payouts/build" is a sibling of the ":id" param (allowed in Gin v1.10).
		restAdmin.GET("/payouts", middleware.RequirePermission(rbac, "restaurant.admin.payouts"), restaurantHandler.AdminListPayoutRuns)
		restAdmin.POST("/payouts/build", middleware.RequirePermission(rbac, "restaurant.admin.payouts"), restaurantHandler.AdminBuildPayoutRun)
		restAdmin.GET("/payouts/:id", middleware.RequirePermission(rbac, "restaurant.admin.payouts"), restaurantHandler.AdminGetPayoutRun)
		// FOOD-UAT-G-011: two-person approval. build = draft; request/endorse/approve are the
		// maker-checker steps; process is refused until an 'approved' step from a user
		// distinct from the requester/endorser exists.
		restAdmin.POST("/payouts/:id/request", middleware.RequirePermission(rbac, "restaurant.admin.payouts"), restaurantHandler.AdminRequestPayoutRun)
		restAdmin.POST("/payouts/:id/endorse", middleware.RequirePermission(rbac, "restaurant.admin.payout_approve"), restaurantHandler.AdminEndorsePayoutRun)
		restAdmin.POST("/payouts/:id/approve", middleware.RequirePermission(rbac, "restaurant.admin.payout_approve"), restaurantHandler.AdminApprovePayoutRun)
		restAdmin.GET("/payouts/:id/approvals", middleware.RequirePermission(rbac, "restaurant.admin.payouts"), restaurantHandler.AdminPayoutApprovals)
		restAdmin.POST("/payouts/:id/process", middleware.RequirePermission(rbac, "restaurant.admin.payouts"), restaurantHandler.RequirePayoutApproved(), restaurantHandler.AdminProcessPayoutRun)
		// FOOD-UAT-H-002: permit renewal / compliance-hold lift. Under the static
		// "restaurants" segment so it cannot collide with the sibling ":id" params.
		restAdmin.PUT("/restaurants/:id/permit", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminSetPermit)
		// Restaurant cuisine tags (restaurant_cuisines). The onboarding console
		// showed hardcoded disabled checkboxes and nothing anywhere wrote this
		// table, so no restaurant could be tagged and discovery's ?cuisine_id=
		// filter had nothing to match. RBAC restaurant.admin.onboarding (the
		// reviewer's slug; restaurant-ops does not hold restaurant.manage).
		restAdmin.GET("/restaurants/:id/cuisines", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminGetRestaurantCuisines)
		restAdmin.PUT("/restaurants/:id/cuisines", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminSetRestaurantCuisines)
		// FOOD-UAT-H-002 rollout gap: one-shot stamp of a default permit expiry on
		// currently-open restaurants whose permit_expires_at is still NULL (capped, audited per row).
		restAdmin.POST("/permits/backfill-null", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminBackfillNullPermits)
		// FOOD-UAT-C-003: per-restaurant delivery zones.
		restAdmin.GET("/:id/zones", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminListZones)
		restAdmin.POST("/:id/zones", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminCreateZone)
		restAdmin.DELETE("/:id/zones/:zoneId", middleware.RequirePermission(rbac, "restaurant.admin.onboarding"), restaurantHandler.AdminDeleteZone)
		// FOOD-UAT-B-009: weekly hours / holiday closures / timed pause for any store.
		restaurantHandler.RegisterAdminHoursRoutes(restAdmin, middleware.RequirePermission(rbac, "restaurant.admin.onboarding"))

		// FOOD-005: merchant/rider withdrawal ops queue (wallet → bank; distinct
		// from the payout runs above, which pay a provider FROM the platform's
		// settlement account INTO their wallet — a withdrawal is the subsequent,
		// separate step of the provider moving money OUT of that wallet to their
		// bank). List/detail are reads over ALL merchants/riders (not owner-scoped,
		// see AdminListWithdrawals); paid/failed drive withdrawal.go's
		// MarkWithdrawalPaid/MarkWithdrawalFailed, which post the balanced settle or
		// reversal ledger leg under a row lock (mutually exclusive, idempotent on
		// retry) — so, unlike the member-facing RequestWithdrawal, these two do NOT
		// require a caller-supplied Idempotency-Key; the row-lock + per-transition
		// idempotency key derived from the withdrawal already makes a duplicate
		// admin action a safe no-op. Fail-closed behind restaurant.admin.withdrawals
		// (dedicated slug — an ops agent reviewing withdrawals should not need the
		// broader restaurant.manage grant).
		// NOTE: the member-facing bank-account/withdrawal routes are registered
		// unconditionally above (restGroup "/bank-accounts"*, "/withdrawals"*) —
		// do not re-register them here; a duplicate registration panics Gin at
		// startup.
		restAdmin.GET("/withdrawals", middleware.RequirePermission(rbac, "restaurant.admin.withdrawals"), restaurantHandler.AdminListWithdrawals)
		restAdmin.GET("/withdrawals/:withdrawalId", middleware.RequirePermission(rbac, "restaurant.admin.withdrawals"), restaurantHandler.AdminGetWithdrawal)
		restAdmin.POST("/withdrawals/:withdrawalId/paid", middleware.RequirePermission(rbac, "restaurant.admin.withdrawals"), restaurantHandler.AdminSettleWithdrawal)
		restAdmin.POST("/withdrawals/:withdrawalId/failed", middleware.RequirePermission(rbac, "restaurant.admin.withdrawals"), restaurantHandler.AdminReverseWithdrawal)

		// Crash-recovery settlement reconciliation (money-path durability): an order
		// marked delivered whose escrow never released (process died / Settle errored
		// after the status flip) is re-driven through the SAME idempotent settleOrder
		// path. Idempotent + multi-instance safe (Settle guards on status='escrowed' +
		// ON CONFLICT ledger legs + FOR UPDATE lock). Cadence 5m, grace 10m by default;
		// ops-tunable via env.
		restaurant.StartStuckSettlementReconciler(
			ctx, restaurantSvc,
			time.Duration(envInt("FOOD_RECONCILE_INTERVAL_MINUTES", 5))*time.Minute,
			time.Duration(envInt("FOOD_SETTLE_GRACE_MINUTES", 10))*time.Minute,
		)

		// Scheduled-order activation. A scheduled order is escrowed at placement and
		// then waits `pending` with scheduled_for set — nothing in the live flow touches
		// it, so this sweep is the ONLY thing that can release it into the kitchen queue
		// at its slot or cancel-and-refund it when the restaurant is closed. Without it
		// a scheduled order's escrow has no automated path out. Idempotent +
		// multi-instance safe (guarded UPDATE; the refund is guarded on the settlement
		// status). Cadence 1m by default so a slot is never released long after its time.
		restaurant.StartScheduledOrderSweeper(
			ctx, restaurantSvc,
			time.Duration(envInt("FOOD_SCHEDULED_SWEEP_INTERVAL_MINUTES", 1))*time.Minute,
		)

		// Unaccepted-order + stalled-dispatch + offline-rider sweeps (FOOD-UAT-D-002 /
		// E-003). Previously dead code: an order the restaurant never accepted kept
		// the customer's escrow indefinitely, and offers never expired. One tick, three
		// idempotent, multi-instance-safe sweeps.
		restaurant.StartUnacceptedOrderSweeper(
			ctx, restaurantSvc,
			time.Duration(envInt("FOOD_ACCEPT_SWEEP_INTERVAL_MINUTES", 1))*time.Minute,
		)
	}

	// Estimated nutrition + allergens for orderable dishes. NOT a money module
	// (no ledger). Object-level authz on vendor actions (via the restaurant
	// ownership chain), immutable audit on AI estimates / vendor confirmations /
	// allergen attestations, guarded status machine, sanity bounds before publish.
	// Member /api/finance/nutrition/* (auth via the finance group); admin
	// /api/nutrition/admin/* (per-route RBAC nutrition.admin.*). Tier-3 AI reuses
	// the shared LLM client (claude-sonnet-4-6); empty key → deterministic mock.
	if cfg.FeatureNutritionEnabled && pool != nil {
		nutritionAdmin := r.Group("/api/nutrition/admin")
		// RequireAuthContext populates the user_id that requireUserID fail-closes
		// on — omitting it 401s every route even with a valid token.
		nutritionAdmin.Use(mapsAuth())
		nutritionAdmin.Use(requireUserID())
		registerNutritionRoutes(finance, nutritionAdmin, pool, rbac, cfg.AnthropicAPIKey)
	}

	if cfg.FeatureTelemedicineEnabled {
		settlementSvcT := settlement.NewService(pool, ledgerSvc)
		// Platform booking fee (ADR-044), default OFF. Off resolves to a 0-bp rate,
		// which prices and escrows exactly as the module did before the fee existed.
		platformFeeBp := 0
		if cfg.FeatureTelemedicinePlatformFeeEnabled {
			platformFeeBp = telemedicine.PlatformFeeBp
		}
		log.Printf("[telemedicine] platform booking fee: %d bp (FEATURE_TELEMEDICINE_PLATFORM_FEE_ENABLED=%t)",
			platformFeeBp, cfg.FeatureTelemedicinePlatformFeeEnabled)
		// WithAudit reuses the SAME audit sink the doctor module's own MDCN review
		// console writes to (doctor_compliance_audit via doctor.Repository), so an
		// approve/reject recorded from EITHER admin console lands in one trail.
		telemedSvc := telemedicine.NewService(pool, settlementSvcT).
			WithTiers(tiersSvc).
			WithPlatformFeeBp(platformFeeBp).
			WithAudit(doctor.NewRepository(pool))
		// Booking/cancel notices: push to every registered device via the same
		// queue + token fan-out the health reminders use. No Redis → Send fails
		// observably (logged + metered); the booking itself is unaffected.
		telemedNotif := healthReminderNotifier(cfg.RedisURL)
		telemedSvc = telemedSvc.WithNotifier(telemedicine.NotifierFunc(
			func(ctx context.Context, userID, event, title, body string, data map[string]any) error {
				return deliverToUser(ctx, pool, telemedNotif, notifications.Notification{
					UserID: userID, Event: notifications.Event(event), Title: title, Body: body, Data: data,
				})
			}))
		// Timed consults run on the shared engine when LiveKit is the selected
		// media rail. The videosdk rollback leaves the module on its legacy
		// VideoSDK room and the consult-session endpoint answers 503.
		if consultRooms != nil && cfg.ConsultUsesLiveKit() {
			telemedSvc = telemedSvc.WithConsultEngine(consultRooms)
		}
		// doctors.avatar_url is an R2 object key, not a link, so a patient reading
		// the directory or a doctor profile gets a short-lived signed GET for the
		// photo — the same treatment the provider's own header already has from
		// doctorHandler below. Unconfigured R2 env leaves the stored value as it
		// was, so the avatar falls back to initials rather than breaking the read.
		telemedHandler := telemedicine.NewHandler(telemedSvc).
			WithPresigner(r2.New(r2.Config{
				AccountEndpoint: cfg.R2AccountEndpoint,
				Bucket:          cfg.R2Bucket,
				AccessKeyID:     cfg.R2AccessKeyID,
				SecretAccessKey: cfg.R2SecretAccessKey,
				Region:          cfg.R2Region,
			}), cfg.R2Bucket)

		// Legacy /api/finance/telemedicine/... (kept for backward compat)
		teleGroup := finance.Group("/telemedicine")
		teleGroup.GET("/doctors", telemedHandler.ListDoctors)
		teleGroup.POST("/doctors", telemedHandler.RegisterDoctor)
		teleGroup.POST("/appointments", telemedHandler.BookAppointment)
		teleGroup.POST("/appointments/:id/complete", telemedHandler.CompleteAppointment)
		teleGroup.DELETE("/appointments/:id", telemedHandler.CancelAppointment)
		teleGroup.POST("/appointments/:id/prescription", telemedHandler.IssuePrescription)

		// Mobile-facing /api/v1/telemedicine/... (matches mobile API client)
		v1Tele := r.Group("/api/v1/telemedicine")
		// RequireAuthContext populates the user_id that requireUserID fail-closes
		// on — omitting it 401s every route even with a valid token.
		v1Tele.Use(mapsAuth())
		v1Tele.Use(requireUserID())
		v1Tele.GET("/specialties", telemedHandler.ListSpecialties)
		v1Tele.GET("/doctors", telemedHandler.ListDoctors)
		v1Tele.GET("/doctors/:id", telemedHandler.GetDoctor)
		v1Tele.GET("/doctors/:id/availability", telemedHandler.GetAvailability)
		v1Tele.GET("/doctors/:id/reviews", telemedHandler.ListDoctorReviews)
		v1Tele.POST("/doctors", telemedHandler.RegisterDoctor)
		v1Tele.POST("/appointments", telemedHandler.BookAppointment)
		v1Tele.GET("/appointments", telemedHandler.ListMyAppointments)
		v1Tele.GET("/appointments/:id", telemedHandler.GetAppointment)
		v1Tele.GET("/appointments/:id/summary", telemedHandler.GetVisitSummary)
		v1Tele.POST("/appointments/:id/confirm", telemedHandler.ConfirmAppointment)
		v1Tele.POST("/appointments/:id/reschedule", telemedHandler.RescheduleAppointment)
		v1Tele.POST("/appointments/:id/complete", telemedHandler.CompleteAppointment)
		v1Tele.POST("/appointments/:id/consult-session", telemedHandler.OpenConsultSession)
		v1Tele.POST("/appointments/:id/cancel", telemedHandler.CancelAppointment)
		v1Tele.POST("/appointments/:id/review", telemedHandler.AddReview)
		v1Tele.DELETE("/appointments/:id", telemedHandler.CancelAppointment)
		v1Tele.POST("/appointments/:id/prescription", telemedHandler.IssuePrescription)
		v1Tele.GET("/appointments/:id/prescription", telemedHandler.GetPrescription)
		// Doctor-facing
		v1Tele.POST("/doctor/register", telemedHandler.RegisterDoctorV2)
		v1Tele.GET("/doctor/dashboard", telemedHandler.GetDoctorDashboard)
		v1Tele.PATCH("/doctor/availability", telemedHandler.ToggleAvailability)
		v1Tele.POST("/doctor/notes", telemedHandler.SubmitSOAPNote)
		v1Tele.POST("/doctor/licence", telemedHandler.UploadLicenceDoc)

		// Admin console (TELEMEDICINE-004) — platform-wide oversight, distinct
		// from the member/doctor-scoped routes above. GETs read-gated on
		// telemedicine.admin.view; the verify POST (a real decision, mirroring
		// doctor_verifications) on telemedicine.admin.manage — same view/action
		// split marketplace's admin console uses (see
		// 20261028000300_marketplace_users_ts_rbac_perms.sql). Seeded by
		// 20270227000000_telemedicine_admin_rbac.sql.
		teleAdmin := r.Group("/api/v1/telemedicine/admin")
		teleAdmin.Use(middleware.RequireAuthContext(supabase, rbac))
		teleAdmin.GET("/dashboard", middleware.RequirePermission(rbac, "telemedicine.admin.view"), telemedHandler.AdminGetDashboard)
		teleAdmin.GET("/doctors", middleware.RequirePermission(rbac, "telemedicine.admin.view"), telemedHandler.AdminListDoctors)
		teleAdmin.GET("/appointments", middleware.RequirePermission(rbac, "telemedicine.admin.view"), telemedHandler.AdminListAppointments)
		teleAdmin.GET("/appointments/:id", middleware.RequirePermission(rbac, "telemedicine.admin.view"), telemedHandler.AdminGetAppointment)
		teleAdmin.POST("/appointments/:id/cancel", middleware.RequirePermission(rbac, "telemedicine.admin.manage"), telemedHandler.AdminCancelAppointment)
		teleAdmin.POST("/appointments/:id/reassign", middleware.RequirePermission(rbac, "telemedicine.admin.manage"), telemedHandler.AdminReassignAppointment)
		teleAdmin.POST("/doctors/:userId/verify", middleware.RequirePermission(rbac, "telemedicine.admin.manage"), telemedHandler.AdminVerifyDoctor)
		// Per-area admin consoles (onboarding, reviews, prescriptions, finance, claims,
		// support, compliance, announcements). Each package mounts its own
		// /<area>/... routes; reads need telemedicine.admin.view, mutations
		// telemedicine.admin.manage.
		teleView := middleware.RequirePermission(rbac, "telemedicine.admin.view")
		teleManage := middleware.RequirePermission(rbac, "telemedicine.admin.manage")
		telemedonboarding.Register(teleAdmin, pool, teleView, teleManage)
		telemedreviews.Register(teleAdmin, pool, teleView, teleManage)
		telemedprescriptions.Register(teleAdmin, pool, teleView, teleManage)
		telemedfinance.Register(teleAdmin, pool, teleView, teleManage)
		telemedclaims.Register(teleAdmin, pool, teleView, teleManage)
		telemedsupport.Register(teleAdmin, pool, teleView, teleManage)
		telemedcompliance.Register(teleAdmin, pool, teleView, teleManage)
		telemedannouncements.Register(teleAdmin, pool, teleView, teleManage)
	}

	if cfg.FeaturePharmacyEnabled {
		pharmacySvc := pharmacy.NewService(pool)
		pharmacyHandler := pharmacy.NewHandler(pharmacySvc)
		v1Pharm := r.Group("/api/v1/pharmacy")
		// RequireAuthContext populates the user_id that requireUserID fail-closes
		// on — omitting it 401s every route even with a valid token.
		v1Pharm.Use(mapsAuth())
		v1Pharm.Use(requireUserID())
		v1Pharm.GET("/products", pharmacyHandler.ListProducts)
		v1Pharm.GET("/cart", pharmacyHandler.GetCart)
		v1Pharm.POST("/cart", pharmacyHandler.AddToCart)
		v1Pharm.PATCH("/cart/:product_id", pharmacyHandler.UpdateCartItem)
		v1Pharm.DELETE("/cart/:product_id", pharmacyHandler.RemoveFromCart)
		v1Pharm.DELETE("/cart", pharmacyHandler.ClearCart)
	}

	if cfg.FeatureAICareEnabled {
		var aicAI aicare.AIProvider
		if key := os.Getenv("ANTHROPIC_API_KEY"); key != "" {
			aicAI = aicare.NewAnthropicProvider(key)
		}
		aicSvc := aicare.NewService(pool, aicAI)
		aicHandler := aicare.NewHandler(aicSvc)
		aicGroup := finance.Group("/support")
		aicGroup.POST("/sessions", aicHandler.CreateSession)
		aicGroup.GET("/sessions/:id/messages", aicHandler.GetHistory)
		aicGroup.POST("/sessions/:id/messages", aicHandler.SendMessage)
		aicGroup.POST("/sessions/:id/escalate", aicHandler.Escalate)
		aicGroup.POST("/sessions/:id/resolve", aicHandler.Resolve)
	}

	if cfg.FeatureTransportEnabled {
		// GO-LIVE GUARD: transport fares (and every mode escrow that follows from
		// them) are computed from the MapService route. When mapSvc is nil the
		// transport service silently falls back to transport.MockMaps, whose
		// haversine distances FABRICATE fares — acceptable for dev/CI/offline, a
		// money-integrity hazard in production (riders escrow amounts derived from
		// invented distances). We refuse to boot production with a nil map service.
		// cfg.IsProd() (config.validate) is the single prod/dev signal; APP_ENV
		// defaults to "development" so dev/staging/offline — which legitimately use
		// MockMaps — are unaffected. In non-prod we log loudly instead of aborting.
		if mapSvc == nil {
			if cfg.IsProd() {
				log.Fatalf("[transport] FATAL: FEATURE_TRANSPORT_ENABLED=true in production (APP_ENV=%q) but no MapService is wired "+
					"(FEATURE_MAPS_ENABLED off or maps config failed) — refusing to boot with MockMaps, which fabricates fares. "+
					"Enable FEATURE_MAPS_ENABLED with a real MAPS_PROVIDER, or disable FEATURE_TRANSPORT_ENABLED.", cfg.AppEnv)
			}
			log.Printf("[transport] WARN: no MapService wired (APP_ENV=%q) — falling back to MockMaps. "+
				"Fares are FABRICATED from haversine distance; acceptable for dev/offline only. "+
				"Production boot is blocked by the IsProd() guard above.", cfg.AppEnv)
		}
		settlementSvcTr := settlement.NewService(pool, ledgerSvc)
		// Share the flag-configured tier gate so a rider fare — a consumer purchase —
		// honours the Tier-0 checkout allowance instead of the strict gate transport
		// would otherwise build for itself (ADR-043).
		// WithLedger is required for cash rides: the platform's commission on a
		// cash-paid trip is debited straight from the driver's own wallet (no
		// escrow exists to split for a fare the rider paid the driver in cash).
		transportSvc := transport.NewService(pool, settlementSvcTr).WithTiers(tiersSvc).WithLedger(ledgerSvc).
			WithBusConfig(transport.NewBusConfig(cfg.FeatureTransportBusDeferredSettlementEnabled,
				cfg.TransportBusSettleGraceMinutes, cfg.TransportBusCancelCutoffMinutes, cfg.TransportBusMinBookingLeadMinutes))
		transportSvc = transportSvc.WithShareBaseURL(cfg.TransportShareBaseURL)
		// Member transport notifications (scheduled reminders, dispatch failures,
		// insurance refunds) ride the shared asynq push queue; no Redis = log only.
		if cfg.RedisURL != "" {
			if nClient, qerr := queue.NewClient(cfg.RedisURL); qerr == nil {
				transportSvc = transportSvc.WithUserNotifier(transport.NewPushUserNotifier(pool, notifications.NewService(nClient)))
			} else {
				log.Printf("[transport] user notifier not wired — queue client init failed: %v", qerr)
			}
		}
		transportSvc = transportSvc.WithParcelRateCard(cfg.FeatureParcelRateCardEnabled).
			WithParcelInsuranceMinPremium(int64(cfg.ParcelInsuranceMinPremiumKobo)).
			WithPrepaidInsurance(cfg.FeatureParcelPrepaidInsuranceEnabled)
		// Receiver drop-off PIN by SMS. NewTermiiClient is nil without a key; never
		// hand a nil *TermiiClient to the interface (it would read as configured).
		if cfg.FeatureParcelReceiverPinSMSEnabled {
			if termii := integrations.NewTermiiClient(cfg.TermiiAPIKey, cfg.TermiiSenderID); termii != nil {
				transportSvc = transportSvc.WithReceiverPinSMS(termii)
			} else {
				log.Println("[transport] FEATURE_PARCEL_RECEIVER_PIN_SMS is on but TERMII_API_KEY is unset — receivers will not be texted their drop-off PIN")
			}
		}
		// Free receiver PIN channel: email to the booking's receiver_email (Resend;
		// nil without a key — never put a nil *ResendClient in the interface).
		if cfg.FeatureParcelReceiverPinNotifyEnabled {
			if rc := integrations.NewResendClient(cfg.ResendAPIKey, cfg.ResendFromEmail); rc != nil {
				transportSvc = transportSvc.WithReceiverPinNotify(rc)
			} else {
				log.Println("[transport] FEATURE_PARCEL_RECEIVER_PIN_NOTIFY is on but RESEND_API_KEY is unset — receivers will not be emailed their drop-off PIN")
			}
		}
		// Bridge transport dispatch/estimation onto the provider-agnostic
		// MapService (OpenStack/OSRM by default) instead of the ad-hoc maps stub.
		if mapSvc != nil {
			transportSvc = transportSvc.WithMaps(transport.NewMapServiceBridge(mapSvc))
			log.Println("[transport] dispatch using provider-agnostic MapService")
		}
		// Real Goods-in-Transit cover for parcels (MyCover-backed), via the SAME
		// policy/catalog/consent services /api/finance/insurance/* uses — nil-safe:
		// when insurance is disabled (insuranceSvcs == nil), parcels book/deliver
		// with no cover and no failure.
		if insuranceSvcs != nil {
			transportSvc = transportSvc.WithInsurance(&insuranceBinderAdapter{
				policy:  insuranceSvcs.Policy,
				catalog: insuranceSvcs.Catalog,
				consent: insuranceSvcs.Consent,
			})
			log.Println("[transport] parcel insurance wired to the real MyCover-backed policy saga")
		}
		// Commission recording for realized transport profit. Each mode's settlement
		// point records its sheet service (all category 'Lifestyle'): ride-hailing →
		// 'Taxi - Ride Hailing', parcel → 'Delivery - Rider', bus → 'Bus Booking',
		// car hire → 'Car Hire'. Ledger-less recorder — the settlement split already
		// posts the cut, so RecordFor appends the earning ROW only; best-effort +
		// idempotent (trip/booking id key), never fails a split (see
		// transport.recordCommissionSafe). Flag off ⇒ nil-safe no-op.
		if cfg.FeatureCommissionEnabled {
			transportCommission := withReferralSplit(commission.NewService(commission.NewRepository(pool), nil), pool, cfg)
			transportSvc.SetCommissionRecorder(commissionRecorderAdapter{svc: transportCommission})
			log.Println("[transport] commission recording wired → Lifestyle/{Taxi - Ride Hailing, Delivery - Rider, Bus Booking, Car Hire} (earning-row only; no ledger re-post)")
		}
		// Parcel route tokens: the wallet booking prices from the estimate's signed
		// route, so traffic drift can't raise FARE_CHANGED. Unset secret = off.
		transportSvc = transportSvc.WithParcelRouteTokenSecret(cfg.ParcelRouteTokenSecret)
		// Rider ↔ driver voice/video, keyed off the trip. Nil rail ⇒ the two
		// /trips/:id/call routes answer 503, so the app can show "calls
		// unavailable" instead of a dead button.
		transportSvc = transportSvc.WithCalls(callRail)
		transportHandler := transport.NewHandler(transportSvc)
		transportAdminSvc := transport.NewAdminService(transportSvc)
		if restaurantSvc != nil {
			// Suspending a rider re-sources the food orders they held (FOOD-UAT-A-001).
			transportAdminSvc = transportAdminSvc.WithOrderRedispatcher(restaurantSvc.DispatchOrder)
		}
		transportAdmin := transport.NewAdminHandler(transportAdminSvc)

		// Backend-owned presigned R2 uploads for driver documents (licence,
		// insurance, roadworthiness); unconfigured creds → the presign endpoint
		// fails closed with 503 (never a fabricated URL).
		transportPresigner := r2.New(r2.Config{
			AccountEndpoint: cfg.R2AccountEndpoint,
			Bucket:          cfg.R2Bucket,
			AccessKeyID:     cfg.R2AccessKeyID,
			SecretAccessKey: cfg.R2SecretAccessKey,
			Region:          cfg.R2Region,
		})
		transportHandler = transportHandler.WithPresigner(transportPresigner, cfg.R2Bucket)

		// NIN / driver's licence data-match at onboarding. Reuses the Dojah
		// adapter the KYC gateway routes through; without credentials there is
		// nothing honest to call, so the endpoint fails closed with 503.
		if cfg.DojahAppID != "" && cfg.DojahSecretKey != "" {
			transportHandler = transportHandler.WithIDVerifier(dojah.New(cfg.DojahAppID, cfg.DojahSecretKey, cfg.DojahProd))
		}

		// Real-time trip tracking: driver GPS → MatchToRoad snap → rider+driver
		// over WebSocket (Redis pub/sub fans out across instances).
		transportHub := platformWS.New(wsOriginAllowed)
		var trackMaps maps.MapService
		if mapSvc != nil {
			trackMaps = mapSvc
		}
		tripTracker := transport.NewTripTracker(pool, transportHub, trackMaps, redisClient)
		tripTracker.Start(ctx)
		transportHandler = transportHandler.WithRealtime(tripTracker, transportHub)

		// Legacy transport endpoints (driver profile only, kept for back-compat).
		// SECURITY: the legacy money-path trip routes (POST /trips,
		// POST /trips/:id/accept, PATCH /trips/:id/status) were REMOVED. They had no
		// object-level authz and no phase-transition guard — UpdateTripStatus let any
		// authenticated caller mark ANY trip 'completed' (triggering settlement/payout)
		// or 'cancelled' (triggering a refund to the payer) on a trip they don't own.
		// The guarded /mobility + /driver state machine (RequestRide → DriverAccept →
		// … → CompleteTrip) fully supersedes them, enforcing ownership + legal
		// transitions. The driver profile routes below carry no money and are
		// self-scoped by user_id, so they remain.
		trGroup := finance.Group("/transport")
		trGroup.POST("/drivers", transportHandler.RegisterDriver)
		trGroup.PATCH("/drivers/status", transportHandler.SetStatus)

		// Customer (rider) mobility endpoints.
		mob := finance.Group("/mobility")
		// Real-time tracking: rider/driver WS channel + driver GPS ingest.
		mob.GET("/ws", transportHandler.ServeTripWS)
		mob.POST("/trips/:id/track", transportHandler.TrackPosition)
		// Trip chat (rider<->driver, pre-arrival logistics — distinct from the
		// PIN identity check). Registered under both /mobility and /driver
		// below; object-level authz (Service.ListMessages/SendMessage) is the
		// real gate, not the route prefix.
		mob.GET("/trips/:id/messages", transportHandler.ListMessages)
		mob.POST("/trips/:id/messages", transportHandler.SendMessage)
		// Trip voice/video — same both-prefixes rule as chat: the rider opens it
		// from /mobility, the driver from /driver, and Service.OpenCall decides who
		// is actually on the trip.
		mob.POST("/trips/:id/call", transportHandler.Call)
		mob.GET("/home", transportHandler.Home)
		mob.GET("/config/pricing", transportHandler.ConfigPricing)
		mob.POST("/rides/estimate", transportHandler.Estimate)
		mob.POST("/rides/request", transportHandler.RequestRide)
		mob.GET("/rides/active", transportHandler.ActiveRide)
		mob.POST("/rides/:id/offer", transportHandler.Offer)
		mob.POST("/rides/:id/accept-counter", transportHandler.AcceptCounter)
		mob.POST("/rides/:id/cancel", transportHandler.CancelRide)
		mob.GET("/rides/:id", transportHandler.GetRide)
		mob.POST("/rides/:id/share", transportHandler.ShareRide)

		// Paystack-funded checkout (card / bank-transfer, no wallet, no
		// KYC-tier gate — see transport/paystackcheckout package doc comment).
		// Only mounted when both a Paystack client is configured AND the flag
		// is on — no route exists to reach RequestRidePaystackFunded otherwise.
		if paystackClient != nil && cfg.FeatureTransportPaystackCheckoutEnabled {
			rideCheckoutSvc := transportpaystackcheckout.NewService(paystackClient, transportSvc, transportpaystackcheckout.NewIntentStore(pool), settlementSvcTr)
			transportSvc.SetExternalRefunder(rideCheckoutSvc)
			transportpaystackcheckout.RegisterTransportPaystackCheckout(mob, rideCheckoutSvc)
			if webhookHandler != nil {
				webhookHandler.SetRideOrderConfirmer(rideOrderConfirmer{svc: rideCheckoutSvc})
			}
			log.Println("[transport] Paystack-funded ride checkout wired (FEATURE_TRANSPORT_PAYSTACK_CHECKOUT_ENABLED)")
			// Shared card-direct engine + per-service domains (parcel, …) — see
			// transport_card_direct.go. Each domain has its own flag.
			wireTransportCardDirect(ctx, cfg, mob, transportSvc, pool, paystackClient, settlementSvcTr, webhookHandler, redisClient)
		}
		// Public (unauthenticated) resolve path for a live-share link. A share link
		// must be openable by someone without an account; the handler returns only
		// non-sensitive tracking fields (never the trip PIN) and enforces the token
		// TTL. Registered on r (not the auth-gated finance group) on purpose.
		mobPublic := r.Group("/api/finance/mobility/public")
		mobPublic.GET("/track/:token", transportHandler.ResolveShare)
		mob.POST("/rides/:id/sos", transportHandler.SOS)
		mob.POST("/rides/:id/rate", transportHandler.Rate)
		mob.GET("/history", transportHandler.History)
		mob.GET("/profile", transportHandler.GetProfile)
		mob.PUT("/profile", transportHandler.UpdateProfile)
		mob.GET("/trusted-contacts", transportHandler.ListContacts)
		mob.POST("/trusted-contacts", transportHandler.AddContact)
		mob.DELETE("/trusted-contacts/:id", transportHandler.DeleteContact)

		// Driver endpoints.
		drv := finance.Group("/driver")
		drv.POST("/onboarding/submit", transportHandler.OnboardingSubmit)
		drv.POST("/documents", transportHandler.AddDocument)
		drv.POST("/documents/upload", transportHandler.UploadDriverDocument)
		drv.POST("/documents/presign", transportHandler.PresignDriverDocument)
		drv.POST("/kyc/verify", transportHandler.VerifyDriverIdentity)
		drv.POST("/guarantor", transportHandler.AddGuarantor)
		drv.POST("/vehicle", transportHandler.AddVehicle)
		drv.PUT("/service-profile", transportHandler.SetServiceProfile)
		drv.GET("/onboarding-options", transportHandler.OnboardingOptions)
		drv.GET("/me", transportHandler.DriverMe)
		drv.PATCH("/status", transportHandler.DriverStatus)
		drv.GET("/requests", transportHandler.DriverRequests)
		drv.POST("/requests/:id/accept", transportHandler.DriverAccept)
		drv.POST("/requests/:id/counter", transportHandler.DriverCounter)
		drv.POST("/trips/:id/arrive", transportHandler.DriverArrive)
		drv.POST("/trips/:id/verify-pin", transportHandler.VerifyPin)
		drv.POST("/trips/:id/start", transportHandler.StartTrip)
		drv.POST("/trips/:id/complete", transportHandler.CompleteTrip)
		drv.GET("/trips/:id/messages", transportHandler.ListMessages)
		drv.POST("/trips/:id/messages", transportHandler.SendMessage)
		drv.POST("/trips/:id/call", transportHandler.Call) // same room as the rider's, owner role
		drv.GET("/earnings", transportHandler.DriverEarnings)
		drv.POST("/sos", transportHandler.DriverSOS)

		// Admin transport endpoints (user auth + admin gate + per-area RBAC;
		// every mutation audited).
		// Auth chain (defense-in-depth):
		//   1. mapsAuth()                — RequireAuthContext + sets user_id; this is
		//                                  what populates GetAuthenticatedUser so the
		//                                  RBAC middleware can read the caller.
		//   2. requireUserID()          — legacy guard (user_id must be set).
		//   3. RequireAdmin(AdminAPIKey) — optional x-admin-api-key gate (no-op when
		//                                  AdminAPIKey is empty).
		//   4. RequirePermission(...)    — per-route slug, applied as route-level
		//                                  middleware so reads use `mobility.view`
		//                                  and mutations use the matching `.manage`
		//                                  slug (fail-closed).
		// Read-only GETs are gated with mobilityViewPerm; mutations with the
		// area-specific manage slug. The slugs are seeded (and granted to
		// super-admin) by 20260621090000_mobility_rbac.sql.
		adminTr := r.Group("/api/finance/admin/transport")
		adminTr.Use(mapsAuth())
		adminTr.Use(requireUserID())
		adminTr.Use(middleware.RequireAdmin(cfg.AdminAPIKey, cfg.AppEnv))
		adminTr.GET("/dashboard", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.Dashboard)
		adminTr.GET("/drivers", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.ListDrivers)
		adminTr.GET("/drivers/:id", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.DriverDetail)
		adminTr.PATCH("/drivers/:id/verification", middleware.RequirePermission(rbac, mobilityRideManagePerm), transportAdmin.SetVerification)
		adminTr.GET("/vehicles", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.ListVehicles)
		adminTr.PATCH("/vehicles/:id/status", middleware.RequirePermission(rbac, mobilityRideManagePerm), transportAdmin.SetVehicleStatus)
		adminTr.GET("/trips", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.ListTrips)
		adminTr.GET("/dispatch/live", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.DispatchLive)
		adminTr.POST("/dispatch/:trip_id/assign", middleware.RequirePermission(rbac, mobilityRideManagePerm), transportAdmin.ManualAssign)
		adminTr.GET("/pricing", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.GetPricing)
		adminTr.PATCH("/pricing", middleware.RequirePermission(rbac, mobilityManagePerm), transportAdmin.PatchPricing)
		// Parcel rate card (size × speed multiplier + minimum fare): same gates as
		// /pricing. Edits are audited and only reach the next estimate — a frozen
		// card-checkout quote keeps the cell it priced from.
		adminTr.GET("/parcel-rate-card", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.GetParcelRateCard)
		adminTr.PATCH("/parcel-rate-card/:size/:speed", middleware.RequirePermission(rbac, mobilityManagePerm), transportAdmin.PatchParcelRateCell)
		adminTr.GET("/commission", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.ListCommission)
		adminTr.PATCH("/commission/:tier", middleware.RequirePermission(rbac, mobilityManagePerm), transportAdmin.PatchCommission)
		adminTr.GET("/safety/incidents", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.ListIncidents)
		adminTr.PATCH("/safety/incidents/:id", middleware.RequirePermission(rbac, mobilityManagePerm), transportAdmin.PatchIncident)
		// Support unlock for a PIN_LOCKED hand-off (ADR-PR843); audited, reason required.
		adminTr.POST("/pin-attempts/reset", middleware.RequirePermission(rbac, mobilityManagePerm), transportAdmin.ResetPinAttempts)
		adminTr.GET("/reports/summary", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.ReportsSummary)
		adminTr.GET("/audit", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AuditFeed)

		// Shared rides (pooling): the rider/driver/admin routes the transport contract
		// declares, plus the flag publication and the sweep opt-in the eligibility gate and
		// the reconcile tick read. Own file, own flag — see ride_pooling_routes.go.
		wireRidePooling(cfg, rbac, mob, mobPublic, drv, adminTr, transportHandler, transportAdmin)

		// A scheduling layer over the existing transport modes: the member books a
		// future ride/parcel/airport/bus; the transport-scheduler worker
		// materializes the real booking + escrows at a lead time before pickup.
		// Own feature flag (default OFF). Idempotency-Key required on create + cancel.
		if cfg.FeatureTransportSchedulingEnabled {
			// Member (owner-scoped) scheduled endpoints.
			mob.POST("/scheduled", transportHandler.ScheduledCreate)
			mob.GET("/scheduled", transportHandler.ScheduledList)
			mob.POST("/scheduled/estimate", transportHandler.ScheduledEstimate)
			mob.GET("/scheduled/:id", transportHandler.ScheduledGet)
			mob.PATCH("/scheduled/:id", transportHandler.ScheduledPatch)
			mob.POST("/scheduled/:id/cancel", transportHandler.ScheduledCancel)

			// Admin ops board (audited; per-action RBAC — read vs reassign vs cancel).
			adminTr.GET("/scheduled", middleware.RequirePermission(rbac, schedReadPerm), transportAdmin.AdminScheduledList)
			adminTr.GET("/scheduled/:id", middleware.RequirePermission(rbac, schedReadPerm), transportAdmin.AdminScheduledGet)
			adminTr.POST("/scheduled/:id/force-dispatch", middleware.RequirePermission(rbac, schedReassignPerm), transportAdmin.AdminScheduledForceDispatch)
			adminTr.POST("/scheduled/:id/reassign", middleware.RequirePermission(rbac, schedReassignPerm), transportAdmin.AdminScheduledReassign)
			adminTr.POST("/scheduled/:id/cancel", middleware.RequirePermission(rbac, schedCancelPerm), transportAdmin.AdminScheduledCancel)

			log.Println("[finance] transport trip scheduling (member + admin ops board) routes registered")
		}

		// Reuses the same transport service/handlers, settlement escrow, driver
		// gate, pricing config, and audit sink. Gated on its own flag.
		if cfg.FeatureTransportModesEnabled {
			// Customer (rider) mode endpoints.
			mob.POST("/parcels/estimate", transportHandler.ParcelEstimate)
			mob.POST("/parcels", transportHandler.ParcelBook)
			mob.GET("/parcels", transportHandler.ParcelList)
			mob.GET("/parcels/:id", transportHandler.ParcelGet)
			mob.POST("/parcels/:id/cancel", transportHandler.ParcelCancel)
			// Plural for consistency with the rest of the /parcels tree (was the
			// singular /parcel/:id/rate typo). NOTE for the mobile agent: align the
			// client to POST /mobility/parcels/:id/rate.
			mob.POST("/parcels/:id/rate", transportHandler.ParcelRate)

			mob.GET("/bus/routes", transportHandler.BusRoutes)
			mob.GET("/bus/schedules", transportHandler.BusSchedules)
			mob.GET("/bus/schedules/:id/seats", transportHandler.BusSeatMap)
			mob.POST("/bus/book", transportHandler.BusBook)
			mob.GET("/bus/tickets", transportHandler.BusTickets)
			mob.GET("/bus/tickets/:id", transportHandler.BusTicketGet)  // owner-only detail
			mob.POST("/bus/tickets/:id/rate", transportHandler.BusRate) // passenger rates operator post-trip
			mob.POST("/bus/tickets/:id/cancel", transportHandler.BusTicketCancel)

			// Customer discovery (member auth via the mobility group).
			mob.GET("/bus/search", transportHandler.BusSearch)
			mob.GET("/bus/providers", transportHandler.BusProviders)
			mob.GET("/bus/providers/:id", transportHandler.BusProviderDetail)
			// Provider self-service (owner-gated inside the service via
			// owner_user_id = user_id; a caller who is not a provider gets 403).
			mob.POST("/bus/provider/register", transportHandler.BusProviderRegister)
			mob.GET("/bus/provider/me", transportHandler.BusProviderMe)
			mob.PATCH("/bus/provider/me", transportHandler.BusProviderUpdate)
			mob.POST("/bus/provider/routes", transportHandler.BusProviderRouteCreate)
			mob.PATCH("/bus/provider/routes/:id", transportHandler.BusProviderRouteUpdate)
			mob.POST("/bus/provider/routes/:id/schedules", transportHandler.BusProviderScheduleCreate)
			// Provider cancels one of its own schedules: refunds every active ticket
			// (owner-gated in the service; idempotent + resumable).
			mob.POST("/bus/provider/schedules/:id/cancel", transportHandler.BusProviderScheduleCancel)
			mob.GET("/bus/provider/bookings", transportHandler.BusProviderBookings)
			// Recurring departure templates (ADR-020): the transport-scheduler
			// worker materializes these into concrete bus_schedules over a horizon.
			mob.POST("/bus/provider/templates", transportHandler.BusProviderTemplateCreate)
			mob.GET("/bus/provider/templates", transportHandler.BusProviderTemplateList)
			mob.PATCH("/bus/provider/templates/:id", transportHandler.BusProviderTemplateSetActive)
			mob.DELETE("/bus/provider/templates/:id", transportHandler.BusProviderTemplateDelete)

			mob.POST("/towing/estimate", transportHandler.TowingEstimate)
			mob.POST("/towing", transportHandler.TowingBook)
			mob.GET("/towing", transportHandler.TowingList)
			mob.GET("/towing/:id", transportHandler.TowingGet)
			mob.POST("/towing/:id/cancel", transportHandler.TowingCancel)
			mob.POST("/towing/:id/rate", transportHandler.TowingRate)

			mob.POST("/movers/quote", transportHandler.MoverQuote)
			mob.GET("/movers", transportHandler.MoverList)
			mob.GET("/movers/:id", transportHandler.MoverGet)
			mob.POST("/movers/:id/accept-bid", transportHandler.MoverAcceptBid)
			mob.POST("/movers/:id/confirm-completion", transportHandler.MoverConfirmCompletion)
			mob.POST("/movers/:id/cancel", transportHandler.MoverCancel)
			mob.POST("/movers/:id/rate", transportHandler.MoverRate)

			mob.POST("/car-hire/quote", transportHandler.CarHireQuote)
			mob.POST("/car-hire/book", transportHandler.CarHireBook)
			mob.GET("/car-hire", transportHandler.CarHireList)
			mob.GET("/car-hire/:id", transportHandler.CarHireGet)
			mob.POST("/car-hire/:id/activate", transportHandler.CarHireActivate)
			mob.POST("/car-hire/:id/extend", transportHandler.CarHireExtend)
			mob.POST("/car-hire/:id/complete", transportHandler.CarHireComplete)
			mob.POST("/car-hire/:id/cancel", transportHandler.CarHireCancel)

			// Driver (courier/operator/provider) mode endpoints.
			drv.GET("/parcels", transportHandler.CourierParcels)
			drv.GET("/parcels/requests", transportHandler.ParcelRequests)
			drv.POST("/parcels/:id/accept", transportHandler.ParcelAccept)
			drv.POST("/parcels/:id/verify-pickup-pin", transportHandler.ParcelVerifyPickupPin)
			drv.POST("/parcels/:id/picked-up", transportHandler.ParcelPickedUp)
			drv.POST("/parcels/:id/verify-dropoff", transportHandler.ParcelVerifyDropoff)

			drv.POST("/bus/validate", transportHandler.BusValidate)

			drv.GET("/towing/requests", transportHandler.TowingRequests)
			drv.POST("/towing/:id/accept", transportHandler.TowingAccept)
			drv.POST("/towing/:id/en-route", transportHandler.TowingEnRoute)
			drv.POST("/towing/:id/verify-pin", transportHandler.TowingVerifyPin)
			drv.POST("/towing/:id/start", transportHandler.TowingStart)
			drv.POST("/towing/:id/complete", transportHandler.TowingComplete)

			drv.GET("/movers/open", transportHandler.MoverOpen)
			drv.POST("/movers/:id/bid", transportHandler.MoverBid)
			drv.POST("/movers/:id/start", transportHandler.MoverStart)
			drv.POST("/movers/:id/complete", transportHandler.MoverComplete)

			// Admin mode endpoints (audited; per-mode RBAC — reads use mobility.view,
			// mutations use the mode-specific .manage slug).
			adminTr.GET("/parcels", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminParcelsList)
			adminTr.PATCH("/parcels/:id/status", middleware.RequirePermission(rbac, mobilityParcelManagePerm), transportAdmin.AdminParcelStatus)
			adminTr.PATCH("/parcels/:id/pod-review", middleware.RequirePermission(rbac, mobilityParcelManagePerm), transportAdmin.AdminParcelPodReview)

			adminTr.GET("/bus/routes", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusListRoutes)
			adminTr.POST("/bus/routes", middleware.RequirePermission(rbac, mobilityBusManagePerm), transportAdmin.AdminBusCreateRoute)
			adminTr.GET("/bus/schedules", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusListSchedules)
			adminTr.POST("/bus/schedules", middleware.RequirePermission(rbac, mobilityBusManagePerm), transportAdmin.AdminBusCreateSchedule)
			adminTr.PATCH("/bus/routes/:id/approve-fare", middleware.RequirePermission(rbac, mobilityBusManagePerm), transportAdmin.AdminBusApproveRouteFares)
			adminTr.POST("/bus/schedules/:id/approve-fare", middleware.RequirePermission(rbac, mobilityBusManagePerm), transportAdmin.AdminBusApproveFare)
			adminTr.POST("/bus/schedules/:id/cancel", middleware.RequirePermission(rbac, mobilityBusManagePerm), transportAdmin.AdminBusCancelSchedule)
			adminTr.GET("/bus/manifest", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusManifest)
			adminTr.GET("/bus/reports/revenue", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusRevenueReport)
			// Ticket search + stuck/manual refund queue (fare already paid out to the operator).
			adminTr.GET("/bus/tickets", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusTickets)
			adminTr.GET("/bus/refunds/manual", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusManualRefunds)
			adminTr.POST("/bus/tickets/:id/resolve-refund", middleware.RequirePermission(rbac, mobilityBusManagePerm), transportAdmin.AdminBusResolveRefund)
			// Provider verification workflow (ADR-020 go-live gate): list operators +
			// verify/suspend. Verified-only discovery is enforced in SearchBusTrips.
			adminTr.GET("/bus/operators", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusListOperators)
			adminTr.PATCH("/bus/operators/:id/verification", middleware.RequirePermission(rbac, mobilityBusManagePerm), transportAdmin.AdminBusSetProviderVerification)

			adminTr.GET("/towing", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminTowingList)
			adminTr.PATCH("/towing/:id/status", middleware.RequirePermission(rbac, mobilityTowingManagePerm), transportAdmin.AdminTowingStatus)

			adminTr.GET("/movers", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminMoversList)
			adminTr.GET("/movers/:id", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminMoverDetail)
			adminTr.PATCH("/movers/:id/status", middleware.RequirePermission(rbac, mobilityMoversManagePerm), transportAdmin.AdminMoverStatus)

			adminTr.GET("/car-hire", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminCarHireList)
			adminTr.PATCH("/car-hire/:id/status", middleware.RequirePermission(rbac, mobilityManagePerm), transportAdmin.AdminCarHireStatus)

			// Business logistics (owner) endpoints.
			mob.POST("/business/accounts", transportHandler.BusinessAccountCreate)
			mob.GET("/business/accounts/me", transportHandler.BusinessAccountGet)
			mob.POST("/business/deliveries", transportHandler.BusinessDeliveryCreate)
			mob.GET("/business/deliveries", transportHandler.BusinessDeliveryList)
			mob.GET("/business/deliveries/:id", transportHandler.BusinessDeliveryGet)
			mob.POST("/business/deliveries/:id/cancel", transportHandler.BusinessDeliveryCancel)
			mob.POST("/business/batches", transportHandler.BusinessBatchCreate)
			mob.GET("/business/batches", transportHandler.BusinessBatchList)
			mob.GET("/business/batches/:id", transportHandler.BusinessBatchGet)
			mob.GET("/business/invoices", transportHandler.BusinessInvoiceList)
			mob.GET("/business/analytics", transportHandler.BusinessAnalytics)

			// Business logistics (courier) endpoints.
			drv.GET("/business/requests", transportHandler.BusinessRequests)
			drv.POST("/business/:id/accept", transportHandler.BusinessAccept)
			drv.POST("/business/:id/picked-up", transportHandler.BusinessPickedUp)
			drv.POST("/business/:id/deliver", transportHandler.BusinessDeliver)
			drv.POST("/business/:id/fail", transportHandler.BusinessFail)

			// Event transport (rider / organizer) endpoints. event_id is a query
			// param on the list endpoint (GET /mobility/events/transport?event_id=)
			// to keep the static /events/transport tree unambiguous and stable.
			mob.GET("/events/transport", transportHandler.EventOffersList)
			mob.POST("/events/transport", transportHandler.EventOfferCreate)
			mob.GET("/events/transport/:id", transportHandler.EventOfferGet)
			mob.POST("/events/transport/:id/book", transportHandler.EventBook)
			mob.GET("/events/bookings", transportHandler.EventBookings)
			mob.POST("/events/bookings/:id/cancel", transportHandler.EventBookingCancel)

			// Event transport (organizer/driver) validation.
			drv.POST("/events/validate", transportHandler.EventValidate)

			// Admin: business logistics + event transport (audited; per-area RBAC).
			adminTr.GET("/business/accounts", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusinessAccountsList)
			adminTr.PATCH("/business/accounts/:id/status", middleware.RequirePermission(rbac, mobilityLogisticsManagePerm), transportAdmin.AdminBusinessAccountStatus)
			adminTr.GET("/business/deliveries", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusinessDeliveriesList)
			adminTr.PATCH("/business/deliveries/:id/status", middleware.RequirePermission(rbac, mobilityLogisticsManagePerm), transportAdmin.AdminBusinessDeliveryStatus)
			adminTr.GET("/business/invoices", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminBusinessInvoicesList)
			adminTr.POST("/business/invoices/:id/issue", middleware.RequirePermission(rbac, mobilityLogisticsManagePerm), transportAdmin.AdminBusinessInvoiceIssue)
			adminTr.POST("/business/invoices/:id/mark-paid", middleware.RequirePermission(rbac, mobilityLogisticsManagePerm), transportAdmin.AdminBusinessInvoiceMarkPaid)
			adminTr.GET("/events/offers", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminEventOffersList)
			adminTr.PATCH("/events/offers/:id/status", middleware.RequirePermission(rbac, mobilityEventManagePerm), transportAdmin.AdminEventOfferStatus)
			adminTr.GET("/events/bookings", middleware.RequirePermission(rbac, mobilityViewPerm), transportAdmin.AdminEventBookingsList)

			log.Println("[finance] transport modes (parcel/bus/towing/movers/car-hire/logistics/event) routes registered")
		}

		// Crash-recovery settlement reconciliation (money-path durability): a trip
		// marked completed whose escrow never released (process died / Settle errored
		// after the completion commit) is re-driven through the SAME idempotent
		// settleTrip path. Idempotent + multi-instance safe (Settle guards on
		// status='escrowed' + ON CONFLICT ledger legs + FOR UPDATE lock). Cadence 5m,
		// grace 10m by default; ops-tunable via env.
		transport.StartStuckSettlementReconciler(
			ctx, transportSvc,
			time.Duration(envInt("TRANSPORT_RECONCILE_INTERVAL_MINUTES", 5))*time.Minute,
			time.Duration(envInt("TRANSPORT_SETTLE_GRACE_MINUTES", 10))*time.Minute,
		)
	}

	if cfg.FeatureDisputesEnabled {
		disputesSvc := disputes.NewService(pool)
		// FOOD-004: dispatch module_type=="food" disputes to the restaurant module's
		// real refund-cap + tip-clawback logic instead of the bare status-flip every
		// other module_type still gets (see disputes.Service.Resolve). Only wired when
		// the restaurant module itself is on — if it's off, a food dispute resolve
		// fails closed with "not wired" rather than a fake 200.
		if restaurantSvc != nil {
			disputesSvc = disputesSvc.WithFoodResolver(foodDisputeResolverAdapter{svc: restaurantSvc})
		}
		// STAYS counterpart of the FOOD-004 fix: module_type=="stays" disputes
		// resolve through the stays refund machinery (real refund legs on
		// resolution=refunded, capped at the captured residual), not a bare
		// status flip. Fails closed when the stays module is off.
		if cfg.FeatureStaysEnabled {
			disputesSvc = disputesSvc.WithStaysResolver(staysreservation.NewDisputeResolver(pool))
		}
		disputesHandler := disputes.NewHandler(disputesSvc)
		dpGroup := finance.Group("/disputes")
		dpGroup.POST("", disputesHandler.Open)
		dpGroup.GET("", disputesHandler.List)
		adminFinanceDisputes := r.Group("/api/finance/admin/disputes")
		// RequireAuthContext populates the user_id that requireUserID fail-closes
		// on — omitting it 401s every route even with a valid token.
		adminFinanceDisputes.Use(mapsAuth())
		adminFinanceDisputes.Use(requireUserID())
		// FOOD-008 (P0, found executing FC-002): this route had NO permission check
		// at all — any authenticated user, not just an admin, could call
		// AdminResolve. That became a live money-movement bug the moment FOOD-004
		// wired module_type=="food" disputes to a real refund/clawback delegate: a
		// plain customer token could resolve their own dispute with a refund and
		// have it actually post. "food" is the only module_type any dispute in this
		// table currently has, and restaurant.admin.disputes already exists (seeded,
		// granted to Super Admin/System Admin/Restaurant Ops) — reuse it rather than
		// adding a new permission or a generic-but-unseeded slug.
		if restaurantSvc != nil {
			// FOOD-UAT-F-002: same two-tier refund gate as /api/restaurant/admin/disputes/:id/resolve.
			adminFinanceDisputes.POST("/:id/resolve", middleware.RequirePermission(rbac, "restaurant.admin.disputes"), restaurant.NewHandler(restaurantSvc).RefundApprovalGate(rbac), disputesHandler.AdminResolve)
		} else {
			adminFinanceDisputes.POST("/:id/resolve", middleware.RequirePermission(rbac, "restaurant.admin.disputes"), disputesHandler.AdminResolve)
		}
	}

	if cfg.FeatureRatingsEnabled {
		ratingsSvc := ratings.NewService(pool)
		ratingsHandler := ratings.NewHandler(ratingsSvc)
		rtGroup := finance.Group("/ratings")
		rtGroup.POST("", ratingsHandler.Create)
		rtGroup.GET("/:entity_id", ratingsHandler.GetSummary)
	}

	// Promotional banners and content served by module (health, restaurant, etc.)
	// All users can read active banners; only admins can manage them (RBAC enforced).
	promoSvc := promotions.NewService(pool)
	promoHandler := promotions.NewHandler(promoSvc)

	promoGroup := r.Group("/api/v1/promotions")
	// Public read access (no auth required)
	promoGroup.GET("/banners", promoHandler.ListBanners)

	// Admin-only management routes
	promoAdmin := r.Group("/api/promotions/admin")
	promoAdmin.Use(mapsAuth())
	promoAdmin.Use(requireUserID())
	promoAdmin.POST("/banners", middleware.RequirePermission(rbac, "promotions.manage"), promoHandler.CreateBanner)
	promoAdmin.PATCH("/banners/:id", middleware.RequirePermission(rbac, "promotions.manage"), promoHandler.UpdateBanner)
	promoAdmin.DELETE("/banners/:id", middleware.RequirePermission(rbac, "promotions.manage"), promoHandler.DeleteBanner)

	// Provides a wallet-debit endpoint called by the Next.js bridge before crediting
	// votes via the legacy Spotlight service. Never touches protected contest files.
	if cfg.FeatureVoteBridgeEnabled && cfg.FeatureWalletEnabled {
		vbHandler := votebridge.NewHandler(walletSvc)
		// mapsAuth() is load-bearing: it validates the bearer token and sets
		// user_id — without it requireUserID() fails closed on every call and
		// PerUserRateLimit (which reads user_id) meters nothing. Same per-user
		// money-path guard as connect paid-vote.
		r.POST("/api/finance/vote-bridge/debit",
			mapsAuth(),
			requireUserID(),
			middleware.PerUserRateLimit(redisClient, "vote-bridge-debit", cfg.ConnectPaidVoteRatePerMin),
			vbHandler.DebitForVotes)
		// Reversal is the compensation half of the debit→credit saga — the
		// Next.js bridge calls it when vote fulfilment fails. A member-JWT
		// route would let any authenticated user refund their own purchase
		// AFTER votes landed (money returned, votes kept). Service-token auth
		// only; the member's user_id travels in the body and the ledger still
		// enforces that the debit leg sits on that user's own wallet.
		// RequireServiceToken fails closed (503) when the token is unset.
		r.POST("/api/finance/vote-bridge/reverse",
			middleware.RequireServiceToken(cfg.LedgerServiceToken),
			vbHandler.ReverseForVotes)
	}

	// Every route under this admin group MUST carry its own RequirePermission —
	// authentication alone would publish admin surfaces (KYC approval, any user's
	// balance/transactions) to every signed-in caller, which is exactly how the
	// crowdfunding admin surface came to be readable by campaign owners. The
	// admin console's KYC screens use the separate, RBAC-gated
	// /api/finance/admin/kyc group registered above (finance.admin.kyc).
	adminFinance := r.Group("/api/finance/admin")
	// RequireAuthContext populates the user_id that requireUserID fail-closes
	// on — omitting it 401s every route even with a valid token.
	adminFinance.Use(mapsAuth())
	adminFinance.Use(requireUserID())
	// GET /kyc/pending, POST /kyc/users/:id/{approve,reject} were removed here —
	// they let an admin set kyc_tier/status with NO automated check behind them
	// (kyc.Handler.{ListPending,Approve,Reject} called kyc.Service directly, no
	// provider call). Identity verification is
	// /api/finance/admin/kyc/{review-queue,cases/:id/approve,...} below
	// (finance.admin.kyc RBAC), which reviews REAL provider check results
	// (Dojah/Smile ID/Youverify via kycverify), not a bare tier number.
	if cfg.FeatureWalletEnabled {
		// Reuses finance.admin.transfers rather than a dedicated finance.admin.wallets
		// permission — both would be granted to exactly the same two roles
		// (super-admin + system-admin; see 20260920000100_rbac_seed_gaps.sql), and no
		// separate finance-ops/compliance role exists yet to justify splitting them.
		adminFinance.GET("/wallets/:user_id/balance", middleware.RequirePermission(rbac, "finance.admin.transfers"), walletHandler.AdminGetBalance)
		adminFinance.GET("/wallets/:user_id/transactions", middleware.RequirePermission(rbac, "finance.admin.transfers"), walletHandler.AdminListTransactions)
	}
	// Read-only reads for the admin user profile; deliberately NOT wallet-flag gated.
	// Raw numbers: Tier 0 limits 0/0 = wallet disabled, Tier 3 limits 0/0 = unlimited.
	adminFinance.GET("/tiers/:user_id", middleware.RequirePermission(rbac, "finance.admin.transfers"), tiers.AdminGetTier(tiersSvc))
	if rewardSvc != nil {
		adminFinance.GET("/referrals/:user_id", middleware.RequirePermission(rbac, "referral.admin.case"), referrals.AdminGetCaseByUser(rewardSvc))
		adminFinance.GET("/referrals/:user_id/referred-by", middleware.RequirePermission(rbac, "referral.admin.case"), referrals.AdminGetReferredBy(rewardSvc))
	}
	// Pure read of existing data (no rewards engine, no write path), so no new flag.
	adminFinance.GET("/referrals/:user_id/code", middleware.RequirePermission(rbac, "referral.admin.case"), referrals.AdminGetCode(referralSvc))

	// Capture the service so we can wire the optional CAC-business gate below once the
	// business registry service exists (registered later in this function). nil when the
	// onboarding feature flag is off / no DB.
	onboardingSvc := onboarding.Register(r, onboarding.Deps{
		DB:       pool,
		Supabase: supabase,
		RBAC:     rbac,
		Enabled:  cfg.FeatureOnboardingEnabled,
	})

	// Gated by FEATURE_BUSINESS_REGISTRY_ENABLED (no flag, no registration path).
	// The CAC provider is abstracted behind cac.BusinessRegistryProvider: the real
	// HTTP adapter when a CAC credential (CAC_API_KEY, or CAC_VAS_API_KEY to override)
	// is configured — the base URL then defaults to the documented host per
	// environment unless CAC_VAS_BASE_URL pins it; else a
	// deterministic sandbox in NON-production only — in production missing creds
	// select the fail-closed disabledProvider (every call → 503), because the
	// sandbox fabricates terminal 'verified' rows that satisfy the merchant-upgrade
	// gate (w9 prod probe: any user could self-mint a verified CAC identity).
	// Member routes are auth'd via the finance
	// group's requireUserID; the CAC registration FEE is a real idempotent, tier-checked
	// wallet debit (walletSvc.Debit) → paymax_revenue. Admin review routes are RBAC-
	// gated (business.registry.review). The returned service exposes HasVerifiedBusiness
	// — the merchant-upgrade gate onboarding calls before granting a merchant role that
	// requires a verified CAC identity (see note below).
	if cfg.FeatureBusinessRegistryEnabled && pool != nil {
		cacProvider := cac.New(cac.Config{
			BaseURL:        cfg.CACVASBaseURL,
			APIKey:         cfg.CACVASApiKey,
			ConsumerSecret: cfg.CACVASConsumerSecret,
			AllowSandbox:   !cfg.IsProd(),
		})
		if cacProvider.Name() == cac.ProviderNameDisabled {
			log.Println("[business] WARN: CAC VAS credentials absent in production — registry provider DISABLED; /api/finance/business/{verify,name/reserve,register} return 503 until CAC_API_KEY (or CAC_VAS_API_KEY) is set")
		}
		businessAdmin := r.Group("/api/business/admin")
		businessAdmin.Use(middleware.RequireAuthContext(supabase, rbac))
		businessAdmin.Use(requireUserID())
		businessSvc := business.Register(finance, businessAdmin, business.RouteDeps{
			Pool:     pool,
			Ledger:   ledgerSvc,
			Wallet:   walletSvc,
			Tiers:    tiersSvc,
			Provider: cacProvider,
			Payment:  paymentProvider, // Paystack gateway for the fee (wallet-or-gateway choice)
			RBAC:     rbac,
			// Defense-in-depth: in production a row verified by the sandbox
			// (verification_source='cac-sandbox') — e.g. one persisted before this
			// fail-closed change — must NOT satisfy HasVerifiedBusiness.
			AllowSandboxVerified: !cfg.IsProd(),
		})
		// MERCHANT-UPGRADE GATE: businessSvc.HasVerifiedBusiness(ctx, userID) reports
		// whether a user holds a verified/registered CAC identity. Onboarding should
		// call it in onboarding.Service.Approve BEFORE granting a merchant role for any
		// merchant type that requires CAC (e.g. Marketplace Seller). It is exposed here
		// rather than force-wired into Approve because not every merchant type needs CAC
		// (a doctor does not), so forcing it globally would regress existing flows. The
		// clean integration is the onb_merchant_type.requires_business flag consulted in
		// Submit + Approve. Wire the gate here now that the business service exists. Only a
		// non-nil *business.Service is injected (avoids the typed-nil-interface trap where a
		// nil pointer stored in a non-nil interface would defeat the nil-gate check).
		if onboardingSvc != nil && businessSvc != nil {
			onboardingSvc.SetBusinessGate(businessSvc)
			log.Println("[onboarding] CAC business gate enabled for merchant types with requires_business")
		}
	}

	// Mounted on /api/v1/doctor (the mobile client base) with the Supabase-JWT
	// auth middleware. Money path (POST /payouts) posts a balanced double-entry
	// via the shared ledger, enforces tier limits fail-closed, and is idempotent.
	if cfg.FeatureDoctorEnabled {
		// Wave 6: realtime layer. The RTC Issuer signs short-lived VideoSDK
		// join tokens server-side (creds never leave the process); an unconfigured
		// provider yields an empty token + a "not configured" flag, never a fake one.
		// One shared WS Hub fans push events to a doctor's connected devices.
		rtcIssuer := rtc.NewIssuer(rtc.Config{
			VideoSDKAPIKey: cfg.VideoSDKAPIKey,
			VideoSDKSecret: cfg.VideoSDKSecret,
		})
		doctorHub := platformWS.New(wsOriginAllowed)

		doctorSvc := doctor.NewService(pool, ledgerSvc, tiersSvc, redisClient).WithRealtime(rtcIssuer, doctorHub)

		// Wire the Paystack disbursement provider for real-time bank account
		// verification on CreateBankAccount (soft-fail if provider unavailable).
		// Doctors get no name matching, so they stay on the provider that pays them.
		if paystackDisb != nil {
			doctorSvc = doctorSvc.WithDisbursementProvider(paystackDisb)
		}

		// Central Commission & Profit registry: record realized Spotlight profit at the
		// consult settlement point (EndAppointment). Nil ledger ⇒ earning-row only (no
		// double-post; the doctor module already withholds its own per-consult commission).
		// Reuses the shared commissionRecorderAdapter (marketplace_routes.go). Gated on the
		// feature flag — when off the recorder stays nil and recording is a no-op.
		if cfg.FeatureCommissionEnabled {
			doctorSvc.SetCommissionRecorder(commissionRecorderAdapter{svc: withReferralSplit(commission.NewService(commission.NewRepository(pool), nil), pool, cfg)})
		}
		// Backend-owned presigned R2 uploads (photo / documents / licence / chat
		// attachments / dispute evidence); unconfigured creds → presign 503s.
		doctorPresigner := r2.New(r2.Config{
			AccountEndpoint: cfg.R2AccountEndpoint,
			Bucket:          cfg.R2Bucket,
			AccessKeyID:     cfg.R2AccessKeyID,
			SecretAccessKey: cfg.R2SecretAccessKey,
			Region:          cfg.R2Region,
		})
		doctorHandler := doctor.NewHandler(doctorSvc).WithHub(doctorHub).
			WithPresigner(doctorPresigner, cfg.R2Bucket)

		// Wave 5: AI-assist. The LLM client is server-side only (key from config);
		// an empty key disables AI (endpoints return a "not configured" envelope).
		llmClient := llm.NewAnthropicClient(cfg.AnthropicAPIKey)
		doctorAIHandler := doctor.NewAIHandler(doctorHandler,
			doctor.NewAIService(doctorSvc, llmClient).
				WithRateLimits(cfg.DoctorAIRatePerMin, cfg.DoctorAIRatePerDay))

		docGroup := r.Group("/api/v1/doctor")
		docGroup.Use(middleware.RequireAuthContext(supabase, rbac))

		// Reads
		docGroup.GET("/profile", doctorHandler.GetProfile)
		docGroup.GET("/verification", doctorHandler.GetVerification)
		docGroup.GET("/availability", doctorHandler.GetAvailability)
		docGroup.GET("/appointments", doctorHandler.ListAppointments)
		docGroup.GET("/appointments/:appointmentId", doctorHandler.GetAppointment)
		docGroup.GET("/appointments/:appointmentId/notes", doctorHandler.ListNotes)
		docGroup.GET("/patients/:patientId", doctorHandler.GetPatient)
		docGroup.GET("/prescriptions", doctorHandler.ListPrescriptions)
		docGroup.GET("/prescriptions/:id", doctorHandler.GetPrescription)
		docGroup.GET("/lab-orders", doctorHandler.ListLabOrders)
		docGroup.GET("/lab-orders/:orderId/result", doctorHandler.GetLabResult)
		docGroup.GET("/earnings", doctorHandler.GetEarnings)
		docGroup.GET("/notifications", doctorHandler.ListNotifications)
		docGroup.GET("/settings", doctorHandler.GetSettings)

		// Mutations (require Idempotency-Key where money/clinical records are written)
		docGroup.POST("/verification", doctorHandler.SubmitVerification)
		docGroup.PUT("/availability", doctorHandler.UpdateAvailability)
		docGroup.POST("/appointments/:appointmentId/status", doctorHandler.UpdateAppointmentStatus)
		docGroup.POST("/appointments/:appointmentId/notes", doctorHandler.SaveNote)
		docGroup.POST("/prescriptions", doctorHandler.CreatePrescription)
		docGroup.POST("/lab-orders", doctorHandler.CreateLabOrder)
		// LAB-007: the result-intake writer these reads were built for.
		docGroup.POST("/lab-orders/:orderId/result", doctorHandler.RecordLabResult)
		docGroup.POST("/lab-results/:resultId/review", doctorHandler.ReviewLabResult)
		docGroup.PUT("/settings", doctorHandler.UpdateSettings)
		docGroup.POST("/notifications/:id/read", doctorHandler.MarkNotificationRead)

		// Money path
		docGroup.POST("/payouts", doctorHandler.RequestPayout)

		// Onboarding
		docGroup.GET("/onboarding/consents", doctorHandler.ListConsents)
		docGroup.POST("/onboarding/consents", doctorHandler.AcceptConsent)
		docGroup.GET("/onboarding/permissions", doctorHandler.ListPermissions)
		docGroup.POST("/onboarding/permissions", doctorHandler.RecordPermission)
		docGroup.GET("/onboarding/merchant-upgrade", doctorHandler.GetMerchantUpgrade)
		docGroup.POST("/onboarding/merchant-upgrade", doctorHandler.RequestMerchantUpgrade)
		docGroup.POST("/onboarding/provider-type", doctorHandler.SetProviderType)

		// Profile builder + licence
		docGroup.GET("/profile/draft", doctorHandler.GetProfileDraft)
		docGroup.PUT("/profile/draft", doctorHandler.SaveProfileDraft)
		docGroup.GET("/profile/documents", doctorHandler.ListProfileDocuments)
		docGroup.POST("/profile/publish", doctorHandler.PublishProfile)
		docGroup.GET("/licence/expiry-warning", doctorHandler.GetLicenceExpiry)
		docGroup.POST("/licence/renew", doctorHandler.RenewLicence)

		docGroup.GET("/notifications/groups", doctorHandler.ListNotificationGroups)
		docGroup.GET("/notifications/preferences", doctorHandler.ListNotificationPreferences)
		docGroup.PUT("/notifications/preferences", doctorHandler.UpdateNotificationPreference)
		docGroup.POST("/notifications/read-all", doctorHandler.MarkAllNotificationsRead)

		docGroup.GET("/support/tickets", doctorHandler.ListSupportTickets)
		docGroup.POST("/support/tickets", doctorHandler.CreateSupportTicket)
		docGroup.GET("/disputes", doctorHandler.ListSupportDisputes)
		docGroup.POST("/disputes", doctorHandler.CreateSupportDispute)
		docGroup.GET("/disputes/:id", doctorHandler.GetSupportDispute)
		docGroup.POST("/disputes/:id/evidence", doctorHandler.AddDisputeEvidence)
		docGroup.GET("/support/:threadId/messages", doctorHandler.ListSupportMessages)
		docGroup.POST("/support/:threadId/messages", doctorHandler.SendSupportMessage)

		// Compliance (audit / training / safety / privacy)
		docGroup.GET("/audit-trail", doctorHandler.ListAuditTrail)
		docGroup.GET("/training", doctorHandler.ListTraining)
		docGroup.POST("/training/:moduleId/complete", doctorHandler.CompleteTraining)
		docGroup.GET("/safety-issues", doctorHandler.ListSafetyIssues)
		docGroup.POST("/safety-issues", doctorHandler.ReportSafetyIssue)
		docGroup.GET("/privacy", doctorHandler.GetPrivacySettings)
		docGroup.PUT("/privacy", doctorHandler.UpdatePrivacySettings)

		// Security / devices / preferences
		docGroup.GET("/security", doctorHandler.GetSecurity)
		docGroup.PUT("/security/biometric", doctorHandler.SetSecurityFlags)
		docGroup.PUT("/security/2fa", doctorHandler.SetSecurityFlags)
		docGroup.GET("/security/devices", doctorHandler.ListDevices)
		docGroup.DELETE("/security/devices/:deviceId", doctorHandler.RevokeDevice)
		docGroup.GET("/preferences", doctorHandler.GetAppPreferences)
		docGroup.PUT("/preferences", doctorHandler.UpdateAppPreferences)

		// Reputation / quality / reviews
		docGroup.GET("/quality/score", doctorHandler.GetQualityScore)
		docGroup.GET("/quality/ranking", doctorHandler.GetRanking)
		docGroup.GET("/quality/recommendations", doctorHandler.GetImprovements)
		docGroup.GET("/feedback", doctorHandler.ListConsultationFeedback)
		docGroup.GET("/reviews/disputes", doctorHandler.ListReviewDisputes)
		docGroup.POST("/reviews/:reviewId/dispute", doctorHandler.DisputeReview)
		docGroup.POST("/reviews/:reviewId/report", doctorHandler.ReportReview)
		docGroup.POST("/reviews/:reviewId/removal-request", doctorHandler.ReportReview)

		docGroup.GET("/pharmacy/fulfilments", doctorHandler.ListPharmacyFulfilments)
		docGroup.GET("/pharmacy/fulfilments/:id", doctorHandler.GetPharmacyFulfilment)
		docGroup.GET("/pharmacy/fulfilments/:id/delivery", doctorHandler.GetFulfilmentDelivery)
		docGroup.POST("/pharmacy/fulfilments/:id/substitute", doctorHandler.ReviewSubstitute)
		docGroup.GET("/drug-deliveries", doctorHandler.ListDrugDeliveries)
		docGroup.GET("/refills", doctorHandler.ListRefillRequests)
		docGroup.GET("/refills/:id", doctorHandler.GetRefillRequest)
		docGroup.POST("/refills/:id/review", doctorHandler.ReviewRefill)
		docGroup.GET("/pharmacies", doctorHandler.ListPharmacies)
		docGroup.GET("/pharmacies/preferred", doctorHandler.GetPreferredPharmacy)
		docGroup.GET("/pharmacies/:pharmacyId/stock", doctorHandler.GetPharmacyStock)
		docGroup.POST("/pharmacies/:pharmacyId/report", doctorHandler.ReportPharmacy)
		docGroup.GET("/pharmacy/:fulfilmentId/messages", doctorHandler.ListPharmacyMessages)
		docGroup.POST("/pharmacy/:fulfilmentId/messages", doctorHandler.SendPharmacyMessage)
		docGroup.POST("/pharmacy/:fulfilmentId/received", doctorHandler.ConfirmFulfilmentReceived)
		docGroup.GET("/delivery-alerts", doctorHandler.ListDeliveryAlerts)

		docGroup.GET("/lab-catalogue", doctorHandler.ListLabCatalogue)
		docGroup.GET("/lab-packages", doctorHandler.ListLabPackages)
		docGroup.GET("/lab-providers", doctorHandler.ListLabProviders)
		docGroup.GET("/lab-orders/:orderId/rich", doctorHandler.GetLabOrderRich)
		docGroup.POST("/lab-orders/:orderId/share", doctorHandler.ShareLabOrder)
		docGroup.POST("/lab-orders/:orderId/cancel", doctorHandler.CancelLabOrder)
		docGroup.GET("/lab-results/inbox", doctorHandler.ListLabResultInbox)
		docGroup.GET("/lab-results/:resultId/rich", doctorHandler.GetLabResultRich)
		docGroup.GET("/lab-results/:resultId/comparisons", doctorHandler.ListLabValueComparisons)
		docGroup.PUT("/lab-results/:resultId/interpretation", doctorHandler.AddLabInterpretation)
		docGroup.POST("/lab-results/:resultId/share-explanation", doctorHandler.ShareLabExplanation)
		docGroup.POST("/lab-results/:resultId/report", doctorHandler.ReportSuspiciousResult)

		docGroup.GET("/specialists", doctorHandler.ListSpecialists)
		docGroup.GET("/referrals", doctorHandler.ListReferrals)
		docGroup.POST("/referrals", doctorHandler.CreateReferral)
		docGroup.GET("/referrals/incoming", doctorHandler.ListIncomingReferrals)
		docGroup.GET("/referrals/incoming/:id", doctorHandler.GetIncomingReferral)
		docGroup.POST("/referrals/incoming/:id/accept", doctorHandler.AcceptIncomingReferral)
		docGroup.POST("/referrals/incoming/:id/reject", doctorHandler.RejectIncomingReferral)
		docGroup.GET("/referrals/:id", doctorHandler.GetReferral)
		docGroup.GET("/opinions", doctorHandler.ListOpinionRequests)
		docGroup.POST("/opinions", doctorHandler.CreateOpinionRequest)
		docGroup.GET("/opinions/:id", doctorHandler.GetOpinionRequest)
		docGroup.GET("/care-team/:threadId", doctorHandler.ListCareTeamMessages)
		docGroup.POST("/care-team/:threadId/messages", doctorHandler.SendCareTeamMessage)
		docGroup.GET("/case-summaries/:caseRef", doctorHandler.GetSharedCaseSummary)

		docGroup.GET("/follow-ups", doctorHandler.ListFollowUps)
		docGroup.POST("/follow-ups", doctorHandler.CreateFollowUp)
		docGroup.GET("/follow-ups/:id", doctorHandler.GetFollowUp)
		docGroup.POST("/follow-ups/:id/review", doctorHandler.ReviewFollowUp)
		docGroup.POST("/follow-ups/:id/reminder", doctorHandler.SetFollowUpReminder)
		docGroup.POST("/follow-ups/:id/complete", doctorHandler.CompleteFollowUp)
		docGroup.GET("/patients/:patientId/follow-up-eligibility", doctorHandler.GetFollowUpEligibility)
		docGroup.GET("/care-plans", doctorHandler.ListCarePlans)
		docGroup.POST("/care-plans", doctorHandler.SaveCarePlan)
		docGroup.GET("/care-plans/:id", doctorHandler.GetCarePlan)
		docGroup.GET("/chronic-monitoring", doctorHandler.ListChronicMonitoring)
		docGroup.POST("/chronic-monitoring", doctorHandler.SaveChronicMonitoring)
		docGroup.GET("/adherence-checks", doctorHandler.ListAdherenceChecks)
		docGroup.POST("/adherence-checks", doctorHandler.RecordAdherenceCheck)

		docGroup.GET("/hmo/coverage/:patientId", doctorHandler.GetHMOCoverage)
		docGroup.GET("/hmo/pre-auth", doctorHandler.ListPreAuthRequests)
		docGroup.POST("/hmo/pre-auth", doctorHandler.RequestPreAuth)
		docGroup.GET("/hmo/pre-auth/:id", doctorHandler.GetPreAuthRequest)
		docGroup.GET("/hmo/covered-services", doctorHandler.ListCoveredServices)
		docGroup.GET("/hmo/claims", doctorHandler.ListHMOClaims)
		docGroup.GET("/hmo/claims/:id", doctorHandler.GetHMOClaim)
		docGroup.GET("/hmo/support/:threadId", doctorHandler.ListHMOSupportThread)
		docGroup.POST("/hmo/support/:threadId/messages", doctorHandler.SendHMOSupportMessage)
		docGroup.GET("/hmo/fraud-warnings", doctorHandler.ListFraudWarnings)
		docGroup.POST("/hmo/fraud-warnings/:warningId/ack", doctorHandler.AckFraudWarning)

		docGroup.GET("/records/dashboard", doctorHandler.GetRecordsDashboard)
		docGroup.GET("/records/shares", doctorHandler.ListRecordShares)
		docGroup.GET("/records/:patientId/index", doctorHandler.GetPatientRecordIndex)
		docGroup.GET("/records/:patientId/restrictions", doctorHandler.ListRecordRestrictions)
		docGroup.GET("/records/:patientId/restricted-warnings", doctorHandler.ListRestrictedWarnings)
		docGroup.POST("/records/:patientId/export", doctorHandler.ExportRecord)
		docGroup.POST("/records/:patientId/share", doctorHandler.ShareRecord)
		docGroup.POST("/records/:patientId/access-request", doctorHandler.RequestRecordAccess)

		// VET CONSULT
		docGroup.GET("/vet/dashboard", doctorHandler.GetVetDashboard)
		docGroup.POST("/vet/mode", doctorHandler.ToggleVetMode)
		docGroup.GET("/vet/appointments", doctorHandler.ListVetAppointments)
		docGroup.GET("/vet/owner-requests", doctorHandler.ListPetOwnerRequests)
		docGroup.POST("/vet/requests/:requestId/respond", doctorHandler.RespondToOwnerRequest)
		docGroup.GET("/vet/specialists", doctorHandler.ListVetSpecialists)
		docGroup.POST("/vet/soap-notes", doctorHandler.SaveVetSoapNote)
		docGroup.POST("/vet/referrals", doctorHandler.CreateVetReferral)
		docGroup.GET("/vet/consults/history", doctorHandler.ListVetConsultHistory)
		docGroup.GET("/vet/consults/:consultId/summary", doctorHandler.GetVetConsultSummary)
		docGroup.GET("/vet/pharmacies", doctorHandler.ListPetPharmacies)

		// PET PROFILE (per-pet reads use the :petId param consistently)
		docGroup.GET("/vet/pets/:petId", doctorHandler.GetPet)
		docGroup.GET("/vet/pets/:petId/chat", doctorHandler.GetPetChatThread)
		docGroup.GET("/vet/pets/:petId/call", doctorHandler.GetPetCallSession)
		docGroup.GET("/vet/pets/:petId/soap-note", doctorHandler.GetPetSoapNote)
		docGroup.GET("/vet/pets/:petId/emergency-warnings", doctorHandler.ListPetEmergencyWarnings)
		docGroup.GET("/vet/pets/:petId/referrals", doctorHandler.ListPetReferrals)
		docGroup.GET("/vet/pets/:petId/recommendations", doctorHandler.ListPetRecommendationsForPet)
		docGroup.GET("/vet/pets/:petId/prescription", doctorHandler.GetPetPrescriptionForPet)
		docGroup.GET("/vet/pets/:petId/health-record", doctorHandler.GetPetHealthRecord)
		docGroup.GET("/vet/pets/:petId/growth", doctorHandler.GetPetGrowth)
		docGroup.POST("/vet/pets/:petId/growth", doctorHandler.RecordPetGrowth)
		docGroup.GET("/vet/pets/:petId/vaccination-recommendations", doctorHandler.ListPetVaccinationRecommendations)
		docGroup.GET("/vet/pets/:petId/vaccination-reminders", doctorHandler.ListPetVaccinationReminders)
		docGroup.GET("/vet/pets/:petId/chronic-monitoring", doctorHandler.ListPetChronicMonitoring)
		docGroup.POST("/vet/pets/:petId/chronic-monitoring", doctorHandler.SavePetChronicMonitoring)

		// PET E-PRESCRIPTION
		docGroup.POST("/vet/prescriptions", doctorHandler.CreatePetPrescription)
		docGroup.GET("/vet/prescriptions/:prescriptionId/issued", doctorHandler.GetIssuedPetPrescription)
		docGroup.POST("/vet/prescriptions/:prescriptionId/issue", doctorHandler.IssuePetPrescription)
		docGroup.POST("/vet/prescriptions/:prescriptionId/send", doctorHandler.SendPetPrescription)
		docGroup.GET("/vet/refills", doctorHandler.ListPetRefills)
		docGroup.POST("/vet/refills", doctorHandler.RequestPetRefill)
		docGroup.POST("/vet/refills/:refillId/review", doctorHandler.ReviewPetRefill)

		// PET LABS
		docGroup.GET("/vet/lab-orders", doctorHandler.ListPetLabOrders)
		docGroup.POST("/vet/lab-orders", doctorHandler.CreatePetLabOrder)
		// LAB-007 (vet plane): pet result intake.
		docGroup.POST("/vet/lab-orders/:orderId/result", doctorHandler.RecordPetLabResult)
		docGroup.GET("/vet/lab-orders/:orderId/result", doctorHandler.GetPetLabResultForOrder)
		docGroup.GET("/vet/lab-catalogue", doctorHandler.ListPetLabCatalogue)
		docGroup.GET("/vet/lab-results/inbox", doctorHandler.ListPetLabResultInbox)
		docGroup.POST("/vet/lab-results/:resultId/review", doctorHandler.ReviewPetLabResult)
		docGroup.POST("/vet/lab-results/:resultId/interpretation", doctorHandler.AddPetLabInterpretation)
		docGroup.POST("/vet/vaccination-reminders", doctorHandler.SetPetVaccinationReminder)

		// PET STORE
		docGroup.GET("/vet/products", doctorHandler.ListPetProducts)
		docGroup.GET("/vet/products/:productId", doctorHandler.GetPetProduct)
		docGroup.POST("/vet/recommendations", doctorHandler.RecommendPetProducts)
		docGroup.GET("/vet/recommendations", doctorHandler.ListPetRecommendations)
		docGroup.POST("/vet/recommendations/:recommendationId/share", doctorHandler.SharePetRecommendation)
		docGroup.GET("/vet/product-fulfilments", doctorHandler.ListPetFulfilments)
		docGroup.GET("/vet/product-fulfilments/:id", doctorHandler.GetPetFulfilment)

		// ── Wave 4: CHAT (persistence; realtime WS push is OUT OF SCOPE — TODO) ──
		docGroup.GET("/chat/threads", doctorHandler.ListChatThreads)
		docGroup.GET("/chat/:threadId/messages", doctorHandler.ListChatMessages)
		docGroup.POST("/chat/:threadId/messages", doctorHandler.SendChatMessage)

		docGroup.GET("/calls/:appointmentId", doctorHandler.GetCallSession)
		docGroup.POST("/calls/:appointmentId/join", doctorHandler.StartCallSession)
		docGroup.POST("/calls/:appointmentId/leave", doctorHandler.EndCallSession)
		// Wave 6: fresh short-lived RTC token refresh (time-bound; no idempotency).
		docGroup.POST("/calls/:appointmentId/token", doctorHandler.IssueCallToken)

		docGroup.GET("/ws", doctorHandler.ServeWS)

		docGroup.GET("/schedule/blocked-dates", doctorHandler.ListBlockedDates)
		docGroup.POST("/schedule/blocked-dates", doctorHandler.CreateBlockedDate)
		docGroup.GET("/schedule/vacation", doctorHandler.GetVacation)
		docGroup.PUT("/schedule/vacation", doctorHandler.SetVacation)
		docGroup.GET("/schedule/recurring", doctorHandler.ListRecurringRules)
		docGroup.PUT("/schedule/recurring", doctorHandler.SaveRecurringRule)
		docGroup.GET("/schedule/reminders", doctorHandler.ListReminders)
		docGroup.PUT("/schedule/reminders", doctorHandler.SaveReminderSettings)
		docGroup.PUT("/schedule/timezone", doctorHandler.SetTimezone)

		docGroup.GET("/queue", doctorHandler.ListConsultQueue)
		docGroup.GET("/appointment-requests", doctorHandler.ListAppointmentRequests)
		docGroup.GET("/appointment-requests/:id", doctorHandler.GetAppointmentRequest)
		docGroup.POST("/appointments/:appointmentId/accept", doctorHandler.AcceptAppointment)
		docGroup.POST("/appointments/:appointmentId/reject", doctorHandler.RejectAppointment)
		docGroup.POST("/appointments/:appointmentId/request-reschedule", doctorHandler.RescheduleAppointment)
		docGroup.POST("/appointments/:appointmentId/reschedule", doctorHandler.RescheduleAppointment)

		docGroup.POST("/hmo/claims", doctorHandler.SubmitHMOClaim)
		// Route param is :id to match the existing GET /hmo/claims/:id (gin forbids two
		// different param names at the same position); OpenAPI spells this {claimId}.
		docGroup.POST("/hmo/claims/:id/dispute", doctorHandler.DisputeHMOClaim)

		docGroup.GET("/clinics", doctorHandler.GetClinicPortfolio)
		docGroup.POST("/clinics/active", doctorHandler.SetActiveClinic)
		docGroup.PATCH("/clinics/:clinicId/schedule", doctorHandler.UpdateClinicSchedule)

		docGroup.POST("/ai/note-summary", doctorAIHandler.GenerateNoteSummary)
		docGroup.POST("/ai/note-summary/accept", doctorAIHandler.AcceptNoteSummary)
		docGroup.POST("/ai/rx-safety", doctorAIHandler.CheckPrescriptionSafety)
		docGroup.POST("/ai/lab-explanation", doctorAIHandler.ExplainLabResult)

		// These complete coverage of contracts/doctor.openapi.yaml. Param names are
		// kept CONSISTENT with the existing wildcard tree to avoid gin "conflicting
		// param" panics: /prescriptions/:id/* (matches existing /prescriptions/:id),
		// /payouts/:id/* (single :id position), /appointments/:appointmentId/*,
		// /calls/:appointmentId/*, /chat/:threadId/*, /patients/:patientId/*.

		// Appointment lifecycle transitions (doctor_appointments).
		docGroup.POST("/appointments/:appointmentId/start", doctorHandler.StartAppointment)
		docGroup.POST("/appointments/:appointmentId/end", doctorHandler.EndAppointment)
		docGroup.POST("/appointments/:appointmentId/cancel", doctorHandler.CancelAppointment)
		docGroup.POST("/appointments/:appointmentId/no-show", doctorHandler.MarkNoShow)

		// Clinical notes (doctor_clinical_notes).
		docGroup.GET("/appointments/:appointmentId/clinical-note", doctorHandler.GetClinicalNote)
		docGroup.PUT("/appointments/:appointmentId/clinical-note", doctorHandler.SaveClinicalNote)
		docGroup.POST("/clinical-notes/:noteId/finalize", doctorHandler.FinalizeClinicalNote)
		docGroup.POST("/clinical-notes/:noteId/share", doctorHandler.ShareClinicalNote)

		// HMO eligibility for an appointment (doctor_hmo_plan_coverage).
		docGroup.GET("/appointments/:appointmentId/hmo-eligibility", doctorHandler.GetHMOEligibility)

		// Prescription lifecycle + pharmacy routing (doctor_prescriptions / _audit).
		// NOTE: :id keeps the same gin tree position as GET /prescriptions/:id above.
		docGroup.GET("/prescriptions/:id/issued", doctorHandler.GetIssuedPrescription)
		docGroup.POST("/prescriptions/:id/issue", doctorHandler.IssuePrescription)
		docGroup.POST("/prescriptions/:id/cancel", doctorHandler.CancelPrescription)
		docGroup.POST("/prescriptions/:id/share", doctorHandler.SharePrescription)
		docGroup.POST("/prescriptions/:id/pharmacy", doctorHandler.AttachPrescriptionPharmacy)
		docGroup.POST("/prescriptions/:id/send-to-pharmacy", doctorHandler.SendPrescriptionToPharmacy)
		docGroup.POST("/prescriptions/:id/refill-consultation", doctorHandler.RequestRefillConsultation)

		// Call session extras (doctor_call_sessions / _disputes / consultation_feedback).
		docGroup.GET("/calls/:appointmentId/pre-check", doctorHandler.GetCallPreCheck)
		docGroup.GET("/calls/:appointmentId/rich", doctorHandler.GetCallRich)
		docGroup.POST("/calls/:appointmentId/dispute", doctorHandler.DisputeCall)
		docGroup.POST("/calls/:appointmentId/feedback", doctorHandler.SubmitCallFeedback)
		docGroup.POST("/calls/:appointmentId/switch-provider", doctorHandler.SwitchCallProvider)

		// Chat extras (doctor_chat_threads / doctor_chat_messages).
		docGroup.GET("/chat/:threadId/presence", doctorHandler.GetChatPresence)
		docGroup.GET("/chat/:threadId/rich-messages", doctorHandler.ListChatRichMessages)
		docGroup.GET("/chat/:threadId/state", doctorHandler.GetChatState)
		docGroup.GET("/chat/:threadId/transcript", doctorHandler.GetChatTranscript)
		docGroup.POST("/chat/:threadId/attachments", doctorHandler.SendChatAttachment)
		docGroup.POST("/chat/:threadId/end", doctorHandler.EndChatThread)
		docGroup.POST("/chat/:threadId/escalate", doctorHandler.EscalateChatThread)
		docGroup.POST("/chat/:threadId/share", doctorHandler.ShareChatThread)
		docGroup.POST("/chat/:threadId/voice", doctorHandler.SendChatVoice)
		docGroup.POST("/chat/messages/:messageId/report", doctorHandler.ReportChatMessage)
		docGroup.PUT("/chat/messages/:messageId/annotations", doctorHandler.AnnotateChatMessage)

		// Emergency (doctor_emergency_cases / doctor_emergency_escalations).
		// Case CRUD is always available; the REAL-WORLD DISPATCH endpoints
		// (ambulance / hospital / emergency-contact notify) are SEPARATELY
		// feature-flagged and default OFF. They MUST route to a vetted emergency-
		// services provider before any real go-live — do NOT enable without that
		// integration + a separate safety review. See DOCTOR_GO_LIVE.md "Emergency
		// dispatch (DEMO-guarded)".
		docGroup.GET("/emergency/cases/:id", doctorHandler.GetEmergencyCase)
		docGroup.POST("/emergency/cases", doctorHandler.CreateEmergencyCase)
		if cfg.FeatureDoctorEmergencyDispatchEnabled {
			docGroup.POST("/emergency/contacts/:patientId/notify", doctorHandler.NotifyEmergencyContact)
			docGroup.POST("/emergency/escalate/ambulance", doctorHandler.EscalateAmbulance)
			docGroup.POST("/emergency/escalate/hospital", doctorHandler.EscalateHospital)
		} else {
			log.Println("[doctor] emergency dispatch routes DISABLED " +
				"(FEATURE_DOCTOR_EMERGENCY_DISPATCH_ENABLED=false) — must route to a " +
				"vetted provider before go-live")
		}

		// AI advisory read-backs (NOT persisted: return a "regenerate" envelope; no LLM call).
		docGroup.GET("/ai/note-summary/:appointmentId", doctorHandler.GetStoredNoteSummary)
		docGroup.GET("/ai/rx-safety/:id", doctorHandler.GetStoredRxSafety)
		docGroup.GET("/ai/lab-explanation/:resultId", doctorHandler.GetStoredLabExplanation)

		// Backend-owned presigned R2 upload URL (profile photo / document / licence /
		// chat attachment / dispute evidence). Client PUTs the binary direct to R2,
		// then records metadata via the existing endpoints. 503 when R2 unconfigured.
		docGroup.POST("/uploads/presign", doctorHandler.PresignUpload)

		// Profile builder extras (doctor_profiles / doctor_bank_accounts / _verification_documents).
		docGroup.POST("/profile/bank-account", doctorHandler.CreateBankAccount)
		docGroup.POST("/profile/bank-account/verify", doctorHandler.VerifyBankAccount)
		docGroup.POST("/profile/documents", doctorHandler.UploadProfileDocument)
		docGroup.POST("/profile/photo", doctorHandler.SetProfilePhoto)
		docGroup.PUT("/profile/tax-info", doctorHandler.UpdateTaxInfo)

		// Nigerian geography for the doctor profile address pickers
		// (affiliations state/city). Proxies Dojah's Wallet Utilities —
		// GET /api/v1/general/states and /states/lgas. Read-only reference
		// data; returns 503 when Dojah is unconfigured so the app can fall
		// back to a static list.
		dojahGeo := dojah.New(cfg.DojahAppID, cfg.DojahSecretKey, cfg.DojahProd)
		docGroup.GET("/geo/states", func(c *gin.Context) {
			states, err := dojahGeo.ListStates(c.Request.Context())
			if err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{keyError: err.Error()})
				return
			}
			c.JSON(http.StatusOK, gin.H{"states": states})
		})
		docGroup.GET("/geo/lgas", func(c *gin.Context) {
			state := c.Query("state")
			if state == "" {
				c.JSON(http.StatusBadRequest, gin.H{keyError: "state query param is required"})
				return
			}
			lgas, err := dojahGeo.ListLgas(c.Request.Context(), state)
			if err != nil {
				c.JSON(http.StatusServiceUnavailable, gin.H{keyError: err.Error()})
				return
			}
			c.JSON(http.StatusOK, gin.H{"lgas": lgas})
		})

		// Payouts reads + account + dispute (doctor_payouts / _bank_accounts / settlement_disputes).
		// :id keeps a single gin wildcard tree position under /payouts.
		docGroup.GET("/payouts", doctorHandler.ListPayouts)
		docGroup.GET("/payouts/:id", doctorHandler.GetPayout)
		docGroup.GET("/payout-report", doctorHandler.GetPayoutReport)
		docGroup.PUT("/payout-account", doctorHandler.UpdatePayoutAccount)
		docGroup.POST("/payouts/:id/dispute", doctorHandler.DisputePayout)

		// Data privacy (doctor_data_privacy_settings).
		docGroup.POST("/privacy/export", doctorHandler.RequestPrivacyExport)
		docGroup.POST("/privacy/delete", doctorHandler.RequestPrivacyDelete)

		// Security password change request (audit-only; Supabase Auth owns credentials).
		docGroup.POST("/security/password", doctorHandler.ChangePassword)

		// Compliance + policy acknowledgement (doctor_compliance_audit / mandatory_training).
		docGroup.GET("/compliance", doctorHandler.GetCompliance)
		docGroup.POST("/compliance/policies/:policyKey/ack", doctorHandler.AckPolicy)

		// Onboarding legal + reputation + patient hubs.
		docGroup.GET("/onboarding/legal", doctorHandler.GetLegalOnboarding)
		docGroup.GET("/reputation", doctorHandler.GetReputation)
		docGroup.GET("/patients/:patientId/full-profile", doctorHandler.GetPatientFullProfile)
		docGroup.GET("/patients/:patientId/record-hub", doctorHandler.GetPatientRecordHub)

		// Misc account actions.
		docGroup.PUT("/presence", doctorHandler.SetPresence)
		docGroup.POST("/auth/logout", doctorHandler.Logout)
		docGroup.POST("/announcements/:announcementId/dismiss", doctorHandler.DismissAnnouncement)
		docGroup.POST("/support/technical", doctorHandler.CreateTechnicalSupport)
		docGroup.PUT("/schedule/emergency", doctorHandler.SetEmergencySchedule)

		// Vet profile lifecycle (doctor_vet_profiles).
		docGroup.POST("/vet/licence/renew", doctorHandler.RenewVetLicence)
		docGroup.POST("/vet/verification", doctorHandler.SubmitVetVerification)
		docGroup.POST("/vet/profile/publish", doctorHandler.PublishVetProfile)
		docGroup.PUT("/vet/profile/draft", doctorHandler.SaveVetProfileDraft)

		// Read-only endpoints that were specified in contracts/doctor.openapi.yaml
		// but never wired. All are scoped to the authenticated doctor. The money
		// reads (wallet/balance, earnings/*) are LEDGER-PROJECTED — they read no
		// stored balance and post no ledger entries. Static segments (disputes,
		// faqs, …) coexist with sibling :param routes (gin v1.10 static-wins),
		// exactly like /pharmacies/preferred vs /pharmacies/:pharmacyId/stock.

		// Dashboard / account / app status (derived; no new tables).
		docGroup.GET("/dashboard", doctorHandler.GetDashboard)
		docGroup.GET("/account/status", doctorHandler.GetAccountStatus)
		docGroup.GET("/account/review-notice", doctorHandler.GetReviewNotice)
		docGroup.GET("/app-status", doctorHandler.GetAppStatus)
		docGroup.GET("/announcements/latest", doctorHandler.GetLatestAnnouncement)
		docGroup.GET("/verification/decision", doctorHandler.GetVerificationDecision)

		// Money reads — wallet balance + earnings projections (ledger-projected).
		docGroup.GET("/wallet/balance", doctorHandler.GetWalletBalance)
		docGroup.GET("/earnings/breakdown", doctorHandler.GetEarningsBreakdown)
		docGroup.GET("/earnings/commission", doctorHandler.GetCommissionBreakdown)
		docGroup.GET("/earnings/tax-vat", doctorHandler.GetTaxVatReport)
		docGroup.GET("/invoices", doctorHandler.ListInvoices)
		docGroup.GET("/payouts/disputes", doctorHandler.ListSettlementDisputes)

		// Schedule + quality analytics (composed from existing sub-reads).
		docGroup.GET("/schedule", doctorHandler.GetScheduleSettings)
		docGroup.GET("/analytics/quality", doctorHandler.GetQualityAnalytics)

		// Calls + emergency reads.
		docGroup.GET("/calls/disputes", doctorHandler.ListCallDisputes)
		docGroup.GET("/emergency/cases", doctorHandler.ListEmergencyCases)
		docGroup.GET("/emergency/escalations", doctorHandler.ListEmergencyEscalations)
		docGroup.GET("/emergency/facilities", doctorHandler.ListEmergencyFacilities)
		docGroup.GET("/red-flag-alerts", doctorHandler.ListRedFlagAlerts)

		// Support content + onboarding slides (static catalogues).
		docGroup.GET("/support/faqs", doctorHandler.GetSupportFAQs)
		docGroup.GET("/support/help-articles", doctorHandler.GetHelpArticles)
		docGroup.GET("/onboarding/slides", doctorHandler.GetOnboardingSlides)

		// Vet reads.
		docGroup.GET("/vet/licence", doctorHandler.GetVetLicence)
		docGroup.GET("/vet/verification", doctorHandler.GetVetVerification)
		docGroup.GET("/vet/profile/draft", doctorHandler.GetVetProfileDraft)
		docGroup.GET("/vet/profile/documents", doctorHandler.ListVetProfileDocuments)

		// Assisted (Mode-B) MDCN verification review console — augments the existing
		// doctor_verifications flow with an ops decision layer, identity cross-check,
		// access-logged signed-URL docs, idempotent capability grant, and HL-2
		// licence-expiry auto-suspend. Admin: /api/health/doctor/admin/verification/*.
		RegisterDoctorMDCNVerification(r, pool, supabase, rbac, doctorPresigner)

		log.Println("[finance] doctor module routes registered at /api/v1/doctor")
	}

	// Reuses platform auth + the main wallet ledger (which funds the logically
	// separate investment-cash ledger). Mock broker + market-data adapters ship
	// first; real adapters slot in behind the same interfaces later.
	// Real price-alert delivery via the notifications queue (asynq). Falls back
	// to the module's LogNotifier when Redis/asynq is unavailable.
	var investNotifier invest.Notifier
	if cfg.RedisURL != "" {
		if aClient, qerr := queue.NewClient(cfg.RedisURL); qerr == nil {
			notifSvc := notifications.NewService(aClient)
			investNotifier = invest.NotifierFunc(func(ctx context.Context, userID, symbol, message string) error {
				return notifSvc.Send(ctx, notifications.Notification{
					UserID:   userID,
					Event:    notifications.EventOrderStatusUpdate,
					Title:    "Price alert: " + symbol,
					Body:     message,
					Channels: []notifications.Channel{notifications.ChannelPush, notifications.ChannelInApp},
				})
			})
		}
	}

	// Real provider adapters when configured; nil → deterministic mock.
	var investBroker invest.BrokerAdapter
	var investMarket invest.MarketDataAdapter
	if cfg.InvestMarketDataBaseURL != "" {
		investMarket = invest.NewHTTPMarketData(invest.HTTPMarketDataConfig{
			BaseURL: cfg.InvestMarketDataBaseURL, APIKey: cfg.InvestMarketDataAPIKey,
		})
	}
	if cfg.InvestBrokerBaseURL != "" {
		investBroker = invest.NewHTTPBroker(invest.HTTPBrokerConfig{
			BaseURL: cfg.InvestBrokerBaseURL, APIKey: cfg.InvestBrokerAPIKey,
			WebhookSecret: cfg.InvestBrokerWebhookSecret,
		})
	}

	investSvc := invest.Register(r, invest.Deps{
		DB:           pool,
		Supabase:     supabase,
		RBAC:         rbac,
		MainLedger:   ledgerSvc,
		Redis:        redisClient,
		Notifier:     investNotifier,
		Broker:       investBroker,
		Market:       investMarket,
		PINDevBypass: cfg.FeatureInvestPINDevBypass,
		Enabled:      cfg.FeatureInvestEnabled,
	})
	// Background workers: T+N settlement processor + price-alert evaluator,
	// Redlock-guarded so only one instance runs each per tick.
	if investSvc != nil {
		invest.StartSettlementWorker(ctx, investSvc, redisClient, time.Minute)
		invest.StartAlertWorker(ctx, investSvc, redisClient, 2*time.Minute)
	}

	// Mounted under /api/v1/crypto + /api/v1/admin/crypto so the frontend-web
	// proxy (app/api/v1/crypto/[...path]) resolves. Gated by FEATURE_CRYPTO_ENABLED.
	if cfg.FeatureCryptoEnabled {
		cryptoV1 := r.Group("/api/v1")
		cryptoMember := cryptoV1.Group("/crypto")
		cryptoMember.Use(mapsAuth())
		cryptoAdmin := cryptoV1.Group("/admin/crypto")
		cryptoAdmin.Use(mapsAuth())
		// Real price + on-chain withdrawal provider (Quidax) selectable via CRYPTO_PROVIDER,
		// with separate TEST/LIVE credential sets — TEST in dev/staging, LIVE in production
		// (IsProd). Falls back to the deterministic mock when unset/creds missing.
		cryptoPrice, cryptoWithdraw, cryptoMode := crypto.ProvidersFromConfig(crypto.ProviderConfig{
			Provider:    cfg.CryptoProvider,
			Live:        cfg.IsProd(),
			TestKey:     cfg.CryptoQuidaxTestKey,
			TestBaseURL: cfg.CryptoQuidaxTestBaseURL,
			LiveKey:     cfg.CryptoQuidaxLiveKey,
			LiveBaseURL: cfg.CryptoQuidaxLiveBaseURL,
		})
		log.Printf("[crypto] price/withdrawal provider mode: %s", cryptoMode)
		cryptoSvc := crypto.Register(cryptoMember, cryptoAdmin, pool, rbac, ledgerSvc, cryptoPrice, cryptoWithdraw, cfg.CryptoWebhookSecret)

		// Blocker 5: Wire Quidax webhook routes if secret is configured.
		// RegisterWebhookRoutes mounts POST /webhooks/crypto/quidax with HMAC middleware.
		if cfg.CryptoWebhookSecret != "" {
			webhooks := r.Group("/api/v1")
			cryptoSvc.RegisterWebhookRoutes(webhooks)
		}

		// Provider-driven swap pipeline (quote -> confirm -> webhook/reconciler settle). Its own
		// flag, and it fails closed: any missing piece skips the routes instead of mounting a
		// half-wired money path.
		if cfg.FeatureCryptoSwapsEnabled {
			quidaxKey, quidaxBase := cfg.CryptoQuidaxTestKey, cfg.CryptoQuidaxTestBaseURL
			if cfg.IsProd() {
				quidaxKey, quidaxBase = cfg.CryptoQuidaxLiveKey, cfg.CryptoQuidaxLiveBaseURL
			}
			// Money-IN settler, built before Wire so the deposit reconciler starts over the
			// SAME once-only settler the webhook uses. It re-queries the provider and credits
			// the resolved owner's holdings exactly once, confirmation-gated; the recipient
			// comes from crypto_accounts, never the payload.
			depositSettler := newCryptoDepositSettler(pool, cfg.CryptoDepositConfirmations)
			wired, werr := cryptosvc.Wire(ctx, cryptosvc.WireConfig{
				Provider: cfg.CryptoProvider, QuidaxKey: quidaxKey, QuidaxBaseURL: quidaxBase,
				WebhookSecret: cfg.CryptoWebhookSecret, DatabaseURL: cfg.DatabaseURL,
				LockPoolConns:            cfg.CryptoLockPoolConns,
				ReconcileInterval:        time.Duration(cfg.CryptoReconcileSeconds) * time.Second,
				DepositReconcileInterval: time.Duration(cfg.CryptoDepositReconcileSeconds) * time.Second,
				Fees:                     cryptosvc.DefaultFeeSchedule(),
			}, cryptosvc.WireDeps{Pool: pool, Ledger: ledgerSvc, Tiers: tiersSvc, Transfers: xferSvc, DepositSettler: depositSettler})
			if werr != nil {
				log.Printf("[crypto] swap pipeline NOT mounted: %v", werr)
			} else {
				swapMember := cryptoV1.Group("/crypto")
				swapMember.Use(mapsAuth(), middleware.RequirePermission(rbac, crypto.PermTrade))
				// Per-user budgets, quote looser than confirm (confirm spends a PIN attempt and holds
				// funds). Separate Redis prefixes so the two never share a count. max(.., 1): the
				// middleware turns <= 0 into 60/min, and non-dev validation does not run in dev.
				wired.Deps.QuoteLimit = middleware.PerUserRateLimit(redisClient, "crypto-swap-quote", max(cfg.CryptoQuoteRatePerMin, 1))
				wired.Deps.ConfirmLimit = middleware.PerUserRateLimit(redisClient, "crypto-swap-confirm", max(cfg.CryptoConfirmRatePerMin, 1))
				cryptosvc.RegisterRoutes(swapMember, r.Group("/api/v1/webhooks"), wired.Deps)
				// Read-only ops surface for swaps the pipeline parked in needs_review (NGN held).
				// Its own admin group under the same /api/v1/admin/crypto prefix as the legacy
				// crypto admin routes; GET /swaps/review is a static sibling of the legacy
				// GET /swaps, so the two never collide. crypto.admin, like the legacy surface.
				swapAdmin := cryptoV1.Group("/admin/crypto")
				swapAdmin.Use(mapsAuth(), middleware.RequirePermission(rbac, crypto.PermAdmin))
				cryptosvc.RegisterAdminRoutes(swapAdmin, wired.Deps)
				log.Println("[crypto] swap pipeline mounted (quote/confirm/webhook, admin review queue, swap + deposit reconcilers running)")
			}
		}
	} else {
		log.Println("[crypto] FEATURE_CRYPTO_ENABLED is false — skipping routes")
	}

	realtor.Register(r, realtor.Deps{
		DB:       pool,
		Supabase: supabase,
		RBAC:     rbac,
		Ledger:   ledgerSvc,
		Enabled:  cfg.FeatureRealtorEnabled,
	})

	// Reuses the shared finance primitives (ledger, settlement, kyc, tiers, rbac,
	// r2). Mock asset provider ships first (no external broker required to run).
	// Money paths: subscribe (escrow), maker-checker round close (allocate/refund),
	// maker-checker distributions (ledger credit), NAV-anchored secondary market.
	{
		freSettlement := settlement.NewService(pool, ledgerSvc)
		var frePresigner fractionalre.Presigner
		if cfg.R2AccountEndpoint != "" {
			frePresigner = r2.New(r2.Config{
				AccountEndpoint: cfg.R2AccountEndpoint,
				Bucket:          cfg.R2Bucket,
				AccessKeyID:     cfg.R2AccessKeyID,
				SecretAccessKey: cfg.R2SecretAccessKey,
				Region:          cfg.R2Region,
			})
		}
		var freNotifier fractionalre.Notifier
		if cfg.RedisURL != "" {
			if aClient, qerr := queue.NewClient(cfg.RedisURL); qerr == nil {
				notifSvcFRE := notifications.NewService(aClient)
				freNotifier = fractionalre.NotifierFunc(func(ctx context.Context, userID, title, body string) error {
					return notifSvcFRE.Send(ctx, notifications.Notification{
						UserID:   userID,
						Event:    notifications.EventOrderStatusUpdate,
						Title:    title,
						Body:     body,
						Channels: []notifications.Channel{notifications.ChannelPush, notifications.ChannelInApp},
					})
				})
			}
		}
		// Referral surface is a thin proxy over the platform engine — only wired
		// when the platform referrals feature is on (else {enabled:false}).
		var freReferrals fractionalre.ReferralSource
		if cfg.FeatureReferralsEnabled {
			freReferrals = referralSvc
		}
		freSvc := fractionalre.Register(r, fractionalre.Deps{
			DB:         pool,
			Supabase:   supabase,
			RBAC:       rbac,
			Ledger:     ledgerSvc,
			Settlement: freSettlement,
			KYC:        kycSvc,
			Tiers:      tiersSvc,
			Notifier:   freNotifier,
			Presigner:  frePresigner,
			Referrals:  freReferrals,
			Enabled:    cfg.FeatureFractionalREEnabled,
		})
		// Auto-invest execution: hourly background ticker (house pattern —
		// StartTreasuryMonitor / symptomsearch.StartRetentionPurge). Runs due
		// plans through the Subscribe money path with deterministic idempotency
		// keys; nil svc (flag off / no pool) → no-op.
		if freSvc != nil {
			fractionalre.StartAutoInvestRunner(ctx, freSvc, time.Hour)
		}
	}

	// One interface, pluggable adapters, config-driven {primitive -> provider}.
	// All provider keys are server-side here; the client calls /api/finance/maps,
	// never a provider. PostGIS powers near-me + geofencing (no maps API).
	if mapSvc != nil {
		maps.Mount(r, mapSvc, mapsAuth(), maps.PerUserRateLimit(redisClient, cfg.MapsRateLimitPerMin))
	}

	log.Printf("[finance] routes registered — wallet=%v kycVerify=%v va=%v referrals=%v fx=%v transfers=%v walletXfer=%v bankXfer=%v groups=%v events=%v estate=%v",
		cfg.FeatureWalletEnabled, cfg.FeatureKYCVerifyEnabled, cfg.FeatureVirtualAccountsEnabled,
		cfg.FeatureReferralsEnabled, cfg.FeatureFXEnabled, cfg.FeatureTransfersEnabled,
		cfg.FeatureWalletTransfersEnabled, cfg.FeatureBankTransfersEnabled,
		cfg.FeatureGroupsEnabled, cfg.FeatureEventsEnabled, cfg.FeatureEstateEnabled)

	// Hand the Direct Referral Rewards engine service back to router.go so it can be
	// threaded into revenue modules wired outside this function (Marketplace). Nil
	// when the engine is flag-off / pool-less — the receiving setter is nil-safe.
	return rewardSvc, kvSvc
}

// foodDisputeResolverAdapter bridges finance/disputes.Service's decoupled
// FoodDisputeResolver interface to the real *restaurant.Service (FOOD-004): the
// generic admin dispute-resolve endpoint dispatches module_type=="food" disputes here
// instead of bare-flipping the disputes.status column, so a refund resolution now
// actually posts the platform-funded ledger reversal and (on a full refund of an
// order whose rider was already paid) the tip clawback that
// AdminResolveFoodDispute/ResolveGenericDispute already implement.
// It also translates restaurant's typed errors (ErrForbidden, ErrDisputeInvalid) into
// disputes' own sentinels so the shared handler can still answer 403/422 instead of a
// blanket 500 without the disputes package importing internal/restaurant.
type foodDisputeResolverAdapter struct{ svc *restaurant.Service }

func (a foodDisputeResolverAdapter) ResolveGenericDispute(ctx context.Context, disputeID, adminID, resolution string, refundKobo int64, note string) error {
	_, err := a.svc.ResolveGenericDispute(ctx, disputeID, adminID, resolution, refundKobo, note)
	switch {
	case err == nil:
		return nil
	case errors.Is(err, restaurant.ErrForbidden):
		return fmt.Errorf("%w: %w", disputes.ErrDisputeForbidden, err)
	case errors.Is(err, restaurant.ErrDisputeInvalid):
		return fmt.Errorf("%w: %w", disputes.ErrDisputeNotResolvable, err)
	default:
		return err
	}
}

// Mobility (transport) admin RBAC permission slugs. These gate the admin-facing
// transport routes server-side (in addition to the existing requireUserID +
// RequireAdmin gates). Reads use mobilityViewPerm; mutations use the area- or
// mode-specific .manage slug. The slugs are seeded and granted to super-admin by
// supabase/migrations/20260621090000_mobility_rbac.sql — keep these strings in
// exact sync with that migration.
const (
	mobilityViewPerm            = "mobility.view"             // read-only admin GETs
	mobilityManagePerm          = "mobility.manage"           // general/cross-cutting admin mutations
	mobilityRideManagePerm      = "mobility.ride.manage"      // drivers / vehicles / dispatch
	mobilityParcelManagePerm    = "mobility.parcel.manage"    // parcel delivery
	mobilityBusManagePerm       = "mobility.bus.manage"       // bus routes / schedules / fares
	mobilityTowingManagePerm    = "mobility.towing.manage"    // towing
	mobilityMoversManagePerm    = "mobility.movers.manage"    // movers
	mobilityEventManagePerm     = "mobility.event.manage"     // event transport
	mobilityLogisticsManagePerm = "mobility.logistics.manage" // business logistics

	// Transport Trip Scheduling ops-board perms (seeded by
	// 20260906000001_transport_scheduled_rbac.sql — keep in exact sync).
	schedReadPerm     = "transport.admin.scheduled.read"     // read-only ops board
	schedReassignPerm = "transport.admin.scheduled.reassign" // force-dispatch / reassign
	schedCancelPerm   = "transport.admin.scheduled.cancel"   // admin cancel + refund
)

// kycTierElevator adapts *kyc.Service to the kycverify.TierElevator port so the
// KYC verification gateway can elevate a user's tier through the KYC core
// (UPDATE user_profiles.kyc_tier/kyc_status + kyc_events audit) without importing
// the kyc package's concrete Profile return type into kycverify.
type kycTierElevator struct{ svc *kyc.Service }

func (e kycTierElevator) ElevateTier(ctx context.Context, userID string, newTier int, actorID *string) error {
	if e.svc == nil {
		return nil
	}
	_, err := e.svc.Approve(ctx, userID, newTier, actorID)
	return err
}

// kycAccountPhoneSource adapts the pgx pool to the kycverify.AccountPhoneSource
// port used by the NIN/BVN ownership gate. It reads the caller's account phone
// and verified flag straight from user_profiles (the same columns sign-in and
// wallet recipient-resolution use); a missing row yields an empty, unverified
// phone, which the gate treats as a hard block (fail-closed).
type kycAccountPhoneSource struct{ pool *pgxpool.Pool }

func (s kycAccountPhoneSource) VerifiedPhone(ctx context.Context, userID string) (string, bool, error) {
	if s.pool == nil || userID == "" {
		return "", false, nil
	}
	const q = `SELECT COALESCE(phone, ''), COALESCE(phone_verified, false) FROM user_profiles WHERE id = $1`
	var phone string
	var verified bool
	switch err := s.pool.QueryRow(ctx, q, userID).Scan(&phone, &verified); {
	case err == nil:
		return phone, verified, nil
	case errors.Is(err, pgx.ErrNoRows):
		return "", false, nil // no profile → nothing to match → fail-closed block
	default:
		return "", false, err
	}
}

// restaurantOrderConfirmer adapts *paystackcheckout.Service to
// webhooks.RestaurantOrderConfirmer. checkoutSvc.OnChargeSuccess returns
// (*paystackcheckout.ConfirmResult, error); the webhook seam expects
// (any, error), so this thin wrapper widens the return type — same shape as
// academy_routes.go's feesPaymentConfirmer.
type restaurantOrderConfirmer struct{ svc *paystackcheckout.Service }

func (c restaurantOrderConfirmer) OnChargeSuccess(ctx context.Context, reference, gatewayRef string) (any, error) {
	return c.svc.OnChargeSuccess(ctx, reference, gatewayRef)
}

// foodChargebackAdapter adapts restaurant.Service.HandleChargeback to
// webhooks.FoodChargebackHandler (FOOD-UAT-H-004).
type foodChargebackAdapter struct{ svc *restaurant.Service }

func (a foodChargebackAdapter) HandleFoodChargeback(ctx context.Context, ev webhooks.FoodChargebackEvent) error {
	return a.svc.HandleChargeback(ctx, restaurant.ChargebackEvent{
		Kind: ev.Kind, ProviderEventID: ev.ProviderEventID, Reference: ev.Reference,
		AmountKobo: ev.AmountKobo, Resolved: ev.Resolved, Resolution: ev.Resolution,
	})
}

// rideOrderConfirmer adapts *transport/paystackcheckout.Service to
// webhooks.RideOrderConfirmer — same shape as restaurantOrderConfirmer.
type rideOrderConfirmer struct {
	svc *transportpaystackcheckout.Service
}

func (c rideOrderConfirmer) OnChargeSuccess(ctx context.Context, reference, gatewayRef string) (any, error) {
	return c.svc.OnChargeSuccess(ctx, reference, gatewayRef)
}

// duesOrderConfirmer adapts *estate/paystackcheckout.Service to
// webhooks.DuesOrderConfirmer — same shape as restaurantOrderConfirmer.
type duesOrderConfirmer struct {
	svc *estatepaystackcheckout.Service
}

func (c duesOrderConfirmer) OnChargeSuccess(ctx context.Context, reference, gatewayRef string) (any, error) {
	return c.svc.OnChargeSuccess(ctx, reference, gatewayRef)
}

// contributionConfirmer adapts *crowdfunding/paystackcheckout.Service to
// webhooks.PrefixConfirmer — same shape as duesOrderConfirmer. The adapter exists
// because the webhook seam is typed (any, error) across modules while the rail
// returns its *CheckoutStatus; the webhook layer only needs "did this reference
// settle".
type contributionConfirmer struct {
	svc *cfpaystackcheckout.Service
}

func (c contributionConfirmer) OnChargeSuccess(ctx context.Context, reference, gatewayRef string) (any, error) {
	return c.svc.OnChargeSuccess(ctx, reference, gatewayRef)
}

// registerCrowdfundingContributionWebhook routes "cfcontrib-" charge.success events
// onto the crowdfunding card rail through the dispatcher's generic prefix seam
// (webhooks.go:160), which is what keeps a card donation out of the
// wallet-topup-by-metadata fallback further down the same handler — the ADR-042/043
// rule that a card charge must never credit a wallet.
//
// It is a function rather than one inline call so the composition-root test can
// assert the registration on a real handler instead of re-typing it (a copy of the
// production call would prove nothing about the call the app actually makes).
func registerCrowdfundingContributionWebhook(h *webhooks.PaystackHandler, svc *cfpaystackcheckout.Service) {
	if h == nil || svc == nil {
		return
	}
	h.RegisterPrefixConfirmer(cfpaystackcheckout.ReferencePrefix, contributionConfirmer{svc: svc})
}

// mountCrowdfundingContributionCheckout attaches the card rail to the three seams a
// donation needs to be finished, traced and confirmed: the HTTP routes, the durable
// audit sink, and the webhook dispatcher.
//
// The auditor is an ARGUMENT, not a SetAuditor call two lines below the constructor,
// for one reason: inside a 2000-line register function a dropped statement is
// invisible to every test (registerFinanceRoutes keeps the webhook handler as a local,
// so nothing outside it can see the seam), and the failure it causes is silent — the
// rail works, the money moves, and audit_logs simply has no row for the card charge.
// With the sink as a required parameter, forgetting it is a compile error. Passing nil
// is still legal and still means stdout-only, which is the local/test posture.
func mountCrowdfundingContributionCheckout(group *gin.RouterGroup, h *webhooks.PaystackHandler, svc *cfpaystackcheckout.Service, audit cfpaystackcheckout.Auditor, initiateEnabled bool) {
	if svc == nil {
		return
	}
	svc.SetAuditor(audit)
	// The flag is handed to the SERVICE, not used to skip this call: the routes and the
	// webhook confirmer must exist whatever it says, so a flip-off stops new card
	// donations without stranding the ones already captured. See
	// paystackcheckout.ErrCheckoutDisabled and
	// crowdfunding_paystack_routes_test.go for the assertion that keeps it that way.
	svc.SetInitiateEnabled(initiateEnabled)
	cfpaystackcheckout.RegisterCrowdfundingContributionPaystackCheckout(group, svc)
	registerCrowdfundingContributionWebhook(h, svc)
}

// requireUserID is a middleware that rejects requests without a user_id in context.
// In the full auth middleware (RequireAuthContext), user_id is set from the JWT.
// This guard ensures financial routes are never reached unauthenticated.
func requireUserID() gin.HandlerFunc {
	return func(c *gin.Context) {
		if ginutil.UserID(c) == "" {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "authentication required"})
			return
		}
		c.Next()
	}
}
