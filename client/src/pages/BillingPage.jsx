import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CreditCard,
  Activity,
  CalendarDays,
  Receipt,
  Info,
  RefreshCw,
  ExternalLink,
} from 'lucide-react';

import { useAuth } from '../hooks/useAuth';
import {
  extractRbacError,
  getFeatures,
} from '../services/rbacService';
import {
  getBillingSubscription,
  getBillingUsage,
  getBillingUsageHistory,
  createBillingCheckoutSession,
  createBillingPortalSession,
} from '../services/billingService';

function formatDate(value) {
  if (!value) return 'Not available';

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return 'Not available';

  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatNumber(value) {
  return Number(value || 0).toLocaleString('en-IN');
}

function getErrorMessage(error) {
  const code = String(
    error?.response?.data?.code || ''
  ).toUpperCase();

  if (code === 'FEATURE_DISABLED') {
    return 'Billing is not enabled for this workspace.';
  }

  return (
    error?.response?.data?.message ||
    extractRbacError(error, 'Unable to complete the billing request.').message
  );
}

function redirectToSession(data) {
  const url = data?.data?.url;

  if (!url) {
    throw new Error('The billing service did not return a session URL.');
  }

  const parsedUrl = new URL(url);

  if (!['https:', 'http:'].includes(parsedUrl.protocol)) {
    throw new Error('The billing service returned an invalid URL.');
  }

  window.location.assign(parsedUrl.toString());
}

export default function BillingPage() {
  const {
    can,
    logout,
    loading: authLoading,
  } = useAuth();

  const navigate = useNavigate();

  const canView = can('billing.view');
  const canManage = can('billing.manage');

  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState('');
  const [featureDisabled, setFeatureDisabled] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [needsPortal, setNeedsPortal] = useState(false);

  const [subscription, setSubscription] = useState(null);
  const [usage, setUsage] = useState(null);
  const [history, setHistory] = useState(null);

  const handleError = useCallback(
    (err) => {
      const code = String(
        err?.response?.data?.code || ''
      ).toUpperCase();

      const status = err?.response?.status;

      if (status === 401) {
        logout();
        navigate('/login', { replace: true });
        return;
      }

      if (code === 'FEATURE_DISABLED') {
        setFeatureDisabled(true);
        setError('Billing is not enabled for this workspace.');
        return;
      }

      if (
        code === 'BILLING_SUBSCRIPTION_ALREADY_ACTIVE' ||
        code === 'BILLING_SUBSCRIPTION_REQUIRES_PORTAL'
      ) {
        setNeedsPortal(true);
      }

      setError(getErrorMessage(err));
    },
    [logout, navigate]
  );

  const loadBilling = useCallback(async () => {
    setLoading(true);
    setError('');
    setNotice('');
    setFeatureDisabled(false);
    setNeedsPortal(false);

    try {
      if (!canView) {
        setLoading(false);
        return;
      }
      const featureResponse = await getFeatures();
      const features = featureResponse?.data?.features || [];

      const billingFeature = features.find(
        (feature) => feature.key === 'metered_billing'
      );

      if (!billingFeature?.enabled) {
        setFeatureDisabled(true);
        setLoading(false);
        return;
      }


      const results = await Promise.all([
        getBillingSubscription(),
        getBillingUsage(),
        getBillingUsageHistory(),
      ]);

      setSubscription(results[0]?.data || null);
      setUsage(results[1]?.data || null);
      setHistory(results[2]?.data || null);
    } catch (err) {
      handleError(err);
    } finally {
      setLoading(false);
    }
  }, [canView, handleError]);

  useEffect(() => {
    if (authLoading) return;

    let active = true;

    async function load() {
      await loadBilling();
    }

    if (active) load();

    return () => {
      active = false;
    };
  }, [authLoading, loadBilling]);

  async function handleCheckout() {
    if (!canManage || actionBusy) return;

    setActionBusy('checkout');
    setError('');
    setNotice('');

    try {
      const response = await createBillingCheckoutSession('pro');
      redirectToSession(response);
    } catch (err) {
      handleError(err);
    } finally {
      setActionBusy('');
    }
  }

  async function handlePortal() {
    if (!canManage || actionBusy) return;

    setActionBusy('portal');
    setError('');
    setNotice('');

    try {
      const response = await createBillingPortalSession();
      redirectToSession(response);
    } catch (err) {
      handleError(err);
    } finally {
      setActionBusy('');
    }
  }

  if (authLoading || loading) {
    return (
      <section className="tb-management tb-billing">
        <div className="tb-loading-box" role="status">
          Loading billing information...
        </div>
      </section>
    );
  }

  if (featureDisabled) {
    return (
      <section className="tb-management tb-billing">
        <div className="tb-management-heading">
          <div>
            <span className="tb-management-eyebrow">WORKSPACE FINANCE</span>
            <h2>Billing overview</h2>
          </div>
        </div>

        <div className="tb-alert-info" role="status">
          <Info size={17} />
          Billing is not enabled for this workspace.
        </div>
      </section>
    );
  }

  if (!canView) {
    return (
      <section className="tb-management tb-billing">
        <div className="tb-management-heading">
          <div>
            <span className="tb-management-eyebrow">WORKSPACE FINANCE</span>
            <h2>Billing overview</h2>
          </div>
        </div>

        <div className="tb-alert-error" role="alert">
          You do not have permission to view billing information.
        </div>
      </section>
    );
  }

  const currentPeriod = usage?.currentPeriod || {};
  const previousPeriod = usage?.previousPeriod || {};
  const syncStatuses = currentPeriod.bySyncStatus || {};

  const summary = [
    {
      label: 'Subscription plan',
      value: subscription?.planName || 'No active plan',
      description: subscription?.hasSubscription
        ? (subscription?.planKey || 'Current plan')
        : 'No subscription',
      icon: CreditCard,
    },
    {
      label: 'Billing status',
      value: subscription?.subscriptionStatus || 'Not available',
      description: subscription?.hasSubscription
        ? 'Current subscription status'
        : 'No subscription found',
      icon: Receipt,
    },
    {
      label: 'API requests',
      value: formatNumber(currentPeriod.quantity),
      description: 'Current billing period',
      icon: Activity,
    },
    {
      label: 'Billing period',
      value: formatDate(currentPeriod.start),
      description: `Ends ${formatDate(currentPeriod.end)}`,
      icon: CalendarDays,
    },
  ];

  return (
    <section className="tb-management tb-billing">
      <div className="tb-management-heading">
        <div>
          <span className="tb-management-eyebrow">WORKSPACE FINANCE</span>
          <h2>Billing overview</h2>
          <p>
            Monitor your subscription, API consumption and billing activity.
          </p>
        </div>

        <button
          type="button"
          className="tb-role-cancel"
          onClick={loadBilling}
          disabled={loading || Boolean(actionBusy)}
        >
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      {error && (
        <div className="tb-alert-error" role="alert">
          {error}
        </div>
      )}

      {notice && (
        <div className="tb-alert-success" role="status">
          {notice}
        </div>
      )}

      {usage?.isProvisionalPeriod && (
        <div className="tb-alert-info" role="status">
          <Info size={17} />
          A provisional UTC calendar-month period is being displayed because
          a confirmed billing period is unavailable.
        </div>
      )}

      {usage?.currentPeriod?.isApproximate && (
        <div className="tb-alert-info" role="status">
          Usage period boundaries are approximate. The backend reports
          that finer-grained tracking may be required.
        </div>
      )}

      <div className="tb-billing-grid">
        {summary.map(({ label, value, description, icon: Icon }) => (
          <article className="tb-billing-card" key={label}>
            <div className="tb-billing-card-top">
              <span className="tb-icon">
                <Icon size={19} />
              </span>
              <span>{label}</span>
            </div>

            <h3>{value}</h3>
            <p>{description}</p>
          </article>
        ))}
      </div>

      <section className="tb-billing-section">
        <div className="tb-billing-section-heading">
          <div>
            <span className="tb-management-eyebrow">SUBSCRIPTION</span>
            <h3>Subscription details</h3>
          </div>
        </div>

        <div className="tb-billing-empty">
          <CreditCard size={30} />

          {subscription?.hasSubscription ? (
            <>
              <strong>{subscription.planName || subscription.planKey}</strong>
              <p>
                Status: {subscription.subscriptionStatus || 'Not available'}
              </p>
              <p>
                Billing period: {formatDate(subscription.billingPeriodStart)}
                {' - '}
                {formatDate(subscription.billingPeriodEnd)}
              </p>
            </>
          ) : (
            <>
              <strong>No subscription found</strong>
              <p>
                Choose a subscription plan to start using metered billing.
              </p>
            </>
          )}

          {canManage && (
            <div className="tb-role-actions">
              {["none", "canceled", "incomplete_expired"].includes(String(subscription?.subscriptionStatus || "").toLowerCase()) && (
                <button
                  type="button"
                  className="tb-role-save"
                  onClick={handleCheckout}
                  disabled={Boolean(actionBusy)}
                >
                  {actionBusy === 'checkout' ? 'Preparing...' : 'Upgrade to Pro'}
                  <ExternalLink size={15} />
                </button>
              )}

              {(subscription?.hasCustomer || needsPortal) && (
                <button
                  type="button"
                  className="tb-role-cancel"
                  onClick={handlePortal}
                  disabled={Boolean(actionBusy)}
                >
                  {actionBusy === 'portal' ? 'Opening...' : 'Open Billing Portal'}
                  <ExternalLink size={15} />
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="tb-billing-section">
        <div className="tb-billing-section-heading">
          <div>
            <span className="tb-management-eyebrow">USAGE ANALYTICS</span>
            <h3>API usage history</h3>
          </div>
        </div>

        <div className="tb-billing-grid">
          <article className="tb-billing-card">
            <div className="tb-billing-card-top">
              <Activity size={19} />
              <span>Current period</span>
            </div>
            <h3>{formatNumber(currentPeriod.quantity)}</h3>
            <p>
              {formatDate(currentPeriod.start)} - {formatDate(currentPeriod.end)}
            </p>
          </article>

          <article className="tb-billing-card">
            <div className="tb-billing-card-top">
              <CalendarDays size={19} />
              <span>Previous period</span>
            </div>
            <h3>{formatNumber(previousPeriod.quantity)}</h3>
            <p>
              {formatDate(previousPeriod.start)} - {formatDate(previousPeriod.end)}
            </p>
          </article>
        </div>

        <div className="tb-billing-empty">
          <strong>Current period sync status</strong>
          <p>Pending: {formatNumber(syncStatuses.pending)}</p>
          <p>Processing: {formatNumber(syncStatuses.processing)}</p>
          <p>Synced: {formatNumber(syncStatuses.synced)}</p>
          <p>Failed: {formatNumber(syncStatuses.failed)}</p>
        </div>

        <div className="tb-billing-section-heading">
          <h3>Daily usage records</h3>
        </div>

        {history?.days?.length > 0 ? (
          <div className="tb-billing-empty">
            {history.days.map((day) => (
              <div key={day.date}>
                <strong>{formatDate(day.date)}</strong>
                <p>API requests: {formatNumber(day.quantity)}</p>
                <p>
                  Sync statuses:{' '}
                  {Array.isArray(day.syncStatuses)
                    ? day.syncStatuses.join(', ')
                    : 'Not available'}
                </p>
              </div>
            ))}
          </div>
        ) : (
          <div className="tb-billing-empty">
            <Activity size={30} />
            <strong>No daily usage records available</strong>
            <p>Daily API usage records will appear here when available.</p>
          </div>
        )}
      </section>
    </section>
  );
}
