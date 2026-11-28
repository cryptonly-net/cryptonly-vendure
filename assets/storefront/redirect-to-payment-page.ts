/**
 * Storefront example: pay an order with Cryptonly.
 *
 * Works with any Vendure storefront. `shopApi` stands for however your storefront sends Shop API
 * requests with the customer's session (auth token or cookie).
 */

type ShopApi = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

const ADD_PAYMENT = /* GraphQL */ `
    mutation AddPayment($input: PaymentInput!) {
        addPaymentToOrder(input: $input) {
            __typename
            ... on Order {
                code
                payments {
                    method
                    state
                    metadata
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
            ... on PaymentFailedError {
                paymentErrorMessage
            }
        }
    }
`;

type Payment = { method: string; state: string; metadata?: { public?: { paymentPageUrl?: string } } | null };

/** Returns the payment page URL of the order's pending Cryptonly payment, if any. */
export function cryptonlyPaymentPageUrl(payments: Payment[] | undefined, method = 'cryptonly') {
    return payments?.find(p => p.method === method && p.state === 'Created')?.metadata?.public?.paymentPageUrl;
}

/**
 * Call when the customer places the order. The order must be in `ArrangingPayment`.
 * Redirect the browser to the returned URL.
 */
export async function startCryptonlyPayment(shopApi: ShopApi, method = 'cryptonly'): Promise<string> {
    const { addPaymentToOrder: result } = await shopApi<{ addPaymentToOrder: any }>(ADD_PAYMENT, {
        input: { method, metadata: {} },
    });
    if (result.__typename !== 'Order') {
        throw new Error(result.paymentErrorMessage || result.message);
    }
    const url = cryptonlyPaymentPageUrl(result.payments, method);
    if (!url) {
        throw new Error('No Cryptonly payment page URL on the order');
    }
    return url;
}
