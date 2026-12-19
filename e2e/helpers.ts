import type { CreateInvoiceParams, Invoice, InvoiceStatus, Payment } from '@cryptonly/sdk';
import { SimpleGraphQLClient } from '@vendure/testing';
import { createHmac } from 'crypto';
import nock from 'nock';

import {
    ADD_ITEM,
    ELIGIBLE_SHIPPING_METHODS,
    SET_CUSTOMER,
    SET_SHIPPING_ADDRESS,
    SET_SHIPPING_METHOD,
    TRANSITION_TO_STATE,
} from './graphql';

export const API_BASE = 'https://sandbox-api-merchant.cryptonly.net';
export const API_KEY = 'test-api-key';
export const SIGNING_KEY = 'a'.repeat(64);

export interface TestOrder {
    id: string;
    code: string;
    state: string;
    totalWithTax: number;
    currencyCode: string;
    payments: Array<{
        id: string;
        state: string;
        amount: number;
        method: string;
        transactionId: string;
        errorMessage: string | null;
        metadata: Record<string, any>;
    }>;
}

/** Invoices created through the mocked API, by id. */
export const invoices = new Map<string, Invoice>();
let invoiceCounter = 0;
let eventCounter = 0;

/** Invoice ids are UUIDs in API v2. */
function nextInvoiceId(): string {
    return `00000000-0000-4000-8000-${String(++invoiceCounter).padStart(12, '0')}`;
}

/**
 * Mocks one `POST /v2/invoices` and returns the request body it received once the call is made.
 */
export function mockCreateInvoice(): { id: string; body: () => CreateInvoiceParams } {
    const id = nextInvoiceId();
    let received: CreateInvoiceParams | undefined;
    nock(API_BASE)
        .post('/v2/invoices', body => {
            received = body as CreateInvoiceParams;
            return true;
        })
        .matchHeader('authorization', `Bearer ${API_KEY}`)
        .matchHeader('x-cryptonly-plugin-name', 'vendure')
        .matchHeader('x-cryptonly-plugin-version', '2.0.0')
        .reply(201, () => {
            const invoice = makeInvoice(id, received!);
            invoices.set(id, invoice);
            return { data: invoice };
        });
    return {
        id,
        body: () => {
            if (!received) {
                throw new Error(`POST /v2/invoices for ${id} was not called`);
            }
            return received;
        },
    };
}

/**
 * Mocks `GET /v2/invoices/:id` returning the invoice with the given status, or with the given
 * changes.
 */
export function mockGetInvoice(id: string, change: InvoiceStatus | string | Partial<Invoice>, times = 1) {
    return nock(API_BASE)
        .get(`/v2/invoices/${id}`)
        .matchHeader('authorization', `Bearer ${API_KEY}`)
        .times(times)
        .reply(200, () => ({ data: updateInvoice(id, change) }));
}

/** Mocks `POST /v2/invoices/:id/cancel` accepting the cancel. */
export function mockCancelInvoice(id: string) {
    return nock(API_BASE)
        .post(`/v2/invoices/${id}/cancel`)
        .reply(200, () => ({ data: updateInvoice(id, 'cancelled') }));
}

/** Mocks `POST /v2/invoices/:id/cancel` refusing it: a payment arrived. */
export function mockCancelRefused(id: string) {
    return nock(API_BASE)
        .post(`/v2/invoices/${id}/cancel`)
        .reply(409, apiError('invoice.cannotCancel', 'The invoice is no longer waiting for a payment.'));
}

export function apiError(code: string, message: string) {
    return { error: { code, message, requestId: 'req_test' } };
}

/** Sets the status of a mocked invoice, or applies other changes to it. */
export function updateInvoice(id: string, change: InvoiceStatus | string | Partial<Invoice>): Invoice {
    const invoice = invoices.get(id);
    if (!invoice) {
        throw new Error(`Unknown invoice ${id}`);
    }
    const patch = typeof change === 'string' ? { status: change as InvoiceStatus } : change;
    const updated = { ...invoice, ...patch, updatedAt: new Date().toISOString() };
    invoices.set(id, updated);
    return updated;
}

/** The changes of a short payment: `paid` of the amount arrived, the rest is due. */
export function shortPayment(id: string, paid: string): Partial<Invoice> {
    const invoice = invoices.get(id)!;
    const due = (Number(invoice.amount) - Number(paid)).toFixed(2);
    return {
        status: 'partially_paid_waiting',
        paid,
        due,
        payments: [testPayment(paid, invoice.currency)],
    };
}

/** The changes of an invoice paid in full. */
export function fullPayment(id: string): Partial<Invoice> {
    const invoice = invoices.get(id)!;
    return {
        status: 'paid',
        paid: invoice.amount,
        due: '0',
        paidAt: new Date().toISOString(),
        payments: [testPayment(invoice.amount, invoice.currency), ...invoice.payments],
    };
}

function testPayment(value: string, currency: string): Payment {
    const hash = createHmac('sha256', 'tx').update(String(++eventCounter)).digest('hex');
    return {
        id: `00000000-0000-4000-9000-${String(eventCounter).padStart(12, '0')}`,
        status: 'completed',
        channel: 'address',
        asset: 'USDT',
        network: 'tron',
        address: 'TXYZ1234567890',
        txHash: hash,
        rate: '1',
        expected: value,
        expectedBreakdown: { invoice: value, networkFee: '0', commission: '0', conversionCommission: '0' },
        afterExpiry: false,
        received: value,
        networkFee: { amount: '0', value: '0', paidBy: 'customer' },
        commission: null,
        net: null,
        conversion: null,
        credited: null,
        valueCurrency: currency,
        createdAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
    };
}

function makeInvoice(id: string, body: CreateInvoiceParams): Invoice {
    const now = new Date().toISOString();
    return {
        id,
        accountId: '00000000-0000-4000-a000-000000000001',
        reference: body.reference ?? null,
        number: body.number ?? null,
        status: 'created',
        statusReason: null,
        amount: body.amount ?? '0',
        currency: body.currency,
        paid: '0',
        due: body.amount ?? '0',
        overpaid: '0',
        commissionPaidBy: body.commissionPaidBy ?? 'merchant',
        underpaymentTolerance: '0.001',
        description: body.description ?? null,
        items: [],
        customerId: null,
        metadata: body.metadata ?? {},
        urls: {
            payment: `https://sandbox-payments.cryptonly.net/invoice/token_${id}`,
            x402: null,
            webhook: body.urls?.webhook ?? null,
            success: body.urls?.success ?? null,
            failure: body.urls?.failure ?? null,
            return: body.urls?.return ?? null,
        },
        payments: [],
        createdVia: 'api',
        apiVersion: 2,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        paidAt: null,
        createdAt: now,
        updatedAt: now,
    };
}

export interface WebhookOptions {
    port: number;
    channelToken: string;
    paymentMethodId: string;
    /** A signature header to send instead of the right one; null sends none. */
    signature?: string | null;
    event?: string;
    /** A test webhook, as the dashboard sends. */
    test?: boolean;
    /** Send the body and signature of an API v1 webhook. */
    v1?: boolean;
    /** Send this body as it is. */
    rawBody?: string;
}

/** Signs a body like Cryptonly does for API v2: `t=<unix time>,v1=<HMAC of "t.body">`. */
export function signV2(body: string, key = SIGNING_KEY, time = Math.floor(Date.now() / 1000)): string {
    const signature = createHmac('sha256', key).update(`${time}.${body}`).digest('hex');
    return `t=${time},v1=${signature}`;
}

/** Posts a webhook for the invoice, signed like Cryptonly does unless told otherwise. */
export async function sendWebhook(invoice: Invoice, options: WebhookOptions): Promise<Response> {
    let body: string;
    let signature: string;
    if (options.v1) {
        body = JSON.stringify({
            event: options.event ?? 'invoice.statusChanged',
            data: { id: invoice.id, status: invoice.status },
            timestamp: new Date().toISOString(),
        });
        signature = createHmac('sha256', SIGNING_KEY).update(body).digest('hex');
    } else {
        body =
            options.rawBody ??
            JSON.stringify({
                id: `evt_${++eventCounter}`,
                event: options.event ?? 'invoice.statusChanged',
                apiVersion: 2,
                test: options.test ?? false,
                createdAt: new Date().toISOString(),
                data: { previousStatus: 'created', invoice },
            });
        signature = signV2(body);
    }
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const header = options.signature === undefined ? signature : options.signature;
    if (header !== null) {
        headers['x-webhook-signature'] = header;
    }
    return fetch(
        `http://localhost:${options.port}/payments/cryptonly/${options.channelToken}/${options.paymentMethodId}`,
        { method: 'POST', headers, body },
    );
}

/** Starts a fresh guest checkout and moves it to ArrangingPayment. */
export async function checkoutToArrangingPayment(
    shopClient: SimpleGraphQLClient,
    productVariantId = 'T_1',
): Promise<TestOrder> {
    await shopClient.asAnonymousUser();
    await expectOk(shopClient.query(ADD_ITEM, { productVariantId, quantity: 1 }), 'addItemToOrder');
    await expectOk(
        shopClient.query(SET_CUSTOMER, {
            input: { emailAddress: 'guest@example.com', firstName: 'Ada', lastName: 'Lovelace' },
        }),
        'setCustomerForOrder',
    );
    await expectOk(
        shopClient.query(SET_SHIPPING_ADDRESS, {
            input: { streetLine1: '1 Main Street', city: 'Vienna', postalCode: '1010', countryCode: 'AT' },
        }),
        'setOrderShippingAddress',
    );
    const { eligibleShippingMethods } = await shopClient.query(ELIGIBLE_SHIPPING_METHODS);
    await expectOk(
        shopClient.query(SET_SHIPPING_METHOD, { id: [eligibleShippingMethods[0].id] }),
        'setOrderShippingMethod',
    );
    return transitionTo(shopClient, 'ArrangingPayment');
}

export async function transitionTo(shopClient: SimpleGraphQLClient, state: string): Promise<TestOrder> {
    const { transitionOrderToState } = await shopClient.query(TRANSITION_TO_STATE, { state });
    if (!transitionOrderToState || transitionOrderToState.errorCode) {
        throw new Error(`Transition to ${state} failed: ${JSON.stringify(transitionOrderToState)}`);
    }
    return transitionOrderToState;
}

async function expectOk(result: Promise<Record<string, any>>, field: string) {
    const value = (await result)[field];
    if (!value || value.errorCode) {
        throw new Error(`${field} failed: ${JSON.stringify(value)}`);
    }
}

/** Strips the `T_` prefix the test id strategy adds to ids in API responses. */
export function internalId(apiId: string): string {
    return apiId.replace(/^T_/, '');
}
