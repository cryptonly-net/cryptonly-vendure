import type { ConfigArgs, ConfigArgValues } from '@vendure/core/dist/common/configurable-operation';
import { LanguageCode } from '@vendure/core';

const en = (value: string) => [{ languageCode: LanguageCode.en, value }];

/**
 * Value of the `commissionPaidBy` arg that leaves the choice to the Cryptonly account. Not an
 * empty string: the Dashboard's select cannot show an option with an empty value.
 */
export const COMMISSION_PAID_BY_ACCOUNT = 'account';

/** Args of the Cryptonly payment method, configured per Payment Method in the Dashboard. */
export const cryptonlyArgs = {
    apiKey: {
        type: 'string',
        required: true,
        label: en('API key'),
        description: en('Merchant API key from your Cryptonly dashboard. The key selects the account.'),
        ui: { component: 'password-form-input' },
        // Turned on by the plugin's `encryptSecrets` option.
        secret: false as boolean,
    },
    webhookSigningKey: {
        type: 'string',
        required: true,
        label: en('Webhook signing key'),
        description: en("Signing key from the same account's Security settings."),
        ui: { component: 'password-form-input' },
        // Turned on by the plugin's `encryptSecrets` option.
        secret: false as boolean,
    },
    sandbox: {
        type: 'boolean',
        defaultValue: false,
        label: en('Sandbox mode'),
        description: en('Use the Cryptonly sandbox. Sandbox keys only work with this switched on.'),
    },
    expiresInMinutes: {
        type: 'int',
        required: false,
        label: en('Invoice lifetime (minutes)'),
        description: en('Optional, between 15 and 43200. Leave empty to use the account default.'),
    },
    returnUrl: {
        type: 'string',
        required: false,
        label: en('Return URL'),
        description: en(
            'Storefront page the customer returns to from the payment page, whatever the outcome. {orderCode} is replaced with the order code.',
        ),
    },
    commissionPaidBy: {
        type: 'string',
        required: false,
        defaultValue: COMMISSION_PAID_BY_ACCOUNT,
        label: en('Processing fee paid by'),
        description: en(
            'Who pays the Cryptonly processing fee. The customer pays it on top of the order total; the merchant has it taken from the payment.',
        ),
        ui: {
            component: 'select-form-input',
            options: [
                { value: COMMISSION_PAID_BY_ACCOUNT, label: en('As set in the Cryptonly account') },
                { value: 'merchant', label: en('Merchant') },
                { value: 'customer', label: en('Customer') },
            ],
        },
    },
} satisfies ConfigArgs;

export type CryptonlyHandlerArgs = ConfigArgValues<typeof cryptonlyArgs>;
