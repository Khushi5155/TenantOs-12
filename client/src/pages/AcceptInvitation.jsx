import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Layers, Building2, Mail, User, Lock, KeyRound, ArrowRight, CheckCircle2, AlertCircle, LoaderCircle } from 'lucide-react';
import { useTenant } from '../hooks/useTenant';
import getTenantHostname from '../utils/getTenantHostname';
import { sanitizeHexColor, getSafeLogoUrl } from '../utils/branding';
import { acceptInvitation, extractRbacError } from '../services/rbacService';
import '../styles/Login.css';

export default function AcceptInvitation() {
  const { tenant } = useTenant();
  const [searchParams] = useSearchParams();
  const [token, setToken] = useState(() => searchParams.get('token') || '');
  const [email, setEmail] = useState(() => searchParams.get('email') || '');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [accepted, setAccepted] = useState(false);

  const company = tenant?.companyName || 'Workspace';
  const hostname = getTenantHostname();
  const primary = sanitizeHexColor(tenant?.branding?.primaryColor, '#2563eb');
  const secondary = sanitizeHexColor(tenant?.branding?.secondaryColor, '#f8fafc');
  const logo = getSafeLogoUrl(tenant?.branding);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setError('');

    if (!token.trim() || !email.trim() || !name.trim() || password.length < 8) {
      setError('Enter your invitation token, email, name, and an 8+ character password.');
      return;
    }

    setBusy(true);
    try {
      await acceptInvitation({
        token: token.trim(),
        email: email.trim(),
        name: name.trim(),
        password,
      });
      setAccepted(true);
    } catch (err) {
      const parsed = extractRbacError(err, 'Unable to accept invitation.');
      setError(parsed.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="tl-page" style={{ '--brand': primary, '--secondary': secondary }}>
      <div className="tl-shell">
        <section className="tl-left">
          <header className="tl-brand"><Layers size={26} strokeWidth={1.7} /> tenantos<span>.</span></header>
          <div className="tl-content">
            <div className="tl-identity">
              <div className="tl-logo">{logo ? <img src={logo} alt={`${company} logo`} /> : <Building2 size={22} />}</div>
              <div><strong>{company}</strong><small>{hostname}</small></div>
            </div>
            <h1>Join workspace<span>.</span></h1>
            <p className="tl-intro">Accept your workspace invitation to activate your account.</p>

            {accepted ? (
              <div className="tl-form" role="status">
                <div className="tl-identity">
                  <CheckCircle2 size={22} color={primary} />
                  <div>
                    <strong>Invitation accepted</strong>
                    <small>Your workspace account is ready.</small>
                  </div>
                </div>
                <Link className="tl-submit" to="/login">
                  Continue to sign in <ArrowRight size={18} />
                </Link>
              </div>
            ) : (
              <form onSubmit={submit} className="tl-form">
                <label htmlFor="inv-token">Invitation token</label>
                <div className="tl-input">
                  <KeyRound size={18} />
                  <input
                    id="inv-token"
                    type="text"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="Paste invitation token"
                    required
                    disabled={busy}
                  />
                </div>

                <label htmlFor="inv-email">Work email</label>
                <div className="tl-input">
                  <Mail size={18} />
                  <input
                    id="inv-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    required
                    disabled={busy}
                  />
                </div>

                <label htmlFor="inv-name">Full name</label>
                <div className="tl-input">
                  <User size={18} />
                  <input
                    id="inv-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Your name"
                    minLength={2}
                    required
                    disabled={busy}
                  />
                </div>

                <label htmlFor="inv-password">Password</label>
                <div className="tl-input">
                  <Lock size={18} />
                  <input
                    id="inv-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    minLength={8}
                    required
                    disabled={busy}
                  />
                </div>

                {error && <div className="tl-error" role="alert"><AlertCircle size={18} /><span>{error}</span></div>}

                <button className="tl-submit" type="submit" disabled={busy}>
                  {busy ? <><LoaderCircle className="tl-spin" size={18} /> Activating...</> : <>Accept invitation <ArrowRight size={18} /></>}
                </button>
              </form>
            )}

            <p className="tl-help">Already have an account? <Link to="/login">Sign in</Link></p>
          </div>
          <footer className="tl-footer">(c) {new Date().getFullYear()} {company}<span>Powered by TenantOS</span></footer>
        </section>
      </div>
    </main>
  );
}
