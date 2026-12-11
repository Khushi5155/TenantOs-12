import axios from "axios";

const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL || "http://localhost:5001/api";

export async function resolveTenant(hostname) {
  try {
    const response = await axios.get(
      `${API_BASE_URL}/tenant/resolve`,
      {
        headers: {
          "X-Tenant-Host": hostname,
        },
      }
    );

    return response.data;
  } catch (error) {
    console.error("Tenant resolution failed:", error);
    throw error;
  }
}

export async function loginUser({ email, password, hostname }) {
  const response = await axios.post(
    `${API_BASE_URL}/auth/login`,
    {
      email,
      password,
    },
    {
      headers: {
        "X-Tenant-Host": hostname,
      },
    }
  );

  return response.data;
}
