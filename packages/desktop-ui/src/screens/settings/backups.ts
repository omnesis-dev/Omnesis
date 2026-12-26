// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { basename } from "node:path";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { recoveryScreen, restoreScreen } from "../lifecycle/index.js";
import {
  Backups,
  canSave,
  isReadable,
  madeAt,
  type Artifact,
  type ExportFormat,
} from "./backups-model.js";
import { RecoveryCopiesScreen } from "./recovery-copies.js";
import { keepsLibraryHere, libraryComputer, Panel, unavailable, Work } from "./shared.js";
import type { App } from "../../app/app.js";

/** Copies of the library: making one, keeping it somewhere else, and getting it back. */
export class BackupsPanel extends Panel {
  readonly #app: App;
  readonly #backups: Backups;
  readonly #work = this.adopt(new Work());
  /** Starting a backup, whose failure replaces what the page says about the last one. */
  readonly #start = this.adopt(new Work());
  /** The last backup there was when the owner asked for another. */
  #before: string | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#backups = this.adopt(new Backups(app));
  }

  render(): Children {
    const { artifacts, failed } = this.#backups;
    return [
      this.#work.card(),
      failed && unavailable("backup-status", "Your backups aren’t available right now."),
      artifacts
        ? [!failed && this.#status(artifacts), this.#files(artifacts)]
        : !failed && ui.skeleton({ shape: "rows", count: 4 }),
      this.#more(),
    ];
  }

  #status(artifacts: readonly Artifact[]): UiNode {
    const { formats } = this.#app;
    const latest = artifacts.find(({ kind }) => kind === "backup");
    const card = (
      kind: "ready" | "attention" | "failed",
      title: string,
      message: string | undefined,
      action: string,
    ): UiNode =>
      ui.statusCard({
        name: "backup-status",
        kind,
        title,
        message,
        actions: ui.button({
          name: "backup-create",
          title: action,
          style: kind === "ready" ? "normal" : "suggested",
          busy: this.#start.is("backup"),
          onActivate: () => {
            this.#before = latest?.id;
            void this.#start.run("backup", "The backup didn’t start", () => this.#backups.backUp());
          },
        }),
      });
    if (this.#backups.backingUp) {
      return ui.statusCard({
        name: "backup-status",
        kind: "working",
        title: "Backing up your library…",
        message: "You can keep using Omnesis.",
      });
    }
    const { problem } = this.#start;
    // A backup made since, such as in the portal, is better news than the attempt that failed.
    if (problem && latest?.id === this.#before) {
      const kept = latest && canSave(latest) && "Your last backup is still there.";
      return card(
        "failed",
        problem.title,
        [problem.details, kept].filter(Boolean).join(" "),
        "Try Again",
      );
    }
    if (this.#backups.backupFailed) {
      return card(
        "failed",
        "The last backup didn’t finish",
        `Check the free space on ${libraryComputer(this.#app)}, then try again.`,
        "Try Again",
      );
    }
    if (!latest) {
      return card(
        "attention",
        "No backup yet",
        `Back up so you can restore your library if ${libraryComputer(this.#app)} fails.`,
        "Back Up Now",
      );
    }
    if (!canSave(latest)) {
      return card(
        "attention",
        "Omnesis couldn’t check the latest backup",
        "Make another backup before relying on this one.",
        "Back Up Now",
      );
    }
    const date = madeAt(latest);
    // The clock of the library's computer can be ahead of this one.
    const ahead = date !== undefined && date.getTime() > Date.now();
    const title = !date
      ? "Your last backup has no date"
      : ahead
        ? `Backup dated ${formats.dateTime(date)}`
        : `Backed up ${formats.relative(date)}`;
    const readable = isReadable(latest);
    return card(
      date && !ahead && !readable ? "ready" : "attention",
      title,
      `${formats.bytes(latest.bytes)} · ${readable ? "Not fully encrypted" : "Encrypted"}`,
      "Back Up Now",
    );
  }

  #files(artifacts: readonly Artifact[]): UiNode {
    const { formats, words } = this.#app;
    const { copy, saved } = this.#backups;
    const place = libraryComputer(this.#app);
    return ui.group(
      {
        title: "Saved backups and exports",
        description: keepsLibraryHere(this.#app)
          ? `These stay on ${place} until you save a copy elsewhere.`
          : `These are kept on ${place}. Save a copy to keep one on ${words.thisComputer}.`,
      },
      copy &&
        ui.stack(
          { key: "copying", direction: "horizontal", align: "center" },
          ui.progress({
            name: "backup-copying",
            label: "Saving a copy. Keep Settings open until it’s done.",
            // A readable copy is not as large as the encrypted file it comes from.
            detail: formats.bytes(copy.bytes),
          }),
          ui.button({
            name: "backup-copy-cancel",
            title: "Cancel",
            onActivate: () => this.#backups.stopSaving(),
          }),
        ),
      saved &&
        ui.row({
          name: "backup-copy-saved",
          title: `Saved ${basename(saved)}`,
          status: { kind: "ready" },
          trailing: ui.button({
            name: "backup-copy-show",
            title: `Show in ${words.fileManager}`,
            style: "link",
            onActivate: () => this.#app.run(this.#app.call("openPath", { path: saved })),
          }),
        }),
      artifacts.length > 0
        ? artifacts.map((artifact) => this.#file(artifact))
        : ui.empty({ name: "backup-none", title: "Nothing saved yet", symbol: "backup" }),
    );
  }

  #file(artifact: Artifact): UiNode {
    const { formats } = this.#app;
    const backup = artifact.kind === "backup";
    const date = madeAt(artifact);
    const usable = canSave(artifact);
    const kind = backup
      ? "Backup"
      : artifact.format
        ? `Export, ${artifact.format.toUpperCase()}`
        : "Export";
    const details = [
      formats.bytes(Math.max(0, artifact.bytes)),
      isReadable(artifact) ? "Not fully encrypted" : "Encrypted",
      usable ? "" : "Can’t be saved, because its details are damaged",
    ];
    return ui.row({
      name: `backup-file-${artifact.id}`,
      title: `${kind} · ${date ? formats.dateTime(date) : "no date"}`,
      subtitle: details.filter(Boolean).join(" · "),
      icon: { symbol: backup ? "backup" : "document" },
      trailing: usable && this.#saveButton(artifact, !backup && artifact.encrypted),
    });
  }

  /** Only an encrypted export can also be saved in a form other programs open. */
  #saveButton(artifact: Artifact, readable: boolean): UiNode {
    const name = `backup-actions-${artifact.id}`;
    const disabled = this.#backups.copy !== undefined;
    if (!readable) {
      const onActivate = () => this.#app.run(this.#save(artifact, false));
      return ui.button({ name, title: "Save a Copy…", disabled, onActivate });
    }
    return ui.menuButton({
      name,
      title: "Save a Copy",
      disabled,
      items: [
        { id: "copy", title: "Save Encrypted…" },
        { id: "readable", title: "Save Readable…" },
      ],
      onChoose: (choice) => this.#app.run(this.#save(artifact, choice === "readable")),
    });
  }

  async #save(artifact: Artifact, readable: boolean): Promise<void> {
    if (readable || isReadable(artifact)) {
      const agreed = await this.#app.nav.confirm({
        name: "backup-readable-confirm",
        title: readable ? "Save a readable copy?" : "Save a copy that isn’t fully encrypted?",
        message: readable
          ? "Anyone with the saved file can read your information without a recovery code. Save it somewhere safe. Your library stays encrypted."
          : "Parts of this file aren’t encrypted, so anyone with it may read them. Save it somewhere safe.",
        action: "Choose Where to Save…",
      });
      if (!agreed) return;
    }
    await this.#backups.save(artifact, readable, this.#work);
  }

  #more(): UiNode {
    const { nav, words } = this.#app;
    const home = keepsLibraryHere(this.#app);
    return ui.group(
      { title: "More" },
      ui.row({
        name: "backup-export",
        title: "Export your information",
        subtitle: "Save your library as files other programs can open.",
        icon: { symbol: "upload" },
        onActivate: () => nav.push(new ExportScreen(this.#app, this.#backups)),
      }),
      home &&
        ui.row({
          name: "backup-move",
          title: "Move a library to another computer",
          subtitle: "How to transfer a backup and reconnect your devices.",
          icon: { symbol: "computer" },
          onActivate: () => nav.push(new MoveLibraryScreen()),
        }),
      home &&
        ui.row({
          name: "backup-restore",
          title: "Restore from a backup",
          subtitle: "Replace this library with one you saved earlier.",
          icon: { symbol: "restore" },
          onActivate: () => nav.push(restoreScreen(this.#app)),
        }),
      home &&
        ui.row({
          name: "backup-recovery-key",
          title: "Recovery key",
          subtitle: "Opens a backup on another computer.",
          icon: { symbol: "key" },
          onActivate: () => nav.push(recoveryScreen(this.#app)),
        }),
      ui.row({
        name: "backup-recovery-copies",
        title: "Recovery copies",
        subtitle: `Copies Omnesis keeps on ${words.thisComputer} before updates and restores.`,
        icon: { symbol: "history" },
        onActivate: () => nav.push(new RecoveryCopiesScreen(this.#app)),
      }),
    );
  }
}

const exportFormats: readonly { value: ExportFormat; title: string; detail: string }[] = [
  {
    value: "json",
    title: "Everything, as JSON",
    detail: "Every document with its full content.",
  },
  {
    value: "csv",
    title: "A list and numbers, as CSV",
    detail: "A table of your documents and measurements, for spreadsheets.",
  },
];

/** What to do on each computer to move a library. It changes nothing itself. */
class MoveLibraryScreen extends Screen {
  render(): UiNode {
    return ui.page(
      {
        name: "backup-move-page",
        title: "Move a library to another computer",
        subtitle:
          "A backup copies your data. Each computer keeps its own identity and connections.",
      },
      ui.group(
        { title: "On the original computer" },
        ui.row({
          title: "Save your recovery file and code",
          subtitle:
            "Open Settings, General, Recovery key before you make the backup. Keep the code apart from the file.",
          icon: { symbol: "key" },
        }),
        ui.row({
          title: "Save an encrypted backup",
          subtitle:
            "In Backups, choose Back Up Now. When it’s done, choose Save a Copy next to the new backup. Take it and the recovery file to the new computer safely.",
          icon: { symbol: "backup" },
        }),
        ui.row({
          title: "Stop Omnesis",
          subtitle:
            "Open Settings, General, Stop Omnesis. Leave it stopped, and keep its library until you have checked the new one.",
          icon: { symbol: "stop" },
        }),
      ),
      ui.group(
        { title: "On the new computer" },
        ui.row({
          title: "Set up an empty library and restore the backup",
          subtitle:
            "In Settings, Backups, choose Restore from a backup, unlock it and check what it holds. It replaces the library on the new computer.",
          icon: { symbol: "restore" },
        }),
        ui.row({
          title: "Start Omnesis and check the library",
          subtitle:
            "Look at your documents and chats. Reconnect your devices and assistants, then check your AI models and sources.",
          icon: { symbol: "check" },
        }),
      ),
    );
  }
}

/** Making files other programs can read. */
class ExportScreen extends Screen {
  readonly #app: App;
  readonly #backups: Backups;
  readonly #work = this.adopt(new Work());
  #format: ExportFormat = "json";
  /** The export asked for on this page. */
  #asked: string | undefined;

  constructor(app: App, backups: Backups) {
    super();
    this.#app = app;
    this.#backups = backups;
    this.own(backups.subscribe(() => this.changed()));
  }

  render(): UiNode {
    const { exporting, exportFailed, exported } = this.#backups;
    const ready = !exporting && this.#asked !== undefined && this.#asked === exported;
    return ui.page(
      {
        title: "Export your information",
        subtitle: "Creates files other programs can open. You then save a copy from Backups.",
        icon: { symbol: "upload" },
      },
      this.#work.card(),
      exporting &&
        ui.statusCard({
          name: "export-status",
          kind: "working",
          title: "Exporting…",
          message: "You can leave this page. The export appears in Backups when it’s ready.",
        }),
      !exporting &&
        exportFailed &&
        ui.statusCard({
          name: "export-status",
          kind: "failed",
          title: "The last export didn’t finish",
          message: `Check the free space on ${libraryComputer(this.#app)}, then try again.`,
        }),
      ready &&
        ui.statusCard({
          name: "export-status",
          kind: "ready",
          title: "Your export is ready",
          actions: ui.button({
            name: "export-show",
            title: "Show in Backups",
            style: "suggested",
            onActivate: () => this.#app.nav.leave(this),
          }),
        }),
      ui.radioGroup({
        name: "export-format",
        label: "Format",
        value: this.#format,
        options: exportFormats,
        onChange: (format) => {
          this.#format = format as ExportFormat;
          this.#asked = undefined;
          this.changed();
        },
      }),
      ui.button({
        name: "export-create",
        title: "Create Export",
        style: ready ? "normal" : "suggested",
        busy: this.#work.is("export"),
        disabled: exporting,
        onActivate: () =>
          void this.#work.run("export", "The export didn’t start. Try again.", async () => {
            this.#asked = await this.#backups.export(this.#format);
          }),
      }),
    );
  }
}
