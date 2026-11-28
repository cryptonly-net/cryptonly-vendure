import type { ConfigArgs, ConfigArgValues } from '@vendure/core/dist/common/configurable-operation';
import { LanguageCode } from '@vendure/core';

const en = (value: string) => [{ languageCode: LanguageCode.en, value }];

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
            'Where the payment page sends a customer who leaves without paying. {orderCode} is replaced with the order code.',
        ),
    },
    successUrl: {
        type: 'string',
        required: false,
        label: en('Success URL'),
        description: en(
            'Where the payment page sends the customer after a successful payment. Supports {orderCode}.',
        ),
    },
    failedUrl: {
        type: 'string',
        required: false,
        label: en('Failed URL'),
        description: en(
            'Where the payment page sends the customer after a failed payment. Supports {orderCode}.',
        ),
    },
} satisfies ConfigArgs;

export type CryptonlyHandlerArgs = ConfigArgValues<typeof cryptonlyArgs>;
