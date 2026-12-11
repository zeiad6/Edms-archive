"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { saveScannedDocument, saveScannedPdfDocument } from "@/actions/documents";
import { useCamera } from "@/hooks/use-camera";
import { usePageManager } from "@/hooks/use-page-manager";
import { useDragReorder } from "@/hooks/use-drag-reorder";
import { scannedDataUrlsToPdfDataUrl } from "@/lib/scan-pdf";
import { buildSavePayload, type Option } from "@/lib/scanner";
import { CameraPanel } from "@/components/scanner/camera-panel";
import { HardwareScanDialog } from "@/components/scanner/hardware-scan-dialog";
import { ScanStatusBanners } from "@/components/scanner/status-banners";
import { PagesGrid } from "@/components/scanner/pages-grid";
import { SaveForm } from "@/components/scanner/save-form";

const SIMULATION_PROVENANCE = "محاكاة مسح: صفحة مولّدة للاختبار وليست مسحاً لمستند حقيقي.";

export function ScannerClient({
  departments,
  folders,
  docTypes,
}: {
  departments: Option[];
  folders: Option[];
  docTypes: string[];
}) {
  useLang(); // re-render on language toggle
  const router = useRouter();
  const docNumberRef = useRef<HTMLInputElement>(null);
  const savingRef = useRef(false);
  const [scanning, setScanning] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [multiOpen, setMultiOpen] = useState(false);

  const {
    videoRef,
    canvasRef,
    cameraActive,
    cameraStarting,
    startCamera,
    stopCamera,
    capturePhoto,
    toggleFacingMode,
  } = useCamera();

  const {
    pages,
    barcodeStatus,
    addPageWithBarcode,
    removePage,
    reorderPage,
    clearAll,
  } = usePageManager(docNumberRef);

  const { dragIdx, handleDragStart, handleDragOver, handleDragEnd } =
    useDragReorder(reorderPage);

  function addCapturedPhoto() {
    const dataUrl = capturePhoto();
    if (dataUrl) {
      setErr("");
      void addPageWithBarcode(dataUrl);
    } else {
      setErr(t("الكاميرا لم تجهز بعد. انتظر ظهور الصورة ثم أعد الالتقاط."));
    }
  }

  function handleStartScan() {
    if (cameraActive) {
      addCapturedPhoto();
    } else if (!cameraStarting) {
      setErr("");
      startCamera().catch((e: Error) => setErr(t(e.message)));
    }
  }

  async function handleToggleFacing() {
    setErr("");
    try {
      await toggleFacingMode();
    } catch (e) {
      setErr(e instanceof Error ? t(e.message) : t("تعذر تبديل الكاميرا"));
    }
  }

  /** Simulate scan via API (or use the real scanner reported by that route). */
  async function handleSimulateScan() {
    if (scanning) return;
    setScanning(true);
    setErr("");
    try {
      const res = await fetch("/api/scan");
      const d = await res.json().catch(() => null);
      if (!res.ok || typeof d?.image !== "string") {
        throw new Error(d?.error || "تعذرت محاكاة المسح");
      }
      if (!/^data:image\/(?:png|jpeg|jpg|webp);base64,/i.test(d.image)) {
        throw new Error("صورة المسح ليست بصيغة صالحة للحفظ");
      }
      await addPageWithBarcode(d.image, d.docNumber, { simulated: d.simulated === true });
    } catch (e) {
      setErr(e instanceof Error ? t(e.message) : t("تعذرت محاكاة المسح"));
    } finally {
      setScanning(false);
    }
  }

  /** Adopt real hardware pages while the page manager preserves their order. */
  async function handleAdoptScans(dataUrls: string[]) {
    await Promise.all(dataUrls.map((dataUrl) => addPageWithBarcode(dataUrl)));
  }

  async function handleSave(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // State alone cannot block two submit events fired in the same render.
    if (savingRef.current || pages.length === 0) return;
    const form = e.currentTarget;
    const fd = new FormData(form);
    const pageSnapshot = [...pages];
    const hasSimulatedPages = pageSnapshot.some((page) => page.simulated);
    if (hasSimulatedPages && fd.get("allowSimulated") !== "on") {
      setErr(t("الإيداع متوقف لأن القائمة تحتوي على محاكاة. أكّد التنبيه صراحة إن كنت تريد حفظها."));
      return;
    }

    savingRef.current = true;
    setBusy(true);
    setErr("");
    const payloadFor = (dataUrl: string) => {
      const payload = buildSavePayload(fd, dataUrl);
      if (hasSimulatedPages) {
        payload.description = [t(SIMULATION_PROVENANCE), payload.description.trim()]
          .filter(Boolean)
          .join("\n");
      }
      return payload;
    };

    try {
      if (pageSnapshot.length > 1) {
        const pdfUrl = await scannedDataUrlsToPdfDataUrl(pageSnapshot.map((page) => page.dataUrl));
        const res = await saveScannedPdfDocument({
          ...payloadFor(pdfUrl),
          pageCount: pageSnapshot.length,
        });
        if (!res?.id) throw new Error(t("فشل الحفظ — لم يتم إنشاء المستند"));
      } else {
        const res = await saveScannedDocument(payloadFor(pageSnapshot[0].dataUrl));
        if (!res?.id) throw new Error(t("فشل الحفظ — لم يتم إنشاء المستند"));
      }

      clearAll();
      form.reset();
      toast.success(t("تم حفظ المستند الممسوح بنجاح"));
      router.refresh();
    } catch (e) {
      const msg = e instanceof Error ? t(e.message) : t("فشل الحفظ");
      setErr(msg);
      toast.error(msg);
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  const simulatedPageKey = pages
    .filter((page) => page.simulated)
    .map((page) => page.id)
    .sort()
    .join("|");

  return (
    <div className="grid gap-5 lg:grid-cols-5 lg:gap-6 2xl:gap-8">
      <div className="space-y-5 lg:col-span-3 lg:space-y-6">
        <CameraPanel
          cameraActive={cameraActive}
          cameraStarting={cameraStarting}
          scanning={scanning}
          scanError={err}
          videoRef={videoRef}
          canvasRef={canvasRef}
          onStartScan={handleStartScan}
          onStopCamera={stopCamera}
          onCapture={addCapturedPhoto}
          onToggleFacing={() => void handleToggleFacing()}
          onSimulate={() => void handleSimulateScan()}
          onOpenMultiScan={() => setMultiOpen(true)}
        />

        <HardwareScanDialog
          open={multiOpen}
          onOpenChange={setMultiOpen}
          onAdopt={handleAdoptScans}
        />

        <ScanStatusBanners pages={pages} barcodeStatus={barcodeStatus} />

        {pages.length > 0 && (
          <PagesGrid
            pages={pages}
            dragIdx={dragIdx}
            onDragStart={handleDragStart}
            onDragOver={handleDragOver}
            onDragEnd={handleDragEnd}
            onMovePage={reorderPage}
            onRemovePage={removePage}
          />
        )}

        {err && (
          <div role="alert" className="flex items-center gap-2.5 rounded-2xl bg-rose-500/10 px-4 py-3.5 text-sm font-medium text-rose-600 shadow-sm ring-1 ring-inset ring-rose-500/25 dark:text-rose-400">
            <AlertTriangle className="h-4 w-4 shrink-0" /> {err}
          </div>
        )}
      </div>

      <SaveForm
        departments={departments}
        folders={folders}
        docTypes={docTypes}
        busy={busy}
        pageCount={pages.length}
        hasSimulatedPages={Boolean(simulatedPageKey)}
        simulatedPageKey={simulatedPageKey}
        docNumberRef={docNumberRef}
        onSave={handleSave}
      />
    </div>
  );
}
