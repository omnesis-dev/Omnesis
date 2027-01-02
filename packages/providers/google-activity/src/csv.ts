// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Read comma-separated text into rows of fields: quoted fields, doubled
 * quotes inside them, and line breaks inside quotes.
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (quoted) {
      if (ch !== '"') field += ch;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && field.length === 0) {
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((cells) => cells.some((cell) => cell.trim().length > 0));
}

/** A table read from CSV: its column names, and each row by column name. */
export interface CsvTable {
  /** Column names, lower-cased and trimmed, in file order. */
  columns: string[];
  /** One row: the value under a column name, `""` when the row has none. */
  rows: Array<(column: string) => string>;
}

/** How many rows may come before the one that names the columns. */
const MAX_PREAMBLE_ROWS = 10;

/**
 * Read CSV text with a row that names its columns. That is the first row, or
 * the first near the top to hold one of `known`, since a file can open with a
 * description. Columns are looked up by name without regard to case, because
 * Google's exports are not consistent about it.
 */
export function readCsvTable(text: string, known: readonly string[]): CsvTable {
  const rows = parseCsv(text);
  const named = (cells: readonly string[]): string[] =>
    cells.map((name) => name.trim().toLowerCase());
  const found = rows
    .slice(0, MAX_PREAMBLE_ROWS)
    .findIndex((cells) => named(cells).some((name) => known.includes(name)));
  const header = Math.max(found, 0);
  const columns = named(rows[header] ?? []);
  const body = rows.slice(header + 1);
  return {
    columns,
    rows: body.map((cells) => (column: string) => {
      const index = columns.indexOf(column.toLowerCase());
      return index >= 0 ? (cells[index] ?? "").trim() : "";
    }),
  };
}
