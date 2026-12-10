import { test, expect } from "@playwright/test";
import AdmZip from "adm-zip";
import { simplePdf } from "./helpers";

test("upload, search, preview, download and verified backup", async ({ page }, testInfo) => {
  const upload = await page.request.post("/api/upload", {
    multipart: {
      file: { name: "e2e-contract.pdf", mimeType: "application/pdf", buffer: simplePdf() },
      title: "E2E Contract",
      description: "Contract uploaded by the cloud browser workflow",
      departmentId: "1",
    },
  });
  expect(upload.status()).toBe(200);
  const { id } = await upload.json() as { id: number };
  expect(id).toBeGreaterThan(0);

  const search = await page.request.get("/api/search/spotlight?q=E2E&limit=10");
  expect(search.status()).toBe(200);
  const searchBody = await search.json() as { ok: boolean; results: Array<{ id: number; title: string }> };
  expect(searchBody.ok).toBe(true);
  expect(searchBody.results.some((result) => result.id === id && result.title === "E2E Contract")).toBe(true);

  await page.goto(`/documents/${id}`);
  await expect(page.getByText("E2E Contract").first()).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("document-preview.png"), fullPage: true });
  const file = await page.request.get(`/api/documents/${id}/file`);
  expect(file.status()).toBe(200);
  expect(file.headers()["content-type"]).toContain("application/pdf");
  expect((await file.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");

  const backup = await page.request.get("/api/backup");
  expect(backup.status()).toBe(200);
  const zip = new AdmZip(await backup.body());
  expect(zip.getEntry("manifest.json")).toBeTruthy();
  expect(zip.getEntry("database/edms.db")).toBeTruthy();
  expect(zip.getEntries().some((entry) => entry.entryName.startsWith("storage/"))).toBe(true);
  const manifest = JSON.parse(zip.readAsText("manifest.json")) as { app: string; parts: Array<{ id: string }> };
  expect(manifest.app).toBe("edms-archive");
  expect(manifest.parts.some((part) => part.id === "database")).toBe(true);
  expect(manifest.parts.some((part) => part.id === "storage")).toBe(true);
  testInfo.attach("backup-manifest.json", { body: JSON.stringify(manifest, null, 2), contentType: "application/json" });
});
