// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What this source persists between runs, and why a lost cursor loses no
 * transcripts.
 *
 * `createLocalAgentSessionSource` (`@omnesis/source-sdk/local-agent-sessions`)
 * re-lists Antigravity's brain directories from disk on every cycle — it never
 * trusts the cursor to say which files exist, only which ones can skip
 * re-parsing because they are unchanged. On a cycle that finishes a full pass
 * (`hasMore: false` with a safe scan), it reports every session's ids as
 * `presentExternalIds`. A lost cursor forces the next cycle to re-parse every
 * transcript currently on disk instead of skipping unchanged ones, which is
 * slower without changing what that cycle concludes. `onUnreadable:
 * "rebootstrap"` matches what a normal complete cycle already does.
 */

import {
  decodeLocalAgentSessionCursor,
  type LocalAgentSessionCursor,
} from "@omnesis/source-sdk/local-agent-sessions";
import type { SourceStateSpec } from "@omnesis/source-sdk";

export const antigravityStateSpec: SourceStateSpec<LocalAgentSessionCursor> = {
  version: 1,
  decode: decodeLocalAgentSessionCursor,
  maxBytes: 20 * 1024 * 1024,
  onUnreadable: "rebootstrap",
};
