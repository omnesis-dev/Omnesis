// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * "How current is it": through when a source is known to be complete, or when
 * it was last looked at, for the whole source and for each of its devices.
 *
 * The gateway serves these dates as `currency` on a sync status and on each of
 * its members. A gateway that does not is shown from the source's own record
 * of its last completed sync.
 */

import { html } from "htm/preact";
import { formatDateTime, formatTime } from "../lib/locale-format.js";
import { t } from "../lib/i18n.js";

/** Dates closer together than this read as the same moment. */
const SAME_MOMENT_MS = 60_000;

/** The time alone today, and the day with it otherwise. */
function formatMoment(value) {
  const today = new Date().toDateString() === new Date(value).toDateString();
  return today ? formatTime(value) : formatDateTime(value);
}

/**
 * What one `currency` says: its dates, strongest claim first, then a sentence
 * where the dates alone would claim too much or say nothing.
 */
export function currencyLines(currency) {
  const { standard, checkedThrough, vouchedThrough, setAside } = currency;
  if (standard === "clock") return { dates: [], note: t("sources.currency.clock") };
  const vouched = standard === "vouched" ? vouchedThrough : undefined;
  const lookedSince =
    checkedThrough && (!vouched || Date.parse(checkedThrough) - Date.parse(vouched) >= SAME_MOMENT_MS);
  const dates = [
    vouched && t("sources.currency.everythingThrough", { time: formatMoment(vouched) }),
    lookedSince && t("sources.currency.lastLooked", { time: formatMoment(checkedThrough) }),
  ].filter(Boolean);
  if (setAside) return { dates, note: t("sources.currency.setAside") };
  if (dates.length === 0) return { dates, note: t("sources.currency.never") };
  if (standard === "read") return { dates, note: t("sources.currency.read") };
  return { dates, note: vouched ? null : t("sources.currency.unconfirmed") };
}

function CurrencyLines({ currency }) {
  const { dates, note } = currencyLines(currency);
  return html`
    ${dates.map((date) => html`<p key=${date} class="source-currency-date">${date}</p>`)}
    ${note && html`<p class="source-currency-note">${note}</p>`}
  `;
}

/** The strongest date a source has, as one line for its row. Nothing without a date. */
export function SourceCurrencyLine({ currency }) {
  const date = currency && currencyLines(currency).dates[0];
  return date ? html`<div class="source-currency-line">${date}</div>` : null;
}

const recordNoteKeys = {
  "change-cut": "sources.currency.record.changeCut",
  snapshot: "sources.currency.record.snapshot",
  "best-effort-scan": "sources.currency.record.bestEffort",
  observation: "sources.currency.record.observation",
};

/** The source's own record of its last completed sync, from `/admin/watermarks`. */
function LastSyncRecord({ record, error }) {
  if (error) return html`<p class="source-currency-note">${t("sources.currency.record.unavailable", { error })}</p>`;
  if (!record) return html`<p class="source-currency-note">${t("sources.currency.record.none")}</p>`;
  const noteKey = recordNoteKeys[record.guarantee];
  return html`
    <p class="source-currency-date">${t("sources.currency.lastLooked", { time: formatMoment(record.observedAt) })}</p>
    ${record.semanticTimeThrough && html`<p class="source-currency-date">
      ${t("sources.currency.record.coversThrough", { time: formatMoment(record.semanticTimeThrough) })}
    </p>`}
    <p class="source-currency-date">${t("sources.currency.record.updated", { time: formatMoment(record.committedAt) })}</p>
    <p class="source-currency-note">${record.detail || (noteKey && t(noteKey))}</p>
  `;
}

export function SourceCurrencySection({ syncStatus, deviceById, record, recordError }) {
  const whole = syncStatus?.currency;
  const members = (syncStatus?.members ?? []).filter((member) => member.currency);
  // With several devices, a whole that has no date says nothing its parts do not.
  const showWhole = whole && (members.length === 0 || currencyLines(whole).dates.length > 0);
  return html`
    <section class="source-currency">
      <h4>${t("sources.currency.title")}</h4>
      ${showWhole && html`<${CurrencyLines} currency=${whole} />`}
      ${members.map(
        (member) => html`
          <div class="source-currency-device" key=${member.deviceId}>
            <h5>${deviceById?.get(member.deviceId)?.name ?? member.deviceId.slice(0, 8)}</h5>
            <${CurrencyLines} currency=${member.currency} />
          </div>
        `,
      )}
      ${!whole && members.length === 0 && html`<${LastSyncRecord} record=${record} error=${recordError} />`}
    </section>
  `;
}
