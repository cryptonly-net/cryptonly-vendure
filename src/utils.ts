import { InvoiceStatus, type FeePayer, type Invoice, type Metadata } from '@cryptonly/sdk';

import type { CryptonlyInvoiceMetadata, InvoiceOutcome } from './types';

/**
 * Converts an integer amount in minor units (as stored by Vendure) to the exact decimal string
 * Cryptonly expects, e.g. `12345` with precision 2 becomes `"123.45"`. Trailing zeros of the
 * fraction are dropped (`12300` becomes `"123"`), so the amount also fits currencies that
 * Cryptonly prices without decimals, such as JPY.
 */
export function toMajorUnits(amount: number, precision: number): string {
    if (!Number.isSafeInteger(amount) || amount < 0) {
        throw new Error(`Invalid amount: ${amount}`);
    }
    if (!Number.isInteger(precision) || precision < 0) {
        throw new Error(`Invalid money precision: ${precision}`);
    }
    const digits = String(amount).padStart(precision + 1, '0');
    const whole = digits.slice(0, digits.length - precision);
    const fraction = digits.slice(digits.length - precision).replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole;
}

export function normalizeCurrencyCode(code: string | undefined): string {
    const currency = (code || '').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
        throw new Error(`Invalid currency "${code ?? ''}": expected a 3-letter ISO 4217 code.`);
    }
    return currency;
}

/**
 * Cryptonly only delivers webhooks to public `https://` hostnames, so localhost, raw IP
 * addresses and single-label hosts are rejected.
 */
export function isPublicHttpsUrl(url: string): boolean {
    let parsed: URL;
    try {
        parsed = new URL((url || '').trim());
    } catch {
        return false;
    }
    if (parsed.protocol !== 'https:') {
        return false;
    }
    const host = parsed.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.localhost')) {
        return false;
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(':') || host.startsWith('[')) {
        return false;
    }
    return /\.[a-z]{2,}$/i.test(host);
}

/** Whether the value is an absolute `http://` or `https://` URL. */
export function isHttpUrl(url: string): boolean {
    try {
        const { protocol } = new URL((url || '').trim());
        return protocol === 'https:' || protocol === 'http:';
    } catch {
        return false;
    }
}

export function buildWebhookUrl(
    host: string,
    channelToken: string,
    paymentMethodId: string | number,
): string {
    const base = host.trim().replace(/\/+$/, '');
    return `${base}/payments/cryptonly/${encodeURIComponent(channelToken)}/${encodeURIComponent(
        String(paymentMethodId),
    )}`;
}

/** Replaces every `{orderCode}` placeholder in a redirect URL template. */
export function fillUrlTemplate(template: string | undefined, orderCode: string): string | undefined {
    const trimmed = (template || '').trim();
    if (!trimmed) {
        return undefined;
    }
    return trimmed.replace(/\{orderCode\}/g, encodeURIComponent(orderCode));
}

/**
 * A Cryptonly `reference` is unique within the account. A Vendure order can need more than one
 * invoice (for example after the first one expired), so a short time-based suffix is added.
 */
export function buildInvoiceReference(orderCode: string, now: number = Date.now()): string {
    return `${orderCode}-${now.toString(36)}`;
}

export function buildInvoiceMetadata(values: CryptonlyInvoiceMetadata): Metadata {
    return {
        orderCode: values.orderCode,
        channelToken: values.channelToken,
        paymentMethodId: values.paymentMethodId,
    };
}

/** Reads the metadata this plugin put on an invoice; undefined for any other invoice. */
export function parseInvoiceMetadata(
    metadata: Metadata | null | undefined,
): CryptonlyInvoiceMetadata | undefined {
    if (
        !metadata ||
        typeof metadata.orderCode !== 'string' ||
        typeof metadata.channelToken !== 'string' ||
        typeof metadata.paymentMethodId !== 'string'
    ) {
        return undefined;
    }
    return {
        orderCode: metadata.orderCode,
        channelToken: metadata.channelToken,
        paymentMethodId: metadata.paymentMethodId,
    };
}

/** The `commissionPaidBy` arg as the API takes it; undefined leaves it to the account setting. */
export function normalizeCommissionPaidBy(value: unknown): FeePayer | undefined {
    return value === 'merchant' || value === 'customer' ? value : undefined;
}

export function invoiceOutcome(status: InvoiceStatus | string): InvoiceOutcome {
    switch (status) {
        case InvoiceStatus.PAID:
        case InvoiceStatus.OVERPAID:
            return 'settle';
        case InvoiceStatus.CANCELLED:
        case InvoiceStatus.EXPIRED:
        case InvoiceStatus.FAILED:
            return 'decline';
        case InvoiceStatus.PARTIALLY_PAID:
            return 'review';
        default:
            // created, processing, suspended (a compliance review, which ends paid or failed),
            // partially_paid_waiting (the customer can pay the rest on the same payment page)
            // and statuses this version does not know
            return 'pending';
    }
}

/** Statuses of an invoice that has received a payment, or has one on its way. */
const FUNDED_STATUSES = new Set<string>([
    InvoiceStatus.PROCESSING,
    InvoiceStatus.PARTIALLY_PAID_WAITING,
    InvoiceStatus.PARTIALLY_PAID,
    InvoiceStatus.PAID,
    InvoiceStatus.OVERPAID,
    InvoiceStatus.SUSPENDED,
]);

/**
 * Whether money has arrived on the invoice, or is on its way. Such an invoice must not be
 * cancelled: a partly paid one waits for the rest on the same payment page.
 */
export function hasReceivedFunds(invoice: Pick<Invoice, 'status' | 'payments'>): boolean {
    return (
        FUNDED_STATUSES.has(invoice.status) ||
        (invoice.payments ?? []).some(p => p.status === 'completed' || p.status === 'suspended')
    );
}

/** Invoice fields kept in the (admin-only) payment metadata. */
export function invoiceSnapshot(invoice: Invoice): Record<string, unknown> {
    return {
        invoiceId: invoice.id,
        reference: invoice.reference,
        status: invoice.status,
        amount: invoice.amount,
        currency: invoice.currency,
        paid: invoice.paid,
        due: invoice.due,
        overpaid: invoice.overpaid,
        commissionPaidBy: invoice.commissionPaidBy,
        expiresAt: invoice.expiresAt,
        paidAt: invoice.paidAt,
        payments: (invoice.payments ?? []).map(p => ({
            asset: p.asset,
            network: p.network,
            txHash: p.txHash,
            status: p.status,
        })),
    };
}

/**
 * Invoice fields the Shop API can read, under `payment.metadata.public`. A storefront sends the
 * customer to `paymentPageUrl`, also to pay the rest of a short payment (`due`).
 */
export function publicInvoiceFields(invoice: Invoice): Record<string, unknown> {
    return {
        paymentPageUrl: invoice.urls.payment,
        invoiceId: invoice.id,
        expiresAt: invoice.expiresAt,
        due: invoice.due,
        status: invoice.status,
    };
}

/**
 * Vendure added encrypted (`secret`) config args in 3.8, together with
 * `systemOptions.encryptionStrategy`. Older versions ignore the flag, which would leave the
 * credentials in plain text while the config says they are encrypted.
 */
export function supportsSecretArgs(systemOptions: object): boolean {
    return 'encryptionStrategy' in systemOptions;
}

export function errorMessage(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}
