import { Injector, Logger, OrderProcess, PaymentProcess } from '@vendure/core';

import { loggerCtx } from './constants';
import { CryptonlyService } from './cryptonly.service';
import { errorMessage } from './utils';

let cryptonlyService: CryptonlyService;

/**
 * Cancels the open Cryptonly invoices of an order that leaves `ArrangingPayment` without being
 * paid, either because the customer went back to the cart or because the order was cancelled.
 * Vendure counts a pending payment towards the order total, so without this a new checkout
 * attempt would have nothing left to pay, and the old invoice could still be paid for an
 * outdated total. An invoice that has received funds is kept, with its payment: the customer
 * can pay the rest of a short payment on the same payment page.
 */
export const cryptonlyOrderProcess: OrderProcess<string> = {
    init(injector: Injector) {
        cryptonlyService = injector.get(CryptonlyService);
    },

    async onTransitionEnd(fromState, toState, { ctx, order }) {
        if (fromState !== 'ArrangingPayment' || (toState !== 'AddingItems' && toState !== 'Cancelled')) {
            return;
        }
        try {
            await cryptonlyService.cancelOpenPayments(ctx, order.id);
        } catch (e) {
            Logger.error(
                `Could not cancel open Cryptonly payments of order ${order.code}: ${errorMessage(e)}`,
                loggerCtx,
            );
        }
    },
};

/**
 * Lets a payment method handler record a payment in the `Created` state. Vendure creates every
 * payment as `Created` and then transitions it to the state the handler returned, which the
 * default payment process does not allow for `Created` itself. A pending Cryptonly payment stays
 * `Created` until the invoice is paid, declined or cancelled.
 */
export const cryptonlyPaymentProcess: PaymentProcess<string> = {
    transitions: {
        Created: { to: ['Created'] },
    },
};
