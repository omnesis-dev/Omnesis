// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Talks to the Omnesis browser extension, when this browser has it, to bring a
// sign-in back from a `http://localhost` address this device cannot open. The
// extension sees the address the browser failed to load and hands it over; it
// answers only on the portal of the gateway it is paired with.

const SOURCE = "omnesis-sign-in";
const VERSION = 1;
const ANSWER_MS = 1500;

/**
 * Ask the extension to watch for the redirect of the sign-in at `url`.
 *
 * Resolves to `{ finish(outcome), cancel() }` once the extension is watching,
 * or to `null` when there is no extension, it speaks another version, or it
 * declined. `onReturned(address)` is called at most once.
 */
export function watchSignIn(url, onReturned, { view = window, answerMs = ANSWER_MS } = {}) {
  const id = [...view.crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const origin = view.location.origin;
  const post = (message) => view.postMessage({ source: SOURCE, id, ...message }, origin);

  return new Promise((resolve) => {
    let phase = "hello"; // hello | expect | watching | returned | over
    const stop = () => {
      phase = "over";
      view.removeEventListener("message", onMessage);
    };
    const giveUp = () => {
      if (phase === "expect") post({ type: "cancel" });
      stop();
      resolve(null);
    };
    const deadline = setTimeout(giveUp, answerMs);

    function onMessage(event) {
      if (event.source !== view || event.origin !== origin) return;
      const message = event.data;
      if (message?.source !== SOURCE || message.id !== id) return;
      if (message.type === "ready" && phase === "hello") {
        if (message.version !== VERSION) {
          clearTimeout(deadline);
          giveUp();
          return;
        }
        phase = "expect";
        post({ type: "expect", url });
      } else if (message.type === "expecting" && phase === "expect") {
        clearTimeout(deadline);
        phase = "watching";
        resolve({
          finish(outcome) {
            if (phase === "over") return;
            stop();
            post({ type: "finished", outcome });
          },
          cancel() {
            if (phase === "over") return;
            stop();
            post({ type: "cancel" });
          },
        });
      } else if (
        message.type === "returned" &&
        phase === "watching" &&
        typeof message.address === "string"
      ) {
        phase = "returned";
        onReturned(message.address);
      }
    }

    view.addEventListener("message", onMessage);
    post({ type: "hello" });
  });
}
