import { InvoiceStatus, type Invoice } from '@cryptonly/sdk';

import type { CryptonlyCustomPayload, InvoiceOutcome } from './types';

/**
 * Converts an integer amount in minor units (as stored by Vendure) to the decimal amount
 * Cryptonly expects, e.g. `12345` with precision 2 becomes `123.45`.
 */
export function toMajorUnits(amount: number, precision: number): number {
    if (!Number.isInteger(amount) || amount < 0) {
        throw new Error(`Invalid amount: ${amount}`);
    }
    if (!Number.isInteger(precision) || precision < 0) {
        throw new Error(`Invalid money precision: ${precision}`);
    }
    return Number((amount / 10 ** precision).toFixed(precision));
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
 * Cryptonly requires a unique `orderId` per invoice. A Vendure order can need more than one
 * invoice (for example after the first one expired), so a short time-based suffix is added.
 */
export function buildInvoiceOrderId(orderCode: string, now: number = Date.now()): string {
    return `${orderCode}-${now.toString(36)}`;
}

export function buildCustomPayload(payload: CryptonlyCustomPayload): string {
    return JSON.stringify(payload);
}

export function parseCustomPayload(value: string | null | undefined): CryptonlyCustomPayload | undefined {
    if (!value) {
        return undefined;
    }
    try {
        const parsed = JSON.parse(value) as Partial<CryptonlyCustomPayload>;
        if (
            typeof parsed.orderCode === 'string' &&
            typeof parsed.channelToken === 'string' &&
            typeof parsed.paymentMethodId === 'string'
        ) {
            return {
                orderCode: parsed.orderCode,
                channelToken: parsed.channelToken,
                paymentMethodId: parsed.paymentMethodId,
            };
        }
    } catch {
        // not a payload created by this plugin
    }
    return undefined;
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
        case InvoiceStatus.SUSPENDED:
            return 'review';
        default:
            return 'pending';
    }
}

/** Invoice fields kept in the (admin-only) payment metadata. */
export function invoiceSnapshot(invoice: Invoice): Record<string, unknown> {
    const snapshot: Record<string, unknown> = {
        invoiceId: invoice.id,
        invoiceOrderId: invoice.orderId,
        invoiceStatus: invoice.status,
        invoiceAmount: invoice.amount,
        fiatCurrencyCode: invoice.fiatCurrencyCode,
        expiresAt: invoice.expiresAt,
    };
    const optional: Array<keyof Invoice> = [
        'cryptoCurrencyCode',
        'cryptoAmountExpected',
        'cryptoAmountReceived',
        'txHash',
        'paidAt',
    ];
    for (const key of optional) {
        if (invoice[key] != null) {
            snapshot[key] = invoice[key];
        }
    }
    return snapshot;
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
