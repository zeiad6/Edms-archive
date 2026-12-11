"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useRef, useState, useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { AlertCircle, Sparkles, Check, Loader2, RefreshCw } from "lucide-react";
import { DropZone } from "@/components/upload-zone/drop-zone";
import { FileList } from "@/components/upload-zone/file-list";
import { TagSelector } from "@/components/upload-zone/tag-selector";
import { MetadataPanel } from "@/components/upload-zone/metadata-panel";
import { TemplatePicker, applyTemplateToForm } from "@/components/upload-zone/template-picker";
import { isAbortError, pollDocumentOcr } from "@/components/upload-zone/ocr-polling";
import type { FileItem } from "@/components/upload-zone/types";

interface Option {
  id: number;
  name: string;
}
interface TagOption {
  id: number;
  name: string;
  color: string;
}

interface SuggestedMetadata {
  title?: string;
  docNumber?: string;
  docDate?: string;
  docType?: string;
  keywords?: string;
  description?: string;
}

type SuggestionSource = "filename" | "document-text" | "ocr";
interface SuggestionState {
  fileId: string;
  fileName: string;
  values: SuggestedMetadata;
  source: SuggestionSource;
  ocrStatus: "idle" | "loading" | "ready" | "empty" | "error";
  documentId?: string;
  error?: string;
}

let nextFileId = 0;
function fileItemId() {
  nextFileId += 1;
  return `upload_${nextFileId}_${Date.now()}`;
}

/** Extract filename heuristics, optionally enriched with supplied document text. */
export function extractSuggestedMetadata(fileName: string, ocrText: string = ""): SuggestedMetadata {
  const cleanBase = fileName.replace(/\.[^.]+$/, "").trim();
  const combined = `${cleanBase}\n${ocrText}`;
  const out: SuggestedMetadata = {};

  const refMatch = /(?:[أ-يA-Za-z]{1,4}[-/]\s*[0-9٠-٩]{2,4}(?:[-/][0-9٠-٩]{1,6})?)/.exec(combined);
  if (refMatch) out.docNumber = refMatch[0].trim();

  const dateMatch = /\b(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/.exec(combined);
  if (dateMatch) out.docDate = dateMatch[0];

  const knownTypes: Array<[RegExp, string]> = [
    [/قرار/i, "قرار إداري"],
    [/فاتور[ةه]|invoice/i, "فاتورة"],
    [/عقد|اتفاقي[ةه]|contract/i, "عقد"],
    [/محضر/i, "محضر اجتماع"],
    [/تقرير|report/i, "تقرير"],
    [/خطاب|تعميم|مراسل[ةه]/i, "مراسلة رسمية"],
  ];
  for (const [re, label] of knownTypes) {
    if (re.test(combined)) {
      out.docType = label;
      break;
    }
  }

  const words = combined
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .map((word) => word.trim())
    .filter((word) => word.length >= 4);
  const uniqueWords = Array.from(new Set(words)).slice(0, 6);
  if (uniqueWords.length > 0) out.keywords = uniqueWords.join("، ");
  if (ocrText.trim()) out.description = ocrText.trim().slice(0, 220);
  if (cleanBase) out.title = cleanBase;
  return out;
}

export function UploadForm({
  departments,
  folders,
  tags,
  docTypes,
}: {
  departments: Option[];
  folders: Option[];
  tags: TagOption[];
  docTypes: string[];
}) {
  useLang();
  const router = useRouter();
  const [files, setFiles] = useState<FileItem[]>([]);
  const filesRef = useRef<FileItem[]>([]);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [selectedTags, setSelectedTags] = useState<number[]>([]);
  const [metadataResetKey, setMetadataResetKey] = useState(0);
  const [err, setErr] = useState("");
  const [suggestion, setSuggestion] = useState<SuggestionState | null>(null);
  const activeSuggestionFileRef = useRef<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeXhrsRef = useRef<Set<XMLHttpRequest>>(new Set());
  const uploadGenerationRef = useRef(0);
  const ocrGenerationRef = useRef(0);
  const ocrControllerRef = useRef<AbortController | null>(null);

  const updateFiles = useCallback((updater: (previous: FileItem[]) => FileItem[]) => {
    setFiles((previous) => {
      const next = updater(previous);
      filesRef.current = next;
      return next;
    });
  }, []);

  const cancelOcr = useCallback(() => {
    ocrGenerationRef.current += 1;
    ocrControllerRef.current?.abort();
    ocrControllerRef.current = null;
  }, []);

  const startOcrPolling = useCallback((fileId: string, documentId: string) => {
    cancelOcr();
    const generation = ocrGenerationRef.current;
    const controller = new AbortController();
    ocrControllerRef.current = controller;
    const fileName = filesRef.current.find((item) => item.id === fileId)?.file.name;
    if (!fileName) return;

    setSuggestion((previous) =>
      previous?.fileId === fileId
        ? { ...previous, documentId, ocrStatus: "loading", error: undefined }
        : previous,
    );

    void pollDocumentOcr(documentId, { signal: controller.signal })
      .then((result) => {
        if (ocrGenerationRef.current !== generation || controller.signal.aborted) return;
        setSuggestion((previous) => {
          if (previous?.fileId !== fileId) return previous;
          if (result.state === "empty") {
            return { ...previous, ocrStatus: "empty", error: undefined };
          }
          return {
            ...previous,
            values: extractSuggestedMetadata(fileName, result.snippet),
            source: result.confirmedOcr ? "ocr" : "document-text",
            ocrStatus: "ready",
            error: undefined,
          };
        });
      })
      .catch((error: unknown) => {
        if (isAbortError(error) || ocrGenerationRef.current !== generation) return;
        const message = error instanceof Error ? error.message : "تعذر قراءة حالة OCR";
        setSuggestion((previous) =>
          previous?.fileId === fileId
            ? { ...previous, ocrStatus: "error", error: message }
            : previous,
        );
      })
      .finally(() => {
        if (ocrGenerationRef.current === generation) ocrControllerRef.current = null;
      });
  }, [cancelOcr]);

  useEffect(() => {
    const activeXhrs = activeXhrsRef.current;
    return () => {
      uploadGenerationRef.current += 1;
      activeXhrs.forEach((xhr) => xhr.abort());
      activeXhrs.clear();
      ocrGenerationRef.current += 1;
      ocrControllerRef.current?.abort();
      filesRef.current.forEach((item) => {
        if (item.preview) URL.revokeObjectURL(item.preview);
      });
      filesRef.current = [];
    };
  }, []);

  const showFilenameSuggestion = useCallback((item: FileItem) => {
    cancelOcr();
    activeSuggestionFileRef.current = item.id;
    setSuggestion({
      fileId: item.id,
      fileName: item.file.name,
      values: extractSuggestedMetadata(item.file.name),
      source: "filename",
      ocrStatus: "idle",
    });
  }, [cancelOcr]);

  const addFiles = useCallback((list: FileList | null) => {
    if (!list || list.length === 0 || busyRef.current) return;
    setErr("");
    const newItems: FileItem[] = Array.from(list).map((file) => ({
      id: fileItemId(),
      file,
      preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : "",
      progress: 0,
      done: false,
    }));
    updateFiles((previous) => [...previous, ...newItems]);
    if (newItems[0]) showFilenameSuggestion(newItems[0]);
  }, [showFilenameSuggestion, updateFiles]);

  function openFilePicker() {
    if (!inputRef.current || busyRef.current) return;
    inputRef.current.value = "";
    inputRef.current.click();
  }

  function applySuggestedMetadata(values: SuggestedMetadata) {
    const form = formRef.current;
    if (!form) return;
    const setField = (name: string, value?: string) => {
      if (!value) return;
      const element = form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement | null;
      if (element && !element.value.trim()) element.value = value;
    };
    setField("title", values.title);
    setField("docNumber", values.docNumber);
    setField("docDate", values.docDate);
    setField("docType", values.docType);
    setField("keywords", values.keywords);
    setField("description", values.description);
    toast.success(t("تم تطبيق البيانات الوصفية المقترحة"));
  }

  function removeFile(id: string) {
    if (busyRef.current) return;
    const item = filesRef.current.find((candidate) => candidate.id === id);
    if (item?.preview) URL.revokeObjectURL(item.preview);
    const remaining = filesRef.current.filter((candidate) => candidate.id !== id);
    updateFiles(() => remaining);
    if (activeSuggestionFileRef.current === id) {
      if (remaining[0]) showFilenameSuggestion(remaining[0]);
      else {
        cancelOcr();
        activeSuggestionFileRef.current = null;
        setSuggestion(null);
      }
    }
  }

  const clearAll = useCallback(() => {
    uploadGenerationRef.current += 1;
    activeXhrsRef.current.forEach((xhr) => xhr.abort());
    activeXhrsRef.current.clear();
    busyRef.current = false;
    setBusy(false);
    cancelOcr();
    filesRef.current.forEach((item) => {
      if (item.preview) URL.revokeObjectURL(item.preview);
    });
    filesRef.current = [];
    setFiles([]);
    setSelectedTags([]);
    setMetadataResetKey((previous) => previous + 1);
    setSuggestion(null);
    activeSuggestionFileRef.current = null;
    setErr("");
    setDrag(false);
    if (inputRef.current) inputRef.current.value = "";
    formRef.current?.reset();
  }, [cancelOcr]);

  function toggleTag(id: number) {
    setSelectedTags((previous) =>
      previous.includes(id) ? previous.filter((tagId) => tagId !== id) : [...previous, id],
    );
  }

  function uploadSingleWithRealProgress(
    item: FileItem,
    meta: Record<string, string>,
    generation: number,
  ): Promise<string | null> {
    return new Promise((resolve) => {
      const data = new FormData();
      data.set("file", item.file);
      Object.entries(meta).forEach(([key, value]) => {
        if (value) data.set(key, value);
      });

      const xhr = new XMLHttpRequest();
      activeXhrsRef.current.add(xhr);
      const isCurrent = () => uploadGenerationRef.current === generation;
      const setItem = (patch: Partial<FileItem>) => {
        if (!isCurrent()) return;
        updateFiles((previous) => previous.map((candidate) =>
          candidate.id === item.id ? { ...candidate, ...patch } : candidate,
        ));
      };
      const settle = (id: string | null) => {
        activeXhrsRef.current.delete(xhr);
        xhr.upload.onprogress = null;
        resolve(id);
      };

      xhr.upload.onprogress = (event) => {
        if (!event.lengthComputable || !isCurrent()) return;
        const progress = Math.min(99, Math.max(1, Math.round((event.loaded / event.total) * 100)));
        setItem({ progress });
      };
      xhr.onload = () => {
        if (!isCurrent()) {
          settle(null);
          return;
        }
        let response: { id?: number | string; error?: string } = {};
        try {
          response = JSON.parse(xhr.responseText || "{}") as typeof response;
        } catch {
          response = { error: "استجابة الرفع غير صالحة" };
        }
        if (xhr.status >= 200 && xhr.status < 300 && response.id) {
          const id = String(response.id);
          setItem({ progress: 100, done: true, documentId: id, error: undefined });
          settle(id);
        } else {
          const message = t(response.error || "فشل الرفع");
          setItem({ error: message, progress: 0 });
          settle(null);
        }
      };
      xhr.onerror = () => {
        if (isCurrent()) setItem({ error: t("فشل الرفع بسبب الاتصال"), progress: 0 });
        settle(null);
      };
      xhr.ontimeout = () => {
        if (isCurrent()) setItem({ error: t("انتهت مهلة الرفع. حاول مجدداً."), progress: 0 });
        settle(null);
      };
      xhr.onabort = () => settle(null);

      xhr.open("POST", "/api/upload");
      xhr.timeout = 120_000;
      xhr.send(data);
    });
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current) return;
    if (filesRef.current.length === 0) {
      setErr(t("الرجاء اختيار ملف واحد على الأقل"));
      return;
    }
    if (filesRef.current.every((item) => item.done)) {
      clearAll();
      return;
    }

    const form = formRef.current;
    if (!form) return;
    const formData = new FormData(form);
    const meta: Record<string, string> = {};
    formData.forEach((value, key) => {
      if (key !== "file") meta[key] = String(value);
    });
    meta.tags = selectedTags.join(",");

    const generation = ++uploadGenerationRef.current;
    busyRef.current = true;
    setBusy(true);
    setErr("");
    const snapshot = [...filesRef.current];
    let uploaded = snapshot.filter((item) => item.done).length;

    try {
      for (const item of snapshot) {
        if (uploadGenerationRef.current !== generation) return;
        if (item.done) continue;
        const documentId = await uploadSingleWithRealProgress(item, meta, generation);
        if (uploadGenerationRef.current !== generation) return;
        if (documentId) {
          uploaded += 1;
          if (activeSuggestionFileRef.current === item.id) startOcrPolling(item.id, documentId);
        }
      }

      if (uploaded === snapshot.length) {
        setErr("");
        toast.success(t("تم رفع الملفات بنجاح. يمكنك مراجعة الاقتراحات أو بدء رفع جديد."));
        router.refresh();
      } else if (uploaded > 0) {
        const message = t("تم رفع {u} من {f} ملف. بعض الملفات فشلت.", { u: uploaded, f: snapshot.length });
        setErr(message);
        toast.error(message);
      } else {
        const message = t("فشل رفع جميع الملفات. تحقق من الاتصال وحاول مجدداً.");
        setErr(message);
        toast.error(message);
      }
    } finally {
      if (uploadGenerationRef.current === generation) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  }

  const doneCount = files.filter((item) => item.done).length;
  const allDone = files.length > 0 && doneCount === files.length;
  const hasSuggestion = suggestion && Object.values(suggestion.values).some(Boolean);
  const suggestionLabel = suggestion?.ocrStatus === "loading"
    ? t("اقتراحات اسم الملف · جارٍ انتظار OCR")
    : suggestion?.source === "ocr"
      ? t("اقتراحات من اسم الملف ونص OCR")
      : suggestion?.source === "document-text"
        ? t("اقتراحات من اسم الملف والنص المتوفر في المستند")
        : t("اقتراحات مستخلصة من اسم الملف");

  return (
    <form ref={formRef} onSubmit={onSubmit} className="grid gap-6 lg:grid-cols-5" aria-busy={busy}>
      <div className="space-y-3 lg:col-span-2">
        <input
          ref={inputRef}
          type="file"
          className="hidden"
          multiple
          aria-label={t("اختيار ملفات للرفع")}
          accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.rtf"
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = "";
          }}
        />

        {files.length === 0 ? (
          <DropZone inputRef={inputRef} drag={drag} onDrag={setDrag} onFilesAdded={addFiles} />
        ) : (
          <FileList
            files={files}
            busy={busy}
            doneCount={doneCount}
            onAdd={openFilePicker}
            onClear={clearAll}
            onRemove={removeFile}
          />
        )}

        {suggestion && hasSuggestion && (
          <section className="animate-fadein rounded-2xl border border-indigo-500/25 bg-indigo-500/5 p-3.5 text-xs" aria-label={suggestionLabel}>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-bold text-primary">
                {suggestion.ocrStatus === "loading" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                {suggestionLabel}
              </span>
              <button
                type="button"
                onClick={() => applySuggestedMetadata(suggestion.values)}
                className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground shadow-xs transition hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Check className="h-3 w-3" />
                {t("تعبئة الحقول الفارغة")}
              </button>
            </div>
            <div className="space-y-1 text-[11px] text-muted-foreground">
              {suggestion.values.docType && <div><span className="font-semibold text-foreground">{t("النوع المقترح:")}</span> {suggestion.values.docType}</div>}
              {suggestion.values.docNumber && <div><span className="font-semibold text-foreground">{t("الرقم المرجعي:")}</span> {suggestion.values.docNumber}</div>}
              {suggestion.values.keywords && <div><span className="font-semibold text-foreground">{t("كلمات مفتاحية:")}</span> {suggestion.values.keywords}</div>}
            </div>
            {suggestion.ocrStatus === "empty" && (
              <p role="status" className="mt-2 text-[11px] text-muted-foreground">{t("اكتملت المعالجة ولم يُعثر على نص قابل للاستخراج.")}</p>
            )}
            {suggestion.ocrStatus === "error" && (
              <div role="alert" className="mt-2 rounded-lg bg-rose-500/10 p-2 text-[11px] text-rose-700 dark:text-rose-300">
                <p>{suggestion.error}</p>
                {suggestion.documentId && (
                  <button
                    type="button"
                    onClick={() => startOcrPolling(suggestion.fileId, suggestion.documentId!)}
                    className="mt-2 inline-flex min-h-8 items-center gap-1 rounded-lg border border-rose-500/25 px-2 font-semibold hover:bg-rose-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <RefreshCw className="h-3 w-3" />{t("إعادة محاولة قراءة OCR")}
                  </button>
                )}
              </div>
            )}
          </section>
        )}

        <TagSelector tags={tags} selectedTags={selectedTags} onToggle={toggleTag} />

        {err && (
          <div role="alert" className="flex items-center gap-2 rounded-xl bg-rose-500/10 px-4 py-2.5 text-sm text-rose-600 dark:text-rose-400">
            <AlertCircle className="h-4 w-4 shrink-0" /> {err}
          </div>
        )}
      </div>

      <div className="space-y-3 lg:col-span-3">
        <TemplatePicker
          formRef={formRef}
          onApply={(template) => applyTemplateToForm(template, formRef, (currentTitle) =>
            currentTitle.trim() || suggestion?.values.title || "",
          )}
          onTagNames={(names) => {
            const ids = names
              .map((name) => tags.find((tag) => tag.name === name)?.id)
              .filter((id): id is number => typeof id === "number");
            setSelectedTags(ids);
          }}
        />
        <MetadataPanel
          key={metadataResetKey}
          departments={departments}
          folders={folders}
          docTypes={docTypes}
          files={files}
          selectedTags={selectedTags}
          busy={busy}
          doneCount={doneCount}
          allDone={allDone}
          onReset={clearAll}
        />
      </div>
    </form>
  );
}
