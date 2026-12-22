import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";

export default function ProtectedRoute({ children, permission }) {
  const { user, loading, isAuthenticated, can } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <main
        role="status"
        aria-live="polite"
        style={{
          minHeight: "100vh",
          display: "grid",
          placeItems: "center",
          color: "#64748b",
        }}
      >
        Verifying your workspace session…
      </main>
    );
  }

  if (!isAuthenticated || !user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: location.pathname }}
      />
    );
  }

  if (permission && !can(permission)) {
    return (
      <main
        role="alert"
        style={{
          minHeight: "100vh",
          display: "grid",
          placeContent: "center",
          textAlign: "center",
          padding: 24,
        }}
      >
        <h1>Access denied</h1>
        <p>Your workspace role does not have permission to view this page.</p>
      </main>
    );
  }

  return children;
}
