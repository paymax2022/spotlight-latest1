// Shared checkout payments: a uniform "pay with wallet OR card (Paystack)" flow
// any module can drop into its pay/confirm action.
// Usage in a module:
//   // on the pay button:
export { default as PaymentSheet } from './PaymentSheet';
export { usePurchasePayment } from './usePurchasePayment';
export type { PurchaseController, PurchaseRequest, PayMethod, PayPhase } from './usePurchasePayment';
export { startCardTopup, getTopupStatus, waitForTopup } from './api';
export type { TopupStatus } from './api';
// Direct Paystack gateway (Inline SDK) — charges an amount, not a wallet top-up.
export { usePaystackGateway } from './usePaystackGateway';
export {
  PAYSTACK_PUBLIC_KEY,
  PAYSTACK_ALL_CHANNELS,
  buildPaystackChargePayload,
  extractAccessCode,
} from './paystackGateway';
export type {
  PaystackChargeArgs,
  PaystackChannel,
  PaystackGatewayController,
  PaystackMetaField,
} from './paystackGateway';
// Server-initialized in-app checkout (resume) + auto-return to a status screen.
export { useGatewayCheckout } from './useGatewayCheckout';
export type {
  GatewayCheckoutController,
  GatewayCheckoutRequest,
  GatewayInitResult,
  GatewayPhase,
} from './useGatewayCheckout';
