# Academy Direct Enrolment — Integration Status (backend plane, Plan 1)

| Item | Status |
|---|---|
| `academy_direct_offers` / `academy_self_enrolments` tables | built + local-applied (20273300000000; objects present on the dev DB, no `supabase_migrations.schema_migrations` row — applied by psql, not `db push`) |
| `confirm_direct_enrolment` RPC | built + replay-proved (capacity, noop, unpaid, grants; 20273300000001, same local-applied note) |
| BFF offer reads (`directOffers` on academy overview) | built + unit-tested |
| `POST /api/academy/enrol` | built + unit-tested (replay, resume, refusals; R13 paid-terminal refusal on keyed replay lives in the service) |
| `POST /api/academy/enrol/verify` | built + unit-tested against mocked Go rail (R14 rail-fault logging, R15 canonical row reference, R16 intact 409 passthrough) |
| Go tuition confirm rails | reused unchanged (no backend diff — plan range touches zero `backend/` files) |
| Webhook fulfil settle hook | built + unit-tested (plus the member tuition-confirm path in `installments/pay`) |
| Direct-confirm vocabulary (`sold_out` returned by the RPC vs `captured_no_seat` stored; refund-owed trigger) | documented — Plan 2 exception queue + Plan 3 client copy |
| Golden path (enrol → settle → approved → seat taken) | built + green (`tests/unit/golden-path/academy-direct-enrol.spec.ts`, wiring proof against the shared fake) |
| Paystack sandbox end-to-end (definition of done per spec §9.7) | NOT YET — needs one owner-run sandbox payment after Plan 3 checkout exists |
| Live-money behaviour | not claimed |
| Admin offer CRUD + console (Plan 2) | deferred |
| Signature Studio storefront mobile/web (Plan 3) | deferred |
| Lesson-tree classroom | deferred (spec D2) |
