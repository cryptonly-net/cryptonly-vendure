import { LanguageCode } from '@vendure/common/lib/generated-types';
import {
    DefaultEncryptionStrategy,
    DefaultLogger,
    LogLevel,
    mergeConfig,
    PaymentMethod,
    TransactionalConnection,
} from '@vendure/core';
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
import { ACTIVE_CHANNEL, ADD_PAYMENT, ADMIN_ORDER, CREATE_PAYMENT_METHOD } from './graphql';
import {
    API_BASE,
    API_KEY,
    checkoutToArrangingPayment,
    internalId,
    invoices,
    mockCreateInvoice,
    mockGetInvoice,
    sendWebhook,
    SIGNING_KEY,
    useApiBase,
} from './helpers';

registerInitializer('sqljs', new SqljsInitializer(path.join(__dirname, '__data__')));

const PORT = 3106;
const API_URL = 'https://cryptonly-mock.example.com/merchant-api';

describe('Cryptonly plugin with encrypted secrets and a custom API URL', () => {
    let server: TestServer;
    let adminClient: SimpleGraphQLClient;
    let shopClient: SimpleGraphQLClient;
    let channelToken: string;
    let paymentMethodId: string;

    beforeAll(async () => {
        useApiBase(API_URL);
        nock.disableNetConnect();
        nock.enableNetConnect(host => host.startsWith('localhost') || host.startsWith('127.0.0.1'));

        const config = mergeConfig(testConfig, {
            apiOptions: { port: PORT },
            logger: new DefaultLogger({ level: LogLevel.Error }),
            systemOptions: {
                encryptionStrategy: new DefaultEncryptionStrategy({ secret: 'e2e-'.repeat(10) }),
            },
            plugins: [
                CryptonlyPlugin.init({
                    host: 'https://shop.example.com',
                    encryptSecrets: true,
                    apiUrl: API_URL,
                }),
            ],
        });
        ({ server, adminClient, shopClient } = createTestEnvironment(config));
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/products.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        channelToken = (await adminClient.query(ACTIVE_CHANNEL)).activeChannel.token;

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
        expect(pending).toEqual([]);
    });

    afterAll(async () => {
        useApiBase(API_BASE);
        nock.enableNetConnect();
        await server?.destroy();
    });

    it('stores the credentials encrypted', async () => {
        const connection = server.app.get(TransactionalConnection);
        const method = await connection.rawConnection.getRepository(PaymentMethod).findOneByOrFail({
            id: paymentMethodId,
        });
        const stored = Object.fromEntries(method.handler.args.map(a => [a.name, a.value]));
        expect(stored.apiKey).toMatch(/^enc:/);
        expect(stored.webhookSigningKey).toMatch(/^enc:/);
        expect(stored.sandbox).toBe('true');
    });

    it('uses the decrypted credentials for invoices and webhooks', async () => {
        await checkoutToArrangingPayment(shopClient);
        // the mock only matches the plain API key, on the custom API URL
        const created = mockCreateInvoice();
        const { addPaymentToOrder } = await shopClient.query(ADD_PAYMENT, {
            input: { method: 'cryptonly', metadata: {} },
        });
        expect(addPaymentToOrder.payments[0].state).toBe('Created');

        mockGetInvoice(created.id, 'paid', 2);
        const res = await sendWebhook(invoices.get(created.id)!, {
            port: PORT,
            channelToken,
            paymentMethodId,
        });
        expect(res.status).toBe(200);

        const { order } = await adminClient.query(ADMIN_ORDER, { id: addPaymentToOrder.id });
        expect(order.state).toBe('PaymentSettled');
    });
});
