const SUBDOMAIN_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_SUBDOMAINS = new Set(["www", "app", "api"]);

function isValidTenantSubdomain(subdomain) {
  return (
    typeof subdomain === "string" &&
    subdomain.length > 0 &&
    subdomain.length <= 63 &&
    SUBDOMAIN_PATTERN.test(subdomain) &&
    !RESERVED_SUBDOMAINS.has(subdomain)
  );
}

function getTenantHostname() {
  if (typeof window === "undefined" || !window.location?.hostname) {
    return null;
  }

  const hostname = window.location.hostname
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");

  if (!hostname) {
    return null;
  }

  // Local development: <subdomain>.localhost
  if (hostname.endsWith(".localhost")) {
    const subdomain = hostname.slice(0, -".localhost".length);
    return isValidTenantSubdomain(subdomain) ? hostname : null;
  }

  // Production: <subdomain>.tenantos.com
  if (hostname.endsWith(".tenantos.com")) {
    const subdomain = hostname.slice(0, -".tenantos.com".length);
    return isValidTenantSubdomain(subdomain) ? hostname : null;
  }

  // Main website or unsupported hostname
  return null;
}

export default getTenantHostname;
