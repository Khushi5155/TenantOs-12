
import {
  BrowserRouter,
  Routes,
  Route,
  Navigate
} from "react-router-dom";

import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import PlaceholderPage from "./pages/PlaceholderPage";
import TenantStatus from "./pages/TenantStatus";

import { TenantProvider } from "./context/TenantContext";
import { useTenant } from "./hooks/useTenant";

function AppRoutes() {
  const { tenant, loading, error } = useTenant();

  if (loading || error || !tenant) {
    return <TenantStatus />;
  }

  return (
    <Routes>
      <Route path="/" element={<Login />} />
      <Route path="/login" element={<Login />} />

      <Route path="/dashboard" element={<Dashboard />} />

      <Route path="/users" element={<PlaceholderPage />} />
      <Route path="/projects" element={<PlaceholderPage />} />
      <Route path="/billing" element={<PlaceholderPage />} />
      <Route path="/settings" element={<PlaceholderPage />} />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function App() {
  return (
    <TenantProvider>
      <BrowserRouter>
        <AppRoutes />
      </BrowserRouter>
    </TenantProvider>
  );
}

export default App;
