// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The right pane: everything the DSL configures on one node, structured.
 *
 * The canvas says what a watch is shaped like; this says what it is set to.
 * Every field is rendered as itself — a filter as its predicates, a recall arm
 * with its threshold, a judge with the sentence it puts and the schema it must
 * answer in — because a pane that dumped the JSON would be the definition
 * disclosure that already exists on the Watches page. The raw JSON is still
 * expanded by default, since it is what you copy when a watch is not doing what you
 * expected.
 *
 * When a state snapshot has been read it opens with what the node is *holding* —
 * the cells, read for the node's own type — above what it is *set to*. That
 * order is deliberate: someone who opened a node while debugging wants the live
 * cell first and the configuration as the thing they check it against.
 *
 * Nothing here mutates: this page is read-only by design, and pausing, probing
 * and firing stay in the CLI.
 */

import { html } from "htm/preact";
import { format } from "sql-formatter";
import { highlightSqlToHtml } from "../../lib/sql-editor.js";
import { JsonCode } from "../../components/json-code.js";

import { navigate } from "../../lib/router.js";
import { formatNumber } from "../../lib/locale-format.js";
import { sourceItemNoun, sourceLabel } from "../../lib/format.js";
import {
  isPlainObject,
  isWatchNodeStateful,
  stringList,
  textList,
  watchDeliveryFields,
  watchFiringPolicyLabel,
  watchItemChanges,
  watchNodeBadges,
  watchNodeSummary,
  watchNodeTraits,
  watchPersonName,
  watchPropositions,
} from "../../lib/watch-dsl.js";
import { watchStateNames } from "../../lib/watch-state.js";
import { formatPrivacyDate } from "../shared/privacy-vocabulary.js";
import {
  installedWatchDelivery,
  installedWatchRequest,
  installedWatchStatusLabel,
  watchInstant,
  watchVerdictSentence,
} from "../watches/vocabulary.js";
import { WatchNodeStateSection, WatchWatchStateSection } from "./state.js";
import { t } from "../../lib/i18n.js";

/**
 * The pane itself. It borrows the Sources debug drawer's chrome — sticky
 * header, padded body — but not its dimming backdrop: the canvas is laid out
 * top to bottom precisely so a source→sink path stays readable while a node is
 * open, and a backdrop over it would take that back. So the pane overlays the
 * right edge, the canvas beside it stays live, and clicking another node moves
 * the pane rather than having to close it first.
 */
export function WatchDagPane({
  selection,
  watch,
  dag,
  state = null,
  selectedKeyHash = null,
  onSelectKey = () => {},
  onClose,
}) {
  if (!selection) return null;
  const node = selection.kind === "node" ? dag?.nodeById.get(selection.id) : null;
  const title =
    selection.kind === "watch"
      ? watch.name
      : node?.kind === "sink"
        ? "sink"
        : (node?.type ?? t("debug.watchPane.unknownNode"));
  const subtitle = selection.kind === "node" && node?.kind === "node" ? node.id : null;
  return html`<div
    class="sources-drawer watch-dag-drawer"
    role="dialog"
    aria-label=${t("debug.watchPane.ariaLabel", { title })}
  >
    <div class="sources-drawer-header">
      <h3>${title}${subtitle ? html` — <code>${subtitle}</code>` : null}</h3>
      <button type="button" class="btn-tiny" onClick=${onClose}>${t("debug.watchPane.close")}</button>
    </div>
    <div class="sources-drawer-body">
      ${selection.kind === "watch"
        ? html`<${WatchPane}
            watch=${watch}
            dag=${dag}
            state=${state}
            onSelectKey=${onSelectKey}
          />`
        : node
          ? node.kind === "sink"
            ? html`<${SinkPane} node=${node} />`
            : html`<${NodePane}
                node=${node}
                dag=${dag}
                state=${state}
                selectedKeyHash=${selectedKeyHash}
              />`
          : html`<p class="privacy-empty">${t("debug.watchPane.nodeGone")}</p>`}
    </div>
  </div>`;
}

// ── The watch as a whole ────────────────────────────────────────────────────

function WatchPane({ watch, dag, state, onSelectKey }) {
  const definition = dag?.definition ?? watch?.dsl?.watch ?? null;
  const request = installedWatchRequest(watch);
  const delivery = installedWatchDelivery(watch);
  const propositions = watchPropositions(definition);
  const compileRunHref = watch.compileRunId
    ? `/portal/watches/compiles/${encodeURIComponent(watch.compileRunId)}`
    : null;
  const constants = isPlainObject(definition?.constants) ? Object.entries(definition.constants) : [];
  // Fields the DSL carries are printed as written — an expiry instant and a
  // fingerprint are values you compare and paste, and humanising them would
  // lose the comparison. Fields the store carries *about* the watch are
  // humanised, because they are facts about this install rather than part of
  // the definition.
  const runRows = [
    [t("debug.watchPane.rowStatus"), installedWatchStatusLabel(watch.status)],
    [t("debug.watchPane.rowPausedBecause"), watch.note],
    [t("debug.watchPane.rowFiringPolicy"), watchFiringPolicyLabel(definition?.firing_policy)],
    [t("debug.watchPane.rowExpires"), definition?.expires_at ?? t("debug.watchPane.neverExpires")],
    [t("debug.watchPane.rowOntologyFingerprint"), code(definition?.ontology_fingerprint)],
    [t("debug.watchPane.rowDelivery"), delivery.text],
    // The referents the instruction names, on one line. A reader who never
    // opens the sink node still has to be able to see what the wake points at.
    [
      t("debug.watchPane.rowReferents"),
      (delivery.bindings ?? []).map(([name, referent]) => `${name} = ${referent}`).join(", "),
    ],
    [t("debug.watchPane.rowAdded"), formatPrivacyDate(watchInstant(watch.addedAt))],
    [t("debug.watchPane.rowWatchingFrom"), t("debug.watchPane.watchingFromSeq", { seq: watch.fromSeq ?? 0 })],
    [t("debug.watchPane.rowWatchId"), code(watch.id)],
    [t("debug.watchPane.rowName"), code(definition?.name ?? watch.name)],
  ];
  const verdict = watch?.verdict ?? null;
  return html`
    <${WatchWatchStateSection} state=${state} onSelectKey=${onSelectKey} />
    ${verdict
      ? html`<${Section} title=${t("debug.watchPane.sectionVerdict")}>
          <p class="watch-pane-prose">
            ${watchVerdictSentence(watch)}.
          </p>
          <p class="watch-pane-note">${t("debug.watchPane.verdictNote")}</p>
        <//>`
      : null}
    <${Section} title=${t("debug.watchPane.sectionRequest")}>
      <p class="watch-pane-prose">
        ${request ?? t("debug.watchPane.noRequest")}
      </p>
    <//>
    <${Section} title=${t("debug.watchPane.sectionDecides")}>
      <p class="watch-pane-note">${t("debug.watchPane.decidesNote")}</p>
      ${propositions.length > 0
        ? html`<ul class="watch-pane-list">
            ${propositions.map(
              (item) => html`<li key=${`${item.nodeId}:${item.kind}`}>
                <code>${item.nodeId}</code> <span class="watch-pane-dim">(${item.kind})</span>
                <p class="watch-pane-prose">${item.proposition}</p>
              </li>`,
            )}
          </ul>`
        : html`<p class="privacy-empty">${t("debug.watchPane.nothingJudged")}</p>`}
    <//>
    <${Section} title=${t("debug.watchPane.sectionHowRuns")}>
      <${Rows} rows=${runRows} />
      ${compileRunHref
        ? html`<p class="watch-pane-prose">
            <a
              class="watch-link"
              href=${compileRunHref}
              onClick=${(event) => {
                if (
                  event.metaKey
                  || event.ctrlKey
                  || event.shiftKey
                  || event.altKey
                  || event.button !== 0
                ) return;
                event.preventDefault();
                navigate(compileRunHref);
              }}
            >${t("debug.watchPane.viewCompileTranscript")}</a>
          </p>`
        : html`<p class="watch-pane-note">${t("debug.watchPane.noCompileTranscript")}</p>`}
    <//>
    ${constants.length > 0
      ? html`<${Section} title=${t("debug.watchPane.sectionConstants")}>
          <p class="watch-pane-note">${t("debug.watchPane.constantsNote")}</p>
          <ul class="watch-pane-list">
            ${constants.map(
              ([name, constant]) => html`<li key=${name}>
                <code>${name}</code> <span class="watch-pane-dim">${constant?.type}</span>
                <p class="watch-pane-prose">${String(constant?.value)}</p>
                <p class="watch-pane-note">
                  From <code>${constant?.provenance_doc}</code>${constant?.provenance_note
                    ? ` — ${constant.provenance_note}`
                    : ""}
                </p>
              </li>`,
            )}
          </ul>
        <//>`
      : null}
    <${WatchRawJson} value=${watch.dsl} />
  `;
}

// ── One node ────────────────────────────────────────────────────────────────

function NodePane({ node, dag, state, selectedKeyHash }) {
  const raw = node.node;
  const inbound = dag.edges.filter((edge) => edge.to === node.id);
  const traits = watchNodeTraits(node.type);
  const badges = watchNodeBadges(raw);
  // People the state read resolved, so an author the node names reads as a
  // name wherever the runtime is holding a cell for that person.
  const names = watchStateNames(state);
  return html`
    <${WatchNodeStateSection}
      node=${node}
      state=${state}
      selectedKeyHash=${selectedKeyHash}
    />
    <${Section} title=${t("debug.watchPane.sectionNode")}>
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowType"), code(node.type)],
          [t("debug.watchPane.rowId"), code(node.id)],
          [t("debug.watchPane.rowInOneLine"), watchNodeSummary(raw, { names, sourceLabel, itemNoun: sourceItemNoun })],
          [
            t("debug.watchPane.rowHoldsState"),
            node.type === "decision"
              ? t("debug.watchPane.decisionRetry")
              : traits === null
                ? t("debug.watchPane.stateUnknown")
                : isWatchNodeStateful(raw)
                  ? t("debug.watchPane.stateYes")
                  : t("debug.watchPane.stateNo"),
          ],
        ]}
      />
      ${raw.comment
        ? html`<p class="watch-pane-prose watch-pane-comment">${raw.comment}</p>`
        : null}
    <//>
    <${Section} title=${t("debug.watchPane.sectionInputs")}>
      ${inbound.length === 0
        ? html`<p class="privacy-empty">${t("debug.watchPane.nothingUpstream")}</p>`
        : html`<ul class="watch-pane-list">
            ${inbound.map(
              (edge) => html`<li key=${edge.from}>
                <div class="watch-pane-input-heading">
                  <code>${edge.from}</code>
                  <span class=${`watch-dag-note ${edge.role === "cancel" ? "cancel" : "arm"}`}>
                    ${edge.role}
                  </span>
                  ${edge.broadcast
                    ? html`<span class="watch-dag-note broadcast">${t("debug.watchPane.broadcast")}</span>`
                    : null}
                </div>
                ${edge.key
                  ? html`<${ExpressionMap} map=${edge.key} caption=${t("debug.watchPane.keyedBy")} />`
                  : html`<p class="watch-pane-note">
                      ${t("debug.watchPane.noKeyOnEdge", { suffix: edge.broadcast ? t("debug.watchPane.fansOut") : "." })}
                    </p>`}
              </li>`,
            )}
          </ul>`}
      <${Rows}
        rows=${[
          [
            t("debug.watchPane.rowKeyed"),
            node.type === "decision"
              ? node.keyed ? node.keyComponents.join(", ") : t("debug.watchPane.no")
              : node.keyed
                ? t("debug.watchPane.keyedYes", { components: node.keyComponents.join(", ") })
                : t("debug.watchPane.keyedNo"),
          ],
          [t("debug.watchPane.rowCancellable"), traits === null ? null : traits.cancellable ? t("debug.watchPane.yes") : t("debug.watchPane.no")],
        ]}
      />
    <//>
    ${nodeDetail(node.type, raw, names)}
    ${badges.length > 0
      ? html`<${Section} title=${t("debug.watchPane.sectionBehaviour")}>
          <${Rows} rows=${badges.map((badge) => [badge.label, badge.title])} />
        <//>`
      : null}
    ${isPlainObject(raw.output_map)
      ? html`<${Section} title=${t("debug.watchPane.sectionOutput")}>
          <p class="watch-pane-note">
            ${t("debug.watchPane.outputNote")}
          </p>
          <${ExpressionMap} map=${raw.output_map} />
        <//>`
      : null}
    <${WatchRawJson} value=${raw} />
  `;
}

/**
 * The fields only this node type has. An unrecognised type gets nothing here
 * and falls through to its raw JSON, which is the honest answer.
 */
function nodeDetail(type, node, names) {
  const detail = Object.hasOwn(NODE_DETAILS, type) ? NODE_DETAILS[type] : null;
  return detail ? detail(node, names) : null;
}

/** The metadata and people predicates a document filter carries, one row each. */
function documentPredicateRows(filter) {
  return html`
    <${Rows} rows=${[
      [t("debug.watchPane.rowDocId"),filter?.docId],
      [t("debug.watchPane.rowDocTitle"), typeof filter?.title === "string" ? t("debug.watchPane.exactTitle") : null],
      [t("debug.watchPane.rowBind"),filter?.bind ? code([filter.bind.role,filter.bind.kind,filter.bind.value ? t("debug.watchPane.exactBinding") : "$e.binding"].join(" · ")) : null],
    ]} />
    ${Array.isArray(filter?.metadata) && filter.metadata.length > 0
      ? html`<${Rows}
          rows=${filter.metadata.map((predicate, index) => [
            index === 0 ? t("debug.watchPane.rowMetadata") : "",
            code(metadataPredicateText(predicate)),
          ])}
        />`
      : null}
    ${Array.isArray(filter?.people) && filter.people.length > 0
      ? html`<${Rows}
          rows=${filter.people.map((predicate, index) => [
            index === 0 ? t("debug.watchPane.rowPeople") : "",
            personPredicateText(predicate),
          ])}
        />`
      : null}
  `;
}

/**
 * How a source node nominates and who decides: its recall arms and its judge.
 * `recallNote` says what the arms read, which is the document's body on a
 * document node and the item's own words on an item node.
 */
function recallAndJudge(node, recallNote) {
  return html`
    ${isPlainObject(node.recall)
      ? html`<${Section} title=${t("debug.watchPane.sectionRecall")}>
          <p class="watch-pane-note">${node.recall.filtered === true
            ? t("debug.watchPane.recallFiltered")
            : recallNote}</p>
          <${Rows}
            rows=${[
              [t("debug.watchPane.rowSemanticQuery"), node.recall.semantic?.query],
              [
                t("debug.watchPane.rowSimilarityFloor"),
                Number.isFinite(node.recall.semantic?.threshold)
                  ? String(node.recall.semantic.threshold)
                  : null,
              ],
              [
                t(
                  node.recall.lexical?.match === "regex"
                    ? "debug.watchPane.rowRegexPatterns"
                    : "debug.watchPane.rowLiteralTerms",
                ),
                textList(node.recall.lexical?.terms),
              ],
              [t("debug.watchPane.rowTermKind"), node.recall.lexical?.match],
            ]}
          />
        <//>`
      : null}
    ${isPlainObject(node.judge)
      ? html`<${Section} title=${t("debug.watchPane.sectionJudge")}>
          <p class="watch-pane-prose">${node.judge.proposition}</p>
          <${SchemaTable} schema=${node.judge.output_schema} />
        <//>`
      : null}
  `;
}

const NODE_DETAILS = {
  "source.document_event": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionFilter")}>
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowSource"), textList(node.filter?.source)],
          [t("debug.watchPane.rowDocType"), textList(node.filter?.documentType)],
          [t("debug.watchPane.rowEvents"), textList(node.filter?.event)],
        ]}
      />
      ${documentPredicateRows(node.filter)}
    <//>
    ${recallAndJudge(node, t("debug.watchPane.recallNote"))}
  `,
  "source.document_item": (node, names) => html`
    <${Section} title=${t("debug.watchPane.sectionFilter")}>
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowSource"), textList(node.filter?.source)],
          [t("debug.watchPane.rowDocType"), textList(node.filter?.documentType)],
          [t("debug.watchPane.rowChanges"), watchItemChanges(node.filter?.changes).join(", ")],
          ...itemAuthorRows(node.filter?.author, names),
          [t("debug.watchPane.rowReplyTo"), itemReplyText(node.filter?.replyTo)],
          [t("debug.watchPane.rowFlagsRequired"), textList(node.filter?.flags?.required)],
          [t("debug.watchPane.rowFlagsForbidden"), textList(node.filter?.flags?.forbidden)],
        ]}
      />
      ${documentPredicateRows(node.filter)}
    <//>
    ${recallAndJudge(node, t("debug.watchPane.recallNoteItem"))}
  `,
  "source.analytics_row": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionRows")}>
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowTable"), code(node.table)],
          [t("debug.watchPane.rowArrivals"), textList(node.op)],
          [t("debug.watchPane.rowBackfill"), node.backfill ?? "ignore"],
        ]}
      />
      ${node.predicate ? html`<${Code} text=${node.predicate} />` : null}
    <//>
  `,
  "source.open_loop": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionLoops")}>
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowArrivals"), textList(node.op)],
          [t("debug.watchPane.rowNamedLoops"), textList(node.loop_ids) ?? t("debug.watchPane.anyLoop")],
          [t("debug.watchPane.rowStates"), textList(node.filter?.state)],
          [t("debug.watchPane.rowActors"), textList(node.filter?.actors)],
          [t("debug.watchPane.rowInvolved"), textList(node.filter?.involved)],
        ]}
      />
    <//>
  `,
  "source.time": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionClock")}>
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowRecurring"), code(node.recurring)],
          [t("debug.watchPane.rowOneOff"), node.one_off],
        ]}
      />
    <//>
  `,
  "stateless.transform": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionQuery")}>
      <${SqlQuery} text=${node.query} />
    <//>
  `,
  "stateful.wait": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionWait")}>
      <${Rows} rows=${[
        [t("debug.watchPane.rowDuration"), node.duration],
        [t("debug.watchPane.rowTimestamp"), node.until?.timestamp],
        [t("debug.watchPane.rowBefore"), node.until?.before],
        [t("debug.watchPane.rowAfter"), node.until?.after],
        [t("debug.watchPane.rowPast"), node.until ? (node.until.if_past ?? "skip") : null],
      ]} />
      <p class="watch-pane-note">${t("debug.watchPane.waitNote")}</p>
    <//>
  `,
  "stateful.collection": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionCollection")}>
      <${Rows} rows=${[
        [t("debug.watchPane.rowMember"),node.member],
        [t("debug.watchPane.rowActive"),node.active],
        [t("debug.watchPane.rowContribution"),node.value],
        [t("debug.watchPane.rowUpdated"),node.updated_at],
        [t("debug.watchPane.rowFiresWhen"),code(node.fire_when)],
      ]}/>
    <//>
  `,
  "stateful.and": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionJoin")}>
      <${Rows} rows=${[[t("debug.watchPane.rowDeadline"), node.deadline]]} />
    <//>
  `,
  "stateful.threshold": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionThreshold")}>
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowArmsNeeded"), Number.isInteger(node.n) ? String(node.n) : null],
          [t("debug.watchPane.rowDeadline"), node.deadline],
        ]}
      />
    <//>
  `,
  "stateful.sequence": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionOrder")}>
      <p class="watch-pane-prose">
        ${Array.isArray(node.order) ? node.order.join(" → ") : t("debug.watchPane.noOrder")}
      </p>
      <${Rows} rows=${[[t("debug.watchPane.rowDeadline"), node.deadline]]} />
    <//>
  `,
  "stateful.cooldown": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionCooldown")}>
      <${Rows} rows=${[[t("debug.watchPane.rowMinInterval"), node.min_interval]]} />
    <//>
  `,
  "stateful.persistence": (node) => html`
    <${Section} title=${t("debug.watchPane.sectionPersistence")}>
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowWindow"), node.duration],
          [t("debug.watchPane.rowEventsNeeded"), Number.isInteger(node.min_events) ? String(node.min_events) : null],
        ]}
      />
    <//>
  `,
  sql: (node) => html`
    <${Section} title=${t("debug.watchPane.sectionQuery")}>
      <${SqlQuery} text=${node.query} />
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowFiresOn"), node.fire_on],
          [t("debug.watchPane.rowInitialLevel"), node.initial_level],
          [t("debug.watchPane.rowRerunInterval"), node.timer],
          [t("debug.watchPane.rowMustHoldFor"), node.persistence],
          [t("debug.watchPane.rowDeadline"), node.deadline],
        ]}
      />
    <//>
  `,
  decision: (node) => html`
    <${Section} title=${t("debug.watchPane.sectionDecision")}>
      <p class="watch-pane-prose">${node.question}</p>
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowMode"), code(node.mode ?? "enforce")],
          [t("debug.watchPane.rowLabels"), textList(node.labels)],
          [t("debug.watchPane.rowFiresWhen"), code(node.fire_when)],
          [t("debug.watchPane.rowEscalation"), Number.isFinite(node.escalate_below) ? t("debug.watchPane.lowConfidence", { threshold: formatNumber(node.escalate_below, { maximumSignificantDigits: 17 }) }) : null],
        ]}
      />
      ${node.mode === "shadow" ? html`<p class="watch-pane-note">${t("debug.watchPane.decisionShadow")}</p>` : null}
    <//>
  `,
  llm: (node) => html`
    <${Section} title=${t("debug.watchPane.sectionDeliberation")}>
      <${Rows} rows=${[[t("debug.watchPane.rowMode"), node.mode]]} />
      <p class="watch-pane-prose">${node.proposition}</p>
      <${SchemaTable} schema=${node.output_schema} />
      <${Rows}
        rows=${[
          [t("debug.watchPane.rowFiresWhen"), code(node.fire_when ?? "decision")],
          [t("debug.watchPane.rowHorizon"), node.scope?.horizon],
          [t("debug.watchPane.rowSource"), textList(node.scope?.sources)],
          [t("debug.watchPane.rowMaxDocuments"), Number.isInteger(node.scope?.max_documents) ? formatNumber(node.scope.max_documents) : null],
          [t("debug.watchPane.rowTools"), textList(node.tools)],
          [
            t("debug.watchPane.rowBudget"),
            isPlainObject(node.budget)
              ? t("debug.watchPane.budgetValue", { calls: node.budget.tool_calls, tokens: node.budget.tokens })
              : null,
          ],
          [t("debug.watchPane.rowDeadline"), node.deadline],
        ]}
      />
    <//>
  `,
};

function metadataPredicateText(predicate) {
  if (!isPlainObject(predicate)) return null;
  const value = Array.isArray(predicate.value)
    ? `[${predicate.value.join(", ")}]`
    : predicate.value;
  return value === undefined
    ? `${predicate.path} ${predicate.op}`
    : `${predicate.path} ${predicate.op} ${String(value)}`;
}

/**
 * A role-based person predicate in words. There is no direction field on a
 * document, so inbound is a sender that is not self and outbound is one that is
 * — which is what `isSelf` is saying here.
 */
function personPredicateText(predicate) {
  if (!isPlainObject(predicate)) return null;
  if (typeof predicate.person === "string") return `${predicate.role}: ${predicate.person}`;
  if (predicate.isSelf === true) return t("debug.watchPane.personYou", { role: predicate.role });
  if (predicate.isSelf === false) return t("debug.watchPane.personAnyoneButYou", { role: predicate.role });
  return t("debug.watchPane.personAnyone", { role: predicate.role });
}

/**
 * Who an item node's author predicate admits, one row per member: each named
 * person, by name where the state read resolved one and always with the id the
 * definition wrote, then whether the owner's own items count.
 */
function itemAuthorRows(author, names) {
  if (!isPlainObject(author)) return [];
  const rows = stringList(author.person).map((id) => {
    const name = watchPersonName(id, names);
    return name === id ? code(id) : html`${name} <code class="watch-pane-dim">${id}</code>`;
  });
  if (author.isSelf === true) rows.push(t("debug.watchPane.authorYou"));
  if (author.isSelf === false) rows.push(t("debug.watchPane.authorAnyoneButYou"));
  return rows.map((value, index) => [index === 0 ? t("debug.watchPane.rowAuthor") : "", value]);
}

/** What an item must answer to match. A value this build does not know reads as itself. */
function itemReplyText(replyTo) {
  if (replyTo === "self") return t("debug.watchPane.replyToYou");
  if (replyTo === "any") return t("debug.watchPane.replyToAnything");
  return typeof replyTo === "string" ? replyTo : null;
}

// ── The sink ────────────────────────────────────────────────────────────────

function SinkPane({ node }) {
  const delivery = watchDeliveryFields(node.delivery);
  return html`
    <${Section} title=${t("debug.watchPane.sectionInput")}>
      <${Rows} rows=${[[t("debug.watchPane.rowFrom"), code(node.node?.input)]]} />
      <p class="watch-pane-note">
        ${t("debug.watchPane.sinkInputNote")}
      </p>
    <//>
    ${isPlainObject(node.node?.output_map)
      ? html`<${Section} title=${t("debug.watchPane.sectionOutput")}>
          <p class="watch-pane-note">${t("debug.watchPane.sinkOutputNote")}</p>
          <${ExpressionMap} map=${node.node.output_map} />
        <//>`
      : html`<${Section} title=${t("debug.watchPane.sectionOutput")}>
          <p class="privacy-empty">${t("debug.watchPane.noSinkOutputMap")}</p>
        <//>`}
    <${Section} title=${t("debug.watchPane.sectionDelivery")}>
      ${delivery
        ? html`
            <${Rows}
              rows=${[[t("debug.watchPane.rowKind"), code(delivery.kind)], ...delivery.fields]}
            />
            ${delivery.note ? html`<p class="watch-pane-note">${delivery.note}</p>` : null}
          `
        : html`<p class="privacy-empty">${t("debug.watchPane.deliversNowhere")}</p>`}
    <//>
    <${WatchRawJson} value=${{ sink: node.node, delivery: node.delivery }} />
  `;
}

// ── Shared building blocks ──────────────────────────────────────────────────

function Section({ title, children }) {
  return html`<section class="watch-pane-section">
    <h4>${title}</h4>
    ${children}
  </section>`;
}

/**
 * Label / value pairs. A null value drops its row entirely: an absent field is
 * not the same as an empty one, and a row reading "—" invites a reader to
 * wonder which it was.
 */
function Rows({ rows }) {
  const present = rows.filter(([, value]) => value !== null && value !== undefined && value !== "");
  if (present.length === 0) return null;
  return html`<dl class="watch-pane-rows">
    ${present.map(
      ([label, value], index) => html`<div key=${`${label}:${index}`}>
        <dt>${label}</dt>
        <dd>${value}</dd>
      </div>`,
    )}
  </dl>`;
}

/** A `{name: expression}` map — a key extractor, an output map. */
function ExpressionMap({ map, caption = null }) {
  const entries = isPlainObject(map) ? Object.entries(map) : [];
  if (entries.length === 0) return null;
  return html`<div class="watch-pane-map">
    ${caption ? html`<span class="watch-pane-dim">${caption}</span>` : null}
    <dl class="watch-pane-rows is-mono">
      ${entries.map(
        ([name, expression]) => html`<div key=${name}>
          <dt><code>${name}</code></dt>
          <dd><code>${String(expression)}</code></dd>
        </div>`,
      )}
    </dl>
  </div>`;
}

/** The typed shape an answer must come back in. */
function SchemaTable({ schema }) {
  const entries = isPlainObject(schema) ? Object.entries(schema) : [];
  if (entries.length === 0) {
    return html`<p class="watch-pane-note">${t("debug.watchPane.answersEmpty")}</p>`;
  }
  return html`<${ExpressionMap} map=${schema} caption=${t("debug.watchPane.answersIn")} />`;
}

/** DuckDB uses the SQL tab's PostgreSQL formatter, with Watch DSL references. */
function SqlQuery({ text }) {
  if (typeof text !== "string" || text.length === 0) return null;
  let display = text;
  try {
    display = format(text, {
      language: "postgresql",
      paramTypes: { custom: [{ regex: "\\$[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)*" }] },
    });
  } catch {
    // Unsupported SQL remains readable verbatim rather than hiding the query.
  }
  return html`<pre
    class="watch-pane-code sql-static"
    dangerouslySetInnerHTML=${{ __html: highlightSqlToHtml(display) }}
  ></pre>`;
}

function Code({ text }) {
  if (typeof text !== "string" || text.length === 0) return null;
  return html`<pre class="watch-pane-code">${text}</pre>`;
}

function code(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  return html`<code>${value}</code>`;
}

/**
 * The node exactly as it is stored, expanded for inspection and copying.
 */
export function WatchRawJson({ value }) {
  return html`<details class="watch-dag-raw" open>
    <summary>${t("debug.watchPane.rawJson")}</summary>
    <pre><${JsonCode} text=${JSON.stringify(value, null, 2) ?? "null"} /></pre>
  </details>`;
}
