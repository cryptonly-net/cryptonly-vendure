import { InvoiceStatus } from '@cryptonly/sdk';
import { describe, expect, it } from 'vitest';

import { CryptonlyPlugin } from './cryptonly.plugin';
import {
    buildCustomPayload,
    buildInvoiceOrderId,
    buildWebhookUrl,
    fillUrlTemplate,
    invoiceOutcome,
    isPublicHttpsUrl,
    normalizeCurrencyCode,
    parseCustomPayload,
    supportsSecretArgs,
    toMajorUnits,
} from './utils';

describe('toMajorUnits', () => {
    it('converts minor units using the money precision', () => {
        expect(toMajorUnits(12345, 2)).toBe(123.45);
        expect(toMajorUnits(99, 2)).toBe(0.99);
        expect(toMajorUnits(1, 2)).toBe(0.01);
        expect(toMajorUnits(1000, 0)).toBe(1000);
        expect(toMajorUnits(12345, 3)).toBe(12.345);
    });

    it('avoids floating point noise', () => {
        expect(toMajorUnits(1999 * 3, 2)).toBe(59.97);
        expect(toMajorUnits(10000001, 2)).toBe(100000.01);
    });

    it('rejects invalid amounts', () => {
        expect(() => toMajorUnits(-1, 2)).toThrow();
        expect(() => toMajorUnits(1.5, 2)).toThrow();
        expect(() => toMajorUnits(100, -1)).toThrow();
    });
});

describe('normalizeCurrencyCode', () => {
    it('upper-cases ISO codes', () => {
        expect(normalizeCurrencyCode('usd')).toBe('USD');
        expect(normalizeCurrencyCode(' EUR ')).toBe('EUR');
    });

    it('rejects anything else', () => {
        expect(() => normalizeCurrencyCode('US')).toThrow();
        expect(() => normalizeCurrencyCode(undefined)).toThrow();
    });
});

describe('isPublicHttpsUrl', () => {
    it.each(['https://shop.example.com', 'https://abc-123.ngrok-free.app/', 'https://api.shop.co.uk:8443'])(
        'accepts %s',
        url => expect(isPublicHttpsUrl(url)).toBe(true),
    );

    it.each([
        'http://shop.example.com',
        'https://localhost:3000',
        'https://app.localhost',
        'https://127.0.0.1',
        'https://10.0.0.5',
        'https://[::1]',
        'https://intranet',
        'not a url',
        '',
    ])('rejects %s', url => expect(isPublicHttpsUrl(url)).toBe(false));
});

describe('buildWebhookUrl', () => {
    it('joins host, channel token and payment method id', () => {
        expect(buildWebhookUrl('https://shop.example.com/', 'tok en', 3)).toBe(
            'https://shop.example.com/payments/cryptonly/tok%20en/3',
        );
    });
});

describe('fillUrlTemplate', () => {
    it('replaces every {orderCode}', () => {
        expect(fillUrlTemplate('https://shop.example.com/order/{orderCode}?c={orderCode}', 'AB12')).toBe(
            'https://shop.example.com/order/AB12?c=AB12',
        );
    });

    it('returns undefined for an empty template', () => {
        expect(fillUrlTemplate('  ', 'AB12')).toBeUndefined();
        expect(fillUrlTemplate(undefined, 'AB12')).toBeUndefined();
    });
});

describe('buildInvoiceOrderId', () => {
    it('adds a time-based suffix to the order code', () => {
        expect(buildInvoiceOrderId('AB12', 1_700_000_000_000)).toBe('AB12-loyw3v28');
        expect(buildInvoiceOrderId('AB12', 1)).not.toBe(buildInvoiceOrderId('AB12', 2));
    });
});

describe('custom payload', () => {
    it('round-trips', () => {
        const payload = { orderCode: 'AB12', channelToken: 'default', paymentMethodId: '1' };
        expect(parseCustomPayload(buildCustomPayload(payload))).toEqual(payload);
    });

    it('ignores foreign payloads', () => {
        expect(parseCustomPayload('{"session_id":"x"}')).toBeUndefined();
        expect(parseCustomPayload('not json')).toBeUndefined();
        expect(parseCustomPayload(undefined)).toBeUndefined();
    });
});

describe('invoiceOutcome', () => {
    it.each([
        [InvoiceStatus.PAID, 'settle'],
        [InvoiceStatus.OVERPAID, 'settle'],
        [InvoiceStatus.CANCELLED, 'decline'],
        [InvoiceStatus.EXPIRED, 'decline'],
        [InvoiceStatus.FAILED, 'decline'],
        [InvoiceStatus.PARTIALLY_PAID, 'review'],
        [InvoiceStatus.SUSPENDED, 'review'],
        [InvoiceStatus.CREATED, 'pending'],
        [InvoiceStatus.PROCESSING, 'pending'],
        ['something_new', 'pending'],
    ])('%s → %s', (status, outcome) => expect(invoiceOutcome(status)).toBe(outcome));
});

describe('supportsSecretArgs', () => {
    it('detects the encryption strategy Vendure 3.8 added', () => {
        expect(supportsSecretArgs({ encryptionStrategy: {} })).toBe(true);
        expect(supportsSecretArgs({ encryptionStrategy: undefined })).toBe(true);
        expect(supportsSecretArgs({ healthChecks: [] })).toBe(false);
    });
});

describe('CryptonlyPlugin.init', () => {
    it('requires a public https host', () => {
        expect(() => CryptonlyPlugin.init({ host: 'http://localhost:3000' })).toThrow(/public https/);
        expect(() => CryptonlyPlugin.init({ host: '' })).toThrow(/public https/);
    });

    it('trims a trailing slash', () => {
        CryptonlyPlugin.init({ host: 'https://shop.example.com/' });
        expect(CryptonlyPlugin.options.host).toBe('https://shop.example.com');
    });
});
