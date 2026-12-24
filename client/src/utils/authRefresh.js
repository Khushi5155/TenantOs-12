import { clearAuthSession, saveAuthSession } from "./authSession.js";
import {
  getAuthFailureState,
  getErrorCode,
  isTenantSessionMatch,
} from "./authUtils.js";

export function readValidTokenClaims(token, now = Date.now()) {
  try {
    if (typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const payloadPart = parts[1];
    const claims = JSON.parse(
      atob(
        payloadPart
          .replace(/-/g, "+")
          .replace(/_/g, "/")
          .padEnd(Math.ceil(payloadPart.length / 4) * 4, "=")
      )
    );
    if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= now) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

export function isAbortOrCancelError(error) {
  return (
    error?.name === "AbortError" ||
    error?.name === "CanceledError" ||
    error?.code === "ERR_CANCELED"
  );
}

export async function executePermissionRefresh({
  tenantId,
  tenantLoading,
  getCurrentUser,
  storage = sessionStorage,
  authOperationRef,
  currentTenantRef,
  refreshSeqRef,
  refreshAbortRef,
  isMountedRef,
  setUser,
  setAuthError,
}) {
  if (tenantLoading || !tenantId) {
    throw new Error("Workspace information is unavailable.");
  }

  const requestedTenantId = String(tenantId);
  const capturedOperationId = authOperationRef.current;
  const token = storage.getItem("accessToken");
  const claims = readValidTokenClaims(token);

  if (
    !token ||
    !claims ||
    !isTenantSessionMatch(
      storage.getItem("tenantId"),
      claims.tenantId,
      requestedTenantId
    )
  ) {
    clearAuthSession(storage);
    setUser(null);
    setAuthError("SESSION_INVALID");
    throw new Error("Authentication session is unavailable.");
  }

  if (refreshAbortRef.current) {
    refreshAbortRef.current.abort();
  }

  const controller =
    typeof AbortController === "function" ? new AbortController() : null;
  refreshAbortRef.current = controller;
  const capturedRefreshId = ++refreshSeqRef.current;

  const isActiveSameSession = () =>
    Boolean(isMountedRef.current) &&
    authOperationRef.current === capturedOperationId &&
    refreshSeqRef.current === capturedRefreshId &&
    currentTenantRef.current === requestedTenantId &&
    storage.getItem("accessToken") === token &&
    storage.getItem("tenantId") === requestedTenantId;

  try {
    const response = await getCurrentUser(
      controller ? { signal: controller.signal } : {}
    );

    if (!isActiveSameSession()) {
      return null;
    }

    const verifiedUser =
      response?.data?.user || response?.user || response?.data;

    if (
      !verifiedUser ||
      !(verifiedUser.id || verifiedUser._id) ||
      (verifiedUser.tenantId &&
        String(verifiedUser.tenantId) !== requestedTenantId)
    ) {
      if (isActiveSameSession()) {
        clearAuthSession(storage);
        setUser(null);
        setAuthError("TENANT_MISMATCH");
      }
      throw new Error("Tenant mismatch detected.");
    }

    saveAuthSession(verifiedUser, token, requestedTenantId, storage);
    setUser(verifiedUser);
    setAuthError(null);
    return verifiedUser;
  } catch (error) {
    if (isAbortOrCancelError(error) || !isActiveSameSession()) {
      return null;
    }

    const status = error?.response?.status;
    const code = getErrorCode(error);
    const failureState = getAuthFailureState(status, code);

    if (
      status === 401 ||
      status === 403 ||
      failureState === "SESSION_INVALID" ||
      failureState === "FORBIDDEN" ||
      failureState === "TENANT_MISMATCH"
    ) {
      clearAuthSession(storage);
      setUser(null);
    }

    setAuthError(failureState);
    throw error;
  } finally {
    if (refreshAbortRef.current === controller) {
      refreshAbortRef.current = null;
    }
  }
}
