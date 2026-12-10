"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { FileText, CheckCircle2, XCircle, Clock, Loader2, MessageSquare, ArrowUpRight } from "lucide-react";
import { Card, Avatar, StatusBadge } from "@/components/ui";
import { formatDate, timeAgo, cn } from "@/lib/format";
import { approveDocument, rejectDocument } from "@/actions/approvals";

export interface ApprovalRow {
  id: number;
  documentId: number;
  assignedToId: number;
  status: string;
  comment: string | null;
  responseNote: string | null;
  createdAt: string | null;
  respondedAt: string | null;
  docTitle: string;
  docNumber: string | null;
  docStatus: string;
  requesterName: string;
  requesterColor: string;
  requesterTitle: string | null;
  assigneeName: string | null;
  assigneeColor: string | null;
}

const STATUS_STYLES: Record<string, { label: string; icon: typeof Clock; classes: string }> = {
  pending: {
    label: "بانتظار الموافقة",
    icon: Clock,
    classes: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  },
  approved: {
    label: "تمت الموافقة",
    icon: CheckCircle2,
    classes: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  },
  rejected: {
    label: "مرفوض",
    icon: XCircle,
    classes: "bg-rose-500/10 text-rose-600 dark:text-rose-400",
  },
};

interface ApprovalCardProps {
  req: ApprovalRow;
  isApprover: boolean;
  canApprove?: boolean;
}

type Decision = "approved" | "rejected";

function ApprovalActions({ requestId }: { requestId: number }) {
  const router = useRouter();
  const { lang } = useLang();
  const submitting = useRef(false);
  const [pending, setPending] = useState<Decision | null>(null);
  const [approveNote, setApproveNote] = useState("");
  const [rejectNote, setRejectNote] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function decide(event: FormEvent<HTMLFormElement>, decision: Decision) {
    event.preventDefault();
    if (submitting.current) return;
    const responseNote = decision === "approved" ? approveNote.trim() : rejectNote.trim();
    if (decision === "rejected" && !responseNote) {
      setError(t("يرجى كتابة سبب الرفض"));
      return;
    }

    const question = decision === "approved"
      ? lang === "en"
        ? "Approve this document? This decision cannot be undone from this screen."
        : "هل تريد اعتماد هذا المستند؟ لا يمكن التراجع عن هذا القرار من هذه الشاشة."
      : lang === "en"
        ? "Reject this document? This decision cannot be undone from this screen."
        : "هل تريد رفض هذا المستند؟ لا يمكن التراجع عن هذا القرار من هذه الشاشة.";
    if (!window.confirm(question)) return;

    submitting.current = true;
    setPending(decision);
    setError(null);
    const formData = new FormData();
    formData.set("requestId", String(requestId));
    formData.set("responseNote", responseNote);
    try {
      const result = decision === "approved"
        ? await approveDocument(formData)
        : await rejectDocument(formData);
      if (result && result.ok === false) throw new Error(result.error);
      router.refresh();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      setError(message && /[\u0600-\u06ff]/.test(message)
        ? t(message)
        : lang === "en"
          ? "The decision could not be saved. Please try again."
          : "تعذّر حفظ القرار. حاول مرة أخرى.");
    } finally {
      submitting.current = false;
      setPending(null);
    }
  }

  const disabled = pending !== null;
  return (
    <div className="flex shrink-0 flex-col gap-2 lg:w-56" aria-busy={disabled}>
      <form onSubmit={(event) => void decide(event, "approved")} className="w-full">
        <input type="hidden" name="requestId" value={requestId} />
        <div className="flex flex-col gap-2">
          <input
            name="responseNote"
            value={approveNote}
            onChange={(event) => setApproveNote(event.target.value)}
            disabled={disabled}
            placeholder={t("ملاحظة (اختياري)...")}
            className="w-full rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-foreground shadow-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={disabled}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3 py-2.5 text-xs font-semibold text-white shadow-md shadow-emerald-600/25 transition hover:bg-emerald-700 active:scale-[0.98] disabled:cursor-wait disabled:opacity-60"
          >
            {pending === "approved" ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
            {pending === "approved"
              ? lang === "en" ? "Approving…" : "جارٍ الاعتماد…"
              : t("اعتماد")}
          </button>
        </div>
      </form>
      <form onSubmit={(event) => void decide(event, "rejected")} className="w-full">
        <input type="hidden" name="requestId" value={requestId} />
        <div className="flex flex-col gap-2">
          <input
            name="responseNote"
            value={rejectNote}
            onChange={(event) => setRejectNote(event.target.value)}
            disabled={disabled}
            placeholder={t("سبب الرفض...")}
            required
            className="w-full rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs text-foreground shadow-sm placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={disabled}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-rose-200 bg-card px-3 py-2.5 text-xs font-semibold text-rose-600 shadow-sm transition hover:bg-rose-50 hover:shadow-md disabled:cursor-wait disabled:opacity-60 dark:border-rose-900 dark:hover:bg-rose-950/30"
          >
            {pending === "rejected" ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />}
            {pending === "rejected"
              ? lang === "en" ? "Rejecting…" : "جارٍ الرفض…"
              : t("رفض")}
          </button>
        </div>
      </form>
      {error && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger">{error}</p>}
    </div>
  );
}

/** Single approval request card: metadata + approve/reject actions. */
export function ApprovalCard({ req, isApprover, canApprove }: ApprovalCardProps) {
  useLang(); // re-render on language toggle
  const st = STATUS_STYLES[req.status] ?? STATUS_STYLES.pending;
  const StatusIcon = st.icon;

  return (
    <Card interactive className="relative overflow-hidden transition">
      <span aria-hidden className="pointer-events-none absolute inset-y-0 start-0 w-1 bg-gradient-to-b from-primary/60 via-primary/20 to-transparent opacity-0 transition-opacity" />
      <div className="flex flex-col gap-4 p-5 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 flex-1 space-y-3">
          {/* Header */}
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold shadow-sm", st.classes)}>
              <StatusIcon className="h-3.5 w-3.5" />
              {t(st.label)}
            </span>
            <StatusBadge status={req.docStatus} />
          </div>

          {/* Document title */}
          <Link
            href={`/documents/${req.documentId}`}
            className="group inline-flex items-center gap-1.5 text-base font-bold text-foreground hover:text-primary"
          >
            <FileText className="h-4 w-4 shrink-0 text-primary" />
            <span>{req.docTitle}</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 opacity-0 transition group-hover:opacity-100" />
          </Link>
          {req.docNumber && (
            <span className="tnum block text-xs text-muted-foreground">{t("رقم المستند: {n}", { n: req.docNumber })}</span>
          )}

          {/* Requester */}
          <div className="flex items-center gap-2 rounded-xl bg-muted/60 px-3.5 py-2.5 ring-1 ring-inset ring-border/40">
            <Avatar name={req.requesterName} color={req.requesterColor} size="sm" />
            <span className="text-sm">
              <span className="font-medium text-foreground">{req.requesterName}</span>
              {req.requesterTitle && (
                <span className="ms-1 text-xs text-muted-foreground">· {req.requesterTitle}</span>
              )}
            </span>
          </div>

          {/* Assignee */}
          {req.assigneeName && (
            <div className="flex items-center gap-2 rounded-xl bg-muted/60 px-3.5 py-2.5 ring-1 ring-inset ring-border/40">
              <Avatar name={req.assigneeName} color={req.assigneeColor ?? "#64748b"} size="sm" />
              <span className="text-sm">
                <span className="font-medium text-foreground">{req.assigneeName}</span>
                <span className="ms-1 text-xs text-muted-foreground">{t("· المُسنَد إليه")}</span>
              </span>
            </div>
          )}

          {/* Comment */}
          {req.comment && (
            <div className="flex items-start gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3 shadow-sm">
              <MessageSquare className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <p className="text-sm leading-relaxed text-muted-foreground">{req.comment}</p>
            </div>
          )}

          {/* Response note */}
          {req.responseNote && (
            <div className={cn(
              "flex items-start gap-2.5 rounded-xl border px-3.5 py-3 shadow-sm",
              req.status === "approved"
                ? "border-emerald-200 bg-emerald-50 dark:border-emerald-900 dark:bg-emerald-950/30"
                : "border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30",
            )}>
              <MessageSquare className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <p className="text-xs font-semibold text-foreground">
                  {req.status === "approved" ? t("رد الموافقة") : t("سبب الرفض")}
                </p>
                <p className="text-sm leading-relaxed text-muted-foreground">{req.responseNote}</p>
              </div>
            </div>
          )}

          {/* Timestamps — approvals timeline meta */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-medium"><Clock className="h-3 w-3" />{req.createdAt ? t("أُرسل: {x}", { x: timeAgo(req.createdAt) }) : t("أُرسل: —")}</span>
            {req.respondedAt && <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 font-medium">{t("استُجيب: {d}", { d: formatDate(req.respondedAt) })}</span>}
          </div>
        </div>

        {/* Actions */}
        {canApprove && <ApprovalActions requestId={req.id} />}
      </div>
    </Card>
  );
}