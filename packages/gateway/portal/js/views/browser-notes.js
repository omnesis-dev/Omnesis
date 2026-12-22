// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { html } from "htm/preact";
import { Loading } from "../components/loading.js";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../lib/i18n.js";
import { getBrowserNotesAuthorization, approveBrowserNotesAuthorization, getBrowserFindAuthorization, approveBrowserFindAuthorization } from "../api.js";

export function BrowserNotesApprovalView({ requestId, feature = "notes" }) {
  const find = feature === "find";
  const label = find ? t("content.browserNotes.featureFind") : t("content.browserNotes.featureTellOmnesis");
  const loadRequest = find ? getBrowserFindAuthorization : getBrowserNotesAuthorization;
  const approveRequest = find ? approveBrowserFindAuthorization : approveBrowserNotesAuthorization;
  const generation = useRef(0);
  const [request, setRequest] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState(false);
  useEffect(() => {
    let active = true;
    generation.current += 1;
    setBusy(false);
    setRequest(null);
    setError(null);
    setApproved(false);
    if (!requestId) {
      setError(t("content.browserNotes.openFromExtension"));
      return;
    }
    loadRequest(requestId)
      .then((value) => {
        if (active) {
          setRequest(value);
          setApproved(value.status === "approved");
        }
      })
      .catch((err) => {
        if (active) setError(err.message);
      });
    return () => {
      active = false;
      generation.current += 1;
    };
  }, [requestId, feature]);
  const approve = async () => {
    const ownGeneration = generation.current;
    setBusy(true);
    setError(null);
    try {
      await approveRequest(requestId);
      if (generation.current === ownGeneration) setApproved(true);
    } catch (err) {
      if (generation.current === ownGeneration) setError(err.message);
    } finally {
      if (generation.current === ownGeneration) setBusy(false);
    }
  };
  return html`<div class="capture-view">
    <header class="privacy-page-header">
      <div><h1>${request ? t("content.browserNotes.enableHeading", { label }) : t("content.browserNotes.authHeading")}</h1></div>
    </header>
    <section class="capture-column capture-composer">
      ${error ? html`<p role="alert">${error}</p>` : null}
      ${approved
        ? html`<h2>${t("content.browserNotes.enabledTitle", { label })}</h2>
            <p>${find ? t("content.browserNotes.returnToSearch") : t("content.browserNotes.returnToNote")}</p>`
        : request
          ? html`<h2>${request.deviceName}</h2>
              ${find ? html`<p>${t("content.browserNotes.findDesc1")}</p>
                <p>${t("content.browserNotes.findDesc2")}</p>` : html`<p>${t("content.browserNotes.notesDesc1")}</p>
                <p>${t("content.browserNotes.notesDesc2")}</p>`}
              <p>${t("content.browserNotes.revokeHint", { tokenName: find ? t("content.browserNotes.tokenFind") : t("content.browserNotes.tokenNotes") })}</p>
              <button class="btn-primary" onClick=${approve} disabled=${busy}>
                ${busy ? t("content.browserNotes.enabling") : t("content.browserNotes.enableBtn", { label })}
              </button>`
          : !error
            ? html`<${Loading} variant="detail" label=${t("content.browserNotes.loadingRequest")} />`
            : null}
    </section>
  </div>`;
}
