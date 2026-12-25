import { test, expect } from "@playwright/test";

test("Acme login page renders and validates required fields", async ({ page }) => {
  await page.goto("/login");

  await expect(
    page.getByRole("heading", { name: /sign in/i })
  ).toBeVisible();

  const email = page.getByLabel("Work email");
  const password = page.getByRole("textbox", { name: "Password" });

  await expect(email).toBeVisible();
  await expect(password).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Show password" })
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /sign in/i })
  ).toBeVisible();

  expect(await email.evaluate((element) => element.checkValidity())).toBe(false);
  expect(await password.evaluate((element) => element.checkValidity())).toBe(false);
});

test("Password visibility toggle works", async ({ page }) => {
  await page.goto("/login");

  const password = page.getByRole("textbox", { name: "Password" });

  await password.fill("TestPassword123");

  await expect(password).toHaveAttribute("type", "password");

  await page.getByRole("button", { name: "Show password" }).click();

  await expect(page.getByRole("textbox", { name: "Password" })).toHaveAttribute("type", "text");

  await page.getByRole("button", { name: "Hide password" }).click();

  await expect(page.getByRole("textbox", { name: "Password" })).toHaveAttribute("type", "password");
});
