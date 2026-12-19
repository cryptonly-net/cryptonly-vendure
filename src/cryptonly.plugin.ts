import { PluginCommonModule, Type, VendurePlugin } from '@vendure/core';

import { CRYPTONLY_PLUGIN_OPTIONS } from './constants';
import { cryptonlyOrderProcess, cryptonlyPaymentProcess } from './cryptonly-process';
import { CryptonlyController } from './cryptonly.controller';
import { cryptonlyPaymentMethodHandler, setCryptonlySecretsEncrypted } from './cryptonly.handler';
import { CryptonlyService } from './cryptonly.service';
import { rawBodyMiddleware } from './raw-body.middleware';
import type { CryptonlyPluginOptions } from './types';
import { isHttpUrl, isPublicHttpsUrl, supportsSecretArgs } from './utils';

/**
 * @description
 * Accept crypto and stablecoin payments in Vendure through [Cryptonly](https://cryptonly.net)
 * hosted checkout.
 *
 * - Registers the `cryptonly` payment method handler.
 * - Receives signed invoice webhooks at `/payments/cryptonly/:channelToken/:paymentMethodId`.
 * - Cancels open invoices that have received nothing when an order goes back from
 *   `ArrangingPayment`.
 *
 * @category Plugin
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    controllers: [CryptonlyController],
    providers: [
        { provide: CRYPTONLY_PLUGIN_OPTIONS, useFactory: () => CryptonlyPlugin.options },
        CryptonlyService,
    ],
    exports: [CryptonlyService],
    configuration: config => {
        if (!CryptonlyPlugin.options) {
            throw new Error('CryptonlyPlugin: call CryptonlyPlugin.init({ host }) in your Vendure config.');
        }
        const encryptSecrets = CryptonlyPlugin.options.encryptSecrets === true;
        if (encryptSecrets && !supportsSecretArgs(config.systemOptions)) {
            throw new Error(
                'CryptonlyPlugin: `encryptSecrets` requires Vendure 3.8.0 or later. ' +
                    'Upgrade Vendure, or remove the option to store the credentials unencrypted.',
            );
        }
        setCryptonlySecretsEncrypted(encryptSecrets);
        config.paymentOptions.paymentMethodHandlers.push(cryptonlyPaymentMethodHandler);
        (config.orderOptions.process ??= []).push(cryptonlyOrderProcess);
        (config.paymentOptions.process ??= []).push(cryptonlyPaymentProcess);
        config.apiOptions.middleware.push({
            route: '/payments/cryptonly',
            handler: rawBodyMiddleware,
            beforeListen: true,
        });
        return config;
    },
    compatibility: '^3.0.0',
})
export class CryptonlyPlugin {
    /** @internal */
    static options: CryptonlyPluginOptions;

    /**
     * @description
     * Configures the plugin. Throws when `host` is not a public `https://` origin, because
     * Cryptonly could not deliver webhooks to it.
     *
     * @example
     * ```ts
     * import { DefaultEncryptionStrategy, VendureConfig } from '@vendure/core';
     * import { CryptonlyPlugin } from '@cryptonly/vendure-plugin-cryptonly';
     *
     * export const config: VendureConfig = {
     *     systemOptions: {
     *         encryptionStrategy: new DefaultEncryptionStrategy({ secret: process.env.VENDURE_ENCRYPTION_KEY }),
     *     },
     *     plugins: [
     *         CryptonlyPlugin.init({
     *             host: 'https://api.my-shop.com',
     *             encryptSecrets: true,
     *         }),
     *     ],
     * };
     * ```
     */
    static init(options: CryptonlyPluginOptions): Type<CryptonlyPlugin> {
        const host = (options?.host || '').trim().replace(/\/+$/, '');
        if (!isPublicHttpsUrl(host)) {
            throw new Error(
                `CryptonlyPlugin: "host" must be the public https:// origin of your Vendure server (got "${options?.host ?? ''}"). ` +
                    'For local development, expose the server through a tunnel such as ngrok.',
            );
        }
        const apiBaseUrl = options.apiBaseUrl?.trim().replace(/\/+$/, '') || undefined;
        if (apiBaseUrl !== undefined && !isHttpUrl(apiBaseUrl)) {
            throw new Error(
                `CryptonlyPlugin: "apiBaseUrl" must be an http(s) URL (got "${options.apiBaseUrl}").`,
            );
        }
        this.options = { ...options, host, apiBaseUrl };
        return CryptonlyPlugin;
    }
}
