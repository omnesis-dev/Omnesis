// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Step 1 of the Connectivity setup, only with the cloud relay: whether the
// owner wants an Omnesis account. It runs the relay's own connect flow — the
// sign-in tab with its code, the registration, then "Finish setting up". A
// linked gateway can be unlinked here, and "Manage account" opens the Omnesis
// account page behind Settings → Connectivity for everything else about it.

import {
  keepsAccountLinked,
  managedReason,
  useManagedInstallation,
} from "../../lib/managed-installation.js";
import { html } from "htm/preact";
import { t, tRich } from "../../lib/i18n.js";
import { useEffect, useState } from "preact/hooks";
import { ConfirmModal } from "../../components/confirm-modal.js";
import { FinishSetup, openOnGateway } from "../../components/gateway-passkey-confirm.js";
import {
  acknowledgeExistingAccount,
  relayError,
  relayHttpsUrl,
  relayCreateRefused,
  relayInvite,
  relayInviteOnly,
  relaySignupClosed,
} from "../../lib/cloud-relay-api.js";
import {
  UNLINK_CONFIRM,
  Waiting,
  relayAccountSetup,
  relayPhase,
  usePasskeyHandoff,
  useSetupLater,
} from "../relay.js";
import { useConnectWindow } from "../../lib/connect-window.js";
import { ACCOUNT_PAGE, ManageButton } from "./manage.js";
import { accountState } from "./model.js";
import { BackButton, StepFrame, nextLabel } from "./step-frame.js";

const COPY = {
  loading: { get heading() { return t("access.remote.account.loadingHeading"); }, get blurb() { return t("access.remote.loading"); } },
  unavailable: {
    get heading() { return t("access.remote.account.unavailableHeading"); },
    get blurb() { return t("access.remote.account.unavailableBlurb"); },
  },
  none: {
    get heading() { return t("access.remote.account.noneHeading"); },
    get blurb() { return t("access.remote.account.noneBlurb"); },
  },
  // No new account can be made here for now, so the choice is only about an existing one.
  closed: {
    get heading() { return t("access.remote.account.closedHeading"); },
    get blurb() { return t("access.remote.account.noneBlurb"); },
  },
  waiting: {
    get heading() { return t("access.remote.account.waitingHeading"); },
    get blurb() { return t("access.remote.account.waitingBlurb"); },
  },
  registering: {
    get heading() { return t("access.remote.account.registeringHeading"); },
    get blurb() { return t("access.remote.account.registeringBlurb"); },
  },
  linking: { get heading() { return t("access.remote.account.linkingHeading"); }, get blurb() { return t("access.remote.account.linkingBlurb"); } },
  failed: { get heading() { return t("access.remote.account.failedHeading"); }, get blurb() { return t("access.remote.account.failedBlurb"); } },
  unfinished: { get heading() { return t("access.remote.account.unfinishedHeading"); }, blurb: "" },
  linked: {
    get heading() { return t("access.remote.account.linkedHeading"); },
    get blurb() { return t("access.remote.account.linkedBlurb"); },
  },
  enrolled: {
    get heading() { return t("access.remote.account.enrolledHeading"); },
    get blurb() { return t("access.remote.account.enrolledBlurb"); },
  },
};

/**
 * The invite the person is typing, whether they edited it since they last pressed to connect,
 * and whether they chose to try an unfinished connection again, kept by whichever view shows
 * the account choice.
 */
export function useInvite() {
  const [invite, setInviteValue] = useState("");
  const [edited, setEdited] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const setInvite = (value) => {
    setInviteValue(value);
    setEdited(true);
  };
  return { invite, setInvite, edited, setEdited, retrying, setRetrying };
}

/** Why connecting didn't finish, in one sentence. */
export function unfinishedReason(status) {
  const error = status?.unfinished?.error;
  return error
    ? relayError(error)
    : t("access.remote.account.unfinishedDefault");
}

/** Why connecting didn't finish, and what each way on does. */
function unfinishedBlurb(status) {
  return t("access.remote.account.unfinishedBlurb", { reason: unfinishedReason(status) });
}

/** Where news on Omnesis accounts is published. A domain name, the same in every language. */
const NEWS_SITE = "omnesis.dev";

/** That no new account can be created for now, and where to read when that changes. */
export function SignupClosedNote() {
  return tRich("access.remote.account.closedNote", {
    site: html`<a href="https://${NEWS_SITE}" target="_blank" rel="noopener noreferrer">${NEWS_SITE}</a>`,
  });
}

/** What connecting agrees to, said once beside the buttons that connect. */
function TermsLine({ status }) {
  const url = relayHttpsUrl(status?.config?.acmeTermsUrl);
  if (!url) return null;
  return html`<p class="relay-hint relay-terms">
    ${t("access.remote.account.termsPrefix")}${" "}
    <a href=${url} target="_blank" rel="noopener noreferrer">${t("access.remote.account.termsLink")}</a>.
  </p>`;
}

/** How long the existing-account notice is in view before it counts as seen. */
export const NOTICE_SEEN_MS = 5000;

/**
 * Said once the owner chose to create an account but signed in with one that already existed:
 * the gateway is linked to that account, and an invite the owner sent is still unused. It is
 * said once:
 * after it has been in view for `NOTICE_SEEN_MS`, the gateway is told it was seen and its status
 * stops saying it, while this page keeps it until connecting is no longer what it shows. Seen
 * only briefly, as when the page hands over to the gateway's own address straight away, it is
 * said again there.
 */
export function ExistingAccountNotice({ status, acknowledge = acknowledgeExistingAccount }) {
  const done = status?.connect?.state === "done";
  const said = done && status.connect.existingAccount === true;
  // Which notice is in view; it stays as first said once the gateway stops saying it.
  const variant = said ? (status.connect.inviteUnused === true ? "invite" : "plain") : undefined;
  const [shown, setShown] = useState(undefined);
  useEffect(() => {
    if (variant) setShown(variant);
    else if (!done) setShown(undefined);
  }, [variant, done]);
  useEffect(() => {
    if (!said) return undefined;
    let timer;
    const arm = () => {
      clearTimeout(timer);
      if (document.visibilityState !== "hidden") timer = setTimeout(() => void acknowledge(), NOTICE_SEEN_MS);
    };
    arm();
    document.addEventListener("visibilitychange", arm);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", arm);
    };
  }, [said]);
  const showing = variant ?? (done ? shown : undefined);
  if (!showing) return null;
  return html`<p role="status" class="relay-notice">
    ${showing === "invite"
      ? t("access.remote.account.existingNoticeInvite")
      : t("access.remote.account.existingNotice")}
  </p>`;
}

/**
 * Where the invite link goes. Only creating an account needs it. What is wrong with it is said
 * right under it: a link cut short as it is typed, or `refusal`, why the relay refused it.
 */
function InviteField({ value, onInput, disabled, refusal = "" }) {
  const incomplete = value.trim() !== "" && !relayInvite(value);
  const problem = refusal || (incomplete ? t("access.remote.account.inviteIncomplete") : "");
  return html`<div class="relay-invite-field">
    <label for="relay-invite-input">${t("access.remote.account.inviteLabel")}</label>
    <input
      id="relay-invite-input"
      type="text"
      autocomplete="off"
      spellcheck="false"
      placeholder=${t("access.remote.account.invitePlaceholder")}
      value=${value}
      disabled=${disabled}
      aria-invalid=${problem ? "true" : "false"}
      aria-describedby=${problem ? "relay-invite-problem" : undefined}
      onInput=${(event) => onInput(event.currentTarget.value)}
    />
    ${problem && html`<p id="relay-invite-problem" class="relay-invite-problem" role="alert">${problem}</p>`}
  </div>`;
}

/**
 * Connecting an Omnesis account, by the relay's status: the heading, the words
 * under it, what shows beneath (the assurance, the invite, waiting for the
 * sign-in) and the buttons that connect. Step 1 places them in its frame, with
 * its own way on; the account page shows them as its header until an account
 * is linked, so both offer exactly the same choice.
 */
export function accountConnect(
  relay,
  {
    invite = "",
    setInvite = () => {},
    edited = false,
    setEdited = () => {},
    retrying = false,
    setRetrying = () => {},
    managed = null,
  } = {},
) {
  const { status, busy, run } = relay;
  const state = accountState(status);
  // A program that manages this gateway depends on its account connection.
  const keepLinked = keepsAccountLinked(managed);
  const disabled = Boolean(busy) && busy !== "refresh";
  // Closed as the gateway last read the relay, or as the relay refused to create the account.
  const closed =
    relaySignupClosed(status) ||
    relay.errorCode === "signup-closed" ||
    (state === "failed" && status.connect?.error === "signup-closed");
  const inviteOnly = !closed && relayInviteOnly(status);
  const token = relayInvite(invite);
  // Creating an account is always the person's explicit choice, here and on the sign-in page.
  const connect = (intent) => {
    setRetrying(false);
    setEdited(false);
    return run("connect", {
      termsAccepted: true,
      intent,
      ...(intent === "create" && token ? { invite: token } : {}),
    });
  };
  // Editing the invite answers what it was refused for, so the refusal goes only then.
  const editInvite = (value) => {
    setInvite(value);
    if (/^invite-/.test(relay.errorCode ?? "")) relay.clearError?.();
  };
  // A refused invite brings back the choice, with the invite field to fix it; closed sign-up
  // brings it back with only an existing account to choose.
  const createRefused = state === "failed" && relayCreateRefused(status.connect?.error);
  const inviteRefused = createRefused && status.connect.error !== "signup-closed";
  // Why the invite was refused is said under it until the person edits it: refused as they
  // pressed to connect, or once the relay had checked it.
  const refusedNow = /^invite-/.test(relay.errorCode ?? "");
  const refusal = refusedNow
    ? relay.error
    : inviteRefused && !edited
      ? relayError(status.connect.error)
      : "";
  // Trying an unfinished connection again is the same choice: the sign-in decides the account.
  const choosing = state === "none" || createRefused || (state === "unfinished" && retrying);
  // The refusal is said under the invite field where there is one; elsewhere where it always was.
  const fieldShown = choosing && inviteOnly;
  const underField = inviteRefused && fieldShown;
  // While closed, before any connection, the page offers only to connect an existing account.
  const closedChoice = closed && (state === "none" || createRefused);
  const copy = closedChoice ? COPY.closed : underField ? COPY.none : state === "waiting" && status.connect?.verification ? {
    heading: t("access.remote.account.verifyHeading"),
    blurb: t("access.remote.account.verifyBlurb"),
  } : state === "waiting" && status.connect?.intent === "create" ? {
    heading: t("access.remote.account.createHeading"),
    blurb: t("access.remote.account.createBlurb"),
  } : COPY[state];
  const blurb =
    state === "unavailable" && status.serviceError
      ? relayError(status.serviceError)
      : state === "failed" && !underField && !closedChoice && (status.connect?.error ?? status.enrollment?.error)
        ? relayError(status.connect?.error ?? status.enrollment?.error)
        : state === "unfinished"
          ? unfinishedBlurb(status)
          : copy.blurb;
  // Before any account, everything to know is one paragraph: what it does, what it never
  // sees, that new accounts need an invite, and that it can wait. That no account can be created
  // for now is said apart from it, where it can't be missed.
  const fullBlurb =
    state === "none" || underField || closedChoice
      ? html`${blurb} ${inviteOnly ? t("access.remote.account.inviteOnlyNote") : null} ${t("access.remote.account.optionalNote")}`
      : blurb;
  const closedNotice =
    closed && (state === "none" || underField || closedChoice || choosing)
      ? html`<p class="relay-notice relay-closed-notice"><${SignupClosedNote} /></p>`
      : null;
  const choice = closed
    ? html`<button type="button" class="btn-primary" disabled=${disabled} onClick=${() => connect("existing")}>
        ${busy === "connect" ? t("access.remote.account.connecting") : t("access.remote.account.connectExisting")}
      </button>`
    : html`<button type="button" class="btn-secondary" disabled=${disabled} onClick=${() => connect("existing")}>
      ${t("access.remote.account.alreadyHaveOne")}
    </button>
    <button
      type="button"
      class="btn-primary"
      disabled=${disabled || (inviteOnly && !token)}
      title=${inviteOnly && !token ? t("access.remote.account.pasteInviteTitle") : undefined}
      onClick=${() => connect("create")}
    >
      ${busy === "connect" ? t("access.remote.account.connecting") : t("access.remote.account.createBtn")}
    </button>`;
  const startOver = html`<button
    type="button"
    class="btn-secondary"
    disabled=${disabled || !status?.can?.startOver || keepLinked}
    title=${keepLinked ? managedReason(managed) : t("access.remote.account.startOverTitle")}
    onClick=${() => run("start-over", {})}
  >
    ${busy === "start-over" ? t("access.remote.account.startingOver") : t("access.remote.account.startOver")}
  </button>`;
  const buttons = {
    none: choice,
    unfinished: retrying
      ? choice
      : html`${startOver}
          <button type="button" class="btn-primary" disabled=${disabled} onClick=${() => setRetrying(true)}>
            ${t("access.remote.tryAgain")}
          </button>`,
    failed: createRefused
      ? choice
      : html`<button type="button" class="btn-primary" disabled=${disabled} onClick=${() => connect()}>
          ${busy === "connect" ? t("access.remote.account.connecting") : t("access.remote.tryAgain")}
        </button>`,
    enrolled:
      status?.account?.canLink &&
      html`<button type="button" class="btn-secondary" disabled=${disabled} onClick=${() => run("account/link")}>
        ${t("access.remote.account.connectAccount")}
      </button>`,
  }[state] ?? null;
  // Closed sign-up refused as the person pressed to connect is said in the paragraph above.
  const closedNow = relay.errorCode === "signup-closed";
  const body = html`${closedNotice}${relay.error && !(refusedNow && fieldShown) && !closedNow && html`<p role="alert" class="relay-notice">${relay.error}</p>`}
    ${state === "loading" && !busy && html`<button type="button" class="btn-secondary" onClick=${() => run()}>${t("access.remote.tryAgain")}</button>`}
    ${fieldShown &&
    html`<p class="relay-private-badge">${t("access.remote.account.inviteOnlyBadge")}</p>
      <${InviteField} value=${invite} onInput=${editInvite} disabled=${disabled} refusal=${refusal} />`}
    ${(choosing || state === "failed") && html`<${TermsLine} status=${status} />`}
    ${state === "waiting" && html`<${Waiting} connect=${status.connect} busy=${busy} run=${run} />`}`;
  return { state, heading: copy.heading, blurb: fullBlurb, body, buttons, disabled };
}

/** The account page's header until an account is linked: the same choice as step 1. */
export function AccountConnect({ relay }) {
  const managed = useManagedInstallation();
  const { heading, blurb, body, buttons } = accountConnect(relay, { ...useInvite(), managed });
  return html`<section class="relay-hero relay-hero-plain" aria-live="polite">
    <div class="relay-hero-text">
      <h2 class="relay-headline">${heading}</h2>
      <p class="relay-lede">${blurb}</p>
      <div class="relay-view remote-access-relay">${body}</div>
      ${buttons && html`<div class="relay-actions relay-hero-action">${buttons}</div>`}
    </div>
  </section>`;
}

export function AccountStep({
  flow,
  steps,
  headingRef,
  error,
  onStep,
  onNext,
  onCancel,
  onBack,
  last,
  relay,
  open = openOnGateway,
  location = globalThis.location,
}) {
  const { status, busy, run } = relay;
  const phase = relayPhase(status);
  const managed = useManagedInstallation();
  const { state, heading, blurb, body, buttons, disabled } = accountConnect(relay, {
    ...useInvite(),
    managed,
  });
  const [later, chooseLater] = useSetupLater(status?.gatewayId);
  const { enrollment, setup, ready } = relayAccountSetup(status, phase);
  usePasskeyHandoff({ phase, enrollment, setup, ready, later, open, location });
  useConnectWindow(status?.connect);
  const [unlinking, setUnlinking] = useState(false);
  const google = !status?.account?.linked && status?.google?.linked;

  const checklist = state === "linked" && setup && !later && phase === "connected";
  // Beside the checklist's own button, moving on is the quieter choice.
  const forward = html`<button type="button" class=${checklist ? "btn-secondary" : "btn-primary"} disabled=${disabled} onClick=${onNext}>
    ${nextLabel(last)}
  </button>`;
  const unlinkOperation = google ? "google/unlink" : "account/unlink";
  const canUnlink = state === "linked" && (google ? status.google.canUnlink : status.account?.canUnlink);
  // A program that manages this gateway depends on the account link; Google's link is not it.
  const unlinkManaged = !google && keepsAccountLinked(managed);
  const unlink =
    canUnlink &&
    html`<button type="button" class="btn-secondary relay-danger" disabled=${disabled || unlinkManaged} title=${unlinkManaged ? managedReason(managed) : undefined} onClick=${() => setUnlinking(true)}>
      ${busy === unlinkOperation ? t("access.remote.account.unlinking") : t("access.remote.account.unlinkGateway")}
    </button>`;
  const manage = html`<${ManageButton} href=${ACCOUNT_PAGE} label=${t("access.remote.account.manageAccount")} disabled=${disabled} />`;
  const skip = html`<button type="button" class="btn-secondary" disabled=${disabled} onClick=${onNext}>${t("access.remote.account.skipForNow")}</button>`;
  const actions = {
    none: html`${skip} ${buttons}`,
    failed: html`${skip} ${buttons}`,
    unfinished: html`${skip} ${buttons}`,
    enrolled: html`${buttons} ${manage} ${forward}`,
    linked: html`${unlink} ${manage} ${forward}`,
  }[state] ?? (["waiting", "registering", "linking", "loading"].includes(state) ? null : forward);

  return html`<${StepFrame}
    flow=${flow}
    steps=${steps}
    heading=${state === "linked" && google ? t("access.remote.account.googleLinkedHeading") : heading}
    blurb=${blurb}
    headingRef=${headingRef}
    error=${error}
    onStep=${onStep}
    onCancel=${onCancel}
    actions=${html`<${BackButton} onBack=${onBack} disabled=${disabled} />${actions}`}
  >
    <div class="relay-view remote-access-relay">
      ${body}
      <${ExistingAccountNotice} status=${status} />
      ${canUnlink && unlinkManaged && html`<p class="relay-hint relay-managed">${managedReason(managed)}</p>`}
      ${checklist &&
      html`<${FinishSetup}
        enrollment=${enrollment}
        ready=${ready}
        serviceUrl=${status.config?.relayUrl}
        busy=${busy}
        run=${run}
        open=${open}
        location=${location}
        onDismiss=${() => chooseLater(true)}
      />`}
    </div>
    <${ConfirmModal}
      open=${unlinking}
      ...${UNLINK_CONFIRM}
      confirmLabel=${t("access.remote.account.unlinkConfirmLabel")}
      destructive
      onConfirm=${() => {
        setUnlinking(false);
        void run(unlinkOperation);
      }}
      onCancel=${() => setUnlinking(false)}
    />
  <//>`;
}
