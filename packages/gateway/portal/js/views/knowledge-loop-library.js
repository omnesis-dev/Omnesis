// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useState } from "preact/hooks";
import { lazy } from "../lib/lazy.js";
import { getCognitionLoop } from "../api.js";
import { t } from "../lib/i18n.js";
const LoopDetail = lazy(() => import("./cognition.js").then((module) => module.LoopDetail));
export const loopLibraryPath = (id) =>
  `/portal/debug/brain/knowledge${id ? `/${encodeURIComponent(id)}` : ""}?kind=loop`;
export function loopDeadline(deadline) {
  if (!deadline) return null;
  const value =
    typeof deadline === "string" ? deadline : (deadline.date ?? deadline.at ?? deadline.end);
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}
export function loopDeadlineLabel(deadline) {
  if (!deadline) return t("content.knowledge.notSet");
  const type = deadline.type ?? deadline.kind;
  if (type === "any_time") return t("content.knowledge.deadlineAnyTime");
  const date = loopDeadline(deadline);
  const prefix =
    type === "approximate" ? t("content.knowledge.deadlineAround") : type === "on_day" ? t("content.knowledge.deadlineOn") : type === "by" ? t("content.knowledge.deadlineBy") : "";
  return (
    [date ? `${prefix}${date}` : null, deadline.note].filter(Boolean).join(" · ") ||
    t("content.knowledge.seeOutcomeDetails")
  );
}
export function loopLibraryNode(loop) {
  return {
    id: loop.id,
    kind: "loop",
    title: loop.title || t("content.knowledge.untitledOutcome"),
    plainText: loop.description ?? "",
    updatedAt: loop.lastUpdate,
    canonicalFields: { state: loop.state, importance: loop.importance, deadline: loop.deadline },
    canonicalLoop: true,
  };
}
export function sortLibraryLoops(nodes, order) {
  return [...nodes].sort((a, b) => {
    if (order === "importance")
      return (b.canonicalFields?.importance ?? 0) - (a.canonicalFields?.importance ?? 0);
    if (order === "deadline")
      return (
        (loopDeadline(a.canonicalFields?.deadline)
          ? Date.parse(loopDeadline(a.canonicalFields.deadline))
          : Infinity) -
        (loopDeadline(b.canonicalFields?.deadline)
          ? Date.parse(loopDeadline(b.canonicalFields.deadline))
          : Infinity)
      );
    return new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime();
  });
}
export function LoopContext({ id, refresh = 0, onReady, synthesisText = null, embedded = false }) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    let alive = true;
    setState({ loading: true });
    onReady?.(null);
    getCognitionLoop(id, { includeChildren: false })
      .then((data) => {
        if (alive) {
          setState({ data });
          onReady?.(id);
        }
      })
      .catch((error) => {
        if (alive) setState({ error: error.message });
      });
    return () => {
      alive = false;
    };
  }, [id, refresh, onReady]);
  const className = embedded ? "kn-loop-context kn-loop-context--embedded" : "kn-loop-context";
  if (state.loading)
    return html`<section class=${className}><${Loading} variant="detail" label=${t("content.knowledge.loadingOutcome")} /></section>`;
  if (state.error)
    return html`<section class=${className} role="alert">
      ${t("content.knowledge.outcomeLoadError", { error: state.error })}
    </section>`;
  const loop = state.data.loop;
  return html`<section class=${className} aria-label=${t("content.knowledge.loopDetailsAria")}>
    <div class="kn-loop-summary">
      ${!embedded && html`<span class="kn-eyebrow">${t("content.knowledge.kindLoop")}</span>`}
      <h2>${loop.title || t("content.knowledge.untitledOutcome")}</h2>
    </div>
    <dl>
      <div>
        <dt>${t("content.knowledge.factStatus")}</dt>
        <dd>${loop.state}</dd>
      </div>
      <div>
        <dt>${t("content.knowledge.factDeadline")}</dt>
        <dd>${loopDeadlineLabel(loop.deadline)}</dd>
      </div>
      <div>
        <dt>${t("content.knowledge.factImportance")}</dt>
        <dd>
          ${typeof loop.importance === "number"
            ? `${Math.round(loop.importance * 100)}%`
            : t("content.knowledge.notSet")}
        </dd>
      </div>
    </dl>
    ${!embedded && html`<${LoopActivity} id=${id} refresh=${refresh} synthesisText=${synthesisText} />`}
  </section>`;
}

export function LoopActivity({ id, refresh = 0, synthesisText = null }) {
  return html`<section class="kn-loop-activity" aria-label=${t("content.knowledge.loopActivityAria")}>
    <h3>${t("content.knowledge.loopActivityHeading")}</h3>
    <div class="debug-operations">
      <${LoopDetail} key=${`${id}:${refresh}`} id=${id} embedded synthesisText=${synthesisText} />
    </div>
  </section>`;
}
