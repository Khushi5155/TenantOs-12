import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Search, Users, UserPlus, X, Save, RefreshCw, Ban, Copy, Check } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import {
  assignUserRole,
  createInvitation,
  extractRbacError,
  getFeatures,
  getInvitations,
  getRoles,
  getUsers,
  revokeInvitation,
} from '../services/rbacService';

export default function MembersPage() {
  const { user: currentUser, can, logout } = useAuth();
  const navigate = useNavigate();

  const [members, setMembers] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 20, total: 0, totalPages: 1 });
  const [roles, setRoles] = useState([]);
  const [invitations, setInvitations] = useState([]);
  const [invitationsEnabled, setInvitationsEnabled] = useState(true);

  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [page, setPage] = useState(1);

  const [loading, setLoading] = useState(true);
  const [busyUserId, setBusyUserId] = useState(null);
  const [busyInviteId, setBusyInviteId] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRoleId, setInviteRoleId] = useState('');
  const [inviting, setInviting] = useState(false);
  const [pageError, setPageError] = useState('');
  const [modalError, setModalError] = useState('');
  const [notice, setNotice] = useState('');
  const [createdShare, setCreatedShare] = useState(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const canInvite = can('users.invite');
  const canAssignRole = can('roles.assign');
  const canLoadRoles = can('roles.view') || canAssignRole || canInvite;
  const canViewFeatures = can('features.view');

  const fetchMembersPayload = useCallback(async () => {
    const userParams = { page, limit: 20 };
    if (appliedSearch) {
      userParams.search = appliedSearch;
    }

    return Promise.all([
      getUsers(userParams),
      getInvitations({ limit: 50 }),
      canLoadRoles ? getRoles({ limit: 100 }) : Promise.resolve(null),
      canViewFeatures ? getFeatures() : Promise.resolve(null),
    ]);
  }, [appliedSearch, canLoadRoles, canViewFeatures, page]);

  const applyMembersPayload = useCallback(([usersRes, invitationsRes, rolesRes, featuresRes]) => {
    setMembers(usersRes?.data?.users || []);
    setPagination(usersRes?.data?.pagination || { page: 1, limit: 20, total: 0, totalPages: 1 });
    setInvitations(invitationsRes?.data?.invitations || []);

    if (rolesRes) {
      const activeRoles = (rolesRes?.data?.roles || []).filter((r) => r.status === 'active');
      setRoles(activeRoles);
      setInviteRoleId((prev) =>
        prev && activeRoles.some((r) => r.id === prev) ? prev : activeRoles[0]?.id || ''
      );
    }

    if (featuresRes) {
      const flag = (featuresRes?.data?.features || []).find(
        (item) => item.key === 'user_invitations'
      );
      setInvitationsEnabled(flag ? flag.enabled === true : false);
    }
  }, []);

  const loadMembersData = useCallback(async () => {
    setLoading(true);
    setPageError('');

    try {
      const payload = await fetchMembersPayload();
      applyMembersPayload(payload);
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to load workspace members.');
      if (parsed.isUnauthorized) {
        logout();
        navigate('/login', { replace: true });
        return;
      }
      setPageError(parsed.message);
    } finally {
      setLoading(false);
    }
  }, [applyMembersPayload, fetchMembersPayload, logout, navigate]);

  useEffect(() => {
    let active = true;
    fetchMembersPayload()
      .then((payload) => {
        if (!active) return;
        applyMembersPayload(payload);
        setPageError('');
      })
      .catch((err) => {
        if (!active) return;
        const parsed = extractRbacError(err, 'Unable to load workspace members.');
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
  }, [applyMembersPayload, fetchMembersPayload, logout, navigate]);

  function handleSearchSubmit(event) {
    event.preventDefault();
    setPage(1);
    setAppliedSearch(search.trim());
  }

  async function handleRoleChange(member, nextRoleId) {
    if (!canAssignRole || !nextRoleId || busyUserId) return;
    setBusyUserId(member.id);
    setPageError('');
    setNotice('');

    try {
      const res = await assignUserRole(member.id, nextRoleId);
      const updatedRole = res?.data?.role;
      setMembers((current) =>
        current.map((item) =>
          item.id === member.id
            ? {
                ...item,
                roleId: updatedRole?.id || nextRoleId,
                roleName: updatedRole?.name || item.roleName,
                roleSlug: updatedRole?.slug || item.roleSlug,
              }
            : item
        )
      );
      setNotice(`Updated role for ${member.name}.`);
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to update user role.');
      if (parsed.isUnauthorized) {
        logout();
        navigate('/login', { replace: true });
        return;
      }
      setPageError(parsed.message);
    } finally {
      setBusyUserId(null);
    }
  }

  async function handleInviteSubmit(event) {
    event.preventDefault();
    if (inviting || !canInvite || !invitationsEnabled) return;

    const cleanEmail = inviteEmail.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setModalError('Enter a valid email address.');
      return;
    }

    if (!inviteRoleId) {
      setModalError('Select a role for this invitation.');
      return;
    }

    setInviting(true);
    setModalError('');
    setNotice('');

    try {
      const response = await createInvitation({
        email: cleanEmail,
        roleId: inviteRoleId,
      });

      const emailDelivery = response?.data?.emailDelivery;
      const manualShare = response?.data?.manualShare;
      const shareUrl =
        manualShare?.invitationUrl ||
        (manualShare?.acceptPath && typeof window !== 'undefined'
          ? `${window.location.origin}${manualShare.acceptPath}`
          : '');

      setCopiedLink(false);
      setCreatedShare(
        shareUrl
          ? {
              email: cleanEmail,
              url: shareUrl,
              notice:
                manualShare?.singleUseNotice ||
                'Email delivery is not configured. Copy and share this one-time invitation link with the invitee.',
            }
          : null
      );

      const deliveryMessage =
        emailDelivery && emailDelivery.sent === false
          ? `Invitation created for ${cleanEmail} (email delivery is not configured — share the one-time link below).`
          : `Invitation created for ${cleanEmail}.`;

      setNotice(deliveryMessage);
      setInviteEmail('');
      setModalOpen(false);
      await loadMembersData();
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to create invitation.');
      if (parsed.isUnauthorized) {
        logout();
        navigate('/login', { replace: true });
        return;
      }
      setModalError(parsed.message);
    } finally {
      setInviting(false);
    }
  }

  async function handleCopyShareLink() {
    if (!createdShare?.url) return;
    try {
      await navigator.clipboard.writeText(createdShare.url);
      setCopiedLink(true);
    } catch {
      setPageError('Unable to copy automatically. Copy the invitation link from the field.');
    }
  }

  async function handleRevokeInvitation(invitation) {
    if (!canInvite || busyInviteId) return;
    setBusyInviteId(invitation.id);
    setPageError('');
    setNotice('');

    try {
      await revokeInvitation(invitation.id);
      setNotice(`Invitation for ${invitation.email} revoked.`);
      await loadMembersData();
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to revoke invitation.');
      if (parsed.isUnauthorized) {
        logout();
        navigate('/login', { replace: true });
        return;
      }
      setPageError(parsed.message);
    } finally {
      setBusyInviteId(null);
    }
  }

  return (
    <section className="tb-management">
      <div className="tb-management-heading">
        <div>
          <span className="tb-management-eyebrow">WORKSPACE DIRECTORY</span>
          <h2>Team members</h2>
          <p>View tenant members, assign workspace roles, and manage invitations.</p>
        </div>
        <span className="tb-management-count">
          <Users size={17} /> {pagination.total} members
        </span>
      </div>

      {!invitationsEnabled && (
        <div className="tb-alert-info" role="status">
          Invitations are currently disabled because the <strong>user_invitations</strong> feature flag is off.
        </div>
      )}
      {pageError && <div className="tb-alert-error" role="alert">{pageError}</div>}
      {notice && <div className="tb-alert-success" role="status">{notice}</div>}
      {createdShare && (
        <div className="tb-invite-share" role="region" aria-label="One-time invitation link">
          <div className="tb-invite-share-head">
            <div>
              <strong>Share invitation link for {createdShare.email}</strong>
              <p>{createdShare.notice}</p>
            </div>
            <button
              type="button"
              className="tb-role-cancel"
              onClick={() => {
                setCreatedShare(null);
                setCopiedLink(false);
              }}
            >
              Dismiss
            </button>
          </div>
          <div className="tb-invite-share-row">
            <input
              type="text"
              readOnly
              value={createdShare.url}
              aria-label="One-time invitation URL"
              onFocus={(event) => event.target.select()}
            />
            <button
              type="button"
              className="tb-create-role"
              onClick={handleCopyShareLink}
            >
              {copiedLink ? <><Check size={15} /> Copied</> : <><Copy size={15} /> Copy link</>}
            </button>
          </div>
        </div>
      )}

      <div className="tb-management-toolbar">
        <form onSubmit={handleSearchSubmit} className="tb-inline-actions">
          <label className="tb-search">
            <Search size={18} />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search members by name or email..."
              aria-label="Search members"
            />
          </label>
          <button type="submit" className="tb-role-cancel">Search</button>
        </form>

        <div className="tb-inline-actions">
          <button type="button" className="tb-role-cancel" onClick={loadMembersData} disabled={loading}>
            <RefreshCw size={15} /> Refresh
          </button>
          {canInvite && (
            <button
              className="tb-create-role"
              type="button"
              disabled={!invitationsEnabled || roles.length === 0}
              onClick={() => {
                setModalError('');
                setModalOpen(true);
              }}
            >
              <UserPlus size={17} /> Invite member
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="tb-loading-box" role="status">Loading workspace members…</div>
      ) : (
        <>
          <div className="tb-table-wrap">
            <table className="tb-data-table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Role</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {members.map((member) => {
                  const isSelf =
                    currentUser && String(member.id) === String(currentUser.id);
                  const roleLabel =
                    member.roleName || member.roleSlug || member.legacyRole || 'Member';
                  const initials = String(member.name || 'M')
                    .split(/\s+/)
                    .filter(Boolean)
                    .slice(0, 2)
                    .map((part) => part[0])
                    .join('')
                    .toUpperCase();

                  return (
                    <tr key={member.id}>
                      <td>
                        <div className="tb-member-cell">
                          <span className="tb-member-avatar">{initials}</span>
                          <span>
                            <strong>{member.name}</strong>
                            <small>{member.email}</small>
                          </span>
                        </div>
                      </td>
                      <td>
                        {canAssignRole && roles.length > 0 && !isSelf ? (
                          <select
                            className="tb-member-role-select"
                            value={member.roleId || ''}
                            disabled={busyUserId === member.id}
                            onChange={(event) => handleRoleChange(member, event.target.value)}
                            aria-label={`Role for ${member.name}`}
                          >
                            {!member.roleId && <option value="">{roleLabel} (legacy)</option>}
                            {roles.map((r) => (
                              <option key={r.id} value={r.id}>{r.name}</option>
                            ))}
                          </select>
                        ) : (
                          <span className="tb-role-label">
                            {roleLabel}{isSelf ? ' (you)' : ''}
                          </span>
                        )}
                      </td>
                      <td>
                        <span className={`tb-member-status tb-status-${String(member.status || 'active').toLowerCase()}`}>
                          {member.status}
                        </span>
                      </td>
                    </tr>
                  );
                })}
                {members.length === 0 && (
                  <tr>
                    <td colSpan="3" className="tb-empty-state">
                      No workspace members found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {pagination.totalPages > 1 && (
            <div className="tb-pagination">
              <button
                type="button"
                className="tb-role-cancel"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </button>
              <span className="tb-system-label">
                Page {pagination.page} of {pagination.totalPages}
              </span>
              <button
                type="button"
                className="tb-role-cancel"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </button>
            </div>
          )}

          <div className="tb-management-heading">
            <div>
              <span className="tb-management-eyebrow">INVITATIONS</span>
              <h3>Workspace invitations</h3>
            </div>
            <span className="tb-management-count">{invitations.length} invitations</span>
          </div>

          <div className="tb-table-wrap">
            <table className="tb-data-table">
              <thead>
                <tr>
                  <th>Email</th>
                  <th>Status</th>
                  <th>Expires</th>
                  {canInvite && <th>Action</th>}
                </tr>
              </thead>
              <tbody>
                {invitations.map((invitation) => (
                  <tr key={invitation.id}>
                    <td>{invitation.email}</td>
                    <td>
                      <span className={`tb-member-status tb-status-${String(invitation.status || 'pending').toLowerCase()}`}>
                        {invitation.status}
                      </span>
                    </td>
                    <td>
                      {invitation.expiresAt
                        ? new Date(invitation.expiresAt).toLocaleDateString()
                        : '—'}
                    </td>
                    {canInvite && (
                      <td>
                        {invitation.status === 'pending' ? (
                          <button
                            type="button"
                            className="tb-role-cancel"
                            disabled={busyInviteId === invitation.id || !invitationsEnabled}
                            onClick={() => handleRevokeInvitation(invitation)}
                          >
                            <Ban size={14} /> {busyInviteId === invitation.id ? 'Revoking…' : 'Revoke'}
                          </button>
                        ) : (
                          <span className="tb-system-label">—</span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
                {invitations.length === 0 && (
                  <tr>
                    <td colSpan={canInvite ? 4 : 3} className="tb-empty-state">
                      No invitations in this workspace.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {modalOpen && (
        <div
          className="tb-role-modal-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !inviting) setModalOpen(false);
          }}
        >
          <section
            className="tb-role-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="invite-member-title"
          >
            <header>
              <div>
                <span className="tb-management-eyebrow">TEAM MANAGEMENT</span>
                <h2 id="invite-member-title">Invite member</h2>
              </div>
              <button
                className="tb-modal-close"
                type="button"
                onClick={() => !inviting && setModalOpen(false)}
                aria-label="Close invite form"
              >
                <X size={19} />
              </button>
            </header>

            <form onSubmit={handleInviteSubmit}>
              <label className="tb-role-field">
                Email address
                <input
                  type="email"
                  value={inviteEmail}
                  onChange={(event) => setInviteEmail(event.target.value)}
                  placeholder="member@company.com"
                  required
                  disabled={inviting}
                  autoFocus
                />
              </label>

              <label className="tb-role-field">
                Assign role
                <select
                  value={inviteRoleId}
                  onChange={(event) => setInviteRoleId(event.target.value)}
                  disabled={inviting}
                  required
                >
                  {roles.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </label>

              {modalError && <p className="tb-role-error" role="alert">{modalError}</p>}

              <footer>
                <button
                  className="tb-role-cancel"
                  type="button"
                  disabled={inviting}
                  onClick={() => setModalOpen(false)}
                >
                  Cancel
                </button>
                <button className="tb-create-role" type="submit" disabled={inviting}>
                  <Save size={16} /> {inviting ? 'Sending…' : 'Create invitation'}
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}
