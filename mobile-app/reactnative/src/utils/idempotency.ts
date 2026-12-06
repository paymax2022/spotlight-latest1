import { useCallback, useRef, useState } from 'react';

export function generateIdempotencyKey(): string {
  return `idem_${Date.now()}_${Math.random().toString(36).substring(2, 12)}`;
}

/**
 * Idempotency key for the crowdfunding CARD rail (issue #5).
 *
 * It is separate from generateIdempotencyKey because the server DERIVES the
 * Paystack transaction reference from this string verbatim
 * (backend/internal/crowdfunding/paystackcheckout/model.go: referenceFor), and
 * Paystack's documented charset — "Only -, ., = and alphanumeric characters are
 * allowed" (https://paystack.com/docs/api/errors/transaction) — has no underscore.
 * An `idem_…` key therefore reaches initialize_transaction and comes back as
 * "Invalid character in transaction reference": the donor cannot pay by card at
 * all. Restaurant learned the same lesson from a live ':' refusal
 * (backend/internal/restaurant/paystackcheckout/reference_test.go:11-14), and the
 * server now refuses such a key up front with invalid_idempotency_key.
 *
 * The shape matches every other card rail in this app — newIdempotencyKey in
 * src/features/crypto/utils/cryptoFormatters.ts:130, and the 'food-order-paystack-'
 * / 'ride-paystack-' keys the food and mobility screens mint: a readable prefix,
 * then '-' separators only.
 *
 * Wallet and ledger mutations keep generateIdempotencyKey(): no gateway reference
 * is derived from those keys, and callers there weld one value across retries.
 */
export function newContributionIdempotencyKey(): string {
  return `crowdfunding-contribute-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Returns an idempotency key that is stable across retries of the SAME logical
 * operation.
 *
 * A key minted per HTTP attempt is useless: if a request times out client-side
 * while the server actually completed the debit, the retry carries a new key,
 * the server sees an unrelated request, and the user is charged twice. The key
 * must therefore identify the operation the user intended — one "send this
 * gift" — not the attempt.
 *
 * Usage: mint once where the user commits to the action (the confirm screen),
 * pass `key` to every attempt, and call `reset()` only after a success, so the
 * next distinct operation gets a fresh key.
 *
 *   const { key, reset } = useIdempotencyKey();
 *   send.mutate({ ...input, idempotencyKey: key }, { onSuccess: () => { reset(); … } });
 *
 * On a retry the server recognises the replayed key and answers 409 rather than
 * posting a second journal.
 */
export function useIdempotencyKey(): { key: string; reset: () => void } {
  const [key, setKey] = useState(generateIdempotencyKey);
  const reset = useCallback(() => setKey(generateIdempotencyKey()), []);
  return { key, reset };
}

/**
 * Ref-based variant for callers outside React state (or where a re-render on
 * reset is unwanted). Same contract: stable until explicitly reset.
 */
export function useIdempotencyKeyRef(): { current: () => string; reset: () => void } {
  const ref = useRef(generateIdempotencyKey());
  const current = useCallback(() => ref.current, []);
  const reset = useCallback(() => { ref.current = generateIdempotencyKey(); }, []);
  return { current, reset };
}
