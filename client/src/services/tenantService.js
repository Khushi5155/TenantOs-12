import axios from "axios";

const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL ||
  (import.meta.env.DEV ? "http://localhost:5000/api" : "/api");

export async function resolveTenant(hostname) {
  if (!hostname) {
    throw new Error("Tenant hostname is missing.");
  }

  const response = await axios.get(
    `${API_BASE_URL}/tenant/resolve`,
    {
      headers: {
        "X-Tenant-Host": hostname,
      },
      timeout: 10000,
    }
  );

  return response.data;
}

export async function loginUser({ email, password, hostname }) {
  if (!hostname) {
    throw new Error("Tenant hostname is missing.");
  }

  const response = await axios.post(
    `${API_BASE_URL}/auth/login`,
    { email, password },
    {
      headers: {
        "X-Tenant-Host": hostname,
      },
      timeout: 10000,
    }
  );

  return response.data;
}

export async function getCurrentUser({ token, hostname }) {
  if (!token || !hostname) {
    throw new Error("Authentication token or tenant hostname is missing.");
  }

  const response = await axios.get(
    `${API_BASE_URL}/auth/me`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Tenant-Host": hostname,
      },
      timeout: 10000,
    }
  );

  return response.data;
}

export async function fetchCurrentUser({ token, hostname }) {
  const response = await axios.get(
    `${API_BASE_URL}/auth/me`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Tenant-Host": hostname,
      },
    }
  );

  return response.data;
}
