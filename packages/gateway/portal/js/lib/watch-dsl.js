// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Watch DSL, as the portal reads it.
 *
 * The DSL itself is declared once, in zod, inside `@omnesis/watch` — which the
 * portal cannot import: it is served as static ES modules with no bundler, and
 * only the specifiers in the page's importmap resolve. So the parts needed to
 * *look at* a stored definition are mirrored here by hand: which node types are
 * trip-wires, which hold state between arm and fire, which report a branch
 * through `$fired_by`, and what one line of each node's configuration says.
 *
 * Mirrored rather than derived means it can drift from the runtime's table.
 * What keeps the drift honest is that an unrecognised node type is rendered as
 * itself — its raw type as the title, its fields in the pane, and no summary
 * invented on its behalf — so a definition carrying a node this file has never
 * heard of still appears on the canvas instead of vanishing from it.
 *
 * Everything here takes raw JSON straight off the wire, so every reader is
 * defensive: a field of the wrong type reads as absent rather than throwing.
 */

import { getLocale, t } from "./i18n.js";

/** The synthetic id the sink box carries. Real node ids are `[a-z][a-z0-9_]*`. */
export const WATCH_SINK_ID = "$sink";

/**
 * What each node type is, mirroring the runtime's `NODE_TRAITS`.
 *
 * `stateful: "by-shape"` means the DSL fields decide rather than the type — a
 * SQL node with no timer, no persistence and no level tracking evaluates
 * instantly and holds nothing.
 */
const NODE_TRAITS = {
  "source.document_event": { source: true, cancellable: false, firedBy: false, stateful: false },
  "source.document_item": { source: true, cancellable: false, firedBy: false, stateful: false },
  "source.analytics_row": { source: true, cancellable: false, firedBy: false, stateful: false },
  "source.open_loop": { source: true, cancellable: false, firedBy: false, stateful: false },
  "source.time": { source: true, cancellable: false, firedBy: false, stateful: false },
  "stateless.or": { source: false, cancellable: false, firedBy: true, stateful: false },
  "stateless.transform": { source: false, cancellable: false, firedBy: false, stateful: false },
  "stateful.collection": { source: false, cancellable: true, firedBy: false, stateful: true },
  "stateful.wait": { source: false, cancellable: true, firedBy: false, stateful: true },
  "stateful.and": { source: false, cancellable: true, firedBy: false, stateful: true },
  "stateful.threshold": { source: false, cancellable: true, firedBy: true, stateful: true },
  "stateful.sequence": { source: false, cancellable: true, firedBy: false, stateful: true },
  "stateful.cooldown": { source: false, cancellable: true, firedBy: false, stateful: true },
  "stateful.persistence": { source: false, cancellable: true, firedBy: false, stateful: true },
  sql: { source: false, cancellable: true, firedBy: false, stateful: "by-shape" },
  decision: { source: false, cancellable: false, firedBy: false, stateful: false },
  llm: { source: false, cancellable: true, firedBy: false, stateful: true },
};

/**
 * The traits of a node type, or null when this build has never heard of it.
 *
 * A null is a real answer: the canvas draws the node anyway and simply makes no
 * claim about what it does.
 */
export function watchNodeTraits(type) {
  return Object.hasOwn(NODE_TRAITS, type) ? NODE_TRAITS[type] : null;
}

/**
 * Whether a node is a trip-wire — no inputs, instantiated by the journal or a
 * timer. An unrecognised type is judged by its shape instead: a node carrying
 * no `inputs` has nothing upstream of it and sits on the top rank either way.
 */
export function isWatchSourceNode(node) {
  const traits = watchNodeTraits(node?.type);
  if (traits) return traits.source;
  return !isPlainObject(node?.inputs);
}

/** Whether a node holds an instance between arm and fire. */
export function isWatchNodeStateful(node) {
  const traits = watchNodeTraits(node?.type);
  if (!traits) return false;
  if (traits.stateful !== "by-shape") return traits.stateful;
  return (
    typeof node?.timer === "string"
    || typeof node?.persistence === "string"
    || node?.fire_on === "rising_edge"
  );
}

/** Whether `$n.<id>.$fired_by` means anything on this node — only branching ones. */
export function watchNodeReportsFiredBy(node) {
  return watchNodeTraits(node?.type)?.firedBy === true;
}

// ── Summaries ───────────────────────────────────────────────────────────────

/**
 * The one line of configuration that says what this node is watching for: the
 * source filter, the deadline, the threshold, the proposition's first words.
 *
 * Null when the node type is unrecognised, so nothing is asserted about a node
 * this build cannot read.
 *
 * `options` carries what a caller happens to know beyond the definition, each
 * member optional: `names`, a `Map` from a person id to that person's name;
 * `sourceLabel`, a function from a source id to the name the portal shows for
 * it; and `itemNoun`, a function from a source id to what that source calls
 * one of its items ("message", "note"), or null when it does not say. Without
 * them a person and a source read as the ids the definition wrote, and an item
 * reads as "item".
 */
export function watchNodeSummary(node, options = {}) {
  const summarize = Object.hasOwn(NODE_SUMMARIES, node?.type) ? NODE_SUMMARIES[node.type] : null;
  return summarize ? (summarize(node, options ?? {}) ?? null) : null;
}

const NODE_SUMMARIES = {
  "source.document_event": (node) => {
    const filter = node.filter ?? {};
    const parts = [textList(filter.source) ?? "any source"];
    const documentType = textList(filter.documentType);
    if (documentType) parts.push(documentType);
    if (filter.docId) parts.push(t("debug.watchPane.rowDocId"));
    if (typeof filter.title === "string") parts.push(t("debug.watchPane.rowDocTitle"));
    if (filter.bind?.role && filter.bind?.kind) parts.push(`${filter.bind.role} · ${filter.bind.kind}`);
    const events = textList(filter.event);
    if (events) parts.push(`on ${events}`);
    return parts.join(" · ");
  },
  "source.document_item": (node, options) => {
    const filter = isPlainObject(node.filter) ? node.filter : {};
    const sources = stringList(filter.source);
    const subject = [
      itemChangesPhrase(filter.changes, itemNoun(sources, options.itemNoun)),
      ...itemAuthorPhrases(filter.author, options.names),
      itemReplyPhrase(filter.replyTo),
    ]
      .filter((phrase) => phrase !== null)
      .join(" ");
    const label = typeof options.sourceLabel === "function" ? options.sourceLabel : null;
    const source = wordList(
      sources.map((id) => label?.(id) || id),
      "disjunction",
    );
    const parts = [source ? t("debug.watchItem.inSource", { subject, source }) : subject];
    const documentType = textList(filter.documentType);
    if (documentType) parts.push(documentType);
    if (filter.docId) parts.push(t("debug.watchPane.rowDocId"));
    if (typeof filter.title === "string") parts.push(t("debug.watchPane.rowDocTitle"));
    if (filter.bind?.role && filter.bind?.kind) parts.push(`${filter.bind.role} · ${filter.bind.kind}`);
    const required = wordList(stringList(filter.flags?.required).map(itemFlagLabel), "conjunction");
    if (required) parts.push(t("debug.watchItem.flagsRequired", { flags: required }));
    const forbidden = wordList(
      stringList(filter.flags?.forbidden).map(itemFlagLabel),
      "disjunction",
    );
    if (forbidden) parts.push(t("debug.watchItem.flagsForbidden", { flags: forbidden }));
    return parts.join(" · ");
  },
  "source.analytics_row": (node) => {
    const table = typeof node.table === "string" ? node.table : "a table";
    const ops = textList(node.op);
    const parts = [ops ? `${table} · on ${ops}` : table];
    if (typeof node.predicate === "string") parts.push("filtered");
    return parts.join(" · ");
  },
  "source.open_loop": (node) => {
    const ops = textList(node.op);
    const parts = [ops ? `open loops · on ${ops}` : "open loops"];
    const loopIds = Array.isArray(node.loop_ids) ? node.loop_ids.length : 0;
    if (loopIds > 0) parts.push(`${loopIds} named loop${loopIds === 1 ? "" : "s"}`);
    return parts.join(" · ");
  },
  "source.time": (node) => {
    if (typeof node.recurring === "string") return `every ${node.recurring}`;
    if (typeof node.one_off === "string") return `once, at ${node.one_off}`;
    return null;
  },
  "stateless.or": (node) => {
    const count = inputCount(node);
    return `fires on any of ${count} input${count === 1 ? "" : "s"}`;
  },
  "stateless.transform": (node) => firstWords(node.query),
  "stateful.wait": (node) =>
    typeof node.duration === "string" ? `${node.duration} after arming` :
    typeof node.until?.timestamp === "string" ? [node.until.timestamp, node.until.before && `− ${node.until.before}`,node.until.after && `+ ${node.until.after}`].filter(Boolean).join(" ") : null,
  "stateful.collection": (node) => firstWords(node.fire_when),
  "stateful.and": (node) => `every arm ${withinLabel(node.deadline)}`,
  "stateful.threshold": (node) => {
    const n = Number.isInteger(node.n) ? node.n : "?";
    return `${n} of ${inputCount(node)} arms ${withinLabel(node.deadline)}`;
  },
  "stateful.sequence": (node) => {
    const order = Array.isArray(node.order)
      ? node.order.filter((step) => typeof step === "string")
      : [];
    const steps = order.length > 0 ? order.join(" → ") : "in order";
    return `${steps} ${withinLabel(node.deadline)}`;
  },
  "stateful.cooldown": (node) =>
    typeof node.min_interval === "string" ? `at most once every ${node.min_interval}` : null,
  "stateful.persistence": (node) => {
    const events = Number.isInteger(node.min_events) ? node.min_events : "?";
    const duration = typeof node.duration === "string" ? node.duration : "the window";
    return `${events} arms within ${duration}`;
  },
  sql: (node) => firstWords(node.query),
  decision: (node) => firstWords(node.question),
  llm: (node) => {
    const proposition = firstWords(node.proposition);
    const mode = typeof node.mode === "string" ? node.mode : null;
    if (!proposition) return mode;
    return mode ? `${mode}: ${proposition}` : proposition;
  },
};

// ── Item nodes ──────────────────────────────────────────────────────────────

/**
 * The changes an item node listens to, in the order the DSL names them.
 *
 * A node that lists none listens to items being added, which is the DSL's own
 * default. A change this build has never heard of is kept as written.
 */
export function watchItemChanges(changes) {
  const listed = stringList(changes);
  return listed.length > 0 ? [...new Set(listed)] : ["added"];
}

/** "each new message", "each new or edited note": what arrives, and how. */
function itemChangesPhrase(changes, noun) {
  const listed = watchItemChanges(changes);
  const known = listed.every((change) => change === "added" || change === "edited");
  if (!known) {
    return t("debug.watchItem.eachOnChanges", { noun, changes: wordList(listed, "disjunction") });
  }
  if (listed.length === 2) return t("debug.watchItem.eachAddedOrEdited", { noun });
  return t(listed[0] === "edited" ? "debug.watchItem.eachEdited" : "debug.watchItem.eachAdded", {
    noun,
  });
}

/**
 * What one of these sources' items is called.
 *
 * The noun is the source's own, so it is used only when every source the node
 * names agrees on it; a node over a chat and a notebook watches "items".
 */
function itemNoun(sources, nounOf) {
  if (typeof nounOf === "function" && sources.length > 0) {
    const nouns = new Set(
      sources.map((source) => {
        const noun = nounOf(source);
        return typeof noun === "string" && noun.trim().length > 0 ? noun.trim() : null;
      }),
    );
    const [only] = nouns;
    if (nouns.size === 1 && only !== null) return only;
  }
  return t("debug.watchItem.noun");
}

/**
 * Who must have written the item: named people, the owner, or not the owner.
 *
 * `person` and `isSelf` are one predicate with two members, so both are said
 * when both are set — "from Maya Reeves not from me" is how the DSL writes
 * "Maya, and never my own".
 */
function itemAuthorPhrases(author, names) {
  if (!isPlainObject(author)) return [];
  const phrases = [];
  const people = wordList(
    stringList(author.person).map((id) => watchPersonName(id, names)),
    "disjunction",
  );
  if (people) phrases.push(t("debug.watchItem.fromPeople", { people }));
  if (author.isSelf === true) phrases.push(t("debug.watchItem.fromMe"));
  if (author.isSelf === false) phrases.push(t("debug.watchItem.notFromMe"));
  return phrases;
}

/** What the item must answer, or null when replies and non-replies both match. */
function itemReplyPhrase(replyTo) {
  if (replyTo === "self") return t("debug.watchItem.replyToMe");
  if (replyTo === "any") return t("debug.watchItem.replyToAny");
  return typeof replyTo === "string" && replyTo.length > 0
    ? t("debug.watchItem.replyToOther", { target: replyTo })
    : null;
}

const ITEM_FLAG_LABELS = {
  fromSelf: "debug.watchItem.flag.fromSelf",
  mentionsSelf: "debug.watchItem.flag.mentionsSelf",
  repliesToSelf: "debug.watchItem.flag.repliesToSelf",
  automated: "debug.watchItem.flag.automated",
  edited: "debug.watchItem.flag.edited",
  system: "debug.watchItem.flag.system",
};

/** An item flag in words. A flag this build has never heard of reads as itself. */
function itemFlagLabel(flag) {
  return Object.hasOwn(ITEM_FLAG_LABELS, flag) ? t(ITEM_FLAG_LABELS[flag]) : flag;
}

/**
 * A person id as the name a caller resolved for it, or as the id itself when
 * nothing did.
 */
export function watchPersonName(id, names = null) {
  const name = names instanceof Map ? names.get(id) : null;
  return typeof name === "string" && name.length > 0 ? name : id;
}

// ── Badges ──────────────────────────────────────────────────────────────────

/**
 * The properties that change how a node behaves, as short chips.
 *
 * Only the switches belong here — an enum, a count, an interval. Anything with
 * a body of its own (a query, a proposition, a filter) is the pane's job, and
 * a badge carrying it would be unreadable at box width.
 */
export function watchNodeBadges(node) {
  const badges = [];
  const add = (label, title) => badges.push({ label, title });

  if (typeof node?.on_collision === "string") {
    add(`collision: ${node.on_collision}`, COLLISION_MEANING[node.on_collision] ?? null);
  }
  if (Number.isInteger(node?.max_live_instances)) {
    add(
      `≤ ${node.max_live_instances} live`,
      "How many instances may be live under one key at once; an arm past the cap is dropped.",
    );
  }
  if (typeof node?.fire_on === "string") {
    add(
      node.fire_on === "rising_edge" ? "rising edge" : "every true",
      node.fire_on === "rising_edge"
        ? "Fires when the predicate becomes true, not for every evaluation it stays true."
        : "Fires on every evaluation where the predicate holds.",
    );
  }
  if (typeof node?.initial_level === "string") {
    add(
      node.initial_level === "assume_false" ? "assumes false" : "first observation",
      "What the level is taken to have been before the first evaluation.",
    );
  }
  if (Number.isInteger(node?.min_events)) {
    add(`≥ ${node.min_events} events`, "How many arms inside the window constitute 'kept firing'.");
  }
  if (typeof node?.min_interval === "string") {
    add(`≥ ${node.min_interval} apart`, "The quiet period this node holds after it fires.");
  }
  if (typeof node?.deadline === "string") {
    add(
      node.deadline === "infinite" ? "no deadline" : `deadline ${node.deadline}`,
      "How long the cell waits before it expires unfired.",
    );
  }
  if (typeof node?.timer === "string") {
    add(`re-runs every ${node.timer}`, "The interval the query is re-evaluated on until it settles.");
  }
  if (typeof node?.persistence === "string") {
    add(`holds ${node.persistence}`, "How long the predicate must keep holding before it fires.");
  }
  if (node?.backfill === "include") {
    add("includes backfill", "Rows a source replayed count too, not only ones it reported live.");
  }
  if (isPlainObject(node?.judge)) {
    if (node.type === "source.document_item") {
      add(t("debug.watchItem.judgedBadge"), t("debug.watchItem.judgedBadgeTitle"));
    } else {
      add(
        "judged",
        "Nomination is never firing: a judge decides every document this source recalls.",
      );
    }
  }
  return badges;
}

const COLLISION_MEANING = {
  reset: "A second arm restarts the live cell.",
  ignore: "A second arm is dropped while a cell is live.",
  spawn: "A second arm opens another live instance under the same key.",
  accumulate: "The cell outlives its firings and keeps taking arms.",
};

// ── Watch-level vocabulary ──────────────────────────────────────────────────

/** What a firing policy means, in the operator's terms. */
export function watchFiringPolicyLabel(policy) {
  if (policy === "once_ever") return "Once ever — the watch retires when it fires";
  if (policy === "stays_active") return "Stays active — it keeps watching after it fires";
  return "Unknown";
}

/**
 * Every sentence this watch puts to a model, attributed to the node that puts
 * it, including classification questions and inline source judgements.
 *
 * An installed watch stores no approved interpretation: what it was understood
 * to mean is not a field on the definition. These propositions are the nearest
 * thing to one, and they are the exact text a model is asked to decide, so the
 * pane shows them under their own node rather than as a summary of the watch.
 *
 * This is a developer surface. The watch's own page states what the operator
 * asked for and stops there: which sentences the compiler put to a model is
 * how the watch is built rather than what it does, and a reader who wants that
 * has the definition and this canvas.
 */
export function watchPropositions(definition) {
  const nodes = Array.isArray(definition?.nodes) ? definition.nodes : [];
  const found = [];
  for (const node of nodes) {
    if (!isPlainObject(node)) continue;
    if (typeof node.judge?.proposition === "string") {
      found.push({
        nodeId: node.id,
        kind: "judge",
        proposition: node.judge.proposition,
        outputSchema: isPlainObject(node.judge.output_schema) ? node.judge.output_schema : null,
      });
    }
    if (node.type === "decision" && typeof node.question === "string") {
      found.push({
        nodeId: node.id,
        kind: node.type,
        proposition: node.question,
        outputSchema: Object.fromEntries(stringList(node.labels).map((label) => [label, "number"])),
      });
    }
    if (node.type === "llm" && typeof node.proposition === "string") {
      found.push({
        nodeId: node.id,
        kind: typeof node.mode === "string" ? node.mode : "llm",
        proposition: node.proposition,
        outputSchema: isPlainObject(node.output_schema) ? node.output_schema : null,
      });
    }
  }
  return found;
}

/**
 * The delivery block's fields, structured for display, or null when the watch
 * delivers nowhere.
 *
 * Both spellings of the notify kind are accepted: the stored DSL is served
 * verbatim, so a watch written before the rename still says `ios-push`.
 */
export function watchDeliveryFields(delivery) {
  if (delivery?.kind === "omnesis-notify" || delivery?.kind === "ios-push") {
    return {
      kind: delivery.kind,
      fields: [
        ["Title", typeof delivery.title === "string" ? delivery.title : null],
        ["Body", typeof delivery.body === "string" ? delivery.body : null],
      ],
      note:
        typeof delivery.title === "string" || typeof delivery.body === "string"
          ? null
          : "No words were authored, so the runtime composes the banner from the request.",
    };
  }
  if (delivery?.kind === "agent-wake") {
    const bindings = watchWakeBindings(delivery);
    return {
      kind: "agent-wake",
      fields: [
        ["Integration", typeof delivery.integration === "string" ? delivery.integration : null],
        ["Instruction", typeof delivery.instruction === "string" ? delivery.instruction : null],
        // After the instruction, because that is what names them: a referent
        // read before the words that point at it is a value with no question.
        ...bindings.map(([name, referent]) => [`Referent · ${name}`, referent]),
      ],
      note:
        bindings.length > 0
          ? "The woken agent is handed these alongside the instruction; nothing here reads them."
          : null,
    };
  }
  if (delivery?.kind === "mcp-event") {
    return {
      kind: "mcp-event",
      fields: [
        ["Connection", typeof delivery.connection === "string" ? delivery.connection : null],
        ["Label", typeof delivery.label === "string" ? delivery.label : null],
      ],
      note: "The connected app that asked for this watch is told each firing through its event log.",
    };
  }
  return null;
}

/**
 * The referents an `agent-wake` block names, as `[name, referent]` pairs sorted
 * by name.
 *
 * Sorted because a map is unordered and a surface that printed them in
 * enumeration order would reshuffle the list on a rewrite that changed nothing.
 * Values that are not strings are dropped: the stored DSL is served verbatim,
 * so a block written by something that did not go through the schema can carry
 * anything, and a row reading `[object Object]` is worse than one absent.
 */
export function watchWakeBindings(delivery) {
  if (!isPlainObject(delivery?.bindings)) return [];
  return Object.entries(delivery.bindings)
    .filter(([, referent]) => typeof referent === "string" && referent.length > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// ── Shared readers ──────────────────────────────────────────────────────────

/** A `{component: expression}` key extractor as `(person, day)`. */
export function watchKeyLabel(key) {
  const components = watchKeyComponents(key);
  return components.length > 0 ? `(${components.join(", ")})` : null;
}

/** The component names of a key extractor, in declaration order. */
export function watchKeyComponents(key) {
  return isPlainObject(key) ? Object.keys(key) : [];
}

/** A string, or an array of them, as one comma-joined line. Null when neither. */
export function textList(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const items = value.filter((item) => typeof item === "string");
    return items.length > 0 ? items.join(", ") : null;
  }
  return null;
}

/** A string, or an array of them, as an array of its non-empty strings. */
export function stringList(value) {
  if (typeof value === "string") return value.length > 0 ? [value] : [];
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === "string" && item.length > 0);
}

/**
 * Words joined the way the active language joins a list: "a, b, or c" for a
 * `disjunction`, "a, b, and c" for a `conjunction`. Null for an empty list.
 */
function wordList(words, type) {
  if (words.length === 0) return null;
  return new Intl.ListFormat(getLocale(), { style: "long", type }).format(words);
}

export function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A deadline phrased for a summary line. */
function withinLabel(deadline) {
  if (deadline === "infinite") return "with no deadline";
  return typeof deadline === "string" ? `within ${deadline}` : "within its deadline";
}

/** The opening of a long piece of prose — a proposition, a query. */
function firstWords(text, limit = 9) {
  if (typeof text !== "string") return null;
  const collapsed = text.trim().replace(/\s+/g, " ");
  if (collapsed.length === 0) return null;
  const words = collapsed.split(" ");
  return words.length <= limit ? collapsed : `${words.slice(0, limit).join(" ")}…`;
}

/**
 * How many arms a node draws from.
 *
 * The arms are the inputs that can complete it: an edge declared `cancel` ends
 * a live cell rather than filling it, and a `broadcast` edge reaches every live
 * key rather than being one of the things counted. Counting either would print
 * a firing rule the runtime does not use — "2 of 3 arms" on a node the runtime
 * completes with two of two.
 */
function inputCount(node) {
  if (!isPlainObject(node?.inputs)) return 0;
  return Object.values(node.inputs).filter(
    (input) => isPlainObject(input) && input.role !== "cancel" && input.broadcast !== true,
  ).length;
}
