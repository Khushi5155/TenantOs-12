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

export function AuthProvider({ children }) {
  const { tenant } = useTenant();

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
          !(verifiedUser.id || verifiedUser._id)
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

  useEffect(() => {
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

      if (!isSessionForTenant(requestedTenantId)) {
        // Only clear a session belonging to a different tenant.
        if (
          sessionStorage.getItem("tenantId") &&
          sessionStorage.getItem("tenantId") !== requestedTenantId
        ) {
          clearAuthSession();
        }

        if (active) {
          setLoading(false);
        }

        return;
      }

      const token = sessionStorage.getItem("accessToken");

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
          !(verifiedUser.id || verifiedUser._id)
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
  }, [tenantId]);

  const can = useCallback(
    (permission) => {
      if (!user || !permission) return false;

      const permissions = user.permissions || [];

      return (
        permissions.includes("*") ||
        permissions.includes(permission)
      );
    },
    [user]
  );

  const value = useMemo(
    () => ({
      user,
      loading,
      authError,
      isAuthenticated: Boolean(user),
      login,
      logout,
      can,
    }),
    [user, loading, authError, login, logout, can]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}
