// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// How an owner lets a client in: the review of a pending OAuth authorization,
// which approves it by saying what the connection is called and which access
// level it uses, or denies it.
//
// Every approval creates a new connection — on an existing access level, or on
// a new one whose permissions the owner chooses here — unless the owner
// chooses to let the sign-in replace an existing connection. The gateway
// proposes a name, a level and a recommendation with the request (the
// `connection` proposal); the page opens on it and sends exactly what the
// owner chose.

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { useEffect, useRef, useState } from "preact/hooks";

import { decideAccessAuthorization } from "../../api.js";
import { CopyValue } from "../../components/copy-button.js";
import { CapabilityTriad } from "../../components/grant-builder.js";
import { QrCanvas } from "../../components/qr-canvas.js";
import {
  defaultPolicyFamilyId,
  isSourceAllowed,
  newGrantRule,
  rulesShareSources,
  serializeGrantRules,
  sourceId,
  sourceScopeName,
  validateGrantRules,
  keepsWatches,
  watchesApprovalPhrase,
} from "../../components/grant-builder-state.js";
import { authorizationQrPayload } from "../../access-qr-payload.js";
import {
  ConnectionStep,
  NEW_LEVEL,
  connectionOptions,
  connectionStepReady,
  initialConnectionChoice,
} from "./connection-step.js";
import { GrantWizard } from "./grant-wizard.js";
import { LEVEL_NAME_TAKEN_MESSAGE } from "./name-fields.js";
import { errorMessage, expiresInLabel, overviewPolicies } from "./shared.js";
import { answerPrivacySummary } from "./terms.js";

/**
 * The selection the gateway receives for what the owner approved:
 *
 * - `new-level` — a new connection on a new access level with these rules;
 * - `existing-level` — a new connection on a level that exists, checked
 *   against the level's revision so a level edited meanwhile is refused;
 * - `replace` — the sign-in takes over a connection, checked against that
 *   connection's revision.
 */
export function buildAuthorizationSelection(approval) {
  if (approval.kind === "new-level") {
    return {
      kind: "new-connection",
      name: approval.name.trim(),
      level: { kind: "new", name: approval.levelName.trim(), rules: serializeGrantRules(approval.rules) },
    };
  }
  if (approval.kind === "existing-level") {
    return {
      kind: "new-connection",
      name: approval.name.trim(),
      level: { kind: "existing", levelId: approval.level.id, expectedLevelRevision: approval.level.revision },
    };
  }
  return {
    kind: "replace-connection",
    connectionId: approval.connection.id,
    expectedGrantRevision: approval.connection.grant.revision,
  };
}

export function authorizationEndpointLabel(value, localLabel = t("access.auth.requestingDevice")) {
  try {
    const url = new URL(value);
    if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return localLabel;
    return url.host;
  } catch {
    return t("access.auth.unknownDestination");
  }
}

export function authorizationStatusNotice(status) {
  switch (status) {
    case "approved":
      return t("access.auth.status.approved");
    case "denied":
      return t("access.auth.status.denied");
    case "code-issued":
    case "complete":
      return t("access.auth.status.completed");
    case "expired":
      return t("access.auth.status.expired");
    default:
      return t("access.auth.status.default");
  }
}

/**
 * The refusals that mean what the approval was checked against moved while
 * the page was open. Each is answered the same way: the request and the
 * choices are reloaded, and the review starts over from the Connection step.
 */
const REFRESH_REFUSALS = new Set(["stale-revision", "inactive-grant", "invalid-selection"]);
const REFRESHED_MESSAGE = () => t("access.auth.refreshedMessage");

/**
 * The sentence for each refusal the authorization routes answer with as a
 * machine token, when the page has nothing to do about it but say so. The
 * refusals that reload the review are `REFRESH_REFUSALS`; the ones that close
 * it (`already-decided`, `expired` on a decision) are handled by the caller
 * before it comes here.
 */
const AUTHORIZATION_ERROR_MESSAGES = {
  get "not-found"() { return t("access.auth.err.notFound"); },
  get expired() { return t("access.auth.err.expired"); },
  get "already-decided"() { return t("access.auth.err.alreadyDecided"); },
  get "client-completes"() { return t("access.auth.err.clientCompletes"); },
  get "oauth-not-configured"() { return t("access.auth.err.oauthNotConfigured"); },
};

/**
 * What the owner reads when an authorization route refuses: the sentence for
 * a refusal it named, the gateway's own sentence when it sent one, and the
 * caller's fallback otherwise. A 404 from any of these routes means the
 * request is gone, whether the gateway said so in a token or a sentence.
 */
export function authorizationErrorMessage(error, fallback) {
  const token = error?.status === 404 ? "not-found" : error?.serverMessage;
  return AUTHORIZATION_ERROR_MESSAGES[token] ?? errorMessage(error, fallback);
}

/**
 * The source boundaries the review reports, one per list the owner chose:
 * Answer and Direct on the same list are one boundary named for both.
 */
export function reviewSourceScopes(rules) {
  if (rules.answer && rules.direct && rulesShareSources(rules)) {
    return [{ name: sourceScopeName("shared"), rule: rules.answer }];
  }
  return ["answer", "direct"]
    .filter((capability) => rules[capability])
    .map((capability) => ({ name: sourceScopeName(capability), rule: rules[capability] }));
}

/** One boundary in prose, counted over the sources connected right now. */
export function sourceSummary(rule, sources) {
  const connected = sources.filter((source) => source.available !== false).map(sourceId);
  if (rule.sources.mode === "all") return t("access.auth.sources.all");
  const allowed = connected.filter((id) => isSourceAllowed(rule, id)).length;
  if (rule.sources.mode === "allowlist") {
    return allowed === 1 ? t("access.auth.sources.selectedOne") : t("access.auth.sources.selectedMany", { count: allowed });
  }
  const blocked = connected.length - allowed;
  return blocked === 0 ? t("access.auth.sources.all") : t("access.auth.sources.allExcept", { count: blocked });
}

/**
 * The same request, handed to a phone: the code the mobile apps scan, and the
 * code typed into one, for an owner who would rather decide there — the QR is
 * drawn only once asked for, since most reviews finish on this page.
 */
function PhoneHandoff({ userCode, disabled }) {
  const [open, setOpen] = useState(false);
  return html`<div class="access-phone-handoff">
    <button
      type="button"
      class="access-phone-toggle"
      aria-expanded=${open}
      aria-controls=${open ? "access-phone-panel" : undefined}
      disabled=${disabled}
      onClick=${() => setOpen((value) => !value)}
    >${open ? "▾" : "▸"} ${t("access.auth.usePhone")}</button>
    ${open && html`<div id="access-phone-panel" class="access-phone-panel">
      <${QrCanvas} payload=${authorizationQrPayload(userCode)} width=${160} class="access-phone-qr" />
      <div class="access-phone-copy">
        <p>${t("access.auth.scanPhone")}</p>
        <${CopyValue} text=${userCode} title=${t("access.auth.copyCode")}>
          <code class="access-phone-code">${userCode}</code>
        <//>
        <p>${t("access.auth.phoneStaysOpen")}</p>
      </div>
    </div>`}
  </div>`;
}

/**
 * How many connections besides the one being approved already use the level
 * the approval lands on: all of an existing level's, and all but the replaced
 * connection itself for a replacement.
 */
function otherConnectionsOnLevel(approval) {
  if (approval.kind === "existing-level") return approval.level.connectionCount ?? 0;
  if (approval.kind === "replace" && approval.level) return Math.max((approval.level.connectionCount ?? 1) - 1, 0);
  return 0;
}

/**
 * The last look before access is granted: which connection, on which access
 * level, what it may do and which sources it reaches.
 */
function ConnectionReview({ approval, sources, policies }) {
  const { rules } = approval;
  const unreviewed = rules.answer?.release.mode === "unreviewed";
  const connectionName = approval.kind === "replace" ? approval.connection.name : approval.name.trim();
  const levelName = approval.kind === "new-level"
    ? t("access.auth.levelNewTag", { name: approval.levelName.trim() })
    : approval.level?.name ?? null;
  const others = otherConnectionsOnLevel(approval);
  return html`
    <dl class="access-review-rows" aria-label=${t("access.auth.reviewAria")}>
      <div><dt>${t("access.auth.rowConnection")}</dt><dd>${connectionName}</dd></div>
      ${levelName ? html`<div><dt>${t("access.auth.rowAccessLevel")}</dt><dd>${levelName}</dd></div>` : null}
      ${approval.kind === "replace"
        ? html`<div><dt>${t("access.auth.rowReplaces")}</dt><dd>${t("access.auth.replacesValue", { name: approval.connection.name })}</dd></div>`
        : null}
      <div><dt>${t("access.auth.rowPermissions")}</dt><dd><${CapabilityTriad} rules=${rules} /></dd></div>
      ${reviewSourceScopes(rules).map((scope) => html`<div key=${scope.name}>
        <dt>${t("access.auth.scopeSources", { scope: scope.name })}</dt><dd>${sourceSummary(scope.rule, sources)}</dd>
      </div>`)}
      ${rules.answer && html`<div>
        <dt>${t("access.auth.rowAnswerPrivacy")}</dt>
        <dd class=${unreviewed ? "grant-review-risk" : undefined}>${answerPrivacySummary(rules.answer, policies)}</dd>
      </div>`}
      ${rules.notes && html`<div><dt>${t("access.auth.rowNotes")}</dt><dd>${t("access.auth.notesValue")}</dd></div>`}
      ${keepsWatches(rules) && html`<div><dt>${t("access.auth.rowWatches")}</dt><dd>${t("access.auth.watchesValue", { phrase: watchesApprovalPhrase(rules.answer).toLowerCase() })}</dd></div>`}
    </dl>
    ${others > 0
      ? html`<p class="access-review-note">${others === 1 ? t("access.auth.othersNoteOne") : t("access.auth.othersNoteMany", { count: others })}</p>`
      : null}
    <p class="access-review-foot">${t("access.auth.reviewFoot")}</p>
  `;
}

/**
 * What approving would create from the owner's current choice, with the rules
 * it carries; null while a replacement has no connection picked.
 */
function approvalFor(choice, options) {
  if (choice.mode === "replace") {
    const target = options.replaceable.find((option) => option.entry.id === choice.replaceId);
    return target ? { kind: "replace", connection: target.entry, level: target.level, rules: target.rules } : null;
  }
  if (choice.levelChoice === NEW_LEVEL) {
    return { kind: "new-level", name: choice.name, levelName: choice.levelName, rules: choice.rules };
  }
  const option = options.levels.find((candidate) => candidate.level.id === choice.levelChoice);
  return option ? { kind: "existing-level", name: choice.name, level: option.level, rules: option.rules } : null;
}

/**
 * Whether a refreshed choice walks the same path as the owner's: the same
 * mode and, for a new connection, a new level again or an existing one again.
 * The names the owner typed carry over only then, since on another path they
 * would name something the owner did not choose.
 */
function samePath(current, reloaded) {
  if (current.mode !== reloaded.mode) return false;
  return current.mode === "replace" || (current.levelChoice === NEW_LEVEL) === (reloaded.levelChoice === NEW_LEVEL);
}

/**
 * `connection` is the gateway's proposal for the request, which the page opens
 * on. `onConflict()` reloads the request and the overview after a refusal that
 * means the choices moved, and resolves to both — or to null when the page has
 * moved on instead.
 */
export function RequestReview({
  request,
  connection,
  overview,
  offerWatches = false,
  onDone,
  onConflict = async () => null,
  onClose = () => {},
  headingRef,
}) {
  const policies = overviewPolicies(overview);
  const sources = overview.sources ?? [];
  const fallbackPolicy = defaultPolicyFamilyId(policies, overview.defaultPolicyFamilyId);
  const [choice, setChoice] = useState(() => initialConnectionChoice(request, connection, overview));
  const [step, setStep] = useState(0);
  const [linkSources, setLinkSources] = useState(() => rulesShareSources(choice.rules));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Set the moment a decision starts. The disabled buttons only follow on the
  // next render, so a second press in the same moment is refused here rather
  // than sent twice.
  const inFlightRef = useRef(false);
  // The header prints how long the request still has. A pending request lives
  // minutes, so a remainder frozen at first render would go stale while the
  // owner is still reading the page; half a minute is fine-grained enough for
  // a label counted in whole minutes.
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => { headingRef?.current?.focus(); }, []);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);

  const options = connectionOptions(request, connection, overview);
  const approval = approvalFor(choice, options);
  const effectiveRules = approval?.rules ?? choice.rules;
  const valid = Boolean(approval) && !validateGrantRules(effectiveRules, sources);

  // A taken level name is the owner's to fix by typing another, so the refusal
  // goes as soon as they do.
  const changeChoice = (patch) => {
    if ("levelName" in patch && error === t("access.nameFields.levelTaken")) setError("");
    setChoice((current) => ({ ...current, ...patch }));
  };
  const updateRules = (next) => setChoice((current) => ({
    ...current,
    rules: request.requiresAnswer && !next.answer
      ? { ...next, answer: current.rules.answer ?? newGrantRule("answer", fallbackPolicy) }
      : next,
  }));

  function capabilityAction() {
    const permissions = [
      effectiveRules.answer && t("access.auth.cap.answer"),
      effectiveRules.direct && t("access.auth.cap.direct"),
      effectiveRules.notes && t("access.auth.cap.notes"),
    ].filter(Boolean);
    return t("access.auth.allowPrefix", { permissions: permissions.join(" + ") });
  }

  /**
   * Starts the review over from what the gateway serves now, on the
   * Connection step. Permissions come from the refreshed proposal; the names
   * the owner typed stay when the refreshed choice walks the same path.
   */
  async function reloadChoices() {
    let fresh;
    try {
      fresh = await onConflict();
    } catch (failure) {
      setError(authorizationErrorMessage(failure, t("access.auth.reloadError")));
      setBusy(false);
      return;
    }
    if (!fresh) {
      setBusy(false);
      return;
    }
    const reloaded = initialConnectionChoice(fresh.request, fresh.connection, fresh.overview);
    setChoice((current) => samePath(current, reloaded)
      ? { ...reloaded, name: current.name, levelName: current.levelName }
      : reloaded);
    setLinkSources(rulesShareSources(reloaded.rules));
    setStep(0);
    setError(REFRESHED_MESSAGE());
    setBusy(false);
  }

  async function decide(decision) {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setBusy(true);
    setError("");
    try {
      const body = decision === "deny"
        ? { decision: "deny" }
        : { decision: "approve", selection: buildAuthorizationSelection(approval) };
      await decideAccessAuthorization(request.approvalId, body);
      onDone(decision);
    } catch (error) {
      const refusal = error?.serverMessage;
      if (["already-decided", "expired"].includes(refusal)) {
        await onDone(refusal);
        return;
      }
      if (REFRESH_REFUSALS.has(refusal)) {
        await reloadChoices();
        return;
      }
      if (refusal === "level-name-taken") {
        setStep(0);
        setError(t("access.nameFields.levelTaken"));
        setBusy(false);
        return;
      }
      setError(authorizationErrorMessage(error, t("access.auth.saveError")));
      setBusy(false);
    } finally {
      inFlightRef.current = false;
    }
  }

  const idPrefix = `authorization-${request.approvalId}`;
  const replacing = choice.mode === "replace";
  const leadStep = {
    label: t("access.auth.leadLabel"),
    heading: replacing ? t("access.auth.leadHeadingReplace") : t("access.auth.leadHeadingNew"),
    blurb: replacing
      ? t("access.auth.leadBlurbReplace")
      : t("access.auth.leadBlurbNew"),
    canContinue: connectionStepReady(choice, options),
    skipsToReview: replacing || choice.levelChoice !== NEW_LEVEL,
    content: html`<${ConnectionStep}
      choice=${choice}
      options=${options}
      match=${connection.match ?? null}
      onChange=${changeChoice}
      disabled=${busy}
      idPrefix=${idPrefix}
    />`,
  };

  return html`<div class="access-authorization-page">
    <header class="access-page-header">
      <button type="button" class="doc-back access-page-back" disabled=${busy} onClick=${onClose}>${t("access.auth.back")}</button>
      <div>
        <span class="access-eyebrow">${t("access.auth.eyebrow")}</span>
        <h2 id="access-request-title" ref=${headingRef} tabIndex="-1">${t("access.auth.title")}</h2>
      </div>
      <p><strong>${request.clientName}</strong> ${t("access.auth.clientReported")} · ${expiresInLabel(request.expiresAt, now)}</p>
      <dl class="access-request-facts" aria-label=${t("access.auth.factsAria")}>
        <div><dt>${t("access.auth.dtGateway")}</dt><dd>${authorizationEndpointLabel(request.resource, t("access.auth.thisGateway"))}</dd></div>
        <div><dt>${t("access.auth.dtReturnsTo")}</dt><dd>${authorizationEndpointLabel(request.redirectOrigin)}</dd></div>
      </dl>
      ${request.userCode && html`<${PhoneHandoff} userCode=${request.userCode} disabled=${busy} />`}
    </header>
    <${GrantWizard}
      steps=${[t("access.auth.stepPermissions"), t("access.auth.stepDataPrivacy"), t("access.auth.stepReview")]}
      leadStep=${leadStep}
      step=${step}
      onStep=${setStep}
      rules=${choice.rules}
      onRules=${updateRules}
      sources=${sources}
      policies=${policies}
      linkSources=${linkSources}
      onLinkSources=${setLinkSources}
      disabled=${busy}
      requiresAnswer=${request.requiresAnswer}
      offerWatches=${offerWatches}
      idPrefix=${idPrefix}
      error=${error}
      copy=${{
        one: {
          heading: t("access.auth.stepOneHeading"),
          blurb: t("access.auth.stepOneBlurb"),
        },
        two: { heading: t("access.auth.stepTwoHeading") },
        three: { heading: t("access.auth.stepThreeHeading") },
      }}
      review=${approval
        ? html`<${ConnectionReview} approval=${approval} sources=${sources} policies=${policies} />`
        : null}
      leadAction=${html`<button type="button" class="btn-ghost danger" disabled=${busy} onClick=${() => decide("deny")}>${t("access.auth.denyBtn")}</button>`}
      finalAction=${html`<button type="button" class=${effectiveRules.direct ? "btn-primary access-risk-action" : "btn-primary"} disabled=${busy || !valid} onClick=${() => decide("approve")}>${busy ? t("access.auth.saving") : capabilityAction()}</button>`}
    />
  </div>`;
}
