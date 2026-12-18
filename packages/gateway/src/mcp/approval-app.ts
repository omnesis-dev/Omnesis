// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The Omnesis approval card: an MCP App (`text/html;profile=mcp-app`) that a
 * client renders in a sandboxed frame beside `show_approval`'s result. It
 * draws the same review the portal and the apps show for a held answer, a
 * watch, a watch's task or a change of a watch's instructions, and lets the
 * owner approve or deny there.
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
 * Every string it shows comes from the gateway's view and is inserted as
 * text, never as markup.
 */

const STYLE = `
:root {
  color-scheme: light dark;
  --bg: var(--color-background-primary, #ffffff);
  --bg-2: var(--color-background-secondary, #f5f6f8);
  --fg: var(--color-text-primary, #1a1d21);
  --fg-2: var(--color-text-secondary, #545b66);
  --line: var(--color-border-primary, #dfe2e7);
  --accent: #2f6fd6;
  --on-accent: #ffffff;
  --ok: #1f8a4c;
  --radius: var(--border-radius-lg, 12px);
  --font: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
}
:root[data-theme="dark"] {
  --bg: var(--color-background-primary, #161b22);
  --bg-2: var(--color-background-secondary, #21262d);
  --fg: var(--color-text-primary, #e6edf3);
  --fg-2: var(--color-text-secondary, #aab6c5);
  --line: var(--color-border-primary, #30363d);
  --accent: #75b5ff;
  --on-accent: #0d1117;
  --ok: #65d98b;
}
* { box-sizing: border-box; }
html, body { margin: 0; background: transparent; }
body { font-family: var(--font); color: var(--fg); font-size: 14px; line-height: 1.45; }
.card {
  margin: 0; padding: 16px 18px; display: flex; flex-direction: column; gap: 12px;
  background: var(--bg); border: 1px solid var(--line); border-left: 3px solid var(--accent);
  border-radius: var(--radius);
}
.head { display: flex; align-items: center; gap: 10px; }
.mark { width: 22px; height: 22px; border-radius: 6px; background: var(--accent); flex: none;
  display: grid; place-items: center; color: var(--on-accent); font-weight: 700; font-size: 13px; }
.brand { font-size: 12px; color: var(--fg-2); }
h1 { margin: 0; font-size: 16px; line-height: 1.35; font-weight: 600; }
.requester { margin: 0; color: var(--fg-2); font-size: 13px; }
.summary { margin: 0; color: var(--fg-2); }
dl { margin: 0; display: flex; flex-direction: column; gap: 8px; }
.row { padding: 10px 12px; background: var(--bg-2); border-radius: 8px; }
dt, .label { font-size: 11px; font-weight: 700; letter-spacing: .07em; text-transform: uppercase; color: var(--fg-2); }
dd { margin: 2px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.reasons { margin: 0; padding-left: 18px; color: var(--fg-2); }
.reasons li + li { margin-top: 4px; }
.note { margin: 0; font-size: 13px; color: var(--fg-2); }
.answer { margin: 6px 0 0; max-height: 280px; overflow-y: auto; padding: 12px 14px; background: var(--bg-2); border-radius: 8px; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; line-height: 1.5; scrollbar-width: thin; scrollbar-color: var(--fg-2) transparent; }
.answer:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; }
button, .linkish {
  font: inherit; font-weight: 600; min-height: 36px; padding: 0 14px; border-radius: 8px; cursor: pointer;
  border: 1px solid var(--line); background: var(--bg); color: var(--fg);
}
button.primary { background: var(--accent); border-color: var(--accent); color: var(--on-accent); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.linkish { border: none; background: none; color: var(--accent); padding: 0; min-height: 0; text-decoration: underline; }
.outcome { margin: 0; font-weight: 600; }
.outcome.approved { color: var(--ok); }
.outcome.denied, .outcome.expired { color: var(--fg-2); }
.settled { gap: 4px; padding: 12px 18px; }
.settled.approved { border-left-color: var(--ok); }
.settled.denied, .settled.expired { border-left-color: var(--line); }
.settled .note { overflow-wrap: anywhere; }
.expires { font-size: 12px; color: var(--fg-2); }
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
    return minutes < 90 ? "Expires in " + minutes + " min" : "Expires in " + Math.round(minutes / 60) + " h";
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
      root.appendChild(el("section", { class: "card", "aria-busy": "true" }, [el("p", { class: "note", text: "Loading the approval…" })]));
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
    const card = el("section", { class: "card", "aria-labelledby": "title" });
    card.appendChild(el("div", { class: "head" }, [el("div", { class: "mark", "aria-hidden": "true", text: "O" }), el("span", { class: "brand", text: "Omnesis approval" })]));
    card.appendChild(el("h1", { id: "title", text: view.title }));
    card.appendChild(el("p", { class: "requester", text: "Asked by " + view.requester }));
    card.appendChild(el("p", { class: "summary", text: view.summary }));
    const list = el("dl");
    for (const detail of view.details) list.appendChild(el("div", { class: "row" }, [el("dt", { text: detail.label }), el("dd", { text: detail.value })]));
    card.appendChild(list);
    if (view.reasons.length) {
      card.appendChild(el("div", {}, [el("span", { class: "label", text: "Why Omnesis asks" }), el("ul", { class: "reasons" }, view.reasons.map((reason) => el("li", { text: reason })))]));
    }
    if (state.heldAnswer) {
      card.appendChild(el("div", {}, [
        el("span", { class: "label", id: "answer-label", text: "The answer Omnesis would share" }),
        // Focusable so a keyboard can scroll a long answer.
        el("div", { class: "answer", tabindex: "0", role: "region", "aria-labelledby": "answer-label", text: state.heldAnswer }),
      ]));
    } else if (view.answerHeldInOmnesis) {
      const read = state.omnesisUrl ? el("button", { class: "linkish", type: "button", text: "Read the held answer in Omnesis", onclick: () => openLink(state.omnesisUrl) }) : null;
      card.appendChild(el("p", { class: "note" }, [document.createTextNode("The answer itself stays in Omnesis until you share it. "), read]));
    }
    if (busy) {
      card.appendChild(el("p", { class: "note", role: "status", text: "Sending your decision…" }));
    } else {
      if (linkOnly) {
        card.appendChild(el("p", { class: "note", text: view.passkeyRequired ? "Approving this needs your passkey, on the Omnesis approval page." : state.linkUrl ? "Decide on the Omnesis approval page." : "Decide in the Omnesis app or the portal." }));
        const actions = el("div", { class: "actions" });
        if (state.linkUrl) actions.appendChild(el("button", { class: "primary", type: "button", text: "Open approval page", onclick: () => openLink(state.linkUrl) }));
        if (view.passkeyRequired && decides) actions.appendChild(el("button", { type: "button", text: view.denyLabel, onclick: () => decide("deny") }));
        card.appendChild(actions);
      } else {
        const approve = el("button", { class: "primary", type: "button", text: view.approveLabel, onclick: () => decide("approve") });
        const deny = el("button", { type: "button", text: view.denyLabel, onclick: () => decide("deny") });
        card.appendChild(el("div", { class: "actions" }, [approve, deny]));
      }
      const expires = expiresText(view.expiresAt);
      if (expires) card.appendChild(el("span", { class: "expires", text: expires }));
    }
    if (outcomeText) card.appendChild(el("p", { class: "note", role: "status", text: outcomeText }));
    root.appendChild(card);
    resize();
  }

  // A decision is final: a host that hands the card its first result again
  // does not bring the buttons back.
  function adopt(result) {
    const next = result && result._meta && result._meta[STATE_KEY];
    if (next) {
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
    state = { ...state, heldAnswer: null, decisionNonce: null, view: { ...state.view, status } };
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
<script>${SCRIPT}</script>
</body>
</html>
`;
