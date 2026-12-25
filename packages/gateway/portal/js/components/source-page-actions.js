// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// The buttons beside a source's name on its page: resume it, join it from
// another device, move it, and set up another account of its type.

import { html } from "htm/preact";
import { useCallback, useEffect, useState } from "preact/hooks";
import { getAdminSources, getSourceDescriptorsUnion, listDevices, resumeSource } from "../api.js";
import { t } from "../lib/i18n.js";
import { navigate } from "../lib/router.js";
import { sourceTypeOf } from "../lib/source-id.js";
import { sourcePageActions } from "../views/add-source.js";

/**
 * Renders nothing until everything it depends on has loaded, and nothing at
 * all when a request fails: the page is about the source's items, and every
 * action here is also reached from the Sources page.
 */
export function SourcePageActions({ sourceId, onError }) {
  const [actions, setActions] = useState([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [descriptors, sources, devices] = await Promise.all([
      getSourceDescriptorsUnion(),
      getAdminSources(),
      listDevices(),
    ]);
    const rows = sources.items ?? [];
    const type = sourceTypeOf(sourceId);
    return sourcePageActions(
      (descriptors.items ?? []).find((d) => d.id === type),
      rows.find((s) => s.id === sourceId),
      rows,
      devices.items ?? [],
    );
  }, [sourceId]);

  useEffect(() => {
    let cancelled = false;
    setActions([]);
    load()
      .then((next) => { if (!cancelled) setActions(next); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [load]);

  async function resume() {
    setBusy(true);
    onError(null);
    try {
      await resumeSource(sourceId);
      setActions(await load());
    } catch (e) {
      onError(String(e.serverMessage || e.message || e));
    } finally {
      setBusy(false);
    }
  }

  if (actions.length === 0) return null;
  return html`
    <div class="source-recent-actions">
      ${actions.map((action) => html`
        <button
          type="button"
          class="btn-secondary"
          key=${action.kind}
          disabled=${busy}
          onClick=${() => (action.kind === "resume" ? resume() : navigate(action.path))}
        >${action.label}</button>
      `)}
    </div>
  `;
}
