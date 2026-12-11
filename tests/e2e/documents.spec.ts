import { test, expect } from "@playwright/test";
import AdmZip from "adm-zip";
import { randomUUID } from "node:crypto";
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
  await page.emulateMedia({ media: "print" });
  await expect(page.getByText("E2E Contract").first()).toBeVisible();
  await page.emulateMedia({ media: "screen" });
  await page.screenshot({ path: testInfo.outputPath("document-preview.png"), fullPage: true });

  const openViewer = page.getByRole("button", { name: "عرض المستند" });
  await openViewer.click();
  const viewer = page.getByRole("dialog", { name: "معاينة: E2E Contract" });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("img", { name: "E2E Contract — الصفحة 1" })).toBeVisible();
  await viewer.getByRole("button", { name: "تدوير الصفحة" }).click();
  await expect(viewer).toHaveAttribute("data-rotation", "90");
  await viewer.getByRole("button", { name: "ملاءمة عرض الصفحة" }).click();
  await page.emulateMedia({ media: "print" });
  await expect(viewer.getByRole("img", { name: "E2E Contract — الصفحة 1" })).toBeVisible();
  await expect(viewer.getByRole("button", { name: "إغلاق" })).toBeHidden();
  await page.emulateMedia({ media: "screen" });
  await page.screenshot({ path: testInfo.outputPath("document-full-viewer.png"), fullPage: true });
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);
  await expect(openViewer).toBeFocused();

  await page.getByRole("button", { name: "English" }).click();
  await page.getByRole("tab", { name: "Signatures" }).click();
  await page.getByRole("button", { name: "Type", exact: true }).click();
  await page.getByLabel("Name used as signature").fill("Cloud Signature");
  await page.getByRole("button", { name: "Save signature" }).click();
  await expect(page.getByText("Typed signature").first()).toBeVisible();

  const signatureList = await page.request.get(`/api/signatures?documentId=${id}`);
  expect(signatureList.status()).toBe(200);
  const signatures = await signatureList.json() as Array<{ id: number; dataUrl: string; label: string }>;
  expect(signatures).toHaveLength(1);
  const operationToken = randomUUID();
  const operationPayload = {
    documentId: String(id),
    dataUrl: signatures[0].dataUrl,
    label: signatures[0].label,
    clientToken: operationToken,
  };
  const [deliberateRepeat, concurrentRetry] = await Promise.all([
    page.request.post("/api/signatures", { multipart: operationPayload }),
    page.request.post("/api/signatures", { multipart: operationPayload }),
  ]);
  expect(deliberateRepeat.status()).toBe(201);
  expect(concurrentRetry.status()).toBe(201);
  const repeatId = (await deliberateRepeat.json()) as { id: number };
  expect(repeatId.id).not.toBe(signatures[0].id);
  expect((await concurrentRetry.json()) as { id: number }).toEqual(repeatId);
  const signaturesAfterRetry = await page.request.get(`/api/signatures?documentId=${id}`);
  expect(await signaturesAfterRetry.json()).toHaveLength(2);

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
