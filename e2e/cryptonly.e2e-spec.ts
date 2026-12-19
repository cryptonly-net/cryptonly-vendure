import { LanguageCode } from '@vendure/common/lib/generated-types';
import { DefaultLogger, LogLevel, mergeConfig } from '@vendure/core';
import {
    createTestEnvironment,
    registerInitializer,
    SimpleGraphQLClient,
    SqljsInitializer,
    testConfig,
    TestServer,
} from '@vendure/testing';
import nock from 'nock';
import path from 'path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { CryptonlyPlugin } from '../src';
import { toMajorUnits } from '../src/utils';
import { initialData } from './fixtures/initial-data';
import {
    ACTIVE_CHANNEL,
    ACTIVE_ORDER,
    ADD_PAYMENT,
    ADMIN_ORDER,
    CANCEL_PAYMENT,
    CREATE_PAYMENT_METHOD,
    SETTLE_PAYMENT,
    UPDATE_PAYMENT_METHOD,
} from './graphql';
import {
    API_BASE,
    API_KEY,
    apiError,
    checkoutToArrangingPayment,
    fullPayment,
    internalId,
    invoices,
    mockCancelInvoice,
    mockCancelRefused,
    mockCreateInvoice,
    mockGetInvoice,
    sendWebhook,
    shortPayment,
    SIGNING_KEY,
    signV2,
    TestOrder,
    transitionTo,
    updateInvoice,
    WebhookOptions,
} from './helpers';

registerInitializer('sqljs', new SqljsInitializer(path.join(__dirname, '__data__')));

const PORT = 3105;
const HOST = 'https://shop.example.com';

const methodArgs = (commissionPaidBy = 'account') => [
    { name: 'apiKey', value: API_KEY },
    { name: 'webhookSigningKey', value: SIGNING_KEY },
    { name: 'sandbox', value: 'true' },
    { name: 'expiresInMinutes', value: '60' },
    { name: 'returnUrl', value: `${HOST}/order/{orderCode}` },
    { name: 'commissionPaidBy', value: commissionPaidBy },
];

describe('Cryptonly plugin', () => {
    let server: TestServer;
    let adminClient: SimpleGraphQLClient;
    let shopClient: SimpleGraphQLClient;
    let channelToken: string;
    let paymentMethodId: string;

    const webhook = (
        invoiceId: string,
        extra: Partial<Pick<WebhookOptions, 'signature' | 'event' | 'test' | 'v1' | 'rawBody'>> & {
            token?: string;
            methodId?: string;
        } = {},
    ) =>
        sendWebhook(invoices.get(invoiceId)!, {
            ...extra,
            port: PORT,
            channelToken: extra.token ?? channelToken,
            paymentMethodId: extra.methodId ?? paymentMethodId,
        });

    const adminOrder = async (id: string): Promise<TestOrder> => {
        const { order } = await adminClient.query(ADMIN_ORDER, { id });
        return order;
    };

    const payWithCryptonly = async () => {
        const { addPaymentToOrder } = await shopClient.query(ADD_PAYMENT, {
            input: { method: 'cryptonly', metadata: { amount: 1, status: 'paid' } },
        });
        return addPaymentToOrder;
    };

    /** Checkout + addPaymentToOrder with a mocked invoice; returns the order and invoice id. */
    const startPayment = async (productVariantId?: string) => {
        await checkoutToArrangingPayment(shopClient, productVariantId);
        const created = mockCreateInvoice();
        const order: TestOrder = await payWithCryptonly();
        return { order, invoiceId: created.id, body: created.body };
    };

    const setCommissionPaidBy = (value: string) =>
        adminClient.query(UPDATE_PAYMENT_METHOD, {
            input: { id: paymentMethodId, handler: { code: 'cryptonly', arguments: methodArgs(value) } },
        });

    beforeAll(async () => {
        nock.disableNetConnect();
        nock.enableNetConnect(host => host.startsWith('localhost') || host.startsWith('127.0.0.1'));

        const config = mergeConfig(testConfig, {
            apiOptions: { port: PORT },
            logger: new DefaultLogger({ level: LogLevel.Error }),
            plugins: [CryptonlyPlugin.init({ host: HOST })],
        });
        ({ server, adminClient, shopClient } = createTestEnvironment(config));
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/products.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        const { activeChannel } = await adminClient.query(ACTIVE_CHANNEL);
        channelToken = activeChannel.token;

        const { createPaymentMethod } = await adminClient.query(CREATE_PAYMENT_METHOD, {
            input: {
                code: 'cryptonly',
                enabled: true,
                handler: { code: 'cryptonly', arguments: methodArgs() },
                translations: [{ languageCode: LanguageCode.en, name: 'Crypto (Cryptonly)' }],
            },
        });
        paymentMethodId = internalId(createPaymentMethod.id);
    });

    afterEach(() => {
        const pending = nock.pendingMocks();
        nock.cleanAll();
        expect(pending, 'all mocked Cryptonly API calls are made').toEqual([]);
    });

    afterAll(async () => {
        nock.enableNetConnect();
        await server?.destroy();
    });

    describe('creating a payment', () => {
        let order: TestOrder;
        let invoiceId: string;

        it('creates an invoice and a pending payment', async () => {
            const started = await startPayment();
            order = started.order;
            invoiceId = started.invoiceId;

            expect(order.state).toBe('ArrangingPayment');
            expect(order.payments).toHaveLength(1);
            const [payment] = order.payments;
            expect(payment.state).toBe('Created');
            expect(payment.transactionId).toBe(invoiceId);
            expect(payment.amount).toBe(order.totalWithTax);

            const body = started.body();
            expect(body.amount).toBe(toMajorUnits(order.totalWithTax, 2));
            expect(Number(body.amount)).toBe(order.totalWithTax / 100);
            expect(body.currency).toBe(order.currencyCode);
            expect(body.number).toBe(order.code);
            expect(body.description).toBe(`Order ${order.code}`);
            expect(body.reference).toMatch(new RegExp(`^${order.code}-[0-9a-z]+$`));
            expect(body.urls).toEqual({
                webhook: `${HOST}/payments/cryptonly/${channelToken}/${paymentMethodId}`,
                // one return page for every outcome
                return: `${HOST}/order/${order.code}`,
                success: `${HOST}/order/${order.code}`,
                failure: `${HOST}/order/${order.code}`,
            });
            expect(body.expiresInMinutes).toBe(60);
            expect(body.metadata).toEqual({ orderCode: order.code, channelToken, paymentMethodId });
            // left to the Cryptonly account
            expect(body).not.toHaveProperty('commissionPaidBy');

            // the Shop API shows only the public part; the Admin API has all of it
            expect((await adminOrder(order.id)).payments[0].metadata).toMatchObject({
                invoiceId,
                reference: body.reference,
                status: 'created',
                amount: body.amount,
                currency: order.currencyCode,
                due: body.amount,
                sandbox: true,
                payments: [],
            });
        });

        it('exposes only public metadata to the Shop API', async () => {
            const { activeOrder } = await shopClient.query(ACTIVE_ORDER);
            const invoice = invoices.get(invoiceId)!;
            expect(activeOrder.payments[0].metadata).toEqual({
                public: {
                    paymentPageUrl: `https://sandbox-payments.cryptonly.net/invoice/token_${invoiceId}`,
                    invoiceId,
                    expiresAt: invoice.expiresAt,
                    due: invoice.amount,
                    status: 'created',
                },
            });
        });

        it('does not create a second invoice while one is open', async () => {
            const result = await payWithCryptonly();
            expect(result.errorCode).toBe('PAYMENT_FAILED_ERROR');
            expect(result.paymentErrorMessage).toMatch(/already has an open Cryptonly invoice/);
        });

        it('rejects webhooks with a missing, wrong or expired signature', async () => {
            updateInvoice(invoiceId, 'paid');
            const body = JSON.stringify({ id: 'evt_x', event: 'invoice.statusChanged', apiVersion: 2 });
            const stale = signV2(body, SIGNING_KEY, Math.floor(Date.now() / 1000) - 3600);
            for (const extra of [
                { signature: null },
                { signature: `t=${Math.floor(Date.now() / 1000)},v1=${'ab'.repeat(32)}` },
                { signature: signV2(body, 'b'.repeat(64)), rawBody: body },
                { signature: stale, rawBody: body },
            ]) {
                const res = await webhook(invoiceId, extra);
                expect(res.status).toBe(400);
                expect(await res.text()).toBe('Invalid signature');
            }
            const current = await adminOrder(order.id);
            expect(current.payments.find(p => p.transactionId === invoiceId)?.state).toBe('Created');
        });

        it('rejects a signed body that is not JSON', async () => {
            const res = await webhook(invoiceId, { rawBody: 'not json' });
            expect(res.status).toBe(400);
            expect(await res.text()).toBe('Invalid body');
        });

        it('rejects webhooks for an unknown channel or payment method', async () => {
            expect((await webhook(invoiceId, { token: 'unknown-channel' })).status).toBe(404);
            expect((await webhook(invoiceId, { methodId: '999' })).status).toBe(404);
        });

        it('answers the dashboard test webhook without touching the order', async () => {
            // no API call is mocked: the test event is not looked up
            const res = await webhook(invoiceId, { test: true });
            expect(res.status).toBe(200);
            const current = await adminOrder(order.id);
            expect(current.payments[0].state).toBe('Created');
        });

        it('ignores an API v1 webhook', async () => {
            const res = await webhook(invoiceId, { v1: true });
            expect(res.status).toBe(200);
            expect(await res.text()).toBe('Ignored');
            const current = await adminOrder(order.id);
            expect(current.payments[0].state).toBe('Created');
        });

        it('ignores other event types', async () => {
            const res = await webhook(invoiceId, { event: 'withdrawal.statusChanged' });
            expect(res.status).toBe(200);
            expect(await res.text()).toBe('Ignored');
        });

        it('does not settle when the API says the invoice is not paid', async () => {
            // the signed webhook says paid, the live invoice is still being processed
            updateInvoice(invoiceId, 'paid');
            const live = mockGetInvoice(invoiceId, 'processing');
            const res = await webhook(invoiceId);
            expect(res.status).toBe(200);
            expect(live.isDone()).toBe(true);

            const current = await adminOrder(order.id);
            const payment = current.payments.find(p => p.transactionId === invoiceId)!;
            expect(payment.state).toBe('Created');
            expect(payment.metadata.status).toBe('processing');
            expect(current.state).toBe('ArrangingPayment');
        });

        it('ignores an invoice that belongs to another payment method', async () => {
            const invoice = invoices.get(invoiceId)!;
            mockGetInvoice(invoiceId, {
                status: 'paid',
                metadata: { ...invoice.metadata, paymentMethodId: '42' },
            });
            const res = await webhook(invoiceId);
            expect(res.status).toBe(200);
            expect(await res.text()).toBe('Ignored');
            updateInvoice(invoiceId, { status: 'processing', metadata: invoice.metadata });

            const current = await adminOrder(order.id);
            expect(current.payments[0].state).toBe('Created');
        });

        it('refuses a manual settle while the invoice is unpaid', async () => {
            mockGetInvoice(invoiceId, 'processing');
            const current = await adminOrder(order.id);
            const payment = current.payments.find(p => p.transactionId === invoiceId)!;
            const { settlePayment } = await adminClient.query(SETTLE_PAYMENT, { id: payment.id });
            expect(settlePayment.errorCode).toBe('SETTLE_PAYMENT_ERROR');
            expect(settlePayment.paymentErrorMessage).toMatch(/is processing/);
            const after = await adminOrder(order.id);
            expect(after.payments.find(p => p.transactionId === invoiceId)?.state).toBe('Created');
        });

        it('settles the payment when the invoice is paid', async () => {
            // one lookup by the webhook, one by settlePayment
            mockGetInvoice(invoiceId, fullPayment(invoiceId), 2);
            const res = await webhook(invoiceId);
            expect(res.status).toBe(200);

            const current = await adminOrder(order.id);
            const payment = current.payments.find(p => p.transactionId === invoiceId)!;
            expect(payment.state).toBe('Settled');
            expect(payment.metadata.status).toBe('paid');
            expect(payment.metadata.due).toBe('0');
            expect(payment.metadata.payments).toEqual([
                expect.objectContaining({ asset: 'USDT', network: 'tron', status: 'completed' }),
            ]);
            expect(payment.metadata.public.status).toBe('paid');
            expect(current.state).toBe('PaymentSettled');
        });

        it('ignores a repeated paid webhook', async () => {
            mockGetInvoice(invoiceId, 'paid');
            const res = await webhook(invoiceId);
            expect(res.status).toBe(200);
            const current = await adminOrder(order.id);
            expect(current.payments.filter(p => p.state === 'Settled')).toHaveLength(1);
            expect(current.state).toBe('PaymentSettled');
        });
    });

    it('settles an overpaid invoice', async () => {
        const { order, invoiceId } = await startPayment();
        mockGetInvoice(invoiceId, 'overpaid', 2);
        expect((await webhook(invoiceId)).status).toBe(200);
        const current = await adminOrder(order.id);
        expect(current.state).toBe('PaymentSettled');
        expect(current.payments[0].metadata.status).toBe('overpaid');
    });

    it.each(['cancelled', 'expired', 'failed'])(
        'declines the payment and reopens the order when the invoice is %s',
        async status => {
            const { order, invoiceId } = await startPayment();
            mockGetInvoice(invoiceId, status);
            expect((await webhook(invoiceId)).status).toBe(200);

            const current = await adminOrder(order.id);
            expect(current.state).toBe('AddingItems');
            expect(current.payments[0].state).toBe('Declined');
            expect(current.payments[0].metadata.status).toBe(status);

            // the customer can try again and gets a new invoice for the full amount
            await transitionTo(shopClient, 'ArrangingPayment');
            const retry = mockCreateInvoice();
            const retried: TestOrder = await payWithCryptonly();
            expect(retried.state).toBe('ArrangingPayment');
            const open = retried.payments.find(p => p.state === 'Created')!;
            expect(open.transactionId).toBe(retry.id);
            expect(open.amount).toBe(retried.totalWithTax);
            expect(retry.body().reference).not.toBe(invoices.get(invoiceId)!.reference);
        },
    );

    it('flags a short payment that can no longer be completed for review without settling it', async () => {
        const { order, invoiceId } = await startPayment();
        mockGetInvoice(invoiceId, { ...shortPayment(invoiceId, '1.00'), status: 'partially_paid' });
        expect((await webhook(invoiceId)).status).toBe(200);
        const current = await adminOrder(order.id);
        expect(current.state).toBe('ArrangingPayment');
        expect(current.payments[0].state).toBe('Created');
        expect(current.payments[0].metadata.needsReview).toBe(true);
        expect(current.payments[0].metadata.reviewReason).toBe('Invoice partially_paid');
    });

    describe('short payment the customer completes', () => {
        let order: TestOrder;
        let invoiceId: string;

        it('keeps the payment pending while the rest is due', async () => {
            ({ order, invoiceId } = await startPayment());
            mockGetInvoice(invoiceId, shortPayment(invoiceId, '1.00'));
            expect((await webhook(invoiceId)).status).toBe(200);

            const current = await adminOrder(order.id);
            expect(current.state).toBe('ArrangingPayment');
            const [payment] = current.payments;
            expect(payment.state).toBe('Created');
            expect(payment.metadata.status).toBe('partially_paid_waiting');
            expect(payment.metadata.paid).toBe('1.00');
            expect(payment.metadata.needsReview).toBeUndefined();

            // the storefront sees what is left and where to pay it
            const { activeOrder } = await shopClient.query(ACTIVE_ORDER);
            expect(activeOrder.payments[0].metadata.public).toMatchObject({
                status: 'partially_paid_waiting',
                due: invoices.get(invoiceId)!.due,
                paymentPageUrl: invoices.get(invoiceId)!.urls.payment,
            });
        });

        it('does not cancel the invoice when the order goes back to AddingItems', async () => {
            // only the lookup is mocked: a cancel call would fail the test
            mockGetInvoice(invoiceId, 'partially_paid_waiting');
            const reopened = await transitionTo(shopClient, 'AddingItems');
            expect(reopened.state).toBe('AddingItems');

            const current = await adminOrder(order.id);
            expect(current.payments[0].state).toBe('Created');
            expect(current.payments[0].metadata.invoiceClosed).toBeUndefined();
        });

        it('refuses an admin cancel', async () => {
            mockGetInvoice(invoiceId, 'partially_paid_waiting');
            const { cancelPayment } = await adminClient.query(CANCEL_PAYMENT, { id: order.payments[0].id });
            expect(cancelPayment.errorCode).toBe('CANCEL_PAYMENT_ERROR');
            expect(cancelPayment.paymentErrorMessage).toMatch(
                /partially_paid_waiting and has received funds/,
            );
            expect((await adminOrder(order.id)).payments[0].state).toBe('Created');
        });

        it('settles the payment and places the order once the rest is paid', async () => {
            mockGetInvoice(invoiceId, fullPayment(invoiceId), 2);
            expect((await webhook(invoiceId)).status).toBe(200);

            const current = await adminOrder(order.id);
            expect(current.payments[0].state).toBe('Settled');
            expect(current.payments[0].metadata.payments).toHaveLength(2);
            expect(current.state).toBe('PaymentSettled');
        });
    });

    describe('fee payer', () => {
        afterAll(async () => {
            await setCommissionPaidBy('account');
        });

        it.each(['customer', 'merchant'])(
            'sends commissionPaidBy %s when the method sets it',
            async value => {
                await setCommissionPaidBy(value);
                const { order, body } = await startPayment();
                expect(body().commissionPaidBy).toBe(value);
                expect((await adminOrder(order.id)).payments[0].metadata.commissionPaidBy).toBe(value);
            },
        );
    });

    describe('leaving checkout', () => {
        let order: TestOrder;
        let invoiceId: string;

        it('cancels the open invoice when the order goes back to AddingItems', async () => {
            ({ order, invoiceId } = await startPayment());
            mockGetInvoice(invoiceId, 'created');
            mockCancelInvoice(invoiceId);

            const reopened = await transitionTo(shopClient, 'AddingItems');
            expect(reopened.state).toBe('AddingItems');
            const current = await adminOrder(order.id);
            expect(current.payments[0].state).toBe('Cancelled');
            expect(current.payments[0].metadata.invoiceClosed).toBe(true);
            expect(current.payments[0].metadata.status).toBe('cancelled');
        });

        it('flags a payment that is paid after it was cancelled', async () => {
            mockGetInvoice(invoiceId, 'paid');
            expect((await webhook(invoiceId)).status).toBe(200);
            const current = await adminOrder(order.id);
            expect(current.payments[0].state).toBe('Cancelled');
            expect(current.payments[0].metadata.needsReview).toBe(true);
            expect(current.state).toBe('AddingItems');
        });

        it('starts a new invoice on the next checkout attempt', async () => {
            await transitionTo(shopClient, 'ArrangingPayment');
            const retry = mockCreateInvoice();
            const result: TestOrder = await payWithCryptonly();
            expect(result.payments.find(p => p.state === 'Created')?.transactionId).toBe(retry.id);
        });
    });

    describe('admin cancel', () => {
        it('cancels the invoice of a pending payment', async () => {
            const { order, invoiceId } = await startPayment();
            mockGetInvoice(invoiceId, 'created');
            mockCancelInvoice(invoiceId);
            const { cancelPayment } = await adminClient.query(CANCEL_PAYMENT, { id: order.payments[0].id });
            expect(cancelPayment.state).toBe('Cancelled');
        });

        it('does not cancel an invoice that has received funds', async () => {
            const { order, invoiceId } = await startPayment();
            mockGetInvoice(invoiceId, 'paid');
            const { cancelPayment } = await adminClient.query(CANCEL_PAYMENT, { id: order.payments[0].id });
            expect(cancelPayment.errorCode).toBe('CANCEL_PAYMENT_ERROR');
            expect(cancelPayment.paymentErrorMessage).toMatch(/has received funds/);
            const current = await adminOrder(order.id);
            expect(current.payments[0].state).toBe('Created');
        });

        it('keeps the payment when Cryptonly refuses the cancel', async () => {
            const { order, invoiceId } = await startPayment();
            // a payment arrives between the lookup and the cancel
            mockGetInvoice(invoiceId, 'created');
            mockCancelRefused(invoiceId);
            mockGetInvoice(invoiceId, shortPayment(invoiceId, '1.00'));
            const { cancelPayment } = await adminClient.query(CANCEL_PAYMENT, { id: order.payments[0].id });
            expect(cancelPayment.errorCode).toBe('CANCEL_PAYMENT_ERROR');
            expect(cancelPayment.paymentErrorMessage).toMatch(/has received funds/);
            const current = await adminOrder(order.id);
            expect(current.payments[0].state).toBe('Created');
            expect(current.payments[0].metadata.invoiceClosed).toBeUndefined();
            expect(current.payments[0].metadata.status).toBe('partially_paid_waiting');
        });
    });

    it('reports API errors to the storefront', async () => {
        await checkoutToArrangingPayment(shopClient);
        nock(API_BASE).post('/v2/invoices').reply(401, apiError('auth.invalidApiKey', 'Invalid API key'));
        const result = await payWithCryptonly();
        expect(result.errorCode).toBe('PAYMENT_FAILED_ERROR');
        expect(result.paymentErrorMessage).toMatch(/^Cryptonly: .*Invalid API key/);
    });

    it('returns 503 so Cryptonly retries when the invoice lookup fails', async () => {
        const { invoiceId } = await startPayment();
        // the first attempt and the client's one retry
        nock(API_BASE).get(`/v2/invoices/${invoiceId}`).times(2).reply(502, 'Bad gateway');
        expect((await webhook(invoiceId)).status).toBe(503);
    });

    it('ignores an invoice the API does not know', async () => {
        const { invoiceId } = await startPayment();
        nock(API_BASE)
            .get(`/v2/invoices/${invoiceId}`)
            .reply(404, apiError('invoice.notFound', 'Invoice not found'));
        const res = await webhook(invoiceId);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('Ignored');
    });
});
