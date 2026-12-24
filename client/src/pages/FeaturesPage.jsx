import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SlidersHorizontal, ToggleLeft, ToggleRight, RefreshCw } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { extractRbacError, getFeatures, updateFeature } from '../services/rbacService';

export default function FeaturesPage() {
  const { can, logout, refreshPermissions } = useAuth();
  const navigate = useNavigate();

  const [features, setFeatures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const canManage = can('features.manage');

  const fetchFeaturesList = useCallback(async () => {
    const response = await getFeatures();
    return response?.data?.features || [];
  }, []);

  const loadFeatures = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const list = await fetchFeaturesList();
      setFeatures(list);
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to load workspace feature flags.');
      if (parsed.isUnauthorized) {
        logout();
        navigate('/login', { replace: true });
        return;
      }
      setError(parsed.message);
    } finally {
      setLoading(false);
    }
  }, [fetchFeaturesList, logout, navigate]);

  useEffect(() => {
    let active = true;
    fetchFeaturesList()
      .then((list) => {
        if (!active) return;
        setFeatures(list);
        setError('');
      })
      .catch((err) => {
        if (!active) return;
        const parsed = extractRbacError(err, 'Unable to load workspace feature flags.');
        if (parsed.isUnauthorized) {
          logout();
          navigate('/login', { replace: true });
          return;
        }
        setError(parsed.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fetchFeaturesList, logout, navigate]);

  async function toggleFeature(feature) {
    if (!canManage || busyKey) return;
    setBusyKey(feature.key);
    setError('');
    setNotice('');

    try {
      const response = await updateFeature(feature.key, !feature.enabled);
      const updated = response?.data?.feature;
      setFeatures((current) =>
        current.map((item) =>
          item.key === feature.key
            ? {
                ...item,
                enabled: updated ? updated.enabled : !feature.enabled,
                updatedAt: updated?.updatedAt || new Date().toISOString(),
              }
            : item
        )
      );
      setNotice(`${feature.name} ${!feature.enabled ? 'enabled' : 'disabled'} for this workspace.`);
      try {
        await refreshPermissions();
      } catch {
        // Session refresh errors are handled cleanly by AuthProvider.
      }
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to update feature flag.');
      if (parsed.isUnauthorized) {
        logout();
        navigate('/login', { replace: true });
        return;
      }
      setError(parsed.message);
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section className="tb-management">
      <div className="tb-management-heading">
        <div>
          <span className="tb-management-eyebrow">TENANT CAPABILITIES</span>
          <h2>Feature flags</h2>
          <p>Enable or disable tenant-scoped platform capabilities.</p>
        </div>
        <button type="button" className="tb-role-cancel" onClick={loadFeatures} disabled={loading}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      {error && <div className="tb-alert-error" role="alert">{error}</div>}
      {notice && <div className="tb-alert-success" role="status">{notice}</div>}

      {loading ? (
        <div className="tb-loading-box" role="status">Loading feature flags…</div>
      ) : features.length === 0 ? (
        <p className="tb-empty-state">No feature flags available.</p>
      ) : (
        <div className="tb-feature-grid">
          {features.map((feature) => (
            <article className="tb-role-card" key={feature.key}>
              <div className="tb-role-card-head">
                <span className="tb-role-icon"><SlidersHorizontal size={20} /></span>
                <span className={`tb-member-status ${feature.enabled ? 'tb-status-active' : 'tb-status-inactive'}`}>
                  {feature.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>

              <h3>{feature.name}</h3>
              <p>{feature.description || feature.key}</p>
              <small className="tb-system-label">Key: {feature.key}</small>

              <div className="tb-role-actions">
                <span className="tb-system-label">
                  {feature.updatedAt
                    ? `Updated ${new Date(feature.updatedAt).toLocaleDateString()}`
                    : 'Default state'}
                </span>
                {canManage && (
                  <button
                    type="button"
                    className="tb-toggle-btn"
                    disabled={busyKey === feature.key}
                    onClick={() => toggleFeature(feature)}
                  >
                    {feature.enabled ? <ToggleRight size={17} /> : <ToggleLeft size={17} />}
                    {busyKey === feature.key
                      ? 'Saving…'
                      : feature.enabled
                        ? 'Disable'
                        : 'Enable'}
                  </button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
