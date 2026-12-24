import api from "./api";

export async function resolveTenant(hostname) {
  if (!hostname) {
    throw new Error("Tenant hostname is missing.");
  }

  const response = await api.get("/tenant/resolve", {
    headers: { "X-Tenant-Host": hostname },
  });

  return response.data;
}

export async function loginUser({ email, password, hostname }) {
  if (!hostname) {
    throw new Error("Tenant hostname is missing.");
  }

  const response = await api.post(
    "/auth/login",
    { email, password },
    { headers: { "X-Tenant-Host": hostname } }
  );

  return response.data;
}

export async function getCurrentUser(options = {}) {
  const headers = {};

  if (options?.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  if (options?.hostname) {
    headers["X-Tenant-Host"] = options.hostname;
  }

  const config = { headers };

  if (options?.signal) {
    config.signal = options.signal;
  }

  const response = await api.get("/auth/me", config);
  return response.data;
}

export const fetchCurrentUser = getCurrentUser;
