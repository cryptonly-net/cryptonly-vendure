/**
 * Storefront example: the page the customer returns to from the Cryptonly payment page.
 *
 * Point the payment method's Return URL at it, for example
 * `https://shop.example.com/checkout/cryptonly/{orderCode}`, and poll this function every few
 * seconds. The order is placed by the payment webhook, so the page waits for it.
 */

type ShopApi = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

export type CryptonlyCheckoutStatus =
    | { status: 'pending'; paymentPageUrl?: string }
    // Part of the amount arrived. The customer can pay `due` on the same payment page.
    | { status: 'partially_paid'; due?: string; paymentPageUrl?: string }
    | { status: 'paid' }
    | { status: 'unpaid' }
    | { status: 'unknown' };

type PublicInvoice = { paymentPageUrl?: string; status?: string; due?: string };
type Payment = { method: string; state: string; metadata?: { public?: PublicInvoice } | null };

export async function cryptonlyCheckoutStatus(
    shopApi: ShopApi,
    orderCode: string,
    method = 'cryptonly',
): Promise<CryptonlyCheckoutStatus> {
    const { activeOrder } = await shopApi<{
        activeOrder: { code: string; state: string; payments: Payment[] | null } | null;
    }>(`query { activeOrder { code state payments { method state metadata } } }`);
    if (activeOrder?.code === orderCode) {
        const invoice = activeOrder.payments?.find(p => p.method === method && p.state === 'Created')
            ?.metadata?.public;
        // A partly paid invoice stays open, also when the customer went back to the cart.
        if (invoice?.status === 'partially_paid_waiting') {
            return { status: 'partially_paid', due: invoice.due, paymentPageUrl: invoice.paymentPageUrl };
        }
        // Otherwise the invoice is open (ArrangingPayment), or was cancelled or expired, in which
        // case the order is back in AddingItems and the cart can be paid again.
        return activeOrder.state === 'ArrangingPayment'
            ? { status: 'pending', paymentPageUrl: invoice?.paymentPageUrl }
            : { status: 'unpaid' };
    }
    try {
        const { orderByCode } = await shopApi<{ orderByCode: { state: string } | null }>(
            `query($code: String!) { orderByCode(code: $code) { state } }`,
            { code: orderCode },
        );
        if (orderByCode?.state === 'PaymentSettled' || orderByCode?.state === 'PaymentAuthorized') {
            return { status: 'paid' };
        }
    } catch {
        // the order is not visible to this session
    }
    return { status: 'unknown' };
}
