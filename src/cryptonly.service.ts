import {
    Cryptonly,
    CryptonlyApiError,
    EVENT_INVOICE_STATUS_CHANGED,
    verifyWebhook,
    type CreateInvoiceParams,
    type Invoice,
} from '@cryptonly/sdk';
import { Inject, Injectable } from '@nestjs/common';
import {
    ChannelNotFoundError,
    ConfigService,
    CreatePaymentErrorResult,
    CreatePaymentResult,
    ID,
    isGraphQlErrorResult,
    Logger,
    Order,
    OrderService,
    Payment,
    PaymentMethod,
    PaymentMethodService,
    RequestContext,
    RequestContextService,
    SettlePaymentErrorResult,
    SettlePaymentResult,
    CancelPaymentErrorResult,
    CancelPaymentResult,
    TransactionalConnection,
} from '@vendure/core';
import type { PaymentState } from '@vendure/core';
import type { Request } from 'express';

import {
    API_MAX_RETRIES,
    API_TIMEOUT_MS,
    APP_NAME,
    CRYPTONLY_HANDLER_CODE,
    CRYPTONLY_PLUGIN_OPTIONS,
    loggerCtx,
    MAX_EXPIRES_IN_MINUTES,
    MIN_EXPIRES_IN_MINUTES,
    PLUGIN_VERSION,
} from './constants';
import type { CryptonlyHandlerArgs } from './cryptonly-args';
import type { CryptonlyPaymentMethodHandler } from './cryptonly.handler';
import type { CryptonlyMethodArgs, CryptonlyPluginOptions } from './types';
import {
    buildInvoiceMetadata,
    buildInvoiceReference,
    buildWebhookUrl,
    errorMessage,
    fillUrlTemplate,
    hasReceivedFunds,
    invoiceOutcome,
    invoiceSnapshot,
    normalizeCommissionPaidBy,
    normalizeCurrencyCode,
    parseInvoiceMetadata,
    publicInvoiceFields,
    toMajorUnits,
} from './utils';

export interface WebhookResult {
    status: number;
    message: string;
}

/**
 * @description
 * Creates, settles and cancels Cryptonly invoices for Vendure payments and processes the
 * invoice webhooks. Exported by {@link CryptonlyPlugin} for custom payment flows.
 *
 * @category Services
 */
@Injectable()
export class CryptonlyService {
    constructor(
        @Inject(CRYPTONLY_PLUGIN_OPTIONS) private readonly options: CryptonlyPluginOptions,
        private readonly configService: ConfigService,
        private readonly connection: TransactionalConnection,
        private readonly orderService: OrderService,
        private readonly paymentMethodService: PaymentMethodService,
        private readonly requestContextService: RequestContextService,
    ) {}

    /**
     * @description
     * Returns a Cryptonly API client for the given payment method args.
     */
    client(args: Pick<CryptonlyMethodArgs, 'apiKey' | 'sandbox'>): Cryptonly {
        return new Cryptonly({
            apiKey: args.apiKey,
            sandbox: Boolean(args.sandbox),
            baseUrl: this.options.apiBaseUrl || undefined,
            timeout: API_TIMEOUT_MS,
            maxRetries: API_MAX_RETRIES,
            appInfo: { name: APP_NAME, version: PLUGIN_VERSION },
        });
    }

    /** @internal Called by the payment method handler. */
    async createPayment(
        ctx: RequestContext,
        order: Order,
        amount: number,
        rawArgs: CryptonlyHandlerArgs,
        method: PaymentMethod,
    ): Promise<CreatePaymentResult | CreatePaymentErrorResult> {
        const args = normalizeArgs(rawArgs);
        const fail = (message: string): CreatePaymentErrorResult => ({
            amount,
            state: 'Error',
            errorMessage: message,
        });

        if (amount <= 0) {
            // Vendure counts a pending (`Created`) payment towards the order total, so a second
            // attempt while an invoice is open arrives here with nothing left to pay.
            const open = order.payments?.find(p => p.method === method.code && p.state === 'Created');
            return fail(
                open
                    ? 'This order already has an open Cryptonly invoice. Send the customer to its paymentPageUrl. Moving the order back to AddingItems cancels the invoice, unless it has received funds.'
                    : 'The order has nothing left to pay.',
            );
        }
        if (!args.apiKey || !args.webhookSigningKey) {
            return fail('The Cryptonly payment method is missing its API key or webhook signing key.');
        }
        if (
            args.expiresInMinutes !== undefined &&
            (args.expiresInMinutes < MIN_EXPIRES_IN_MINUTES || args.expiresInMinutes > MAX_EXPIRES_IN_MINUTES)
        ) {
            return fail(
                `Invoice lifetime must be between ${MIN_EXPIRES_IN_MINUTES} and ${MAX_EXPIRES_IN_MINUTES} minutes.`,
            );
        }

        let invoice: Invoice;
        try {
            const returnUrl = fillUrlTemplate(args.returnUrl, order.code);
            const params: CreateInvoiceParams = {
                amount: toMajorUnits(amount, this.moneyPrecision()),
                currency: normalizeCurrencyCode(order.currencyCode),
                reference: buildInvoiceReference(order.code),
                number: order.code,
                description: `Order ${order.code}`,
                urls: {
                    webhook: buildWebhookUrl(this.options.host, ctx.channel.token, method.id),
                    // One storefront page handles every outcome.
                    return: returnUrl,
                    success: returnUrl,
                    failure: returnUrl,
                },
                expiresInMinutes: args.expiresInMinutes,
                metadata: buildInvoiceMetadata({
                    orderCode: order.code,
                    channelToken: ctx.channel.token,
                    paymentMethodId: String(method.id),
                }),
            };
            if (args.commissionPaidBy) {
                params.commissionPaidBy = args.commissionPaidBy;
            }
            invoice = await this.createInvoice(this.client(args), params, order.code);
        } catch (e) {
            Logger.warn(`Could not create an invoice for order ${order.code}: ${errorMessage(e)}`, loggerCtx);
            return fail(`Cryptonly: ${apiErrorMessage(e)}`);
        }

        Logger.info(`Created invoice ${invoice.id} for order ${order.code}`, loggerCtx);
        return {
            amount,
            state: 'Created',
            transactionId: invoice.id,
            metadata: {
                ...invoiceSnapshot(invoice),
                sandbox: args.sandbox,
                public: publicInvoiceFields(invoice),
            },
        };
    }

    /**
     * The reference carries a time suffix, so it is taken only when two invoices of an order are
     * created within the same millisecond. One more attempt under the next suffix settles that.
     */
    private async createInvoice(client: Cryptonly, params: CreateInvoiceParams, orderCode: string) {
        try {
            return await client.invoices.create(params);
        } catch (e) {
            if (!isApiError(e, 'invoice.referenceTaken')) {
                throw e;
            }
            return client.invoices.create({
                ...params,
                reference: buildInvoiceReference(orderCode, Date.now() + 1),
            });
        }
    }

    /**
     * Settles a payment only when Cryptonly confirms the invoice is paid, so a manual "Settle"
     * in the Dashboard cannot mark an unpaid invoice as settled.
     *
     * @internal Called by the payment method handler.
     */
    async settlePayment(
        ctx: RequestContext,
        payment: Payment,
        rawArgs: CryptonlyHandlerArgs,
    ): Promise<SettlePaymentResult | SettlePaymentErrorResult> {
        const args = normalizeArgs(rawArgs);
        // A temporary API error is thrown rather than returned: a failed settlement would move the
        // payment to `Error`, which cannot be settled any more.
        const invoice = await this.client(args).invoices.get(payment.transactionId);
        const metadata = paymentMetadata(invoice);
        if (invoiceOutcome(invoice.status) === 'settle') {
            return { success: true, metadata };
        }
        return {
            success: false,
            state: payment.state as Exclude<PaymentState, 'Settled'>,
            errorMessage: `The Cryptonly invoice is ${invoice.status}; it can be settled once it is paid.`,
            metadata,
        };
    }

    /**
     * Cancels the invoice of a pending payment. A payment whose invoice has received funds, in
     * full or in part, or has a payment on its way, is not cancelled: a partly paid invoice waits
     * for the rest on the same payment page.
     *
     * @internal Called by the payment method handler.
     */
    async cancelPayment(
        ctx: RequestContext,
        payment: Payment,
        rawArgs: CryptonlyHandlerArgs,
    ): Promise<CancelPaymentResult | CancelPaymentErrorResult> {
        if (payment.state !== 'Created' || payment.metadata?.invoiceClosed === true) {
            return { success: true };
        }
        const refuse = (invoice: Invoice | undefined): CancelPaymentErrorResult => ({
            success: false,
            state: payment.state as Exclude<PaymentState, 'Cancelled'>,
            errorMessage: invoice
                ? `The Cryptonly invoice is ${invoice.status} and has received funds, so it was not cancelled.`
                : 'The Cryptonly invoice has received funds, so it was not cancelled.',
            metadata: invoice ? paymentMetadata(invoice) : undefined,
        });

        let client: Cryptonly | undefined;
        try {
            client = this.client(normalizeArgs(rawArgs));
            const invoice = await client.invoices.get(payment.transactionId);
            if (hasReceivedFunds(invoice)) {
                return refuse(invoice);
            }
            const closed =
                invoiceOutcome(invoice.status) === 'decline'
                    ? invoice
                    : await client.invoices.cancel(payment.transactionId);
            return { success: true, metadata: { ...paymentMetadata(closed), invoiceClosed: true } };
        } catch (e) {
            if (isApiError(e, 'invoice.cannotCancel')) {
                // A payment arrived between the lookup and the cancel.
                const latest = await client?.invoices.get(payment.transactionId).catch(() => undefined);
                return refuse(latest);
            }
            // The payment is cancelled in Vendure regardless. Should the invoice still be paid
            // later, the webhook flags the payment for review instead of settling it.
            Logger.warn(`Could not cancel invoice ${payment.transactionId}: ${errorMessage(e)}`, loggerCtx);
            return { success: true, metadata: { invoiceCancelError: apiErrorMessage(e) } };
        }
    }

    /**
     * @description
     * Cancels the pending Cryptonly payments of an order, so that a new checkout attempt starts
     * with a fresh invoice for the current order total. The plugin calls this when an order
     * leaves `ArrangingPayment` unpaid. A payment whose invoice has received funds stays
     * `Created`: the customer can pay the rest of a short payment on the same payment page.
     */
    async cancelOpenPayments(ctx: RequestContext, orderId: ID): Promise<void> {
        const payments = await this.orderService.getOrderPayments(ctx, orderId);
        for (const payment of payments) {
            if (payment.state !== 'Created' || !(await this.isCryptonlyMethod(ctx, payment.method))) {
                continue;
            }
            const result = await this.orderService.cancelPayment(ctx, payment.id);
            if (isGraphQlErrorResult(result)) {
                Logger.warn(
                    `Payment ${payment.id} (invoice ${payment.transactionId}) was not cancelled: ${resultMessage(
                        result,
                    )}`,
                    loggerCtx,
                );
            } else {
                Logger.info(`Cancelled pending payment for invoice ${payment.transactionId}`, loggerCtx);
            }
        }
    }

    /** @internal Called by the webhook controller. */
    async handleWebhook(
        channelToken: string,
        paymentMethodId: string,
        rawBody: Buffer | undefined,
        signature: string | undefined,
        req: Request,
    ): Promise<WebhookResult> {
        let ctx: RequestContext;
        try {
            ctx = await this.requestContextService.create({
                apiType: 'admin',
                channelOrToken: channelToken,
                req,
            });
        } catch (e) {
            if (e instanceof ChannelNotFoundError) {
                return { status: 404, message: 'Unknown channel' };
            }
            throw e;
        }
        // With a single channel Vendure resolves any token to the default channel.
        if (ctx.channel.token !== channelToken) {
            return { status: 404, message: 'Unknown channel' };
        }

        const method = await this.paymentMethodService.findOne(ctx, paymentMethodId);
        if (!method || method.handler.code !== CRYPTONLY_HANDLER_CODE) {
            return { status: 404, message: 'Unknown payment method' };
        }
        const args = await this.resolveArgs(ctx, method);

        if (!rawBody || rawBody.length === 0) {
            return { status: 400, message: 'Empty body' };
        }
        if (!args.webhookSigningKey) {
            Logger.warn(`Payment method ${method.code} has no webhook signing key`, loggerCtx);
            return { status: 400, message: 'Invalid signature' };
        }
        const verification = verifyWebhook(rawBody, signature, args.webhookSigningKey);
        if (!verification.ok) {
            Logger.warn(
                `Rejected webhook for payment method ${method.code}: ${verification.reason}`,
                loggerCtx,
            );
            return verification.reason === 'invalid_json'
                ? { status: 400, message: 'Invalid body' }
                : { status: 400, message: 'Invalid signature' };
        }
        if (verification.version !== 2) {
            // Invoices of this plugin are created through API v2 and send v2 webhooks only.
            return { status: 200, message: 'Ignored' };
        }
        const { event } = verification;
        if (event.test === true) {
            Logger.info(`Test webhook received for payment method ${method.code}`, loggerCtx);
            return { status: 200, message: 'Ok' };
        }
        if (event.event !== EVENT_INVOICE_STATUS_CHANGED) {
            return { status: 200, message: 'Ignored' };
        }
        const invoiceId = event.data?.invoice?.id;
        if (typeof invoiceId !== 'string' || !invoiceId) {
            return { status: 200, message: 'Ignored' };
        }

        // The signed event is a snapshot; act on the invoice's current status, which also makes
        // late or out-of-order deliveries harmless.
        let invoice: Invoice;
        try {
            invoice = await this.client(args).invoices.get(invoiceId);
        } catch (e) {
            if (isApiError(e, 'invoice.notFound')) {
                Logger.warn(`Invoice ${invoiceId} is not in this Cryptonly account, ignored`, loggerCtx);
                return { status: 200, message: 'Ignored' };
            }
            Logger.error(`Could not fetch invoice ${invoiceId}: ${errorMessage(e)}`, loggerCtx);
            return { status: 503, message: 'Invoice lookup failed' };
        }

        const owner = parseInvoiceMetadata(invoice.metadata);
        if (!owner || owner.channelToken !== channelToken || owner.paymentMethodId !== String(method.id)) {
            Logger.warn(
                `Webhook for invoice ${invoice.id} does not belong to this endpoint, ignored`,
                loggerCtx,
            );
            return { status: 200, message: 'Ignored' };
        }

        try {
            return await this.applyInvoiceStatus(ctx, method, invoice);
        } catch (e) {
            Logger.error(`Error processing webhook for invoice ${invoice.id}: ${errorMessage(e)}`, loggerCtx);
            return { status: 500, message: 'Error processing webhook' };
        }
    }

    private async applyInvoiceStatus(
        outerCtx: RequestContext,
        method: PaymentMethod,
        invoice: Invoice,
    ): Promise<WebhookResult> {
        const found = await this.connection.getRepository(outerCtx, Payment).findOne({
            where: { transactionId: invoice.id, method: method.code },
            relations: ['order'],
        });
        if (!found) {
            Logger.warn(`No payment found for invoice ${invoice.id}, ignored`, loggerCtx);
            return { status: 200, message: 'Ignored' };
        }
        const orderId = found.order.id;

        await this.connection.withTransaction(outerCtx, async ctx => {
            // Serialise deliveries per order. Locking is the first read in the transaction so the
            // reads below see a payment that a concurrent delivery has just committed.
            await this.lockOrder(ctx, orderId);
            const payment = await this.connection.getRepository(ctx, Payment).findOneOrFail({
                where: { id: found.id },
                relations: ['order'],
            });
            const orderCode = payment.order.code;
            const metadata = paymentMetadata(invoice, payment.metadata);

            switch (invoiceOutcome(invoice.status)) {
                case 'settle': {
                    if (payment.state === 'Settled') {
                        await this.saveMetadata(ctx, payment, metadata);
                        return;
                    }
                    const blocker =
                        payment.state !== 'Created' && payment.state !== 'Authorized'
                            ? `the payment was ${payment.state}`
                            : payment.order.state === 'Cancelled'
                              ? 'the order was cancelled'
                              : undefined;
                    if (blocker) {
                        Logger.error(
                            `Invoice ${invoice.id} of order ${orderCode} is ${invoice.status}, but ${blocker}. Review it in the Cryptonly dashboard.`,
                            loggerCtx,
                        );
                        await this.saveMetadata(ctx, payment, {
                            ...metadata,
                            needsReview: true,
                            reviewReason: `Invoice ${invoice.status} after ${blocker}`,
                        });
                        return;
                    }
                    const result = await this.orderService.settlePayment(ctx, payment.id);
                    if (isGraphQlErrorResult(result)) {
                        throw new Error(resultMessage(result));
                    }
                    Logger.info(`Settled payment for invoice ${invoice.id} (order ${orderCode})`, loggerCtx);
                    await this.placeReopenedOrder(ctx, orderId, orderCode);
                    return;
                }
                case 'decline': {
                    await this.saveMetadata(ctx, payment, { ...metadata, invoiceClosed: true });
                    if (payment.state !== 'Created') {
                        return;
                    }
                    const declined = await this.orderService.transitionPaymentToState(
                        ctx,
                        payment.id,
                        'Declined',
                    );
                    if (isGraphQlErrorResult(declined)) {
                        throw new Error(declined.message);
                    }
                    const order = await this.orderService.findOne(ctx, orderId);
                    if (order?.state === 'ArrangingPayment') {
                        const reopened = await this.orderService.transitionToState(
                            ctx,
                            orderId,
                            'AddingItems',
                        );
                        if (isGraphQlErrorResult(reopened)) {
                            Logger.warn(
                                `Order ${orderCode} stays in ArrangingPayment: ${reopened.transitionError}`,
                                loggerCtx,
                            );
                        }
                    }
                    Logger.info(
                        `Declined payment for invoice ${invoice.id} (order ${orderCode}): invoice ${invoice.status}`,
                        loggerCtx,
                    );
                    return;
                }
                case 'review': {
                    Logger.warn(
                        `Invoice ${invoice.id} of order ${orderCode} is ${invoice.status}. Review it in the Cryptonly dashboard.`,
                        loggerCtx,
                    );
                    await this.saveMetadata(ctx, payment, {
                        ...metadata,
                        needsReview: true,
                        reviewReason: `Invoice ${invoice.status}`,
                    });
                    return;
                }
                default:
                    await this.saveMetadata(ctx, payment, metadata);
            }
        });
        return { status: 200, message: 'Ok' };
    }

    /**
     * A partly paid invoice keeps its payment when the order goes back to `AddingItems`. Once the
     * rest is paid and the payment settled, the order is placed: it goes through
     * `ArrangingPayment` to `PaymentSettled`, or waits in `ArrangingPayment` for the rest when
     * the cart grew in the meantime.
     */
    private async placeReopenedOrder(ctx: RequestContext, orderId: ID, orderCode: string): Promise<void> {
        const order = await this.orderService.findOne(ctx, orderId);
        if (order?.state !== 'AddingItems') {
            return;
        }
        for (const state of ['ArrangingPayment', 'PaymentSettled'] as const) {
            const result = await this.orderService.transitionToState(ctx, orderId, state);
            if (isGraphQlErrorResult(result)) {
                Logger.warn(
                    `Order ${orderCode} was not moved to ${state}: ${result.transitionError}`,
                    loggerCtx,
                );
                return;
            }
        }
    }

    private async saveMetadata(ctx: RequestContext, payment: Payment, values: Record<string, unknown>) {
        payment.metadata = { ...payment.metadata, ...values };
        await this.connection.getRepository(ctx, Payment).save(payment, { reload: false });
    }

    /** Row lock on the order. SQLite has no row locks and allows a single writer anyway. */
    private async lockOrder(ctx: RequestContext, orderId: ID): Promise<void> {
        const driver = this.connection.rawConnection.options.type;
        if (driver === 'sqlite' || driver === 'sqljs' || driver === 'better-sqlite3') {
            return;
        }
        await this.connection.getRepository(ctx, Order).findOne({
            where: { id: orderId },
            lock: { mode: 'pessimistic_write' },
        });
    }

    private async isCryptonlyMethod(ctx: RequestContext, methodCode: string): Promise<boolean> {
        try {
            const { handler } = await this.paymentMethodService.getMethodAndOperations(ctx, methodCode);
            return handler.code === CRYPTONLY_HANDLER_CODE;
        } catch {
            return false;
        }
    }

    private async resolveArgs(ctx: RequestContext, method: PaymentMethod): Promise<CryptonlyMethodArgs> {
        const { handler } = await this.paymentMethodService.getMethodAndOperations(ctx, method.code);
        const values = (handler as CryptonlyPaymentMethodHandler<any>).resolveArgs(method.handler.args);
        return normalizeArgs(values as CryptonlyHandlerArgs);
    }

    private moneyPrecision(): number {
        return this.configService.entityOptions.moneyStrategy?.precision ?? 2;
    }
}

/**
 * The invoice as payment metadata: the admin-only snapshot, and the public fields merged into
 * the ones the payment already has.
 */
function paymentMetadata(invoice: Invoice, current?: Record<string, any>): Record<string, unknown> {
    return {
        ...invoiceSnapshot(invoice),
        public: { ...current?.public, ...publicInvoiceFields(invoice) },
    };
}

function normalizeArgs(args: Partial<CryptonlyHandlerArgs>): CryptonlyMethodArgs {
    const expires = Number(args.expiresInMinutes);
    return {
        apiKey: (args.apiKey || '').trim(),
        webhookSigningKey: (args.webhookSigningKey || '').trim(),
        sandbox: args.sandbox === true,
        expiresInMinutes: Number.isFinite(expires) && expires > 0 ? expires : undefined,
        returnUrl: args.returnUrl || undefined,
        commissionPaidBy: normalizeCommissionPaidBy(args.commissionPaidBy),
    };
}

function isApiError(e: unknown, code: string): e is CryptonlyApiError {
    return e instanceof CryptonlyApiError && e.code === code;
}

function resultMessage(result: { message: string; paymentErrorMessage?: string }): string {
    return result.paymentErrorMessage || result.message;
}

function apiErrorMessage(e: unknown): string {
    if (e instanceof CryptonlyApiError) {
        return e.message || `request failed with status ${e.status}`;
    }
    return errorMessage(e);
}
