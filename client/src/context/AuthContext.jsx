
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
      atob(payloadPart.replace(/-/g, '+').replace(/_/g, '/').padEnd(
        Math.ceil(payloadPart.length / 4) * 4,
        '='
      ))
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

function getErrorCode(error) {
  const data = error?.response?.data;
  return String(data?.code || data?.error?.code || '').toUpperCase();
}

function normalizeUser(response, fallbackUser = {}) {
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

export function AuthProvider({ children }) {
  const { tenant, loading: tenantLoading } = useTenant();

  const [user, setUser] = useState(null);
  const [role, setRole] = useState(null);
  const [permissions, setPermissions] = useState([]);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [authError, setAuthError] = useState(null);

  const logout = useCallback(() => {
    clearStoredSession();
    setUser(null);
    setRole(null);
    setPermissions([]);
    setIsAuthenticated(false);
    setAuthError(null);
  }, []);

  const applyUser = useCallback((nextUser) => {
    setUser(nextUser);
    setRole(nextUser.role || null);
    setPermissions(nextUser.permissions || []);
    setIsAuthenticated(true);
    setAuthError(null);
    sessionStorage.setItem('user', JSON.stringify(nextUser));
  }, []);

  const login = useCallback(async ({ email, password }) => {
    if (!tenant?.tenantId) {
      throw new Error('Unable to identify your workspace.');
    }

    const response = await loginUser({
      email,
      password,
      hostname: getTenantHostname(),
    });

    const nextUser = normalizeUser(response);
    const token = response?.data?.accessToken;

    if (!nextUser.id || typeof token !== 'string' || !token) {
      throw new Error('Invalid authentication response.');
    }

    clearStoredSession();
    sessionStorage.setItem('user', JSON.stringify(nextUser));
    sessionStorage.setItem('accessToken', token);
    sessionStorage.setItem('tenantId', String(tenant.tenantId));

    applyUser(nextUser);
    return nextUser;
  }, [tenant, applyUser]);

  const refreshPermissions = useCallback(async () => {
    const session = readStoredSession();

    if (!session || !tenant?.tenantId) {
      logout();
      throw new Error('Authentication session is unavailable.');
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

      if (
        currentUser.tenantId &&
        String(currentUser.tenantId) !== String(tenant.tenantId)
      ) {
        logout();
        const error = new Error('Tenant mismatch detected.');
        error.code = 'TENANT_MISMATCH';
        throw error;
      }

      const nextUser = normalizeUser(response, currentUser);
      applyUser(nextUser);
      return nextUser;
    } catch (error) {
      if (error.response?.status === 401) logout();

      if (error.response?.status === 403) {
        setAuthError(
          getErrorCode(error) === 'TENANT_MISMATCH'
            ? 'TENANT_MISMATCH'
            : 'FORBIDDEN'
        );
      }

      throw error;
    }
  }, [tenant, logout, applyUser]);

  useEffect(() => {
    if (tenantLoading) return;

    let active = true;

    async function initializeAuth() {
      setIsLoading(true);
      const session = readStoredSession();

      if (!session) {
        clearStoredSession();
        if (active) {
          setUser(null);
          setRole(null);
          setPermissions([]);
          setIsAuthenticated(false);
          setIsLoading(false);
        }
        return;
      }

      const storedTenantId = sessionStorage.getItem('tenantId');

      if (
        !tenant?.tenantId ||
        (storedTenantId && storedTenantId !== String(tenant.tenantId)) ||
        (session.claims.tenantId &&
          String(session.claims.tenantId) !== String(tenant.tenantId))
      ) {
        clearStoredSession();
        if (active) {
          setIsAuthenticated(false);
          setIsLoading(false);
        }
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

        if (
          currentUser.tenantId &&
          String(currentUser.tenantId) !== String(tenant.tenantId)
        ) {
          throw Object.assign(new Error('Tenant mismatch detected.'), {
            code: 'TENANT_MISMATCH',
          });
        }

        if (active) applyUser(normalizeUser(response, currentUser));
      } catch (error) {
        const status = error.response?.status;
        const code = getErrorCode(error);

        if (status === 401 || code === 'TENANT_MISMATCH') {
          clearStoredSession();
          if (active) {
            setUser(null);
            setRole(null);
            setPermissions([]);
            setIsAuthenticated(false);
          }
        } else if (status === 403) {
          if (active) {
            setAuthError(
              code === 'TENANT_MISMATCH'
                ? 'TENANT_MISMATCH'
                : 'FORBIDDEN'
            );
          }
        } else if (active) {
          setAuthError('SESSION_VERIFICATION_FAILED');
        }
      } finally {
        if (active) setIsLoading(false);
      }
    }

    initializeAuth();
    return () => {
      active = false;
    };
  }, [tenantLoading, tenant?.tenantId, applyUser]);

  const hasPermission = useCallback(
    (permission) => permissions.includes(permission),
    [permissions]
  );

  const value = useMemo(() => ({
    user,
    role,
    permissions,
    isAuthenticated,
    isLoading,
    authError,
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




