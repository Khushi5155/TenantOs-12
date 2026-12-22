import { useMemo, useState } from 'react';
import { Search, Users, UserPlus, X, Save } from 'lucide-react';

const initialMembers = [
  { id: 1, name: 'Alex Morgan', email: 'alex@example.com', role: 'Admin', status: 'Active' },
  { id: 2, name: 'Jordan Lee', email: 'jordan@example.com', role: 'Manager', status: 'Active' },
  { id: 3, name: 'Taylor Smith', email: 'taylor@example.com', role: 'Viewer', status: 'Pending' },
  { id: 4, name: 'Casey Brown', email: 'casey@example.com', role: 'Viewer', status: 'Inactive' },
];

const roles = ['Admin', 'Manager', 'Viewer'];

export default function MembersPage() {
  const [members, setMembers] = useState(initialMembers);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('Viewer');
  const [error, setError] = useState('');

  const filteredMembers = useMemo(
    () =>
      members.filter(member =>
        `${member.name} ${member.email} ${member.role} ${member.status}`
          .toLowerCase()
          .includes(search.toLowerCase())
      ),
    [members, search]
  );

  function inviteMember(event) {
    event.preventDefault();
    setError('');

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanName || !cleanEmail) {
      setError('Please enter the member name and email.');
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    if (members.some(member => member.email.toLowerCase() === cleanEmail)) {
      setError('This email is already in the sample member list.');
      return;
    }

    setMembers(current => [
      ...current,
      {
        id: Date.now(),
        name: cleanName,
        email: cleanEmail,
        role,
        status: 'Pending',
      },
    ]);

    setName('');
    setEmail('');
    setRole('Viewer');
    setModalOpen(false);
  }

  function updateRole(memberId, nextRole) {
    setMembers(current =>
      current.map(member =>
        member.id === memberId ? { ...member, role: nextRole } : member
      )
    );
  }

  return (
    <section className="tb-management">
      <div className="tb-demo-notice">
        <strong>Demo Mode</strong>
        <span>Sample data only. Changes are local and are not saved to the backend.</span>
      </div>

      <div className="tb-management-heading">
        <div>
          <span className="tb-management-eyebrow">WORKSPACE DIRECTORY</span>
          <h2>Team members</h2>
          <p>View members, invite teammates and manage their sample roles.</p>
        </div>
        <span className="tb-management-count">
          <Users size={17} /> {members.length} sample members
        </span>
      </div>

      <div className="tb-management-toolbar">
        <label className="tb-search">
          <Search size={18} />
          <input
            type="search"
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Search members..."
            aria-label="Search members"
          />
        </label>
        <button
          className="tb-demo-action"
          type="button"
          onClick={() => {
            setError('');
            setModalOpen(true);
          }}
        >
          <UserPlus size={17} /> Invite member
        </button>
      </div>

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
            {filteredMembers.map(member => (
              <tr key={member.id}>
                <td>
                  <div className="tb-member-cell">
                    <span className="tb-member-avatar">
                      {member.name.split(' ').map(part => part[0]).join('')}
                    </span>
                    <span>
                      <strong>{member.name}</strong>
                      <small>{member.email}</small>
                    </span>
                  </div>
                </td>
                <td>
                  <select
                    className="tb-member-role-select"
                    value={member.role}
                    onChange={event => updateRole(member.id, event.target.value)}
                    aria-label={`Role for ${member.name}`}
                  >
                    {roles.map(item => (
                      <option key={item} value={item}>{item}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <span className={`tb-member-status tb-status-${member.status.toLowerCase()}`}>
                    {member.status}
                  </span>
                </td>
              </tr>
            ))}
            {filteredMembers.length === 0 && (
              <tr>
                <td colSpan="3" className="tb-empty-state">
                  No sample members match your search.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <p className="tb-demo-footnote">
        Invitations and role changes are demonstration-only. They do not affect real tenant accounts.
      </p>

      {modalOpen && (
        <div
          className="tb-role-modal-backdrop"
          onMouseDown={event => {
            if (event.target === event.currentTarget) setModalOpen(false);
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
                onClick={() => setModalOpen(false)}
                aria-label="Close invite form"
              >
                <X size={19} />
              </button>
            </header>

            <form onSubmit={inviteMember}>
              <label className="tb-role-field">
                Full name
                <input
                  value={name}
                  onChange={event => setName(event.target.value)}
                  placeholder="e.g. Sam Wilson"
                  autoFocus
                />
              </label>

              <label className="tb-role-field">
                Email address
                <input
                  type="email"
                  value={email}
                  onChange={event => setEmail(event.target.value)}
                  placeholder="sam@example.com"
                />
              </label>

              <label className="tb-role-field">
                Assign role
                <select value={role} onChange={event => setRole(event.target.value)}>
                  {roles.map(item => (
                    <option key={item} value={item}>{item}</option>
                  ))}
                </select>
              </label>

              {error && <p className="tb-role-error" role="alert">{error}</p>}

              <footer>
                <button
                  className="tb-role-cancel"
                  type="button"
                  onClick={() => setModalOpen(false)}
                >
                  Cancel
                </button>
                <button className="tb-create-role" type="submit">
                  <Save size={16} /> Add sample member
                </button>
              </footer>
            </form>
          </section>
        </div>
      )}
    </section>
  );
}

