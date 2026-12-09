// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Moves a connection to another access level.
//
// Moving onto an existing level gives the connection that level's
// permissions, and the dialog says so before it happens; moving onto a new
// level creates one that copies the permissions the connection has now.

import { html } from "htm/preact";
import { t } from "../../lib/i18n.js";
import { useState } from "preact/hooks";

import { Modal } from "../../components/modal.js";
import {
  ACCESS_NAME_MAX,
  LevelChoice,
  NEW_LEVEL,
  NewLevelChoice,
  validNewLevelName,
} from "./name-fields.js";
import { accessRules, levelHelper } from "./shared.js";

/**
 * The first name a new level can take without colliding with a live one:
 * `base`, then `base 2`, `base 3`… compared without regard to case, the way the
 * gateway compares level names, and cut so the suffix fits the name limit.
 */
export function firstFreeLevelName(base, levels) {
  const taken = new Set(levels.map((level) => level.name.trim().toLowerCase()));
  const root = base.trim().slice(0, ACCESS_NAME_MAX);
  if (!taken.has(root.toLowerCase())) return root;
  for (let suffix = 2; ; suffix += 1) {
    const tail = ` ${suffix}`;
    const candidate = `${root.slice(0, ACCESS_NAME_MAX - tail.length)}${tail}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/**
 * `onSubmit(target)` performs the move with `{ levelId, expectedLevelRevision }`
 * — the revision of the level as the dialog showed it — or `{ newLevel: { name } }`; `error` is the refusal to show inside the dialog,
 * which stays open so the owner can choose again.
 */
export function MoveConnectionDialog({ entry, levels, overview, busy = false, error = "", onSubmit, onClose }) {
  const others = levels.filter((level) => level.id !== entry.levelId);
  const [selected, setSelected] = useState(others.length === 0 ? NEW_LEVEL : null);
  const [levelName, setLevelName] = useState(() => firstFreeLevelName(entry.name, levels));
  const chosen = others.find((level) => level.id === selected) ?? null;
  const ready = selected === NEW_LEVEL ? validNewLevelName(levelName, levels) : Boolean(chosen);
  const radioName = `access-move-${entry.grant.id}`;

  const submit = (event) => {
    event.preventDefault();
    if (!ready || busy) return;
    onSubmit(selected === NEW_LEVEL
      ? { newLevel: { name: levelName.trim() } }
      : { levelId: chosen.id, expectedLevelRevision: chosen.revision });
  };

  return html`<${Modal} open title=${t("access.move.title")} subtitle=${entry.name} onClose=${busy ? () => {} : onClose}>
    <form class="access-dialog-form" onSubmit=${submit}>
      <p class="access-dialog-note">${levelHelper()}</p>
      <fieldset class="access-choice-list" disabled=${busy}>
        <legend class="sr-only">${t("access.move.legend", { name: entry.name })}</legend>
        ${others.map((level) => html`<${LevelChoice}
          key=${level.id}
          radioName=${radioName}
          level=${level}
          rules=${accessRules(level, overview)}
          checked=${selected === level.id}
          onSelect=${() => setSelected(level.id)}
        />`)}
        <${NewLevelChoice}
          radioName=${radioName}
          checked=${selected === NEW_LEVEL}
          onSelect=${() => setSelected(NEW_LEVEL)}
          fieldId=${`access-move-level-name-${entry.grant.id}`}
          levelName=${levelName}
          onLevelName=${setLevelName}
          levels=${levels}
          disabled=${busy}
        />
      </fieldset>
      ${chosen
        ? html`<p class="access-dialog-note">${t("access.move.willGet", { name: entry.name, level: chosen.name })}</p>`
        : null}
      ${selected === NEW_LEVEL
        ? html`<p class="access-dialog-note">${t("access.move.willKeep", { name: entry.name })}</p>`
        : null}
      ${error ? html`<p class="access-error" role="alert">${error}</p>` : null}
      <div class="access-dialog-actions">
        <button type="button" class="btn-secondary" disabled=${busy} onClick=${onClose}>${t("access.move.cancel")}</button>
        <button type="submit" class="btn-primary" disabled=${busy || !ready}>${busy ? t("access.move.moving") : t("access.move.move")}</button>
      </div>
    </form>
  </${Modal}>`;
}
