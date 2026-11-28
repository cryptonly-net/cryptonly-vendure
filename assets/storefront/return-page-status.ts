/**
 * Storefront example: the page the customer returns to from the Cryptonly payment page.
 *
 * Point the payment method's Return, Success and Failed URLs at it, for example
 * `https://shop.example.com/checkout/cryptonly/{orderCode}`, and poll this function every few
 * seconds. The order is placed by the payment webhook, so the page waits for it.
 */

type ShopApi = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

export type CryptonlyCheckoutStatus = 'pending' | 'paid' | 'unpaid' | 'unknown';

export async function cryptonlyCheckoutStatus(shopApi: ShopApi, orderCode: string): Promise<CryptonlyCheckoutStatus> {
    const { activeOrder } = await shopApi<{ activeOrder: { code: string; state: string } | null }>(
        `query { activeOrder { code state } }`,
    );
    if (activeOrder?.code === orderCode) {
        // Still the active order: the invoice is open (ArrangingPayment) or was cancelled or
        // expired, in which case the order is back in AddingItems and the cart can be paid again.
        return activeOrder.state === 'ArrangingPayment' ? 'pending' : 'unpaid';
    }
    try {
        const { orderByCode } = await shopApi<{ orderByCode: { state: string } | null }>(
            `query($code: String!) { orderByCode(code: $code) { state } }`,
            { code: orderCode },
        );
        if (orderByCode?.state === 'PaymentSettled' || orderByCode?.state === 'PaymentAuthorized') {
            return 'paid';
        }
    } catch {
        // the order is not visible to this session
    }
    return 'unknown';
}
