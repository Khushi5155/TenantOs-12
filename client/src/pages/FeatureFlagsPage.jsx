import { useMemo, useState } from 'react';
import { Search, Flag, ShieldCheck, AlertCircle } from 'lucide-react';

const initialFlags = [
  { id: 'advanced-analytics', name: 'Advanced Analytics', description: 'Enable advanced workspace usage and analytics views.', category: 'Analytics', enabled: true },
  { id: 'project-management', name: 'Project Management', description: 'Enable project planning and management tools.', category: 'Projects', enabled: true },
  { id: 'team-invitations', name: 'Team Invitations', description: 'Allow workspace administrators to invite team members.', category: 'Team', enabled: true },
  { id: 'custom-roles', name: 'Custom Roles', description: 'Allow creation of custom workspace roles.', category: 'Access', enabled: false },
  { id: 'audit-logs', name: 'Audit Logs', description: 'Enable workspace audit history and activity records.', category: 'Security', enabled: false },
  { id: 'api-access', name: 'API Access', description: 'Enable external API integrations for the workspace.', category: 'Integrations', enabled: false },
];

export default function FeatureFlagsPage() {
  const [flags, setFlags] = useState(initialFlags);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');

  const filteredFlags = useMemo(() => flags.filter((flag) => {
    const matchesSearch = `${flag.name} ${flag.description} ${flag.category}`
      .toLowerCase().includes(search.toLowerCase());
    const matchesFilter = filter === 'all'
      || (filter === 'enabled' && flag.enabled)
      || (filter === 'disabled' && !flag.enabled);
    return matchesSearch && matchesFilter;
  }), [flags, search, filter]);

  const toggleFlag = (id) => {
    setFlags((current) => current.map((flag) =>
      flag.id === id ? { ...flag, enabled: !flag.enabled } : flag
    ));
  };

  const enabledCount = flags.filter((flag) => flag.enabled).length;

  return (
    <section className="tb-management" aria-labelledby="feature-flags-title">
      <div className="tb-demo-notice" role="status">
        <AlertCircle size={20} aria-hidden="true" />
        <div>
          <strong>Demo mode — local changes only</strong>
          <div>Feature flag API integration is pending backend confirmation. Changes on this page are not saved to the server.</div>
        </div>
      </div>

      <div className="tb-management-heading">
        <div>
          <span className="tb-management-eyebrow">WORKSPACE CONFIGURATION</span>
          <h2 id="feature-flags-title">Feature Settings</h2>
          <p>Manage optional capabilities available in this workspace.</p>
        </div>
        <div className="tb-management-count">
          <Flag size={18} aria-hidden="true" />
          {enabledCount} of {flags.length} enabled
        </div>
      </div>

      <div className="tb-management-toolbar">
        <label className="tb-search">
          <Search size={18} aria-hidden="true" />
          <input
            type="search"
            placeholder="Search features..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            aria-label="Search feature flags"
          />
        </label>
        <label className="tb-flag-filter">
          <span className="tb-sr-only">Filter features</span>
          <select value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="all">All features</option>
            <option value="enabled">Enabled</option>
            <option value="disabled">Disabled</option>
          </select>
        </label>
      </div>

      <div className="tb-flag-list">
        {filteredFlags.length ? filteredFlags.map((flag) => (
          <article className="tb-flag-card" key={flag.id}>
            <div className="tb-flag-icon"><ShieldCheck size={21} aria-hidden="true" /></div>
            <div className="tb-flag-content">
              <div className="tb-flag-title">
                <h3>{flag.name}</h3>
                <span className="tb-flag-category">{flag.category}</span>
              </div>
              <p>{flag.description}</p>
              <span className={`tb-flag-status ${flag.enabled ? 'is-enabled' : 'is-disabled'}`}>
                {flag.enabled ? 'Enabled locally' : 'Disabled locally'}
              </span>
            </div>
            <label className="tb-switch">
              <input
                type="checkbox"
                checked={flag.enabled}
                onChange={() => toggleFlag(flag.id)}
                aria-label={`${flag.enabled ? 'Disable' : 'Enable'} ${flag.name} (demo only)`}
              />
              <span className="tb-switch-track" aria-hidden="true" />
            </label>
          </article>
        )) : (
          <div className="tb-empty-state" role="status">
            No feature flags match your search.
          </div>
        )}
      </div>

      <p className="tb-demo-footnote">
        Feature availability and authorization must ultimately be enforced by the backend.
        These illustrative flags are not connected to tenant configuration or user permissions.
      </p>
    </section>
  );
}

