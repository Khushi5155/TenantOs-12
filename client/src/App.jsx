import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import TenantStatus from './pages/TenantStatus';
import NotFound from './pages/NotFound';
import { TenantProvider } from './context/TenantContext';
import { AuthProvider } from './context/AuthContext';
import { useTenant } from './hooks/useTenant';

function AppRoutes() {
  const { tenant, loading, error } = useTenant();

  if (loading || error || !tenant) return <TenantStatus />;

  return (
    <Routes>
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="/login" element={<Login />} />
      {['dashboard', 'users', 'roles', 'features', 'projects', 'billing', 'settings'].map(page => (
        <Route key={page} path={`/${page}`} element={<Dashboard />} />
      ))}
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

export default function App() {
  return (
    <TenantProvider>
      <BrowserRouter>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </BrowserRouter>
    </TenantProvider>
  );
}

