
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Eye,
  EyeOff,
  Building2,
  Layers,
  ShieldCheck,
  ArrowRight,
  Mail,
  Lock,
  LoaderCircle,
  AlertCircle,
  Fingerprint,
  Network
} from "lucide-react";

import { useTenant } from "../hooks/useTenant";
import { loginUser } from "../services/tenantService";
import getTenantHostname from "../utils/getTenantHostname";
import "../styles/Login.css";

function validColor(value, fallback) {
  return typeof value === "string" &&
    /^#[0-9a-f]{6}$/i.test(value)
    ? value
    : fallback;
}

function WorkspaceVisual() {
  return (
    <div className="workspace-visual" aria-hidden="true">
      <div className="visual-glow" />

      <div className="orbit orbit-one" />
      <div className="orbit orbit-two" />
      <div className="orbit orbit-three" />

      <div className="visual-core">
        <Layers size={48} strokeWidth={1.5} />
      </div>

      <div className="visual-node node-one">
        <Building2 size={22} />
      </div>

      <div className="visual-node node-two">
        <ShieldCheck size={22} />
      </div>

      <div className="visual-node node-three">
        <Network size={22} />
      </div>

      <div className="visual-node node-four">
        <Fingerprint size={22} />
      </div>

      <span className="visual-dot dot-one" />
      <span className="visual-dot dot-two" />
      <span className="visual-dot dot-three" />
    </div>
  );
}

function Login() {
  const navigate = useNavigate();
  const { tenant } = useTenant();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const companyName = tenant?.companyName || "TenantOS";

  const primaryColor = validColor(
    tenant?.branding?.primaryColor,
    "#2563EB"
  );

  const secondaryColor = validColor(
    tenant?.branding?.secondaryColor,
    "#F8FAFC"
  );

  const logo =
    tenant?.branding?.logo ||
    tenant?.branding?.logoUrl;

  const hostname = getTenantHostname();

  const handleLogin = async (event) => {
    event.preventDefault();

    if (loading) return;

    setError("");

    if (!email.trim()) {
      setError("Please enter your work email.");
      return;
    }

    if (!password) {
      setError("Please enter your password.");
      return;
    }

    if (!hostname || !tenant) {
      setError("Unable to identify your workspace.");
      return;
    }

    try {
      setLoading(true);

      const response = await loginUser({
        email: email.trim(),
        password,
        hostname
      });

      const user = response?.data?.user;
      const accessToken = response?.data?.accessToken;

      if (
        response?.success === false ||
        !user ||
        typeof accessToken !== "string" ||
        !accessToken
      ) {
        throw new Error("Invalid authentication response.");
      }

      sessionStorage.setItem(
        "accessToken",
        accessToken
      );

      sessionStorage.setItem(
        "user",
        JSON.stringify(user)
      );

      navigate("/dashboard", { replace: true });

    } catch (err) {
      const status = err.response?.status;

      if (status === 401) {
        setError("Incorrect email or password.");
      } else if (status === 403) {
        setError(
          "You do not have access to this workspace."
        );
      } else if (status === 429) {
        setError(
          "Too many attempts. Please try again later."
        );
      } else if (!err.response && err.code === "ERR_NETWORK") {
        setError(
          "Unable to connect. Please check your connection."
        );
      } else {
        setError(
          "Unable to sign in. Please try again."
        );
      }

    } finally {
      setLoading(false);
    }
  };

  return (
    <main
      className="login-page"
      style={{
        "--tenant-primary": primaryColor,
        "--tenant-secondary": secondaryColor
      }}
    >
      <section className="login-showcase">
        <div className="showcase-grid" />

        <header className="showcase-brand">
          <div className="platform-logo">
            <Layers size={25} />
          </div>

          <span>tenantos<span className="brand-period">.</span></span>
        </header>

        <div className="showcase-content">
          <WorkspaceVisual />

          <div className="showcase-copy">
            <div className="showcase-eyebrow">
              <span className="eyebrow-dot" />
              THE WORKSPACE PLATFORM
            </div>

            <h1>
              One platform.
              <br />
              <span>Endless possibilities.</span>
            </h1>

            <p>
              Bring your people, permissions and workspace
              together in one connected experience.
            </p>
          </div>
        </div>

        <footer className="showcase-footer">
          <ShieldCheck size={17} />
          <span>Your organization. Your space.</span>

          <span className="showcase-version">
            WORKSPACE / 01
          </span>
        </footer>
      </section>

      <section className="login-form-section">
        <header className="login-topbar">
          <div className="mobile-brand">
            <Layers size={22} />
            tenantos.
          </div>

          <div className="workspace-status">
            <span className="status-dot" />
            Workspace connected
          </div>
        </header>

        <div className="login-form-wrapper">
          <div className="workspace-identity">
            <div className="workspace-logo">
              {logo ? (
                <img
                  src={logo}
                  alt={`${companyName} logo`}
                />
              ) : (
                <Building2 size={27} />
              )}
            </div>

            <div className="workspace-identity-text">
              <strong>{companyName}</strong>
              <span>{hostname}</span>
            </div>
          </div>

          <div className="login-heading">
            <span className="login-eyebrow">
              MEMBER ACCESS
            </span>

            <h2>Welcome back.</h2>

            <p>
              Enter your credentials to access your workspace.
            </p>
          </div>

          <form
            className="workspace-login-form"
            onSubmit={handleLogin}
          >
            <div className="login-field">
              <label htmlFor="login-email">
                Work email
              </label>

              <div className="login-input-wrap">
                <Mail size={19} />

                <input
                  id="login-email"
                  type="email"
                  name="email"
                  autoComplete="username"
                  placeholder="you@company.com"
                  value={email}
                  onChange={(event) =>
                    setEmail(event.target.value)
                  }
                  disabled={loading}
                  required
                />
              </div>
            </div>

            <div className="login-field">
              <label htmlFor="login-password">
                Password
              </label>

              <div className="login-input-wrap">
                <Lock size={19} />

                <input
                  id="login-password"
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  placeholder="Enter your password"
                  value={password}
                  onChange={(event) =>
                    setPassword(event.target.value)
                  }
                  disabled={loading}
                  required
                />

                <button
                  type="button"
                  className="password-toggle"
                  aria-label={
                    showPassword
                      ? "Hide password"
                      : "Show password"
                  }
                  aria-pressed={showPassword}
                  onClick={() =>
                    setShowPassword((previous) => !previous)
                  }
                >
                  {showPassword ? (
                    <EyeOff size={19} />
                  ) : (
                    <Eye size={19} />
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div className="login-error" role="alert">
                <AlertCircle size={19} />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              className="workspace-signin"
              disabled={loading}
              aria-busy={loading}
            >
              {loading ? (
                <>
                  <LoaderCircle
                    size={19}
                    className="login-spinner"
                  />
                  Signing in...
                </>
              ) : (
                <>
                  <span>Sign in to workspace</span>
                  <ArrowRight size={19} />
                </>
              )}
            </button>
          </form>

          <div className="login-support">
            <Lock size={15} />
            <span>
              Need access? Contact your workspace administrator.
            </span>
          </div>
        </div>

        <footer className="login-bottom">
          <span>
            © {new Date().getFullYear()} {companyName}
          </span>

          <span className="powered-by">
            Powered by <strong>TenantOS</strong>
          </span>
        </footer>
      </section>
    </main>
  );
}

export default Login;
