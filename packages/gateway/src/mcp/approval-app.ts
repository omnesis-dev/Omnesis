// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { APPROVAL_APP_MARKDOWN } from "./approval-app-markdown.js";

/**
 * The Omnesis approval card: an MCP App (`text/html;profile=mcp-app`) that a
 * client renders in a sandboxed frame beside `show_approval`'s result. It
 * draws the same review the portal and the apps show for a held answer, a
 * watch, a watch's task or a change of a watch's instructions, and lets the
 * owner approve or deny there. A held answer shows beside the sources released
 * with it, so the owner sees everything approving would share.
 *
 * It is one self-contained document: no network access of its own, no
 * external scripts or fonts. It speaks to the host only through the MCP Apps
 * `postMessage` protocol: `ui/initialize`, the tool result it is rendered
 * for, `tools/call` for `decide_approval` and `approval_state`, and
 * `ui/open-link` for the approval page and Omnesis. While a decision waits it
 * reads the approval's state every few seconds, so a decision made on the
 * owner's phone or in the portal shows on the card too. Once decided, the
 * card folds into one line saying what was decided.
 *
 * Every string it shows comes from the gateway and is inserted as text, never
 * as markup; the answer's Markdown is drawn from elements the card creates
 * (`approval-app-markdown.ts`). The only images are the sources' logos, which
 * come with the result as data URIs.
 */

const STYLE = `
:root {
  color-scheme: light dark;
  --bg: var(--color-background-primary, #ffffff);
  --bg-2: var(--color-background-secondary, #f5f6f8);
  --fg: var(--color-text-primary, #1a1d21);
  --fg-2: var(--color-text-secondary, #545b66);
  --line: var(--color-border-primary, #dfe2e7);
  --hover: rgba(0, 0, 0, .05);
  --accent: #2563c9;
  --on-accent: #ffffff;
  --ok: #1f8a4c;
  --radius: var(--border-radius-lg, 16px);
  --font: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
}
:root[data-theme="dark"] {
  --bg: var(--color-background-primary, #161b22);
  --bg-2: var(--color-background-secondary, #21262d);
  --fg: var(--color-text-primary, #e6edf3);
  --fg-2: var(--color-text-secondary, #aab6c5);
  --line: var(--color-border-primary, #30363d);
  --hover: rgba(255, 255, 255, .07);
  --accent: #85b4ff;
  --on-accent: #0b1220;
  --ok: #65d98b;
}
* { box-sizing: border-box; min-width: 0; }
html, body { margin: 0; background: transparent; }
body { font-family: var(--font); color: var(--fg); font-size: 14px; line-height: 1.5; }
p { margin: 0; }
.card { container-type: inline-size; overflow: hidden; background: var(--bg); border: 1px solid var(--line); border-radius: var(--radius); }
.top { display: flex; gap: 12px; padding: 18px 20px 16px; }
.mark { flex: none; width: 34px; height: 34px; border-radius: 10px; background: var(--accent); color: var(--on-accent);
  display: grid; place-items: center; font-weight: 750; font-size: 16px; }
h1 { margin: 0; font-size: 17px; line-height: 1.3; font-weight: 620; letter-spacing: -.01em; overflow-wrap: anywhere; }
.asked, .about { margin-top: 3px; color: var(--fg-2); overflow-wrap: anywhere; }
.about { font-size: 12.5px; }
.body { display: grid; grid-template-columns: minmax(0, 1fr); border-block: 1px solid var(--line); }
.body.sourced { grid-template-columns: minmax(0, 1fr) 272px; }
.answer, .rail { max-height: 300px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
.answer { padding: 16px 20px; font-size: 15px; line-height: 1.6; overflow-wrap: anywhere; }
.answer > * { margin: 0 0 10px; }
.answer > :last-child { margin-bottom: 0; }
.answer ul, .answer ol { padding-left: 20px; }
.answer li > ul, .answer li > ol { margin: 4px 0 0; }
.answer li + li { margin-top: 4px; }
.answer a { color: var(--accent); text-underline-offset: 2px; }
.answer .dest { color: var(--fg-2); font-size: 12.5px; }
.answer code { font: 13px/1.5 var(--font-mono, ui-monospace, Menlo, Consolas, monospace); background: var(--bg-2); border-radius: 4px; padding: 1px 4px; }
.answer pre { padding: 10px 12px; background: var(--bg-2); border-radius: 8px; overflow-x: auto; }
.answer pre code { padding: 0; background: none; white-space: pre; }
.answer blockquote { padding-left: 12px; border-left: 3px solid var(--line); color: var(--fg-2); }
.answer blockquote > * + * { margin-top: 8px; }
.answer hr { border: 0; border-top: 1px solid var(--line); }
.answer .table { overflow-x: auto; }
.answer table { border-collapse: collapse; font-size: 14px; }
.answer th, .answer td { padding: 5px 10px 5px 0; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); overflow-wrap: normal; }
.rail { padding: 0 8px 10px; background: var(--bg-2); border-left: 1px solid var(--line); }
h2 { position: sticky; top: 0; z-index: 1; margin: 0 -8px; padding: 14px 18px 8px; display: flex; justify-content: space-between;
  background: var(--bg-2); font-size: 13px; font-weight: 600; color: var(--fg-2); }
.rail ul { list-style: none; margin: 0; padding: 0; }
.src { display: grid; grid-template-columns: 30px minmax(0, 1fr); gap: 10px; width: 100%; padding: 8px 10px; min-height: 0;
  border: 0; border-radius: 10px; background: none; color: inherit; font: inherit; font-weight: 400; text-align: left; }
button.src:hover { background: var(--hover); }
button.src:hover .name { text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 2px; }
.tile { width: 30px; height: 30px; border-radius: 8px; background: var(--bg); box-shadow: 0 0 0 1px var(--line);
  display: grid; place-items: center; color: var(--fg-2); font-size: 13px; font-weight: 650; }
.tile img { display: block; width: 20px; height: 20px; object-fit: contain; }
.name { display: block; font-size: 13.5px; line-height: 1.35; font-weight: 550; overflow-wrap: anywhere; }
.from { display: block; margin-top: 2px; font-size: 12.5px; line-height: 1.35; color: var(--fg-2); }
.day { white-space: nowrap; }
.fade { position: sticky; bottom: -10px; height: 24px; margin: -6px -8px -10px; pointer-events: none; background: linear-gradient(transparent, var(--bg-2)); }
dl { margin: 0; padding: 16px 20px; display: flex; flex-direction: column; gap: 12px; }
dt { font-size: 12.5px; color: var(--fg-2); }
dd { margin: 1px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.foot { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 14px 20px; }
.foot .note { flex: 1 1 100%; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
button { font: inherit; font-weight: 600; min-height: 40px; padding: 0 18px; border-radius: 999px; cursor: pointer;
  border: 1px solid var(--line); background: none; color: var(--fg); }
button.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
button:focus-visible, .answer:focus-visible, .answer a:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.actions button:focus-visible { outline-offset: 2px; }
button.linkish { min-height: 0; padding: 0; border: 0; color: var(--accent); text-decoration: underline; text-underline-offset: 2px; }
.note { font-size: 13px; color: var(--fg-2); }
.held { padding: 16px 20px; }
.fine { flex: 1 1 180px; text-align: right; font-size: 12.5px; color: var(--fg-2); }
.settled, .loading { padding: 14px 20px; }
.outcome { font-weight: 600; }
.outcome.approved { color: var(--ok); }
.outcome.denied, .outcome.expired { color: var(--fg-2); }
.settled .note { margin-top: 3px; overflow-wrap: anywhere; }
@container (max-width: 559px) {
  .body.sourced { grid-template-columns: minmax(0, 1fr); }
  .rail { max-height: 232px; border-left: 0; border-top: 1px solid var(--line); }
  .top, .answer, dl, .foot, .held { padding-inline: 16px; }
  h2 { padding-inline: 16px; }
  .actions { flex: 1 1 100%; }
  .actions button { flex: 1; }
  .fine { flex-basis: 100%; text-align: center; }
}
`;

const SCRIPT = `
(() => {
  const STATE_KEY = "dev.omnesis/approval";
  const STATUSES = ["pending", "approved", "denied", "expired"];
  const POLL_MS = 4000;
  const POLL_MAX_MS = 60000;
  const POLL_FAILURES = 3;
  let nextId = 1;
  const waiting = new Map();
  let state = null;
  let busy = false;
  let poll = null;
  let pollDelay = POLL_MS;
  let failures = 0;
  let outcomeText = null;
  // Logos come with the first result only.
  let icons = {};

  const root = document.getElementById("root");
  const post = (message) => window.parent.postMessage(message, "*");
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    post({ jsonrpc: "2.0", id, method, params });
  });
  const notify = (method, params) => post({ jsonrpc: "2.0", method, params });

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (key === "text") node.textContent = value;
      else if (key === "onclick") node.addEventListener("click", value);
      else node.setAttribute(key, value);
    }
    for (const child of children || []) if (child) node.appendChild(child);
    return node;
  }

  function theme(context) {
    if (!context) return;
    if (context.theme) document.documentElement.dataset.theme = context.theme;
    const vars = context.styles && context.styles.variables;
    if (vars) for (const [name, value] of Object.entries(vars))
      if (typeof value === "string" && name.startsWith("--")) document.documentElement.style.setProperty(name, value);
  }

  function openLink(url) {
    if (url) request("ui/open-link", { url }).catch(() => {});
  }

  function expiresText(at) {
    if (!at) return null;
    const minutes = Math.round((at - Date.now()) / 60000);
    if (minutes <= 0) return null;
    return minutes < 90 ? minutes + " min left" : Math.round(minutes / 60) + " h left";
  }

  const settled = () => Boolean(state) && state.view.status !== "pending";

  // What was decided, in one line: the review itself is no longer needed.
  function outcomeWords(view) {
    if (view.status === "expired") return "This approval expired";
    if (view.kind !== "answer") return view.status === "approved" ? "Approved" : "Denied";
    return view.status === "approved" ? "Answer shared with " + view.requester : "Answer not shared";
  }

  function renderSettled(view) {
    const question = view.kind === "answer" ? view.details.find((detail) => detail.label === "Question") : null;
    return el("section", { class: "card settled " + view.status }, [
      el("p", { class: "outcome " + view.status, role: "status", text: outcomeWords(view) }),
      el("p", { class: "note", text: question ? question.value : view.title }),
      outcomeText ? el("p", { class: "note", text: outcomeText }) : null,
    ]);
  }

  function render() {
    root.textContent = "";
    if (!state) {
      root.appendChild(el("section", { class: "card loading", "aria-busy": "true" }, [el("p", { class: "note", text: "Loading the approval…" })]));
      return;
    }
    const view = state.view;
    if (settled()) {
      root.appendChild(renderSettled(view));
      resize();
      return;
    }
    const decides = Boolean(state.decisionNonce);
    const linkOnly = !decides || view.passkeyRequired;
    const isAnswer = view.kind === "answer";
    const question = isAnswer ? view.details.find((detail) => detail.label === "Question") : null;
    const card = el("section", { class: "card", "aria-labelledby": "title" });
    card.appendChild(el("div", { class: "top" }, [
      el("div", { class: "mark", "aria-hidden": "true", text: "O" }),
      el("div", {}, [
        el("h1", { id: "title", text: view.title }),
        el("p", { class: "asked", text: question ? "“" + question.value + "”" : "Asked by " + view.requester }),
        ...(isAnswer ? view.details.filter((detail) => detail !== question).map((detail) => el("p", { class: "about", text: detail.label + ": " + detail.value })) : [el("p", { class: "about", text: view.summary })]),
      ]),
    ]));
    card.appendChild(body(view, isAnswer));
    card.appendChild(foot(view, decides, linkOnly));
    root.appendChild(card);
    resize();
  }

  function body(view, isAnswer) {
    if (!isAnswer) return el("div", { class: "body" }, [el("dl", {}, view.details.map((detail) => el("div", {}, [el("dt", { text: detail.label }), el("dd", { text: detail.value })])))]);
    if (state.heldAnswer) {
      const sources = state.heldSources || [];
      return el("div", { class: sources.length ? "body sourced" : "body" }, [
        // Focusable so a keyboard can scroll a long answer.
        el("div", { class: "answer", tabindex: "0", role: "region", "aria-label": "The answer Omnesis would share" }, markdown(state.heldAnswer, openLink)),
        sources.length ? rail(sources) : null,
      ]);
    }
    const read = state.omnesisUrl ? el("button", { class: "linkish", type: "button", text: "Read it in Omnesis", onclick: () => openLink(state.omnesisUrl) }) : null;
    return el("div", { class: "body" }, [el("p", { class: "note held" }, [document.createTextNode("The answer and its sources stay in Omnesis until you share them. "), read])]);
  }

  function day(timestamp) {
    const at = new Date(timestamp);
    return Number.isNaN(at.getTime()) ? timestamp : at.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }

  // Every document whose title, date and links go out with the answer.
  function rail(sources) {
    return el("aside", { class: "rail", "aria-label": "Sources shared with the answer" }, [
      el("h2", {}, [el("span", { text: "Sources also shared" }), el("span", { text: String(sources.length) })]),
      el("ul", {}, sources.map((source) => el("li", {}, [sourceRow(source)]))),
      el("div", { class: "fade", "aria-hidden": "true" }),
    ]);
  }

  function sourceRow(source) {
    const web = /^https?:\\/\\//i.test(source.url || "");
    const link = source.url || source.appUrl;
    const letter = (source.source || "?").slice(0, 1).toUpperCase();
    const tile = el("span", { class: "tile", "aria-hidden": "true" });
    if (icons[source.sourceType]) {
      const logo = el("img", { alt: "", src: icons[source.sourceType] });
      logo.addEventListener("error", () => { tile.textContent = letter; });
      tile.appendChild(logo);
    } else tile.textContent = letter;
    const from = el("span", { class: "from" }, [
      document.createTextNode(source.source),
      source.timestamp ? document.createTextNode(" · ") : null,
      source.timestamp ? el("span", { class: "day", text: day(source.timestamp) }) : null,
      link && !web ? document.createTextNode(" · app link") : null,
    ]);
    return el(web ? "button" : "div", {
      class: "src",
      ...(web ? { type: "button", onclick: () => openLink(source.url) } : {}),
      ...(link ? { title: link } : {}),
    }, [tile, el("span", {}, [el("span", { class: "name", text: source.title || "Untitled" }), from])]);
  }

  function foot(view, decides, linkOnly) {
    const node = el("div", { class: "foot" });
    if (busy) {
      node.appendChild(el("p", { class: "note", role: "status", text: "Sending your decision…" }));
      return node;
    }
    const actions = el("div", { class: "actions" });
    if (linkOnly) {
      node.appendChild(el("p", { class: "note", text: view.passkeyRequired ? "Approving this needs your passkey, on the Omnesis approval page." : state.linkUrl ? "Review and decide on the Omnesis approval page." : "Decide in the Omnesis app or the portal." }));
      if (state.linkUrl) actions.appendChild(el("button", { class: "primary", type: "button", text: "Open approval page", onclick: () => openLink(state.linkUrl) }));
      if (view.passkeyRequired && decides) actions.appendChild(el("button", { type: "button", text: view.denyLabel, onclick: () => decide("deny") }));
    } else {
      actions.appendChild(el("button", { class: "primary", type: "button", text: view.approveLabel, onclick: () => decide("approve") }));
      actions.appendChild(el("button", { type: "button", text: view.denyLabel, onclick: () => decide("deny") }));
    }
    node.appendChild(actions);
    const why = view.reasons.length ? view.reasons.join(" ") : view.kind === "answer" ? "Your policy asks you first" : null;
    const left = expiresText(view.expiresAt);
    const fine = why && left ? why.replace(/[.]$/, "") + " · " + left : why || left;
    if (fine) node.appendChild(el("p", { class: "fine", text: fine }));
    if (outcomeText) node.appendChild(el("p", { class: "note", role: "status", text: outcomeText }));
    return node;
  }

  // A decision is final: a host that hands the card its first result again
  // does not bring the buttons back.
  function adopt(result) {
    const next = result && result._meta && result._meta[STATE_KEY];
    if (next) {
      if (next.sourceIcons) icons = next.sourceIcons;
      if (settled() && next.ticket === state.ticket && next.view.status === "pending") return true;
      const first = !state;
      state = next;
      if (settled()) stopPolling(); else if (first) refresh(); else startPolling();
      render();
      return true;
    }
    // Some hosts drop \`_meta\` from a card's own calls; the status still says enough.
    const status = result && result.structuredContent && result.structuredContent.status;
    if (!state || !STATUSES.includes(status)) return false;
    if (status !== "pending") settle(status); else startPolling();
    return true;
  }

  function settle(status) {
    state = { ...state, heldAnswer: null, heldSources: [], decisionNonce: null, view: { ...state.view, status } };
    stopPolling();
    render();
  }

  async function decide(decision) {
    if (busy || !state) return;
    busy = true; outcomeText = null; render();
    try {
      const result = await request("tools/call", { name: "decide_approval", arguments: { approvalTicket: state.ticket, decisionNonce: state.decisionNonce, revision: state.view.revision, decision } });
      const outcome = result && result.structuredContent && result.structuredContent.outcome;
      outcomeText = outcome === "resolved" ? null : (result.content && result.content[0] && result.content[0].text) || null;
      adopt(result);
    } catch (error) {
      if (!settled()) outcomeText = "Your decision could not be sent. You can decide in Omnesis.";
    } finally {
      busy = false; render();
    }
  }

  // Follows a decision made elsewhere. Each failed or empty read waits twice
  // as long; after a few, the card stops asking and points to Omnesis.
  async function refresh() {
    poll = null;
    if (!state) return;
    let result = null;
    try {
      result = await request("tools/call", { name: "approval_state", arguments: { approvalTicket: state.ticket } });
    } catch {}
    if (settled()) return;
    if (adopt(result)) { failures = 0; pollDelay = POLL_MS; return; }
    failures += 1;
    if (failures >= POLL_FAILURES) {
      outcomeText = "This card can no longer follow the approval. Decide in the Omnesis app or the portal.";
      render();
      return;
    }
    pollDelay = Math.min(pollDelay * 2, POLL_MAX_MS);
    schedule();
  }
  function schedule() { if (!poll) poll = setTimeout(refresh, pollDelay); }
  function startPolling() { if (failures < POLL_FAILURES) schedule(); }
  function stopPolling() { if (poll) { clearTimeout(poll); poll = null; } }

  let lastHeight = 0;
  function resize() {
    const height = Math.ceil(document.documentElement.getBoundingClientRect().height);
    if (height !== lastHeight) { lastHeight = height; notify("ui/notifications/size-changed", { height }); }
  }
  new ResizeObserver(resize).observe(document.documentElement);

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const message = event.data;
    if (!message || message.jsonrpc !== "2.0") return;
    if (message.id !== undefined && waiting.has(message.id) && !message.method) {
      const handlers = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) handlers.reject(message.error); else handlers.resolve(message.result);
      return;
    }
    switch (message.method) {
      case "ui/notifications/tool-result":
        adopt(message.params);
        break;
      case "ui/notifications/host-context-changed":
        theme(message.params);
        break;
      case "ui/resource-teardown":
        stopPolling();
        if (message.id !== undefined) post({ jsonrpc: "2.0", id: message.id, result: {} });
        break;
      default:
        if (message.id !== undefined && message.method) post({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
    }
  });

  // ChatGPT's Apps SDK hands the result over on window.openai instead.
  function fromOpenAi() {
    const openai = window.openai;
    if (openai && openai.toolResponseMetadata && openai.toolResponseMetadata[STATE_KEY]) adopt({ _meta: openai.toolResponseMetadata });
  }
  window.addEventListener("openai:set_globals", fromOpenAi);

  render();
  request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "Omnesis approval", version: "1.0.0" },
    appCapabilities: {},
  }).then((result) => {
    theme(result && result.hostContext);
    notify("ui/notifications/initialized", {});
  }).catch(() => {});
  fromOpenAi();
})();
`;

export const APPROVAL_APP_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Omnesis approval</title>
<style>${STYLE}</style>
</head>
<body>
<main id="root"></main>
<script>${APPROVAL_APP_MARKDOWN}${SCRIPT}</script>
</body>
</html>
`;
