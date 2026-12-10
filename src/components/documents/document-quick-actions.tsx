"use client";

import { useEffect, useState } from "react";
import { Copy, Check, QrCode, Printer, Share2, Hash, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";
import { formatDate, formatNumber } from "@/lib/format";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface DocumentQuickActionsProps {
  id: number;
  title: string;
  docNumber: string | null;
  docDate: string | null;
  deptName: string | null;
  docType: string | null;
  status: string;
  version: number;
  uploaderName: string | null;
}

interface QrPath {
  d: string;
  size: number;
}

function QrVector({ text }: { text: string }) {
  const { lang } = useLang();
  const [path, setPath] = useState<QrPath | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);

    import("@zxing/library")
      .then(({ BarcodeFormat, EncodeHintType, QRCodeWriter }) => {
        if (cancelled) return;
        const hints = new Map([[EncodeHintType.MARGIN, 1]]);
        const matrix = new QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, hints);
        let d = "";
        for (let y = 0; y < matrix.getHeight(); y++) {
          for (let x = 0; x < matrix.getWidth(); x++) {
            if (matrix.get(x, y)) d += `M${x},${y}h1v1h-1z`;
          }
        }
        setPath({ d, size: matrix.getWidth() });
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setFailed(true);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [text]);

  const label = lang === "en" ? "QR code containing the document URL" : "رمز QR يحتوي على رابط المستند";
  if (loading) {
    return (
      <div role="status" className="flex h-44 w-44 items-center justify-center rounded-xl bg-muted text-xs text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
        <span className="sr-only">{t("جارٍ التحميل...")}</span>
      </div>
    );
  }
  if (failed || !path?.d) {
    return (
      <div role="alert" className="flex h-44 w-44 items-center justify-center rounded-xl bg-muted p-4 text-center text-xs text-danger">
        {lang === "en" ? "Could not create the QR code. Copy the document link instead." : "تعذّر إنشاء رمز QR. انسخ رابط المستند بدلاً منه."}
      </div>
    );
  }

  return (
    <svg
      viewBox={`0 0 ${path.size} ${path.size}`}
      className="h-44 w-44 rounded-xl bg-white p-2 shadow-sm ring-1 ring-border"
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
    >
      <path d={path.d} fill="#0f172a" />
    </svg>
  );
}

export function DocumentQuickActions({
  id,
  title,
  docNumber,
  docDate,
  deptName,
  version,
}: DocumentQuickActionsProps) {
  const { lang } = useLang();
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedNumber, setCopiedNumber] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);
  const documentUrl = typeof window !== "undefined" ? `${window.location.origin}/documents/${id}` : `/documents/${id}`;
  const qrActionLabel = lang === "en" ? "Document link QR" : "رمز رابط المستند";
  const labels = lang === "en" ? {
    copied: "Copied",
    copyLink: "Copy link",
    copyNumber: "Copy number",
    linkCopied: "Document link copied to clipboard",
    linkCopyFailed: "Could not copy the link",
    numberCopyFailed: "Could not copy the number",
  } : {
    copied: "تم النسخ",
    copyLink: "نسخ الرابط",
    copyNumber: "نسخ الرقم",
    linkCopied: "تم نسخ رابط المستند إلى الحافظة",
    linkCopyFailed: "تعذّر نسخ الرابط",
    numberCopyFailed: "تعذّر نسخ الرقم",
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(documentUrl);
      setCopiedLink(true);
      toast.success(labels.linkCopied);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      toast.error(labels.linkCopyFailed);
    }
  };

  const handleCopyNumber = async () => {
    if (!docNumber) return;
    try {
      await navigator.clipboard.writeText(docNumber);
      setCopiedNumber(true);
      toast.success(lang === "en" ? `Reference number copied: ${docNumber}` : `تم نسخ الرقم المرجعي: ${docNumber}`);
      setTimeout(() => setCopiedNumber(false), 2000);
    } catch {
      toast.error(labels.numberCopyFailed);
    }
  };

  return (
    <div className="rounded-2xl border border-border bg-card p-4 shadow-card">
      <div className="mb-3 flex items-center justify-between gap-2 border-b border-border/70 pb-2.5">
        <h4 className="flex items-center gap-2 text-xs font-bold text-foreground">
          <span className="icon-tile h-6 w-6 bg-primary/10 text-primary [&_svg]:h-3.5 [&_svg]:w-3.5">
            <Share2 className="h-3.5 w-3.5" aria-hidden />
          </span>
          {lang === "en" ? "Quick actions & sharing" : "إجراءات سريعة ومشاركة"}
        </h4>
        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
          v{formatNumber(version, lang)}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-2">
        <button type="button" onClick={handleCopyLink} className="flex items-center justify-center gap-1.5 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-semibold text-foreground transition-all duration-150 hover:bg-muted hover:text-primary active:scale-[0.98]">
          {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
          <span>{copiedLink ? labels.copied : labels.copyLink}</span>
        </button>

        {docNumber && (
          <button type="button" onClick={handleCopyNumber} className="flex items-center justify-center gap-1.5 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-semibold text-foreground transition-all duration-150 hover:bg-muted hover:text-primary active:scale-[0.98]">
            {copiedNumber ? <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden /> : <Hash className="h-3.5 w-3.5" aria-hidden />}
            <span>{copiedNumber ? labels.copied : labels.copyNumber}</span>
          </button>
        )}

        <button type="button" onClick={() => setShowQrModal(true)} className="flex items-center justify-center gap-1.5 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-semibold text-foreground transition-all duration-150 hover:bg-muted hover:text-primary active:scale-[0.98]">
          <QrCode className="h-3.5 w-3.5" aria-hidden />
          <span>{qrActionLabel}</span>
        </button>

        <button type="button" onClick={() => window.print()} className="flex items-center justify-center gap-1.5 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs font-semibold text-foreground transition-all duration-150 hover:bg-muted hover:text-primary active:scale-[0.98]">
          <Printer className="h-3.5 w-3.5" aria-hidden />
          <span>{lang === "en" ? "Print card" : "طباعة بطاقة"}</span>
        </button>
      </div>

      <Dialog open={showQrModal} onOpenChange={setShowQrModal}>
        <DialogContent>
          <DialogHeader className="text-center">
            <span className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <QrCode className="h-6 w-6" aria-hidden />
            </span>
            <DialogTitle className="text-base">{lang === "en" ? "Document link QR code" : "رمز QR لرابط المستند"}</DialogTitle>
            <DialogDescription className="truncate">{title}</DialogDescription>
          </DialogHeader>

          <div className="flex justify-center"><QrVector text={documentUrl} /></div>
          <p className="rounded-xl bg-muted/50 px-3 py-2 text-center text-xs leading-5 text-muted-foreground">
            {lang === "en"
              ? "Scanning opens the document URL. The QR code does not prove authenticity, integrity, or approval."
              : "يفتح المسح رابط المستند. لا يثبت رمز QR صحة المستند أو سلامته أو اعتماده."}
          </p>

          <dl className="space-y-1.5 rounded-xl bg-muted/40 p-3 text-xs">
            {docNumber && (
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("الرقم المرجعي")}:</dt>
                <dd className="font-mono font-semibold text-foreground">{docNumber}</dd>
              </div>
            )}
            {deptName && (
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("القسم")}:</dt>
                <dd className="font-semibold text-foreground">{deptName}</dd>
              </div>
            )}
            {docDate && (
              <div className="flex justify-between gap-3">
                <dt className="text-muted-foreground">{t("تاريخ المستند")}:</dt>
                <dd className="font-semibold text-foreground">{formatDate(docDate, lang)}</dd>
              </div>
            )}
          </dl>

          <div className="flex gap-2">
            <button type="button" onClick={handleCopyLink} className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-primary py-2.5 text-xs font-bold text-primary-foreground shadow-md shadow-primary/25 transition hover:bg-primary/90">
              <Copy className="h-3.5 w-3.5" aria-hidden />
              {labels.copyLink}
            </button>
            <button type="button" onClick={() => window.print()} className="flex items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-4 py-2.5 text-xs font-semibold text-foreground transition hover:bg-muted">
              <Printer className="h-3.5 w-3.5" aria-hidden />
              {t("طباعة")}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
