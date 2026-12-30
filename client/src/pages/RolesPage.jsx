import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck, Users, FolderKanban, Settings,
  Search, Plus, Pencil, Trash2, X, Save, RefreshCw,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import {
  createRole,
  deleteRole,
  extractRbacError,
  getFeatures,
  getPermissions,
  getRoles,
  updateRole,
} from '../services/rbacService';

const emptyForm = {
  name: '',
  description: '',
  permissions: [],
};

export default function RolesPage() {
  const { can, logout, refreshPermissions } = useAuth();
  const navigate = useNavigate();

  const [roles, setRoles] = useState([]);
  const [catalogue, setCatalogue] = useState([]);
  const [customRolesEnabled, setCustomRolesEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [pageError, setPageError] = useState('');
  const [modalError, setModalError] = useState('');
  const [notice, setNotice] = useState('');

  const canCreate = can('roles.create');
  const canUpdate = can('roles.update');
  const canDelete = can('roles.delete');
  const canViewFeatures = can('features.view');

  const fetchRolesPayload = useCallback(async () => {
    const requests = [getRoles({ limit: 100 }), getPermissions()];
    if (canViewFeatures) {
      requests.push(getFeatures());
    }
    return Promise.all(requests);
  }, [canViewFeatures]);

  const applyRolesPayload = useCallback(([rolesRes, permRes, featuresRes]) => {
    setRoles(rolesRes?.data?.roles || []);
    setCatalogue(permRes?.data?.permissions || []);

    if (featuresRes) {
      const flag = (featuresRes?.data?.features || []).find(
        (item) => item.key === 'custom_roles'
      );
      setCustomRolesEnabled(flag ? flag.enabled === true : false);
    }
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setPageError('');

    try {
      const payload = await fetchRolesPayload();
      applyRolesPayload(payload);
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to load workspace roles.');
      if (parsed.isUnauthorized) {
        logout();
        navigate('/login', { replace: true });
        return;
      }
      setPageError(parsed.message);
    } finally {
      setLoading(false);
    }
  }, [applyRolesPayload, fetchRolesPayload, logout, navigate]);

  useEffect(() => {
    let active = true;
    fetchRolesPayload()
      .then((payload) => {
        if (!active) return;
        applyRolesPayload(payload);
        setPageError('');
      })
      .catch((err) => {
        if (!active) return;
        const parsed = extractRbacError(err, 'Unable to load workspace roles.');
        if (parsed.isUnauthorized) {
          logout();
          navigate('/login', { replace: true });
          return;
        }
        setPageError(parsed.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applyRolesPayload, fetchRolesPayload, logout, navigate]);

  const groupedCatalogue = useMemo(() => {
    const groups = new Map();
    for (const perm of catalogue) {
      if (!groups.has(perm.module)) {
        groups.set(perm.module, []);
      }
      groups.get(perm.module).push(perm);
    }
    return Array.from(groups.entries());
  }, [catalogue]);

  const filteredRoles = useMemo(
    () =>
      roles.filter((role) =>
        `${role.name} ${role.slug} ${role.description}`
          .toLowerCase()
          .includes(search.toLowerCase())
      ),
    [roles, search]
  );

  function openCreate() {
    if (!canCreate || !customRolesEnabled || catalogue.length === 0) return;
    setEditingId(null);
    setForm({
      name: '',
      description: '',
      permissions: catalogue.some((p) => p.key === 'dashboard.view')
        ? ['dashboard.view']
        : [],
    });
    setModalError('');
    setModalOpen(true);
  }

  function openEdit(role) {
    if (role.isSystem || !canUpdate) return;
    setEditingId(role.id);
    setForm({
      name: role.name || '',
      description: role.description || '',
      permissions: Array.isArray(role.permissions) ? [...role.permissions] : [],
    });
    setModalError('');
    setModalOpen(true);
  }

  function closeModal() {
    if (saving) return;
    setModalOpen(false);
    setEditingId(null);
    setModalError('');
  }

  function togglePermission(permissionKey) {
    setForm((current) => ({
      ...current,
      permissions: current.permissions.includes(permissionKey)
        ? current.permissions.filter((item) => item !== permissionKey)
        : [...current.permissions, permissionKey],
    }));
  }

  async function saveRole(event) {
    event.preventDefault();
    if (saving) return;

    const hasPermission = editingId ? canUpdate : canCreate;
    if (!hasPermission || !customRolesEnabled) return;

    const name = form.name.trim();
    if (name.length < 2) {
      setModalError('Role name must be at least 2 characters.');
      return;
    }

    if (form.permissions.length === 0) {
      setModalError('Select at least one permission from the catalogue.');
      return;
    }

    setSaving(true);
    setModalError('');
    setNotice('');

    try {
      if (editingId) {
        await updateRole(editingId, {
          name,
          description: form.description.trim(),
          permissions: form.permissions,
        });
        setNotice(`Role "${name}" updated.`);
      } else {
        await createRole({
          name,
          description: form.description.trim(),
          permissions: form.permissions,
        });
        setNotice(`Role "${name}" created.`);
      }

      setModalOpen(false);
      setEditingId(null);
      await loadData();
      try {
        await refreshPermissions();
      } catch {
        // Handled by AuthProvider on session checks.
      }
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to save role.');
      if (parsed.isUnauthorized) {
        logout();
        navigate('/login', { replace: true });
        return;
      }
      setModalError(parsed.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteRole(role) {
    if (role.isSystem || !canDelete || deletingId) return;
    if (!window.confirm(`Delete the custom role "${role.name}"?`)) return;

    setDeletingId(role.id);
    setPageError('');
    setNotice('');

    try {
      await deleteRole(role.id);
      setNotice(`Role "${role.name}" deleted.`);
      await loadData();
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to delete role.');
      if (parsed.isUnauthorized) {
        logout();
        navigate('/login', { replace: true });
        return;
      }
      setPageError(parsed.message);
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section className="tb-management">
      <div className="tb-management-heading">
        <div>
          <span className="tb-management-eyebrow">ACCESS CONTROL</span>
          <h2>Roles &amp; access</h2>
          <p>Manage workspace roles backed by the centralized permission catalogue.</p>
        </div>
        <span className="tb-management-count">
          <ShieldCheck size={17} /> {roles.length} roles
        </span>
      </div>

      {!customRolesEnabled && (
        <div className="tb-alert-info" role="status">
          Custom role creation and updates are disabled because the <strong>custom_roles</strong> feature flag is off.
        </div>
      )}
      {pageError && <div className="tb-alert-error" role="alert">{pageError}</div>}
      {notice && <div className="tb-alert-success" role="status">{notice}</div>}

      <div className="tb-management-toolbar">
        <label className="tb-search">
          <Search size={17} />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search roles..."
            aria-label="Search roles"
          />
        </label>

        <div className="tb-inline-actions">
          <button type="button" className="tb-role-cancel" onClick={loadData} disabled={loading}>
            <RefreshCw size={15} /> Refresh
          </button>
          {canCreate && (
            <button
              type="button"
              className="tb-create-role"
              onClick={openCreate}
              disabled={!customRolesEnabled || catalogue.length === 0}
            >
              <Plus size={17} /> Create role
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="tb-loading-box" role="status">Loading workspace roles…</div>
      ) : (
        <>
          <div className="tb-role-grid">
            {filteredRoles.map((role) => {
              const RoleIcon =
                role.slug === 'admin'
                  ? ShieldCheck
                  : role.slug === 'manager'
                    ? Users
                    : FolderKanban;

              return (
                <article className="tb-role-card" key={role.id}>
                  <div className="tb-role-card-head">
                    <span className="tb-role-icon"><RoleIcon size={21} /></span>
                    <span className={`tb-member-status ${role.status === 'active' ? 'tb-status-active' : 'tb-status-inactive'}`}>
                      {role.status || 'active'}
                    </span>
                  </div>

                  <h3>{role.name}</h3>
                  <p>{role.description || 'Workspace role'}</p>

                  <div className="tb-permission-heading">
                    <Settings size={15} /> Permissions ({role.permissions?.length || 0})
                  </div>

                  <ul>
                    {(role.permissions || []).map((permissionKey) => (
                      <li key={permissionKey}>
                        <span className="tb-permission-check">✓</span>
                        <span>{permissionKey}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="tb-role-actions">
                    {role.isSystem ? (
                      <span className="tb-system-label">System role</span>
                    ) : (
                      <>
                        {canUpdate && (
                          <button
                            type="button"
                            onClick={() => openEdit(role)}
                            disabled={!customRolesEnabled}
                            aria-label={`Edit ${role.name}`}
                          >
                            <Pencil size={15} /> Edit
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => handleDeleteRole(role)}
                            disabled={!customRolesEnabled || deletingId === role.id}
                            aria-label={`Delete ${role.name}`}
                          >
                            <Trash2 size={15} /> {deletingId === role.id ? 'Deleting…' : 'Delete'}
                          </button>
                        )}
                        {!canUpdate && !canDelete && (
                          <span className="tb-system-label">Custom role</span>
                        )}
                      </>
                    )}
                  </div>
                </article>
              );
            })}
          </div>

          {filteredRoles.length === 0 && (
            <p className="tb-empty-state">No roles found for your current search.</p>
          )}
        </>
      )}

      {modalOpen && (
        <div
          className="tb-role-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeModal();
          }}
        >
          <section className="tb-role-modal" role="dialog" aria-modal="true" aria-labelledby="role-modal-title">
            <header>
              <div>
                <span className="tb-management-eyebrow">ROLE CONFIGURATION</span>
                <h2 id="role-modal-title">{editingId ? 'Edit role' : 'Create role'}</h2>
              </div>
              <button type="button" className="tb-modal-close" onClick={closeModal} aria-label="Close dialog">
                <X size={20} />
              </button>
            </header>

            <form onSubmit={saveRole}>
              <label className="tb-role-field">
                Role name
                <input
                  value={form.name}
                  onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                  placeholder="e.g. Support Lead"
                  minLength={2}
                  maxLength={64}
                  required
                  disabled={saving}
                />
              </label>

              <label className="tb-role-field">
                Description
                <input
                  value={form.description}
                  onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))}
                  placeholder="Describe this role"
                  maxLength={256}
                  disabled={saving}
                />
              </label>

              <div className="tb-permission-groups">
                {groupedCatalogue.map(([moduleName, perms]) => (
                  <fieldset className="tb-permission-options" key={moduleName}>
                    <legend>{moduleName}</legend>
                    {perms.map((perm) => (
                      <label key={perm.key} title={perm.description}>
                        <input
                          type="checkbox"
                          checked={form.permissions.includes(perm.key)}
                          onChange={() => togglePermission(perm.key)}
                          disabled={saving}
                        />
                        <span>{perm.key}</span>
                      </label>
                    ))}
                  </fieldset>
                ))}
              </div>

              {modalError && <p className="tb-role-error" role="alert">{modalError}</p>}

              <footer>
                <button type="button" className="tb-role-cancel" onClick={closeModal} disabled={saving}>
                  Cancel
                </button>
                <button type="submit" className="tb-create-role" disabled={saving}>
                  <Save size={16} /> {saving ? 'Saving…' : 'Save role'}
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}
