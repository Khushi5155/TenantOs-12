import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  use: {
    baseURL: "http://acme.localhost:5173",
    browserName: "chromium",
    headless: true
  },
  reporter: "list"
});

