// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";

/**
 * The form a segment takes in chunks and catalogs: text in which every element
 * is a numbered tag (`<a1>…</a1>`, `<br2/>`), so a translation can move an
 * element but cannot change its attributes or add markup. `&`, `<` and `>` in
 * running text are written as entities.
 */

/**
 * The short hash a segment goes by in chunks and catalogs. The letter keeps an
 * all-digit id from being ordered ahead of the other keys of a JSON object.
 */
export const messageId = (message) =>
  `s${createHash("sha256").update(message).digest("hex").slice(0, 10)}`;

/** Throws when two different segments share an id, which a catalog cannot hold. */
export function assertUniqueIds(messages, idOf = messageId) {
  const seen = new Map();
  for (const message of messages) {
    const id = idOf(message);
    if (seen.has(id) && seen.get(id) !== message)
      throw new Error(`Segments share the id ${id}: ${seen.get(id)} | ${message}`);
    seen.set(id, message);
  }
}

/** Elements whose content is copied from the English source, not translated. */
export const LITERAL_TAGS = new Set(["code", "kbd", "samp", "var"]);

const TOKEN = /<(\/?)([a-z][a-z0-9]*?[0-9]+)(\/?)>/g;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

export const escapeText = (text) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\u00a0/g, "&nbsp;");

export const decodeText = (text) =>
  text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name) => {
    if (name[0] !== "#") return ENTITIES[name] ?? whole;
    const code =
      name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });

/**
 * Parses a tagged segment into `{ text }` and `{ tag, selfClosing, children }`
 * nodes, throwing on a stray `<` or a tag that does not nest.
 */
export function parseMessage(message) {
  const root = { children: [] };
  const stack = [root];
  let last = 0;
  const text = (end) => {
    const raw = message.slice(last, end);
    if (raw.includes("<")) throw new Error('a "<" that is not a tag (write it as &lt;)');
    if (raw) stack.at(-1).children.push({ text: decodeText(raw) });
  };
  for (const match of message.matchAll(TOKEN)) {
    const [whole, closing, tag, selfClosing] = match;
    text(match.index);
    last = match.index + whole.length;
    if (closing) {
      if (selfClosing || stack.length === 1 || stack.at(-1).tag !== tag)
        throw new Error(`unbalanced </${tag}>`);
      stack.pop();
    } else {
      const node = { tag, selfClosing: !!selfClosing, children: [] };
      stack.at(-1).children.push(node);
      if (!selfClosing) stack.push(node);
    }
  }
  text(message.length);
  if (stack.length > 1) throw new Error(`<${stack.at(-1).tag}> is never closed`);
  return root.children;
}

const textOf = (node) => node.text ?? node.children.map(textOf).join("");

/** One line per element: its tag, what it sits in, and its content when literal. */
function shape(nodes, parent = "", out = []) {
  for (const node of nodes) {
    if (node.text !== undefined) continue;
    const literal = LITERAL_TAGS.has(node.tag.replace(/[0-9]+$/, ""));
    out.push(
      `${node.tag}${node.selfClosing ? "/" : ""} in ${parent || "the segment"}` +
        (literal ? ` containing ${JSON.stringify(textOf(node))}` : ""),
    );
    shape(node.children, node.tag, out);
  }
  return out;
}

const placeholders = (message) => [...message.matchAll(/\{[A-Za-z_]+\}/g)].map((m) => m[0]).sort();

/** Why `translation` cannot replace `source`, as a list; empty when it can. */
export function translationProblems(source, translation) {
  if (typeof translation !== "string" || !translation.trim()) return ["empty translation"];
  let from;
  let to;
  try {
    from = parseMessage(source);
  } catch {
    // An attribute or script string holding a literal "<": it has no tags to keep.
    return [];
  }
  try {
    to = parseMessage(translation);
  } catch (error) {
    return [error.message];
  }
  const problems = [];
  const expected = shape(from).sort();
  const actual = shape(to).sort();
  if (expected.join("\n") !== actual.join("\n"))
    problems.push(`tags differ: expected [${expected.join("; ")}], got [${actual.join("; ")}]`);
  if (placeholders(source).join() !== placeholders(translation).join())
    problems.push(`placeholders differ: expected [${placeholders(source).join(" ")}]`);
  if (source.includes("Omnesis") && !translation.includes("Omnesis"))
    problems.push('the name "Omnesis" is missing');
  return problems;
}
