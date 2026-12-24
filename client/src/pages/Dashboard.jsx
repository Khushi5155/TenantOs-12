import { useEffect, useState } from 'react';
import { Link, NavLink, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { Flag, Layers, LayoutDashboard, Users, ShieldCheck, FolderKanban, CreditCard, Settings, LogOut, ArrowUpRight, Building2, Fingerprint, Globe, Menu, X, Activity, Clock, Palette, ChevronRight } from 'lucide-react';
import { useTenant } from '../hooks/useTenant';
import { useAuth } from '../hooks/useAuth';
import { sanitizeHexColor, getSafeLogoUrl } from '../utils/branding';
import MembersPage from './MembersPage';
import RolesPage from './RolesPage';
import FeatureFlagsPage from './FeatureFlagsPage';
import '../styles/Dashboard.css';

const modules = [
  ['Overview','/dashboard',LayoutDashboard], ['Members','/users',Users], ['Roles & access','/roles',ShieldCheck], ['Feature Settings','/features',Flag], ['Projects','/projects',FolderKanban], ['Billing','/billing',CreditCard], ['Settings','/settings',Settings]
];

function readSessionExpiry() {
  try {
    const token = sessionStorage.getItem('accessToken');
    if (!token) return null;
    const payload = token.split('.')[1];
    if (!payload) return null;
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=')));
    if (!Number.isFinite(claims.exp)) return null;
    return claims.exp * 1000;
  } catch {
    return null;
  }
}
export default function Dashboard() {
  const { tenant } = useTenant();
  const { user, role: authRole, isAuthenticated, isLoading: authLoading, authError, logout, refreshPermissions } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [mobileOpen,setMobileOpen] = useState(false);
  const [profileOpen,setProfileOpen] = useState(false);
  const [retrying,setRetrying] = useState(false);
  const expiry = readSessionExpiry();

  useEffect(() => {
    const currentExpiry = readSessionExpiry();


    if (!isAuthenticated) return;

    if (!currentExpiry || Date.now() >= currentExpiry) {
      logout();
      navigate('/login', { replace: true });
      return;
    }

    const expire = () => {
      if (Date.now() >= currentExpiry) {
        logout();
        navigate('/login', { replace: true });
      }
    };

    const timer = window.setInterval(expire, 1000);
    window.addEventListener('focus', expire);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', expire);
    };
  }, [isAuthenticated, logout, navigate]);

  useEffect(() => {
    const close = e => {
      if(e.key === 'Escape') {
        setMobileOpen(false);
        setProfileOpen(false);
      }
    };
    window.addEventListener('keydown',close);
    return () => window.removeEventListener('keydown',close);
  },[]);

  if (authLoading) {
    return (
      <div className="tb-page">
        <div className="tb-shell">
          <main className="tb-main">
            <h2>Verifying your session...</h2>
            <p>Please wait while we verify your account.</p>
          </main>
        </div>
      </div>
    );
  }

  if (authError) {
    const isTenantMismatch = authError === 'TENANT_MISMATCH';
    const isForbidden = authError === 'FORBIDDEN' || isTenantMismatch;

    return (
      <div className="tb-page">
        <div className="tb-shell">
          <main className="tb-main">
            <h2>{isForbidden ? 'Access denied' : 'Session verification failed'}</h2>
            <p>
              {isTenantMismatch
                ? 'This session does not belong to the current workspace.'
                : isForbidden
                  ? 'You do not have permission to access this workspace.'
                  : 'Unable to verify your session. Please check your connection and retry.'}
            </p>
            <button
              className="tb-dark-button"
              disabled={retrying}
              onClick={async () => {
                setRetrying(true);
                try {
                  await refreshPermissions();
                } catch {
                  // AuthContext maintains the appropriate authentication error.
                } finally {
                  setRetrying(false);
                }
              }}
            >
              {retrying ? 'Retrying...' : 'Retry verification'}
            </button>
            <button
              className="tb-dark-button"
              onClick={() => {
                logout();
                navigate('/login', { replace: true });
              }}
            >
              Back to Login
            </button>
          </main>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) return <Navigate to="/login" replace />;

  const name = user?.name || 'Workspace member';
  const role = typeof authRole === 'string'
    ? authRole
    : authRole?.name || (typeof user?.role === 'string' ? user.role : user?.role?.name) || 'Member';
  const company = tenant.companyName || 'Workspace';
  const primary = sanitizeHexColor(tenant.branding?.primaryColor,'#2563eb');
  const secondary = sanitizeHexColor(tenant.branding?.secondaryColor,'#f8fafc');
  const logo = getSafeLogoUrl(tenant.branding);
  const current = modules.find(([,path])=>path===pathname) || modules[0];
  const CurrentIcon = current[2];
  const handleLogout = () => {
    logout();
    navigate('/login', { replace: true });
  };
  const initials = name.split(/\s+/).filter(Boolean).slice(0,2).map(x=>x[0]).join('').toUpperCase();
  return <div className="tb-page" style={{'--brand':primary,'--secondary':secondary}}>
    <div className="tb-shell">
      {mobileOpen && <button className="tb-overlay" aria-label="Close navigation" onClick={()=>setMobileOpen(false)}/>}
      <aside className={`tb-rail ${mobileOpen?'tb-open':''}`}>
        <Link to="/dashboard" className="tb-mark" aria-label="TenantOS overview" onClick={()=>setMobileOpen(false)}><Layers size={24}/></Link>
        <nav aria-label="Main navigation">{modules.map(([label,path,Icon])=><NavLink key={path} to={path} end title={label} aria-label={label} onClick={()=>setMobileOpen(false)}><Icon size={21}/><span>{label}</span></NavLink>)}</nav>
        <div className="tb-rail-bottom"><button title="Sign out" aria-label="Sign out" onClick={handleLogout}><LogOut size={20}/></button><button className="tb-avatar" title="Account settings" aria-label="Account settings" onClick={()=>{setMobileOpen(false);navigate('/settings')}}>{initials}</button></div>
      </aside>
      <main className="tb-main">
        <header className="tb-header"><div><div className="tb-kicker"><button className="tb-menu" aria-label="Open navigation" onClick={()=>setMobileOpen(true)}><Menu size={22}/></button><span className="tb-dot"/> TENANTOS / {company}</div><h1>{pathname==='/dashboard'?<>Your team <span className="tb-inline-icon"><Users size={24}/></span> and<br/> your <em>workspace.</em></>:current[0]}</h1></div><div className="tb-header-actions"><Link className="tb-round" to="/settings" aria-label="Workspace settings"><Settings size={20}/></Link><button className="tb-dark-button" onClick={()=>setProfileOpen(!profileOpen)} aria-expanded={profileOpen}><span className="tb-small-avatar">{initials}</span>{name}<ChevronRight size={15}/></button>{profileOpen&&<div className="tb-profile"><strong>{name}</strong><small>{user.email}</small><small>{role}</small><button onClick={handleLogout}>Sign out <LogOut size={16}/></button><button onClick={()=>setProfileOpen(false)}>Close <X size={16}/></button></div>}</div></header>
        <nav className="tb-tabs" aria-label="Workspace sections">{modules.map(([label,path])=><NavLink key={path} to={path} end>{label}</NavLink>)}</nav>
        {pathname==='/dashboard'?<div className="tb-grid"><div className="tb-primary">
          <div className="tb-cards">
            <article className="tb-card tb-status"><div className="tb-card-top"><span className="tb-icon"><Building2 size={18}/></span><span>Organization</span></div><h2>{tenant.status || 'Unknown'}</h2><small>Workspace status</small><div className="tb-access-line"><Building2 size={17}/> Tenant resolved</div></article>
            <article className="tb-card tb-accent"><div className="tb-card-top"><span className="tb-icon"><ShieldCheck size={18}/></span><span>Your access</span></div><h2>{role}</h2><small>Assigned workspace role</small><div className="tb-access-line"><Fingerprint size={17}/> Signed in</div></article>
            <article className="tb-card tb-feature"><div className="tb-orbits" aria-hidden="true"><i/><i/><i/><Layers size={40}/></div><span>YOUR WORKSPACE</span><h2>One platform.<br/>Your own space.</h2><Link to="/settings">Explore workspace <ArrowUpRight size={16}/></Link></article>
          </div>
          <section className="tb-analytics"><header><div><span className="tb-icon"><Activity size={18}/></span><h2>Workspace activity</h2></div><span className="tb-tag">Not connected</span></header><div className="tb-chart" aria-label="Activity data unavailable"><div className="tb-chart-bars" aria-hidden="true">{Array.from({length:7},(_,i)=><span key={i}/>)}</div><div className="tb-chart-message"><Activity size={24}/><strong>Activity data isn't available yet</strong><small>Usage tracking will appear here when its API is connected.</small></div></div><div className="tb-chart-footer"><span>Usage & analytics</span><span>Awaiting integration</span></div></section>
        </div><aside className="tb-right"><div className="tb-shortcuts"><Link to="/users"><Users size={22}/><span>Members</span></Link><Link to="/roles"><ShieldCheck size={22}/><span>Access</span></Link></div><section className="tb-info"><div className="tb-info-head"><span className="tb-icon"><Building2 size={18}/></span><span>{logo&&<img className="tb-company-logo" src={logo} alt={`${company} logo`}/>}</span></div><small>Organization</small><strong>{company}</strong></section><section className="tb-info"><div className="tb-info-head"><span className="tb-icon"><Globe size={18}/></span></div><small>Workspace address</small><strong>{window.location.hostname}</strong></section><section className="tb-info"><div className="tb-info-head"><span className="tb-icon"><Palette size={18}/></span><Link to="/settings" aria-label="Brand settings"><ArrowUpRight size={17}/></Link></div><small>Brand identity</small><div className="tb-swatches"><i style={{background:primary}}/><i style={{background:secondary}}/> <strong>Dynamic theme</strong></div></section><section className="tb-info"><div className="tb-info-head"><span className="tb-icon"><Clock size={18}/></span></div><small>Session expires</small><strong>{new Date(expiry).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'})}</strong><small>{user.email}</small></section></aside></div>:pathname==='/users'?<MembersPage />:pathname==='/roles'?<RolesPage />:pathname==='/features'?<FeatureFlagsPage />:<section className="tb-placeholder"><span className="tb-icon"><CurrentIcon size={24} /></span><h2>{current[0]}</h2><p>This module is planned for a future implementation phase. No management API is connected yet.</p><Link className="tb-dark-button" to="/dashboard">Back to overview</Link></section>}
        <footer className="tb-footer"><span>&copy; {new Date().getFullYear()} {company}</span><span>Powered by <strong>TenantOS</strong></span></footer>
      </main>
    </div>
  </div>;
}







