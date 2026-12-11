import { test, expect } from "@playwright/test";
import { completeFreshAdminBootstrap, bootstrapCredential, login, logout, OWNER_PASSWORD } from "./helpers";
import { E2E_AUTH_FILE } from "../../playwright.config";

test("fresh administrator activation, old-secret rejection and session revocation", async ({ page }, testInfo) => {
  const credential = bootstrapCredential();
  await completeFreshAdminBootstrap(page);
  await expect(page.getByRole("heading").first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("fresh-admin-dashboard.png"), fullPage: true });

  await logout(page);
  await login(page, credential.username, credential.password);
  await expect(page.getByRole("alert")).toContainText("اسم المستخدم أو كلمة المرور غير صحيحة");

  await login(page, "admin", OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/$/);
  const cookies = await page.context().cookies();
  const session = cookies.find((cookie) => cookie.name === "edms_uid");
  expect(session).toBeTruthy();
  await page.context().storageState({ path: E2E_AUTH_FILE });

  await logout(page);
  const replay = await page.context().newPage();
  await replay.goto("/login");
  await replay.context().addCookies([{ ...session!, url: "http://127.0.0.1:3000" }]);
  const response = await replay.request.get("http://127.0.0.1:3000/api/documents/1/summary");
  expect([401, 403]).toContain(response.status());

  await login(page, "admin", OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/$/);
  await page.context().storageState({ path: E2E_AUTH_FILE });
});
