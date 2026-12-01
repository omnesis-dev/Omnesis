// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Waiting for a browser capture's `page_visits` rows.
 *
 * A capture reaches the gateway as two separate pushes: the page's document
 * (`POST /documents`) and its visit (`POST /analytics/ingest`). A test that has
 * seen the document land cannot assume the visit has too. The analytics table
 * is declared by the first ingest that carries its schema, so until the first
 * visit lands the query fails with DuckDB's missing-table error; that reads
 * here as "no rows yet".
 */

const MISSING_TABLE =
  "sql queries must be a single statement: catalog error: table with name page_visits does not exist!";

function isMissingPageVisitsTable(error: unknown): boolean {
  if (!(error instanceof Error) || !("status" in error) || error.status !== 400) return false;
  if (!("body" in error) || typeof error.body !== "string") return false;
  const body = JSON.parse(error.body) as { code?: string; error?: string };
  return body.code === "BAD_REQUEST" && body.error?.toLowerCase() === MISSING_TABLE;
}

/**
 * Run `sql` against `page_visits` until `ready(rows)` holds, and return those
 * rows. Throws once `timeoutMs` passes without it.
 */
export async function untilPageVisits(
  harness: { gatewayJson<T = unknown>(path: string, init?: RequestInit): Promise<T> },
  sql: string,
  ready: (rows: unknown[][]) => boolean,
  { timeoutMs, intervalMs }: { timeoutMs: number; intervalMs: number },
): Promise<unknown[][]> {
  const deadline = Date.now() + timeoutMs;
  let rows: unknown[][] = [];
  for (;;) {
    try {
      const res = await harness.gatewayJson<{ rows?: unknown[][] }>("/analytics/sql", {
        method: "POST",
        body: JSON.stringify({ sql }),
      });
      rows = res.rows ?? [];
      if (ready(rows)) return rows;
    } catch (error) {
      if (!isMissingPageVisitsTable(error)) throw error;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `page_visits did not reach the expected rows within ${timeoutMs}ms: ${JSON.stringify(rows)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}
