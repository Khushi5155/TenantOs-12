import { useState } from 'react';
import { Search, Users, UserPlus } from 'lucide-react';

const demoMembers = [
  { id: 1, name: 'Alex Morgan', email: 'alex@example.com', role: 'Admin', status: 'Active' },
  { id: 2, name: 'Jordan Lee', email: 'jordan@example.com', role: 'Manager', status: 'Active' },
  { id: 3, name: 'Taylor Smith', email: 'taylor@example.com', role: 'Member', status: 'Pending' },
  { id: 4, name: 'Casey Brown', email: 'casey@example.com', role: 'Member', status: 'Inactive' },
];

export default function MembersPage() {
  const [search, setSearch] = useState('');

  const filteredMembers = demoMembers.filter(member =>
    `${member.name} ${member.email} ${member.role} ${member.status}`
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  return (
    <section className="tb-management">
      <div className="tb-demo-notice">
        <strong>Demo Mode</strong>
        <span>Sample data only. Member management API is not connected.</span>
      </div>

      <div className="tb-management-heading">
        <div>
          <span className="tb-management-eyebrow">WORKSPACE DIRECTORY</span>
          <h2>Team members</h2>
          <p>View and explore the members in this workspace.</p>
        </div>
        <span className="tb-management-count">
          <Users size={17} /> {demoMembers.length} sample members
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
        <button className="tb-demo-action" type="button" disabled title="Available after API integration">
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
                <td><span className="tb-role-label">{member.role}</span></td>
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
        These example records are local demonstration data and are not connected to tenant accounts.
      </p>
    </section>
  );
}
