/**
 * Centralized server-side Stripe Billing integration using the official Stripe
 * Node SDK (`stripe`).
 *
 * Enforces test-mode API keys outside production, pins the Stripe API version,
 * bounds network retries and timeouts, preserves deterministic identifiers and
 * idempotency keys, and translates Stripe SDK errors into safe, classified
 * application errors without exposing secrets or raw payloads.
 */

const crypto = require("crypto");
const Stripe = require("stripe");
const env = require("../config/env");

const DEFAULT_STRIPE_API_BASE_URL = "https://api.stripe.com";
const DEFAULT_STRIPE_API_VERSION = "2024-12-18.acacia";
const DEFAULT_STRIPE_MAX_NETWORK_RETRIES = 2;

const STRIPE_CUSTOMER_ID_PATTERN = /^cus_[A-Za-z0-9_-]{3,128}$/;
const STRIPE_SUBSCRIPTION_ID_PATTERN = /^sub_[A-Za-z0-9_-]{3,128}$/;
const METER_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/;

const NATIVE_FETCH_REF = globalThis.fetch;
const cachedSdkClients = new Map();

const createStripeIntegrationError = (statusCode, code, message, classification = {}) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    if (classification.failureType) {
        error.failureType = classification.failureType;
    }
    if (classification.syncErrorCode) {
        error.syncErrorCode = classification.syncErrorCode;
    }
    if (classification.syncErrorMessage) {
        error.syncErrorMessage = classification.syncErrorMessage;
    }
    if (typeof classification.retryable === "boolean") {
        error.retryable = classification.retryable;
    }
    if (typeof classification.preserveIdentifier === "boolean") {
        error.preserveIdentifier = classification.preserveIdentifier;
    }
    return error;
};

const getEnvValue = (envSource, key, fallback = "") => {
    const source = envSource || env;
    const raw = source && typeof source[key] === "string" ? source[key].trim() : "";
    return raw || fallback;
};

const getStripeSecretKey = (envSource = env) => {
    const secretKey = getEnvValue(envSource, "STRIPE_SECRET_KEY");
    if (!secretKey) {
        throw createStripeIntegrationError(
            503,
            "BILLING_STRIPE_NOT_CONFIGURED",
            "Stripe billing secret key is not configured",
            {
                failureType: "permanent",
                syncErrorCode: "INVALID_CONFIGURATION",
                syncErrorMessage: "Invalid billing configuration",
                retryable: false,
                preserveIdentifier: true
            }
        );
    }

    const nodeEnv = getEnvValue(envSource, "NODE_ENV", "development").toLowerCase();
    if (
        nodeEnv !== "production" &&
        !secretKey.startsWith("sk_test_") &&
        !secretKey.startsWith("rk_test_")
    ) {
        throw createStripeIntegrationError(
            503,
            "BILLING_STRIPE_TEST_MODE_REQUIRED",
            "Stripe test-mode API key is required outside production",
            {
                failureType: "permanent",
                syncErrorCode: "INVALID_CONFIGURATION",
                syncErrorMessage: "Invalid billing configuration",
                retryable: false,
                preserveIdentifier: true
            }
        );
    }

    return secretKey;
};

/**
 * Verifies a Stripe webhook using the exact raw HTTP request body.
 * This function deliberately performs no persistence or subscription updates.
 */
function verifyStripeWebhookEvent(rawBody, signature, options = {}) {
    const envSource = options.env || env;

    if (!Buffer.isBuffer(rawBody)) {
        throw createStripeIntegrationError(
            400,
            "BILLING_STRIPE_WEBHOOK_INVALID_BODY",
            "Stripe webhook requires the raw request body"
        );
    }

    if (typeof signature !== "string" || !signature.trim()) {
        throw createStripeIntegrationError(
            400,
            "BILLING_STRIPE_WEBHOOK_SIGNATURE_MISSING",
            "Stripe webhook signature is required"
        );
    }

    const webhookSecret = getEnvValue(envSource, "STRIPE_WEBHOOK_SECRET");
    if (!webhookSecret) {
        throw createStripeIntegrationError(
            503,
            "BILLING_STRIPE_WEBHOOK_NOT_CONFIGURED",
            "Stripe webhook signing secret is not configured",
            {
                failureType: "permanent",
                syncErrorCode: "INVALID_CONFIGURATION",
                syncErrorMessage: "Invalid billing configuration",
                retryable: false
            }
        );
    }

    try {
        const tolerance = options.tolerance ?? 300;
        if (!Number.isInteger(tolerance) || tolerance < 0) {
            throw new Error("Invalid webhook tolerance");
        }

        return Stripe.webhooks.constructEvent(
            rawBody,
            signature.trim(),
            webhookSecret,
            tolerance
        );
    } catch {
        throw createStripeIntegrationError(
            400,
            "BILLING_STRIPE_WEBHOOK_SIGNATURE_INVALID",
            "Stripe webhook signature verification failed"
        );
    }
}

const getStripeMeterEventName = (envSource = env) => {
    const meterEventName = getEnvValue(envSource, "STRIPE_METER_EVENT_NAME");
    if (!meterEventName) {
        throw createStripeIntegrationError(
            503,
            "BILLING_METER_NOT_CONFIGURED",
            "Stripe billing meter event name is not configured",
            {
                failureType: "permanent",
                syncErrorCode: "INVALID_CONFIGURATION",
                syncErrorMessage: "Invalid billing configuration",
                retryable: false,
                preserveIdentifier: true
            }
        );
    }

    return meterEventName;
};

const parseTrustedOrigins = (envSource = env) => {
    const rawOrigins = getEnvValue(envSource, "CLIENT_ORIGIN", "http://localhost:5173");
    const parsed = [];

    for (const entry of rawOrigins.split(",")) {
        const trimmed = entry.trim();
        if (!trimmed || trimmed === "*") {
            continue;
        }
        try {
            const url = new URL(trimmed);
            if (url.protocol === "http:" || url.protocol === "https:") {
                parsed.push(url);
            }
        } catch {
            // Ignore malformed static origin entries
        }
    }

    return parsed;
};

const isTrustedFrontendUrl = (candidateUrl, envSource = env, options = {}) => {
    let parsed;
    try {
        parsed = new URL(candidateUrl);
    } catch {
        return false;
    }

    if (parsed.username || parsed.password) {
        return false;
    }

    const nodeEnv = getEnvValue(envSource, "NODE_ENV", "development").toLowerCase();
    const isProduction = nodeEnv === "production";

    if (isProduction && parsed.protocol !== "https:") {
        return false;
    }

    if (!isProduction && parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return false;
    }

    const hostname = parsed.hostname.toLowerCase();
    const trustedOrigins = parseTrustedOrigins(envSource);
    const tenantSubdomain =
        typeof options.tenant?.subdomain === "string" && options.tenant.subdomain.trim()
            ? options.tenant.subdomain.trim().toLowerCase()
            : null;

    for (const originUrl of trustedOrigins) {
        if (originUrl.origin.toLowerCase() === parsed.origin.toLowerCase()) {
            return true;
        }
    }

    const baseDomains = Array.isArray(envSource?.TENANT_BASE_DOMAINS)
        ? envSource.TENANT_BASE_DOMAINS
        : ["tenantos.com", ...(isProduction ? [] : ["localhost"])];

    for (const baseDomain of baseDomains) {
        const normalizedBase = String(baseDomain || "").trim().toLowerCase();
        if (!normalizedBase) {
            continue;
        }

        if (!isProduction && (normalizedBase === "localhost" || hostname.endsWith(".localhost"))) {
            const isLocalSubdomain =
                hostname === "localhost" || hostname.endsWith(".localhost");
            if (
                isLocalSubdomain &&
                (!tenantSubdomain || hostname === `${tenantSubdomain}.localhost` || hostname === "localhost")
            ) {
                return ["", "5173", "5174", "3000", "4173"].includes(parsed.port);
            }
        }

        if (tenantSubdomain) {
            if (hostname === `${tenantSubdomain}.${normalizedBase}`) {
                return parsed.port === "";
            }
        } else if (hostname === normalizedBase || hostname.endsWith(`.${normalizedBase}`)) {
            if (!isProduction || parsed.port === "") {
                return true;
            }
        }
    }

    return false;
};

/**
 * Validates server-side Stripe redirect/return URL configuration against trusted
 * frontend origins. Always raises a 503 server configuration error rather than a
 * 400 client error because redirect URLs come strictly from server env.
 */
function assertTrustedRedirectUrl(urlString, fieldName, envSource = env, options = {}) {
    if (typeof urlString !== "string" || !urlString.trim()) {
        throw createStripeIntegrationError(
            503,
            "BILLING_INVALID_REDIRECT_URL",
            `${fieldName} server redirect URL is not configured`
        );
    }

    const trimmed = urlString.trim();
    if (!isTrustedFrontendUrl(trimmed, envSource, options)) {
        throw createStripeIntegrationError(
            503,
            "BILLING_INVALID_REDIRECT_URL",
            `${fieldName} server redirect URL configuration is not permitted`
        );
    }

    return trimmed;
}

const buildFallbackTenantOrigin = (tenant, envSource = env) => {
    const trustedOrigins = parseTrustedOrigins(envSource);
    const primaryOrigin = trustedOrigins[0];
    const protocol = primaryOrigin ? primaryOrigin.protocol : "http:";
    const subdomainPrefix =
        typeof tenant?.subdomain === "string" && tenant.subdomain.trim()
            ? `${tenant.subdomain.trim().toLowerCase()}.`
            : "";

    if (primaryOrigin) {
        const host = primaryOrigin.hostname.toLowerCase();
        const portSuffix = primaryOrigin.port ? `:${primaryOrigin.port}` : "";

        if (host === "localhost" || host.endsWith(".localhost")) {
            return `${protocol}//${subdomainPrefix}localhost${portSuffix || ":5173"}`;
        }

        const baseDomains = Array.isArray(envSource?.TENANT_BASE_DOMAINS)
            ? envSource.TENANT_BASE_DOMAINS
            : ["tenantos.com", "localhost"];
        const matchedBase = baseDomains
            .map((domain) => String(domain || "").trim().toLowerCase())
            .filter(Boolean)
            .find((domain) => host === domain || host.endsWith(`.${domain}`));

        if (matchedBase && subdomainPrefix) {
            return `${protocol}//${subdomainPrefix}${matchedBase}${portSuffix}`;
        }

        return primaryOrigin.origin;
    }

    return `http://${subdomainPrefix}localhost:5173`;
};

const resolveConfiguredUrl = ({ envKey, fallbackPath, tenant, envSource = env }) => {
    const rawConfigured = getEnvValue(envSource, envKey);
    if (rawConfigured) {
        const expanded = typeof tenant?.subdomain === "string"
            ? rawConfigured.replace(/\{TENANT_SUBDOMAIN\}/g, tenant.subdomain.trim().toLowerCase())
            : rawConfigured;
        return assertTrustedRedirectUrl(expanded, envKey, envSource, { tenant });
    }

    const nodeEnv = getEnvValue(envSource, "NODE_ENV", "development").toLowerCase();
    if (nodeEnv === "production") {
        throw createStripeIntegrationError(
            503,
            "BILLING_STRIPE_NOT_CONFIGURED",
            `${envKey} is required in production`
        );
    }

    const fallbackUrl = `${buildFallbackTenantOrigin(tenant, envSource)}${fallbackPath}`;
    return assertTrustedRedirectUrl(fallbackUrl, envKey, envSource, { tenant });
};

function resolveCheckoutUrls(tenant, envSource = env) {
    return {
        successUrl: resolveConfiguredUrl({
            envKey: "STRIPE_SUCCESS_URL",
            fallbackPath: "/billing?checkout=success&session_id={CHECKOUT_SESSION_ID}",
            tenant,
            envSource
        }),
        cancelUrl: resolveConfiguredUrl({
            envKey: "STRIPE_CANCEL_URL",
            fallbackPath: "/billing?checkout=cancelled",
            tenant,
            envSource
        })
    };
}

function resolvePortalReturnUrl(tenant, envSource = env) {
    return resolveConfiguredUrl({
        envKey: "STRIPE_PORTAL_RETURN_URL",
        fallbackPath: "/billing",
        tenant,
        envSource
    });
}

const appendFormValue = (params, prefix, value) => {
    if (value === undefined || value === null) {
        return;
    }

    if (Array.isArray(value)) {
        value.forEach((item, index) => {
            appendFormValue(params, `${prefix}[${index}]`, item);
        });
        return;
    }

    if (typeof value === "object") {
        for (const [key, nestedValue] of Object.entries(value)) {
            appendFormValue(params, `${prefix}[${key}]`, nestedValue);
        }
        return;
    }

    params.append(prefix, String(value));
};

const encodeStripeFormBody = (payload) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(payload || {})) {
        appendFormValue(params, key, value);
    }
    return params.toString();
};

const normalizeFetchHeadersToObject = (rawHeaders) => {
    const plain = {};
    if (Array.isArray(rawHeaders)) {
        for (const [key, value] of rawHeaders) {
            plain[key] = value;
        }
    } else if (rawHeaders && typeof rawHeaders.forEach === "function") {
        rawHeaders.forEach((value, key) => {
            plain[key] = value;
        });
    } else if (rawHeaders && typeof rawHeaders === "object") {
        Object.assign(plain, rawHeaders);
    }
    return plain;
};

const wrapCustomFetchForStripeSdk = (fetchImpl) => async (url, init) => {
    const adaptedInit = {
        ...init,
        headers: normalizeFetchHeadersToObject(init?.headers)
    };
    const response = await fetchImpl(String(url), adaptedInit);

    if (
        response &&
        typeof response.text === "function" &&
        response.headers &&
        typeof response.headers.get === "function"
    ) {
        return response;
    }

    const parsed = typeof response?.json === "function" ? await response.json() : {};
    return new Response(JSON.stringify(parsed), {
        status: response?.status || (response?.ok ? 200 : 500),
        headers: { "Content-Type": "application/json" }
    });
};

const resolveSdkHostOptions = (envSource) => {
    const rawBaseUrl = getEnvValue(
        envSource,
        "STRIPE_API_BASE_URL",
        DEFAULT_STRIPE_API_BASE_URL
    );

    if (!rawBaseUrl || rawBaseUrl === DEFAULT_STRIPE_API_BASE_URL) {
        return {};
    }

    try {
        const parsed = new URL(rawBaseUrl);
        return {
            host: parsed.hostname,
            protocol: parsed.protocol.replace(":", ""),
            ...(parsed.port ? { port: parsed.port } : {})
        };
    } catch {
        return {};
    }
};

const resolveStripeSdkInstance = ({ envSource, fetchImpl, stripeSdk }) => {
    if (stripeSdk) {
        return stripeSdk;
    }

    const secretKey = getStripeSecretKey(envSource);
    const stripeVersion = getEnvValue(
        envSource,
        "STRIPE_API_VERSION",
        DEFAULT_STRIPE_API_VERSION
    );
    const timeoutMs = Number.isInteger(envSource?.STRIPE_TIMEOUT_MS)
        ? envSource.STRIPE_TIMEOUT_MS
        : 10000;
    const maxNetworkRetries = Number.isInteger(envSource?.STRIPE_MAX_NETWORK_RETRIES)
        ? envSource.STRIPE_MAX_NETWORK_RETRIES
        : DEFAULT_STRIPE_MAX_NETWORK_RETRIES;
    const hostOptions = resolveSdkHostOptions(envSource);

    const activeFetchOverride =
        fetchImpl ||
        (globalThis.fetch !== NATIVE_FETCH_REF ? globalThis.fetch : null);

    if (typeof activeFetchOverride === "function") {
        return new Stripe(secretKey, {
            apiVersion: stripeVersion,
            timeout: timeoutMs,
            maxNetworkRetries,
            ...hostOptions,
            httpClient: Stripe.createFetchHttpClient(
                wrapCustomFetchForStripeSdk(activeFetchOverride)
            )
        });
    }

    const cacheKey = JSON.stringify([
        secretKey,
        stripeVersion,
        timeoutMs,
        maxNetworkRetries,
        hostOptions.host || "",
        hostOptions.port || "",
        hostOptions.protocol || ""
    ]);

    if (cachedSdkClients.has(cacheKey)) {
        return cachedSdkClients.get(cacheKey);
    }

    const sdk = new Stripe(secretKey, {
        apiVersion: stripeVersion,
        timeout: timeoutMs,
        maxNetworkRetries,
        ...hostOptions
    });
    cachedSdkClients.set(cacheKey, sdk);
    return sdk;
};

const validateSubscriptionId = (subscriptionId) => {
    if (
        typeof subscriptionId !== "string" ||
        !STRIPE_SUBSCRIPTION_ID_PATTERN.test(subscriptionId.trim())
    ) {
        throw createStripeIntegrationError(
            400,
            "BILLING_VALIDATION_ERROR",
            "Valid Stripe subscriptionId (sub_...) is required",
            {
                failureType: "permanent",
                syncErrorCode: "INVALID_CONFIGURATION",
                syncErrorMessage: "Invalid billing configuration",
                retryable: false,
                preserveIdentifier: true
            }
        );
    }

    return subscriptionId.trim();
};

const validateMeterEventInput = ({ customerId, quantity, timestamp, identifier }) => {
    const makeInputError = (message) =>
        createStripeIntegrationError(400, "BILLING_VALIDATION_ERROR", message, {
            failureType: "permanent",
            syncErrorCode: "INVALID_CONFIGURATION",
            syncErrorMessage: "Invalid billing configuration",
            retryable: false,
            preserveIdentifier: true
        });

    if (typeof customerId !== "string" || !STRIPE_CUSTOMER_ID_PATTERN.test(customerId.trim())) {
        throw makeInputError("Valid Stripe customerId (cus_...) is required");
    }

    if (!Number.isSafeInteger(quantity) || quantity <= 0) {
        throw makeInputError("Meter event quantity must be a positive safe integer");
    }

    if (timestamp === undefined || timestamp === null) {
        throw makeInputError("Meter event timestamp is required");
    }

    let unixSeconds;
    if (timestamp instanceof Date) {
        if (!Number.isFinite(timestamp.getTime()) || timestamp.getTime() <= 0) {
            throw makeInputError("Meter event timestamp must be a valid positive Date");
        }
        unixSeconds = Math.floor(timestamp.getTime() / 1000);
    } else if (typeof timestamp === "string") {
        const trimmedTs = timestamp.trim();
        if (!trimmedTs || /^\d+$/.test(trimmedTs)) {
            throw makeInputError("Meter event string timestamp must be a valid ISO-8601 date");
        }
        const parsedMs = Date.parse(trimmedTs);
        if (!Number.isFinite(parsedMs) || parsedMs <= 0) {
            throw makeInputError("Meter event timestamp must be a valid ISO-8601 date");
        }
        unixSeconds = Math.floor(parsedMs / 1000);
    } else if (typeof timestamp === "number") {
        if (!Number.isFinite(timestamp) || timestamp <= 0) {
            throw makeInputError("Meter event numeric timestamp must be positive");
        }
        unixSeconds = timestamp >= 1e12
            ? Math.floor(timestamp / 1000)
            : Math.floor(timestamp);
    } else {
        throw makeInputError("Meter event timestamp must be a Date, ISO string, or Unix epoch");
    }

    if (!Number.isSafeInteger(unixSeconds) || unixSeconds <= 0) {
        throw makeInputError("Meter event timestamp must resolve to a positive Unix second");
    }

    if (
        typeof identifier !== "string" ||
        !identifier.trim() ||
        !METER_IDENTIFIER_PATTERN.test(identifier.trim())
    ) {
        throw makeInputError(
            "Stable meter event identifier (1-100 chars matching ^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$) is required"
        );
    }

    return {
        customerId: customerId.trim(),
        quantity,
        unixSeconds,
        identifier: identifier.trim()
    };
};

const isTimeoutLikeStripeError = (error) => {
    const rawName = String(error?.detail?.name || error?.name || "");
    const rawCode = String(error?.detail?.code || error?.code || "");
    const rawMsg = String(error?.message || "");

    return (
        rawName === "TimeoutError" ||
        rawName === "AbortError" ||
        rawCode === "ETIMEDOUT" ||
        rawCode === "ESOCKETTIMEDOUT" ||
        /timed?\s*out|timeout/i.test(rawMsg)
    );
};

const mapStripeOperationError = (error) => {
    if (error && error.code && String(error.code).startsWith("BILLING_")) {
        return error;
    }

    const type = String(error?.type || error?.name || "");
    const statusCode = Number(error?.statusCode);

    if (
        type === "StripeAuthenticationError" ||
        type === "StripePermissionError" ||
        statusCode === 401 ||
        statusCode === 403
    ) {
        return createStripeIntegrationError(
            502,
            "BILLING_STRIPE_AUTH_FAILED",
            "Stripe authentication or permission configuration failed",
            {
                failureType: "permanent",
                syncErrorCode: "INVALID_CONFIGURATION",
                syncErrorMessage: "Invalid billing configuration",
                retryable: false,
                preserveIdentifier: true
            }
        );
    }

    if (type === "StripeRateLimitError" || statusCode === 429) {
        return createStripeIntegrationError(
            429,
            "BILLING_STRIPE_RATE_LIMITED",
            "Stripe rate limit exceeded; retry later with the same identifier",
            {
                failureType: "retryable",
                syncErrorCode: "RATE_LIMIT",
                syncErrorMessage: "Stripe rate limit exceeded",
                retryable: true,
                preserveIdentifier: true
            }
        );
    }

    if (
        type === "StripeInvalidRequestError" ||
        type === "StripeIdempotencyError" ||
        (statusCode >= 400 && statusCode < 500)
    ) {
        return createStripeIntegrationError(
            502,
            "BILLING_STRIPE_REQUEST_FAILED",
            "Billing provider request could not be completed",
            {
                failureType: "permanent",
                syncErrorCode: "PROVIDER_ERROR",
                syncErrorMessage: "Stripe request failed",
                retryable: false,
                preserveIdentifier: true
            }
        );
    }

    if (isTimeoutLikeStripeError(error)) {
        return createStripeIntegrationError(
            504,
            "BILLING_STRIPE_TIMEOUT",
            "Billing provider request timed out; outcome uncertain — preserve identifier on reconciliation",
            {
                failureType: "uncertain",
                syncErrorCode: "UNKNOWN_OUTCOME",
                syncErrorMessage: "Unknown synchronization outcome",
                retryable: true,
                preserveIdentifier: true
            }
        );
    }

    if (type === "StripeConnectionError") {
        return createStripeIntegrationError(
            503,
            "BILLING_STRIPE_UNAVAILABLE",
            "Unable to reach billing provider",
            {
                failureType: "uncertain",
                syncErrorCode: "NETWORK_ERROR",
                syncErrorMessage: "Network error",
                retryable: true,
                preserveIdentifier: true
            }
        );
    }

    return createStripeIntegrationError(
        503,
        "BILLING_STRIPE_UNAVAILABLE",
        "Billing provider request failed with an uncertain outcome",
        {
            failureType: "uncertain",
            syncErrorCode: "UNKNOWN_OUTCOME",
            syncErrorMessage: "Unknown synchronization outcome",
            retryable: true,
            preserveIdentifier: true
        }
    );
};

/**
 * Creates a centralized Stripe service client backed by the official Stripe SDK.
 *
 * @param {object} [options]
 * @param {object} [options.env]
 * @param {Function} [options.fetchImpl]
 * @param {object} [options.stripeSdk]
 */
function createStripeClient(options = {}) {
    const envSource = options.env || env;
    const getSdk = () =>
        resolveStripeSdkInstance({
            envSource,
            fetchImpl: options.fetchImpl,
            stripeSdk: options.stripeSdk
        });

    return {
        async createCustomer({ tenantId, subdomain, billingEmail, idempotencyKey }) {
            const sdk = getSdk();
            // Keep parameters strictly tenant-level and deterministic so retries
            // across different admin users/instances never trigger Stripe idempotency mismatches.
            const payload = {
                name: tenantId,
                metadata: {
                    tenantId,
                    subdomain: subdomain || ""
                }
            };

            if (typeof billingEmail === "string" && billingEmail.trim()) {
                payload.email = billingEmail.trim();
            }

            let customer;
            try {
                customer = await sdk.customers.create(payload, {
                    idempotencyKey: idempotencyKey || `tenantos_customer_${tenantId}`
                });
            } catch (error) {
                throw mapStripeOperationError(error);
            }

            if (!customer || typeof customer.id !== "string" || !customer.id.trim()) {
                throw createStripeIntegrationError(
                    503,
                    "BILLING_STRIPE_UNAVAILABLE",
                    "Invalid customer response from billing provider"
                );
            }

            return {
                id: customer.id.trim()
            };
        },

        async createCheckoutSession({
            customerId,
            priceId,
            metered = true,
            tenantId,
            subdomain,
            successUrl,
            cancelUrl,
            idempotencyKey
        }) {
            const sdk = getSdk();
            const lineItem = {
                price: priceId
            };
            if (!metered) {
                lineItem.quantity = 1;
            }

            const payload = {
                mode: "subscription",
                customer: customerId,
                client_reference_id: tenantId,
                success_url: successUrl,
                cancel_url: cancelUrl,
                line_items: [lineItem],
                metadata: {
                    tenantId,
                    subdomain: subdomain || ""
                },
                subscription_data: {
                    metadata: {
                        tenantId,
                        subdomain: subdomain || ""
                    }
                }
            };

            let session;
            try {
                session = await sdk.checkout.sessions.create(payload, {
                    idempotencyKey: idempotencyKey || crypto.randomUUID()
                });
            } catch (error) {
                throw mapStripeOperationError(error);
            }

            if (!session || typeof session.id !== "string" || typeof session.url !== "string") {
                throw createStripeIntegrationError(
                    503,
                    "BILLING_STRIPE_UNAVAILABLE",
                    "Invalid checkout session response from billing provider"
                );
            }

            return {
                id: session.id,
                url: session.url
            };
        },

        async createBillingPortalSession({ customerId, returnUrl, idempotencyKey }) {
            const sdk = getSdk();

            let session;
            try {
                session = await sdk.billingPortal.sessions.create(
                    {
                        customer: customerId,
                        return_url: returnUrl
                    },
                    {
                        idempotencyKey: idempotencyKey || crypto.randomUUID()
                    }
                );
            } catch (error) {
                throw mapStripeOperationError(error);
            }

            if (!session || typeof session.id !== "string" || typeof session.url !== "string") {
                throw createStripeIntegrationError(
                    503,
                    "BILLING_STRIPE_UNAVAILABLE",
                    "Invalid portal session response from billing provider"
                );
            }

            return {
                id: session.id,
                url: session.url
            };
        },

        async retrieveSubscription({ subscriptionId } = {}) {
            const safeSubscriptionId = validateSubscriptionId(subscriptionId);
            const sdk = getSdk();

            let subscription;
            try {
                subscription = await sdk.subscriptions.retrieve(safeSubscriptionId);
            } catch (error) {
                throw mapStripeOperationError(error);
            }

            if (
                !subscription ||
                typeof subscription !== "object" ||
                typeof subscription.id !== "string" ||
                !subscription.id.trim()
            ) {
                throw createStripeIntegrationError(
                    503,
                    "BILLING_STRIPE_UNAVAILABLE",
                    "Invalid subscription response from billing provider"
                );
            }

            return subscription;
        },

        async listCustomerSubscriptions({ customerId, status = "all", limit = 100 } = {}) {
            if (
                typeof customerId !== "string" ||
                !/^cus_[A-Za-z0-9]+$/.test(customerId.trim())
            ) {
                throw createStripeIntegrationError(
                    400,
                    "BILLING_VALIDATION_ERROR",
                    "Valid Stripe customer ID is required"
                );
            }

            const allowedStatuses = [
                "all",
                "active",
                "canceled",
                "incomplete",
                "incomplete_expired",
                "past_due",
                "trialing",
                "unpaid",
                "paused"
            ];

            if (!allowedStatuses.includes(status)) {
                throw createStripeIntegrationError(
                    400,
                    "BILLING_VALIDATION_ERROR",
                    "Valid Stripe subscription status is required"
                );
            }

            if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
                throw createStripeIntegrationError(
                    400,
                    "BILLING_VALIDATION_ERROR",
                    "Stripe subscription limit must be an integer between 1 and 100"
                );
            }

            const sdk = getSdk();

            try {
                const result = await sdk.subscriptions.list({
                    customer: customerId.trim(),
                    status,
                    limit
                });

                return result.data;
            } catch (error) {
                throw mapStripeOperationError(error);
            }
        },

        async submitUsageMeterEvent({ customerId, quantity, timestamp, identifier }) {
            // Fail fast on missing secret/test-mode or missing STRIPE_METER_EVENT_NAME config
            // without guessing a default meter event name.
            const sdk = getSdk();
            const meterEventName = getStripeMeterEventName(envSource);
            const validated = validateMeterEventInput({
                customerId,
                quantity,
                timestamp,
                identifier
            });

            let event;
            try {
                event = await sdk.billing.meterEvents.create(
                    {
                        event_name: meterEventName,
                        payload: {
                            stripe_customer_id: validated.customerId,
                            value: String(validated.quantity)
                        },
                        timestamp: validated.unixSeconds,
                        identifier: validated.identifier
                    },
                    {
                        // Preserve the exact batch identifier for both Stripe event deduplication
                        // and HTTP-level idempotent retries.
                        idempotencyKey: validated.identifier
                    }
                );
            } catch (error) {
                throw mapStripeOperationError(error);
            }

            return {
                submitted: true,
                identifier:
                    typeof event?.identifier === "string" && event.identifier.trim()
                        ? event.identifier.trim()
                        : validated.identifier,
                eventName:
                    typeof event?.event_name === "string" && event.event_name.trim()
                        ? event.event_name.trim()
                        : meterEventName,
                customerId: validated.customerId,
                quantity: validated.quantity,
                timestamp: Number.isSafeInteger(event?.timestamp)
                    ? event.timestamp
                    : validated.unixSeconds,
                created: Number.isSafeInteger(event?.created) ? event.created : null
            };
        }
    };
}

/**
 * Convenience entry point for submitting a single daily usage batch meter event
 * through the centralized Stripe service.
 */
async function submitUsageMeterEvent(params, options = {}) {
    return createStripeClient(options).submitUsageMeterEvent(params);
}

async function retrieveSubscription(params, options = {}) {
    return createStripeClient(options).retrieveSubscription(params);
}

async function listCustomerSubscriptions(params, options = {}) {
    return createStripeClient(options).listCustomerSubscriptions(params);
}

module.exports = {
    DEFAULT_STRIPE_API_VERSION,
    DEFAULT_STRIPE_MAX_NETWORK_RETRIES,
    createStripeClient,
    retrieveSubscription,
    listCustomerSubscriptions,
    submitUsageMeterEvent,
    verifyStripeWebhookEvent,
    getStripeSecretKey,
    getStripeMeterEventName,
    assertTrustedRedirectUrl,
    resolveCheckoutUrls,
    resolvePortalReturnUrl,
    encodeStripeFormBody,
    validateSubscriptionId,
    validateMeterEventInput,
    mapStripeOperationError
};
