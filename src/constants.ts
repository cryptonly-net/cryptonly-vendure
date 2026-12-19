export const loggerCtx = 'CryptonlyPlugin';

/** Version of this plugin, sent to the Cryptonly API with every request. Kept in step with package.json. */
export const PLUGIN_VERSION = '2.0.0';

/** How the plugin names itself to the Cryptonly API. */
export const APP_NAME = 'vendure';

/** Milliseconds one Cryptonly API request may take, and how often a failed one is sent again. */
export const API_TIMEOUT_MS = 20_000;
export const API_MAX_RETRIES = 1;

export const CRYPTONLY_PLUGIN_OPTIONS = Symbol('CRYPTONLY_PLUGIN_OPTIONS');

/**
 * @description
 * Code of the Cryptonly payment method handler, as shown in the Dashboard.
 *
 * @category Plugin
 */
export const CRYPTONLY_HANDLER_CODE = 'cryptonly';

/** Route prefix of the webhook endpoint. */
export const WEBHOOK_ROUTE = 'payments/cryptonly';

/** Header that carries the signature of a webhook: `t=<unix time>,v1=<HMAC-SHA256 of "t.body">`. */
export const WEBHOOK_SIGNATURE_HEADER = 'x-webhook-signature';

/** Cryptonly accepts invoice lifetimes between 15 minutes and 30 days. */
export const MIN_EXPIRES_IN_MINUTES = 15;
export const MAX_EXPIRES_IN_MINUTES = 60 * 24 * 30;
