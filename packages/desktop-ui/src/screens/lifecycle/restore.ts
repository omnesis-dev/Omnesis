// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { sourceIdentity } from "../../library/catalog.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { showSettings } from "../links.js";
import { roleTitle } from "../settings/ai-choices.js";
import { accountLabel } from "../sources/identity.js";
import { RecordingReview } from "./recording-review.js";
import type { App } from "../../app/app.js";
import type { RestoreFlow, RestorePreview, RestoreReview } from "./restore-flow.js";

const MAX_RULES = 50;

export class RestoreScreen extends Screen {
  readonly #app: App;
  readonly #flow: RestoreFlow;
  #here = false;
  #code = "";
  #readable = false;
  #recordings: RecordingReview | undefined;

  constructor(app: App, flow: RestoreFlow) {
    super();
    this.#app = app;
    this.#flow = this.adopt(flow);
    this.own(
      flow.subscribe(() => {
        if (flow.step !== "finished" || flow.outcome?.status === "rolled-back") return;
        this.#recordings ??= this.adopt(new RecordingReview(app, true));
      }),
    );
    flow.onReplacing = () => app.takeOver(this);
    flow.onUntouched = () => app.handBack(this);
    // Leaving the page drops the imported copy. A library being replaced keeps the page, and one
    // that is being replaced as the application closes is left to finish or to be recovered.
    this.own(() => {
      if (!flow.holdsLibrary) void flow.cancel();
    });
  }

  override shown(): void {
    this.#flow.open();
  }

  render(): UiNode {
    const flow = this.#flow;
    return ui.page(
      { name: "restore", title: this.#title(), width: "reading" },
      ui.stack(
        { gap: "loose" },
        flow.failure !== undefined &&
          ui.statusCard({ name: "restore-error", kind: "failed", title: flow.failure }),
        this.#content(),
        flow.busy &&
          flow.step !== "checking" &&
          flow.step !== "applying" &&
          flow.step !== "applied" &&
          ui.progress({
            name: "restore-progress",
            label: flow.cancelling ? "Cancelling…" : "Working on the backup…",
          }),
        flow.busy && flow.step === "select" && flow.file && this.#cancel(),
      ),
    );
  }

  #title(): string {
    if (this.#flow.step !== "finished") return "Restore a backup";
    return this.#flow.outcome?.status === "rolled-back"
      ? "Your previous library is running"
      : "Your backup is restored";
  }

  #content(): Children {
    const flow = this.#flow;
    const { words, session, formats } = this.#app;
    switch (flow.step) {
      case "elsewhere":
        return ui.statusCard({
          name: "restore-elsewhere",
          kind: "info",
          title: `Your library is kept on ${session.state?.homeName ?? "another computer"}`,
          message: "Open Omnesis there to restore a backup.",
        });
      case "chooseHome":
        return [
          ui.text({
            text: `Your restored library will live on ${words.thisComputer}. Your other devices can use it only while ${words.thisComputer} is on and awake, so choose one that stays at home.`,
          }),
          ui.text({
            tone: "secondary",
            text: "Stop Omnesis on any other computer that keeps this library. You may need to connect your devices again.",
          }),
          ui.group(
            {},
            ui.checkRow({
              name: "restore-home",
              title: `Keep the restored library on ${words.thisComputer}`,
              value: this.#here,
              disabled: flow.busy,
              onChange: (value) => this.#change(() => (this.#here = value)),
            }),
          ),
          this.#main("restore-prepare", "Continue", () => flow.prepareHome(), !this.#here),
        ];
      case "checking":
        return flow.failure === undefined
          ? ui.skeleton({ shape: "rows", count: 2 })
          : this.#main("restore-begin", "Try Again", () => flow.begin());
      case "select":
        return [
          ui.group(
            {
              description:
                "Omnesis reads the backup without changing it, and shows what it holds before anything is replaced.",
            },
            ui.row({
              name: "restore-file",
              title: flow.file?.name ?? "Choose a saved backup",
              subtitle: flow.file && formats.bytes(flow.file.bytes),
              icon: { symbol: "backup" },
              trailing: ui.button({
                name: "restore-choose",
                title: "Choose File…",
                style: "suggested",
                disabled: flow.busy,
                onActivate: () => void flow.chooseBackup(),
              }),
            }),
          ),
        ];
      case "unlock":
        return this.#unlock();
      case "review":
        return this.#review(flow.preview!);
      case "applying":
        return ui.statusCard({
          name: "restore-applying",
          kind: "working",
          title: "Replacing your library",
          message: "Keep Omnesis open. A recovery copy of your current library is made first.",
        });
      case "applied":
        return this.#applied();
      case "interrupted":
        return [
          ui.statusCard({
            name: "restore-interrupted",
            kind: "attention",
            title: "An earlier restore isn’t finished",
            message: flow.canStart
              ? "Omnesis keeps your library stopped until you start it, or go back to the library you had before."
              : "Omnesis keeps your library stopped until you go back to the one you had before.",
          }),
          this.#continue("Start Omnesis"),
        ];
      case "unverified":
        return ui.statusCard({
          name: "restore-unverified",
          kind: "attention",
          title: "Omnesis doesn’t know yet whether the backup was applied",
          message: "Check before you choose the backup again.",
          actions: this.#button("restore-check", "Check", () => flow.check(), "suggested"),
        });
      case "finished":
        return this.#finished();
    }
  }

  #unlock(): Children {
    const flow = this.#flow;
    const missing = flow.preview?.needsRecoveryCode === true && !flow.preview.hasRecoveryEnvelope;
    return [
      ui.text({
        text: `Enter the recovery code you saved for this backup. The key of ${this.#app.words.thisComputer} stays the same.`,
      }),
      ui.group(
        {},
        ui.textRow({
          name: "restore-code",
          label: "Recovery code",
          input: "secret",
          value: this.#code,
          disabled: flow.busy,
          focus: true,
          onChange: (value) => this.#change(() => (this.#code = value)),
          onSubmit: () => this.#submitCode(),
        }),
        ui.row({
          name: "restore-recovery-file",
          title: flow.recoveryFile ?? "Recovery file",
          subtitle: missing
            ? "This backup doesn’t include one. Choose the file you saved."
            : "Only needed for a backup that doesn’t include it",
          trailing: this.#button(
            "restore-choose-recovery",
            flow.recoveryFile ? "Change…" : "Choose File…",
            () => flow.chooseRecoveryFile(),
          ),
        }),
      ),
      this.#main(
        "restore-unlock",
        "Open Backup",
        () => this.#submitCode(),
        this.#code === "" || (missing && !flow.recoveryFile),
        this.#anotherFile(),
      ),
    ];
  }

  #submitCode(): void {
    const code = this.#code;
    this.#code = "";
    this.changed();
    void this.#flow.unlock(code);
  }

  #review(preview: RestorePreview): Children {
    if (preview.needsRecoveryCode) return null;
    const { formats } = this.#app;
    const { summary } = preview;
    const readable = preview.protection !== "encrypted-payloads";
    const amount = (title: string, value: number | undefined) =>
      value !== undefined && ui.row({ title, value: formats.number(value) });
    return [
      ui.group(
        { title: "In this backup" },
        ui.row({ title: "File", value: this.#flow.file?.name }),
        preview.createdAt && ui.row({ title: "Made", value: formats.dateTime(preview.createdAt) }),
        preview.version && ui.row({ title: "Made by", value: `Omnesis ${preview.version}` }),
        amount("Documents", summary.documents),
        amount("Sources", summary.sources),
        amount("Watches", summary.watches),
        amount("Analytics rows", summary.analyticsRows),
        preview.includedData.map((title) => ui.row({ title, icon: { symbol: "check" } })),
      ),
      preview.consequences.length > 0 &&
        ui.group(
          { title: "What changes" },
          preview.consequences.map((title) => ui.row({ title, icon: { symbol: "info" } })),
        ),
      readable &&
        ui.group(
          {},
          ui.checkRow({
            name: "restore-readable",
            title: "I understand the backup file itself isn’t encrypted",
            subtitle:
              "It may hold readable private information. Omnesis doesn’t change or remove it.",
            value: this.#readable,
            onChange: (value) => this.#change(() => (this.#readable = value)),
          }),
        ),
      this.#main(
        "restore-apply",
        "Replace My Library…",
        () => this.#apply(),
        readable && !this.#readable,
        this.#anotherFile(),
      ),
    ];
  }

  async #apply(): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "restore-apply-question",
      title: `Replace the library on ${this.#app.words.thisComputer}?`,
      message:
        "The backup you reviewed takes its place. Omnesis keeps a protected copy of the current library first, and pauses automatic deletion, sources and watches until you review them.",
      action: "Replace Library",
      destructive: true,
    });
    if (agreed) await this.#flow.apply();
  }

  #applied(): Children {
    const { formats } = this.#app;
    const { busy, outcome, savedChoices } = this.#flow;
    const back = outcome?.status === "rolled-back";
    return [
      // The page is longer than most windows, so the work shows at its top and not after its end.
      busy
        ? ui.statusCard({
            name: "restore-applied",
            kind: "working",
            title: "Working on your library",
            message: "Keep Omnesis open. This can take a few minutes.",
          })
        : ui.statusCard({
            name: "restore-applied",
            kind: "attention",
            title: back ? "Your previous library is back in place" : "Your backup is in place",
            message: "Start Omnesis so it can check that the library opens and is encrypted.",
          }),
      outcome?.recoveryCopyRetained &&
        ui.text({
          name: "restore-recovery-copy",
          tone: "secondary",
          text: "A protected copy of the library you had before is kept.",
        }),
      outcome?.status === "committed" &&
        ui.group(
          { title: "Paused until you review it" },
          ui.row({ title: "Sources", value: formats.number(outcome.sourcesPaused) }),
          ui.row({ title: "Watches", value: formats.number(outcome.watchesPaused) }),
          ui.row({ title: "Automatic deletion", value: "Paused" }),
          ui.row({
            name: "restore-models",
            title: "Models",
            subtitle: "Your connections are kept. Choose what each is used for in Settings.",
            value: "Paused",
          }),
        ),
      savedChoices && this.#savedChoices(savedChoices),
      this.#continue("Start Omnesis and Finish"),
    ];
  }

  #continue(title: string): UiNode {
    const flow = this.#flow;
    return this.#buttons([
      this.#button("restore-later", "Finish Later", () => this.#leaveUnfinished()),
      flow.canGoBack &&
        this.#button("restore-go-back", "Go Back to My Previous Library…", () => this.#goBack()),
      flow.canStart && this.#button("restore-start", title, () => flow.start(), "suggested"),
    ]);
  }

  /** The library stays stopped, and setup offers the rest of the restore. */
  async #leaveUnfinished(): Promise<void> {
    await this.#app.session.retry("status");
    this.#app.release(this);
  }

  async #goBack(): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "restore-go-back-question",
      title: "Go back to your previous library?",
      message:
        "Omnesis uses the protected copy it made. Anything the restore changed is replaced. Omnesis stays stopped until you start it.",
      action: "Go Back",
      destructive: true,
    });
    if (agreed) await this.#flow.goBack();
  }

  #finished(): Children {
    const { outcome, savedChoices } = this.#flow;
    const restored = outcome?.status !== "rolled-back";
    const leave = (then: () => void) => () => {
      this.#app.release(this);
      then();
    };
    return [
      ui.statusCard({
        name: "restore-finished",
        kind: "ready",
        title: "Your library opened and is encrypted",
        message: restored
          ? "Its sources are paused. Resume the ones you want to collect from."
          : undefined,
      }),
      this.#recordings?.card(),
      restored &&
        ui.group(
          { title: "Review before Omnesis goes on" },
          ui.row({
            name: "restore-review-models",
            title: "Models",
            subtitle: "Choose which models may use your restored information",
            icon: { symbol: "sparkle" },
            onActivate: leave(() => showSettings(this.#app, "ai")),
          }),
          ui.row({
            name: "restore-review-storage",
            title: "Storage and retention",
            subtitle: "Automatic deletion stays paused until you do",
            icon: { symbol: "storage" },
            onActivate: leave(() => showSettings(this.#app, "storage")),
          }),
          ui.row({
            name: "restore-review-sources",
            title: "Sources",
            icon: { symbol: "source" },
            onActivate: leave(() => this.#app.show("sources")),
          }),
        ),
      savedChoices && this.#savedChoices(savedChoices),
      this.#main(
        "restore-done",
        "Open My Library",
        leave(() => {}),
      ),
    ];
  }

  /** What was chosen before the restore, for choosing it again. */
  #savedChoices(review: RestoreReview): UiNode {
    const { formats, session } = this.#app;
    const sources = session.library?.sources;
    const rules = review.storageRetention;
    const name = (id: string) => {
      const source = sources?.find((row) => row.id === id);
      const account = source && accountLabel(this.#app, source);
      return [sourceIdentity(this.#app, id).name, account].filter(Boolean).join(" · ");
    };
    return ui.group(
      {
        title: "Your choices before the restore",
        description: "Restoring doesn’t turn these back on.",
      },
      Object.entries(review.modelAssignments)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([role, model]) => model !== null && ui.row({ title: roleTitle(role), value: model })),
      rules.slice(0, MAX_RULES).map((rule) =>
        ui.row({
          title: name(rule.sourceId),
          value: `Kept ${formats.number(rule.maxAgeDays)} days`,
        }),
      ),
      rules.length > MAX_RULES &&
        ui.row({ title: `${formats.number(rules.length - MAX_RULES)} more sources` }),
      ui.row({
        title: "Activity history",
        value: review.activityRetention.maxAge ?? "Kept without a limit",
      }),
    );
  }

  #buttons(children: Children): UiNode {
    return ui.stack(
      { direction: "horizontal", justify: "end", gap: "normal", wrap: true },
      children,
    );
  }

  #button(
    name: string,
    title: string,
    action: () => unknown,
    style: "normal" | "suggested" = "normal",
  ): UiNode {
    return ui.button({
      name,
      title,
      style,
      disabled: this.#flow.busy,
      onActivate: () => void action(),
    });
  }

  #anotherFile(): UiNode {
    return this.#button("restore-another", "Choose Another File", () => this.#flow.chooseAnother());
  }

  #main(
    name: string,
    title: string,
    action: () => unknown,
    disabled = false,
    before?: UiNode,
  ): UiNode {
    const busy = this.#flow.busy;
    return this.#buttons([
      before,
      ui.button({
        name,
        title,
        style: "suggested",
        isDefault: true,
        disabled: disabled || busy,
        onActivate: () => void action(),
      }),
    ]);
  }

  #cancel(): UiNode {
    return this.#buttons(
      ui.button({
        name: "restore-cancel",
        title: "Cancel",
        disabled: this.#flow.cancelling,
        onActivate: () => void this.#flow.cancel(),
      }),
    );
  }

  #change(change: () => void): void {
    change();
    this.changed();
  }
}
