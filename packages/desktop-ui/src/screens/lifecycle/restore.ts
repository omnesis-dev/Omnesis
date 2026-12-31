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

/** Whether the backup file can be read without its key. */
const readable = (preview: RestorePreview): boolean => preview.protection !== "encrypted-payloads";

const lines = (texts: readonly string[]): UiNode | false =>
  texts.length > 0 &&
  ui.stack(
    { gap: "tight" },
    texts.map((text) => ui.text({ key: text, text })),
  );

export class RestoreScreen extends Screen {
  readonly #app: App;
  readonly #flow: RestoreFlow;
  #here = false;
  #code = "";
  #readable = false;
  #recordings: RecordingReview | undefined;
  /** The sign-in is over this page, which goes back among the others once the library is open. */
  #signingIn = false;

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
    this.own(
      app.session.subscribe(() => {
        if (!this.#signingIn || !app.session.library) return;
        this.#signingIn = false;
        app.handBack(this);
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

  /** Whether the owner may still go back from the sign-in, as no library is being replaced. */
  get postponable(): boolean {
    return this.#flow.step === "signIn";
  }

  /** Puts setup's sign-in over this page, which goes on by itself afterwards. */
  #signIn(): void {
    this.#signingIn = true;
    this.#app.takeOver(this);
  }

  override shown(): void {
    this.#signingIn = false;
    this.#flow.open();
  }

  render(): UiNode {
    const flow = this.#flow;
    return ui.page(
      { name: "restore", title: this.#title(), width: "reading", footer: this.#footer() },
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
            label: flow.cancelling
              ? "Cancelling…"
              : flow.step === "chooseHome"
                ? `Preparing ${this.#app.words.thisComputer}. This can take a minute…`
                : "Working on the backup…",
          }),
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
          kind: "off",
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
          ui.checkRow({
            name: "restore-home",
            plain: true,
            title: `Keep the restored library on ${words.thisComputer}`,
            value: this.#here,
            disabled: flow.busy,
            onChange: (value) => this.#change(() => (this.#here = value)),
          }),
        ];
      case "signIn":
        return ui.statusCard({
          name: "restore-sign-in",
          kind: "attention",
          title: "Connect your Omnesis account first",
          message: `Omnesis links the library on ${words.thisComputer} to your account, then comes back here for your backup.`,
        });
      case "checking":
        return flow.failure === undefined && ui.skeleton({ shape: "rows", count: 2 });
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
          flow.canStart && this.#goBackLink(),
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

  /** The backup came without the recovery file that opens it. */
  get #lacksRecoveryFile(): boolean {
    const { preview } = this.#flow;
    return preview?.needsRecoveryCode === true && !preview.hasRecoveryEnvelope;
  }

  /** What closes the step: the way out at one edge, the way on at the other. */
  #footer(): Children {
    const flow = this.#flow;
    switch (flow.step) {
      case "chooseHome":
        return this.#main(
          "restore-prepare",
          "Continue",
          () => flow.prepareHome(),
          !this.#here,
          flow.busy && this.#cancelButton(),
        );
      case "signIn":
        return this.#main("restore-connect-account", "Connect My Account", () => this.#signIn());
      case "checking":
        return (
          flow.failure !== undefined && this.#main("restore-begin", "Try Again", () => flow.begin())
        );
      case "select":
        return flow.busy && flow.file && this.#buttons(this.#cancelButton());
      case "unlock":
        return this.#main(
          "restore-unlock",
          "Open Backup",
          () => this.#submitCode(),
          this.#code === "" || (this.#lacksRecoveryFile && !flow.recoveryFile),
          flow.busy ? this.#cancelButton() : this.#anotherFile(),
        );
      case "review": {
        const { preview } = flow;
        if (!preview || preview.needsRecoveryCode) return undefined;
        return this.#main(
          "restore-apply",
          "Replace My Library…",
          () => this.#apply(),
          readable(preview) && !this.#readable,
          this.#anotherFile(),
        );
      }
      case "applied":
        return this.#continue("Start Omnesis and Finish");
      case "interrupted":
        return this.#continue("Start Omnesis");
      case "finished":
        return this.#main("restore-done", "Open My Library", () => this.#app.release(this));
      default:
        return undefined;
    }
  }

  #unlock(): Children {
    const flow = this.#flow;
    const missing = this.#lacksRecoveryFile;
    return [
      ui.text({
        text: `Enter the recovery code you saved for this backup. The key of ${this.#app.words.thisComputer} stays the same.`,
      }),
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
      ui.group(
        {},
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
    const amount = (label: string, value: number | undefined) =>
      value === undefined ? [] : [{ label, value: formats.number(value) }];
    const file = this.#flow.file?.name;
    return [
      ui.group(
        { title: "In this backup" },
        ui.card(
          { padded: true },
          ui.facts({
            items: [
              ...(file ? [{ label: "File", value: file }] : []),
              ...(preview.createdAt
                ? [{ label: "Made", value: formats.dateTime(preview.createdAt) }]
                : []),
              ...(preview.version
                ? [{ label: "Made by", value: `Omnesis ${preview.version}` }]
                : []),
              ...amount("Documents", summary.documents),
              ...amount("Sources", summary.sources),
              ...amount("Watches", summary.watches),
              ...amount("Analytics rows", summary.analyticsRows),
            ],
          }),
          lines(preview.includedData),
        ),
      ),
      preview.consequences.length > 0 &&
        ui.group({ title: "What changes" }, lines(preview.consequences)),
      readable(preview) &&
        ui.checkRow({
          name: "restore-readable",
          plain: true,
          title: "I understand the backup file itself isn’t encrypted",
          subtitle:
            "It may hold readable private information. Omnesis doesn’t change or remove it.",
          value: this.#readable,
          onChange: (value) => this.#change(() => (this.#readable = value)),
        }),
    ];
  }

  async #apply(): Promise<void> {
    const agreed = await this.#app.nav.confirm({
      name: "restore-apply-question",
      title: `Replace the library on ${this.#app.words.thisComputer}?`,
      message:
        "The backup you reviewed takes its place. Omnesis keeps a protected copy of the current library first, and pauses automatic deletion, sources and watches until you review them. Omnesis stays stopped until you start it.",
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
            kind: "paused",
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
          ui.card(
            { padded: true },
            ui.facts({
              name: "restore-paused",
              items: [
                { label: "Sources", value: formats.number(outcome.sourcesPaused) },
                { label: "Watches", value: formats.number(outcome.watchesPaused) },
                { label: "Automatic deletion", value: "Paused" },
                { label: "Models", value: "Paused" },
              ],
            }),
            ui.text({
              name: "restore-models",
              tone: "secondary",
              text: "Your model connections are kept. Choose what each is used for in Settings.",
            }),
          ),
        ),
      savedChoices && this.#savedChoices(savedChoices),
      this.#goBackLink(),
    ];
  }

  #continue(title: string): UiNode {
    const flow = this.#flow;
    return this.#buttons([
      this.#button("restore-later", "Finish Later", () => this.#leaveUnfinished()),
      flow.canStart
        ? this.#button("restore-start", title, () => flow.start(), "suggested")
        : flow.canGoBack && this.#goBackButton("suggested"),
    ]);
  }

  /** Beside the way on, going back is the quieter choice. */
  #goBackLink(): Children {
    return (
      this.#flow.canGoBack && ui.stack({ direction: "horizontal" }, this.#goBackButton("link"))
    );
  }

  #goBackButton(style: "suggested" | "link"): UiNode {
    return this.#button(
      "restore-go-back",
      "Go Back to My Previous Library…",
      () => this.#goBack(),
      style,
    );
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
      ui.card(
        { padded: true },
        ui.facts({
          items: [
            ...Object.entries(review.modelAssignments)
              .sort(([a], [b]) => a.localeCompare(b))
              .flatMap(([role, model]) =>
                model === null ? [] : [{ label: roleTitle(role), value: model }],
              ),
            ...rules.slice(0, MAX_RULES).map((rule) => ({
              label: name(rule.sourceId),
              value: `Kept ${formats.number(rule.maxAgeDays)} days`,
            })),
            ...(rules.length > MAX_RULES
              ? [{ label: "More sources", value: formats.number(rules.length - MAX_RULES) }]
              : []),
            {
              label: "Activity history",
              value: review.activityRetention.maxAge ?? "Kept without a limit",
            },
          ],
        }),
      ),
    );
  }

  #buttons(children: Children, justify: "fill" | "end" = "fill"): UiNode {
    return ui.stack({ direction: "horizontal", justify, gap: "normal", wrap: true }, children);
  }

  #button(
    name: string,
    title: string,
    action: () => unknown,
    style: "normal" | "suggested" | "link" = "normal",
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
    before?: UiNode | false,
  ): UiNode {
    const busy = this.#flow.busy;
    return this.#buttons(
      [
        before,
        ui.button({
          name,
          title,
          style: "suggested",
          isDefault: true,
          disabled: disabled || busy,
          onActivate: () => void action(),
        }),
      ],
      before ? "fill" : "end",
    );
  }

  #cancelButton(): UiNode {
    return ui.button({
      name: "restore-cancel",
      title: "Cancel",
      disabled: this.#flow.cancelling,
      onActivate: () => void this.#flow.stop(),
    });
  }

  #change(change: () => void): void {
    change();
    this.changed();
  }
}
