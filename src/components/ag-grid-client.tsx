"use client";

import { useMemo } from "react";
import { AgGridReact } from "ag-grid-react";
import type { AgGridReactProps } from "ag-grid-react";
import {
  CellStyleModule,
  ClientSideRowModelModule,
  CsvExportModule,
  DateFilterModule,
  ModuleRegistry,
  NumberFilterModule,
  PaginationModule,
  QuickFilterModule,
  RowAutoHeightModule,
  RowSelectionModule,
  TextFilterModule,
  colorSchemeDark,
  themeQuartz,
} from "ag-grid-community";

// Register only the community features used by DataGrid and its column types.
ModuleRegistry.registerModules([
  CellStyleModule,
  ClientSideRowModelModule,
  CsvExportModule,
  DateFilterModule,
  NumberFilterModule,
  PaginationModule,
  QuickFilterModule,
  RowAutoHeightModule,
  RowSelectionModule,
  TextFilterModule,
]);

interface AgGridClientProps extends AgGridReactProps {
  dark?: boolean;
}

export default function AgGridClient({ dark, ...props }: AgGridClientProps) {
  const theme = useMemo(
    () => (dark ? themeQuartz.withPart(colorSchemeDark) : themeQuartz),
    [dark],
  );
  return <AgGridReact theme={theme} {...props} />;
}
