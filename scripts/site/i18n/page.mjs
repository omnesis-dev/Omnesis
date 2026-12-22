// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Finds the translatable strings of an HTML page and replaces them in place.
 *
 * A segment is a run of inline content inside a block element, so a sentence
 * with links and emphasis stays one string. A run that has no words of its own,
 * only elements, is split into those elements. Code blocks, terminal bodies and
 * the logo are never segments.
 */
import { parse } from "parse5";
import { decodeText, escapeText, LITERAL_TAGS } from "./message.mjs";

const INLINE = new Set(
  "a abbr b bdi br cite code data del dfn em i img ins kbd mark q s samp small span strong sub sup svg time u var wbr".split(
    " ",
  ),
);
const SKIPPED_TAGS = new Set(["script", "style", "pre", "template", "noscript"]);
const SKIPPED_CLASSES = ["term-body", "nav-logo", "lang-switch"];
const EMPTY_TAGS = new Set(["br", "img", "svg", "wbr"]);
const TEXT_ATTRIBUTES = [
  "aria-label",
  "aria-description",
  "alt",
  "title",
  "placeholder",
  "data-label",
  "data-copy-label",
];
const META_TEXT = new Set([
  "description",
  "og:title",
  "og:description",
  "twitter:title",
  "twitter:description",
]);

export const attribute = (node, name) => node.attrs?.find((a) => a.name === name)?.value;
export const hasClass = (node, name) =>
  (attribute(node, "class") ?? "").split(/\s+/).includes(name);
const isElement = (node) => typeof node.tagName === "string";
const hasWords = (text) => /\p{L}/u.test(text);
/** A lone address, path or file name, which reads the same in every language. */
const isIdentifier = (text) => /^\S+$/.test(text) && /[/@_]|\.\w/.test(text);
const needsTranslation = (message) => {
  const text = message.replace(/<[^>]*>/g, "").trim();
  return hasWords(text) && !isIdentifier(text);
};

export function* elements(node) {
  for (const child of node.childNodes ?? []) {
    if (!isElement(child)) continue;
    yield child;
    yield* elements(child);
  }
}

const skipped = (el) =>
  SKIPPED_TAGS.has(el.tagName) || SKIPPED_CLASSES.some((name) => hasClass(el, name));

const isInline = (node) =>
  !isElement(node) ||
  (INLINE.has(node.tagName) &&
    !skipped(node) &&
    (node.tagName === "svg" || (node.childNodes ?? []).every(isInline)));

const textContent = (node) =>
  node.nodeName === "#text" ? node.value : (node.childNodes ?? []).map(textContent).join("");

/** Serializes a run to the tagged form, remembering which element each tag is. */
function encode(nodes) {
  const tokens = new Map();
  const walk = (list) =>
    list
      .map((node) => {
        if (node.nodeName === "#text") return escapeText(node.value);
        if (!isElement(node)) return "";
        const tag = `${node.tagName}${tokens.size + 1}`;
        const opaque =
          EMPTY_TAGS.has(node.tagName) ||
          attribute(node, "translate") === "no" ||
          (LITERAL_TAGS.has(node.tagName) && (node.childNodes ?? []).some(isElement));
        tokens.set(tag, node);
        return opaque ? `<${tag}/>` : `<${tag}>${walk(node.childNodes)}</${tag}>`;
      })
      .join("");
  const message = walk(nodes)
    .replace(/[ \t\n\r\f]+/g, " ")
    .trim();
  return { message, tokens };
}

/** Whether the text a translator would see outside literal elements has words. */
const translatable = (nodes) =>
  nodes.some((node) =>
    node.nodeName === "#text"
      ? hasWords(node.value)
      : isElement(node) &&
        !LITERAL_TAGS.has(node.tagName) &&
        node.tagName !== "svg" &&
        translatable(node.childNodes ?? []),
  );

function runSlots(container, out) {
  let run = [];
  const flush = () => {
    const nodes = run;
    run = [];
    if (nodes.some((n) => n.nodeName === "#text" && hasWords(n.value))) {
      const encoded = translatable(nodes) && encode(nodes);
      if (encoded && needsTranslation(encoded.message))
        out.push({ kind: "html", parent: container, nodes, ...encoded });
      return;
    }
    for (const node of nodes) {
      if (isElement(node) && !LITERAL_TAGS.has(node.tagName) && node.tagName !== "svg")
        runSlots(node, out);
    }
  };
  for (const child of container.childNodes ?? []) {
    if (isElement(child) && !isInline(child)) {
      flush();
      if (!skipped(child)) runSlots(child, out);
    } else {
      run.push(child);
    }
  }
  flush();
}

/** Every `tr("…")` literal in a script: the strings it looks up at runtime. */
export function scriptStrings(source) {
  return [...source.matchAll(/\btr\(\s*("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/g)].map((m) =>
    m[1][0] === '"'
      ? JSON.parse(m[1])
      : JSON.parse(`"${m[1].slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"')}"`),
  );
}

/**
 * The page's parsed document and its translatable slots, each with the English
 * `message` that keys it, plus the strings its inline scripts look up.
 */
export function readPage(html) {
  const document = parse(html);
  const slots = [];
  const runtime = [];
  for (const el of elements(document)) {
    if (el.tagName === "script") {
      const source = textContent(el);
      if (attribute(el, "type") === "application/ld+json") {
        const data = JSON.parse(source);
        if (data.description)
          slots.push({ kind: "json", node: el, data, message: data.description });
      } else {
        runtime.push(...scriptStrings(source));
      }
      continue;
    }
    if (el.tagName === "style") continue;
    const names =
      el.tagName === "meta"
        ? META_TEXT.has(attribute(el, "name") ?? attribute(el, "property"))
          ? ["content"]
          : []
        : TEXT_ATTRIBUTES;
    for (const name of names) {
      const value = attribute(el, name);
      if (value && needsTranslation(value))
        slots.push({ kind: "attribute", node: el, name, message: value });
    }
  }
  runSlots(document, slots);
  return { document, slots, runtime };
}

/** Every English string of a page, in reading order. */
export function pageMessages(html) {
  const { slots, runtime } = readPage(html);
  return [...slots.map((slot) => slot.message), ...runtime];
}

const textNode = (value, parentNode) => ({ nodeName: "#text", value, parentNode });

/** Rebuilds DOM nodes from a parsed translation and the run's own elements. */
function decode(parsed, tokens, parentNode) {
  return parsed.map((part) => {
    if (part.text !== undefined) return textNode(part.text, parentNode);
    const source = tokens.get(part.tag);
    const clone = { ...source, parentNode };
    if (!part.selfClosing && !LITERAL_TAGS.has(source.tagName))
      clone.childNodes = decode(part.children, tokens, clone);
    return clone;
  });
}

/** Writes `translated(message)` into every slot it returns a value for. */
export function applyTranslations(slots, translated, parseMessage) {
  const setText = (node, value) => {
    node.childNodes = [textNode(value, node)];
  };
  // Attributes first: rebuilding a run copies its elements' attributes.
  for (const slot of slots) {
    const found = slot.kind === "html" ? undefined : translated(slot.message);
    if (found === undefined) continue;
    const value = decodeText(found);
    if (slot.kind === "attribute") slot.node.attrs.find((a) => a.name === slot.name).value = value;
    else
      setText(
        slot.node,
        JSON.stringify({ ...slot.data, description: value }).replace(/</g, "\\u003c"),
      );
  }
  for (const slot of slots) {
    if (slot.kind !== "html") continue;
    const value = translated(slot.message);
    if (value === undefined) continue;
    const { parent, nodes, tokens } = slot;
    const edge = (node, pattern) =>
      node.nodeName === "#text" && pattern.test(node.value) ? [textNode(" ", parent)] : [];
    parent.childNodes.splice(
      parent.childNodes.indexOf(nodes[0]),
      nodes.length,
      ...edge(nodes[0], /^\s/),
      ...decode(parseMessage(value), tokens, parent),
      ...edge(nodes.at(-1), /\s$/),
    );
  }
}
