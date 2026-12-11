"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useRef, useState, useEffect, useCallback } from "react";
import { Pen, Trash2, Check, Loader2, Type, Upload, AlertCircle } from "lucide-react";
import { containRect, normalizeCanvasPoint, type NormalizedPoint } from "./signature-canvas";
import { inputCls } from "@/components/upload-zone/shared";

interface SignaturePadProps {
  documentId: number;
  onSigned?: () => void;
}

type SignatureMode = "draw" | "type" | "upload";
type Stroke = NormalizedPoint[];

const MAX_SIGNATURE_DATA_URL = 2 * 1024 * 1024;
const MAX_UPLOAD_SIZE = 2 * 1024 * 1024;

export function SignaturePad({ documentId, onSigned }: SignaturePadProps) {
  useLang();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const typedInputRef = useRef<HTMLInputElement>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const activePointerRef = useRef<number | null>(null);
  const uploadedImageRef = useRef<HTMLImageElement | null>(null);
  const imageReaderRef = useRef<FileReader | null>(null);
  const imageGenerationRef = useRef(0);
  const saveControllerRef = useRef<AbortController | null>(null);
  const sizeRef = useRef({ width: 500, height: 150, dpr: 1 });
  const modeRef = useRef<SignatureMode>("draw");
  const typedNameRef = useRef("");
  const busyRef = useRef(false);
  const operationTokenRef = useRef("");

  const [mode, setMode] = useState<SignatureMode>("draw");
  const [typedName, setTypedName] = useState("");
  const [imageLoading, setImageLoading] = useState(false);
  const [hasContent, setHasContent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const redrawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;
    const { width, height, dpr } = sizeRef.current;

    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.strokeStyle = "#1e293b";
    context.fillStyle = "#1e293b";
    context.lineWidth = 2.25;
    context.lineCap = "round";
    context.lineJoin = "round";

    if (modeRef.current === "draw") {
      for (const stroke of strokesRef.current) {
        if (stroke.length === 0) continue;
        const first = { x: stroke[0].x * width, y: stroke[0].y * height };
        if (stroke.length === 1) {
          context.beginPath();
          context.arc(first.x, first.y, context.lineWidth / 2, 0, Math.PI * 2);
          context.fill();
          continue;
        }
        context.beginPath();
        context.moveTo(first.x, first.y);
        for (const point of stroke.slice(1)) context.lineTo(point.x * width, point.y * height);
        context.stroke();
      }
    } else if (modeRef.current === "type" && typedNameRef.current.trim()) {
      context.font = '44px "Traditional Arabic", "Segoe Script", cursive';
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillText(typedNameRef.current.trim(), width / 2, height / 2, Math.max(0, width - 24));
    } else if (modeRef.current === "upload") {
      const image = uploadedImageRef.current;
      if (image) {
        const rect = containRect(image.naturalWidth, image.naturalHeight, Math.max(0, width - 16), Math.max(0, height - 16));
        context.drawImage(image, rect.x + 8, rect.y + 8, rect.width, rect.height);
      }
    }
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
      sizeRef.current = { width: rect.width, height: rect.height, dpr };
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      redrawCanvas();
    };
    resize();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resize);
    observer?.observe(canvas);
    if (!observer) window.addEventListener("resize", resize);
    return () => {
      observer?.disconnect();
      if (!observer) window.removeEventListener("resize", resize);
    };
  }, [redrawCanvas]);

  useEffect(() => {
    if (mode === "type") typedInputRef.current?.focus();
  }, [mode]);

  useEffect(() => {
    return () => {
      imageGenerationRef.current += 1;
      imageReaderRef.current?.abort();
      saveControllerRef.current?.abort();
    };
  }, []);

  const clear = useCallback(() => {
    imageGenerationRef.current += 1;
    imageReaderRef.current?.abort();
    imageReaderRef.current = null;
    activePointerRef.current = null;
    operationTokenRef.current = "";
    strokesRef.current = [];
    uploadedImageRef.current = null;
    typedNameRef.current = "";
    setTypedName("");
    setImageLoading(false);
    setHasContent(false);
    setError("");
    redrawCanvas();
  }, [redrawCanvas]);

  function selectMode(nextMode: SignatureMode) {
    if (busyRef.current || nextMode === mode) return;
    clear();
    modeRef.current = nextMode;
    setMode(nextMode);
    redrawCanvas();
  }

  function pointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    if (busyRef.current || modeRef.current !== "draw" || !event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return;
    const canvas = canvasRef.current;
    if (!canvas || activePointerRef.current !== null) return;
    const point = normalizeCanvasPoint(event.clientX, event.clientY, canvas.getBoundingClientRect());
    if (!point) return;
    event.preventDefault();
    activePointerRef.current = event.pointerId;
    canvas.setPointerCapture(event.pointerId);
    operationTokenRef.current = "";
    strokesRef.current.push([point]);
    setHasContent(true);
    setError("");
    redrawCanvas();
  }

  function pointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    if (busyRef.current || activePointerRef.current !== event.pointerId) return;
    const canvas = canvasRef.current;
    const stroke = strokesRef.current.at(-1);
    if (!canvas || !stroke) return;
    const point = normalizeCanvasPoint(event.clientX, event.clientY, canvas.getBoundingClientRect());
    if (!point) return;
    event.preventDefault();
    const previous = stroke.at(-1);
    if (previous && Math.abs(previous.x - point.x) < 0.001 && Math.abs(previous.y - point.y) < 0.001) return;
    stroke.push(point);
    redrawCanvas();
  }

  function pointerEnd(event: React.PointerEvent<HTMLCanvasElement>) {
    if (activePointerRef.current !== event.pointerId) return;
    activePointerRef.current = null;
    const canvas = canvasRef.current;
    if (canvas?.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
  }

  function updateTypedName(value: string) {
    if (busyRef.current) return;
    operationTokenRef.current = "";
    typedNameRef.current = value;
    setTypedName(value);
    setHasContent(Boolean(value.trim()));
    setError("");
    redrawCanvas();
  }

  function loadSignatureImage(file: File | undefined) {
    if (!file || busyRef.current) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setError(t("اختر صورة PNG أو JPEG أو WebP فقط."));
      return;
    }
    if (file.size > MAX_UPLOAD_SIZE) {
      setError(t("حجم صورة التوقيع يتجاوز 2 ميجابايت."));
      return;
    }

    clear();
    const generation = ++imageGenerationRef.current;
    const reader = new FileReader();
    imageReaderRef.current = reader;
    setImageLoading(true);
    reader.onerror = () => {
      if (imageGenerationRef.current !== generation) return;
      setImageLoading(false);
      setError(t("تعذر قراءة صورة التوقيع."));
    };
    reader.onload = () => {
      if (imageGenerationRef.current !== generation || typeof reader.result !== "string") return;
      const image = new Image();
      image.onload = () => {
        if (imageGenerationRef.current !== generation) return;
        uploadedImageRef.current = image;
        imageReaderRef.current = null;
        setImageLoading(false);
        setHasContent(true);
        redrawCanvas();
      };
      image.onerror = () => {
        if (imageGenerationRef.current !== generation) return;
        setImageLoading(false);
        setError(t("ملف الصورة تالف أو غير صالح."));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  const save = async () => {
    const canvas = canvasRef.current;
    if (!canvas || !hasContent || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    saveControllerRef.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    try {
      const dataUrl = canvas.toDataURL("image/png");
      if (dataUrl.length > MAX_SIGNATURE_DATA_URL) throw new Error("حجم التوقيع يتجاوز الحد الأقصى 2 ميجابايت");
      const body = new FormData();
      if (!operationTokenRef.current) operationTokenRef.current = window.crypto.randomUUID();
      body.set("documentId", String(documentId));
      body.set("dataUrl", dataUrl);
      body.set("label", mode === "draw" ? "توقيع مرسوم" : mode === "type" ? "توقيع مكتوب" : "توقيع مرفوع");
      body.set("clientToken", operationTokenRef.current);
      const response = await fetch("/api/signatures", { method: "POST", body, signal: controller.signal });
      const data = await response.json().catch(() => null) as { id?: unknown; error?: unknown } | null;
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "فشل الحفظ");
      if (!data?.id) throw new Error("لم يؤكد الخادم حفظ التوقيع");
      clear();
      onSigned?.();
    } catch (cause) {
      if (cause instanceof Error && cause.name === "AbortError") {
        setError(t("انتهت مهلة حفظ التوقيع. حاول مجدداً."));
      } else {
        setError(cause instanceof Error ? t(cause.message) : t("فشل حفظ التوقيع"));
      }
    } finally {
      window.clearTimeout(timeout);
      saveControllerRef.current = null;
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{t("التوقيع الإلكتروني")}</span>
        <div className="flex items-center gap-1" role="group" aria-label={t("طريقة إضافة التوقيع")}>
          <button type="button" disabled={busy} aria-pressed={mode === "draw"} onClick={() => selectMode("draw")} className={`inline-flex min-h-9 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50 ${mode === "draw" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}><Pen className="h-3 w-3" />{t("رسم")}</button>
          <button type="button" disabled={busy} aria-pressed={mode === "type"} onClick={() => selectMode("type")} className={`inline-flex min-h-9 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50 ${mode === "type" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}><Type className="h-3 w-3" />{t("كتابة")}</button>
          <button type="button" disabled={busy} aria-pressed={mode === "upload"} onClick={() => selectMode("upload")} className={`inline-flex min-h-9 items-center gap-1 rounded-lg px-2.5 text-[11px] font-medium disabled:cursor-not-allowed disabled:opacity-50 ${mode === "upload" ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground hover:text-foreground"}`}><Upload className="h-3 w-3" />{t("رفع صورة")}</button>
        </div>
      </div>

      {mode === "type" && (
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-muted-foreground">{t("الاسم المستخدم كتوقيع")}</span>
          <input ref={typedInputRef} value={typedName} disabled={busy} onChange={(event) => updateTypedName(event.target.value)} maxLength={100} className={inputCls} placeholder={t("اكتب الاسم بخط واضح")} />
        </label>
      )}
      {mode === "upload" && (
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-muted-foreground">{t("صورة التوقيع (PNG أو JPEG أو WebP)")}</span>
          <input type="file" disabled={busy} accept="image/png,image/jpeg,image/webp" onChange={(event) => { loadSignatureImage(event.target.files?.[0]); event.target.value = ""; }} className={inputCls} />
        </label>
      )}

      <div className="relative overflow-hidden rounded-xl border-2 border-dashed border-border bg-white shadow-inner transition focus-within:border-primary/50">
        {!hasContent && !imageLoading && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2 px-4 text-center text-xs text-slate-500">
            <Pen className="h-4 w-4" />
            {mode === "draw" ? t("وقّع هنا بالماوس أو باللمس") : mode === "type" ? t("سيظهر الاسم المكتوب هنا") : t("اختر صورة توقيع واضحة")}
          </div>
        )}
        {imageLoading && <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-xs text-slate-600"><Loader2 className="h-4 w-4 animate-spin" />{t("جارٍ قراءة الصورة...")}</div>}
        <canvas
          ref={canvasRef}
          width={500}
          height={150}
          role="img"
          aria-label={mode === "draw" ? t("منطقة رسم التوقيع. تتوفر أيضاً خيارات الكتابة ورفع صورة.") : t("معاينة التوقيع")}
          className={`block h-[150px] w-full touch-none ${mode === "draw" ? "cursor-crosshair" : "cursor-default"}`}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerEnd}
          onPointerCancel={pointerEnd}
          onLostPointerCapture={pointerEnd}
        />
      </div>

      <div className="flex items-center justify-end gap-2">
        {hasContent && <button type="button" onClick={clear} disabled={busy} className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border bg-card px-3 text-[11px] font-medium text-foreground shadow-soft transition hover:bg-muted disabled:opacity-50"><Trash2 className="h-3 w-3" />{t("مسح")}</button>}
        <button type="button" onClick={() => void save()} disabled={busy || !hasContent || imageLoading} aria-busy={busy} className="inline-flex min-h-9 items-center gap-1 rounded-lg bg-foreground px-3 text-[11px] font-medium text-background shadow-soft transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50">
          {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
          {busy ? t("جارٍ الحفظ…") : t("حفظ التوقيع")}
        </button>
      </div>
      {error && <p role="alert" className="flex items-start gap-2 text-xs text-rose-600 dark:text-rose-400"><AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</p>}
    </div>
  );
}

export function SignatureDisplay({ dataUrl, label }: { dataUrl: string; label?: string | null }) {
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-3 shadow-soft transition hover:shadow-card">
      <div className="mb-1 text-[11px] font-medium text-muted-foreground">{t(label || "توقيع")}</div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={dataUrl} alt={t(label || "توقيع")} className="h-12 object-contain" />
    </div>
  );
}
