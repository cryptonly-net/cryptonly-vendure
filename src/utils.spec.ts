import { InvoiceStatus, type Invoice } from '@cryptonly/sdk';
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

import { PLUGIN_VERSION } from './constants';
import { cryptonlyArgs } from './cryptonly-args';
import { CryptonlyPlugin } from './cryptonly.plugin';
import {
    buildInvoiceMetadata,
    buildInvoiceReference,
    buildWebhookUrl,
    fillUrlTemplate,
    hasReceivedFunds,
    invoiceOutcome,
    invoiceSnapshot,
    isHttpUrl,
    isPublicHttpsUrl,
    normalizeCommissionPaidBy,
    normalizeCurrencyCode,
    parseInvoiceMetadata,
    publicInvoiceFields,
    supportsSecretArgs,
    toMajorUnits,
} from './utils';

describe('toMajorUnits', () => {
    it('converts minor units to an exact decimal string using the money precision', () => {
        expect(toMajorUnits(12345, 2)).toBe('123.45');
        expect(toMajorUnits(99, 2)).toBe('0.99');
        expect(toMajorUnits(1, 2)).toBe('0.01');
        expect(toMajorUnits(1000, 0)).toBe('1000');
        expect(toMajorUnits(12345, 3)).toBe('12.345');
        expect(toMajorUnits(0, 2)).toBe('0');
    });

    it('drops trailing zeros of the fraction', () => {
        expect(toMajorUnits(12340, 2)).toBe('123.4');
        expect(toMajorUnits(123400, 2)).toBe('1234');
        expect(toMajorUnits(1000, 3)).toBe('1');
    });

    it('avoids floating point noise', () => {
        expect(toMajorUnits(1999 * 3, 2)).toBe('59.97');
        expect(toMajorUnits(10000001, 2)).toBe('100000.01');
        expect(toMajorUnits(Number.MAX_SAFE_INTEGER, 2)).toBe('90071992547409.91');
    });

    it('rejects invalid amounts', () => {
        expect(() => toMajorUnits(-1, 2)).toThrow();
        expect(() => toMajorUnits(1.5, 2)).toThrow();
        expect(() => toMajorUnits(Number.MAX_SAFE_INTEGER + 1, 2)).toThrow();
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

describe('isHttpUrl', () => {
    it.each(['http://localhost:8000', 'https://api.example.com/'])('accepts %s', url =>
        expect(isHttpUrl(url)).toBe(true),
    );

    it.each(['ftp://example.com', 'localhost:8000', ''])('rejects %s', url =>
        expect(isHttpUrl(url)).toBe(false),
    );
});

describe('buildInvoiceReference', () => {
    it('adds a time-based suffix to the order code', () => {
        expect(buildInvoiceReference('AB12', 1_700_000_000_000)).toBe('AB12-loyw3v28');
        expect(buildInvoiceReference('AB12', 1)).not.toBe(buildInvoiceReference('AB12', 2));
    });
});

describe('invoice metadata', () => {
    it('round-trips', () => {
        const values = { orderCode: 'AB12', channelToken: 'default', paymentMethodId: '1' };
        expect(parseInvoiceMetadata(buildInvoiceMetadata(values))).toEqual(values);
    });

    it('ignores invoices this plugin did not create', () => {
        expect(parseInvoiceMetadata({ session_id: 'x' })).toBeUndefined();
        expect(parseInvoiceMetadata({ orderCode: 'AB12', channelToken: 'default' })).toBeUndefined();
        expect(parseInvoiceMetadata({})).toBeUndefined();
        expect(parseInvoiceMetadata(null)).toBeUndefined();
        expect(parseInvoiceMetadata(undefined)).toBeUndefined();
    });
});

describe('normalizeCommissionPaidBy', () => {
    it('passes merchant and customer through', () => {
        expect(normalizeCommissionPaidBy('merchant')).toBe('merchant');
        expect(normalizeCommissionPaidBy('customer')).toBe('customer');
    });

    it.each(['account', '', undefined, null, 'Customer'])('leaves %s to the account setting', value =>
        expect(normalizeCommissionPaidBy(value)).toBeUndefined(),
    );

    it('offers every value in the Dashboard select, with the account setting as default', () => {
        const arg = cryptonlyArgs.commissionPaidBy;
        expect(arg.ui.options.map(o => o.value)).toEqual(['account', 'merchant', 'customer']);
        expect(arg.defaultValue).toBe('account');
        expect(arg.ui.options.every(o => o.value !== '')).toBe(true);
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
        [InvoiceStatus.SUSPENDED, 'pending'],
        [InvoiceStatus.CREATED, 'pending'],
        [InvoiceStatus.PROCESSING, 'pending'],
        [InvoiceStatus.PARTIALLY_PAID_WAITING, 'pending'],
        ['something_new', 'pending'],
    ])('%s → %s', (status, outcome) => expect(invoiceOutcome(status)).toBe(outcome));
});

describe('hasReceivedFunds', () => {
    it.each([
        [InvoiceStatus.PROCESSING, true],
        [InvoiceStatus.PARTIALLY_PAID_WAITING, true],
        [InvoiceStatus.PARTIALLY_PAID, true],
        [InvoiceStatus.PAID, true],
        [InvoiceStatus.OVERPAID, true],
        [InvoiceStatus.SUSPENDED, true],
        [InvoiceStatus.CREATED, false],
        [InvoiceStatus.EXPIRED, false],
        [InvoiceStatus.CANCELLED, false],
        [InvoiceStatus.FAILED, false],
    ])('%s → %s', (status, funded) => expect(hasReceivedFunds({ status, payments: [] })).toBe(funded));

    it('counts a completed payment whatever the invoice status', () => {
        const payments = [{ status: 'completed' }] as Invoice['payments'];
        expect(hasReceivedFunds({ status: InvoiceStatus.EXPIRED, payments })).toBe(true);
    });
});

describe('invoice fields in the payment metadata', () => {
    const invoice = {
        id: 'inv_1',
        reference: 'AB12-x',
        status: InvoiceStatus.PARTIALLY_PAID_WAITING,
        amount: '100.00',
        currency: 'USD',
        paid: '60.00',
        due: '40.00',
        overpaid: '0.00',
        commissionPaidBy: 'customer',
        expiresAt: '2026-12-19T12:00:00.000Z',
        paidAt: null,
        urls: { payment: 'https://payments.example/inv_1' },
        payments: [{ asset: 'USDT', network: 'tron', txHash: '0xabc', status: 'completed', address: 'T123' }],
    } as unknown as Invoice;

    it('keeps the v2 invoice fields and a short list of payments', () => {
        expect(invoiceSnapshot(invoice)).toEqual({
            invoiceId: 'inv_1',
            reference: 'AB12-x',
            status: 'partially_paid_waiting',
            amount: '100.00',
            currency: 'USD',
            paid: '60.00',
            due: '40.00',
            overpaid: '0.00',
            commissionPaidBy: 'customer',
            expiresAt: '2026-12-19T12:00:00.000Z',
            paidAt: null,
            payments: [{ asset: 'USDT', network: 'tron', txHash: '0xabc', status: 'completed' }],
        });
    });

    it('exposes the payment page, status and what is due to the storefront', () => {
        expect(publicInvoiceFields(invoice)).toEqual({
            paymentPageUrl: 'https://payments.example/inv_1',
            invoiceId: 'inv_1',
            expiresAt: '2026-12-19T12:00:00.000Z',
            due: '40.00',
            status: 'partially_paid_waiting',
        });
    });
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

    it('accepts another API host', () => {
        CryptonlyPlugin.init({ host: 'https://shop.example.com', apiBaseUrl: 'http://localhost:8000/' });
        expect(CryptonlyPlugin.options.apiBaseUrl).toBe('http://localhost:8000');
        CryptonlyPlugin.init({ host: 'https://shop.example.com', apiBaseUrl: ' ' });
        expect(CryptonlyPlugin.options.apiBaseUrl).toBeUndefined();
        expect(() =>
            CryptonlyPlugin.init({ host: 'https://shop.example.com', apiBaseUrl: 'localhost:8000' }),
        ).toThrow(/apiBaseUrl/);
    });
});

describe('PLUGIN_VERSION', () => {
    it('matches package.json', () => {
        const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
        expect(PLUGIN_VERSION).toBe(pkg.version);
    });
});
