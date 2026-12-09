// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What this source persists between runs, and why a lost cursor loses no
 * transcripts.
 *
 * `createLocalAgentSessionSource` (`@omnesis/source-sdk/local-agent-sessions`)
 * re-lists Codex's session directories from disk on every cycle — it never
 * trusts the cursor to say which files exist, only which ones can skip
 * re-parsing because they are unchanged. On a cycle that finishes a full pass
 * (`hasMore: false` with a safe scan), it reports every session's ids as
 * `presentExternalIds`, which is this source's corpus-wide "here is
 * everything upstream currently holds" signal — the same reconciliation
 * Obsidian's vault walk and the browser-history database read perform, not
 * the screen-time case's append-only watermark with nothing to reconcile
 * against. A stored cursor lost between cycles forces the next cycle to
 * re-parse every session file currently on disk instead of skipping the
 * unchanged ones, which is slower; it does not change what that cycle
 * concludes, because the conclusion comes from the filesystem, not the
 * cursor. Whatever Codex has already rotated out of `~/.codex/sessions` and
 * `archived_sessions` by the time of the loss was equally unrecoverable with
 * a healthy cursor — this source has no access to a session file once Codex
 * itself has removed it, cursor or no cursor. `onUnreadable: "rebootstrap"`
 * matches what a normal complete cycle already does.
 *
 * The shared cursor's `version: 2` is a fixed discriminant on the shape
 * itself (present since the module's introduction, with no `version: 1`
 * shape ever written) rather than a value this source's own history has
 * moved through, so there is nothing for `legacyVersion` to translate.
 * `state.version` here starts at 1 and stays there until this source's own
 * declared shape changes.
 */

import {
  decodeLocalAgentSessionCursor,
  type LocalAgentSessionCursor,
} from "@omnesis/source-sdk/local-agent-sessions";
import type { SourceStateSpec } from "@omnesis/source-sdk";

export const codexStateSpec: SourceStateSpec<LocalAgentSessionCursor> = {
  version: 1,

  decode: decodeLocalAgentSessionCursor,

  /**
   * A runaway guard, not a capacity limit.
   *
   * `files` holds one entry per session file currently found under the
   * configured roots; a complete scan rebuilds it from what is on disk right
   * now, so a file Codex has since removed drops out on the next settled
   * cycle rather than accumulating forever. The instance already refuses to
   * return a cursor over 16 MiB before this envelope wraps it (`MAX_CURSOR_BYTES`
   * in `@omnesis/source-sdk`'s `local-agent-sessions.ts`); this mirrors that
   * ceiling at the host layer, with headroom for the envelope, so tripping it
   * means the inner guard was bypassed or removed rather than that a session
   * archive grew.
   */
  maxBytes: 20 * 1024 * 1024,

  onUnreadable: "rebootstrap",
};
