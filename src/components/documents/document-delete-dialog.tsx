"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { deleteDocument } from "@/actions/documents";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function DocumentDeleteDialog({ id, title }: { id: number; title: string }) {
  const { lang } = useLang();
  const text = (arabic: string, english: string) => lang === "en" ? english : arabic;
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doDelete() {
    setBusy(true);
    try {
      const result = await deleteDocument(id);
      if (result?.ok === false) throw new Error(result.error);
      toast.success(text("تم نقل المستند إلى السلة", "Document moved to trash"));
      router.push("/documents");
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? t(e.message) : t("تعذّر الحذف"));
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        variant="outline"
        className="border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-400 dark:hover:bg-rose-500/10"
        onClick={() => setOpen(true)}
      >
        <Trash2 className="h-4 w-4" />{text("نقل إلى السلة", "Move to trash")}</Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{text("تأكيد نقل المستند إلى السلة", "Move document to trash?")}</DialogTitle>
            <DialogDescription>
              {text(
                `سيُنقل “${title}” إلى سلة المحذوفات. يمكنك استعادته لاحقاً ما لم يُحذف نهائياً من السلة.`,
                `“${title}” will be moved to trash. You can restore it unless it is permanently purged.`,
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="destructive" onClick={doDelete} disabled={busy}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {text("نعم، انقل إلى السلة", "Yes, move to trash")}
            </Button>
            <DialogClose asChild>
              <Button variant="outline">{t("إلغاء")}</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
