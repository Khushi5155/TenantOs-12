import { ShieldCheck, Users, Settings, FolderKanban } from 'lucide-react';

const demoRoles = [
  {
    name: 'Admin',
    description: 'Full workspace administration in this demonstration.',
    members: 1,
    icon: ShieldCheck,
    permissions: ['Workspace overview', 'Member management', 'Role management', 'Project access', 'Settings access'],
  },
  {
    name: 'Manager',
    description: 'Team and project coordination example.',
    members: 1,
    icon: Users,
    permissions: ['Workspace overview', 'View members', 'Project access'],
  },
  {
    name: 'Member',
    description: 'Standard workspace participation example.',
    members: 2,
    icon: FolderKanban,
    permissions: ['Workspace overview', 'View assigned projects'],
  },
];

export default function RolesPage() {
  return (
    <section className="tb-management">
      <div className="tb-demo-notice">
        <strong>Demo Mode</strong>
        <span>Illustrative roles only. Real permissions and role APIs are not connected.</span>
      </div>

      <div className="tb-management-heading">
        <div>
          <span className="tb-management-eyebrow">ACCESS CONTROL</span>
          <h2>Roles & access</h2>
          <p>Explore example workspace roles and their illustrative access levels.</p>
        </div>
        <span className="tb-management-count">
          <ShieldCheck size={17} /> {demoRoles.length} sample roles
        </span>
      </div>

      <div className="tb-role-grid">
        {demoRoles.map(role => {
          const RoleIcon = role.icon;
          return (
            <article className="tb-role-card" key={role.name}>
              <div className="tb-role-card-head">
                <span className="tb-role-icon"><RoleIcon size={21} /></span>
                <span className="tb-role-members">{role.members} sample members</span>
              </div>
              <h3>{role.name}</h3>
              <p>{role.description}</p>
              <div className="tb-permission-heading">
                <Settings size={15} /> Example access areas
              </div>
              <ul>
                {role.permissions.map(permission => (
                  <li key={permission}>
                    <span className="tb-permission-check">?</span>
                    {permission}
                  </li>
                ))}
              </ul>
            </article>
          );
        })}
      </div>

      <p className="tb-demo-footnote">
        These permission examples are for UI demonstration only. They do not grant or enforce access in the application.
      </p>
    </section>
  );
}
