# Changelog

## 2.0.2

- A payment held by a Cryptonly compliance review (`suspended`) stays `Created` without `needsReview`. The review ends with `paid`, which settles it, or `failed`, which declines it.

## 2.0.1

- No code changes. Published again from a new repository, because npm could not find the source commit of 2.0.0.
- The homepage link on npm opens the plugin's page on cryptonly.net.

## 2.0.0 (unreleased)

**Breaking:** the plugin now uses the Cryptonly merchant API v2 (`@cryptonly/sdk` 2.2). It needs an API key with the `invoices.create`, `invoices.list` and `invoices.cancel` scopes, and handles only API v2 webhooks. Invoices created by 1.x are not supported.

- Invoices are created through `POST /v2/invoices` with the order total as an exact decimal string, the order code as the invoice number and a unique `reference` (the order code with a time suffix). The invoice's `metadata` links it to the channel and payment method.
- Webhooks use the API v2 signature (`x-webhook-signature: t=<unix time>,v1=<signature>`); signatures older than five minutes are refused. The plugin reads the invoice from the API before it changes an order, and ignores invoices of another channel or payment method.
- Webhook answers: a missing or bad signature now gets `400` (was `401`). Test webhooks from the Cryptonly dashboard, API v1 webhooks, other events and invoices the API does not know get `200` and change nothing.
- Partial payments: while the customer can still pay the rest of a short payment (`partially_paid_waiting`), the payment stays `Created` and the invoice is never cancelled, neither when the order leaves `ArrangingPayment` nor by **Cancel** in the Dashboard (also when Cryptonly refuses the cancel with `invoice.cannotCancel`). Once the rest is paid the payment is settled and the order placed, also when it went back to `AddingItems`. A short payment that can no longer be completed (`partially_paid`) is flagged with `needsReview`, as before.
- New payment method setting **Processing fee paid by**: as set in the Cryptonly account (default), merchant or customer.
- New plugin option `apiBaseUrl` for another Cryptonly API host, e.g. a local one during development.
- Payment metadata holds the API v2 invoice fields (`invoiceId`, `reference`, `status`, `amount`, `currency`, `paid`, `due`, `overpaid`, `commissionPaidBy`, `expiresAt`, `paidAt`, `payments`) instead of the 1.x fields. `metadata.public` keeps `paymentPageUrl`, `invoiceId` and `expiresAt`, and adds `status` and `due`, updated with every webhook.
- The storefront example `assets/storefront/return-page-status.ts` returns an object and reports a partly paid order with the amount still due.
- API requests name the plugin (`vendure/2.0.0`), time out after 20 seconds and are retried once.

## 1.1.0 (2026-12-07)

- Supports Vendure 3.0 and later, and Node.js 20 and later. Tested on Vendure 3.0.8, 3.2.4 and 3.8.2.
- Webhooks work on Vendure versions that run Express 4: the raw request body is no longer read twice.
- `encryptSecrets` still needs Vendure 3.8. On older versions the plugin now refuses to start with this option instead of storing the keys unencrypted.

## 1.0.2 (2026-11-28)

- Documentation comments follow the Vendure Hub conventions. No code changes.

## 1.0.1 (2026-11-28)

- One **Return URL** replaces the Return, Success and Failed URL settings. It is used for every outcome. If you set Success URL or Failed URL, enter your return page as the Return URL after upgrading.
- Removed the `apiUrl` plugin option.

## 1.0.0 (2026-11-28)

- First release: Cryptonly hosted checkout for Vendure 3.8+.
- `cryptonly` payment method handler, configured per channel in the Dashboard.
- Signed webhooks at `/payments/cryptonly/:channelToken/:paymentMethodId`. The invoice status is confirmed with the Cryptonly API before a payment is settled.
- Open invoices are cancelled when an order goes back from `ArrangingPayment`.
- Optional encryption of the API key and webhook signing key (`encryptSecrets`).
