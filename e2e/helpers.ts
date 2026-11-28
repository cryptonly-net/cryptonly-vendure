import type { CreateInvoiceApiKeyRequest, Invoice, InvoiceStatus } from '@cryptonly/sdk';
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
let apiOrigin = API_BASE;
let apiPrefix = '';

/** Points the API mocks at another base URL, e.g. one passed as the plugin's `apiUrl`. */
export function useApiBase(url: string) {
    const parsed = new URL(url);
    apiOrigin = parsed.origin;
    apiPrefix = parsed.pathname.replace(/\/+$/, '');
}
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

/**
 * Mocks one `POST /invoice` and returns the request body it received once the call is made.
 */
export function mockCreateInvoice(): { id: string; body: () => CreateInvoiceApiKeyRequest } {
    const id = `inv_${++invoiceCounter}`;
    let received: CreateInvoiceApiKeyRequest | undefined;
    nock(apiOrigin)
        .post(`${apiPrefix}/invoice`, body => {
            received = body as CreateInvoiceApiKeyRequest;
            return true;
        })
        .matchHeader('x-tenant-api-key', API_KEY)
        .reply(201, () => {
            const invoice = makeInvoice(id, received!);
            invoices.set(id, invoice);
            return { data: invoice };
        });
    return {
        id,
        body: () => {
            if (!received) {
                throw new Error(`POST /invoice for ${id} was not called`);
            }
            return received;
        },
    };
}

/** Mocks `GET /invoice?id=` returning the invoice with the given status. */
export function mockGetInvoice(id: string, status: InvoiceStatus | string, times = 1) {
    return nock(apiOrigin)
        .get(`${apiPrefix}/invoice`)
        .query({ id })
        .times(times)
        .reply(200, () => ({ data: setStatus(id, status) }));
}

export function mockCancelInvoice(id: string) {
    return nock(apiOrigin).post(`${apiPrefix}/invoice/cancel`).query({ id }).reply(204);
}

export function setStatus(id: string, status: InvoiceStatus | string): Invoice {
    const invoice = invoices.get(id);
    if (!invoice) {
        throw new Error(`Unknown invoice ${id}`);
    }
    const updated = { ...invoice, status: status as InvoiceStatus };
    invoices.set(id, updated);
    return updated;
}

function makeInvoice(id: string, body: CreateInvoiceApiKeyRequest): Invoice {
    return {
        id,
        accountId: 'acc_test',
        orderId: body.orderId,
        amount: body.amount ?? 0,
        fiatCurrencyCode: body.fiatCurrencyCode,
        items: [],
        status: 'created' as InvoiceStatus,
        description: body.description,
        number: body.number,
        webhookUrl: body.webhookUrl,
        successUrl: body.successUrl,
        failedUrl: body.failedUrl,
        returnUrl: body.returnUrl,
        customPayload: body.customPayload,
        expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        createdAt: new Date().toISOString(),
        paymentPageUrl: `https://sandbox-payments.cryptonly.net/invoice/token_${id}`,
    };
}

export interface WebhookOptions {
    port: number;
    channelToken: string;
    paymentMethodId: string;
    signature?: string | null;
    event?: string;
}

/** Posts a webhook for the invoice, signed like Cryptonly does unless told otherwise. */
export async function sendWebhook(invoice: Invoice, options: WebhookOptions): Promise<Response> {
    const body = JSON.stringify({
        event: options.event ?? 'invoice.statusChanged',
        data: invoice,
        timestamp: new Date().toISOString(),
    });
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    const signature =
        options.signature === undefined
            ? createHmac('sha256', SIGNING_KEY).update(body).digest('hex')
            : options.signature;
    if (signature !== null) {
        headers['x-webhook-signature'] = signature;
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
