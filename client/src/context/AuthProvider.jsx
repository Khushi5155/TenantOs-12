import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { AuthContext } from "./AuthContext";
import {
  getCurrentUser,
  loginUser,
} from "../services/tenantService";
import { useTenant } from "../hooks/useTenant";
import getTenantHostname from "../utils/getTenantHostname";

import {
  clearAuthSession,
  isSessionForTenant,
  saveAuthSession,
} from "../utils/authSession";
import { isTenantSessionMatch } from "../utils/authUtils";

function readTokenClaims(token) {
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
    if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }) {
  const { tenant, loading: tenantLoading } = useTenant();

  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState(null);

  const authOperationRef = useRef(0);
  const currentTenantRef = useRef(null);

  const tenantId = tenant?.tenantId;
  const hostname = getTenantHostname();

  useLayoutEffect(() => {
    currentTenantRef.current = tenantId
      ? String(tenantId)
      : null;

    // Invalidate operations started for the previous tenant.
    authOperationRef.current += 1;
  }, [tenantId]);

  const logout = useCallback(() => {
    // Invalidate all pending login and verification operations.
    authOperationRef.current += 1;

    clearAuthSession();
    setUser(null);
    setAuthError(null);
    setLoading(false);
  }, []);

  const login = useCallback(
    async ({ email, password }) => {
      if (!tenantId || !hostname) {
        throw new Error("Workspace information is unavailable.");
      }

      const operationId = ++authOperationRef.current;
      const requestedTenantId = String(tenantId);

      const isCurrentOperation = () =>
        authOperationRef.current === operationId &&
        currentTenantRef.current === requestedTenantId;

      // A new login invalidates the previous session and pending requests.
      clearAuthSession();
      setUser(null);
      setAuthError(null);
      setLoading(true);

      try {
        const response = await loginUser({
          email,
          password,
          hostname,
        });

        if (!isCurrentOperation()) {
          throw new Error("Login request was cancelled.");
        }

        const token =
          response?.data?.accessToken ||
          response?.accessToken;

        if (!token) {
          throw new Error(
            "Login response did not contain an access token."
          );
        }

        // Temporarily save the token for /auth/me verification.
        saveAuthSession(null, token, requestedTenantId);

        const currentUserResponse = await getCurrentUser();

        if (
          !isCurrentOperation() ||
          !isSessionForTenant(requestedTenantId) ||
          sessionStorage.getItem("accessToken") !== token
        ) {
          throw new Error(
            "Workspace or login session changed. Please try again."
          );
        }

        const verifiedUser =
          currentUserResponse?.data?.user ||
          currentUserResponse?.user ||
          currentUserResponse?.data;

        if (
          !verifiedUser ||
          !(verifiedUser.id || verifiedUser._id) ||
          (verifiedUser.tenantId &&
            String(verifiedUser.tenantId) !== requestedTenantId)
        ) {
          throw new Error(
            "Unable to verify the logged-in user."
          );
        }

        saveAuthSession(
          verifiedUser,
          token,
          requestedTenantId
        );

        setUser(verifiedUser);
        setLoading(false);
        return verifiedUser;
      } catch (error) {
        // A stale operation must never clear or overwrite a newer session.
        if (isCurrentOperation()) {
          if (
            sessionStorage.getItem("accessToken") &&
            sessionStorage.getItem("tenantId") === requestedTenantId
          ) {
            clearAuthSession();
          }

          setUser(null);

          setAuthError(
            error.response?.data?.message ||
              error.message ||
              "Login failed."
          );
          setLoading(false);
        }

        throw error;
      }
    },
    [tenantId, hostname]
  );

  const refreshPermissions = useCallback(async () => {
    if (tenantLoading || !tenantId) {
      throw new Error("Workspace information is unavailable.");
    }

    const requestedTenantId = String(tenantId);
    const token = sessionStorage.getItem("accessToken");
    const claims = readTokenClaims(token);

    if (
      !token ||
      !claims ||
      !isTenantSessionMatch(
        sessionStorage.getItem("tenantId"),
        claims.tenantId,
        requestedTenantId
      )
    ) {
      clearAuthSession();
      setUser(null);
      setAuthError("SESSION_INVALID");
      throw new Error("Authentication session is unavailable.");
    }

    const response = await getCurrentUser();
    const verifiedUser =
      response?.data?.user || response?.user || response?.data;

    if (
      !verifiedUser ||
      !(verifiedUser.id || verifiedUser._id) ||
      (verifiedUser.tenantId &&
        String(verifiedUser.tenantId) !== requestedTenantId)
    ) {
      clearAuthSession();
      setUser(null);
      setAuthError("TENANT_MISMATCH");
      throw new Error("Tenant mismatch detected.");
    }

    saveAuthSession(verifiedUser, token, requestedTenantId);
    setUser(verifiedUser);
    setAuthError(null);
    return verifiedUser;
  }, [tenantId, tenantLoading]);

  useEffect(() => {
    if (tenantLoading) {
      return undefined;
    }

    let active = true;

    const requestedTenantId = tenantId
      ? String(tenantId)
      : null;

    const operationId = ++authOperationRef.current;

    const isCurrentVerification = (token) =>
      active &&
      authOperationRef.current === operationId &&
      currentTenantRef.current === requestedTenantId &&
      sessionStorage.getItem("accessToken") === token &&
      sessionStorage.getItem("tenantId") === requestedTenantId;

    async function verifySession() {
      setLoading(true);
      setAuthError(null);
      setUser(null);

      if (!requestedTenantId) {
        setLoading(false);
        return;
      }

      const token = sessionStorage.getItem("accessToken");
      const claims = readTokenClaims(token);

      if (
        !isSessionForTenant(requestedTenantId) ||
        !claims ||
        !isTenantSessionMatch(
          sessionStorage.getItem("tenantId"),
          claims.tenantId,
          requestedTenantId
        )
      ) {
        if (sessionStorage.getItem("accessToken") || sessionStorage.getItem("tenantId")) {
          clearAuthSession();
        }

        if (active) {
          setLoading(false);
        }

        return;
      }

      try {
        const response = await getCurrentUser();

        if (!isCurrentVerification(token)) {
          return;
        }

        const verifiedUser =
          response?.data?.user ||
          response?.user ||
          response?.data;

        if (
          !verifiedUser ||
          !(verifiedUser.id || verifiedUser._id) ||
          (verifiedUser.tenantId &&
            String(verifiedUser.tenantId) !== requestedTenantId)
        ) {
          throw new Error(
            "Unable to verify the current session."
          );
        }

        saveAuthSession(
          verifiedUser,
          token,
          requestedTenantId
        );

        setUser(verifiedUser);
      } catch (error) {
        if (isCurrentVerification(token)) {
          clearAuthSession();
          setUser(null);

          setAuthError(
            error.response?.data?.message ||
              "Your session could not be verified. Please sign in again."
          );
        }
      } finally {
        if (
          active &&
          authOperationRef.current === operationId
        ) {
          setLoading(false);
        }
      }
    }

    verifySession();

    return () => {
      active = false;
    };
  }, [tenantId, tenantLoading]);

  const permissions = useMemo(
    () => (Array.isArray(user?.permissions) ? user.permissions : []),
    [user]
  );

  const can = useCallback(
    (permission) => {
      if (!user || !permission || tenantLoading) return false;
      return permissions.includes(permission);
    },
    [user, permissions, tenantLoading]
  );

  const effectiveLoading = tenantLoading || loading;
  const effectiveUser = tenantLoading ? null : user;

  const value = useMemo(
    () => ({
      user: effectiveUser,
      role: effectiveUser?.role || null,
      permissions: tenantLoading ? [] : permissions,
      loading: effectiveLoading,
      isLoading: effectiveLoading,
      authError: tenantLoading ? null : authError,
      isAuthenticated: Boolean(effectiveUser),
      login,
      logout,
      can,
      hasPermission: can,
      refreshPermissions,
    }),
    [
      effectiveUser,
      permissions,
      effectiveLoading,
      tenantLoading,
      authError,
      login,
      logout,
      can,
      refreshPermissions,
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}
