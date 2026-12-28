// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { useState, useMemo, useEffect, useId, useRef } from "preact/hooks";
import { getAdminConfig, setProviderCredentials } from "../api.js";
import {
  resolveGatewayOrigin,
  expandGatewayOriginToken,
  publicBaseUrlFromAdminConfig,
  expandSpecTokens,
  stepBody,
  stepChoice,
} from "@omnesis/core/credentials-tokens";
import { dialogControls, useDialogFocus } from "../components/dialog-focus.js";
import { SetupMarkdown } from "../components/setup-markdown.js";
import { t, tRich } from "../lib/i18n.js";

/**
 * Modal wizard for configuring a provider's credentials. Spec-driven
 * and provider-agnostic — the same component renders both the
 * collector-routed source-credentials flow and the gateway-local
 * model-credentials flow.
 *
 * Renders the spec the gateway returned (intro, why, sequential steps,
 * field schema), tracks the user's progress through the steps, validates
 * pasted fields against the spec's regex patterns, and submits via the
 * supplied `saveCredentials` callback (defaults to the source-credentials
 * `POST /admin/credentials/<fileKey>` for backward-compat).
 *
 * Sequential steps: each is shown alone with Continue / Cancel. The last
 * step opens the field-paste form. Mirrors the CLI flow exactly so users
 * see the same wording in both surfaces.
 *
 * Props:
 *   - entry: { fileKey, providerType, providerName, spec, configured }
 *   - deviceId: string (used by the default source-credentials save path)
 *   - saveCredentials?: ({ fileKey, fields }) => Promise — overrides the
 *     default save call. Pass this when targeting a different endpoint
 *     (e.g. gateway-local model credentials at /admin/model-credentials).
 *   - collectOnly?: boolean — collect the fields and hand them back WITHOUT
 *     saving. Used for a `perAccount` credential, which has no provider-wide
 *     slot: it is threaded through the auth flow and stored under the account
 *     the provider's probe resolves, so nothing is written until that succeeds.
 *   - onClose(updated: boolean, fields?): closes the modal — `updated=true` if
 *     the user completed it. `fields` carries the collected values in
 *     `collectOnly` mode; passing them as an argument rather than through a
 *     state setter is deliberate, since a setter would not have applied by the
 *     time the caller reads it.
 */
/**
 * Hand the collected fields wherever they belong, then close.
 *
 * Extracted so the delivery contract is testable without a DOM. The contract
 * that matters: in `collectOnly` mode the fields reach the caller as an
 * `onClose` ARGUMENT. Routing them through a state setter and reading them
 * back in the caller's `onClose` yields `undefined` — the setter has not
 * applied yet — which strands the caller's auth flow and, with an
 * always-collect pre-flight, reopens this wizard forever.
 */
export async function deliverCredentialFields({
  collectOnly,
  cleaned,
  entry,
  deviceId,
  saveCredentials,
  save,
  onClose,
}) {
  if (collectOnly) {
    onClose(true, cleaned);
    return;
  }
  if (saveCredentials) {
    await saveCredentials({ fileKey: entry.fileKey, fields: cleaned });
  } else {
    await save({ fileKey: entry.fileKey, deviceId, fields: cleaned });
  }
  onClose(true);
}

/**
 * What the form sends: the shown fields as typed, and the hidden ones that have
 * a value. A hidden default is what a step of the guide had the user register,
 * so without the guide only a value they could choose on the form is sent.
 */
export function credentialFieldsToSend(spec, values, sawSteps) {
  const chosen = spec.wizard.steps.map((step) => stepChoice(step, spec.fields)?.name);
  const cleaned = {};
  for (const { name, hidden } of spec.fields) {
    const value = (values[name] ?? "").trim();
    if (!hidden || (value && (sawSteps || chosen.includes(name)))) cleaned[name] = value;
  }
  return cleaned;
}

export function CredentialsWizard({ entry, deviceId, saveCredentials, collectOnly, startAtForm = false, onClose }) {
  const { spec, providerName } = entry;
  const totalSteps = spec.wizard.steps.length;
  // Phases: -1 = intro, 0..totalSteps-1 = steps, totalSteps = paste form.
  const [phase, setPhase] = useState(startAtForm ? totalSteps : -1);
  const [sawSteps, setSawSteps] = useState(!startAtForm);
  const [fields, setFields] = useState(() => {
    const init = {};
    for (const f of spec.fields) init[f.name] = "";
    return init;
  });
  const [errors, setErrors] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [gatewayOrigin, setGatewayOrigin] = useState("");
  const panelRef = useRef(null);
  const titleId = useId();
  const fieldsId = useId();
  useDialogFocus({ panelRef, initialFocus: () => dialogControls(panelRef.current?.querySelector(".creds-wizard-body"))[0] ?? panelRef.current?.querySelector(".creds-wizard-btn-primary"), onClose: () => onClose(false), closeDisabled: submitting });

  // Resolve the gateway's externally-reachable origin on mount (prefer the
  // configured publicBaseUrl, else the portal's own origin), then seed any
  // token-bearing field defaults with the resolved value so the user does not
  // have to type them. Only untouched fields are seeded.
  useEffect(() => {
    (async () => {
      let publicBaseUrl;
      try {
        publicBaseUrl = publicBaseUrlFromAdminConfig(await getAdminConfig());
      } catch {
        /* config unreachable — fall back to the browser origin */
      }
      const origin = resolveGatewayOrigin(publicBaseUrl);
      setGatewayOrigin(origin);
      setFields((prev) => {
        const next = { ...prev };
        for (const f of spec.fields) {
          if (!prev[f.name] && f.default) next[f.name] = expandGatewayOriginToken(f.default, origin);
        }
        return next;
      });
    })();
  }, [spec]);

  // Expand tokens in the spec with the resolved origin
  const expandedSpec = useMemo(() => {
    return expandSpecTokens(spec, gatewayOrigin);
  }, [spec, gatewayOrigin]);

  const advance = () => {
    if (phase >= totalSteps - 1) setSawSteps(true);
    setPhase((p) => Math.min(p + 1, totalSteps));
  };
  const back = () => setPhase((p) => Math.max(p - 1, -1));

  const validate = () => {
    const next = {};
    let ok = true;
    for (const f of expandedSpec.fields) {
      const v = (fields[f.name] ?? "").trim();
      if (!v) {
        if (f.required === false) continue;
        next[f.name] = t("sources.creds.required", { label: f.label });
        ok = false;
        continue;
      }
      if (f.pattern) {
        try {
          const re = new RegExp(f.pattern);
          if (!re.test(v)) {
            next[f.name] = f.patternHint ?? t("sources.creds.invalidFormat", { label: f.label });
            ok = false;
          }
        } catch {
          /* malformed regex — skip client-side validation, server will catch it */
        }
      }
    }
    setErrors(next);
    return ok;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validate()) return;
    setSubmitting(true);
    setSubmitError("");
    try {
      const cleaned = credentialFieldsToSend(expandedSpec, fields, sawSteps);
      await deliverCredentialFields({
        collectOnly,
        cleaned,
        entry,
        deviceId,
        saveCredentials,
        save: setProviderCredentials,
        onClose,
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    }
    setSubmitting(false);
  };

  const renderIntro = () => html`
    <div class="creds-wizard-section">
      <${SetupMarkdown} className="creds-wizard-intro" text=${expandedSpec.wizard.intro} />
      <div class="creds-wizard-why">
        <strong>Why?</strong>
        <${SetupMarkdown} text=${expandedSpec.wizard.why} />
      </div>
      <p class="creds-wizard-est">${t("sources.creds.estMinutes", { count: expandedSpec.wizard.estMinutes })}</p>
    </div>
  `;

  const renderChoice = (field) => html`
    <div class="creds-wizard-field">
      <label class="creds-wizard-field-label" for=${`${fieldsId}-${field.name}`}>${field.label}</label>
      <select
        id=${`${fieldsId}-${field.name}`}
        class="creds-wizard-field-input"
        value=${fields[field.name] || field.default}
        onChange=${(e) => setFields((f) => ({ ...f, [field.name]: e.target.value }))}
      >
        ${field.options.map((o) => html`<option key=${o.value} value=${o.value}>${o.label}</option>`)}
      </select>
    </div>
  `;

  const renderStep = (step, idx) => html`
    <div class="creds-wizard-section">
      <div class="creds-wizard-step-num">${t("sources.creds.stepOf", { step: idx + 1, total: totalSteps })}</div>
      <h3 class="creds-wizard-step-title">${step.title}</h3>
      ${stepChoice(step, expandedSpec.fields) ? renderChoice(stepChoice(step, expandedSpec.fields)) : null}
      ${step.kind === "open-url" && step.url
        ? html`
          <a class="creds-wizard-link" href=${step.url} target="_blank" rel="noopener noreferrer">
            ${t("sources.creds.openUrl", { url: step.url.replace(/^https:\/\//, "") })}
          </a>
        `
        : null
      }
      <${SetupMarkdown}
        className="creds-wizard-step-body"
        text=${stepBody(step, expandedSpec.fields, fields)}
        linkValues=${false}
      />
    </div>
  `;

  // The redirect URL field is pre-filled from the resolved origin (see the
  // mount effect) so the user doesn't retype it; the copyable exact value
  // lives in the step body where the whitelisting happens.
  const renderForm = () => html`
    <form class="creds-wizard-form" onSubmit=${handleSubmit}>
      <div class="creds-wizard-section">
        <h3 class="creds-wizard-step-title">${t("sources.creds.pasteTitle")}</h3>
        <p class="creds-wizard-step-body">
          ${collectOnly
            ? t("sources.creds.collectOnlyBody")
            : tRich("sources.creds.saveBody", {
                path: html`<code>~/.config/omnesis/${entry.fileKey}-credentials.json</code>`,
                host: t(saveCredentials ? "sources.creds.hostGateway" : "sources.creds.hostCollector"),
              })}
        </p>
      </div>
      ${startAtForm && expandedSpec.wizard.steps.map((step) => stepChoice(step, expandedSpec.fields)).filter(Boolean).map(renderChoice)}
      ${expandedSpec.fields.filter((field) => !field.hidden).map((field) => html`
        <div class="creds-wizard-field" key=${field.name}>
          <label class="creds-wizard-field-label" for=${`${fieldsId}-${field.name}`}>
            ${field.required === false ? t("sources.creds.optional", { label: field.label }) : field.label}
          </label>
          <input
            id=${`${fieldsId}-${field.name}`}
            class=${errors[field.name] ? "creds-wizard-field-input error" : "creds-wizard-field-input"}
            aria-required=${field.required === false ? "false" : "true"}
            aria-invalid=${errors[field.name] ? "true" : undefined}
            aria-describedby=${errors[field.name] ? `${fieldsId}-${field.name}-error` : undefined}
            type=${field.secret ? "password" : "text"}
            placeholder=${field.placeholder ?? ""}
            value=${fields[field.name] ?? ""}
            onInput=${(e) => setFields((f) => ({ ...f, [field.name]: e.target.value }))}
            disabled=${submitting}
            autocomplete="off"
            spellcheck="false"
          />
          ${errors[field.name]
            ? html`<div id=${`${fieldsId}-${field.name}-error`} class="creds-wizard-field-error">${errors[field.name]}</div>`
            : null}
        </div>
      `)}
      ${submitError
        ? html`<div class="creds-wizard-submit-error" role="alert">${submitError}</div>`
        : null}
    </form>
  `;

  const phaseContent =
    phase === -1
      ? renderIntro()
      : phase < totalSteps
        ? renderStep(expandedSpec.wizard.steps[phase], phase)
        : renderForm();

  const isFinalPhase = phase === totalSteps;
  const primaryLabel = phase === -1 ? t("sources.creds.start") : phase < totalSteps - 1 ? t("sources.creds.continue") : phase === totalSteps - 1 ? t("sources.creds.haveCreds") : submitting ? t("sources.creds.saving") : t("sources.creds.save");

  return html`
    <div class="creds-wizard-overlay" onClick=${(e) => {
      // Keep clicks inside this overlay from reaching the underlying flow.
      e.stopPropagation();
      if (e.target === e.currentTarget && !submitting) onClose(false);
    }}>
      <div ref=${panelRef} tabindex="-1" role="dialog" aria-modal="true" aria-labelledby=${titleId} class="creds-wizard-modal" onClick=${(e) => e.stopPropagation()}>
        <header class="creds-wizard-header">
          <h2 id=${titleId} class="creds-wizard-title">${t("sources.creds.title", { providerName })}</h2>
          <button class="creds-wizard-close" onClick=${() => onClose(false)} disabled=${submitting} aria-label=${t("sources.creds.close")}>×</button>
        </header>

        <div class="creds-wizard-body">
          ${phaseContent}
        </div>

        <footer class="creds-wizard-footer">
          ${phase > -1
            ? html`<button class="creds-wizard-btn-secondary" onClick=${back} disabled=${submitting}>${t("sources.creds.back")}</button>`
            : html`<span></span>`}
          ${isFinalPhase
            ? html`
              <button
                type="button"
                class="creds-wizard-btn-primary"
                onClick=${handleSubmit}
                disabled=${submitting}
              >${submitting ? t("sources.creds.saving") : t("sources.creds.save")}</button>
            `
            : html`
              <button
                type="button"
                class="creds-wizard-btn-primary"
                onClick=${advance}
                disabled=${submitting}
              >${primaryLabel}</button>
            `}
        </footer>
      </div>
    </div>
  `;
}
