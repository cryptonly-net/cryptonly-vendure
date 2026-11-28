import { Cryptonly, CryptonlyApiError, verifyInvoiceWebhook, type Invoice } from '@cryptonly/sdk';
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
    CRYPTONLY_HANDLER_CODE,
    CRYPTONLY_PLUGIN_OPTIONS,
    loggerCtx,
    MAX_EXPIRES_IN_MINUTES,
    MIN_EXPIRES_IN_MINUTES,
} from './constants';
import type { CryptonlyHandlerArgs } from './cryptonly-args';
import type { CryptonlyPaymentMethodHandler } from './cryptonly.handler';
import type { CryptonlyMethodArgs, CryptonlyPluginOptions } from './types';
import {
    buildCustomPayload,
    buildInvoiceOrderId,
    buildWebhookUrl,
    errorMessage,
    fillUrlTemplate,
    invoiceOutcome,
    invoiceSnapshot,
    normalizeCurrencyCode,
    parseCustomPayload,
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
                    ? 'This order already has an open Cryptonly invoice. Send the customer to its paymentPageUrl, or move the order back to AddingItems to start a new one.'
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

        const returnUrl = fillUrlTemplate(args.returnUrl, order.code);
        let invoice: Invoice & { paymentPageUrl: string };
        try {
            invoice = await this.client(args).invoice.create({
                amount: toMajorUnits(amount, this.moneyPrecision()),
                fiatCurrencyCode: normalizeCurrencyCode(order.currencyCode),
                orderId: buildInvoiceOrderId(order.code),
                number: order.code,
                description: `Order ${order.code}`,
                webhookUrl: buildWebhookUrl(this.options.host, ctx.channel.token, method.id),
                // One storefront page handles every outcome.
                returnUrl,
                successUrl: returnUrl,
                failedUrl: returnUrl,
                expiresInMinutes: args.expiresInMinutes,
                customPayload: buildCustomPayload({
                    orderCode: order.code,
                    channelToken: ctx.channel.token,
                    paymentMethodId: String(method.id),
                }),
            });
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
                public: {
                    paymentPageUrl: invoice.paymentPageUrl,
                    invoiceId: invoice.id,
                    expiresAt: invoice.expiresAt,
                },
            },
        };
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
        const invoice = await this.client(args).invoice.get({ id: payment.transactionId });
        const metadata = invoiceSnapshot(invoice);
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
     * Cancels the invoice of a pending payment. A payment whose invoice has already received
     * funds is not cancelled.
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
        const args = normalizeArgs(rawArgs);
        const client = this.client(args);
        try {
            const invoice = await client.invoice.get({ id: payment.transactionId });
            const outcome = invoiceOutcome(invoice.status);
            if (outcome === 'settle' || outcome === 'review') {
                return {
                    success: false,
                    state: payment.state as Exclude<PaymentState, 'Cancelled'>,
                    errorMessage: `The Cryptonly invoice is ${invoice.status} and has received funds, so it was not cancelled.`,
                    metadata: invoiceSnapshot(invoice),
                };
            }
            if (outcome !== 'decline') {
                await client.invoice.cancel({ id: payment.transactionId });
            }
            return { success: true, metadata: { invoiceClosed: true } };
        } catch (e) {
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
     * leaves `ArrangingPayment` unpaid.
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
        const verification = verifyInvoiceWebhook(rawBody, signature, args.webhookSigningKey);
        if (!verification.ok) {
            if (verification.reason === 'wrong_event') {
                return { status: 200, message: 'Ignored' };
            }
            Logger.warn(
                `Rejected webhook for payment method ${method.code}: ${verification.reason}`,
                loggerCtx,
            );
            return verification.reason === 'invalid_json'
                ? { status: 400, message: 'Invalid body' }
                : { status: 401, message: 'Invalid signature' };
        }

        const notified = verification.envelope.data;
        const payload = parseCustomPayload(notified.customPayload);
        if (
            !payload ||
            payload.channelToken !== channelToken ||
            payload.paymentMethodId !== String(method.id)
        ) {
            Logger.warn(
                `Webhook for invoice ${notified.id} does not belong to this endpoint, ignored`,
                loggerCtx,
            );
            return { status: 200, message: 'Ignored' };
        }

        // The signed payload is a snapshot; act on the invoice's current status, which also makes
        // late or out-of-order deliveries harmless.
        let invoice: Invoice;
        try {
            invoice = await this.client(args).invoice.get({ id: notified.id });
        } catch (e) {
            Logger.error(`Could not fetch invoice ${notified.id}: ${errorMessage(e)}`, loggerCtx);
            return { status: 503, message: 'Invoice lookup failed' };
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
            const snapshot = invoiceSnapshot(invoice);

            switch (invoiceOutcome(invoice.status)) {
                case 'settle': {
                    if (payment.state === 'Settled') {
                        await this.saveMetadata(ctx, payment, snapshot);
                        return;
                    }
                    if (payment.state !== 'Created' && payment.state !== 'Authorized') {
                        Logger.error(
                            `Invoice ${invoice.id} of order ${orderCode} is ${invoice.status}, but its payment is ${payment.state}. Review it in the Cryptonly dashboard.`,
                            loggerCtx,
                        );
                        await this.saveMetadata(ctx, payment, {
                            ...snapshot,
                            needsReview: true,
                            reviewReason: `Invoice ${invoice.status} after the payment was ${payment.state}`,
                        });
                        return;
                    }
                    const result = await this.orderService.settlePayment(ctx, payment.id);
                    if (isGraphQlErrorResult(result)) {
                        throw new Error(resultMessage(result));
                    }
                    Logger.info(`Settled payment for invoice ${invoice.id} (order ${orderCode})`, loggerCtx);
                    return;
                }
                case 'decline': {
                    await this.saveMetadata(ctx, payment, { ...snapshot, invoiceClosed: true });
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
                        ...snapshot,
                        needsReview: true,
                        reviewReason: `Invoice ${invoice.status}`,
                    });
                    return;
                }
                default:
                    await this.saveMetadata(ctx, payment, snapshot);
            }
        });
        return { status: 200, message: 'Ok' };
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

function normalizeArgs(args: Partial<CryptonlyHandlerArgs>): CryptonlyMethodArgs {
    const expires = Number(args.expiresInMinutes);
    return {
        apiKey: (args.apiKey || '').trim(),
        webhookSigningKey: (args.webhookSigningKey || '').trim(),
        sandbox: args.sandbox === true,
        expiresInMinutes: Number.isFinite(expires) && expires > 0 ? expires : undefined,
        returnUrl: args.returnUrl || undefined,
    };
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
