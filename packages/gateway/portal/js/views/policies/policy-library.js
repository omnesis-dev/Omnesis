// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The privacy policies an access level can name, and the page one opens on.
//
// A policy decides what may leave this machine in an answer. The library is
// the Policies tab of Settings, and each policy opens at its own address the
// way an access level does on the Access tab.

import { html } from "htm/preact";
import { Loading } from "../../components/loading.js";
import { useEffect, useRef, useState } from "preact/hooks";

import { createPrivacyPolicy, deleteNamedPrivacyPolicy, getPrivacyPolicyTemplates, renameNamedPrivacyPolicy } from "../../api.js";
import { RowActionMenu } from "../../components/row-action-menu.js";
import { ConnectionLink, DeviceLink, levelEditorPath } from "../access/access-list.js";
import { ConfirmModal } from "../../components/confirm-modal.js";
import { Modal } from "../../components/modal.js";
import { policyFamilyId, policyFamilyName } from "../../components/grant-builder-state.js";
import { policyEditorPath } from "../../lib/policy-path.js";
import { t } from "../../lib/i18n.js";
import { navigate } from "../../lib/router.js";
import { rowActivateHandler } from "../../lib/table-row-click.js";
import { ForkPolicyButton, PrivacyPolicyPane, affectedPolicyAccess } from "./policy.js";

function policyDeletionReason(policy, affected, overview) {
  if (policy.deletionBlockedReason != null) return policy.deletionBlockedReason;
  if (policyFamilyId(policy) === overview.defaultPolicyFamilyId) return t("access.policies.defaultDeleteBlocked");
  if (affected.levels.length || affected.connectionCount || affected.deviceCount) {
    return t("access.policies.usedDeleteBlocked");
  }
  return Object.hasOwn(policy, "deletionBlockedReason")
    ? "" : t("access.policies.unverifiedDeleteBlocked");
}

// A policy revision is a content hash: keep its full value on hover.
export function shortRevision(revision) {
  return revision.length > 12 ? `${revision.slice(0, 12)}…` : revision;
}

/**
 * One privacy policy, open for editing on its own page.
 *
 * The editor is the pane the library links to, so the page is only chrome: a
 * way back to the list, and a heading — named after the policy where the
 * library knows its name — for focus to land on.
 */
export function PolicyEditorPage({ policyId, policyName = null, onClose, headingRef }) {
  useEffect(() => { headingRef?.current?.focus(); }, []);

  return html`<div class="access-editor-page">
    <header class="access-page-header">
      <button type="button" class="doc-back access-page-back" onClick=${onClose}>${t("access.policies.backToPolicies")}</button>
      <div class="access-page-title">
        <div>
          <span class="access-eyebrow">${t("access.policies.eyebrow")}</span>
          <h2 ref=${headingRef} tabIndex="-1">${policyName ? t("access.policies.editNamed", { name: policyName }) : t("access.policies.editFallback")}</h2>
        </div>
        <${ForkPolicyButton} policyId=${policyId} policyName=${policyName} />
      </div>
    </header>
    <${PrivacyPolicyPane} policyId=${policyId} />
  </div>`;
}

/**
 * The list of policies, under the tab's heading.
 *
 * Each row says how many connections and integrations a policy reviews, because
 * that is the blast radius of editing it. The count is read off the access overview — the
 * same levels and connections the editor's confirmation lists — so the two
 * never disagree. The row of the gateway's default policy — the one a new
 * access level starts under — says so.
 *
 * `headingRef` is the tab's heading, for focus to land on when the editor
 * page closes.
 */
export function PolicyLibrary({ overview, overviewReady, loading, headingRef = null, onRefresh }) {
  const [renaming, setRenaming] = useState(null);
  const [renameName, setRenameName] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState("");
  const renamePending = useRef(false);
  const [deleting, setDeleting] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const deletePending = useRef(false);
  const [deleteError, setDeleteError] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [templates, setTemplates] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Templates are only needed once the dialog opens, and are kept for the
  // life of the library so reopening it does not ask again.
  useEffect(() => {
    if (!creating || templates.length) return;
    getPrivacyPolicyTemplates()
      .then((result) => setTemplates(result?.templates ?? []))
      .catch(() => setError(t("access.policies.templatesLoadError")));
  }, [creating]);

  function open() {
    setError("");
    setCreating(true);
  }

  async function create() {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError("");
    try {
      const created = await createPrivacyPolicy({ name: trimmed, templateId });
      const familyId = created.family?.id ?? created.familyId ?? created.id;
      if (!familyId) throw new Error(t("access.policies.createdNotOpened"));
      navigate(policyEditorPath(familyId));
    } catch (failure) {
      // The gateway's own sentence when it has one; never the raw request line.
      setError(failure?.serverMessage || t("access.policies.createError"));
    } finally {
      setBusy(false);
    }
  }

  const trimmedRenameName = renameName.trim();
  const renameValid = Boolean(renaming && trimmedRenameName && trimmedRenameName.length <= 120
    && trimmedRenameName !== policyFamilyName(renaming));

  async function rename() {
    if (!renameValid || renamePending.current) return;
    renamePending.current = true;
    setRenameBusy(true);
    setRenameError("");
    try {
      await renameNamedPrivacyPolicy(policyFamilyId(renaming), trimmedRenameName);
      setRenaming(null);
      await onRefresh?.();
    } catch (failure) {
      setRenameError(failure?.serverMessage || t("access.policies.renameError"));
    } finally {
      renamePending.current = false;
      setRenameBusy(false);
    }
  }

  async function remove() {
    if (!deleting || deletePending.current) return;
    deletePending.current = true;
    setDeleteBusy(true);
    setDeleteError("");
    try {
      await deleteNamedPrivacyPolicy(policyFamilyId(deleting));
      setDeleting(null);
      await onRefresh?.();
    } catch (failure) {
      setDeleting(null);
      setDeleteError(failure?.serverMessage || t("access.policies.deleteError"));
      await onRefresh?.();
    } finally {
      deletePending.current = false;
      setDeleteBusy(false);
    }
  }

  const policies = overview.policyFamilies ?? overview.privacyPolicies ?? [];

  return html`
    <section class="access-policies">
      ${deleteError && html`<p class="access-error" role="alert">${deleteError}</p>`}
      <div class="access-list-header">
        <div>
          <h2 ref=${headingRef} tabIndex="-1">${t("access.policies.title")}</h2>
          <p>${t("access.policies.subtitle")}</p>
        </div>
        <button type="button" class="btn-secondary" disabled=${!overviewReady} onClick=${open}>${t("access.policies.newPolicyBtn")}</button>
      </div>
      ${loading
        ? html`<${Loading} variant="cards" label=${t("access.policies.loadingPolicies")} />`
        : !overviewReady
          // The page-level error above already says the overview did not
          // load. Claiming here that no policy exists would be a falsehood
          // about a safety control.
          ? null
          : policies.length
            ? html`<div class="portal-table-wrap">
                <table class="portal-table access-policy-table">
                  <thead>
                    <tr>
                      <th>${t("access.policies.colPolicy")}</th>
                      <th>${t("access.policies.colRevision")}</th>
                      <th>${t("access.policies.colUsedBy")}</th>
                      <th>${t("access.policies.colActions")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${policies.map((policy) => {
                      const id = policyFamilyId(policy);
                      const revision = policy.revision ?? policy.currentRevision ?? null;
                      const affected = affectedPolicyAccess(overview, id);
                      const connections = [...new Map(
                        [...affected.levels.flatMap((level) => level.connections), ...affected.connections]
                          .map((connection) => [connection.id, connection]),
                      ).values()];
                      const devices = [...new Map(affected.levels.flatMap((level) => level.devices)
                        .map((device) => [device.id, device])).values()];
                      const deletionReason = policyDeletionReason(policy, affected, overview);
                      const items = [
                        { label: t("access.policies.actionRename"), disabled: !id || deleteBusy || renameBusy,
                          onSelect: () => { setRenameName(policyFamilyName(policy)); setRenameError(""); setRenaming(policy); } },
                        { label: t("access.policies.actionDelete"), danger: true, disabled: !id || Boolean(deletionReason) || deleteBusy || renameBusy,
                          title: deletionReason || undefined,
                          onSelect: () => { setDeleteError(""); setDeleting(policy); } },
                      ];
                      const isDefault = id === overview.defaultPolicyFamilyId;
                      const openPolicy = () => navigate(policyEditorPath(id));
                      // A row whose policy has no id has nowhere to go, so it
                      // stays inert rather than advertising a click that would
                      // navigate to the bare policies path.
                      const openFromCell = id ? rowActivateHandler(openPolicy) : undefined;
                      return html`<tr key=${id} class=${id ? "access-policy-row" : ""}>
                        <td onClick=${openFromCell}>
                          <span class="access-policy-name-line">
                            <a
                              class="portal-table-name"
                              href=${policyEditorPath(id)}
                              onClick=${(event) => {
                                // A modified click belongs to the browser: let it
                                // open the policy in a new tab or window.
                                if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                                event.preventDefault();
                                openPolicy();
                              }}
                            >${policyFamilyName(policy)}</a>
                            ${isDefault
                              ? html`<span class="portal-pill portal-pill-accent"
                                  title=${t("access.policies.defaultTitle")}>${t("access.policies.defaultPill")}</span>`
                              : null}
                          </span>
                        </td>
                        <td onClick=${openFromCell}><small title=${revision ?? undefined}
                          >${revision ? shortRevision(revision) : t("access.policies.noRevision")}</small></td>
                        <td class="access-policy-usage" onClick=${openFromCell}>
                          ${connections.length || devices.length || affected.levels.length
                            ? html`<ul class="access-policy-users" aria-label=${t("access.policies.usedByAria")}>
                                ${devices.map((device) => html`<li key=${`device-${device.id}`} title=${t("access.policies.deviceTitle")}><${DeviceLink} device=${device} /></li>`)}
                                ${connections.map((connection) => html`<li key=${`connection-${connection.id}`} title=${t("access.policies.connectionTitle")}><${ConnectionLink} connection=${connection} /></li>`)}
                                ${!connections.length && !devices.length && affected.levels.map((level) => html`<li key=${`level-${level.id}`} title=${t("access.policies.levelTitle")}><a
                                  class="access-device-link" href=${levelEditorPath(level.id)} onClick=${(event) => {
                                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
                                    event.preventDefault(); navigate(levelEditorPath(level.id));
                                  }}>${level.name}</a></li>`)}
                              </ul>`
                            : html`<span class="access-muted">${deletionReason && !isDefault ? t("access.policies.noActiveCallers") : t("access.policies.unused")}</span>`}
                        </td>
                        <td><${RowActionMenu} items=${items} label=${t("access.policies.actionsFor", { name: policyFamilyName(policy) })} /></td>
                      </tr>`;
                    })}
                  </tbody>
                </table>
              </div>`
            : html`<p class="access-policy-empty">
                ${t("access.policies.emptyLibrary")}
              </p>`}

      <${Modal} open=${Boolean(renaming)} title=${t("access.policies.renameTitle")} size="sm"
        onClose=${renameBusy ? () => {} : () => setRenaming(null)}>
        <form class="privacy-policy-create" onSubmit=${(event) => { event.preventDefault(); rename(); }}>
          <label class="form-group"><span>${t("access.policies.nameLabel")}</span><input maxlength="120" value=${renameName}
            disabled=${renameBusy} onInput=${(event) => setRenameName(event.currentTarget.value)} /></label>
          <p>${t("access.policies.renameNote")}</p>
          ${renameError && html`<p class="access-error" role="alert">${renameError}</p>`}
          <div class="access-request-actions">
            <button type="button" class="btn-secondary" disabled=${renameBusy} onClick=${() => setRenaming(null)}>${t("access.policies.cancel")}</button>
            <button type="submit" class="btn-primary" disabled=${renameBusy || !renameValid}>${renameBusy ? t("access.policies.renaming") : t("access.policies.saveName")}</button>
          </div>
        </form>
      </${Modal}>
      <${ConfirmModal}
        open=${Boolean(deleting)}
        title=${t("access.policies.deleteTitle", { name: deleting ? policyFamilyName(deleting) : t("access.policies.deleteFallbackName") })}
        body=${t("access.policies.deleteBody")}
        confirmLabel=${deleteBusy ? t("access.policies.deleting") : t("access.policies.deletePolicy")}
        destructive
        confirmDisabled=${deleteBusy}
        cancelDisabled=${deleteBusy}
        onConfirm=${remove}
        onCancel=${() => setDeleting(null)}
      />
      <${Modal} open=${creating} title=${t("access.policies.createTitle")} size="sm" onClose=${busy ? () => {} : () => setCreating(false)}>
        <div class="privacy-policy-create">
          <label class="form-group"><span>${t("access.policies.nameLabel")}</span><input maxlength="120" value=${name}
            onInput=${(event) => setName(event.currentTarget.value)} /></label>
          <label class="form-group"><span>${t("access.policies.startingTemplate")}</span><select value=${templateId}
            onChange=${(event) => setTemplateId(event.currentTarget.value)}>
            <option value="">${t("access.policies.chooseTemplate")}</option>
            ${templates.map((template) => html`<option value=${template.id} key=${template.id}>${t("access.policies.templateOption", { name: template.name })}</option>`)}
          </select></label>
          <p>${t("access.policies.createNote")}</p>
          ${error && html`<p class="access-error" role="alert">${error}</p>`}
          <div class="access-request-actions">
            <button type="button" class="btn-secondary" disabled=${busy} onClick=${() => setCreating(false)}>${t("access.policies.cancel")}</button>
            <button type="button" class="btn-primary" disabled=${busy || !name.trim() || !templateId} onClick=${create}>${busy ? t("access.policies.creating") : t("access.policies.createPolicy")}</button>
          </div>
        </div>
      </${Modal}>
    </section>
  `;
}
