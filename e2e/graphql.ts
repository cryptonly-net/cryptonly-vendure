import { gql } from 'graphql-tag';

const ORDER_FIELDS = gql`
    fragment OrderFields on Order {
        id
        code
        state
        totalWithTax
        currencyCode
        payments {
            id
            state
            amount
            method
            transactionId
            errorMessage
            metadata
        }
    }
`;

const ERROR_FIELDS = `
    ... on ErrorResult {
        errorCode
        message
    }
`;

export const ADD_ITEM = gql`
    mutation AddItem($productVariantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
            ... on Order {
                id
                code
            }
            ${ERROR_FIELDS}
        }
    }
`;

export const SET_CUSTOMER = gql`
    mutation SetCustomer($input: CreateCustomerInput!) {
        setCustomerForOrder(input: $input) {
            ... on Order {
                id
            }
            ${ERROR_FIELDS}
        }
    }
`;

export const SET_SHIPPING_ADDRESS = gql`
    mutation SetShippingAddress($input: CreateAddressInput!) {
        setOrderShippingAddress(input: $input) {
            ... on Order {
                id
            }
            ${ERROR_FIELDS}
        }
    }
`;

export const ELIGIBLE_SHIPPING_METHODS = gql`
    query EligibleShippingMethods {
        eligibleShippingMethods {
            id
        }
    }
`;

export const SET_SHIPPING_METHOD = gql`
    mutation SetShippingMethod($id: [ID!]!) {
        setOrderShippingMethod(shippingMethodId: $id) {
            ... on Order {
                id
            }
            ${ERROR_FIELDS}
        }
    }
`;

export const TRANSITION_TO_STATE = gql`
    mutation TransitionToState($state: String!) {
        transitionOrderToState(state: $state) {
            ...OrderFields
            ... on OrderStateTransitionError {
                errorCode
                message
                transitionError
            }
        }
    }
    ${ORDER_FIELDS}
`;

export const ADD_PAYMENT = gql`
    mutation AddPayment($input: PaymentInput!) {
        addPaymentToOrder(input: $input) {
            ...OrderFields
            ${ERROR_FIELDS}
            ... on PaymentFailedError {
                paymentErrorMessage
            }
            ... on PaymentDeclinedError {
                paymentErrorMessage
            }
        }
    }
    ${ORDER_FIELDS}
`;

export const ACTIVE_ORDER = gql`
    query ActiveOrder {
        activeOrder {
            ...OrderFields
        }
    }
    ${ORDER_FIELDS}
`;

export const ADMIN_ORDER = gql`
    query AdminOrder($id: ID!) {
        order(id: $id) {
            ...OrderFields
        }
    }
    ${ORDER_FIELDS}
`;

export const ACTIVE_CHANNEL = gql`
    query ActiveChannel {
        activeChannel {
            id
            token
        }
    }
`;

export const CREATE_PAYMENT_METHOD = gql`
    mutation CreatePaymentMethod($input: CreatePaymentMethodInput!) {
        createPaymentMethod(input: $input) {
            id
            code
            handler {
                code
                args {
                    name
                    value
                }
            }
        }
    }
`;

export const UPDATE_PAYMENT_METHOD = gql`
    mutation UpdatePaymentMethod($input: UpdatePaymentMethodInput!) {
        updatePaymentMethod(input: $input) {
            id
        }
    }
`;

export const SETTLE_PAYMENT = gql`
    mutation SettlePayment($id: ID!) {
        settlePayment(id: $id) {
            ... on Payment {
                id
                state
            }
            ${ERROR_FIELDS}
            ... on SettlePaymentError {
                paymentErrorMessage
            }
        }
    }
`;

export const CANCEL_PAYMENT = gql`
    mutation CancelPayment($id: ID!) {
        cancelPayment(id: $id) {
            ... on Payment {
                id
                state
            }
            ${ERROR_FIELDS}
            ... on CancelPaymentError {
                paymentErrorMessage
            }
        }
    }
`;
