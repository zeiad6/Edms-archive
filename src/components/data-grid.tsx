"use client";
import { t } from "@/lib/i18n";
import { useLang } from "@/components/lang-provider";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { ColDef, GridApi, GridReadyEvent, SelectionChangedEvent } from "ag-grid-community";
import { Search, Download, Table2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { formatNumber } from "@/lib/format";

const AgGrid = dynamic(() => import("./ag-grid-client"), { ssr: false });

const DEFAULT_COL_DEF: ColDef = {
  sortable: true,
  filter: true,
  resizable: true,
  flex: 1,
  minWidth: 120,
  wrapText: true,
  autoHeight: true,
  cellStyle: {
    display: "flex",
    alignItems: "center",
    lineHeight: "1.4",
  },
};

const defaultGetRowId = (params: { data: any }) => String(params.data.id);

export interface DataGridProps {
  rows: any[];
  columnDefs: ColDef[];
  defaultColDef?: ColDef;
  getRowId?: (params: { data: any }) => string;
  exportName?: string;
  height?: number | string;
  quickFilterPlaceholder?: string;
  rowSelection?: "multiple";
  onSelectionChanged?: (selectedRows: any[]) => void;
}

function GridLoading() {
  return (
    <div role="status" className="absolute inset-0 z-10 flex items-center justify-center bg-card/85 text-sm text-muted-foreground">
      <Loader2 className="me-2 h-5 w-5 animate-spin" aria-hidden />
      {t("جارٍ تحميل الجدول...")}
    </div>
  );
}

export function DataGrid({
  rows,
  columnDefs,
  defaultColDef,
  getRowId,
  exportName = "export",
  height = 560,
  quickFilterPlaceholder = "بحث سريع في كل الأعمدة...",
  rowSelection,
  onSelectionChanged,
}: DataGridProps) {
  const { lang } = useLang();
  const quickFilterId = useId();
  const [mounted, setMounted] = useState(false);
  const [gridReady, setGridReady] = useState(false);
  const [quickFilter, setQuickFilter] = useState("");
  const [dark, setDark] = useState(false);
  const apiRef = useRef<GridApi | null>(null);

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const element = document.documentElement;
    const update = () => setDark(element.classList.contains("dark"));
    update();
    const observer = new MutationObserver(update);
    observer.observe(element, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  const onReady = useCallback((event: GridReadyEvent) => {
    apiRef.current = event.api;
    setGridReady(true);
  }, []);

  const handleSelectionChanged = useCallback((event: SelectionChangedEvent) => {
    if (!onSelectionChanged) return;
    const selectedRows: any[] = [];
    event.api.forEachNodeAfterFilterAndSort((node) => {
      if (node.isSelected()) selectedRows.push(node.data);
    });
    onSelectionChanged(selectedRows);
  }, [onSelectionChanged]);

  // A quick-filter change must not leave hidden rows selected for bulk actions.
  useEffect(() => {
    const api = apiRef.current;
    if (!gridReady || !api || !onSelectionChanged) return;
    const visibleIds = new Set<string>();
    api.forEachNodeAfterFilterAndSort((node) => {
      if (node.id) visibleIds.add(node.id);
    });
    api.forEachNode((node) => {
      if (node.isSelected() && (!node.id || !visibleIds.has(node.id))) node.setSelected(false);
    });
  }, [quickFilter, gridReady, onSelectionChanged]);

  const onExport = useCallback(() => {
    const api = apiRef.current;
    if (!gridReady || !api) {
      toast.error(t("جارٍ تحميل الجدول..."));
      return;
    }
    try {
      const count = api.getDisplayedRowCount();
      if (count === 0) {
        toast.error(t("لا توجد بيانات للتصدير"));
        return;
      }
      api.exportDataAsCsv({ fileName: `${exportName}.csv`, allColumns: true });
      toast.success(t("تم تصدير {n} سجل إلى {f}.csv", { n: formatNumber(count, lang), f: exportName }));
    } catch {
      toast.error(t("فشل تصدير CSV"));
    }
  }, [exportName, gridReady, lang]);

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-card ring-1 ring-inset ring-black/[0.03] dark:ring-white/[0.04] sm:rounded-3xl">
      <div className="flex flex-wrap items-center gap-3 border-b border-border bg-gradient-to-b from-card to-muted/30 px-4 py-3.5 sm:px-5">
        <div className="relative min-w-[220px] flex-1">
          <label htmlFor={quickFilterId} className="sr-only">{t(quickFilterPlaceholder)}</label>
          <Search className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input
            id={quickFilterId}
            type="search"
            value={quickFilter}
            onChange={(event) => setQuickFilter(event.target.value)}
            placeholder={t(quickFilterPlaceholder)}
            className="h-10 w-full rounded-xl border border-border bg-card ps-10 pe-3 text-sm text-foreground shadow-sm outline-none transition-all duration-150 hover:border-primary/30 focus:border-primary/50 focus:ring-2 focus:ring-primary/20"
          />
        </div>
        <div className="flex items-center gap-2">
          <span className="tnum inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary/10 px-3 py-1.5 text-xs font-bold text-primary ring-1 ring-inset ring-primary/20">
            <Table2 className="h-3.5 w-3.5" aria-hidden />
            {t("{n} سجل", { n: formatNumber(rows.length, lang) })}
          </span>
          <button
            type="button"
            onClick={onExport}
            disabled={!mounted || !gridReady}
            title={!gridReady ? t("جارٍ تحميل الجدول...") : t("تصدير CSV")}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-semibold text-foreground shadow-sm transition-all duration-150 hover:bg-muted hover:shadow hover:border-primary/25 active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" aria-hidden />{t("تصدير CSV")}
          </button>
        </div>
      </div>

      <div
        style={{ height, minHeight: 320, width: "100%" }}
        dir={lang === "ar" ? "rtl" : "ltr"}
        aria-busy={!gridReady}
        className="relative w-full"
      >
        {mounted ? (
          <>
            {!gridReady && <GridLoading />}
            <AgGrid
              dark={dark}
              rowData={rows}
              columnDefs={columnDefs}
              defaultColDef={defaultColDef ?? DEFAULT_COL_DEF}
              getRowId={getRowId ?? defaultGetRowId}
              enableRtl={lang === "ar"}
              rowSelection={rowSelection}
              quickFilterText={quickFilter}
              animateRows
              pagination
              paginationPageSize={25}
              paginationPageSizeSelector={[15, 25, 50, 100]}
              suppressCellFocus={false}
              rowHeight={52}
              headerHeight={46}
              overlayNoRowsTemplate={`<span style="padding:24px;color:var(--muted-foreground);font-size:13px">${t("لا توجد سجلات مطابقة")}</span>`}
              onGridReady={onReady}
              onSelectionChanged={handleSelectionChanged}
            />
          </>
        ) : (
          <GridLoading />
        )}
      </div>
    </div>
  );
}
