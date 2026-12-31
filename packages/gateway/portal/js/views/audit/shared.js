// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Vocabulary specific to the Privacy surfaces: the exchange-outcome map, the
 * three fixed actor glyphs, the review copy, and the page chrome. The
 * formatters and the lifecycle status chip that Watches also speaks live in
 * `../shared/privacy-vocabulary.js`.
 *
 * The glyphs are deliberately abstract. An exchange has exactly three actors —
 * the external agent that asked, Omnesis which drafted, and the privacy check
 * which decided — and each gets one fixed mark. The caller's display name is
 * self-asserted, so a vendor logo would assert an identity Omnesis cannot
 * verify; and the reviewer is a function of Omnesis rather than a product, so
 * it gets a lock rather than anything logo-shaped. Every glyph paints in
 * `currentColor` and sits at lower visual weight than the text label beside it,
 * so the whole design survives being read in monochrome.
 */

import { html } from "htm/preact";
import { ThinkingDots } from "../../components/thinking-dots.js";
import { StatusMark } from "../shared/privacy-vocabulary.js";

import { LoadMore } from "../../components/load-more.js";
import { KindIcon } from "../../lib/device-kind-icon.js";
import { AssistantMarkdown } from "../../components/agent/assistant-markdown.js";
import { policyEditorPath } from "../../lib/policy-path.js";
import { withReturnPath } from "../../lib/return-path.js";
import { t } from "../../lib/i18n.js";
import { navigate } from "../../lib/router.js";
import { AGENT_ICONS, AgentIcon, agentIconForApp } from "../access/agent-brand.js";

/**
 * The surface every verbatim quote in this section is drawn on: the request as
 * it arrived, the answer the agent drafted, the reviewer's own account of it,
 * the text that left, and the comparison between the last two. Prose Omnesis
 * wrote about an exchange never takes it — the contrast is what tells a reader
 * whose words they are looking at.
 */
export const PRIVACY_QUOTE_CLASS = "privacy-quote";

/** A quote of plain prose, as opposed to the comparison's own line grid. */
export const PRIVACY_PROSE_QUOTE_CLASS = `${PRIVACY_QUOTE_CLASS} privacy-quote--prose`;

export function privacyApprovalDocument(payload) {
  if (typeof payload?.id === "string") return payload;
  return payload?.approval && typeof payload.approval.id === "string" ? payload.approval : null;
}

export function privacyConversationDocument(payload) {
  if (typeof payload?.id === "string") return payload;
  return payload?.conversation && typeof payload.conversation.id === "string"
    ? payload.conversation
    : null;
}

/**
 * Outcome tones, split by the one question a reader scanning this screen is
 * asking: did an answer reach the caller? Two of these say yes, two say no, and
 * the rest have not reached an answer — which is what the stylesheet paints, so
 * that the answer is legible before the label is read.
 */
const OUTCOME_TONE = {
  checking: "waiting",
  needs_review: "review",
  ready: "waiting",
  shared: "released",
  shared_with_reductions: "reduced",
  not_shared: "kept",
  failed: "failed",
  canceled: "kept",
};

function outcomeLabel(outcome) {
  switch (outcome) {
    case "checking": return t("access.audit.shared.outcomeChecking");
    case "needs_review": return t("access.audit.shared.outcomeNeedsReview");
    case "ready": return t("access.audit.shared.outcomeReady");
    case "shared": return t("access.audit.shared.outcomeShared");
    case "shared_with_reductions": return t("access.audit.shared.outcomeSharedReduced");
    case "not_shared": return t("access.audit.shared.outcomeNotShared");
    case "failed": return t("access.audit.shared.outcomeFailed");
    case "canceled": return t("access.audit.shared.outcomeCanceled");
    default: return null;
  }
}

export function privacyOutcomeDisplay(outcome) {
  const label = outcomeLabel(outcome);
  if (!label) return { tone: "unknown", label: t("access.audit.shared.outcomeUnknown"), known: false };
  return { tone: OUTCOME_TONE[outcome], label, known: true };
}

/**
 * A released answer the agent has not collected yet, said by who released it:
 * "Approved" when the owner did, "Released" when the policy did. Either way it
 * waits for the agent (`waitingOn: "agent"`), never for the owner.
 */
function readyLabel(exchange, recipient) {
  return exchange?.userDecision === "approved"
    ? t("access.audit.shared.readyFor", { recipient })
    : t("access.audit.shared.releasedFor", { recipient });
}

export function privacyExchangeOutcomeDisplay(exchange) {
  const display = privacyOutcomeDisplay(exchange?.outcome);
  const recipient = externalAgentReference(exchange);
  if (exchange?.outcome === "ready") return { ...display, label: readyLabel(exchange, recipient) };
  if (exchange?.outcome === "shared") return { ...display, label: t("access.audit.shared.sharedWith", { recipient }) };
  if (exchange?.outcome === "shared_with_reductions") {
    return { ...display, label: t("access.audit.shared.sharedWithReduced", { recipient }) };
  }
  if (exchange?.outcome !== "failed") return display;
  return {
    ...display,
    label: privacyAnswerGenerationFailed(exchange)
      ? t("access.audit.shared.failedAnswer")
      : t("access.audit.shared.failedCheck"),
  };
}

export const PRIVACY_FEED_FILTERS = [
  { value: "all", get label() { return t("access.audit.shared.filterAll"); } },
  { value: "shared", get label() { return t("access.audit.shared.filterShared"); } },
  { value: "not_shared", get label() { return t("access.audit.shared.filterNotShared"); } },
  { value: "failed", get label() { return t("access.audit.shared.filterFailed"); } },
  { value: "waiting", get label() { return t("access.audit.shared.filterWaiting"); } },
];

const FEED_FILTER_BY_OUTCOME = {
  shared: "shared",
  shared_with_reductions: "shared",
  not_shared: "not_shared",
  canceled: "not_shared",
  failed: "failed",
  checking: "waiting",
  ready: "waiting",
  needs_review: "waiting",
};

/**
 * Whether one exchange belongs under one filter.
 *
 * An outcome this build cannot classify — a gateway ahead of the portal can
 * name one — passes every filter rather than none. On the one screen that
 * reports what left this machine, a row the reader can see under "All" and
 * nowhere else is a row the filter has hidden, and hiding is the failure this
 * page cannot afford; the row carries the chip that says its outcome could not
 * be read, so it is never mistaken for the filter it was found under.
 */
export function privacyFeedFilterMatches(filter, exchange) {
  if (filter === "all") return true;
  const bucket = FEED_FILTER_BY_OUTCOME[exchange?.outcome];
  return bucket === undefined || bucket === filter;
}

/**
 * The same outcomes, said the way a feed row has room to say them.
 *
 * Every row opens with the caller's name — "Atlas Desk asked" — so an outcome
 * that names the recipient again spends the row's width restating the word
 * beside it. The shared labels are shortened; a released answer keeps the
 * recipient, because "waiting" alone does not say who it waits for, and a row
 * that reads as waiting on the owner after the owner approved it misleads.
 */
function feedOutcomeLabel(outcome) {
  switch (outcome) {
    case "shared": return t("access.audit.shared.feedShared");
    case "shared_with_reductions": return t("access.audit.shared.feedSharedReduced");
    default: return null;
  }
}

export function privacyFeedOutcomeDisplay(exchange) {
  const display = privacyExchangeOutcomeDisplay(exchange);
  const label = feedOutcomeLabel(exchange?.outcome);
  return display.known && label ? { ...display, label } : display;
}

/**
 * One exchange's outcome, on a row in a list of them: a mark in the outcome's
 * colour beside a muted label. A page where every row wears a filled chip
 * spends its loudest mark on its most ordinary fact; the review a row still
 * owes stands out by its label's colour and weight rather than by a badge.
 */
export function PrivacyFeedOutcome({ exchange }) {
  const display = privacyFeedOutcomeDisplay(exchange);
  return html`<${StatusMark}
    tone=${display.tone}
    label=${display.label}
    marker=${exchange?.status === "running" ? html`<${ThinkingDots} />` : null}
  />`;
}

export function PrivacyOutcome({ outcome, exchange }) {
  const display = exchange
    ? privacyExchangeOutcomeDisplay(exchange)
    : privacyOutcomeDisplay(outcome);
  return html`<span class=${`privacy-chip privacy-chip--${display.tone}`}>${display.label}</span>`;
}

/**
 * The closed set of audit statuses a ledger row may render. The gateway maps
 * every raw producer token — a reviewer decision, or a model's terminal stop
 * reason drawn from an open string — onto `{code,label}` and drops the rest, so
 * anything that is not one of the four codes renders nothing at all rather than
 * arriving on screen styled as if it meant something.
 */
const AUDIT_STATUS_TONE = {
  allowed: "released",
  reduced: "reduced",
  held: "review",
  blocked: "kept",
};

export function auditStatusDisplay(status) {
  const tone = AUDIT_STATUS_TONE[status?.code];
  if (!tone) return null;
  const label = typeof status.label === "string" ? status.label.trim() : "";
  if (!label) return null;
  return { tone, label };
}

export function PrivacyAuditStatus({ status }) {
  const display = auditStatusDisplay(status);
  if (!display) return null;
  return html`<span class=${`privacy-chip privacy-chip--${display.tone}`}>${display.label}</span>`;
}

export function externalAgentName(value) {
  return value?.externalAgent?.displayName || value?.displayName || t("access.audit.shared.externalAgent");
}

/**
 * A caller's display name often trails the registry slug it connected under —
 * `Atlas (openclaw)`. Only a bare lowercase token in trailing parentheses is
 * treated as a slug, so a caller that genuinely names itself `Acme (support
 * desk)` keeps every word.
 */
const AGENT_SLUG_SUFFIX = /\s*\([a-z0-9][a-z0-9._-]*\)$/;

/**
 * The name the narrative uses. Which integration a caller arrived through is
 * implementation detail in a plain-language story — a reader needs "Atlas
 * asked". `externalAgentName` is the full name, slug included, which the
 * exchange states among the caller's own claims about itself.
 */
export function externalAgentNarrativeName(value) {
  const supplied = value?.externalAgent?.narrativeName || value?.narrativeName;
  if (typeof supplied === "string" && supplied.trim()) return supplied.trim();
  const name = externalAgentName(value);
  return name.replace(AGENT_SLUG_SUFFIX, "").trim() || name;
}

export function externalAgentReference(value) {
  const name = externalAgentNarrativeName(value);
  return name === t("access.audit.shared.externalAgent") ? t("access.audit.shared.theExternalAgent") : name;
}

export function externalAgentConnectionName(value) {
  const name = value?.externalAgent?.connectionName || value?.connectionName;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

/* ── The three fixed actor glyphs ─────────────────────────────────────────── */

/**
 * The external caller, when nothing names its app or its device. A vendor logo
 * is drawn only from the app name an OAuth client registered — never from a
 * display name, which proves nothing about who is behind it. An arrow leaving
 * an enclosure: something outside the boundary, reaching in.
 */
export function ExternalAgentGlyph() {
  return html`<svg
    class="privacy-glyph privacy-glyph--external"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M13.5 4.5H19.5V10.5" />
    <path d="M19.5 4.5L12.5 11.5" />
    <path d="M18 14.5V17.5C18 18.6 17.1 19.5 16 19.5H6.5C5.4 19.5 4.5 18.6 4.5 17.5V8C4.5 6.9 5.4 6 6.5 6H9.5" />
  </svg>`;
}

/** The owner, deciding: a person. */
export function OwnerGlyph() {
  return html`<svg
    class="privacy-glyph privacy-glyph--owner"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <circle cx="12" cy="8.5" r="3.5" />
    <path d="M5 19.5C5.9 16.3 8.7 14.5 12 14.5C15.3 14.5 18.1 16.3 19 19.5" />
  </svg>`;
}

/** Omnesis itself, drafting inside the boundary. */
export function OmnesisGlyph() {
  return html`<span class="privacy-glyph privacy-glyph--omnesis omnesis-mark" aria-hidden="true"></span>`;
}

/**
 * The privacy check. A closed padlock, monochrome and deliberately not
 * logo-shaped: the reviewer is a function of Omnesis, not a vendor with a mark
 * of its own.
 */
function PrivacyCheckGlyph() {
  return html`<svg
    class="privacy-glyph privacy-glyph--check"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <rect x="4.75" y="10.25" width="14.5" height="9.5" rx="2" />
    <path d="M8 10.25V7.5C8 5.29 9.79 3.5 12 3.5C14.21 3.5 16 5.29 16 7.5V10.25" />
    <circle cx="12" cy="15" r="1.35" fill="currentColor" stroke="none" />
  </svg>`;
}

const ACTOR_GLYPHS = {
  external: ExternalAgentGlyph,
  omnesis: OmnesisGlyph,
  check: PrivacyCheckGlyph,
};

/**
 * One actor on the spine. The text carries the meaning; the glyph is
 * decorative reinforcement, which is why it is `aria-hidden` and set at a
 * lower weight than the label. An external caller is drawn with its own mark
 * when it has one (see `CallerMark`), so the same caller looks the same here
 * as on the Access and Devices pages.
 */
export function PrivacyActor({ kind, label, caller = null, working = false }) {
  const Glyph = ACTOR_GLYPHS[kind] ?? ExternalAgentGlyph;
  return html`<span class="privacy-actor">
    ${kind === "external"
      ? html`<${CallerMark} caller=${caller} size=${16} class="privacy-glyph privacy-glyph--device" fallback=${html`<${Glyph} />`} />`
      : html`<${Glyph} />`}
    <span class="privacy-actor-label">${label}${working ? html`<${ThinkingDots} />` : null}</span>
  </span>`;
}

/**
 * A caller's own mark: the logo of the app an OAuth caller signed in from —
 * the one the Access page shows for that connection — or, for a paired
 * device, its kind's icon from the Devices page. `fallback` (default nothing)
 * when it has neither. `caller` is an exchange, an approval or a Direct session.
 */
export function CallerMark({ caller, size, class: className, fallback = null }) {
  const icon = externalAgentAppIcon(caller);
  if (icon) {
    return html`<span class="privacy-caller-logo" aria-hidden="true"><${AgentIcon} icon=${icon} size=${size} /></span>`;
  }
  const deviceKind = externalAgentDeviceKind(caller);
  return deviceKind ? html`<${KindIcon} kind=${deviceKind} size=${size} class=${className} />` : fallback;
}

/** The kind of the paired device that asked, when a device did. */
export function externalAgentDeviceKind(value) {
  const kind = value?.externalAgent?.deviceKind ?? value?.deviceKind;
  return typeof kind === "string" && kind ? kind : null;
}

const ANTHROPIC_MARK = { providerId: "anthropic" };

/** Use the provider mark for the coding client and the app mark for Claude apps.
 * Only OAuth client metadata identifies an app here, never an owner-assigned label. */
export function externalAgentAppIcon(value) {
  const icon = agentIconForApp(value?.externalAgent?.clientName ?? value?.clientName);
  return icon === AGENT_ICONS["claude-code"] ? ANTHROPIC_MARK : icon;
}

/* ── Review copy ──────────────────────────────────────────────────────────── */

/**
 * Sentence case per word, splitting on spaces only. A hyphen or an apostrophe
 * inside a word is not a word boundary here, so `e-mail` stays `E-mail` rather
 * than becoming `E-Mail`.
 */
function titleCase(value) {
  return String(value)
    .replaceAll("_", " ")
    .split(" ")
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(" ");
}

/**
 * How one finding names itself on a chip.
 *
 * A finding about anyone other than the operator is named by that fact and
 * nothing else — `other_person` and `multiple_people` both mean "not you", and
 * which of the two it is would only narrow down who. The category itself is
 * free text the reviewer model authors, so there is no table to look it up in;
 * it is presented as written, with `_` read as a space.
 */
function privacyFindingLabel(finding) {
  if (finding?.subject === "other_person" || finding?.subject === "multiple_people") {
    return t("access.audit.shared.anotherPerson");
  }
  const raw = String(finding?.category ?? "").trim();
  const category = titleCase(raw || t("access.audit.shared.sensitiveInfo"));
  return finding?.detailLevel === "exact" && !category.startsWith("Exact ")
    ? t("access.audit.shared.exactCategory", { category: category.toLowerCase() })
    : category;
}

const AUTOMATIC_CHECK_FALLBACKS = new Set([
  "not_configured",
  "request_failed",
  "invalid_output",
]);

const PRIVACY_REVIEW_FAILURES = new Set([
  ...AUTOMATIC_CHECK_FALLBACKS,
  "context_window_exceeded",
  "output_truncated",
]);

/**
 * Why Omnesis is holding an answer. A check that ran but was not sure enough to
 * decide found something, so its own words are shown; one that could not finish
 * says why in its rationale.
 */
export function privacyPauseCopy(review) {
  if (AUTOMATIC_CHECK_FALLBACKS.has(review?.fallbackCause)) {
    return {
      title: t("access.audit.shared.pauseUnavailableTitle"),
      message: t("access.audit.shared.pauseUnavailableMessage"),
    };
  }
  if (review?.fallbackCause === "hard_stop") {
    return {
      title: t("access.audit.shared.pauseHardStopTitle"),
      message: t("access.audit.shared.pauseHardStopMessage"),
    };
  }
  if (review?.fallbackCause === "low_confidence") {
    return {
      title: t("access.audit.shared.pauseUnsureTitle"),
      message: review.rationale || t("access.audit.shared.pausePolicyFallback"),
    };
  }
  if (PRIVACY_REVIEW_FAILURES.has(review?.fallbackCause)) {
    return {
      title: t("access.audit.shared.pauseUnavailableTitle"),
      message: review.rationale || t("access.audit.shared.pauseUnavailableMessage"),
    };
  }
  return {
    title: t("access.audit.shared.pausePolicyTitle"),
    message: review?.rationale || t("access.audit.shared.pausePolicyFallback"),
  };
}

/** Whether a review is the fallback written when the automatic check could not run. */
export function privacyAutomaticCheckFellBack(review) {
  return AUTOMATIC_CHECK_FALLBACKS.has(review?.fallbackCause);
}

export function reviewFindings(review) {
  return privacyAutomaticCheckFellBack(review) ? [] : review?.findings ?? [];
}

export function PrivacyFindingChips({ findings, limit = 4 }) {
  const labels = [...new Set(findings.map(privacyFindingLabel))].slice(0, limit);
  if (labels.length === 0) return null;
  return html`<div class="privacy-finding-labels" aria-label="Information the check found">
    ${labels.map((label) => html`<span key=${label}>${label}</span>`)}
  </div>`;
}

function isHardStop(record) {
  return record?.review?.fallbackCause === "hard_stop";
}

function isPostApprovalHardStop(record) {
  if (!isHardStop(record)) return false;
  if (record?.userDecision === "approved_but_blocked") return true;
  if (record?.approval?.status === "approved" || record?.approval?.status === "denied") return true;
  // Approval detail records expose their own approval status rather than a
  // nested approval object. A hard stop on one of these records can only have
  // happened after the held candidate was submitted for one-time release.
  return typeof record?.id === "string"
    && (record.status === "approved" || record.status === "denied");
}

/**
 * Failure copy is deliberately supplied by the gateway's privacy presentation,
 * rather than derived from an audit payload here. Audit payloads can contain
 * private request context; this field is the reviewed, safe explanation an
 * operator needs to understand why nothing left Omnesis.
 */
export function privacyFailureMessage(value) {
  const candidates = [
    value?.failureMessage,
    value?.failure?.message,
    value?.display?.failureMessage,
    value?.display?.failure?.message,
  ];
  return candidates.find((candidate) => typeof candidate === "string" && candidate.trim())?.trim()
    ?? null;
}

/**
 * The machine code and the provider's own disposition metadata behind a
 * failure, for the diagnostic chip. Both are gateway-vetted: the code is an
 * Omnesis constant, and the detail carries only an HTTP status and envelope
 * codes, never provider prose.
 */
export function privacyFailureDiagnostics(value) {
  const failure = value?.failure ?? value?.display?.failure ?? null;
  const code = typeof failure?.code === "string" && failure.code.trim() ? failure.code.trim() : null;
  const detail =
    typeof failure?.detail === "string" && failure.detail.trim() ? failure.detail.trim() : null;
  return code || detail ? { code, detail } : null;
}

export function privacyDisplayedAnswer(exchange) {
  const answer = exchange?.draftAnswer ?? exchange?.pendingCandidate ?? exchange?.sharedAnswer;
  return typeof answer === "string" && answer.trim() ? answer : null;
}

export function privacyAnswerGenerationFailed(exchange) {
  if (exchange?.outcome !== "failed") return false;
  if (exchange?.failure?.stage) return exchange.failure.stage === "answer_generation";
  return !privacyDisplayedAnswer(exchange) && !privacyTechnicalReviewFailed(exchange);
}

export function privacyReviewFailed(exchange) {
  if (exchange?.outcome === "failed" && exchange?.failure?.stage) {
    return exchange.failure.stage === "privacy_check";
  }
  return privacyTechnicalReviewFailed(exchange)
    || (exchange?.outcome === "failed" && Boolean(privacyDisplayedAnswer(exchange)));
}

function privacyTechnicalReviewFailed(exchange) {
  return PRIVACY_REVIEW_FAILURES.has(exchange?.review?.fallbackCause);
}

/**
 * The decision, phrased as a full sentence for the spine's third card.
 *
 * Every branch below is reached by recognising a decision or an outcome. There
 * is deliberately no reassuring default: an outcome this portal cannot read
 * says so, because "Nothing was shared." asserted about a state we did not
 * understand is the one wrong answer this sentence can give.
 */
export function exchangeDecisionCopy(exchange) {
  const recipient = externalAgentReference(exchange);
  if (isHardStop(exchange)) {
    return isPostApprovalHardStop(exchange)
      ? t("access.audit.shared.decisionPostHardStop")
      : t("access.audit.shared.decisionAutoHardStop");
  }
  if (exchange?.userDecision === "approved_but_blocked") {
    return t("access.audit.shared.decisionPostHardStop");
  }
  if (exchange?.userDecision === "approved") {
    const waitingRecipient = recipient === t("access.audit.shared.theExternalAgent")
      ? t("access.audit.shared.theExternalAgentCap")
      : recipient;
    return exchange.outcome === "ready"
      ? t("access.audit.shared.decisionApprovedWaiting", { recipient: waitingRecipient })
      : t("access.audit.shared.decisionApprovedShared", { recipient });
  }
  if (exchange?.userDecision === "denied") return t("access.audit.shared.decisionDenied");
  if (exchange?.userDecision === "expired") return t("access.audit.shared.decisionExpired");
  if (exchange?.outcome === "shared") {
    return t("access.audit.shared.decisionPolicyShared", { recipient });
  }
  if (exchange?.outcome === "shared_with_reductions") {
    return t("access.audit.shared.decisionPolicyReduced", { recipient });
  }
  if (exchange?.outcome === "ready") {
    return t("access.audit.shared.decisionAutoReady", { recipient });
  }
  if (exchange?.outcome === "needs_review") {
    return t("access.audit.shared.decisionNeedsReview");
  }
  if (exchange?.outcome === "checking") {
    return exchange.status === "running" && !privacyDisplayedAnswer(exchange)
      ? t("access.audit.shared.decisionUnwritten")
      : t("access.audit.shared.decisionChecking");
  }
  if (exchange?.denialReason === "approval_not_available") {
    if (PRIVACY_REVIEW_FAILURES.has(exchange.review?.fallbackCause)) {
      return t("access.audit.shared.decisionAutoCheckFallback");
    }
    if (exchange.review?.fallbackCause === "low_confidence") {
      return t("access.audit.shared.decisionUnsureNoApprovalFlow");
    }
    return t("access.audit.shared.decisionNoApprovalFlow");
  }
  if (exchange?.outcome === "failed"
    && AUTOMATIC_CHECK_FALLBACKS.has(exchange?.review?.fallbackCause)) {
    return t("access.audit.shared.decisionAutoCheckFallback");
  }
  if (exchange?.outcome === "failed") {
    return privacyAnswerGenerationFailed(exchange)
      ? t("access.audit.shared.decisionGenerationFailed")
      : t("access.audit.shared.decisionCheckFailed");
  }
  if (exchange?.outcome === "canceled") return t("access.audit.shared.decisionCanceled");
  if (exchange?.outcome === "not_shared") return t("access.audit.shared.decisionNotShared");
  return t("access.audit.shared.decisionUnknown");
}

export function PrivacyAnswerContent({ answer, className }) {
  return html`<${AssistantMarkdown} text=${answer || ""} copyable=${true} review=${true}
    className=${`${className} doc-content`} />`;
}

/* ── Page chrome ──────────────────────────────────────────────────────────── */

export function PrivacyHealthBanner({ health }) {
  if (health?.status !== "attention") return null;
  return html`<div class="privacy-banner warning privacy-health-banner" role="status">
    ${t("access.audit.shared.reviewerHealthBanner")}
  </div>`;
}

export function PrivacyActivityLoadFailure({ error, onRetry }) {
  return html`<${LoadMore}
    hasMore=${true}
    error=${error}
    onLoadMore=${onRetry}
    label=${t("access.audit.shared.retryLoadingActivity")}
  />`;
}

export function privacyResolutionCopy(response, identity = null) {
  if (response?.status === "released" || response?.status === "released_with_reductions") {
    const recipient = externalAgentReference(identity);
    return {
      title: t("access.audit.shared.resApprovedTitle"),
      message: t("access.audit.shared.resApprovedMessage", { recipient }),
    };
  }
  if (response?.status === "denied" && response.reason === "hard_stop") {
    return {
      title: t("access.audit.shared.resBlockedTitle"),
      message: t("access.audit.shared.resBlockedMessage"),
    };
  }
  if (response?.status === "denied" && response.reason === "expired") {
    return { title: t("access.audit.shared.resExpiredTitle"), message: t("access.audit.shared.decisionNotShared") };
  }
  return { title: t("access.audit.shared.resNotSharedTitle"), message: t("access.audit.shared.decisionNotShared") };
}

/**
 * The exchange-scoped detail path a feed row opens. `from`, the page the link
 * sits on, is what the exchange's page leads back to.
 */
export function exchangeDetailPath(conversationId, taskId, from = null) {
  return withReturnPath(`/portal/audit/conversations/${encodeURIComponent(conversationId)}`
    + `/exchanges/${encodeURIComponent(taskId)}`, from);
}

/**
 * The policy family a review record names, or null when it names none — a
 * record written before families were recorded carries only a content hash,
 * and nothing here guesses which family that hash belonged to.
 */
export function reviewedPolicyFamily(review) {
  const id = review?.policyFamilyId;
  const name = review?.policyFamilyName;
  if (typeof id !== "string" || id.length === 0) return null;
  if (typeof name !== "string" || name.trim().length === 0) return null;
  return { id, name };
}

/**
 * Which policy a review ran under, where the record says.
 *
 * The name is a link to the policy's own page, except where this line sits
 * inside an element that is itself a link — an anchor cannot contain another —
 * so a feed row names the policy in plain text and the pages it opens carry
 * the link.
 */
export function PrivacyReviewedUnder({ review, link = true }) {
  const family = reviewedPolicyFamily(review);
  if (!family) return null;
  const href = policyEditorPath(family.id);
  return html`<span class="privacy-reviewed-under">
    ${t("access.audit.shared.reviewedUnderPrefix")}${" "}
    ${link
      ? html`<a
          href=${href}
          onClick=${(event) => { event.preventDefault(); navigate(href); }}
        >${family.name}</a>`
      : html`<span class="privacy-reviewed-under-name">${family.name}</span>`}
  </span>`;
}
