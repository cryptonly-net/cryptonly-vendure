# Changelog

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
