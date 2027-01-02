import type { FeePayer } from '@cryptonly/sdk';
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
     * Needs Vendure 3.8 or later; on older versions the plugin refuses to start with this option.
     *
     * @default false
     */
    encryptSecrets?: boolean;
    /**
     * @description
     * Another Cryptonly API host, for example a local one during development. When it is set,
     * the payment method's Sandbox mode no longer picks the host.
     *
     * @default the Cryptonly API, or its sandbox in Sandbox mode
     */
    apiBaseUrl?: string;
}

/** Payment method args after they have been read from the PaymentMethod. */
export interface CryptonlyMethodArgs {
    apiKey: string;
    webhookSigningKey: string;
    sandbox: boolean;
    expiresInMinutes?: number;
    returnUrl?: string;
    /** Who pays the Cryptonly commission; undefined leaves it to the account setting. */
    commissionPaidBy?: FeePayer;
}

/** The invoice `metadata` that links an invoice back to the Vendure payment that created it. */
export interface CryptonlyInvoiceMetadata {
    orderCode: string;
    channelToken: string;
    paymentMethodId: string;
}

export type RequestWithRawBody = Request & { rawBody?: Buffer };

/**
 * What the plugin does with a payment for a given invoice status.
 *
 * - `settle`: the invoice is paid in full (or overpaid)
 * - `decline`: the invoice can no longer be paid and received nothing
 * - `review`: less than the amount arrived and nothing more can; a merchant has to decide
 * - `pending`: nothing to do yet, including a short payment whose rest the customer can still
 *   pay on the same payment page, and a payment held by a compliance review
 */
export type InvoiceOutcome = 'settle' | 'decline' | 'review' | 'pending';
