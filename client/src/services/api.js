import axios from "axios";
import getTenantHostname from "../utils/getTenantHostname.js";

const API_BASE_URL =
  import.meta.env?.VITE_API_BASE_URL ||
  (import.meta.env?.DEV ? "http://localhost:5000/api" : "/api");

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
});

api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem("accessToken");
  const hostname = getTenantHostname();

  config.headers = config.headers || {};

  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  if (hostname) {
    config.headers["X-Tenant-Host"] = hostname;
  }

  return config;
});

export default api;
