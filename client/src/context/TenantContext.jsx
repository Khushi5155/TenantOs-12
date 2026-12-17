import { createContext, useCallback, useEffect, useState } from "react";
import getTenantHostname from "../utils/getTenantHostname";
import { resolveTenant } from "../services/tenantService";
import { sanitizeHexColor } from "../utils/branding";

const TenantContext = createContext(null);

export default TenantContext;

function applyDocumentBranding(tenant) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (!tenant) {
    root.style.removeProperty("--tenant-primary");
    root.style.removeProperty("--tenant-secondary");
    document.title = "TenantOS";
    return;
  }

  root.style.setProperty(
    "--tenant-primary",
    sanitizeHexColor(tenant.branding?.primaryColor, "#2563EB")
  );
  root.style.setProperty(
    "--tenant-secondary",
    sanitizeHexColor(tenant.branding?.secondaryColor, "#F8FAFC")
  );
  document.title = tenant.companyName
    ? `${tenant.companyName} — TenantOS`
    : "TenantOS";
}

function classifyResolutionError(err) {
  const status = err.response?.status;

  if (!err.response || err.code === "ERR_NETWORK") {
    return {
      errorType: "network",
      message: "Unable to connect to the workspace server.",
    };
  }

  if (status === 404) {
    return {
      errorType: "not_found",
      message: err.response?.data?.message || "Tenant not found.",
    };
  }

  if (status === 403) {
    return {
      errorType: "inactive",
      message:
        err.response?.data?.message ||
        "This organization is currently unavailable.",
    };
  }

  if (status === 400) {
    return {
      errorType: "invalid_host",
      message: err.response?.data?.message || "Invalid tenant hostname.",
    };
  }

  return {
    errorType: "error",
    message:
      err.response?.data?.message || err.message || "Unable to load tenant.",
  };
}

export function TenantProvider({ children }) {
  const [tenant, setTenant] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [errorType, setErrorType] = useState(null);
  const [attempt, setAttempt] = useState(0);

  const retry = useCallback(() => {
    setLoading(true);
    setError("");
    setErrorType(null);
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadTenant() {
      const hostname = getTenantHostname();

      if (!hostname) {
        await Promise.resolve();
        if (cancelled) return;
        setTenant(null);
        setError("No tenant found for this website.");
        setErrorType("invalid_host");
        setLoading(false);
        applyDocumentBranding(null);
        return;
      }

      try {
        const result = await resolveTenant(hostname);
        if (cancelled) return;

        if (!result.success || !result.data) {
          setTenant(null);
          setError(result.message || "Tenant not found.");
          setErrorType("not_found");
          applyDocumentBranding(null);
          return;
        }

        setTenant(result.data);
        setError("");
        setErrorType(null);
        applyDocumentBranding(result.data);
      } catch (err) {
        if (cancelled) return;
        const classified = classifyResolutionError(err);
        setTenant(null);
        setError(classified.message);
        setErrorType(classified.errorType);
        applyDocumentBranding(null);
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadTenant();

    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return (
    <TenantContext.Provider
      value={{ tenant, loading, error, errorType, retry }}
    >
      {children}
    </TenantContext.Provider>
  );
}
