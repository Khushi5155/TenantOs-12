const SESSION_KEYS = ["user", "accessToken", "tenantId"];

export function clearAuthSession(storage = sessionStorage) {
  SESSION_KEYS.forEach((key) => storage.removeItem(key));
}

export function saveAuthSession(user, token, tenantId, storage = sessionStorage) {
  storage.setItem("user", JSON.stringify(user));
  storage.setItem("accessToken", token);
  storage.setItem("tenantId", String(tenantId));
}

export function isSessionForTenant(tenantId, storage = sessionStorage) {
  const token = storage.getItem("accessToken");
  const savedTenantId = storage.getItem("tenantId");

  return Boolean(
    token &&
    tenantId &&
    savedTenantId &&
    String(savedTenantId) === String(tenantId)
  );
}
