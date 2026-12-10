"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useLang } from "@/components/lang-provider";

interface NotificationActionFormProps {
  action: (formData: FormData) => Promise<void>;
  typeFilter: string;
  label: string;
  pendingLabel: string;
  icon: ReactNode;
  className: string;
  confirmation?: string;
}

/** A scoped server-action form with confirmation, pending and inline failure UI. */
export function NotificationActionForm({
  action,
  typeFilter,
  label,
  pendingLabel,
  icon,
  className,
  confirmation,
}: NotificationActionFormProps) {
  const router = useRouter();
  const { lang } = useLang();
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    if (confirmation && !window.confirm(confirmation)) return;

    const formData = new FormData(event.currentTarget);
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      await action(formData);
      router.refresh();
    } catch {
      setError(lang === "en" ? "The operation failed. Please try again." : "فشلت العملية. حاول مرة أخرى.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <div className="space-y-1.5">
      <form onSubmit={onSubmit} aria-busy={pending}>
        <input type="hidden" name="type" value={typeFilter} />
        <button type="submit" disabled={pending} className={className}>
          {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : icon}
          {pending ? pendingLabel : label}
        </button>
      </form>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}
