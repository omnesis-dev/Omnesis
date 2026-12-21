// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Data view — the Data tab of the Debug page: a table catalog browser for
// DuckDB (analytics) + SQLite (documents).
//
// Layout:
//   left rail   table list grouped by store, with row counts + ownership
//   right pane  detail for the selected table: header, schema, preview,
//               example queries, ingest sparkline, "Open in SQL" button
//
// The selected table lives in the query string
// (`/portal/debug/data?store=duckdb&table=strava_activities`), so a pick is
// bookmarkable, survives a refresh, and moves with Back / Forward.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useState, useEffect, useMemo } from "preact/hooks";
import { navigate } from "../lib/router.js";
import {
  getSqliteCatalog,
  getSqliteTableInfo,
  getSqliteActivity,
  getAnalyticsCatalog,
  getAnalyticsTableInfo,
  getAnalyticsActivity,
} from "../api.js";
import { DataTable } from "../components/data-table.js";
import {
  SchemaRail,
  SchemaRailGroup,
  SchemaRailItem,
  SchemaRailEmpty,
} from "../components/schema-rail.js";
import { highlightSqlToHtml } from "../lib/sql-editor.js";
import { t, tRich } from "../lib/i18n.js";

function formatCount(n) {
  if (n == null) return "—";
  if (n < 1000) return String(n);
  if (n < 1_000_000) return (n / 1000).toFixed(n < 10_000 ? 1 : 0) + "k";
  return (n / 1_000_000).toFixed(n < 10_000_000 ? 1 : 0) + "M";
}

function formatDate(d) {
  if (!d) return "—";
  return String(d).slice(0, 10);
}

function compareTables(a, b) {
  // Sort by row count desc, then by name
  if (b.recordCount !== a.recordCount) return b.recordCount - a.recordCount;
  return a.tableName.localeCompare(b.tableName);
}

function storePrefix(store) {
  return store === "duckdb" ? "DuckDB" : "SQLite";
}

// --- Sparkline (Phase 4) ---

function Sparkline({ points }) {
  if (!points || points.length === 0) {
    return html`<div class="sparkline-empty">${t("content.data.noActivityData")}</div>`;
  }
  const width = 240;
  const height = 40;
  const max = Math.max(...points.map((p) => p.count), 1);
  const step = points.length > 1 ? width / (points.length - 1) : 0;

  const pathD = points
    .map((p, i) => {
      const x = i * step;
      const y = height - (p.count / max) * (height - 4) - 2;
      return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");

  const total = points.reduce((s, p) => s + p.count, 0);
  const last = points[points.length - 1];
  const peak = points.reduce((m, p) => (p.count > m.count ? p : m), points[0]);

  return html`
    <div class="sparkline">
      <svg aria-hidden="true" width=${width} height=${height} viewBox="0 0 ${width} ${height}">
        <path d=${pathD} fill="none" stroke="var(--accent)" stroke-width="1.5" />
        ${points.map((p, i) => html`
          <circle
            cx=${(i * step).toFixed(1)}
            cy=${(height - (p.count / max) * (height - 4) - 2).toFixed(1)}
            r="2"
            fill="var(--accent)"
          >
            <title>${p.day}: ${p.count}</title>
          </circle>
        `)}
      </svg>
      <div class="sparkline-stats">
        <span>${tRich("content.data.sparklineSummary", { total: html`<strong>${total}</strong>`, days: points.length, dayNoun: t(points.length === 1 ? "content.data.daySingular" : "content.data.dayPlural") })}</span>
        <span>${t("content.data.sparklinePeak", { count: peak.count, day: peak.day })}</span>
        <span>${t("content.data.sparklineLatest", { count: last.count, day: last.day })}</span>
      </div>
    </div>
  `;
}

// --- Table list (left rail) ---

function TableList({ tables, selected, onSelect, loading }) {
  const groups = useMemo(() => {
    const byStore = { duckdb: [], sqlite: [] };
    for (const t of tables) byStore[t.store].push(t);
    byStore.duckdb.sort(compareTables);
    byStore.sqlite.sort(compareTables);
    return byStore;
  }, [tables]);

  if (loading) {
    return html`
      <${SchemaRail}>
        <${Loading} variant="compact" label=${t("content.data.loadingTables")} />
      </${SchemaRail}>
    `;
  }

  return html`
    <${SchemaRail}>
      ${["duckdb", "sqlite"].map((store) => html`
        <${SchemaRailGroup} key=${store} label=${storePrefix(store)} count=${groups[store].length}>
          ${groups[store].length === 0
            ? html`<${SchemaRailEmpty}>${t("content.data.noTablesYet")}</${SchemaRailEmpty}>`
            : groups[store].map((t) => html`
                <${SchemaRailItem}
                  key=${store + ":" + t.tableName}
                  active=${selected && selected.store === store && selected.table === t.tableName}
                  onClick=${() => onSelect(store, t.tableName)}
                  name=${t.tableName}
                  rowEnd=${formatCount(t.recordCount)}
                />
              `)}
        </${SchemaRailGroup}>
      `)}
    </${SchemaRail}>
  `;
}

// --- Detail panel ---

function SchemaTable({ columns, primaryKey }) {
  const pk = new Set(primaryKey || []);
  return html`
    <table class="schema-table">
      <thead>
        <tr><th>${t("content.data.colColumn")}</th><th>${t("content.data.colType")}</th><th>${t("content.data.colDescription")}</th></tr>
      </thead>
      <tbody>
        ${columns.map((col) => html`
          <tr key=${col.name}>
            <td>
              <code>${col.name}</code>
              ${pk.has(col.name) ? html`<span class="schema-pk" title=${t("content.data.primaryKeyTitle")}>PK</span>` : null}
              ${col.nullable ? html`<span class="schema-nullable">?</span>` : null}
            </td>
            <td><span class="schema-type">${col.type}</span></td>
            <td class="schema-desc">${col.description || ""}</td>
          </tr>
        `)}
      </tbody>
    </table>
  `;
}

function DetailPanel({ store, table }) {
  const [info, setInfo] = useState(null);
  const [activity, setActivity] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setInfo(null);
    setActivity(null);
    setError(null);
    const load = async () => {
      try {
        const [infoResp, actResp] = await Promise.all([
          store === "duckdb" ? getAnalyticsTableInfo(table) : getSqliteTableInfo(table),
          store === "duckdb" ? getAnalyticsActivity(table, 14) : getSqliteActivity(table, 14),
        ]);
        if (cancelled) return;
        setInfo(infoResp);
        setActivity(actResp.points || []);
      } catch (err) {
        if (!cancelled) {
          const reqId = err?.requestId ? ` [id=${String(err.requestId).slice(0, 8)}]` : "";
          setError(`${err.message}${reqId}`);
        }
      }
    };
    load();
    return () => { cancelled = true; };
  }, [store, table]);

  function openInSql(query) {
    const params = new URLSearchParams({ store, sql: query });
    navigate(`/portal/debug/sql?${params}`);
  }

  if (error) return html`<div class="data-detail error">${error}</div>`;
  if (!info) return html`<div class="data-detail"><${Loading} variant="detail" label=${t("content.data.loading")} /></div>`;

  const cat = info.catalog;

  return html`
    <section class="data-detail">
      <header class="data-detail-header">
        <div class="data-detail-title-row">
          <div>
            <h1 class="data-detail-title"><code>${cat.tableName}</code></h1>
            <div class="data-detail-subtitle">${cat.displayName}</div>
          </div>
          <div class="data-detail-actions">
            <button class="btn-primary" onClick=${() => openInSql(`SELECT * FROM ${cat.tableName} LIMIT 100`)}>
              ${t("content.data.openInSql")}
            </button>
          </div>
        </div>
        <p class="data-detail-description">${cat.description}</p>
        <dl class="data-detail-meta">
          <div><dt>${t("content.data.metaStore")}</dt><dd>${storePrefix(store)}</dd></div>
          <div><dt>${t("content.data.metaRows")}</dt><dd>${cat.recordCount.toLocaleString()}</dd></div>
          <div><dt>${t("content.data.metaOwner")}</dt><dd><code>${cat.sourceId}</code></dd></div>
          <div><dt>${t("content.data.metaEarliest")}</dt><dd>${formatDate(cat.earliestDate)}</dd></div>
          <div><dt>${t("content.data.metaLatest")}</dt><dd>${formatDate(cat.latestDate)}</dd></div>
          <div><dt>${t("content.data.metaPk")}</dt><dd>${(cat.primaryKey || []).map((k) => html`<code>${k}</code>`)}</dd></div>
        </dl>
      </header>

      ${activity && activity.length > 0 && html`
        <section class="data-detail-section">
          <h2>${t("content.data.sectionIngest")}</h2>
          <${Sparkline} points=${activity} />
        </section>
      `}

      <section class="data-detail-section">
        <h2>${t("content.data.sectionSchema")} <span class="muted">${t("content.data.columnsCount", { count: cat.columns.length })}</span></h2>
        <${SchemaTable} columns=${cat.columns} primaryKey=${cat.primaryKey} />
      </section>

      ${cat.exampleQueries && cat.exampleQueries.length > 0 && html`
        <section class="data-detail-section">
          <h2>${t("content.data.sectionStarterQueries")}</h2>
          <ul class="example-queries">
            ${cat.exampleQueries.map((q, i) => html`
              <li key=${i}>
                <pre class="sql-static" dangerouslySetInnerHTML=${{ __html: highlightSqlToHtml(q) }}></pre>
                <button class="btn-tiny" onClick=${() => openInSql(q)}>${t("content.data.runQuery")}</button>
              </li>
            `)}
          </ul>
        </section>
      `}

      <section class="data-detail-section">
        <h2>${t("content.data.sectionRecentRows")} <span class="muted">${t("content.data.topCount", { count: info.sampleRows.length })}</span></h2>
        <${DataTable} columns=${info.sampleColumns} rows=${info.sampleRows} columnDefs=${cat.columns} />
      </section>
    </section>
  `;
}

// --- Top-level view ---

export function DataView({ store, table }) {
  const [allTables, setAllTables] = useState([]);
  // Which table is showing follows the query string, so Back and Forward move
  // the pane rather than only the address bar. The fallback covers the one
  // case the URL doesn't name a table — a bare visit to the tab — where the
  // largest table is opened without pushing a history entry for a choice the
  // user didn't make.
  const [fallback, setFallback] = useState(null);
  const selected = store && table ? { store, table } : fallback;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [sqliteResp, analyticsResp] = await Promise.all([
          getSqliteCatalog(),
          getAnalyticsCatalog(),
        ]);
        if (cancelled) return;
        const tables = [
          ...sqliteResp.tables.map((t) => ({ ...t, store: "sqlite" })),
          ...analyticsResp.tables.map((t) => ({ ...t, store: "duckdb" })),
        ];
        setAllTables(tables);

        const first = [...tables].sort(compareTables)[0];
        if (first) setFallback({ store: first.store, table: first.tableName });
      } catch (err) {
        if (!cancelled) {
          const reqId = err?.requestId ? ` [id=${String(err.requestId).slice(0, 8)}]` : "";
          setError(`${err.message}${reqId}`);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, []);

  function handleSelect(nextStore, nextTable) {
    const params = new URLSearchParams({ store: nextStore, table: nextTable });
    navigate(`/portal/debug/data?${params}`);
  }

  if (error) return html`<div class="data-view"><div class="error">${error}</div></div>`;

  return html`
    <div class="data-view">
      <div class="data-layout">
        <${TableList} tables=${allTables} selected=${selected} onSelect=${handleSelect} loading=${loading} />
        ${selected
          ? html`<${DetailPanel} store=${selected.store} table=${selected.table} />`
          : loading
            ? html`<section class="data-detail"><${Loading} variant="detail" label=${t("content.data.loading")} /></section>`
            : html`<section class="data-detail empty"><p class="muted">${t("content.data.pickTablePrompt")}</p></section>`
        }
      </div>
    </div>
  `;
}
