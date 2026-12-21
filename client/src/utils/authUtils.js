export function normalizeUser(response, fallbackUser = {}) {
  const data = response?.data || {};
  const user = data.user || fallbackUser;

  return {
    ...user,
    role: data.role || user.role || null,
    permissions: Array.isArray(data.permissions)
      ? data.permissions
      : Array.isArray(user.permissions)
        ? user.permissions
        : [],
  };
}

export function getErrorCode(error) {
  const data = error?.response?.data;

  return String(
    error?.code || data?.code || data?.error?.code || ''
  ).toUpperCase();
}

export function isTenantSessionMatch(storedTenantId, claimTenantId, currentTenantId) {
  if (!currentTenantId || String(storedTenantId) !== String(currentTenantId)) {
    return false;
  }

  return !claimTenantId || String(claimTenantId) === String(currentTenantId);
}

export function getAuthFailureState(status, code) {
  if (code === 'TENANT_MISMATCH') return 'TENANT_MISMATCH';
  if (status === 401) return 'SESSION_INVALID';
  if (status === 403) return 'FORBIDDEN';
  return 'PERMISSION_REFRESH_FAILED';
}
