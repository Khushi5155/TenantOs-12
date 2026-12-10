import { Building2, AlertCircle, RefreshCw } from "lucide-react";
import { useTenant } from "../hooks/useTenant";
import "../styles/TenantStatus.css";

const ERROR_COPY = {
  invalid_host: {
    title: "Invalid workspace address",
    description:
      "Please access TenantOS through your organization's dedicated subdomain.",
  },
  not_found: {
    title: "Workspace not found",
    description:
      "No registered organization matches this workspace address. Please verify the URL.",
  },
  inactive: {
    title: "Organization unavailable",
    description:
      "This organization's workspace is currently inactive. Contact your administrator.",
  },
  network: {
    title: "Connection unavailable",
    description:
      "We couldn't reach the TenantOS server. Check that the service is running and try again.",
  },
  error: {
    title: "Workspace unavailable",
    description:
      "We couldn't connect you to your organization. Please try again shortly.",
  },
};

function TenantStatus() {
  const { tenant, loading, error, errorType, retry } = useTenant();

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
    const copy = ERROR_COPY[errorType] || ERROR_COPY.error;

    return (
      <main className="tenant-status">
        <div className="tenant-status-card" role="alert">
          <div className="tenant-status-logo">
            <Building2 size={28} />
          </div>

          <span className="tenant-status-brand">TenantOS</span>

          <div className="tenant-error-icon">
            <AlertCircle size={32} />
          </div>

          <h1>{copy.title}</h1>

          <p>{copy.description}</p>

          <div className="tenant-hostname">
            {window.location.hostname}
          </div>

          <button
            type="button"
            className="tenant-retry-button"
            onClick={() => (retry ? retry() : window.location.reload())}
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
