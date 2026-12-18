const SUBDOMAIN_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED_SUBDOMAINS = new Set(["www", "app", "api"]);

function getTenantHostname() {
  if (typeof window === "undefined" || !window.location?.hostname) {
    return null;
  }

  const hostname = window.location.hostname
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");

  if (!hostname) return null;

  if (hostname.endsWith(".localhost")) {
    const subdomain = hostname.slice(0, -".localhost".length);
    return SUBDOMAIN_PATTERN.test(subdomain) && !RESERVED_SUBDOMAINS.has(subdomain)
      ? hostname
      : null;
  }

  if (hostname.endsWith(".tenantos.com")) {
    const subdomain = hostname.slice(0, -".tenantos.com".length);
    return SUBDOMAIN_PATTERN.test(subdomain) && !RESERVED_SUBDOMAINS.has(subdomain)
      ? hostname
      : null;
  }

  return null;
}

export default getTenantHostname;
