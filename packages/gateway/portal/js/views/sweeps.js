// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Sweeps tab — the scheduled passes the background agent makes over the
// corpus, and what each of them has produced.
//
// One table row per sweep, system and user together, because the question the
// operator is answering is "what runs on this gateway" and splitting the list
// by who wrote it would make that two questions. The row is a scannable
// summary — schedule and counters — and the prose lives in the modal, since a
// paragraph per row turns a list of ten sweeps into a page nobody reads.
//
// A system sweep opens read-only with a Fork action; forking writes a file
// under `<configDir>/sweeps` that layers over the shipped definition, and
// Revert deletes that file and brings the shipped one back.
//
// Every mutation returns the whole resolved list, so the page re-renders from
// the server's answer rather than patching a local copy — a fork changes an
// origin, a revert can resurrect a system sweep, and guessing either would
// eventually disagree with the scheduler.

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useState } from "preact/hooks";
import { Modal } from "../components/modal.js";
import { t, tRich, getLocale } from "../lib/i18n.js";
import { RowActionMenu } from "../components/row-action-menu.js";
import { getSweeps, saveSweep, forkSweep, setSweepEnabled, deleteSweepFile } from "../api.js";

/**
 * A cadence in whole days — what the scheduler actually counts. A sweep gets
 * one boundary per local day, so an hour count that is not a whole number of
 * days rounds to the nearest one, and showing the raw hours would promise a
 * precision the engine does not have (`36h` runs every 2 days, not every 1.5).
 */
export function cadenceDays(hours) {
  return Math.max(1, Math.round(hours / 24));
}

/** "daily" / "7d" — the effective cadence, in the units the engine counts. */
export function formatCadence(hours) {
  const days = cadenceDays(hours);
  return days === 1 ? "daily" : `${days}d`;
}

export function formatTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function formatDate(iso) {
  if (!iso) return t("settings.sweeps.never");
  return new Date(iso).toLocaleDateString(getLocale(), { month: "short", day: "numeric" });
}

/** Whether the operator's file pins this sweep's prose, rather than only its on/off state. */
export function ownsProse(sweep) {
  return sweep.modified || !sweep.hasSystemVersion;
}

// System / Forked / Yours. A shipped sweep the operator only switched off is
// still System: its prose is untouched and a later release still improves it.
function OriginPill({ sweep }) {
  if (sweep.hasSystemVersion && !sweep.modified) {
    return html`<span class="portal-pill portal-pill-muted" title=${t("settings.sweeps.systemTitle")}
      >${t("settings.sweeps.system")}</span
    >`;
  }
  if (sweep.modified) {
    return html`<span
      class="portal-pill portal-pill-accent"
      title=${t("settings.sweeps.forkedTitle")}
      >${t("settings.sweeps.forked")}</span
    >`;
  }
  return html`<span class="portal-pill portal-pill-accent" title=${t("settings.sweeps.yoursTitle")}>${t("settings.sweeps.yours")}</span>`;
}

/** The schedule columns' explanations — see `COUNTERS` for the rest. */
const SCHEDULE_HELP_KEYS = {
  every: "settings.sweeps.helpEvery",
  at: "settings.sweeps.helpAt",
};

/**
 * What each counter column means, carried as that column's tooltip. "Noted" and
 * "Updated" in particular are not guessable from the label alone.
 */
const COUNTERS = [
  { key: "runs", labelKey: "settings.sweeps.colRuns", helpKey: "settings.sweeps.helpRuns" },
  { key: "observations", labelKey: "settings.sweeps.colNoted", helpKey: "settings.sweeps.helpNoted" },
  { key: "loops", labelKey: "settings.sweeps.colOpened", helpKey: "settings.sweeps.helpOpened" },
  { key: "updated", labelKey: "settings.sweeps.colUpdated", helpKey: "settings.sweeps.helpUpdated" },
  { key: "notes", labelKey: "settings.sweeps.colNotes", helpKey: "settings.sweeps.helpNotes" },
  { key: "tokens", labelKey: "settings.sweeps.colTokens", helpKey: "settings.sweeps.helpTokens" },
  { key: "last", labelKey: "settings.sweeps.colLast", helpKey: "settings.sweeps.helpLast" },
];

/** Pull each counter's display value off the DTO's stats block. */
function counterValue(key, stats) {
  switch (key) {
    case "runs":
      return String(stats.runs);
    case "observations":
      return String(stats.observationsNoted);
    case "loops":
      return String(stats.loopsCreated);
    case "updated":
      return String(stats.loopsTouched);
    case "notes":
      return String(stats.annotationsCreated);
    case "tokens":
      return formatTokens(stats.promptTokens + stats.completionTokens);
    case "last":
      return formatDate(stats.lastRunAt);
    default:
      return "";
  }
}

function SweepRow({ sweep, busy, onOpen, onFork, onToggle, onRevert }) {
  const editable = ownsProse(sweep);
  const items = [
    { label: t(editable ? "settings.sweeps.edit" : "settings.sweeps.view"), onSelect: onOpen },
    ...(editable ? [] : [{ label: t("settings.sweeps.forkToEdit"), onSelect: onFork, disabled: busy }]),
    { label: t(sweep.enabled ? "settings.sweeps.disable" : "settings.sweeps.enable"), onSelect: onToggle, disabled: busy },
    ...(editable
      ? [
          {
            label: t(sweep.hasSystemVersion ? "settings.sweeps.revert" : "settings.sweeps.delete"),
            onSelect: onRevert,
            danger: true,
            disabled: busy,
          },
        ]
      : []),
  ];

  return html`
    <tr class=${sweep.enabled ? undefined : "sweep-row-off"}>
      <td>
        <button class="portal-table-name" onClick=${onOpen} title=${t("settings.sweeps.openTitle")}>
          ${sweep.name}
        </button>
        <div class="portal-table-sub">
          <code>${sweep.id}</code>
          <${OriginPill} sweep=${sweep} />
          ${!sweep.enabled && html`<span class="portal-pill portal-pill-warning">${t("settings.sweeps.off")}</span>`}
        </div>
      </td>
      <td class="portal-table-num">${formatCadence(sweep.cadenceHours)}</td>
      <td class="portal-table-num">
        ${sweep.at}${!sweep.anchorExplicit &&
        html`<span
          class="sweep-auto"
          title=${t("settings.sweeps.autoTitle")}
        >
          ${t("settings.sweeps.auto")}</span
        >`}
      </td>
      ${COUNTERS.map(
        (c) => html`<td class="portal-table-num" key=${c.key}>${counterValue(c.key, sweep.stats)}</td>`,
      )}
      <td class="portal-table-actions-col">
        <${RowActionMenu} items=${items} label=${t("settings.sweeps.actionsFor", { name: sweep.name })} />
      </td>
    </tr>
  `;
}

/**
 * The sweep editor. Read-only for a sweep whose prose still tracks the shipped
 * version — there is nothing of the operator's to edit yet, and offering an
 * editable box that silently forks on save would hide that decision.
 */
function SweepForm({ sweep, readOnly, busy, onSave, onFork, onClose }) {
  const isNew = !sweep;
  const [name, setName] = useState(sweep?.name ?? "");
  const [id, setId] = useState("");
  const [days, setDays] = useState(String(cadenceDays(sweep?.cadenceHours ?? 168)));
  // Blank means "pick a slot for me": the resolver spreads sweeps that name no
  // time across the day and clear of the digest's window. Pre-filling a time
  // here would pile every sweep made in this form onto the same minute, and
  // they drain one at a time.
  const [at, setAt] = useState(sweep?.anchorExplicit ? sweep.at : "");
  const [prose, setProse] = useState(sweep?.steeringPrompt ?? "");
  const [error, setError] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    const d = Number(days);
    if (!Number.isFinite(d) || d < 1) return setError(t("settings.sweeps.errMinDays"));
    if (isNew && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) {
      return setError(t("settings.sweeps.errId"));
    }
    if (prose.trim() === "") return setError(t("settings.sweeps.errProse"));
    try {
      await onSave(isNew ? id : sweep.id, {
        name: name.trim() === "" ? (isNew ? id : sweep.id) : name.trim(),
        cadenceHours: d * 24,
        // `null` — not an omission — is what asks for a derived slot: on an
        // edit the server merges over the file, so omitting the time would
        // leave a previously pinned one exactly where it was.
        at: at === "" ? null : at,
        enabled: sweep?.enabled ?? true,
        steeringPrompt: prose,
        ...(sweep?.temporalAnnotationPrimeDays != null
          ? { temporalAnnotationPrimeDays: sweep.temporalAnnotationPrimeDays }
          : {}),
      });
    } catch (err) {
      setError(err?.message ?? String(err));
    }
  };

  if (readOnly) {
    return html`
      <div class="sweep-form">
        <div class="sweep-form-row">
          <${Field} label=${t("settings.sweeps.every")}
            ><div class="sweep-readonly">${formatCadence(sweep.cadenceHours)}</div><//
          >
          <${Field} label=${t("settings.sweeps.at")}
            ><div class="sweep-readonly">
              ${sweep.at}${sweep.anchorExplicit ? "" : t("settings.sweeps.atAuto")}
            </div><//
          >
        </div>
        <${Field} label=${t("settings.sweeps.whatLooksFor")}>
          <p class="sweep-readonly-prose">${sweep.steeringPrompt}</p>
        <//>
        <p class="sweep-form-hint">
          ${t("settings.sweeps.readOnlyHint")}
        </p>
        <div class="sweep-form-actions">
          <button type="button" class="btn-primary" onClick=${onFork} disabled=${busy}>
            ${busy ? t("settings.sweeps.forking") : t("settings.sweeps.forkToEdit")}
          </button>
          <button type="button" class="btn-secondary" onClick=${onClose}>${t("settings.sweeps.close")}</button>
        </div>
      </div>
    `;
  }

  return html`
    <form class="sweep-form" onSubmit=${submit}>
      <div class="sweep-form-row">
        <${Field} label=${t("settings.sweeps.name")}>
          <input
            type="text"
            value=${name}
            onInput=${(e) => setName(e.target.value)}
            placeholder=${t("settings.sweeps.namePlaceholder")}
          />
        <//>
        ${isNew &&
        html`<${Field} label=${t("settings.sweeps.id")}>
          <input
            type="text"
            value=${id}
            onInput=${(e) => setId(e.target.value)}
            placeholder=${t("settings.sweeps.idPlaceholder")}
          />
        <//>`}
      </div>
      <div class="sweep-form-row">
        <${Field} label=${t("settings.sweeps.everyDays")} narrow>
          <input
            type="number"
            min="1"
            step="1"
            value=${days}
            onInput=${(e) => setDays(e.target.value)}
          />
        <//>
        <${Field} label=${t("settings.sweeps.at")} narrow>
          <input type="time" value=${at} onInput=${(e) => setAt(e.target.value)} />
        <//>
        <p class="sweep-field-note">
          ${t("settings.sweeps.atNote")}
        </p>
      </div>
      <${Field} label=${t("settings.sweeps.whatToLookFor")}>
        <textarea
          class="sweep-prose"
          rows="10"
          value=${prose}
          onInput=${(e) => setProse(e.target.value)}
          placeholder=${t("settings.sweeps.prosePlaceholder")}
        ></textarea>
      <//>
      ${error && html`<div class="sweep-error">${error}</div>`}
      <div class="sweep-form-actions">
        <button type="submit" class="btn-primary" disabled=${busy}>
          ${busy ? t("settings.sweeps.saving") : t("settings.sweeps.save")}
        </button>
        <button type="button" class="btn-secondary" onClick=${onClose} disabled=${busy}>
          ${t("settings.sweeps.cancel")}
        </button>
      </div>
    </form>
  `;
}

function Field({ label, narrow, children }) {
  return html`<label class=${`sweep-field${narrow ? " sweep-field-narrow" : ""}`}>
    <span>${label}</span>${children}
  </label>`;
}

export function SweepsView() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  // The whole /admin/brain family 404s until the Brain is active. That is a
  // state to explain, not an error to report: the operator has not switched
  // something on, and telling them so beats printing a status code.
  const [inactive, setInactive] = useState(false);
  const [busy, setBusy] = useState(false);
  // null = closed; { id } opens that sweep; { creating: true } opens a blank.
  const [editing, setEditing] = useState(null);

  const load = async () => {
    try {
      setData(await getSweeps());
      setError(null);
      setInactive(false);
    } catch (err) {
      if (err?.status === 404) setInactive(true);
      else setError(err?.message ?? String(err));
    }
  };

  useEffect(() => {
    load();
  }, []);

  // Every mutation adopts the server's whole list; see the module note. The
  // row buttons have nowhere of their own to report a failure, so a rejection
  // surfaces at the top of the page rather than vanishing.
  const mutate = async (fn) => {
    setBusy(true);
    try {
      const next = await fn();
      setData(next);
      setError(null);
      return next;
    } catch (err) {
      setError(err?.message ?? String(err));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  if (inactive) {
    return html`
      <div class="sweeps-view">
        <p class="sweep-intro">
          ${t("settings.sweeps.inactiveIntro")}
        </p>
        <div class="sweep-warning">
          ${tRich("settings.sweeps.inactiveWarn", { cap: html`<strong>${t("settings.sweeps.inactiveCap")}</strong>` })}
        </div>
      </div>
    `;
  }
  if (error && !data) return html`<div class="sweep-error">${t("settings.sweeps.loadError", { error })}</div>`;
  if (!data) return html`<${Loading} variant="cards" label=${t("settings.sweeps.loading")} />`;

  const open = editing?.creating ? null : (data.items.find((s) => s.id === editing?.id) ?? null);
  const modalOpen = editing !== null;
  const readOnly = open !== null && !ownsProse(open);

  return html`
    <div class="sweeps-view">
      <p class="sweep-intro">
        ${tRich("settings.sweeps.intro", { dir: html`<code>${data.directory}</code>` })}
      </p>

      ${error && html`<div class="sweep-error">${error}</div>`}

      ${!data.laneEnabled &&
      html`<div class="sweep-warning">
        ${tRich("settings.sweeps.laneDisabled", { key: html`<code>brain.sweepsEnabled</code>` })}
      </div>`}

      ${data.issues.length > 0 &&
      html`<div class="sweep-issues">
        <strong>${t("settings.sweeps.issuesTitle", { count: data.issues.length })}</strong>
        <ul>
          ${data.issues.map((i) => html`<li key=${i.file}><code>${i.file}</code> — ${i.message}</li>`)}
        </ul>
      </div>`}

      ${data.digestWindowConflicts.length > 0 &&
      html`<div class="sweep-warning">
        ${t("settings.sweeps.digestConflict", { ids: data.digestWindowConflicts.map((c) => c.id).join(", ") })}
      </div>`}

      <div class="sweep-toolbar">
        <button
          type="button"
          class="btn-primary"
          onClick=${() => setEditing({ creating: true })}
          disabled=${busy}
        >
          ${t("settings.sweeps.newSweep")}
        </button>
      </div>

      <div class="portal-table-wrap">
        <table class="portal-table">
          <thead>
            <tr>
              <th>${t("settings.sweeps.colSweep")}</th>
              <th class="portal-table-num" title=${t(SCHEDULE_HELP_KEYS.every)}>${t("settings.sweeps.every")}</th>
              <th class="portal-table-num" title=${t(SCHEDULE_HELP_KEYS.at)}>${t("settings.sweeps.at")}</th>
              ${COUNTERS.map(
                (c) => html`<th class="portal-table-num" key=${c.key} title=${t(c.helpKey)}>${t(c.labelKey)}</th>`,
              )}
              <th class="portal-table-actions-col"></th>
            </tr>
          </thead>
          <tbody>
            ${data.items.map(
              (sweep) => html`
                <${SweepRow}
                  key=${sweep.id}
                  sweep=${sweep}
                  busy=${busy}
                  onOpen=${() => setEditing({ id: sweep.id })}
                  onFork=${async () => {
                    // Forking is only ever a step towards editing, so land in
                    // the editor rather than back at an unchanged-looking row.
                    try {
                      await mutate(() => forkSweep(sweep.id));
                      setEditing({ id: sweep.id });
                    } catch {
                      /* surfaced at the top of the page */
                    }
                  }}
                  onToggle=${() =>
                    mutate(() => setSweepEnabled(sweep.id, !sweep.enabled)).catch(() => {})}
                  onRevert=${() => mutate(() => deleteSweepFile(sweep.id)).catch(() => {})}
                />
              `,
            )}
          </tbody>
        </table>
      </div>


      <${Modal}
        open=${modalOpen}
        onClose=${() => setEditing(null)}
        size="lg"
        title=${editing?.creating ? t("settings.sweeps.modalNewTitle") : (open?.name ?? t("settings.sweeps.modalSweepFallback"))}
        subtitle=${editing?.creating ? t("settings.sweeps.modalNewSub") : open?.id}
      >
        ${modalOpen &&
        (editing.creating || open) &&
        html`<${SweepForm}
          sweep=${open}
          readOnly=${readOnly}
          busy=${busy}
          onClose=${() => setEditing(null)}
          onFork=${async () => {
            try {
              await mutate(() => forkSweep(open.id));
            } catch {
              /* surfaced at the top of the page */
            }
          }}
          onSave=${async (id, body) => {
            await mutate(() => saveSweep(id, body));
            setEditing(null);
          }}
        />`}
      <//>
    </div>
  `;
}
