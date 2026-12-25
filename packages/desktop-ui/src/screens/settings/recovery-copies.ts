// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { keepsLibraryHere, libraryComputer, unavailable, Work } from "./shared.js";
import type { App } from "../../app/app.js";

const purpose = z.enum(["update", "restore"]);
const mode = z.enum(["redundant-snapshot", "last-copy-old-epoch", "incomplete-owned"]);
const summary = z.looseObject({
  purpose,
  oldVersion: z.string().max(128),
  registeredAt: z.string(),
});
type Summary = z.infer<typeof summary>;

const recoveryCopy = summary.extend({
  id: z.uuid(),
  bytes: z.number().nonnegative(),
  pinned: z.boolean(),
  disposition: z.enum([
    "pinned",
    "current-operation",
    "latest",
    "redundant-snapshot",
    "last-copy-old-epoch",
    "unavailable",
  ]),
  canReview: z.boolean(),
});
type RecoveryCopy = z.infer<typeof recoveryCopy>;

const partialCopy = z.looseObject({
  id: z.uuid(),
  purpose,
  staging: z.boolean(),
  ownership: z.enum(["verified", "unknown"]),
  canReview: z.boolean(),
});
type PartialCopy = z.infer<typeof partialCopy>;

const catalog = z.looseObject({
  kind: z.literal("desktopRecoveryCopies"),
  items: z.array(recoveryCopy),
  partialCopies: z.array(partialCopy),
  pending: z
    .looseObject({
      id: z.uuid(),
      phase: z.enum(["planned", "deleting"]),
      canCancel: z.boolean(),
      snapshotId: z.uuid(),
      staging: z.boolean(),
      mode,
    })
    .nullish(),
  unregisteredCopies: z.number().nonnegative(),
});
type Catalog = z.infer<typeof catalog>;
type Pending = NonNullable<Catalog["pending"]>;

const preview = z.looseObject({
  phase: z.literal("preview"),
  id: z.uuid(),
  confirmationId: z.string().regex(/^[0-9a-f]{64}$/),
  bytes: z.number().nonnegative().nullish(),
  mode,
  selected: summary.nullish(),
  keeper: summary.nullish(),
});
const removed = z.looseObject({
  phase: z.literal("removed"),
  id: z.uuid(),
  operationId: z.uuid(),
});

const protection: Record<RecoveryCopy["disposition"], string> = {
  pinned: "Kept by your choice",
  "current-operation": "Needed for the current update or restore",
  latest: "The newest copy is always kept",
  "redundant-snapshot": "Can be removed",
  "last-copy-old-epoch": "The last copy for an earlier Omnesis",
  unavailable: "Its files can’t be found",
};

/** The copies Omnesis makes on this computer by itself, before an update or a restore. */
export class RecoveryCopiesScreen extends Screen {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  #catalog: Catalog | undefined;
  /** The list may no longer be true, so nothing can be chosen from it. */
  #stale = false;
  #notice: string | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(app.session.subscribe(() => this.changed()));
    this.every(30_000, () => this.#load());
  }

  async #load(): Promise<void> {
    if (this.#app.session.busy) return;
    try {
      this.#catalog = catalog.parse(await this.#app.session.request("recoveryCopies"));
      this.#stale = false;
    } catch {
      this.#stale = true;
    }
    this.changed();
  }

  render(): UiNode {
    const { words, session } = this.#app;
    const home = keepsLibraryHere(this.#app);
    return ui.page(
      {
        title: "Recovery copies",
        subtitle: home
          ? `Omnesis keeps these on ${words.thisComputer} before updates and restores. They are separate from your backups.`
          : `These protect the setup of ${words.thisComputer}. Your library and its backups are on ${libraryComputer(this.#app)}.`,
        icon: { symbol: "history" },
      },
      this.#work.card("recovery-copy-error"),
      this.#notice !== undefined &&
        ui.statusCard({
          name: "recovery-copy-notice",
          kind: "ready",
          title: this.#notice,
          onClose: () => {
            this.#notice = undefined;
            this.changed();
          },
        }),
      this.#stale && unavailable("recovery-copies-stale", "This list isn’t available right now."),
      this.#work.busy &&
        ui.stack(
          { direction: "horizontal", align: "center" },
          ui.progress({ name: "recovery-copy-working", label: "Checking the copy" }),
          ui.button({
            name: "stop-recovery-cleanup",
            title: "Stop",
            onActivate: () => session.cancel(),
          }),
        ),
      this.#catalog
        ? this.#copies(this.#catalog)
        : !this.#stale && ui.skeleton({ shape: "rows", count: 3 }),
    );
  }

  get #locked(): boolean {
    return this.#stale || this.#work.busy || this.#app.session.busy;
  }

  #copies(list: Catalog): Children {
    const { items, partialCopies, pending, unregisteredCopies } = list;
    if (items.length + partialCopies.length + unregisteredCopies === 0) {
      return ui.empty({
        name: "recovery-copies-none",
        title: "No recovery copies yet",
        message: "Omnesis makes one before each update.",
        symbol: "history",
      });
    }
    return [
      pending && this.#pending(pending, list),
      items.map((copy) => this.#copy(copy, Boolean(pending))),
      partialCopies.length > 0 &&
        ui.group(
          { title: "Unfinished copies" },
          partialCopies.map((copy) => this.#partial(copy, Boolean(pending))),
        ),
      unregisteredCopies > 0 &&
        ui.text({
          name: "recovery-copies-others",
          style: "caption",
          tone: "secondary",
          text: `${this.#app.formats.number(unregisteredCopies)} older ${unregisteredCopies === 1 ? "copy is" : "copies are"} not listed, because Omnesis can’t tell where ${unregisteredCopies === 1 ? "it comes" : "they come"} from. Nothing removes ${unregisteredCopies === 1 ? "it" : "them"}.`,
        }),
    ];
  }

  #describe(copy: Summary): string {
    const date = new Date(copy.registeredAt);
    const reason =
      copy.purpose === "update"
        ? `Before the update from Omnesis ${copy.oldVersion}`
        : `Before a restore, Omnesis ${copy.oldVersion}`;
    return Number.isNaN(date.getTime())
      ? reason
      : `${reason} · ${this.#app.formats.dateTime(date)}`;
  }

  #copy(copy: RecoveryCopy, pending: boolean): UiNode {
    const removable =
      copy.canReview &&
      !copy.pinned &&
      (copy.disposition === "redundant-snapshot" || copy.disposition === "last-copy-old-epoch");
    return ui.group(
      { key: copy.id },
      ui.row({
        name: `recovery-copy-${copy.id}`,
        title: this.#describe(copy),
        subtitle: `${this.#app.formats.bytes(copy.bytes)} · ${protection[copy.disposition]}`,
        icon: { symbol: "history" },
        trailing:
          removable &&
          ui.button({
            name: `review-recovery-${copy.id}`,
            title: "Remove…",
            disabled: this.#locked || pending,
            onActivate: () => void this.#review(copy.id, false, false),
          }),
      }),
      copy.disposition !== "unavailable" &&
        ui.switchRow({
          name: `keep-recovery-${copy.id}`,
          title: "Always keep this copy",
          value: copy.pinned,
          disabled: this.#locked || pending,
          onChange: (pinned) => void this.#pin(copy.id, pinned),
        }),
    );
  }

  #partial(copy: PartialCopy, pending: boolean): UiNode {
    const known = copy.ownership === "verified";
    return ui.row({
      key: `partial-${copy.id}-${copy.staging}`,
      title: copy.purpose === "update" ? "From an update" : "From a restore",
      subtitle: known
        ? "This copy was never finished."
        : "Omnesis can’t tell where it comes from, so it keeps it.",
      icon: { symbol: "pause" },
      trailing:
        known &&
        copy.canReview &&
        ui.button({
          name: `review-partial-recovery-${copy.id}`,
          title: "Remove…",
          disabled: this.#locked || pending,
          onActivate: () => void this.#review(copy.id, copy.staging, true),
        }),
    });
  }

  #pending(pending: Pending, list: Catalog): UiNode {
    const copy = list.items.find(({ id }) => id === pending.snapshotId);
    const started = pending.phase === "deleting";
    return ui.statusCard({
      name: "recovery-pending",
      kind: "attention",
      title: started ? "A removal needs to finish" : "A removal is waiting",
      message: `${copy ? `${this.#describe(copy)}. ` : ""}${started ? "Part of this copy may already be gone. Other copies are kept." : "Finish it, or keep the copy."}`,
      actions: [
        !started &&
          pending.canCancel &&
          ui.button({
            name: "cancel-pending-recovery-cleanup",
            title: "Keep the Copy",
            disabled: this.#locked,
            onActivate: () => void this.#cancelPending(pending),
          }),
        ui.button({
          name: "retry-recovery-cleanup",
          title: "Finish Removal…",
          style: "destructive",
          disabled: this.#locked,
          onActivate: () => void this.#finishPending(pending),
        }),
      ],
    });
  }

  // Changes

  async #pin(id: string, pinned: boolean): Promise<void> {
    this.#notice = undefined;
    await this.#work.run("pin", "Your choice wasn’t saved. Try again.", async () => {
      const fresh = catalog.parse(
        await this.#app.session.request("recoveryCopyPin", { id, pinned }),
      );
      this.#catalog = fresh;
      if (!fresh.items.some((copy) => copy.id === id && copy.pinned === pinned)) {
        throw new Error("Omnesis did not confirm your choice.");
      }
    });
  }

  async #review(id: string, incompleteStaging: boolean, partial: boolean): Promise<void> {
    const { nav, session, formats } = this.#app;
    this.#notice = undefined;
    let found: z.infer<typeof preview> | undefined;
    await this.#work.run(
      "review",
      "Omnesis couldn’t check this copy, so nothing was removed.",
      async () => {
        const answer = preview.parse(
          await session.request("recoveryCopyPreview", { id, incompleteStaging }),
        );
        if (answer.id !== id || (answer.mode === "incomplete-owned") !== partial) {
          throw new Error("Omnesis checked a different copy.");
        }
        found = answer;
      },
    );
    if (!found || this.disposed) return;
    const { selected, keeper, bytes, confirmationId } = found;
    const lines = [
      `${selected ? this.#describe(selected) : "An unfinished copy"}${typeof bytes === "number" ? `, ${formats.bytes(bytes)}` : ""}.`,
      partial ? "" : "You can’t go back to that state of your library afterwards.",
      keeper
        ? `A newer copy stays: ${this.#describe(keeper)}.`
        : found.mode === "last-copy-old-epoch"
          ? "This is the last copy for that earlier Omnesis."
          : "",
      "Your own backups and exports are kept.",
    ];
    const agreed = await nav.confirm({
      name: "confirm-remove-recovery-copy",
      title: "Remove this recovery copy?",
      message: lines.filter(Boolean).join(" "),
      action: "Remove Copy",
      cancel: "Keep Copy",
      destructive: true,
    });
    if (!agreed || this.disposed) return;
    await this.#remove("recoveryCopyRemove", { id, confirmationId, incompleteStaging }, id);
  }

  async #finishPending(pending: Pending): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "recovery-pending-confirm",
      title: "Finish removing this recovery copy?",
      message: "Your own backups and exports are kept.",
      action: "Finish Removal",
      destructive: true,
    });
    if (!agreed || this.disposed) return;
    await this.#remove("recoveryCopyRetry", { operationId: pending.id }, pending.snapshotId);
  }

  /** The list is read again whatever happened, because a removal that failed may be half done. */
  async #remove(command: string, params: Record<string, unknown>, id: string): Promise<void> {
    const done = await this.#work.run("remove", "The copy wasn’t completely removed.", async () => {
      try {
        const outcome = removed.parse(await this.#app.session.request(command, params));
        if (outcome.id !== id) throw new Error("Omnesis removed a different copy.");
      } finally {
        await this.#load();
      }
    });
    if (done) this.#say("The recovery copy was removed.");
  }

  async #cancelPending(pending: Pending): Promise<void> {
    const kept = await this.#work.run("remove", "The removal couldn’t be cancelled.", async () => {
      try {
        const fresh = catalog.parse(
          await this.#app.session.request("recoveryCopyCancel", { operationId: pending.id }),
        );
        if (fresh.pending) throw new Error("The removal is still waiting.");
      } finally {
        await this.#load();
      }
    });
    if (kept) this.#say("The recovery copy was kept.");
  }

  #say(notice: string): void {
    this.#notice = notice;
    this.changed();
  }
}
