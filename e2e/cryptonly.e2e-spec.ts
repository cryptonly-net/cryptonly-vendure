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
import { initialData } from './fixtures/initial-data';
import {
    ACTIVE_CHANNEL,
    ACTIVE_ORDER,
    ADD_PAYMENT,
    ADMIN_ORDER,
    CANCEL_PAYMENT,
    CREATE_PAYMENT_METHOD,
    SETTLE_PAYMENT,
} from './graphql';
import {
    API_BASE,
    API_KEY,
    checkoutToArrangingPayment,
    internalId,
    invoices,
    mockCancelInvoice,
    mockCreateInvoice,
    mockGetInvoice,
    sendWebhook,
    setStatus,
    SIGNING_KEY,
    TestOrder,
    transitionTo,
} from './helpers';

registerInitializer('sqljs', new SqljsInitializer(path.join(__dirname, '__data__')));

const PORT = 3105;
const HOST = 'https://shop.example.com';

describe('Cryptonly plugin', () => {
    let server: TestServer;
    let adminClient: SimpleGraphQLClient;
    let shopClient: SimpleGraphQLClient;
    let channelToken: string;
    let paymentMethodId: string;

    const webhook = (
        invoiceId: string,
        extra: { signature?: string | null; token?: string; methodId?: string } = {},
    ) =>
        sendWebhook(invoices.get(invoiceId)!, {
            port: PORT,
            channelToken: extra.token ?? channelToken,
            paymentMethodId: extra.methodId ?? paymentMethodId,
            signature: extra.signature,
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
                handler: {
                    code: 'cryptonly',
                    arguments: [
                        { name: 'apiKey', value: API_KEY },
                        { name: 'webhookSigningKey', value: SIGNING_KEY },
                        { name: 'sandbox', value: 'true' },
                        { name: 'expiresInMinutes', value: '60' },
                        { name: 'successUrl', value: `${HOST}/order/{orderCode}?status=success` },
                        { name: 'returnUrl', value: `${HOST}/checkout` },
                    ],
                },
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
            expect(body.amount).toBe(order.totalWithTax / 100);
            expect(body.fiatCurrencyCode).toBe(order.currencyCode);
            expect(body.number).toBe(order.code);
            expect(body.orderId).toMatch(new RegExp(`^${order.code}-[0-9a-z]+$`));
            expect(body.webhookUrl).toBe(`${HOST}/payments/cryptonly/${channelToken}/${paymentMethodId}`);
            expect(body.successUrl).toBe(`${HOST}/order/${order.code}?status=success`);
            expect(body.returnUrl).toBe(`${HOST}/checkout`);
            expect(body.failedUrl).toBeUndefined();
            expect(body.expiresInMinutes).toBe(60);
            expect(JSON.parse(body.customPayload!)).toEqual({
                orderCode: order.code,
                channelToken,
                paymentMethodId,
            });
        });

        it('exposes only public metadata to the Shop API', async () => {
            const { activeOrder } = await shopClient.query(ACTIVE_ORDER);
            expect(activeOrder.payments[0].metadata).toEqual({
                public: {
                    paymentPageUrl: `https://sandbox-payments.cryptonly.net/invoice/token_${invoiceId}`,
                    invoiceId,
                    expiresAt: invoices.get(invoiceId)!.expiresAt,
                },
            });
        });

        it('does not create a second invoice while one is open', async () => {
            const result = await payWithCryptonly();
            expect(result.errorCode).toBe('PAYMENT_FAILED_ERROR');
            expect(result.paymentErrorMessage).toMatch(/already has an open Cryptonly invoice/);
        });

        it('rejects webhooks with a missing or wrong signature', async () => {
            setStatus(invoiceId, 'paid');
            expect((await webhook(invoiceId, { signature: null })).status).toBe(401);
            expect((await webhook(invoiceId, { signature: 'ab'.repeat(32) })).status).toBe(401);
            const current = await adminOrder(order.id);
            expect(current.payments.find(p => p.transactionId === invoiceId)?.state).toBe('Created');
        });

        it('rejects webhooks for an unknown channel or payment method', async () => {
            expect((await webhook(invoiceId, { token: 'unknown-channel' })).status).toBe(404);
            expect((await webhook(invoiceId, { methodId: '999' })).status).toBe(404);
        });

        it('does not settle when the API says the invoice is not paid', async () => {
            // the signed webhook says paid, the live invoice is still being processed
            setStatus(invoiceId, 'paid');
            const live = mockGetInvoice(invoiceId, 'processing');
            const res = await webhook(invoiceId);
            expect(res.status).toBe(200);
            expect(live.isDone()).toBe(true);

            const current = await adminOrder(order.id);
            const payment = current.payments.find(p => p.transactionId === invoiceId)!;
            expect(payment.state).toBe('Created');
            expect(payment.metadata.invoiceStatus).toBe('processing');
            expect(current.state).toBe('ArrangingPayment');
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
            mockGetInvoice(invoiceId, 'paid', 2);
            const res = await webhook(invoiceId);
            expect(res.status).toBe(200);

            const current = await adminOrder(order.id);
            const payment = current.payments.find(p => p.transactionId === invoiceId)!;
            expect(payment.state).toBe('Settled');
            expect(payment.metadata.invoiceStatus).toBe('paid');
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
        expect(current.payments[0].metadata.invoiceStatus).toBe('overpaid');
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
            expect(current.payments[0].metadata.invoiceStatus).toBe(status);

            // the customer can try again and gets a new invoice for the full amount
            await transitionTo(shopClient, 'ArrangingPayment');
            const retry = mockCreateInvoice();
            const retried: TestOrder = await payWithCryptonly();
            expect(retried.state).toBe('ArrangingPayment');
            const open = retried.payments.find(p => p.state === 'Created')!;
            expect(open.transactionId).toBe(retry.id);
            expect(open.amount).toBe(retried.totalWithTax);
            expect(retry.body().orderId).not.toBe(invoices.get(invoiceId)!.orderId);
        },
    );

    it('flags a partially paid invoice for review without settling it', async () => {
        const { order, invoiceId } = await startPayment();
        mockGetInvoice(invoiceId, 'partially_paid');
        expect((await webhook(invoiceId)).status).toBe(200);
        const current = await adminOrder(order.id);
        expect(current.state).toBe('ArrangingPayment');
        expect(current.payments[0].state).toBe('Created');
        expect(current.payments[0].metadata.needsReview).toBe(true);
        expect(current.payments[0].metadata.reviewReason).toBe('Invoice partially_paid');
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
    });

    it('reports API errors to the storefront', async () => {
        await checkoutToArrangingPayment(shopClient);
        nock(API_BASE)
            .post('/invoice')
            .reply(401, { message: 'Invalid API key', exceptionCode: 'exceptions.auth.invalidApiKey' });
        const result = await payWithCryptonly();
        expect(result.errorCode).toBe('PAYMENT_FAILED_ERROR');
        expect(result.paymentErrorMessage).toMatch(/^Cryptonly: .*Invalid API key/);
    });

    it('returns 503 so Cryptonly retries when the invoice lookup fails', async () => {
        const { invoiceId } = await startPayment();
        nock(API_BASE).get('/invoice').query({ id: invoiceId }).reply(502, 'Bad gateway');
        expect((await webhook(invoiceId)).status).toBe(503);
    });

    it('ignores other event types', async () => {
        const { invoiceId } = await startPayment();
        const res = await sendWebhook(invoices.get(invoiceId)!, {
            port: PORT,
            channelToken,
            paymentMethodId,
            event: 'withdrawal.statusChanged',
        });
        expect(res.status).toBe(200);
    });
});
