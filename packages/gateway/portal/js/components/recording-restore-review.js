// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import {
  getRecordingRestoreReview,
  mayRequestRecordingReview,
  resumeRecordingRestoreReview,
} from "../lib/recording-restore-review-api.js";
import { navigate } from "../lib/router.js";
import { ConfirmModal } from "./confirm-modal.js";
import { t } from "../lib/i18n.js";

const CHANGED = "omnesis:recording-restore-reviewed";
const SETTINGS = "/portal/settings/storage";
const MODELS = "/portal/settings/models/transcriber";
const CONFIG = "/portal/settings/config";

function link(href, text) {
  return html`<a
    href=${href}
    onClick=${(event) => {
      event.preventDefault();
      navigate(href);
    }}
    >${text}</a
  >`;
}

function Choices({ value }) {
  return html`<dl>
    <dt>${t("recordings.restore.savedAudio")}</dt>
    <dd>
      ${value.keepAudioDays === 0
        ? t("recordings.restore.deletionNow")
        : t("recordings.restore.deletionAfter", { days: value.keepAudioDays })}
    </dd>
    <dt>${t("recordings.restore.model")}</dt>
    <dd>
      ${value.transcriberAssignment ?? t("recordings.restore.noModel")}
      <p>${link(MODELS, t("recordings.restore.reviewModel"))}</p>
    </dd>
    <dt>${t("recordings.restore.speakers")}</dt>
    <dd>
      ${value.speakers === "local"
        ? t("recordings.restore.speakersLocal")
        : value.speakers === "off"
          ? t("recordings.restore.speakersOff")
          : t("recordings.restore.speakersReplay")}
    </dd>
  </dl>`;
}

/** Protective review of existing restored work; this never enables recording capture or a Lab feature. */
export function RecordingRestoreReview({ variant = "notice", refreshKey = "" } = {}) {
  const enabled = mayRequestRecordingReview();
  const [snapshot, setSnapshot] = useState(null);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [verified, setVerified] = useState(false);
  const mounted = useRef(false);
  const generation = useRef(0);
  const lifecycle = useRef(0);
  const reading = useRef(null);
  const mutation = useRef(null);
  const locked = useRef(false);
  const lastVersion = useRef(null);

  async function read() {
    const selected = ++generation.current;
    setVerified(false);
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    // Reads must also settle when a transport ignores cancellation or never replies.
    const cancelled = new Promise((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => reject(Object.assign(new Error("Read stopped"), { name: "AbortError" })),
        { once: true },
      );
    });
    let expired = false;
    const deadline = setTimeout(() => {
      expired = true;
      controller.abort();
    }, 10000);
    try {
      const value = await Promise.race([
        getRecordingRestoreReview({ signal: controller.signal }),
        cancelled,
      ]);
      if (!mounted.current || selected !== generation.current || controller.signal.aborted)
        return null;
      if (lastVersion.current !== value.version) setConfirmed(false);
      lastVersion.current = value.version;
      setSnapshot(value);
      setVerified(true);
      setError(null);
      return value;
    } catch (cause) {
      if (
        mounted.current &&
        selected === generation.current &&
        (expired || cause?.name !== "AbortError")
      ) {
        setConfirmed(false);
        // No metadata is not proof of an unpaused queue. Do not promote a gated feature on 403/404.
        if (![401, 403, 404].includes(cause?.status))
          setError(t("recordings.restore.readFailed"));
      }
      return null;
    } finally {
      clearTimeout(deadline);
      if (reading.current === controller) reading.current = null;
    }
  }

  // Layout cleanup: unmount must abort reads and approvals synchronously, before late replies land.
  useLayoutEffect(() => {
    mounted.current = true;
    lifecycle.current += 1;
    locked.current = false;
    setBusy(false);
    setChecking(false);
    if (!enabled)
      return () => {
        mounted.current = false;
      };
    const refresh = () => {
      if (!locked.current) void read();
    };
    const visible = () => {
      if (document.visibilityState !== "hidden") refresh();
    };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(CHANGED, refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      mounted.current = false;
      lifecycle.current += 1;
      generation.current += 1;
      reading.current?.abort();
      mutation.current?.abort();
      mutation.current = null;
      locked.current = false;
      window.removeEventListener("focus", refresh);
      window.removeEventListener(CHANGED, refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [enabled, refreshKey]);

  async function review() {
    if (locked.current) return;
    const selectedLife = lifecycle.current;
    setConfirmed(false);
    setMessage(null);
    setChecking(true);
    const value = await read();
    if (mounted.current && lifecycle.current === selectedLife) {
      if (value?.reviewRequired) setOpen(true);
      setChecking(false);
    }
  }

  async function submit() {
    if (
      locked.current ||
      !verified ||
      !snapshot?.reviewRequired ||
      !confirmed ||
      (snapshot.hasPendingChunks && snapshot.transcriberAssignment === null)
    )
      return;
    locked.current = true;
    setBusy(true);
    setConfirmed(false);
    const selectedLife = lifecycle.current;
    const controller = new AbortController();
    mutation.current = controller;
    let failure = null;
    try {
      await resumeRecordingRestoreReview(snapshot.version, { signal: controller.signal });
    } catch (cause) {
      failure = cause;
    }
    // A lost acknowledgement or cancelled wait may still have committed. Read the actual policy.
    const active = () =>
      mounted.current && lifecycle.current === selectedLife && mutation.current === controller;
    const current = active() ? await read() : null;
    if (active()) {
      if (current?.reviewRequired === false) {
        setOpen(false);
        setMessage(t("recordings.restore.resumed"));
        window.dispatchEvent(new Event(CHANGED));
      } else {
        setError(
          failure?.status === 409
            ? t("recordings.restore.changed")
            : failure?.stepUp
              ? failure.message
              : t("recordings.restore.unconfirmed"),
        );
      }
      setBusy(false);
    }
    if (mutation.current === controller) {
      locked.current = false;
      mutation.current = null;
    }
  }

  function cancel() {
    const wasWaiting = locked.current;
    mutation.current?.abort();
    mutation.current = null;
    reading.current?.abort();
    generation.current += 1;
    locked.current = false;
    setBusy(false);
    setChecking(false);
    setOpen(false);
    setConfirmed(false);
    if (wasWaiting) {
      setVerified(false);
      setError(t("recordings.restore.waitingStopped"));
    }
  }

  if (!enabled) return null;
  if (!snapshot?.reviewRequired) {
    if (variant !== "settings" || !message) return null;
    if (verified) return html`<p role="status">${message}</p>`;
    return html`<section class="storage-panel" data-recording-restore-unverified>
      <h3>${t("recordings.restore.status")}</h3>
      <p class="storage-alert" role="status">${error || t("recordings.restore.checking")}</p>
      <button type="button" class="btn-secondary" disabled=${busy} onClick=${read}>
        ${t("recordings.restore.checkAgain")}
      </button>
    </section>`;
  }
  const needsModel = snapshot.hasPendingChunks && snapshot.transcriberAssignment === null;
  if (variant === "notice")
    return html`<aside class="privacy-banner warning" role="status" data-recording-restore-notice>
      <span
        ><strong>${t("recordings.restore.pausedLead")}</strong> ${t("recordings.restore.pausedNotice")}
        ${error && html`<span>${error}</span>`}</span
      >
      ${link(SETTINGS, t("recordings.restore.review"))}
    </aside>`;

  return html`<section
    class="storage-panel"
    aria-labelledby="recording-restore-heading"
    data-recording-restore-review
  >
    <h3 id="recording-restore-heading">${t("recordings.restore.heading")}</h3>
    <p>${t("recordings.restore.intro")}</p>
    <${Choices} value=${snapshot} />
    ${needsModel && html`<p role="status">
      ${t("recordings.restore.needsModel")} ${link(MODELS, t("recordings.restore.chooseModel"))}
    </p>`}
    <p>${link(CONFIG, t("recordings.restore.changeSettings"))}</p>
    ${error && html`<p class="storage-alert" role="alert">${error}</p>`}
    <button type="button" class="btn-secondary" disabled=${busy || checking} onClick=${review}>
      ${checking ? t("recordings.restore.checkingChoices") : t("recordings.restore.reviewResume")}
    </button>
    <p>
      <button type="button" class="btn-secondary" disabled=${busy} onClick=${read}>
        ${t("recordings.restore.checkAgain")}
      </button>
    </p>
    <${ConfirmModal}
      open=${open}
      title=${t("recordings.restore.confirmTitle")}
      destructive
      confirmLabel=${busy ? t("recordings.restore.checkingShort") : t("recordings.restore.confirm")}
      cancelLabel=${busy ? t("recordings.restore.stopWaiting") : t("recordings.restore.cancel")}
      confirmDisabled=${busy || !verified || !confirmed || needsModel}
      onConfirm=${submit}
      onCancel=${cancel}
      body=${html`<p>${t("recordings.restore.confirmBody")}</p>
        <${Choices} value=${snapshot} />
        <p>
          <button type="button" class="btn-secondary" disabled=${busy} onClick=${read}>
            ${t("recordings.restore.checkChoicesAgain")}
          </button>
        </p>
        ${needsModel && html`<p role="alert">${t("recordings.restore.chooseModelFirst")}</p>`}
        <p>
          <label
            ><input
              type="checkbox"
              checked=${confirmed}
              disabled=${busy || !verified}
              onChange=${(event) => setConfirmed(event.target.checked)}
            />
            ${t("recordings.restore.acknowledge")}</label
          >
        </p>
        ${error && html`<p class="storage-alert" role="alert">${error}</p>`}`}
    />
  </section>`;
}
