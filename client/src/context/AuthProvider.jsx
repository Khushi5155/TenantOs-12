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
import {
  executePermissionRefresh,
  isAbortOrCancelError,
  readValidTokenClaims,
} from "../utils/authRefresh";

export function AuthProvider({ children }) {
  const { tenant, loading: tenantLoading } = useTenant();

  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState(null);

  const authOperationRef = useRef(0);
  const currentTenantRef = useRef(null);
  const refreshSeqRef = useRef(0);
  const refreshAbortRef = useRef(null);
  const isMountedRef = useRef(true);

  const tenantId = tenant?.tenantId;
  const hostname = getTenantHostname();

  useEffect(() => {
    isMountedRef.current = true;
    const abortControllerRef = refreshAbortRef;
    return () => {
      isMountedRef.current = false;
      authOperationRef.current += 1;
      abortControllerRef.current?.abort();
    };
  }, []);

  useLayoutEffect(() => {
    currentTenantRef.current = tenantId
      ? String(tenantId)
      : null;

    // Invalidate operations started for the previous tenant.
    authOperationRef.current += 1;
    refreshAbortRef.current?.abort();
  }, [tenantId]);

  const logout = useCallback(() => {
    // Invalidate all pending login, verification, and permission refresh operations.
    authOperationRef.current += 1;
    refreshSeqRef.current += 1;
    refreshAbortRef.current?.abort();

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
      refreshSeqRef.current += 1;
      refreshAbortRef.current?.abort();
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
    return executePermissionRefresh({
      tenantId,
      tenantLoading,
      getCurrentUser,
      authOperationRef,
      currentTenantRef,
      refreshSeqRef,
      refreshAbortRef,
      isMountedRef,
      setUser,
      setAuthError,
    });
  }, [tenantId, tenantLoading]);

  useEffect(() => {
    if (tenantLoading) {
      return undefined;
    }

    let active = true;
    const verifyAbortController =
      typeof AbortController === "function" ? new AbortController() : null;

    const requestedTenantId = tenantId
      ? String(tenantId)
      : null;

    const operationId = ++authOperationRef.current;

    const isCurrentVerification = (token) =>
      active &&
      isMountedRef.current &&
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
      const claims = readValidTokenClaims(token);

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
        const response = await getCurrentUser(
          verifyAbortController ? { signal: verifyAbortController.signal } : {}
        );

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
        if (!isAbortOrCancelError(error) && isCurrentVerification(token)) {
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
          isMountedRef.current &&
          authOperationRef.current === operationId
        ) {
          setLoading(false);
        }
      }
    }

    verifySession();

    return () => {
      active = false;
      verifyAbortController?.abort();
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
