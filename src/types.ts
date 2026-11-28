import type { Request } from 'express';

/**
 * @description
 * Options for {@link CryptonlyPlugin}.
 *
 * @category Plugin
 */
export interface CryptonlyPluginOptions {
    /**
     * @description
     * Public origin of the Vendure server, without a trailing slash, for example
     * `https://shop-api.example.com`. Cryptonly sends invoice webhooks to
     * `{host}/payments/cryptonly/{channelToken}/{paymentMethodId}`, so the host must be a public
     * `https://` hostname. During local development use a tunnel such as ngrok.
     */
    host: string;
    /**
     * @description
     * Store the API key and the webhook signing key encrypted at rest and redact them in the
     * Dashboard for administrators without the `ReadSecret` permission.
     *
     * Requires an `EncryptionStrategy` with a key, for example
     * `systemOptions.encryptionStrategy: new DefaultEncryptionStrategy({ secret: process.env.VENDURE_ENCRYPTION_KEY })`.
     * Vendure refuses to start when this is enabled without one.
     *
     * @default false
     */
    encryptSecrets?: boolean;
    /**
     * @description
     * Overrides the Cryptonly merchant API URL for every payment method, for example to run
     * against a mock server in tests. When set, the `sandbox` switch of a payment method has no
     * effect. Leave unset in production.
     */
    apiUrl?: string;
}

/** Payment method args after they have been read from the PaymentMethod. */
export interface CryptonlyMethodArgs {
    apiKey: string;
    webhookSigningKey: string;
    sandbox: boolean;
    expiresInMinutes?: number;
    returnUrl?: string;
    successUrl?: string;
    failedUrl?: string;
}

/** Links an invoice back to the Vendure payment that created it. */
export interface CryptonlyCustomPayload {
    orderCode: string;
    channelToken: string;
    paymentMethodId: string;
}

export type RequestWithRawBody = Request & { rawBody?: Buffer };

/**
 * What the plugin does with a payment for a given invoice status.
 *
 * - `settle`: the invoice is paid in full (or overpaid)
 * - `decline`: the invoice can no longer be paid
 * - `review`: funds may have arrived, but not as expected; a merchant has to decide
 * - `pending`: nothing to do yet
 */
export type InvoiceOutcome = 'settle' | 'decline' | 'review' | 'pending';
