import api from "./api";

export async function resolveTenant(hostname) {
  const response = await api.get("/tenant/resolve", {
    headers: { "X-Tenant-Host": hostname },
  });

  return response.data;
}

export async function loginUser({ email, password, hostname }) {
  const response = await api.post(
    "/auth/login",
    { email, password },
    { headers: { "X-Tenant-Host": hostname } }
  );

  return response.data;
}

export async function getCurrentUser() {
  const response = await api.get("/auth/me");
  return response.data;
}
