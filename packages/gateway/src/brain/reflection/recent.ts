// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";

interface OfferedPair {
  ids: string[];
}
const RETENTION_MS = 2 * 86400_000;

/** A small process-local limit on repeat suggestions. Only successful,
 * complete deliveries count. This carries no authority: it cannot mark a
 * source processed, veto a search, or supply a positive or negative vote. */
export class RecentComparisons {
  private readonly checked = new Map<string, number>();
  private readonly pending = new WeakMap<OfferedPair, string>();

  offer(pair: OfferedPair, identities: readonly string[], now: number) {
    // A revisit of one late arrival has the same owner, revision and
    // feedback signals as a pair. A newer miss reopens it immediately.
    if (!pair.ids.length || pair.ids.length > 2 || pair.ids.length !== identities.length)
      return true;
    const key = createHash("sha256").update(JSON.stringify(identities)).digest("hex");
    const at = this.checked.get(key);
    if (at !== undefined && at <= now && now - at < RETENTION_MS) return false;
    this.pending.set(pair, key);
    return true;
  }

  complete(pairs: readonly OfferedPair[], read: ReadonlySet<string>, now: number) {
    for (const pair of pairs) {
      const key = this.pending.get(pair);
      this.pending.delete(pair);
      if (!key || !pair.ids.every((id) => read.has(id))) continue;
      this.checked.delete(key);
      this.checked.set(key, now);
    }
    for (const [key, at] of this.checked) {
      if (at > now || now - at >= RETENTION_MS || this.checked.size > 128) this.checked.delete(key);
    }
  }
}
