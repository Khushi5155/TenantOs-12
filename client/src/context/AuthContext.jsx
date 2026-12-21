import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useTenant } from '../hooks/useTenant';
import { getCurrentUser, loginUser } from '../services/tenantService';
import getTenantHostname from '../utils/getTenantHostname';
import { normalizeUser, getErrorCode, isTenantSessionMatch, getAuthFailureState } from '../utils/authUtils';

const AuthContext = createContext(null);
const SESSION_KEYS = ['user', 'accessToken', 'tenantId'];

function readStoredSession() {
  try {
    const token = sessionStorage.getItem('accessToken');
    const user = JSON.parse(sessionStorage.getItem('user'));

    if (!token || !user || typeof user !== 'object') return null;

    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const payloadPart = parts[1];
    const payload = JSON.parse(
      atob(
        payloadPart
          .replace(/-/g, '+')
          .replace(/_/g, '/')
          .padEnd(Math.ceil(payloadPart.length / 4) * 4, '=')
      )
    );

    if (!Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now()) {
      return null;
    }

    return { token, user, claims: payload };
  } catch {
    return null;
  }
}

function clearStoredSession() {
  SESSION_KEYS.forEach((key) => sessionStorage.removeItem(key));
}



export function AuthProvider({ children }) {
  const { tenant, loading: tenantLoading } = useTenant();

  const [user, setUser] = useState(null);
  const [role, setRole] = useState(null);
  const [permissions, setPermissions] = useState([]);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [authError, setAuthError] = useState(null);

  const clearAuthState = useCallback((error = null, clearSession = true) => {
    if (clearSession) {
      clearStoredSession();
    }

    setUser(null);
    setRole(null);
    setPermissions([]);
    setIsAuthenticated(false);
    setAuthError(error);
  }, []);

  const logout = useCallback(() => {
    clearAuthState();
  }, [clearAuthState]);

  const applyUser = useCallback((nextUser) => {
    setUser(nextUser);
    setRole(nextUser.role || null);
    setPermissions(
      Array.isArray(nextUser.permissions) ? nextUser.permissions : []
    );
    setIsAuthenticated(true);
    setAuthError(null);

    sessionStorage.setItem('user', JSON.stringify(nextUser));
  }, []);

  const login = useCallback(async ({ email, password }) => {
    clearAuthState();

    if (tenantLoading || !tenant?.tenantId) {
      setAuthError('TENANT_UNAVAILABLE');
      throw new Error('Unable to identify your workspace.');
    }

    try {
      const response = await loginUser({
        email,
        password,
        hostname: getTenantHostname(),
      });

      const nextUser = normalizeUser(response);
      const token = response?.data?.accessToken;

      if (
        !nextUser.id ||
        typeof token !== 'string' ||
        !token
      ) {
        throw new Error('Invalid authentication response.');
      }

      sessionStorage.setItem('user', JSON.stringify(nextUser));
      sessionStorage.setItem('accessToken', token);
      sessionStorage.setItem('tenantId', String(tenant.tenantId));

      applyUser(nextUser);
      return nextUser;
    } catch (error) {
      clearAuthState('LOGIN_FAILED');
      throw error;
    }
  }, [tenant, tenantLoading, applyUser, clearAuthState]);

  const refreshPermissions = useCallback(async () => {
    if (tenantLoading) {
      throw new Error('Workspace is still loading.');
    }

    const session = readStoredSession();

    setPermissions([]);
    setAuthError(null);

    if (!session || !tenant?.tenantId) {
      clearAuthState('SESSION_INVALID');
      throw new Error('Authentication session is unavailable.');
    }

    const storedTenantId = sessionStorage.getItem('tenantId');

    if (!isTenantSessionMatch(storedTenantId, session.claims.tenantId, tenant.tenantId)) {
      clearAuthState('TENANT_MISMATCH');

      const error = new Error('Tenant mismatch detected.');
      error.code = 'TENANT_MISMATCH';
      throw error;
    }

    try {
      const response = await getCurrentUser({
        token: session.token,
        hostname: getTenantHostname(),
      });

      const currentUser = response?.data?.user;

      if (!currentUser || typeof currentUser !== 'object') {
        throw new Error('Invalid current-user response.');
      }

      if (String(currentUser.tenantId) !== String(tenant.tenantId)) {
        const error = new Error('Tenant mismatch detected.');
        error.code = 'TENANT_MISMATCH';
        throw error;
      }

      const nextUser = normalizeUser(response, currentUser);
      applyUser(nextUser);

      return nextUser;
    } catch (error) {
      const status = error.response?.status;
      const code = getErrorCode(error);

      const failureState = getAuthFailureState(status, code);

      if (failureState === 'TENANT_MISMATCH' || failureState === 'SESSION_INVALID' || failureState === 'FORBIDDEN') {
        clearAuthState(failureState);
      } else {
        setPermissions([]);
        setAuthError(failureState);
      }

      throw error;
    }
  }, [tenant, tenantLoading, applyUser, clearAuthState]);

  useEffect(() => {
    if (tenantLoading) {
      return undefined;
    }

    let active = true;

    async function initializeAuth() {
      setIsLoading(true);

      const session = readStoredSession();

      // Clear previous in-memory authentication before verifying
      // the stored session against the newly resolved tenant.
      clearAuthState(null, false);

      if (!session || !tenant?.tenantId) {
        clearAuthState('SESSION_INVALID');

        if (active) setIsLoading(false);
        return;
      }

      const storedTenantId = sessionStorage.getItem('tenantId');

      if (!isTenantSessionMatch(storedTenantId, session.claims.tenantId, tenant.tenantId)) {
        clearAuthState('TENANT_MISMATCH');

        if (active) setIsLoading(false);
        return;
      }

      try {
        const response = await getCurrentUser({
          token: session.token,
          hostname: getTenantHostname(),
        });

        const currentUser = response?.data?.user;

        if (!currentUser || typeof currentUser !== 'object') {
          throw new Error('Invalid current-user response.');
        }

        if (String(currentUser.tenantId) !== String(tenant.tenantId)) {
          const error = new Error('Tenant mismatch detected.');
          error.code = 'TENANT_MISMATCH';
          throw error;
        }

        if (active) {
          applyUser(normalizeUser(response, currentUser));
        }
      } catch (error) {
        if (active) {
          const status = error.response?.status;
          const code = getErrorCode(error);

          if (code === 'TENANT_MISMATCH') {
            clearAuthState('TENANT_MISMATCH');
          } else if (status === 401) {
            clearAuthState('SESSION_INVALID');
          } else if (status === 403) {
            clearAuthState('FORBIDDEN');
          } else {
            clearAuthState('SESSION_VERIFICATION_FAILED');
          }
        }
      } finally {
        if (active) setIsLoading(false);
      }
    }

    initializeAuth();

    return () => {
      active = false;
    };
  }, [
    tenantLoading,
    tenant?.tenantId,
    applyUser,
    clearAuthState,
  ]);

  const hasPermission = useCallback(
    (permission) => !tenantLoading && permissions.includes(permission),
    [permissions, tenantLoading]
  );

  const value = useMemo(() => ({
    user: tenantLoading ? null : user,
    role: tenantLoading ? null : role,
    permissions: tenantLoading ? [] : permissions,
    isAuthenticated: !tenantLoading && isAuthenticated,
    isLoading: tenantLoading || isLoading,
    authError: tenantLoading ? null : authError,
    login,
    logout,
    refreshPermissions,
    hasPermission,
  }), [
    user,
    role,
    permissions,
    isAuthenticated,
    isLoading,
    authError,
    tenantLoading,
    login,
    logout,
    refreshPermissions,
    hasPermission,
  ]);

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export default AuthContext;



