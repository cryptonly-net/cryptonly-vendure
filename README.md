<img src="https://raw.githubusercontent.com/cryptonly-net/.github/main/profile/assets/header-banner.svg" alt="Cryptonly" width="100%" />

<div align="center">

# Cryptonly — Crypto payments for Vendure

Accept Bitcoin, Ethereum, USDT, USDC and other stablecoins in your Vendure store.

[Website](https://cryptonly.net) · [Documentation](https://docs.cryptonly.net/integration/plugins/vendure/) · [Contact](https://cryptonly.net/contact/)

</div>

---

[`@cryptonly/vendure-plugin-cryptonly`](https://www.npmjs.com/package/@cryptonly/vendure-plugin-cryptonly) adds crypto payments to [Vendure](https://vendure.io) through Cryptonly's hosted checkout.

Customers pay on a secure Cryptonly page and return to your store. You keep pricing in fiat. Orders are placed automatically once Cryptonly confirms the payment through a signed webhook. There is no manual matching and there are no chargebacks.

## Features

- **Hosted checkout**: customers pay on Cryptonly's page, so there is no crypto UI to build.
- **Standard Vendure flow**: works with the stock `addPaymentToOrder` mutation. No custom GraphQL is needed.
- **Signed webhooks**: every webhook is verified against your signing key, and the invoice status is confirmed with the Cryptonly API before an order is placed.
- **Multi-channel**: each channel has its own payment method and keys.
- **Encrypted credentials**: keys can be stored encrypted at rest (Vendure 3.8+).
- **Sandbox mode**: test the full flow before going live.
- **0.5% per transaction**, with no setup fee and no monthly fee.

## Requirements

- Vendure 3.0+ (encrypted credentials need 3.8+)
- Node.js 20+
- A [Cryptonly merchant account](https://merchant.cryptonly.net/)
- A public `https://` URL for your Vendure server, so Cryptonly can deliver webhooks. For local development, use a tunnel such as ngrok.

## Installation

```bash
npm install @cryptonly/vendure-plugin-cryptonly
```

Add the plugin to your `vendure-config.ts`:

```ts
import { DefaultEncryptionStrategy, VendureConfig } from '@vendure/core';
import { CryptonlyPlugin } from '@cryptonly/vendure-plugin-cryptonly';

export const config: VendureConfig = {
    // ...
    systemOptions: {
        // Only needed with `encryptSecrets: true`
        encryptionStrategy: new DefaultEncryptionStrategy({ secret: process.env.VENDURE_ENCRYPTION_KEY }),
    },
    plugins: [
        CryptonlyPlugin.init({
            // Public origin of this Vendure server; webhooks go to {host}/payments/cryptonly/...
            host: process.env.VENDURE_PUBLIC_URL!,
            // Store the API key and signing key encrypted and redact them for admins without ReadSecret
            encryptSecrets: true,
            // Optional: another Cryptonly API host, e.g. a local one during development
            // apiBaseUrl: 'http://localhost:8000',
        }),
    ],
};
```

The plugin adds no database columns, so no migration is needed.

| Option           | Description                                                                                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `host`           | **Required.** Public `https://` origin of the Vendure server, for example `https://api.my-shop.com`.                                                                     |
| `encryptSecrets` | Encrypt the credentials at rest. Needs Vendure 3.8+ and an `EncryptionStrategy` with a key, as in the example above. Without a key Vendure refuses to start; on Vendure below 3.8 the plugin does. Default `false`. |
| `apiBaseUrl`     | Another Cryptonly API host, for example a local one during development. When set, Sandbox mode no longer picks the host. Default: the Cryptonly API, or its sandbox in Sandbox mode. |

## Create the payment method

In the Dashboard, open **Settings → Payment methods → New**, choose the **Cryptonly crypto payments** handler and fill in:

| Field                                    | Value                                                                                                     |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Code                                     | `cryptonly` (used by the storefront)                                                                      |
| API key                                  | API key from [merchant.cryptonly.net](https://merchant.cryptonly.net/). Use a sandbox key with Sandbox mode on. |
| Webhook signing key                      | Signing key from the same account's Security settings.                                                    |
| Sandbox mode                             | On for sandbox keys.                                                                                      |
| Invoice lifetime                         | Optional, 15 to 43200 minutes.                                                                            |
| Return URL                               | Your storefront's return page, used for every outcome. `{orderCode}` is replaced with the order code, for example `https://shop.example.com/checkout/cryptonly/{orderCode}`. |
| Processing fee paid by                   | Who pays the Cryptonly processing fee: **As set in the Cryptonly account** (default), **Merchant** (taken from the payment) or **Customer** (added on top of the order total on the payment page). |

The plugin uses the Cryptonly merchant API v2. The API key needs these scopes: `invoices.create`, `invoices.list` and `invoices.cancel`.

Repeat this for every channel that should accept crypto. Webhooks are routed to the channel and payment method that created the invoice.

## Payment flow

1. The customer reaches `ArrangingPayment` and the storefront calls `addPaymentToOrder` with `method: "cryptonly"`.
2. The plugin creates a Cryptonly invoice for the order total and records a payment in the **`Created`** state. The order stays in `ArrangingPayment`, so the cart cannot change while the invoice is open.
3. The storefront redirects the customer to `payment.metadata.public.paymentPageUrl`.
4. Cryptonly sends a webhook when the invoice status changes. The plugin verifies the signature, reads the invoice from the Cryptonly API (the webhook body is not trusted for the status), checks that the invoice was created by this channel and payment method, and then:

| Invoice status                              | Vendure                                                                                                    |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `paid`, `overpaid`                          | The payment is **settled** and the order moves to `PaymentSettled`.                                         |
| `cancelled`, `expired`, `failed`            | The payment is **declined** and the order goes back to `AddingItems`, so the customer can pay again.        |
| `partially_paid_waiting`, `processing`, `created` | The payment stays `Created`; the invoice details are recorded on it. See [Partial payments](#partial-payments). |
| `suspended`                                 | Cryptonly reviews the payment. It stays `Created` until the invoice becomes `paid` or `failed`.            |
| `partially_paid`                            | The payment stays `Created` and is flagged with `needsReview` in its metadata. Resolve it in your Cryptonly dashboard. |

If the order leaves `ArrangingPayment` without being paid (the customer goes back to the cart, or the order is cancelled), an open invoice that has received nothing is cancelled. The next checkout attempt gets a new invoice for the current total.

A manual **Settle** in the Dashboard only succeeds when Cryptonly reports the invoice as paid. **Cancel** cancels the invoice, unless it has received funds (in full or in part) or a payment is on its way; the payment then stays `Created`.

### Payment metadata

The payment's metadata holds the invoice as Cryptonly reports it: `invoiceId`, `reference`, `status`, `amount`, `currency`, `paid`, `due`, `overpaid`, `commissionPaidBy`, `expiresAt`, `paidAt` and `payments` (asset, network, transaction hash and status of each crypto payment). It is updated with every webhook.

The Shop API sees only `metadata.public`: `paymentPageUrl`, `invoiceId`, `expiresAt`, `due` and `status`.

### Partial payments

When the customer sends less than the invoice amount, the invoice becomes `partially_paid_waiting` and the customer can pay the rest (`due`) on the same payment page until the invoice expires. Meanwhile:

- The payment stays `Created`, with the current `due` and `status` in `metadata.public`, so the return page can ask the customer to pay the rest.
- The invoice is never cancelled: not when the order goes back to `AddingItems` or is cancelled, and not by **Cancel** in the Dashboard. The payment keeps counting towards the order total, so a new checkout attempt does not create a second invoice for the same amount.
- Once the rest arrives, the invoice is `paid`, the payment is settled and the order is placed, also when it went back to `AddingItems` in the meantime. If the cart grew since, the order waits in `ArrangingPayment` for the difference, which the customer pays with a new invoice.
- If the invoice expires before the rest arrives, it becomes `partially_paid`: the payment is flagged with `needsReview` and is not settled. Settle the difference with the customer, or refund them, from your Cryptonly dashboard.

## Storefront integration

Placing the order:

```ts
const { addPaymentToOrder } = await shopApi(`
    mutation {
        addPaymentToOrder(input: { method: "cryptonly", metadata: {} }) {
            __typename
            ... on Order { code payments { method state metadata } }
            ... on ErrorResult { errorCode message }
            ... on PaymentFailedError { paymentErrorMessage }
        }
    }
`);
const payment = addPaymentToOrder.payments.find(p => p.method === 'cryptonly' && p.state === 'Created');
window.location.assign(payment.metadata.public.paymentPageUrl);
```

Return page (the payment method's Return URL, e.g. `/checkout/cryptonly/[orderCode]`): Cryptonly sends the customer here whether they paid, cancelled or the invoice expired. Poll the Shop API until the order is paid.

- `activeOrder.code === orderCode` and the pending Cryptonly payment has `metadata.public.status` `partially_paid_waiting`: part of the amount arrived. Show `metadata.public.due` and a link back to `paymentPageUrl` to pay the rest.
- `activeOrder.code === orderCode` and the state is `ArrangingPayment`: payment is pending. Show a "waiting for confirmation" message and, optionally, a link back to `paymentPageUrl`.
- `activeOrder.code === orderCode` and the state is `AddingItems`: the invoice was cancelled or expired. Send the customer back to checkout.
- Otherwise, `orderByCode(code)` returns `PaymentSettled`: the order is placed. Show the confirmation.

If the customer clicks "Place order" again while the invoice is open, reuse the pending payment's `paymentPageUrl`. A second `addPaymentToOrder` returns `PaymentFailedError` until the order goes back to `AddingItems`.

Ready-made helpers are in [`assets/storefront`](assets/storefront).

## Refunds

Crypto refunds are not issued through Vendure. Refund the customer from your Cryptonly dashboard, then record the refund on the order in the Dashboard.

## Webhook endpoint

`POST {host}/payments/cryptonly/{channelToken}/{paymentMethodId}`

The plugin sets this URL on every invoice, so there is nothing to configure in Cryptonly. It accepts API v2 webhooks, signed with the `x-webhook-signature` header (`t=<unix time>,v1=<signature>`; signatures older than five minutes are refused). The endpoint responds as follows:

- `200` when a delivery is handled or safely ignored: a test webhook sent from the Cryptonly dashboard, an event other than `invoice.statusChanged`, an API v1 webhook, an invoice the API does not know, or an invoice of another channel or payment method
- `400` for a missing or bad signature, or a body that is not JSON
- `404` for an unknown channel or payment method
- `500` when the order could not be updated, and `503` when the invoice could not be read from the Cryptonly API; Cryptonly retries both

## Support

- 📧 [support@cryptonly.net](mailto:support@cryptonly.net)
- 💬 [cryptonly.net/contact](https://cryptonly.net/contact)

## License

MIT
