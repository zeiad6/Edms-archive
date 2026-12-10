"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Loader2, RotateCcw } from "lucide-react";
import { SearchHero } from "@/components/search/search-hero";
import { SearchResults } from "@/components/search/search-results";
import { SearchEmptyState } from "@/components/search/search-empty-state";
import { DestinationMatchBanner, isDestinationQuery } from "@/components/search/search-destinations";
import { SearchRequestCoordinator } from "@/components/search/search-request";
import type { SearchResult, DeptOption, TagOption } from "@/components/search/search-types";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

interface SearchFailure {
  status?: number;
}

export default function AdvancedSearchPage() {
  const { lang } = useLang();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [operator, setOperator] = useState<"AND" | "OR">("AND");
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [selectedDepts, setSelectedDepts] = useState<number[]>([]);
  const [selectedTags, setSelectedTags] = useState<number[]>([]);
  const [selectedStatuses, setSelectedStatuses] = useState<string[]>([]);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const [showFilters, setShowFilters] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requests = useMemo(() => new SearchRequestCoordinator(), []);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(false);
  const [searched, setSearched] = useState(false);
  const [failure, setFailure] = useState<SearchFailure | null>(null);
  const [page, setPage] = useState(1);

  const [docTypes] = useState([
    "عقد", "فاتورة", "تقرير", "خطاب", "كشف حساب", "شهادة", "مذكرة", "محضر", "صورة ضوئية", "أخرى",
  ]);
  const [statuses] = useState(["active", "pending_review", "archived", "draft"]);
  const [departments, setDepartments] = useState<DeptOption[]>([]);
  const [tags, setTags] = useState<TagOption[]>([]);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState(false);
  const [optionsAttempt, setOptionsAttempt] = useState(0);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if ((event.key === "k" || event.key === "K" || event.key === "/") && (event.metaKey || event.ctrlKey) && !event.repeat) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  useEffect(() => () => requests.invalidate(), [requests]);

  const toggleType = (value: string) =>
    setSelectedTypes((previous) => (previous.includes(value) ? previous.filter((item) => item !== value) : [...previous, value]));
  const toggleDept = (id: number) =>
    setSelectedDepts((previous) => (previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]));
  const toggleTag = (id: number) =>
    setSelectedTags((previous) => (previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]));
  const toggleStatus = (value: string) =>
    setSelectedStatuses((previous) => (previous.includes(value) ? previous.filter((item) => item !== value) : [...previous, value]));

  const doSearch = useCallback(async (pageNumber = 1) => {
    const request = requests.begin();
    setLoading(true);
    setSearched(true);
    setFailure(null);
    setPage(pageNumber);

    try {
      const response = await fetch("/api/search/advanced", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: request.signal,
        body: JSON.stringify({
          query,
          operator,
          docTypes: selectedTypes,
          departments: selectedDepts,
          tagIds: selectedTags,
          statuses: selectedStatuses,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
          page: pageNumber,
          pageSize: 50,
        }),
      });
      if (!response.ok) {
        const error = new Error(`Search request failed: ${response.status}`) as Error & { status?: number };
        error.status = response.status;
        throw error;
      }

      const data = await response.json();
      if (!requests.isCurrent(request.id) || request.signal.aborted) return;
      if (
        !Array.isArray(data?.results) ||
        typeof data.total !== "number" ||
        !Number.isFinite(data.total) ||
        typeof data.totalPages !== "number" ||
        !Number.isFinite(data.totalPages)
      ) {
        throw new Error("Invalid search response");
      }

      setResults(data.results as SearchResult[]);
      setTotal(Math.max(0, data.total));
      setTotalPages(Math.max(0, data.totalPages));
    } catch (error) {
      if (!requests.isCurrent(request.id) || request.signal.aborted) return;
      setResults([]);
      setTotal(0);
      setTotalPages(0);
      setFailure({ status: (error as Error & { status?: number }).status });
    } finally {
      if (requests.isCurrent(request.id)) {
        requests.finish(request.id);
        setLoading(false);
      }
    }
  }, [query, operator, selectedTypes, selectedDepts, selectedTags, selectedStatuses, dateFrom, dateTo, requests]);

  useEffect(() => {
    if (!searched) return;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    requests.invalidate();
    setLoading(true);
    setFailure(null);
    debounceRef.current = setTimeout(() => void doSearch(1), 600);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
    // The criteria intentionally own this effect; doSearch captures the same values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, operator, selectedTypes, selectedDepts, selectedTags, selectedStatuses, dateFrom, dateTo]);

  useEffect(() => {
    const controller = new AbortController();
    setOptionsLoading(true);
    setOptionsError(false);

    fetch("/api/search/options", { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error(`Options request failed: ${response.status}`);
        return response.json();
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(data?.departments) || !Array.isArray(data?.tags)) {
          throw new Error("Invalid options response");
        }
        setDepartments(data.departments.filter((item: unknown): item is DeptOption => {
          if (!item || typeof item !== "object") return false;
          const option = item as Partial<DeptOption>;
          return typeof option.id === "number" && typeof option.name === "string";
        }));
        setTags(data.tags.filter((item: unknown): item is TagOption => {
          if (!item || typeof item !== "object") return false;
          const option = item as Partial<TagOption>;
          return typeof option.id === "number" && typeof option.name === "string" && typeof option.color === "string";
        }));
        setOptionsLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setDepartments([]);
        setTags([]);
        setOptionsError(true);
        setOptionsLoading(false);
      });

    return () => controller.abort();
  }, [optionsAttempt]);

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    void doSearch(1);
  }

  const hasFilters = Boolean(
    selectedTypes.length > 0 ||
      selectedDepts.length > 0 ||
      selectedTags.length > 0 ||
      selectedStatuses.length > 0 ||
      dateFrom ||
      dateTo,
  );

  function clearAll() {
    requests.invalidate();
    if (debounceRef.current) clearTimeout(debounceRef.current);
    setQuery("");
    setOperator("AND");
    setSelectedTypes([]);
    setSelectedDepts([]);
    setSelectedTags([]);
    setSelectedStatuses([]);
    setDateFrom("");
    setDateTo("");
    setResults([]);
    setTotal(0);
    setTotalPages(0);
    setPage(1);
    setFailure(null);
    setLoading(false);
    setSearched(false);
  }

  const navigate = useCallback((path: string) => router.push(path), [router]);
  const permissionDenied = failure?.status === 401 || failure?.status === 403;

  return (
    <div className="animate-fadein page-stack">
      <SearchHero
        query={query}
        onQueryChange={setQuery}
        operator={operator}
        onOperatorChange={setOperator}
        loading={loading}
        onSubmit={handleSubmit}
        searchRef={searchRef}
        showFilters={showFilters}
        onToggleFilters={() => setShowFilters((shown) => !shown)}
        hasFilters={hasFilters}
        onNavigate={navigate}
        docTypes={docTypes}
        departments={departments}
        tags={tags}
        statuses={statuses}
        selectedTypes={selectedTypes}
        selectedDepts={selectedDepts}
        selectedTags={selectedTags}
        selectedStatuses={selectedStatuses}
        dateFrom={dateFrom}
        dateTo={dateTo}
        onToggleType={toggleType}
        onToggleDept={toggleDept}
        onToggleTag={toggleTag}
        onToggleStatus={toggleStatus}
        onDateFromChange={setDateFrom}
        onDateToChange={setDateTo}
        onClearAll={clearAll}
        optionsLoading={optionsLoading}
        optionsError={optionsError}
        onRetryOptions={() => setOptionsAttempt((attempt) => attempt + 1)}
      />

      {!loading && query.trim().length >= 2 && isDestinationQuery(query) && (
        <DestinationMatchBanner query={query} onNavigate={navigate} />
      )}

      {loading && (
        <div role="status" aria-live="polite" className="flex flex-col items-center justify-center gap-4 rounded-3xl border border-border bg-card px-6 py-20 text-sm text-muted-foreground shadow-card">
          <Loader2 className="h-10 w-10 animate-spin text-primary" aria-hidden />
          <span>{t("جارٍ التحميل...")}</span>
          <div className="skeleton-shimmer h-2 w-48 rounded-full" aria-hidden />
        </div>
      )}

      {!loading && failure && (
        <section role="alert" className="flex flex-col items-center rounded-3xl border border-danger/20 bg-card px-6 py-16 text-center shadow-card">
          <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-danger/10 text-danger">
            <AlertCircle className="h-6 w-6" aria-hidden />
          </span>
          <h2 className="text-base font-bold text-foreground">
            {permissionDenied ? t("لا تملك صلاحية الوصول") : t("تعذّر إجراء البحث")}
          </h2>
          <p className="mt-2 max-w-md text-sm leading-6 text-muted-foreground">
            {permissionDenied
              ? (lang === "en" ? "Your session or permissions do not allow this search. Sign in again or contact an administrator." : "لا تسمح الجلسة أو الصلاحيات الحالية بإجراء هذا البحث. سجّل الدخول مجدداً أو تواصل مع المسؤول.")
              : t("حدث خطأ أثناء محاولة البحث. يرجى المحاولة مرة أخرى.")}
          </p>
          <button
            type="button"
            onClick={() => void doSearch(page)}
            className="mt-5 inline-flex h-10 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground shadow-sm transition hover:bg-primary/90"
          >
            <RotateCcw className="h-4 w-4" aria-hidden />
            {t("إعادة المحاولة")}
          </button>
        </section>
      )}

      {!loading && !failure && searched && (
        <SearchResults
          results={results}
          total={total}
          page={page}
          totalPages={totalPages}
          query={query}
          onPageChange={(nextPage) => void doSearch(nextPage)}
        />
      )}

      {!loading && !searched && <SearchEmptyState onNavigate={navigate} />}
    </div>
  );
}
