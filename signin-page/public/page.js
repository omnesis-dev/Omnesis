// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { PROVIDERS } from "./providers.js";
import { finish, handOver, start } from "./rules.js";

function show(id) {
  for (const section of document.querySelectorAll("main > section")) {
    section.hidden = section.id !== id;
  }
}

/** Browsers that block site storage throw on touching it. */
function storageOf(view) {
  try {
    const { localStorage } = view;
    localStorage.setItem("signin-probe", "1");
    localStorage.removeItem("signin-probe");
    return localStorage;
  } catch {
    return null;
  }
}

function open() {
  const storage = storageOf(window);
  if (!storage) return show("no-storage");
  const next = start({
    hash: location.hash,
    returnAddress: new URL("return", location.href).toString(),
    providers: PROVIDERS,
    storage,
    now: Date.now(),
  });
  if (next) location.replace(next);
  else show("bad-link");
}

/** The page as {@link handOver} watches it. */
const view = {
  seen: () => document.visibilityState === "visible" && document.hasFocus(),
  onChange(listener) {
    window.addEventListener("focus", listener);
    window.addEventListener("pageshow", listener);
    document.addEventListener("visibilitychange", listener);
  },
};

function showLost(address) {
  const field = document.getElementById("address");
  field.value = address;
  document.getElementById("copy").addEventListener("click", () => {
    field.select();
    void navigator.clipboard.writeText(address);
  });
  show("lost");
}

function come() {
  const address = location.href;
  const storage = storageOf(window);
  const result = storage
    ? finish({ search: location.search, storage, now: Date.now() })
    : { kind: "lost" };
  if (result.kind === "empty") return show("bad-link");
  // The code is spent once and within minutes, but it need not stay in the
  // browser's history.
  history.replaceState(null, "", location.pathname);
  if (result.kind === "lost") return showLost(address);
  const link = document.getElementById("continue");
  link.href = result.url;
  show("continue-section");
  const tap = handOver({
    result,
    storage,
    view,
    go: (url) => location.replace(url),
    lost: () => showLost(address),
  });
  link.addEventListener("click", (event) => {
    event.preventDefault();
    tap();
  });
}

if (/\/return$/.test(location.pathname)) come();
else open();
