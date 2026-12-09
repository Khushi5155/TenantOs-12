
import { Building2, AlertCircle, RefreshCw } from "lucide-react";
import { useTenant } from "../hooks/useTenant";
import "../styles/TenantStatus.css";

function TenantStatus() {
  const { tenant, loading, error } = useTenant();

  if (loading) {
    return (
      <main className="tenant-status">
        <div className="tenant-status-card" role="status">
          <div className="tenant-status-logo">
            <Building2 size={28} />
          </div>

          <span className="tenant-status-brand">TenantOS</span>

          <div className="tenant-spinner" />

          <h1>Preparing your workspace</h1>

          <p>
            Please wait while we retrieve your organization
            and workspace configuration.
          </p>
        </div>
      </main>
    );
  }

  if (error || !tenant) {
    return (
      <main className="tenant-status">
        <div className="tenant-status-card">
          <div className="tenant-status-logo">
            <Building2 size={28} />
          </div>

          <span className="tenant-status-brand">TenantOS</span>

          <div className="tenant-error-icon">
            <AlertCircle size={32} />
          </div>

          <h1>Workspace unavailable</h1>

          <p>
            We couldn't connect you to your organization.
            Please verify your workspace address.
          </p>

          <div className="tenant-hostname">
            {window.location.hostname}
          </div>

          <button
            className="tenant-retry-button"
            onClick={() => window.location.reload()}
          >
            <RefreshCw size={16} />
            Try again
          </button>

          <span className="tenant-status-help">
            Contact your workspace administrator if the
            problem persists.
          </span>
        </div>
      </main>
    );
  }

  return null;
}

export default TenantStatus;
