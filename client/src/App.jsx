import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import Login from "./pages/Login";
import AcceptInvitation from "./pages/AcceptInvitation";
import Dashboard from "./pages/Dashboard";
import TenantStatus from "./pages/TenantStatus";
import NotFound from "./pages/NotFound";
import { TenantProvider } from "./context/TenantContext";
import { AuthProvider } from "./context/AuthProvider.jsx";
import ProtectedRoute from "./components/ProtectedRoute";
import { useTenant } from "./hooks/useTenant";

const protectedPages = [
  ["dashboard", "dashboard.view"],
  ["users", "users.view"],
  ["roles", "roles.view"],
  ["projects", "projects.view"],
  ["billing", "billing.view"],
  ["features", "features.view"],
  ["settings", "settings.view"],
];

function AppRoutes() {
  const { tenant, loading, error } = useTenant();

  if (loading || error || !tenant) {
    return <TenantStatus />;
  }

  return (
    <Routes>
      <Route path="/" element={<Navigate to="/dashboard" replace />} />
      <Route path="/login" element={<Login />} />
      <Route path="/invitations/accept" element={<AcceptInvitation />} />

      {protectedPages.map(([page, permission]) => (
        <Route
          key={page}
          path={`/${page}`}
          element={
            <ProtectedRoute permission={permission}>
              <Dashboard />
            </ProtectedRoute>
          }
        />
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
