// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { basename } from "node:path";
import { z } from "zod";
import { failureText } from "../../app/failures.js";
import { readRecoveryFile, recoveryFileProblem, savePrivateFile } from "../../app/files.js";
import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import type { App } from "../../app/app.js";

const recoveryStatus = z.looseObject({
  available: z.boolean(),
  hasEnvelope: z.boolean(),
  envelopeValid: z.boolean(),
});
const recoveryDraft = z.looseObject({
  draftId: z.string(),
  expiresAt: z.number(),
  recoveryCode: z.string(),
  envelope: z.record(z.string(), z.unknown()),
});
const recoveryCommit = z.looseObject({ saved: z.literal(true) });
const recoveryImport = z.looseObject({
  kind: z.literal("desktopRecoveryImport"),
  status: z.enum(["restored", "already-available"]),
});

const MAX_CODE = 512;
const EXPIRED =
  "That took longer than five minutes, so nothing was changed. Start again when you’re ready.";

interface Draft {
  readonly value: z.infer<typeof recoveryDraft>;
  fileSaved: boolean;
  codeSaved: boolean;
  separate: boolean;
  revealed: boolean;
}

/** Creating or replacing the recovery key, and using one to open this computer's library again. */
export class RecoveryScreen extends Screen {
  readonly #app: App;
  #status: z.infer<typeof recoveryStatus> | undefined;
  #draft: Draft | undefined;
  #expiry: NodeJS.Timeout | undefined;
  #saved = false;
  #importing = false;
  #imported: z.infer<typeof recoveryImport>["status"] | undefined;
  #file: { name: string; content: Record<string, unknown> } | undefined;
  #code = "";
  #failure: string | undefined;
  #working: string | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.own(app.session.subscribe(() => this.changed()));
    this.own(() => this.#discard());
    void this.#load();
  }

  render(): UiNode {
    const { words } = this.#app;
    return ui.page(
      {
        name: "recovery",
        width: "reading",
        title: this.#importing ? "Restore with a recovery file" : "Recovery key",
        subtitle: this.#importing
          ? "Use the recovery file and code you saved for this library."
          : `Lets you open a backup if ${words.thisComputer} ever loses its own key.`,
      },
      ui.stack(
        { gap: "loose" },
        this.#content(),
        this.#failure !== undefined &&
          ui.statusCard({
            name: "recovery-error",
            kind: "failed",
            title: this.#failure,
            actions:
              !this.#status &&
              !this.#importing &&
              ui.button({
                name: "recovery-check-again",
                title: "Check Again",
                style: "suggested",
                onActivate: () => void this.#load(),
              }),
          }),
      ),
    );
  }

  #content(): Children {
    if (this.#imported) return [this.#restored(this.#imported)];
    if (this.#importing) return this.#import();
    if (this.#saved) {
      return [
        ui.statusCard({
          name: "recovery-saved",
          kind: "ready",
          title: "Your recovery key is saved",
          message: "Keep the file and the code in separate safe places.",
        }),
      ];
    }
    if (this.#draft) return this.#create(this.#draft, this.#status?.hasEnvelope === true);
    if (this.#status) return this.#overview(this.#status);
    return this.#failure === undefined ? [ui.skeleton({ shape: "rows", count: 2 })] : [];
  }

  #overview(status: z.infer<typeof recoveryStatus>): UiNode[] {
    const { session, words } = this.#app;
    if (!status.available) {
      return [
        ui.statusCard({
          name: "recovery-elsewhere",
          kind: "off",
          title: `Managed on ${session.state?.homeName ?? "the computer that keeps your library"}`,
          message: "Create or replace the recovery key there.",
        }),
      ];
    }
    const valid = status.hasEnvelope && status.envelopeValid;
    // A new recovery key would hold the library's key, so there is none to create without it.
    const missing = session.state?.keyMissing === true;
    return [
      missing
        ? ui.statusCard({
            name: "recovery-key-missing",
            kind: "attention",
            title: "Your library’s key is missing",
            message: "Bring it back with the recovery file and code you saved.",
          })
        : ui.statusCard({
            name: "recovery-status",
            kind: valid ? "ready" : "attention",
            title: valid
              ? "Your recovery key is saved"
              : status.hasEnvelope
                ? "Your recovery key couldn’t be checked"
                : "No recovery key yet",
            message: valid
              ? undefined
              : status.hasEnvelope
                ? "Create a new one to be safe."
                : "It takes a minute and protects your backups.",
            actions: ui.button({
              name: "recovery-prepare",
              title: valid
                ? "Replace…"
                : status.hasEnvelope
                  ? "Create New Key"
                  : "Create Recovery Key",
              style: valid ? "normal" : "suggested",
              busy: this.#working === "prepare",
              disabled: session.busy,
              onActivate: () => void this.#prepare(status.hasEnvelope, valid),
            }),
          }),
      ui.group(
        {},
        ui.row({
          name: "recovery-restore",
          title: "Restore with a recovery file",
          subtitle: `If ${words.thisComputer} lost access to its library`,
          icon: { symbol: "key" },
          onActivate: () => {
            this.#importing = true;
            this.#failure = undefined;
            this.changed();
          },
        }),
      ),
    ];
  }

  #create(draft: Draft, replacing: boolean): Children {
    const { session } = this.#app;
    const step = (ready: boolean) =>
      ({ status: { kind: ready ? "ready" : "attention" }, statusLeads: true }) as const;
    return [
      ui.group(
        {},
        ui.row({
          name: "recovery-step-file",
          title: "1. Save the recovery file",
          ...step(draft.fileSaved),
          trailing: ui.button({
            name: "recovery-save-file",
            title: draft.fileSaved ? "Save Again…" : "Save File…",
            style: draft.fileSaved ? "normal" : "suggested",
            disabled: session.busy,
            onActivate: () => this.#app.run(this.#saveFile(draft)),
          }),
        }),
        ui.row({
          name: "recovery-step-code",
          title: "2. Save the code somewhere else",
          ...step(draft.codeSaved),
          trailing: [
            ui.button({
              name: "recovery-reveal",
              title: draft.revealed ? "Hide Code" : "Show Code",
              onActivate: () => {
                draft.revealed = !draft.revealed;
                this.changed();
              },
            }),
            ui.button({
              name: "recovery-save-code",
              title: "Save Code…",
              style: draft.fileSaved && !draft.codeSaved ? "suggested" : "normal",
              disabled: session.busy,
              onActivate: () => this.#app.run(this.#saveCode(draft)),
            }),
          ],
        }),
        draft.revealed &&
          ui.code({
            name: "recovery-code",
            text: draft.value.recoveryCode,
            wrap: true,
            copyable: false,
          }),
        ui.row({
          name: "recovery-step-apart",
          title: "3. Keep them apart",
          subtitle: "Whoever has both can open your backups.",
          ...step(draft.separate),
        }),
        ui.checkRow({
          name: "recovery-separate",
          plain: true,
          title: "I keep the code apart from the file",
          value: draft.separate,
          onChange: (value) => {
            draft.separate = value;
            this.changed();
          },
        }),
      ),
      (draft.fileSaved || draft.codeSaved) &&
        ui.text({
          name: "recovery-unconfirmed",
          tone: "secondary",
          text: "What you saved works only once you confirm. If you leave this page first, delete those files.",
        }),
      ui.stack(
        { direction: "horizontal", justify: replacing ? "fill" : "end" },
        replacing &&
          ui.text({
            tone: "secondary",
            text: "Your current key stays in place until you confirm.",
          }),
        ui.button({
          name: "recovery-confirm",
          title: "Confirm",
          style: "suggested",
          busy: this.#working === "commit",
          disabled: !draft.fileSaved || !draft.codeSaved || !draft.separate || session.busy,
          onActivate: () => void this.#commit(draft),
        }),
      ),
    ];
  }

  #import(): UiNode[] {
    const { session } = this.#app;
    return [
      ui.group(
        {},
        ui.row({
          name: "recovery-import-file",
          title: this.#file?.name ?? "Choose your recovery file",
          status: { kind: this.#file ? "ready" : "attention" },
          statusLeads: true,
          trailing: ui.button({
            name: "recovery-import-choose",
            title: this.#file ? "Change…" : "Choose File…",
            style: this.#file ? "normal" : "suggested",
            disabled: session.busy,
            onActivate: () => this.#app.run(this.#chooseFile()),
          }),
        }),
      ),
      ui.textRow({
        name: "recovery-import-code",
        label: "Recovery code",
        input: "secret",
        value: this.#code,
        disabled: session.busy,
        onChange: (value) => {
          this.#code = value;
          this.changed();
        },
      }),
      ui.stack(
        { direction: "horizontal", justify: "fill", gap: "normal" },
        ui.button({
          name: "recovery-import-cancel",
          title: "Cancel",
          disabled: session.busy,
          onActivate: () => {
            this.#importing = false;
            this.#file = undefined;
            this.#code = "";
            this.#failure = undefined;
            this.changed();
            if (!this.#status) void this.#load();
          },
        }),
        ui.button({
          name: "recovery-import-confirm",
          title: "Restore Access",
          style: "suggested",
          busy: this.#working === "import",
          disabled:
            !this.#file || this.#code === "" || this.#code.length > MAX_CODE || session.busy,
          onActivate: () => void this.#restore(),
        }),
      ),
    ];
  }

  #restored(status: "restored" | "already-available"): UiNode {
    const { session, words, nav } = this.#app;
    return ui.statusCard({
      name: "recovery-imported",
      kind: "ready",
      title:
        status === "restored"
          ? "Access to your library is restored"
          : `${words.ThisComputer} already has this key`,
      message: "Keep your recovery file and code in their separate safe places.",
      actions: ui.button({
        name: "recovery-reconnect",
        title: "Reconnect",
        style: "suggested",
        busy: session.running === "connect",
        disabled: session.busy,
        onActivate: () => {
          // Setup shows how connecting goes on while no library is open.
          if (!session.library) nav.close();
          void session.command("connect");
        },
      }),
    });
  }

  #load(): Promise<void> {
    return this.#attempt("status", "Omnesis couldn’t check your recovery key.", async () => {
      const status = recoveryStatus.parse(await this.#app.session.request("recoveryStatus"));
      this.#status = status;
    });
  }

  async #prepare(replaceExisting: boolean, ask: boolean): Promise<void> {
    if (
      ask &&
      !(await this.#app.nav.confirm({
        name: "recovery-replace",
        title: "Replace your recovery key?",
        message: "New backups use the new key. Keep your old file and code for older backups.",
        action: "Replace",
      }))
    ) {
      return;
    }
    await this.#attempt(
      "prepare",
      "Omnesis couldn’t prepare a recovery key. Try again.",
      async () => {
        const value = recoveryDraft.parse(
          await this.#app.session.request("recoveryPrepare", { replaceExisting }),
        );
        if (this.disposed) return this.#withdraw(value.draftId);
        this.#draft = {
          value,
          fileSaved: false,
          codeSaved: false,
          separate: false,
          revealed: false,
        };
        this.#expiry = setTimeout(() => this.#expire(), Math.max(0, value.expiresAt - Date.now()));
      },
    );
  }

  #commit(draft: Draft): Promise<void> {
    if (Date.now() >= draft.value.expiresAt) {
      this.#expire();
      return Promise.resolve();
    }
    return this.#attempt(
      "commit",
      "Omnesis couldn’t confirm that the key was saved. Keep your file and code and try again.",
      async () => {
        const { draftId } = draft.value;
        recoveryCommit.parse(await this.#app.session.request("recoveryCommit", { draftId }));
        clearTimeout(this.#expiry);
        this.#draft = undefined;
        this.#saved = true;
      },
    );
  }

  #restore(): Promise<void> {
    const recoveryCode = this.#code;
    const envelope = this.#file?.content;
    this.#code = "";
    return this.#attempt(
      "import",
      "Omnesis couldn’t restore access. Check that the file and the code belong to this library, and try again.",
      async () => {
        this.#imported = recoveryImport.parse(
          await this.#app.session.request("recoveryImport", { envelope, recoveryCode }),
        ).status;
        this.#file = undefined;
      },
    );
  }

  async #chooseFile(): Promise<void> {
    const [path] = await this.#app.call("pickFiles", {
      title: "Choose your recovery file",
      extensions: ["json"],
    });
    if (path === undefined || this.disposed) return;
    try {
      this.#file = { name: basename(path), content: await readRecoveryFile(path) };
      this.#failure = undefined;
    } catch (error) {
      this.#file = undefined;
      this.#failure = recoveryFileProblem(error);
    }
    this.changed();
  }

  async #saveFile(draft: Draft): Promise<void> {
    const content = `${JSON.stringify(draft.value.envelope, null, 2)}\n`;
    if (await this.#save("Save the recovery file", "Omnesis-recovery.json", content)) {
      draft.fileSaved = true;
      this.changed();
    }
  }

  async #saveCode(draft: Draft): Promise<void> {
    const content = `${draft.value.recoveryCode}\n`;
    if (await this.#save("Save the recovery code", "Omnesis-recovery-code.txt", content)) {
      draft.codeSaved = true;
      this.changed();
    }
  }

  async #save(title: string, suggestedName: string, content: string): Promise<boolean> {
    const [path] = await this.#app.call("saveFile", { title, suggestedName });
    if (path === undefined || this.disposed) return false;
    try {
      await savePrivateFile(path, content);
      this.#failure = undefined;
      return true;
    } catch (error) {
      this.#failure =
        (error as NodeJS.ErrnoException).code === "EEXIST"
          ? "A file with that name is already there. Choose another name."
          : "That file couldn’t be saved there. Choose another place.";
      this.changed();
      return false;
    }
  }

  #expire(): void {
    if (!this.#draft) return;
    // A confirmation on its way decides the draft itself.
    if (this.#working === "commit") return;
    this.#discard();
    this.#failure = EXPIRED;
    this.changed();
  }

  #discard(): void {
    clearTimeout(this.#expiry);
    const draft = this.#draft;
    this.#draft = undefined;
    this.#code = "";
    if (draft && this.#working !== "commit") this.#withdraw(draft.value.draftId);
  }

  #withdraw(draftId: string): void {
    this.#app.session.request("recoveryCancel", { draftId }).catch(() => {
      // The draft expires by itself.
    });
  }

  async #attempt(name: string, otherwise: string, work: () => Promise<void>): Promise<void> {
    this.#working = name;
    this.#failure = undefined;
    this.changed();
    try {
      await work();
    } catch (error) {
      this.#failure = failureText(error, otherwise);
    }
    this.#working = undefined;
    this.changed();
  }
}
