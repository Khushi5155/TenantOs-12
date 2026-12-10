import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Layers, Building2, ShieldCheck, ArrowRight, Mail, Lock, Eye, EyeOff, LoaderCircle, AlertCircle } from 'lucide-react';
import { useTenant } from '../hooks/useTenant';
import { loginUser } from '../services/tenantService';
import getTenantHostname from '../utils/getTenantHostname';
import { sanitizeHexColor, getSafeLogoUrl } from '../utils/branding';
import '../styles/Login.css';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function Login() {
  const { tenant } = useTenant();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const company = tenant?.companyName || 'Workspace';
  const hostname = getTenantHostname();
  const primary = sanitizeHexColor(tenant?.branding?.primaryColor, '#2563eb');
  const secondary = sanitizeHexColor(tenant?.branding?.secondaryColor, '#f8fafc');
  const logo = getSafeLogoUrl(tenant?.branding);
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError('');
    if (!hostname || !tenant?.tenantId) { setError('Unable to identify your workspace.'); return; }
    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail) || !password) { setError('Enter a valid email and password.'); return; }
    setBusy(true);
    try {
      const response = await loginUser({ email: trimmedEmail, password, hostname });
      const user = response?.data?.user;
      const token = response?.data?.accessToken;
      if (response?.success === false || !user || typeof token !== 'string' || !token) throw new Error('Invalid response');
      sessionStorage.setItem('user', JSON.stringify(user));
      sessionStorage.setItem('accessToken', token);
      sessionStorage.setItem('tenantId', String(tenant.tenantId));
      navigate('/dashboard', { replace: true });
    } catch (err) {
      const status = err.response?.status;
      setError(status === 401 ? 'Incorrect email or password.' : status === 403 ? 'You do not have access to this workspace.' : status === 429 ? 'Too many attempts. Try again later.' : status === 503 ? 'Workspace authentication is temporarily unavailable.' : err.code === 'ERR_NETWORK' ? 'Unable to connect. Check your connection.' : 'Unable to sign in. Please try again.');
    } finally { setBusy(false); }
  }
  return (
    <main className="tl-page" style={{ '--brand': primary, '--secondary': secondary }}>
      <div className="tl-shell">
        <section className="tl-left">
          <header className="tl-brand"><Layers size={26} strokeWidth={1.7}/> tenantos<span>.</span></header>
          <div className="tl-content">
            <div className="tl-identity"><div className="tl-logo">{logo ? <img src={logo} alt={`${company} logo`}/> : <Building2 size={22}/>}</div><div><strong>{company}</strong><small>{hostname}</small></div></div>
            <h1>Sign in<span>.</span></h1>
            <p className="tl-intro">Welcome back to your workspace.</p>
            <form onSubmit={submit} className="tl-form">
              <label htmlFor="tl-email">Work email</label>
              <div className="tl-input"><Mail size={18}/><input id="tl-email" name="email" type="email" autoComplete="username" placeholder="you@company.com" value={email} onChange={e=>setEmail(e.target.value)} required disabled={busy}/></div>
              <label htmlFor="tl-password">Password</label>
              <div className="tl-input"><Lock size={18}/><input id="tl-password" name="password" type={visible?'text':'password'} autoComplete="current-password" placeholder="Enter your password" value={password} onChange={e=>setPassword(e.target.value)} required disabled={busy}/><button type="button" aria-label={visible?'Hide password':'Show password'} aria-pressed={visible} onClick={()=>setVisible(v=>!v)}>{visible?<EyeOff size={18}/>:<Eye size={18}/>}</button></div>
              {error && <div className="tl-error" role="alert"><AlertCircle size={18}/><span>{error}</span></div>}
              <button className="tl-submit" type="submit" disabled={busy} aria-busy={busy}>{busy?<><LoaderCircle className="tl-spin" size={18}/> Signing in…</>:<>Sign in <ArrowRight size={18}/></>}</button>
            </form>
            <p className="tl-help">Need access? Contact your workspace administrator.</p>
          </div>
          <footer className="tl-footer">© {new Date().getFullYear()} {company}<span>Powered by TenantOS</span></footer>
        </section>
        <section className="tl-visual">
          <div className="tl-visual-top"><span>THE WORKSPACE PLATFORM</span><span className="tl-connected"><i/> Workspace connected</span></div>
          <div className="tl-art" aria-hidden="true">
            <svg viewBox="0 0 500 340" fill="none">
              <defs><linearGradient id="tl-metal" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#7b8980"/><stop offset=".48" stopColor="#343c37"/><stop offset="1" stopColor="#151a17"/></linearGradient><linearGradient id="tl-edge"><stop stopColor="var(--brand)" stopOpacity=".95"/><stop offset="1" stopColor="var(--brand)" stopOpacity=".12"/></linearGradient></defs>
              <g stroke="#ffffff" strokeOpacity=".08"><circle cx="250" cy="170" r="150"/><circle cx="250" cy="170" r="119"/><path d="M20 170H480M250 0V340"/></g>
              <g strokeLinejoin="round" strokeWidth="1.5"><path d="M250 140 395 214 250 290 105 214Z" fill="url(#tl-metal)" stroke="#758078"/><path d="M105 214v17l145 76 145-76v-17L250 290Z" fill="#252d28" stroke="#515d54"/><path d="M250 89 395 163 250 239 105 163Z" fill="url(#tl-metal)" stroke="#758078"/><path d="M105 163v17l145 76 145-76v-17L250 239Z" fill="#29332c" stroke="#515d54"/><path d="M250 35 395 109 250 185 105 109Z" fill="url(#tl-metal)" stroke="#8b9b90"/><path d="M105 109v17l145 76 145-76v-17L250 185Z" fill="#303a33" stroke="url(#tl-edge)" strokeWidth="2.5"/><path d="m250 68 81 41-81 42-81-42Z" stroke="url(#tl-edge)" strokeWidth="2"/></g>
              <circle cx="400" cy="170" r="3" fill="var(--brand)"/><circle cx="100" cy="170" r="3" fill="var(--brand)"/>
            </svg>
          </div>
          <div className="tl-visual-copy"><h2>One platform.<br/>Your own space.</h2><p>People, permissions and identity — together in one workspace.</p></div>
          <div className="tl-visual-bottom"><ShieldCheck size={19}/><span>Your organization. Your identity.</span><span className="tl-index">01 / TENANTOS</span></div>
        </section>
      </div>
    </main>
  );
}
