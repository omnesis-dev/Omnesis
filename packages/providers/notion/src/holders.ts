// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which page or row shows which sub-pages and databases, for one workspace.
 *
 * A page names what is on it by title, and Notion does not count it as an edit
 * of the page when one of them is added, renamed, moved or deleted. Whichever
 * source sees that change notes it here, and the source that stores the page
 * holding it reads that page again. Nothing of this is saved: what a restart
 * forgets is found by the daily reading of everything.
 */

import { isAboutOneObject, plainId } from "./ledger.js";
import type { NotionClient } from "./client.js";

/** Where Notion says a page, a database or a block is. */
export interface Place {
  type: string;
  page_id?: string;
  block_id?: string;
}

/** Columns and toggles nest; no page is laid out deeper than this. */
const DEEPEST_BLOCK = 20;

/** The page something is on, also from inside a column or a toggle. */
async function pageAt(client: NotionClient, place: Place | undefined): Promise<string | undefined> {
  let at = place;
  for (let depth = 0; depth < DEEPEST_BLOCK && at?.type === "block_id" && at.block_id; depth++) {
    try {
      at = await client.getBlockParent(at.block_id);
    } catch (err) {
      if (!isAboutOneObject(err)) throw err;
      return undefined;
    }
  }
  return at?.type === "page_id" && at.page_id ? plainId(at.page_id) : undefined;
}

export class Holders {
  private readonly holderOf = new Map<string, string>();
  private readonly stale = new Set<string>();

  /** Note what a page or row was found to hold. */
  learn(holder: string, children: readonly string[]): void {
    for (const child of children) this.holderOf.set(plainId(child), plainId(holder));
  }

  /**
   * Something was added, renamed, moved or deleted. The page that showed it and
   * the one it is on now are to be read again.
   */
  async changed(client: NotionClient, child: string, place?: Place): Promise<void> {
    const before = this.holderOf.get(plainId(child));
    const now = await pageAt(client, place);
    if (before) this.stale.add(before);
    if (now) this.stale.add(now);
  }

  /** Take the pages to read again that the caller stores. */
  claim(isStored: (id: string) => boolean): string[] {
    const mine = [...this.stale].filter(isStored);
    for (const id of mine) this.stale.delete(id);
    return mine;
  }

  /** Put back what was claimed by a sync that failed. */
  giveBack(ids: readonly string[]): void {
    for (const id of ids) this.stale.add(id);
  }
}
