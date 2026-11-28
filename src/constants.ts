export const loggerCtx = 'CryptonlyPlugin';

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

/** Header that carries the HMAC-SHA256 signature of a webhook body. */
export const WEBHOOK_SIGNATURE_HEADER = 'x-webhook-signature';

/** Cryptonly accepts invoice lifetimes between 15 minutes and 30 days. */
export const MIN_EXPIRES_IN_MINUTES = 15;
export const MAX_EXPIRES_IN_MINUTES = 60 * 24 * 30;
