// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { marked, Renderer } from "marked";
import DOMPurify from "dompurify";
import { highlightJsonToHtml } from "./json-highlight.js";

// `marked` emits raw HTML found inside the source unchanged. The
// portal renders document bodies pulled from external sources (Gmail
// HTML, Notion pages, WhatsApp messages, Obsidian notes) — any of
// which can carry `<script>` / `<img onerror=…>` payloads. We pass
// the markdown through marked first (handles the markdown-shaped
// constructs), then through DOMPurify with a strict default policy
// (no scripts, no event handlers, no `javascript:` URLs) before the
// caller hands the result to `dangerouslySetInnerHTML`.
function isJsonContainer(text) {
  if (!/^\s*[\[{]/.test(text)) return false;
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object";
  } catch { return false; }
}

// A compiler may answer with the definition itself, without Markdown fences.
function markdownSource(content) {
  if (!isJsonContainer(content)) return content;
  const runs = content.match(/`+/g) ?? [];
  const fence = "`".repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), 3));
  return `${fence}json\n${content}\n${fence}`;
}

const jsonRenderer = new Renderer();
const renderCode = jsonRenderer.code;
jsonRenderer.code = function (token) {
  const language = (token.lang ?? "").trim().split(/\s+/)[0].toLowerCase();
  const isJson = language === "json" || (!language && isJsonContainer(token.text));
  return isJson
    ? `<pre><code class="language-json">${highlightJsonToHtml(token.text)}\n</code></pre>\n`
    : renderCode.call(this, token);
};
marked.use({ renderer: jsonRenderer });

marked.setOptions({
  breaks: true,
  gfm: true,
});

export function renderMarkdown(content, { blockImages = false, review = false } = {}) {
  if (!content) return "";
  const rawHtml = review
    ? marked.parse(sourceFor(content, review), { renderer: forReview(new Renderer()) })
    : marked.parse(markdownSource(content));
  return sanitizeMarkdown(rawHtml, blockImages || review);
}

function sanitizeMarkdown(rawHtml, blockImages = false) {
  return DOMPurify.sanitize(rawHtml, {
    USE_PROFILES: { html: true },
    ...(blockImages ? { FORBID_TAGS: ["img"] } : {}),
    // Keep it conservative — we intentionally drop any element /
    // attribute DOMPurify doesn't recognise as safe-by-default.
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
  });
}

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}

/** Characters that reorder the text around them, so an address could read as another one. */
const DIRECTION_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

/** The Markdown to draw; text under review loses the characters that could disguise it. */
function sourceFor(content, review) {
  const source = markdownSource(content);
  return review ? source.replace(DIRECTION_CONTROLS, "") : source;
}

/**
 * Draws text the owner reads to decide whether to share it, so nothing in it
 * stays out of sight: a link shows where it leads beside its words, an image
 * is named with its address instead of loaded, and HTML shows as written.
 */
function forReview(renderer) {
  renderer.code = jsonRenderer.code;
  const { link } = Renderer.prototype;
  renderer.link = function (token) {
    const drawn = link.call(this, token);
    return token.text === token.href
      ? drawn
      : `${drawn} <span class="markdown-destination">(${escapeHtml(token.href)})</span>`;
  };
  renderer.image = ({ href, text }) => escapeHtml(`[${text || "image"}] (${href})`);
  renderer.html = ({ text }) => escapeHtml(text);
  return renderer;
}

/** Copy targets originate only in parsed Markdown, never in raw HTML. */
export function renderCopyableMarkdown(
  content,
  { plainValueFences = false, blockImages = false, linkCodeUrls = false, review = false } = {},
) {
  if (!content) return { html: "", targets: [] };
  const targets = [];
  const renderer = new Renderer();
  renderer.code = jsonRenderer.code;
  if (review) forReview(renderer);
  for (const kind of ["codespan", "code"]) {
    const render = renderer[kind];
    renderer[kind] = function (token) {
      const id = `agent-value-${crypto.randomUUID()}`;
      // marked removes the final LF from fenced content, unless the content ends
      // in a blank line. Restore it in the payload while retaining marked's
      // indentation normalization.
      let text = token.text;
      const language = (token.lang ?? "").trim().split(/\s+/)[0].toLowerCase();
      const plain = kind === "code" && ["", "plain", "text", "txt", "plaintext"].includes(language)
        && !(!language && isJsonContainer(token.text));
      let closed = true;
      if (kind === "code") {
        if (!/^ {0,3}(?:`{3,}|~{3,})/.test(token.raw)) return render.call(this, token);
        const lines = token.raw.split("\n");
        const opening = lines
          .shift()
          .trimStart()
          .match(/^(`+|~+)/)[1];
        while (lines.at(-1) === "") lines.pop();
        const closing = lines.at(-1)?.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/)?.[1];
        closed = closing?.[0] === opening[0] && closing.length >= opening.length;
        if (!closed && !(plainValueFences && plain)) return render.call(this, token);
        if (closed) {
          lines.pop();
          if (lines.length > 0 && !text.endsWith("\n")) text += "\n";
        }
      }
      targets.push({ id, text, block: kind === "code", plain, closed });
      const code = render.call(this, token).replace("<code", `<code id="${id}"`);
      if (linkCodeUrls && kind === "codespan" && /^https?:\/\/\S+$/i.test(text)) {
        try {
          const href = new URL(text).href.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
          return `<a href="${href}">${code}</a>`;
        } catch { /* Invalid URLs remain copyable text. */ }
      }
      return code;
    };
  }
  return {
    html: sanitizeMarkdown(marked.parse(sourceFor(content, review), { renderer }), blockImages || review),
    targets,
  };
}
