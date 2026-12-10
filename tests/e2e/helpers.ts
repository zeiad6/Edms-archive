import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { E2E_DATA_DIR } from "../../playwright.config";

export const OWNER_PASSWORD = "E2E-Owner-Passw0rd!";

export function bootstrapCredential() {
  const document = JSON.parse(readFileSync(`${E2E_DATA_DIR}/bootstrap-credentials.json`, "utf8")) as {
    credentials: Array<{ username: string; password: string }>;
  };
  const admin = document.credentials.find((entry) => entry.username === "admin");
  if (!admin) throw new Error("Fresh bootstrap admin credential is missing");
  return admin;
}

export async function login(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.locator("#login-username").fill(username);
  await page.locator("#login-password").fill(password);
  await page.locator("form button[type=submit]").first().click();
}

export async function logout(page: Page) {
  await page.getByRole("button", { name: /قائمة حساب|Account menu/i }).click();
  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("button", { name: /تسجيل الخروج|Logout/i }).click();
  await expect(page).toHaveURL(/\/login$/);
}

export async function completeFreshAdminBootstrap(page: Page) {
  const credential = bootstrapCredential();
  await login(page, credential.username, credential.password);
  await expect(page.locator("#login-new-password")).toBeVisible();
  await page.locator("#login-new-password").fill(OWNER_PASSWORD);
  await page.locator("#login-confirm-password").fill(OWNER_PASSWORD);
  await page.locator("form button[type=submit]").first().click();
  await expect(page.getByText("تم تغيير كلمة المرور، سجّل دخولك")).toBeVisible();
  await page.getByRole("button", { name: "تسجيل الدخول" }).click();
  await login(page, "admin", OWNER_PASSWORD);
  await expect(page).toHaveURL(/\/$/);
}

export function simplePdf(title = "E2E Contract"): Buffer {
  const escaped = title.replace(/[\\()]/g, (character) => `\\${character}`);
  const content = `BT /F1 18 Tf 60 770 Td (${escaped}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, "latin1");
}
