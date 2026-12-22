import { useMemo, useState } from 'react';
import {
  ShieldCheck, Users, FolderKanban, Settings,
  Search, Plus, Pencil, Trash2, X, Save,
} from 'lucide-react';

const permissionOptions = [
  'Workspace overview',
  'View members',
  'Manage members',
  'View roles',
  'Manage roles',
  'View projects',
  'Manage projects',
  'Manage settings',
];

const initialRoles = [
  {
    id: 'admin',
    name: 'Admin',
    description: 'Full workspace administration.',
    members: 1,
    system: true,
    permissions: [...permissionOptions],
  },
  {
    id: 'manager',
    name: 'Manager',
    description: 'Team and project coordination.',
    members: 1,
    system: true,
    permissions: [
      'Workspace overview',
      'View members',
      'View projects',
      'Manage projects',
    ],
  },
  {
    id: 'viewer',
    name: 'Viewer',
    description: 'Read-only workspace participation.',
    members: 2,
    system: true,
    permissions: [
      'Workspace overview',
      'View projects',
    ],
  },
];

const emptyForm = {
  name: '',
  description: '',
  permissions: ['Workspace overview'],
};

export default function RolesPage() {
  const [roles, setRoles] = useState(initialRoles);
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState('');

  const filteredRoles = useMemo(
    () => roles.filter(role =>
      `${role.name} ${role.description}`
        .toLowerCase()
        .includes(search.toLowerCase())
    ),
    [roles, search]
  );

  function openCreate() {
    setEditingId(null);
    setForm(emptyForm);
    setError('');
    setModalOpen(true);
  }

  function openEdit(role) {
    if (role.system) return;
    setEditingId(role.id);
    setForm({
      name: role.name,
      description: role.description,
      permissions: [...role.permissions],
    });
    setError('');
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setEditingId(null);
    setError('');
  }

  function togglePermission(permission) {
    setForm(current => ({
      ...current,
      permissions: current.permissions.includes(permission)
        ? current.permissions.filter(item => item !== permission)
        : [...current.permissions, permission],
    }));
  }

  function saveRole(event) {
    event.preventDefault();

    const name = form.name.trim();
    if (!name) {
      setError('Please enter a role name.');
      return;
    }

    const duplicate = roles.some(role =>
      role.name.toLowerCase() === name.toLowerCase() &&
      role.id !== editingId
    );

    if (duplicate) {
      setError('A role with this name already exists.');
      return;
    }

    if (form.permissions.length === 0) {
      setError('Select at least one permission.');
      return;
    }

    if (editingId) {
      setRoles(current => current.map(role =>
        role.id === editingId
          ? { ...role, name, description: form.description.trim(), permissions: form.permissions }
          : role
      ));
    } else {
      setRoles(current => [
        ...current,
        {
          id: `custom-${Date.now()}`,
          name,
          description: form.description.trim() || 'Custom workspace role.',
          members: 0,
          system: false,
          permissions: form.permissions,
        },
      ]);
    }

    closeModal();
  }

  function deleteRole(role) {
    if (role.system) return;
    if (window.confirm(`Delete the custom role "${role.name}"?`)) {
      setRoles(current => current.filter(item => item.id !== role.id));
    }
  }

  return (
    <section className="tb-management">
      <div className="tb-demo-notice">
        <strong>Demo Mode</strong>
        <span>Role changes are stored locally in this page. Backend role and permission APIs are not connected.</span>
      </div>

      <div className="tb-management-heading">
        <div>
          <span className="tb-management-eyebrow">ACCESS CONTROL</span>
          <h2>Roles &amp; access</h2>
          <p>Create and manage example workspace roles and permissions.</p>
        </div>
        <span className="tb-management-count">
          <ShieldCheck size={17} /> {roles.length} roles
        </span>
      </div>

      <div className="tb-management-toolbar">
        <label className="tb-search">
          <Search size={17} />
          <input
            type="search"
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Search roles..."
            aria-label="Search roles"
          />
        </label>

        <button type="button" className="tb-create-role" onClick={openCreate}>
          <Plus size={17} /> Create role
        </button>
      </div>

      <div className="tb-role-grid">
        {filteredRoles.map(role => {
          const RoleIcon = role.name === 'Admin'
            ? ShieldCheck
            : role.name === 'Manager'
              ? Users
              : FolderKanban;

          return (
            <article className="tb-role-card" key={role.id}>
              <div className="tb-role-card-head">
                <span className="tb-role-icon"><RoleIcon size={21} /></span>
                <span className="tb-role-members">
                  {role.members} sample members
                </span>
              </div>

              <h3>{role.name}</h3>
              <p>{role.description}</p>

              <div className="tb-permission-heading">
                <Settings size={15} /> Permissions ({role.permissions.length})
              </div>

              <ul>
                {role.permissions.map(permission => (
                  <li key={permission}>
                    <span className="tb-permission-check">✓</span>
                    {permission}
                  </li>
                ))}
              </ul>

              <div className="tb-role-actions">
                {role.system ? (
                  <span className="tb-system-label">System role</span>
                ) : (
                  <>
                    <button type="button" onClick={() => openEdit(role)} aria-label={`Edit ${role.name}`}>
                      <Pencil size={15} /> Edit
                    </button>
                    <button type="button" onClick={() => deleteRole(role)} aria-label={`Delete ${role.name}`}>
                      <Trash2 size={15} /> Delete
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      </div>

      {filteredRoles.length === 0 && (
        <p className="tb-empty-state">No roles found. Try another search.</p>
      )}

      <p className="tb-demo-footnote">
        Demo permission labels are illustrative only. They are not backend permission keys and do not enforce application access.
      </p>

      {modalOpen && (
        <div className="tb-role-modal-backdrop" role="presentation" onMouseDown={event => {
          if (event.target === event.currentTarget) closeModal();
        }}>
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
                  onChange={event => setForm(current => ({ ...current, name: event.target.value }))}
                  placeholder="e.g. Support Lead"
                  maxLength={40}
                  required
                />
              </label>

              <label className="tb-role-field">
                Description
                <input
                  value={form.description}
                  onChange={event => setForm(current => ({ ...current, description: event.target.value }))}
                  placeholder="Describe this role"
                  maxLength={120}
                />
              </label>

              <fieldset className="tb-permission-options">
                <legend>Choose permissions</legend>
                {permissionOptions.map(permission => (
                  <label key={permission}>
                    <input
                      type="checkbox"
                      checked={form.permissions.includes(permission)}
                      onChange={() => togglePermission(permission)}
                    />
                    {permission}
                  </label>
                ))}
              </fieldset>

              {error && <p className="tb-role-error" role="alert">{error}</p>}

              <footer>
                <button type="button" className="tb-role-cancel" onClick={closeModal}>Cancel</button>
                <button type="submit" className="tb-create-role">
                  <Save size={16} /> Save role
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}
