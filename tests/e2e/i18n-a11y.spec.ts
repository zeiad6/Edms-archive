import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test("Arabic RTL and English LTR stay synchronized and pass critical/serious axe checks", async ({ page }, testInfo) => {
  await page.goto("/");
  await page.getByRole("button", { name: "English" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await page.screenshot({ path: testInfo.outputPath("dashboard-en-ltr.png"), fullPage: true });

  await page.getByRole("button", { name: "العربية" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.screenshot({ path: testInfo.outputPath("dashboard-ar-rtl.png"), fullPage: true });

  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations.filter((violation) => ["critical", "serious"].includes(violation.impact ?? ""))).toEqual([]);
});

test("English scanner simulation requires explicit provenance consent", async ({ page }, testInfo) => {
  await page.goto("/scanner");
  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("button", { name: "Simulate scan", exact: true }).click();

  await expect(page.getByText("This list contains simulated pages, not real documents.")).toBeVisible();
  const consent = page.getByRole("checkbox", {
    name: "I explicitly confirm depositing the test pages and labelling them as simulated",
  });
  await expect(consent).toBeVisible();
  await expect(consent).toHaveAttribute("required", "");
  await expect(consent).not.toBeChecked();
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await page.screenshot({ path: testInfo.outputPath("scanner-simulation-en-ltr.png"), fullPage: true });
});
