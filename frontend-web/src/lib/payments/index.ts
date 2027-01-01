import { getRequiredEnv } from '@/lib/config';
import { paystackApiBase } from '@/src/server/payments/paystack-base';

export interface PaystackVerificationResult {
  reference: string;
  amountKobo: number;
  status: string;
  currency: string;
  paidAt: string | null;
  customerEmail: string | null;
}

interface PaystackVerifyResponse {
  status: boolean;
  message: string;
  data?: {
    reference?: string;
    amount?: number;
    status?: string;
    currency?: string;
    paid_at?: string | null;
    customer?: {
      email?: string | null;
    } | null;
  };
}

export async function verifyPaystackTransaction(
  reference: string
): Promise<PaystackVerificationResult> {
  const secretKey = getRequiredEnv('PAYSTACK_SECRET_KEY');

  const response = await fetch(`${paystackApiBase()}/transaction/verify/${encodeURIComponent(reference)}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json',
    },
    cache: 'no-store',
  });

  const payload = (await response.json()) as PaystackVerifyResponse;

  if (!response.ok || !payload.status || !payload.data?.reference) {
    throw new Error(payload.message || 'Unable to verify Paystack transaction');
  }

  return {
    reference: payload.data.reference,
    amountKobo: payload.data.amount ?? 0,
    status: payload.data.status ?? 'unknown',
    currency: payload.data.currency ?? 'NGN',
    paidAt: payload.data.paid_at ?? null,
    customerEmail: payload.data.customer?.email ?? null,
  };
}

type PaystackMetadataField = {
  display_name: string;
  variable_name: string;
  value: string;
};

export type PaystackTransactionConfig = {
  key: string;
  email: string;
  amount: number;
  currency?: string;
  /** Server-minted charge reference — when the backend recorded a payment
   *  intent, THIS is what keys it; letting Paystack mint one would orphan it. */
  reference?: string;
  firstName?: string;
  lastName?: string;
  phone?: string;
  /**
   * Payment options to offer on the checkout. Omitted means Paystack shows every
   * channel enabled on the integration; pass the array to state the intent in
   * code. See `./channels` for the accepted values and the Google Pay pairing.
   */
  channels?: string[];
  metadata?: {
    custom_fields?: PaystackMetadataField[];
  };
  onSuccess?: (transaction: { reference: string; id: number; message: string }) => void;
  onCancel?: () => void;
  onError?: (error: { message: string }) => void;
};

type PaystackPopCallbacks = {
  onSuccess: (transaction: { reference: string; id?: number; message?: string }) => void;
  onCancel: () => void;
  onError: (error: { message: string }) => void;
};

type PaystackConstructor = new () => {
  newTransaction(config: PaystackTransactionConfig): void;
  /** Continue a transaction the server already created via the Initialize API. */
  resumeTransaction(accessCode: string, callbacks: PaystackPopCallbacks): void;
};

/**
 * The access code is the last path segment of an Initialize response's
 * `authorization_url` (`https://checkout.paystack.com/<code>`). Returns null for
 * a missing, malformed or non-Paystack URL so callers can fail loudly instead of
 * opening an empty popup.
 */
export function extractPaystackAccessCode(authorizationUrl: unknown): string | null {
  if (typeof authorizationUrl !== 'string' || !authorizationUrl) return null;
  const [pathPart] = authorizationUrl.replace(/^[a-z]+:\/\//i, '').split(/[?#]/);
  const segments = pathPart.split('/').filter(Boolean);
  if (segments.length < 2 || !segments[0].toLowerCase().includes('paystack.')) return null;
  const code = segments[segments.length - 1].trim();
  return code.length > 0 ? code : null;
}

declare global {
  interface Window {
    PaystackPop?: PaystackConstructor;
  }
}

let paystackScriptPromise: Promise<PaystackConstructor> | null = null;

export function loadPaystackClient(): Promise<PaystackConstructor> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Paystack can only be loaded in the browser'));
  }

  if (window.PaystackPop) {
    return Promise.resolve(window.PaystackPop);
  }

  if (paystackScriptPromise) {
    return paystackScriptPromise;
  }

  paystackScriptPromise = new Promise((resolve, reject) => {
    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[data-paystack-inline="true"]'
    );

    if (existingScript) {
      existingScript.addEventListener('load', () => {
        if (window.PaystackPop) {
          resolve(window.PaystackPop);
          return;
        }

        reject(new Error('Paystack script loaded but SDK was unavailable'));
      });

      existingScript.addEventListener('error', () => {
        reject(new Error('Failed to load Paystack payment SDK'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://js.paystack.co/v2/inline.js';
    script.async = true;
    script.dataset.paystackInline = 'true';

    script.onload = () => {
      if (window.PaystackPop) {
        resolve(window.PaystackPop);
        return;
      }

      reject(new Error('Paystack script loaded but SDK was unavailable'));
    };

    script.onerror = () => {
      reject(new Error('Failed to load Paystack payment SDK'));
    };

    document.head.appendChild(script);
  });

  return paystackScriptPromise;
}
