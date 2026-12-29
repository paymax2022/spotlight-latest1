// Typed data layer the screens code against (Backend role owns this file).
// the real Spotlight /api/v1/crypto endpoints (docs/crypto/api.md) land.
// IRON RULES honoured here (docs/crypto/architecture.md):
//  • the client never computes fees/eligibility authoritatively — server wins.

import { mockAllowed } from '@/config/mockPolicy';
import { api } from '@/api/client';
import { buildQuote, buildSwapQuote } from '../utils/cryptoFormatters';
import { unwrapEnvelope } from '../utils/envelope';
import {
  MOCK_ASSETS,
  MOCK_POSITIONS,
  MOCK_TRANSACTIONS,
} from './crypto.mock';
import {
  chartRangeToLimit,
  mapAddress,
  mapAddresses,
  mapAlert,
  mapAlerts,
  mapAsset,
  mapAssets,
  mapChart,
  mapDepositAddress,
  mapOrder,
  mapPortfolio,
  mapPositions,
  mapQuote,
  mapScreening,
  mapSwapOrder,
  mapSwapQuote,
  mapTransactionDetail,
  mapTransactions,
  mapWithdrawal,
  mapWithdrawalEligibility,
  mapWithdrawalQuote,
  type AddressWire,
  type AssetViewWire,
  type DepositAddressWire,
  type OrderWire,
  type PortfolioViewWire,
  type PositionViewWire,
  type PricePointWire,
  type QuoteWire,
  type SwapOrderWire,
  type SwapQuoteWire,
  type WithdrawalEligibilityWire,
  type WithdrawalQuoteWire,
  type WithdrawalWire,
} from './wire';
import type {
  AddressScreening,
  CandlePoint,
  ChartRange,
  CryptoAddress,
  CryptoAsset,
  CryptoDepositRecord,
  DepositAddress,
  CryptoEligibility,
  CryptoOrder,
  CryptoPortfolio,
  CryptoQuote,
  CryptoTransactionDetail,
  CryptoTransactionSummary,
  FiatCurrency,
  NewAddressDraft,
  NewPriceAlertDraft,
  Position,
  PriceAlert,
  QuoteRequest,
  SwapDraft,
  SwapExecution,
  SwapQuote,
  SwapResult,
  WithdrawalDraft,
  WithdrawalEligibility,
  WithdrawalQuote,
  WithdrawalResult,
} from '../types/crypto.types';

const USE_MOCK = mockAllowed(process.env.EXPO_PUBLIC_CRYPTO_USE_MOCK, true);

/** Simulated network latency so loading states render in mock mode. */
const delay = (ms = 320) => new Promise((r) => setTimeout(r, ms));

// The Go crypto handlers wrap every 2xx body as { success: true, <namedKey>: value }
// (order / portfolio / assets / swap / …), not under `data`. Unwrap the single
// payload key so mockless (staging/prod) builds get the payload, not the envelope;
// mock responses carry no `success` flag and pass through untouched. See envelope.ts.
const unwrap = <T>(res: { data: unknown }): T => unwrapEnvelope<T>(res?.data);

/**
 * Normalise a thrown axios error into an Error carrying the Go backend's real
 * message + error `type`. The Go API returns `{ type, code, message }` with a
 * non-2xx status; surface `message` to the screens and preserve `type` (e.g.
 * 'quote_expired') on `cryptoType` so the special-case path still works.
 */
function toCryptoError(err: unknown): Error {
  const e = err as { response?: { data?: { type?: string; error?: string; message?: string } }; message?: string };
  const data = e?.response?.data;
  // The Go API answers a refusal with {"success":false,"error":"…"} — that public
  // message is the reason the member has to see. Falling back to axios's own
  // "Request failed with status code 409" would report the transport, not the trade.
  const msg = data?.error ?? data?.message ?? e?.message ?? 'Something went wrong. Please try again.';
  const out = new Error(msg) as Error & { cryptoType?: string };
  if (data?.type) out.cryptoType = data.type;       // e.g. 'quote_expired'
  return out;
}

function requireAsset(assetId: string): CryptoAsset {
  const asset = MOCK_ASSETS.find((a) => a.id === assetId || a.symbol === assetId);
  if (!asset) throw new Error('Asset not found');
  return asset;
}

export async function getEligibility(): Promise<CryptoEligibility> {
  if (USE_MOCK) {
    await delay(160);
    // changing the returned `state` here while wiring the gated UI.
    return {
      state: 'eligible',
      kycTier: 2,
      cryptoEnabled: true,
      message: 'You\'re verified and cleared to trade crypto.',
    };
  }
  // The crypto gate is its own route (watch.go). It used to borrow invest's stock
  // eligibility, which answered about equities, not about this product.
  return unwrap<CryptoEligibility>(await api.get('/api/v1/crypto/eligibility'));
}

export async function getAssets(): Promise<CryptoAsset[]> {
  if (USE_MOCK) { await delay(); return [...MOCK_ASSETS]; }
  return mapAssets(unwrap<AssetViewWire[]>(await api.get('/api/v1/crypto/assets')));
}

export async function getAsset(ref: string): Promise<CryptoAsset> {
  if (USE_MOCK) { await delay(220); return requireAsset(ref); }
  // GET /crypto/assets/:id accepts an asset id OR a ticker symbol (handler.Asset).
  return mapAsset(unwrap<AssetViewWire>(await api.get(`/api/v1/crypto/assets/${ref}`)));
}

/** Deterministic mock price history for the asset chart. */
export async function getChart(symbol: string, range: ChartRange): Promise<CandlePoint[]> {
  if (USE_MOCK) {
    await delay(240);
    const asset = requireAsset(symbol);
    const points = { '1H': 30, '1D': 24, '1W': 28, '1M': 30, '1Y': 52 }[range];
    const stepMs = {
      '1H': 120_000, '1D': 3_600_000, '1W': 6 * 3_600_000,
      '1M': 86_400_000, '1Y': 7 * 86_400_000,
    }[range];
    const base = asset.price.amount;
    const seed = (symbol + range).split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    const amp = asset.riskRating === 'high' ? 0.06 : asset.riskRating === 'medium' ? 0.035 : 0.004;
    return Array.from({ length: points }).map((_, i) => {
      const wobble = Math.sin((seed + i) / 3) * amp + Math.cos((seed + i) / 6) * amp * 0.6;
      const drift = ((asset.change24hPct ?? 0) / 100) * (i / points);
      return {
        t: new Date(Date.now() - (points - i) * stepMs).toISOString(),
        price: Math.max(1, Math.round(base * (1 + wobble + drift - amp / 2))),
      };
    });
  }
  // GET /crypto/assets/:id/chart (service.PriceHistory): the recorded fill snapshots
  // for this asset, newest first, with the live quote prepended. The provider exposes
  // no candle/history endpoint, so a real series only grows as trades are filled —
  // the screen shows what was actually recorded rather than a synthetic curve.
  const rows = unwrap<PricePointWire[]>(
    await api.get(`/api/v1/crypto/assets/${symbol}/chart`, {
      params: { limit: chartRangeToLimit(range) },
    }),
  );
  return mapChart(rows);
}

/**
 * A quote for the buy/sell preview. The server prices it AND projects the fill
 * (same integer math the order uses), so the preview cannot promise money the order
 * then fails to deliver. `amount` null means the member has not typed yet — there is
 * nothing to quote, and the screens must show a prompt, not ₦0.00.
 */
export async function createQuote(req: QuoteRequest): Promise<CryptoQuote> {
  if (USE_MOCK) {
    const typed = req.amount;
    if (typed == null) throw new Error('Enter an amount to get a quote.');
    await delay(380);
    return buildQuote(requireAsset(req.assetId), { ...req, amount: typed });
  }
  if (req.amount == null || req.amount <= 0) {
    throw new Error('Enter an amount to get a quote.');
  }
  try {
    const w = unwrap<QuoteWire>(
      await api.get(`/api/v1/crypto/assets/${req.assetId}/quote`, {
        params: { side: req.side, basis: req.basis, amount: req.amount },
      }),
    );
    return mapQuote(w, req);
  } catch (err) {
    throw toCryptoError(err);
  }
}

// Money mutations → server-side pre-trade check + Idempotency-Key + provider ref.

async function executeMock(quote: CryptoQuote, idempotencyKey: string): Promise<CryptoOrder> {
  await delay(1100);
  // Simulate the expired-quote rejection so the re-quote path is reachable.
  if (new Date(quote.expiresAt).getTime() < Date.now()) {
    const err = new Error('The quote expired before the order could be filled.') as Error & { cryptoType?: string };
    err.cryptoType = 'quote_expired';
    throw err;
  }
  const now = new Date().toISOString();
  return {
    id: `co_${Date.now()}`,
    reference: `PMX-CR-${Date.now().toString().slice(-6)}`,
    assetId: quote.assetId,
    symbol: quote.symbol,
    side: quote.side,
    status: 'Filled',
    fiat: quote.fiat,
    crypto: quote.crypto,
    allInRate: quote.allInRate,
    fees: quote.fees,
    totalFiat: quote.totalFiat,
    provider: quote.liquidityProvider,
    providerReference: `LP-${Date.now().toString().slice(-5)}-XY`,
    idempotencyKey,
    transactionId: `cx_${Date.now()}`,
    createdAt: now,
  };
}

export async function executeBuy(quote: CryptoQuote, idempotencyKey: string): Promise<CryptoOrder> {
  if (USE_MOCK) return executeMock(quote, idempotencyKey);
  // The server re-prices from asset_id/cash_kobo (never trusts the client's
  // price or fees), executes the pre-trade check + ledger, and returns the
  // authoritative order. Idempotency-Key makes the POST safely retryable.
  try {
    const res = await api.post(
      '/api/v1/crypto/orders/buy',
      { asset_id: quote.assetId, cash_kobo: quote.totalFiat.amount },
      { headers: { 'Idempotency-Key': idempotencyKey } },
    );
    return { ...mapOrder(unwrap<OrderWire>(res)), idempotencyKey };
  } catch (err) {
    throw toCryptoError(err);
  }
}

export async function executeSell(quote: CryptoQuote, idempotencyKey: string): Promise<CryptoOrder> {
  if (USE_MOCK) return executeMock(quote, idempotencyKey);
  try {
    const res = await api.post(
      '/api/v1/crypto/orders/sell',
      { asset_id: quote.assetId, units: quote.crypto.amount },
      { headers: { 'Idempotency-Key': idempotencyKey } },
    );
    return { ...mapOrder(unwrap<OrderWire>(res)), idempotencyKey };
  } catch (err) {
    throw toCryptoError(err);
  }
}

// the pre-trade estimate and POST /crypto/swap for the atomic two-leg order
// the client quote is display-only. Amounts are integer asset minor units.

export async function createSwapQuote(draft: SwapDraft): Promise<SwapQuote> {
  if (USE_MOCK) {
    await delay(360);
    return buildSwapQuote(requireAsset(draft.fromAssetId), requireAsset(draft.toAssetId), draft.fromAmount);
  }
  // POST /crypto/swap/quote → { from_asset_id, to_asset_id, from_units }. The server
  // prices both legs and returns the spread it retains; the reply is in integer minor
  // units, so the decimals of both assets come from the catalogue to render a rate.
  try {
    const w = unwrap<SwapQuoteWire>(
      await api.post('/api/v1/crypto/swap/quote', {
        from_asset_id: draft.fromAssetId,
        to_asset_id: draft.toAssetId,
        from_units: draft.fromAmount,
      }),
    );
    const catalogue = await getAssets();
    const dec = (id: string, fallback: number) =>
      catalogue.find((a) => a.id === id || a.symbol === id)?.decimals ?? fallback;
    return mapSwapQuote(w, dec(w.from_asset_id, 8), dec(w.to_asset_id, 8), w.source);
  } catch (err) {
    throw toCryptoError(err);
  }
}

export async function executeSwap(exec: SwapExecution, idempotencyKey: string): Promise<SwapResult> {
  if (USE_MOCK) {
    await delay(1100);
    const q = buildSwapQuote(requireAsset(exec.fromAssetId), requireAsset(exec.toAssetId), exec.fromUnits);
    return {
      id: `so_${Date.now()}`,
      reference: `PMX-SW-${Date.now().toString().slice(-6)}`,
      fromSymbol: q.from.symbol,
      toSymbol: q.to.symbol,
      status: 'Filled',
      from: q.from,
      to: q.to,
      fee: q.fee,
      provider: q.liquidityProvider,
      providerReference: `LP-${Date.now().toString().slice(-5)}-SW`,
      idempotencyKey,
      transactionId: `cx_${Date.now()}`,
      createdAt: new Date().toISOString(),
    };
  }
  // POST /crypto/swap → { from_asset_id, to_asset_id, from_units, quotation_id }. The
  // server re-prices from these inputs (never trusts a client fee or rate) and returns
  // the authoritative filled swap order. Idempotency-Key makes the POST retry-safe.
  //
  // quotation_id is the firm exchange quotation the member reviewed, when the quote
  // came from the exchange: the server confirms it and fails closed once its window
  // has passed. Without it a Quidax swap would be booked on the internal ledger while
  // the exchange never traded.
  try {
    const w = unwrap<SwapOrderWire>(
      await api.post(
        '/api/v1/crypto/swap',
        {
          from_asset_id: exec.fromAssetId,
          to_asset_id: exec.toAssetId,
          from_units: exec.fromUnits,
          ...(exec.quotationId ? { quotation_id: exec.quotationId } : {}),
        },
        { headers: { 'Idempotency-Key': idempotencyKey } },
      ),
    );
    return { ...mapSwapOrder(w), idempotencyKey };
  } catch (err) {
    throw toCryptoError(err);
  }
}

export async function getPortfolio(): Promise<CryptoPortfolio> {
  if (USE_MOCK) {
    await delay(280);
    const positions = [...MOCK_POSITIONS];
    const totalValue = positions.reduce((s, p) => s + p.marketValue.amount, 0);
    const totalCost = positions.reduce((s, p) => s + (p.costBasis?.amount ?? 0), 0);
    const gain = totalValue - totalCost;
    const day = positions.reduce(
      (s, p) => s + Math.round((p.marketValue.amount * (p.change24hPct ?? 0)) / 100), 0,
    );
    const prevValue = totalValue - day;
    return {
      baseCurrency: 'NGN',
      totalValue: { amount: totalValue, currency: 'NGN' },
      totalCostBasis: { amount: totalCost, currency: 'NGN' },
      totalGainLoss: { amount: gain, currency: 'NGN' },
      totalGainLossPct: totalCost ? +((gain / totalCost) * 100).toFixed(2) : 0,
      dayChange: { amount: day, currency: 'NGN' },
      dayChangePct: prevValue ? +((day / prevValue) * 100).toFixed(2) : 0,
      investableBalance: { amount: Math.round(842_500 * 100), currency: 'NGN' },
      positions,
    };
  }
  return mapPortfolio(unwrap<PortfolioViewWire>(await api.get('/api/v1/crypto/portfolio')));
}

export async function getPositions(): Promise<Position[]> {
  if (USE_MOCK) { await delay(); return [...MOCK_POSITIONS]; }
  return mapPositions(unwrap<PositionViewWire[]>(await api.get('/api/v1/crypto/portfolio/holdings')));
}

/** Own order history (GET /crypto/orders), mapped out of the money-path wire shape. */
export async function getTransactions(side?: 'buy' | 'sell'): Promise<CryptoTransactionSummary[]> {
  if (USE_MOCK) {
    await delay();
    let list = [...MOCK_TRANSACTIONS];
    if (side) list = list.filter((t) => t.side === side);
    return list
      .sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt))
      .map(({ allInRate, fees, totalFiat, provider, providerReference, liquidityProvider, custodyProvider, statusHistory, failureReason, ...summary }) => summary);
  }
  const list = mapTransactions(unwrap<OrderWire[]>(await api.get('/api/v1/crypto/orders')));
  if (side) return list.filter((t) => t.side === side);
  return list;
}

export async function getTransaction(id: string): Promise<CryptoTransactionDetail> {
  if (USE_MOCK) {
    await delay();
    const found = MOCK_TRANSACTIONS.find((t) => t.id === id || t.reference === id);
    if (!found) throw new Error('Transaction not found');
    return found;
  }
  // GET /crypto/transactions/:id is object-level scoped: a foreign id is 404, never
  // somebody else's fill.
  try {
    return mapTransactionDetail(unwrap<OrderWire>(await api.get(`/api/v1/crypto/transactions/${id}`)));
  } catch (err) {
    throw toCryptoError(err);
  }
}

// GET /crypto/deposit-address: the caller's per-asset deposit address, persisted on
// first allocation (stable across calls). Mock keeps a deterministic pseudo-address
// so the same asset/network always renders the same QR offline.

export async function getDepositAddress(symbol: string, networkId: string): Promise<DepositAddress> {
  if (USE_MOCK) {
    await delay(420);
    const asset = requireAsset(symbol);
    const network = asset.supportedNetworks.find((n) => n.id === networkId) ?? asset.supportedNetworks[0];
    // Deterministic pseudo-address from symbol+network (display only).
    const seed = `${asset.symbol}-${network.id}`.split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    const body = Math.abs(seed * 2654435761).toString(36).padEnd(30, '0').slice(0, 30);
    const prefix = network.id === 'bitcoin' ? 'bc1q' : network.id === 'tron' ? 'T' : '0x';
    // Tron-style networks use a destination memo/tag in this mock.
    const needsMemo = network.id === 'tron';
    return {
      symbol: asset.symbol,
      networkId: network.id, networkName: network.name,
      address: `${prefix}${body}`,
      memo: needsMemo ? String(100000 + (seed % 900000)) : undefined,
      minDeposit: { amount: Math.round(10 ** asset.decimals * 0.0001), symbol: asset.symbol },
      confirmations: network.confirmations,
      custodyProvider: 'mock-custody',
    };
  }
  // GET /crypto/deposit-address refuses with 503 until a custody provider allocates
  // and reconciles addresses (service.ErrDepositsUnavailable). The screen shows that
  // answer as-is: an address nobody controls would send a member's money nowhere.
  try {
    const w = unwrap<DepositAddressWire>(
      await api.get('/api/v1/crypto/deposit-address', { params: { symbol, network: networkId } }),
    );
    return mapDepositAddress(w);
  } catch (err) {
    throw toCryptoError(err);
  }
}

// Money-IN history (GAP-DEP-01 Slice 3). The backend journals a crypto_deposits row only once a
// transfer clears its confirmation floor and is credited exactly once, so any record returned here
// is already settled — the screen's job is to notice one appearing for the address it is watching.
// The Go wire shape is snake_case; normalise to the screen's camelCase record.

type DepositWire = {
  id: string; provider: string; provider_op_id: string; symbol: string; network: string;
  address?: string; units: number; minor_unit_scale: number; confirmations: number;
  required_confs: number; tx_hash?: string; created_at: string; credited_at: string;
};

function mapDeposit(d: DepositWire): CryptoDepositRecord {
  return {
    id: d.id, provider: d.provider, providerOpId: d.provider_op_id, symbol: d.symbol, network: d.network,
    address: d.address, units: Number(d.units), minorUnitScale: Number(d.minor_unit_scale) || 1,
    confirmations: Number(d.confirmations), requiredConfs: Number(d.required_confs),
    txHash: d.tx_hash, createdAt: d.created_at, creditedAt: d.credited_at,
    credited: Number(d.confirmations) >= Number(d.required_confs),
  };
}

export async function getDeposits(symbol?: string): Promise<CryptoDepositRecord[]> {
  if (USE_MOCK) {
    await delay();
    return []; // no inbound transfer has landed in mock mode — the screen stays "watching".
  }
  const res = await api.get('/api/v1/crypto/deposits', { params: symbol ? { symbol } : undefined });
  const list = unwrap<DepositWire[]>(res);
  return (Array.isArray(list) ? list : []).map(mapDeposit);
}

export async function getDeposit(id: string): Promise<CryptoDepositRecord> {
  if (USE_MOCK) {
    await delay();
    throw new Error('Deposit not found');
  }
  return mapDeposit(unwrap<DepositWire>(await api.get(`/api/v1/crypto/deposits/${id}`)));
}

// GET/POST/DELETE /crypto/watchlist (watch.go). Rows come back as the same
// AssetView the catalogue uses, so a watched row always shows the price the
// catalogue row it came from shows.

const MOCK_WATCHLIST = new Set<string>(['ast_btc', 'ast_sol']);

export async function getWatchlist(): Promise<CryptoAsset[]> {
  if (USE_MOCK) {
    await delay(200);
    return MOCK_ASSETS.filter((a) => MOCK_WATCHLIST.has(a.id));
  }
  return mapAssets(unwrap<AssetViewWire[]>(await api.get('/api/v1/crypto/watchlist')));
}

export async function addToWatchlist(assetId: string): Promise<void> {
  if (USE_MOCK) { await delay(180); MOCK_WATCHLIST.add(assetId); return; }
  try {
    await api.post('/api/v1/crypto/watchlist', { assetId });
  } catch (err) {
    throw toCryptoError(err);
  }
}

export async function removeFromWatchlist(assetId: string): Promise<void> {
  if (USE_MOCK) { await delay(180); MOCK_WATCHLIST.delete(assetId); return; }
  await api.delete(`/api/v1/crypto/watchlist/${assetId}`);
}

// GET/POST/DELETE /crypto/alerts (watch.go). The server validates condition,
// target and currency and refuses an unknown or inactive asset, so a bad alert
// never lands in the table.

const ngn = (major: number) => Math.round(major * 100);
const MOCK_ALERTS: PriceAlert[] = [
  {
    id: 'al_1', assetId: 'ast_btc', symbol: 'BTC', iconColor: '#F7931A',
    condition: 'above', targetPrice: { amount: ngn(100_000_000), currency: 'NGN' },
    status: 'active', triggeredAt: null,
    createdAt: new Date(Date.now() - 36 * 3_600_000).toISOString(),
  },
  {
    id: 'al_2', assetId: 'ast_eth', symbol: 'ETH', iconColor: '#627EEA',
    condition: 'below', targetPrice: { amount: ngn(5_000_000), currency: 'NGN' },
    status: 'active', triggeredAt: null,
    createdAt: new Date(Date.now() - 8 * 3_600_000).toISOString(),
  },
];

export async function getAlerts(): Promise<PriceAlert[]> {
  if (USE_MOCK) {
    await delay();
    return [...MOCK_ALERTS].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt));
  }
  return mapAlerts(unwrap<PriceAlert[]>(await api.get('/api/v1/crypto/alerts')));
}

export async function createAlert(draft: NewPriceAlertDraft): Promise<PriceAlert> {
  if (USE_MOCK) {
    await delay(360);
    const asset = requireAsset(draft.assetId);
    const created: PriceAlert = {
      id: `al_${Date.now()}`,
      assetId: asset.id, symbol: asset.symbol, iconColor: asset.iconColor,
      condition: draft.condition,
      targetPrice: { amount: draft.targetPrice, currency: draft.currency },
      status: 'active', triggeredAt: null, createdAt: new Date().toISOString(),
    };
    MOCK_ALERTS.unshift(created);
    return created;
  }
  return mapAlert(unwrap<PriceAlert>(await api.post('/api/v1/crypto/alerts', draft)));
}

export async function deleteAlert(id: string): Promise<void> {
  if (USE_MOCK) {
    await delay(200);
    const i = MOCK_ALERTS.findIndex((a) => a.id === id);
    if (i >= 0) MOCK_ALERTS.splice(i, 1);
    return;
  }
  await api.delete(`/api/v1/crypto/alerts/${id}`);
}

// Every destination is whitelisted + screened before first use. Addresses are
// masked in the UI; the full value is only shown on the detail/confirm screens.
// GET/POST/DELETE /crypto/addresses (whitelist), POST /crypto/addresses/screen
// (pre-save check) and POST/GET /crypto/withdrawals (requested→pending→broadcast
// →confirmed|failed via a pluggable provider seam) are all server-side; the
// whitelist is enforced at execution, so a withdrawal to an unsaved address fails.

const MOCK_ADDRESSES: CryptoAddress[] = [
  {
    id: 'addr_1', label: 'My Ledger', symbol: 'BTC',
    networkId: 'bitcoin', networkName: 'Bitcoin',
    address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
    whitelisted: true, screened: true,
    addedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(),
  },
  {
    id: 'addr_2', label: 'Binance USDT', symbol: 'USDT',
    networkId: 'tron', networkName: 'Tron (TRC-20)',
    address: 'TJ8s3sB1kY7Yb9aQ2cZx4pN6mWvL1rGq5d',
    whitelisted: true, screened: true,
    addedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  },
];

export async function getAddresses(symbol?: string): Promise<CryptoAddress[]> {
  if (USE_MOCK) {
    await delay(220);
    const list = symbol ? MOCK_ADDRESSES.filter((a) => a.symbol === symbol) : MOCK_ADDRESSES;
    return [...list].sort((a, b) => +new Date(b.addedAt) - +new Date(a.addedAt));
  }
  return mapAddresses(unwrap<AddressWire[]>(
    await api.get('/api/v1/crypto/addresses', { params: symbol ? { symbol } : undefined }),
  ));
}

/**
 * Screen an address before saving it. The server's check is a shape validation
 * (an AML vendor is not wired on this plane), so a 'clear' verdict means "this is
 * a well-formed address", not "this address is safe to send to".
 */
export async function screenAddress(address: string): Promise<AddressScreening> {
  if (USE_MOCK) {
    await delay(600);
    // Mock: flag obviously malformed/short addresses so the blocked path is reachable.
    if (address.replace(/\s/g, '').length < 12) {
      return { risk: 'flagged', reason: 'This address failed validation. Check you copied the full address.' };
    }
    return { risk: 'clear' };
  }
  const w = unwrap<{ risk: string; reason?: string }>(
    await api.post('/api/v1/crypto/addresses/screen', { address }),
  );
  return mapScreening(w);
}

export async function addAddress(draft: NewAddressDraft): Promise<CryptoAddress> {
  if (USE_MOCK) {
    await delay(500);
    const asset = requireAsset(draft.symbol);
    const network = asset.supportedNetworks.find((n) => n.id === draft.networkId) ?? asset.supportedNetworks[0];
    const created: CryptoAddress = {
      id: `addr_${Date.now()}`,
      label: draft.label || 'Saved address',
      symbol: draft.symbol,
      networkId: network.id, networkName: network.name,
      address: draft.address,
      whitelisted: true, screened: true,
      addedAt: new Date().toISOString(),
    };
    MOCK_ADDRESSES.unshift(created);
    return created;
  }
  // POST /crypto/addresses → { symbol, label, network, address }. Server whitelists
  // the destination (allow-list) and screens it; withdrawals must target a saved one.
  try {
    return mapAddress(unwrap<AddressWire>(
      await api.post('/api/v1/crypto/addresses', {
        symbol: draft.symbol,
        label: draft.label,
        network: draft.networkId,
        address: draft.address,
      }),
    ));
  } catch (err) {
    throw toCryptoError(err);
  }
}

export async function deleteAddress(id: string): Promise<void> {
  if (USE_MOCK) {
    await delay(200);
    const i = MOCK_ADDRESSES.findIndex((a) => a.id === id);
    if (i >= 0) MOCK_ADDRESSES.splice(i, 1);
    return;
  }
  await api.delete(`/api/v1/crypto/addresses/${id}`);
}

export async function getWithdrawalEligibility(): Promise<WithdrawalEligibility> {
  if (USE_MOCK) {
    await delay(180);
    // review per the MVP rule (docs/crypto/product.md, Phase 3).
    return {
      gate: 'eligible',
      kycTier: 2,
      manualReviewOnly: true,
      dailyLimit: { amount: ngn(5_000_000), currency: 'NGN' },
      dailyUsed: { amount: ngn(0), currency: 'NGN' },
      manualReviewThreshold: { amount: ngn(500_000), currency: 'NGN' },
      message: 'Withdrawals are reviewed by compliance before broadcast.',
    };
  }
  return mapWithdrawalEligibility(
    unwrap<WithdrawalEligibilityWire>(await api.get('/api/v1/crypto/withdrawals/eligibility')),
  );
}

/** Estimate the in-asset network fee + build a withdrawal preview. */
export async function quoteWithdrawal(draft: WithdrawalDraft): Promise<WithdrawalQuote> {
  if (USE_MOCK) {
    await delay(360);
    const asset = requireAsset(draft.assetId);
    const network = asset.supportedNetworks.find((n) => n.id === draft.networkId) ?? asset.supportedNetworks[0];
    const unit = 10 ** asset.decimals;
    // Network fee ~0.05% of amount, floored at a tiny base — illustrative only.
    const networkFeeMinor = Math.max(Math.round(unit * 0.00005), Math.round(draft.amount * 0.0005));
    const receive = Math.max(0, draft.amount - networkFeeMinor);
    const fiatValue = Math.round((draft.amount / unit) * asset.price.amount);
    return {
      symbol: asset.symbol,
      networkId: network.id, networkName: network.name,
      amount: { amount: draft.amount, symbol: asset.symbol },
      networkFee: { amount: networkFeeMinor, symbol: asset.symbol },
      paymaxFee: { amount: ngn(150), currency: 'NGN' },
      receiveAmount: { amount: receive, symbol: asset.symbol },
      fiatValue: { amount: fiatValue, currency: 'NGN' },
      requiresManualReview: true,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
  }
  // POST /crypto/withdrawals/quote → { symbol, network, units }. Returns the
  // in-asset network fee + net receive preview (server re-computes at fill time).
  try {
    return mapWithdrawalQuote(
      unwrap<WithdrawalQuoteWire>(
        await api.post('/api/v1/crypto/withdrawals/quote', {
          symbol: draft.symbol,
          network: draft.networkId,
          units: draft.amount,
        }),
      ),
    );
  } catch (err) {
    throw toCryptoError(err);
  }
}

/** Initiate a withdrawal — server-side pre-check + Idempotency-Key + provider ref. */
export async function initiateWithdrawal(
  draft: WithdrawalDraft,
  quote: WithdrawalQuote,
  idempotencyKey: string,
): Promise<WithdrawalResult> {
  if (USE_MOCK) {
    await delay(1200);
    const addr = MOCK_ADDRESSES.find((a) => a.id === draft.addressId);
    // Manual-review terminal state for MVP (never broadcast straight away).
    return {
      id: `wd_${Date.now()}`,
      reference: `PMX-WD-${Date.now().toString().slice(-6)}`,
      symbol: quote.symbol,
      status: 'WithdrawalPendingReview',
      amount: quote.amount,
      networkFee: quote.networkFee,
      address: addr?.address ?? '',
      networkName: quote.networkName,
      providerReference: `CU-${Date.now().toString().slice(-5)}-WD`,
      idempotencyKey,
      createdAt: new Date().toISOString(),
    };
  }
  // POST /crypto/withdrawals → { symbol, address_id, units, fee_kobo }. The server
  // validates the address is a saved, active, whitelisted destination (allow-list),
  // debits+parks the holding units (no mint), charges the fiat fee to revenue, and
  // parks the request at pending_review. The member path STOPS there: a compliance
  // officer approves the row before anything is dispatched to the provider, so this
  // call never broadcasts. Idempotency-Key makes the POST retry-safe; the step-up PIN
  // is verified centrally on the review screen before this is reached, because the
  // endpoint itself takes no credential.
  try {
    const w = unwrap<WithdrawalWire>(
      await api.post(
        '/api/v1/crypto/withdrawals',
        {
          symbol: quote.symbol,
          address_id: draft.addressId,
          units: draft.amount,
          fee_kobo: quote.paymaxFee.amount,
        },
        { headers: { 'Idempotency-Key': idempotencyKey } },
      ),
    );
    return { ...mapWithdrawal(w), idempotencyKey };
  } catch (err) {
    throw toCryptoError(err);
  }
}
