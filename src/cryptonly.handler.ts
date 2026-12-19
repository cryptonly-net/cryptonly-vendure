import type { ConfigArg } from '@vendure/common/lib/generated-types';
import { Injector, LanguageCode, PaymentMethodHandler } from '@vendure/core';
import type { ConfigArgs, ConfigArgValues } from '@vendure/core/dist/common/configurable-operation';

import { CRYPTONLY_HANDLER_CODE } from './constants';
import { cryptonlyArgs } from './cryptonly-args';
import { CryptonlyService } from './cryptonly.service';

let cryptonlyService: CryptonlyService;

/**
 * @description
 * A PaymentMethodHandler whose args can also be read outside of its payment callbacks, for
 * example by the webhook controller. When secrets are encrypted, the args stored on the
 * PaymentMethod are ciphertext and must be read through `resolveArgs`.
 *
 * @category Plugin
 */
export class CryptonlyPaymentMethodHandler<T extends ConfigArgs> extends PaymentMethodHandler<T> {
    /** @internal */
    resolveArgs(args: ConfigArg[]): ConfigArgValues<T> {
        return this.argsArrayToHash(args);
    }
}

/**
 * @description
 * Payment method handler for Cryptonly hosted crypto checkout. Create a Payment Method with this
 * handler in the Dashboard (Settings → Payment methods) for every channel that should accept crypto.
 *
 * Adding a payment with this method creates a Cryptonly invoice and records a payment in the
 * `Created` state. Its public metadata contains `paymentPageUrl`, where the storefront redirects
 * the customer, and the invoice `status` and `due`. The payment is settled when Cryptonly
 * reports the invoice as paid.
 *
 * @category Plugin
 */
export const cryptonlyPaymentMethodHandler = new CryptonlyPaymentMethodHandler({
    code: CRYPTONLY_HANDLER_CODE,
    description: [{ languageCode: LanguageCode.en, value: 'Cryptonly crypto payments' }],
    args: cryptonlyArgs,

    init(injector: Injector) {
        cryptonlyService = injector.get(CryptonlyService);
    },

    createPayment(ctx, order, amount, args, _metadata, method) {
        // Client metadata is ignored on purpose: everything the invoice needs comes from the
        // order and the payment method.
        return cryptonlyService.createPayment(ctx, order, amount, args, method);
    },

    settlePayment(ctx, order, payment, args) {
        return cryptonlyService.settlePayment(ctx, payment, args);
    },

    cancelPayment(ctx, order, payment, args) {
        return cryptonlyService.cancelPayment(ctx, payment, args);
    },
});

/**
 * Marks the credential args as `secret`. Vendure reads the flag during bootstrap, so this is
 * called from the plugin's `configuration` function. The flag is always assigned so that a later
 * bootstrap in the same process does not inherit an earlier value.
 */
export function setCryptonlySecretsEncrypted(encrypted: boolean): void {
    const { apiKey, webhookSigningKey } = cryptonlyPaymentMethodHandler.args;
    apiKey.secret = encrypted;
    webhookSigningKey.secret = encrypted;
}
