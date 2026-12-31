// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { failureText, isPlain } from "../../app/failures.js";
import { Screen } from "../../app/navigator.js";
import {
  needsPairingRepair,
  termsUrl,
  libraryStartFailure,
  waitsForLocalLibrary,
  type LibraryLocation,
  type LifecycleState,
  startsSetup,
} from "../../app/lifecycle.js";
import { setupSteps, setupTitle, type AccountProgress } from "../../app/progress.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import {
  relaunchButton,
  recoveryScreen,
  resetOmnesis,
  removalScreen,
  restoreScreen,
  startFresh,
  UpdateSteps,
  updatesScreen,
} from "../lifecycle/index.js";
import { interactionContent, interactionTitle } from "../interaction.js";
import { signInCode } from "./sign-in-code.js";
import type { App } from "../../app/app.js";
import type { SymbolName } from "../../protocol/shapes.js";

type Step =
  | "starting"
  | "account"
  | "question"
  | "settingUp"
  | "pending"
  | "connecting"
  | "pairingRepair"
  | "failure"
  | "welcome"
  | "home"
  | "join"
  | "signIn"
  | "preparing"
  | "waiting"
  | "verifying"
  | "error";

/** How long a wait looks normal before the page explains it. */
const PATIENCE_MS = 30_000;
const RECONNECT_MS = 15_000;

interface StepView {
  /** Steps with the same key are one page whose words change. */
  readonly key?: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly body?: Children;
  readonly buttons?: Children;
  /** In place of the buttons, for a step that can go back. */
  readonly ends?: UiNode;
  /** What someone else would do here, under the buttons. */
  readonly otherWay?: UiNode;
  /** A way out of setup, apart from its buttons. */
  readonly leave?: UiNode | false;
}

const offers = (actions: Children): boolean =>
  Array.isArray(actions) ? actions.some(offers) : Boolean(actions);

/** First run and every state before the library opens: one decision for each page. */
class SetupScreen extends Screen {
  readonly #app: App;
  readonly #update: UpdateSteps;
  #choosingHome = false;
  #joining = false;
  /** The owner answered a question of the running sign-in, which now finishes on its own. */
  #answered = false;
  #home: "here" | "elsewhere" = "here";
  #collect: boolean | undefined;
  #intent: "create" | "existing" = "create";
  #invitation = "";
  /** The address of the terms the owner agreed to: other terms need their own agreement. */
  #acceptedTerms: string | undefined;
  #location: LibraryLocation | undefined;
  #locationFailure: string | undefined;
  #patienceKey = "";
  #prolonged = false;
  #patience: NodeJS.Timeout | undefined;
  /** The owner asked to unlock the key store, and it stayed locked. */
  #stillLocked = false;
  /** The phase the last report was about, to notice the one that starts a page. */
  #phase: LifecycleState["phase"] | undefined;
  /** Starting over after an erase: under way, or refused. */
  #fresh: "working" | "failed" | undefined;

  constructor(app: App) {
    super();
    this.#app = app;
    this.#update = new UpdateSteps(app, "pending-update");
    this.own(app.session.subscribe(() => this.#follow()));
    this.own(app.updates.subscribe(() => this.changed()));
    this.own(() => clearTimeout(this.#patience));
    // Nothing to press while the library is elsewhere and out of reach: keep looking.
    this.every(RECONNECT_MS, async () => {
      if (this.#step() === "waiting" && this.#looksElsewhere()) await app.session.retry("connect");
    });
    void this.#loadLocation();
  }

  render(): UiNode {
    const step = this.#step();
    const view = this.#view(step);
    return ui.page(
      {
        key: "setup",
        title: view.title,
        hidesTitle: true,
        width: "reading",
        footer: this.#app.holdsQuestion && this.#heldQuestion(),
      },
      ui.landing(
        {
          key: view.key ?? step,
          name: `setup-${step}`,
          title: view.title,
          message: view.subtitle,
          align: "start",
          quiet: true,
        },
        ui.stack(
          { gap: "loose" },
          view.body,
          (view.buttons || view.ends || view.otherWay) &&
            ui.stack(
              { gap: "normal" },
              view.buttons && this.#buttons(view.buttons),
              view.ends,
              view.otherWay,
            ),
          view.leave,
        ),
      ),
    );
  }

  #heldQuestion(): UiNode {
    return ui.stack(
      { direction: "horizontal", gap: "tight", justify: "center" },
      ui.icon({ icon: { symbol: "clock" }, size: 16 }),
      ui.text({
        name: "held-question-notice",
        style: "caption",
        tone: "secondary",
        text: "If setup finishes within two minutes, Omnesis will ask your question. After that, you choose when to send it.",
      }),
    );
  }

  /** The way to a backup, the recovery key or the removal while no library is open. */
  #settings(): UiNode {
    return this.#buttons(
      ui.button({
        name: "setup-settings",
        title: "Settings…",
        style: "link",
        onActivate: () => this.#app.show("settings"),
      }),
    );
  }

  /** The ways on for an owner who no longer wants the library this computer is set up with. */
  #otherLibrary(title: string): UiNode {
    return this.#buttons([
      ui.button({
        name: "account-other-library",
        title,
        style: "link",
        disabled: this.#app.session.busy,
        onActivate: () => void this.#useAnother(),
      }),
      this.#settings(),
    ]);
  }

  #buttons(children: Children): UiNode {
    return ui.stack({ direction: "horizontal", gap: "normal", wrap: true }, children);
  }

  /** Back at one edge, the way on at the other. */
  #ends(back: () => void, next: UiNode): UiNode {
    return ui.stack(
      { direction: "horizontal", gap: "normal", justify: "fill" },
      ui.button({ name: "onboarding-back", title: "Back", onActivate: back }),
      next,
    );
  }

  /** The other way in: a link, after the words that say who it is for. */
  #otherWay(link: UiNode, question?: string): UiNode {
    return ui.stack(
      { direction: "horizontal", gap: "tight", align: "center", wrap: true },
      question && ui.text({ text: question }),
      link,
    );
  }

  #step(): Step {
    const { state, account, interaction, setup, failure, busy } = this.#app.session;
    if (account) return "account";
    if (interaction) return "question";
    if (setup) return "settingUp";
    if (!state) return failure && !busy ? "failure" : "starting";
    if (state.pending) return "pending";
    if (busy && this.#answered) return "connecting";
    if (needsPairingRepair(state)) return "pairingRepair";
    // Where the owner starts a step, the page stays readable and a failure sits above it.
    const first = state.phase === "welcome" || state.phase === "chooseHome";
    const saysWhy = startsSetup(state) || state.phase === "error" || state.pendingSignIn;
    if (failure && !saysWhy) return "failure";
    if (this.#joining && first) return "join";
    switch (state.phase) {
      case "welcome":
        return this.#choosingHome ? "home" : "welcome";
      case "chooseHome":
        return "home";
      case "accountRequired":
        return "signIn";
      case "ready":
        return "verifying";
      case "preparing":
      case "waiting":
      case "error":
        return state.phase;
    }
  }

  #view(step: Step): StepView {
    const { session, words } = this.#app;
    const state = session.state;
    switch (step) {
      case "starting":
        return this.#starting("Opening Omnesis…");
      case "account":
        return this.#account(session.account!);
      case "question":
        return {
          title: interactionTitle(this.#app.session.interaction!),
          body: interactionContent(session, session.interaction!, "start"),
        };
      case "settingUp":
        return {
          title: setupTitle(session.setup!, words),
          subtitle: "Omnesis moves on by itself as each step finishes.",
          body: ui.steps({
            name: "setup-progress",
            items: setupSteps(session.setup!, words, this.#prolonged),
          }),
        };
      case "pending":
        if (state?.pending === "relaunch")
          return {
            title: "Omnesis was updated",
            subtitle:
              "Your library is already running on the new version. Open Omnesis again to use it.",
            body: this.#inlineFailure(),
            buttons: relaunchButton(this.#app),
          };
        return state?.pending === "restore"
          ? {
              title: "Your restore isn’t finished",
              subtitle: "Your library is safe. Review the restore to open it again.",
              body: this.#inlineFailure(),
              buttons: this.#primary("pending-restore", "Review Restore", () =>
                this.#app.nav.push(restoreScreen(this.#app)),
              ),
              leave: this.#settings(),
            }
          : this.#updating();
      case "connecting":
        return {
          title: "Connecting to your library…",
          body: ui.progress({
            name: "connecting-progress",
            label: `Finishing on ${words.thisComputer}. This can take a minute.`,
          }),
          leave:
            this.#prolonged &&
            ui.button({
              name: "connecting-cancel",
              title: "Cancel",
              style: "link",
              onActivate: () => session.cancel(),
            }),
        };
      case "pairingRepair":
        return {
          title: `Reconnect ${words.thisComputer}`,
          body: [
            this.#inlineFailure(),
            ui.statusCard({
              name: "pairing-repair-explanation",
              kind: "attention",
              title: `Sign in again to reconnect ${words.thisComputer} to your library.`,
            }),
          ],
          buttons: this.#primary("pairing-repair-sign-in", "Sign In Again", () =>
            session.command("connect", { intent: "existing" }),
          ),
          leave: this.#otherLibrary("Use a Different Library…"),
        };
      case "failure":
        return {
          title: "Omnesis couldn’t start",
          body: ui.statusCard({
            name: "runtime-error",
            kind: "failed",
            title: session.failure ?? "Omnesis couldn’t finish this step.",
          }),
          buttons: this.#primary("runtime-error-retry", "Try Again", () =>
            session.command("status"),
          ),
          leave: this.#settings(),
        };
      case "welcome":
        return this.#welcome(state!);
      case "home":
        return this.#homeChoice(state!);
      case "join":
        return this.#join(state!);
      case "signIn":
        return this.#signIn(state!);
      case "preparing":
        return this.#preparing(state!);
      case "waiting":
        return this.#waiting(state!);
      case "verifying":
        return this.#starting(
          "Checking that your library is protected…",
          "Checking your library",
          this.#prolonged && this.#settings(),
        );
      case "error":
        return this.#error(state!);
    }
  }

  /** Every step of an ordinary launch looks the same, so nothing jumps while they pass. */
  #starting(doing: string, title = "Omnesis is starting…", rest?: Children): StepView {
    return {
      key: "opening",
      title,
      body: [
        ui.statusCard({
          name: "starting-progress",
          kind: "working",
          title: doing,
          message: "This usually takes a moment.",
        }),
        rest,
      ],
    };
  }

  /** An update that stopped half-way, finished on this page. */
  #updating(): StepView {
    const { updates, nav, session } = this.#app;
    const { update, running } = updates;
    if (!update && running) {
      return this.#starting("Checking the update…", "Finishing the update…");
    }
    const { kind, title, message, details, actions } = this.#update.matter;
    const settled = kind === "ready";
    // Without a step to take here, the page of updates says what there is to know.
    const elsewhere =
      !offers(actions) && kind !== "working" && update?.phase !== "application-older";
    return {
      key: "update",
      title: settled ? "Omnesis is finishing an update" : title,
      subtitle: settled ? "Your library is safe. Review the update to keep collecting." : message,
      body: [
        this.#inlineFailure(),
        details,
        kind === "working" &&
          !updates.installing &&
          ui.progress({ name: "pending-update-working", label: "Working…" }),
      ],
      buttons: elsewhere
        ? this.#primary("pending-update", "Review Update", () => nav.push(updatesScreen(this.#app)))
        : actions,
      leave: !session.busy && this.#settings(),
    };
  }

  #feature(symbol: SymbolName, title: string, detail: string): UiNode {
    return ui.stack(
      { direction: "horizontal", align: "center", gap: "normal" },
      ui.icon({ icon: { symbol, badge: true }, size: 40 }),
      ui.stack(
        { gap: "none" },
        ui.text({ style: "heading", text: title }),
        ui.text({ tone: "secondary", text: detail }),
      ),
    );
  }

  #welcome(state: LifecycleState): StepView {
    const { words } = this.#app;
    const join = () => this.#change(() => (this.#joining = true));
    const create = () => this.#change(() => (this.#choosingHome = true));
    const existing = state.commandLineSetup === true;
    return {
      title: "Welcome to Omnesis",
      subtitle: "Keep your information on one computer and use it across your devices.",
      body: [
        // This page asks for nothing itself, so what can be tried again is the start.
        this.#inlineFailure(() => void this.#app.session.command("status")),
        ui.stack(
          { gap: "normal" },
          this.#feature(
            "chat",
            "Ask in your own words",
            "Choose an AI service to answer questions about your library.",
          ),
          this.#feature(
            "search",
            "Find anything",
            "Search your mail, messages and notes without setting up AI.",
          ),
          this.#feature(
            "privacy",
            "Private by design",
            "Your library stays on a computer you own.",
          ),
        ),
        existing &&
          ui.text({
            name: "command-line-setup",
            text: `${words.ThisComputer} has files from a command-line setup. Sign in to use your existing encrypted library. That setup stays in place.`,
          }),
      ],
      buttons: existing
        ? this.#primary("find-library", "Sign In to Find My Library", join)
        : this.#primary("create-library", "Create My First Library", create),
      otherWay: existing
        ? this.#otherWay(
            ui.button({
              name: "create-library",
              title: "Create a Separate Library",
              style: "link",
              onActivate: create,
            }),
          )
        : this.#otherWay(
            ui.button({
              name: "find-library",
              title: "Sign In to Omnesis",
              style: "link",
              onActivate: join,
            }),
            "Already have a library?",
          ),
      leave: this.#buttons(
        ui.button({
          name: "welcome-restore",
          title: "Restore from a Backup…",
          style: "link",
          onActivate: () => this.#app.nav.push(restoreScreen(this.#app)),
        }),
      ),
    };
  }

  #homeChoice(state: LifecycleState): StepView {
    const { session, words } = this.#app;
    const separate = state.separateLibrary === true || state.commandLineSetup === true;
    const here = this.#home === "here";
    const back = () => {
      this.#change(() => {
        this.#choosingHome = false;
        this.#home = "here";
        this.#intent = "create";
      });
      if (state.phase === "chooseHome") void session.command("dismissHomeChoice");
    };
    const signIn = () => {
      this.#change(() => (this.#joining = true));
      if (state.phase === "chooseHome") void session.command("dismissHomeChoice");
    };
    return {
      title: "Where should your library live?",
      subtitle: "Your library stays on the computer you choose. Your other devices connect to it.",
      body: [
        this.#inlineFailure(),
        state.phase === "chooseHome" &&
          state.message &&
          ui.statusCard({
            name: "home-not-found",
            kind: "attention",
            title: "Omnesis didn’t find a library on your account",
            message: isPlain(state.message)
              ? state.message
              : "If you already have a library, check that it’s encrypted and that the computer that keeps it is signed in to the same Omnesis account.",
          }),
        separate &&
          ui.statusCard({
            name: "home-separate-warning",
            kind: "attention",
            title: "Create a separate library?",
            message:
              "This starts an empty library. It won’t move your existing data, sources or conversations.",
          }),
        ui.radioGroup({
          name: "home-choice",
          style: "cards",
          label: "Where your library lives",
          value: this.#home,
          options: [
            {
              value: "here",
              title: words.ThisComputer,
              detail:
                "Choose a computer that stays awake and online. When it sleeps, your other devices can’t reach the library.",
              icon: { symbol: "computer" },
            },
            {
              value: "elsewhere",
              title: "Another computer",
              detail: "Set up Omnesis there first, then come back and sign in here.",
              icon: { symbol: "network" },
            },
          ],
          onChange: (value) =>
            this.#change(() => (this.#home = value === "here" ? "here" : "elsewhere")),
        }),
        here
          ? this.#libraryLocation()
          : ui.text({
              name: "home-elsewhere-guide",
              text: "On the computer you leave on, set up your library and link it to your Omnesis account. Then sign in here.",
            }),
      ],
      ends: this.#ends(
        back,
        here
          ? this.#primary(
              "use-this-computer",
              separate ? "Create a Separate Library" : "Create Library",
              () => session.command("prepare", { mode: "home" }),
            )
          : this.#primary("home-elsewhere-sign-in", "I’ve Set It Up. Sign In", signIn),
      ),
    };
  }

  #libraryLocation(): Children {
    const { formats, words } = this.#app;
    const location = this.#location;
    if (this.#locationFailure) {
      return ui.statusCard({
        name: "library-location-failure",
        kind: "attention",
        title: this.#locationFailure,
        actions: ui.button({
          title: "Try Again",
          onActivate: () => void this.#loadLocation(),
        }),
      });
    }
    if (!location) return ui.skeleton({ shape: "rows", count: 1 });
    const free =
      location.freeBytes === undefined
        ? "Free space unavailable"
        : `${formats.bytes(location.freeBytes)} free`;
    const where = ui.stack(
      { gap: "none" },
      ui.text({ style: "heading", text: "Library location" }),
      ui.text({
        name: "library-location",
        text: location.isDefault ? words.defaultLocation : location.path,
      }),
      ui.text({ name: "library-location-free", tone: "secondary", text: free }),
    );
    if (location.fixed) return where;
    return ui.stack(
      { direction: "horizontal", gap: "normal", justify: "fill", align: "center" },
      where,
      ui.stack(
        { direction: "horizontal", gap: "tight" },
        !location.isDefault &&
          ui.button({
            name: "library-default",
            title: "Use Default",
            style: "flat",
            onActivate: () => void this.#setLocation(null),
          }),
        ui.button({
          name: "library-choose-folder",
          title: "Choose Folder…",
          onActivate: () => this.#app.run(this.#chooseFolder()),
        }),
      ),
    );
  }

  #join(state: LifecycleState): StepView {
    const { session, words } = this.#app;
    const collect = this.#collect ?? state.commandLineSetup !== true;
    return {
      title: `How will you use Omnesis on ${words.thisComputer}?`,
      subtitle: `Your library stays on the computer that keeps it. ${words.ThisComputer} connects to it through your Omnesis account.`,
      body: [
        this.#inlineFailure(),
        ui.radioGroup({
          name: "join-choice",
          style: "cards",
          label: "How you will use Omnesis here",
          value: collect ? "collect" : "use",
          options: [
            {
              value: "collect",
              title: `Also collect from ${words.thisComputer}`,
              detail: "Add its files and other sources to your library, and use your library here.",
              icon: { symbol: "inbox" },
            },
            {
              value: "use",
              title: "Just use Omnesis here",
              detail: `Ask and search here. Omnesis won’t collect from ${words.thisComputer} or change what your other computers collect.`,
              icon: { symbol: "search" },
            },
          ],
          onChange: (value) => this.#change(() => (this.#collect = value === "collect")),
        }),
        ui.text({
          tone: "secondary",
          text: collect
            ? `Sign in once in your browser, then approve ${words.thisComputer} on a device that already uses your library. A library with an older version of Omnesis asks a second time.`
            : "You can turn on collection later in Settings.",
        }),
      ],
      ends: this.#ends(
        () => this.#change(() => (this.#joining = false)),
        this.#primary("join-sign-in", "Sign In to Find Your Library", () => {
          // A later report must not change the choice while the owner signs in.
          this.#collect = collect;
          return session.command("connect", { intent: "existing", collect });
        }),
      ),
      otherWay: ui.text({
        tone: "secondary",
        style: "caption",
        text: "The computer that keeps your library must be connected to the same Omnesis account.",
      }),
    };
  }

  #signIn(state: LifecycleState): StepView {
    const { session, words } = this.#app;
    const policy = state.signup?.policy;
    const closed = policy === "closed";
    const terms = termsUrl(state);
    const accepted = terms !== undefined && this.#acceptedTerms === terms;
    const create = !closed && this.#intent === "create";
    const needsInvitation = create && policy !== "open";
    const { restoring } = this.#app;
    const open = (url: string) => () => this.#app.run(this.#app.call("openUrl", { url }));
    return {
      title: restoring
        ? this.#app.canPostponeRestore
          ? "Connect your account to restore your backup"
          : "Connect your account to finish the restore"
        : closed
          ? "Do you already have an Omnesis account?"
          : create
            ? "Create your Omnesis account"
            : "Sign in to Omnesis",
      subtitle: restoring
        ? this.#app.canPostponeRestore
          ? "Your account is connected before your backup replaces the library."
          : "Your account is connected before the library starts. The restore is finished once Omnesis has checked that the library opens."
        : closed
          ? undefined
          : "Your account connects your devices. Your private library stays on the computer where you keep it.",
      body: [
        this.#inlineFailure(),
        !terms &&
          ui.statusCard({
            name: "account-terms-unavailable",
            kind: "attention",
            title: "Can’t reach the internet",
            message: `Omnesis continues as soon as ${words.thisComputer} is back online.`,
          }),
        !create &&
          ui.text({
            name: "account-library-note",
            text: `This connects ${restoring ? "the" : "a new"} library on ${words.thisComputer}${restoring ? " to your account" : ""}. It won’t move or merge any libraries you already use.`,
          }),
        closed &&
          ui.stack(
            { gap: "tight" },
            ui.text({
              name: "account-signup-closed",
              spans: [
                { text: "Omnesis accounts are closed for now. Check " },
                { text: "omnesis.dev", link: "https://omnesis.dev" },
                { text: " for news on when they’ll reopen." },
              ],
              onLink: (url) => open(url)(),
            }),
            ui.text({
              tone: "secondary",
              text: `If you already have an account, you can still connect ${words.thisComputer} to it.`,
            }),
          ),
        needsInvitation &&
          ui.textRow({
            name: "invitation-code",
            label: "Invitation",
            placeholder: "Paste your invitation link or code",
            value: this.#invitation,
            // A copied link often carries a line break.
            onChange: (value) => this.#change(() => (this.#invitation = value.trim())),
          }),
        ui.stack(
          { gap: "tight" },
          ui.checkRow({
            name: "account-terms",
            plain: true,
            title: "I agree to the terms for my secure address",
            value: accepted,
            disabled: !terms,
            onChange: (value) =>
              this.#change(() => (this.#acceptedTerms = value ? terms : undefined)),
          }),
          ui.text({
            name: "account-documents",
            spans: [
              ...(terms ? [{ text: "Read the terms", link: terms }, { text: "    " }] : []),
              { text: "Privacy", link: "https://omnesis.dev/privacy" },
            ],
            onLink: (url) => open(url)(),
          }),
        ),
      ],
      buttons: this.#primary(
        "connect-account",
        closed ? "Connect My Account" : create ? "Create Account" : "Sign In",
        () =>
          session.command("connect", {
            intent: create ? "create" : "existing",
            termsAccepted: accepted,
            ...(needsInvitation && this.#invitation ? { invite: this.#invitation } : {}),
          }),
        !accepted,
      ),
      otherWay: ui.stack(
        { gap: "tight" },
        ui.text({
          tone: "secondary",
          text: "Your browser opens for a secure sign-in. Omnesis moves on by itself when you’re done.",
        }),
        !closed &&
          this.#otherWay(
            ui.button({
              name: "account-intent-switch",
              title: create ? "Sign In" : "Create an Account",
              style: "link",
              onActivate: () => this.#change(() => (this.#intent = create ? "existing" : "create")),
            }),
            create ? "Already have an account?" : "New to Omnesis?",
          ),
      ),
      // A library waits behind this page, chosen by mistake or unlinked from its account.
      // A restore that replaces it keeps the window to itself until it is finished.
      leave: restoring
        ? this.#app.canPostponeRestore &&
          ui.button({
            name: "account-restore-back",
            title: "Not Now",
            style: "link",
            onActivate: () => this.#app.postponeRestore(),
          })
        : this.#otherLibrary("Use a Library on Another Computer…"),
    };
  }

  #account(progress: AccountProgress): StepView {
    const { session, words } = this.#app;
    const code = signInCode(this.#app, progress);
    return {
      title: this.#accountTitle(progress),
      subtitle: this.#approvalExplanation(progress),
      body: [
        this.#inlineFailure(),
        ui.steps({ name: "account-steps", items: progress.steps(words) }),
        ui.text({ name: "account-step-detail", text: progress.detail(words) }),
        progress.browserUrl &&
          ui.button({
            name: "account-step-reopen",
            // With a code the owner can also go on elsewhere, so staying here is a choice.
            ...(code
              ? { title: `Continue on ${words.thisComputerTitle}`, style: "suggested" as const }
              : { title: "Open the Page Again" }),
            onActivate: () => session.reopenAccountPage(),
          }),
        code,
      ],
      otherWay: progress.finished
        ? undefined
        : ui.button({
            name: "account-step-cancel",
            title: "Cancel",
            style: "link",
            onActivate: () => session.cancelAccount(),
          }),
    };
  }

  #accountTitle(progress: AccountProgress): string {
    const { words } = this.#app;
    if (progress.finished) return "You’re connected";
    if (progress.role === "interactive") {
      return "Approve access to your library";
    }
    if (progress.role === "collector") {
      return `Approve collection from ${words.thisComputer}`;
    }
    return progress.intent === "find"
      ? "Sign in to find your library"
      : "Connect your Omnesis account";
  }

  #approvalExplanation(progress: AccountProgress): string | undefined {
    const { words } = this.#app;
    if (progress.finished || !this.#collect) return undefined;
    if (progress.role === "interactive") {
      return `This lets you use your library here, and lets ${words.thisComputer} collect for it.`;
    }
    if (progress.role === "collector") {
      return `You can already use your library here. Sign in once more to collect from ${words.thisComputer}.`;
    }
    return undefined;
  }

  #preparing(state: LifecycleState): StepView {
    const { formats, words } = this.#app;
    const { downloadedBytes: done, totalBytes: total } = state.searchModel ?? {};
    const known = done !== undefined && total !== undefined && total > 0;
    return {
      title: "Preparing your library",
      subtitle: `Omnesis is getting search ready on ${words.thisComputer}.`,
      body: [
        this.#connectedNote(),
        ui.card(
          { padded: true },
          ui.progress(
            known
              ? {
                  name: "search-download",
                  label: "Downloading search",
                  value: Math.min(1, done / total),
                  detail: `${formats.bytes(Math.min(done, total))} of ${formats.bytes(total)}`,
                }
              : { name: "search-download", label: "Getting ready…" },
          ),
        ),
        this.#prolonged &&
          ui.text({
            tone: "secondary",
            text: "You can close this window. Omnesis keeps going.",
          }),
      ],
    };
  }

  #waiting(state: LifecycleState): StepView {
    const { session, words } = this.#app;
    if (state.retirement?.mode === "erase-data" && state.retirement.phase === "complete") {
      return this.#erased();
    }
    if (state.retired || state.stopped) {
      const canReturn =
        state.retirement?.mode === "keep-data" && state.retirement.phase === "complete";
      return {
        title: "Omnesis is stopped",
        body: [
          this.#inlineFailure(),
          ui.statusCard({
            name: state.retired ? "waiting-retired-summary" : "waiting-stopped-summary",
            kind: "off",
            title: `Omnesis is stopped on ${words.thisComputer}`,
            message: state.retired
              ? "It won’t open in the background. Your removal choice is kept."
              : state.mode === "joined"
                ? `Nothing is collected on ${words.thisComputer} until you start it here or open Omnesis again. Your library and its information are not affected.`
                : "Your phone, the browser extension and your assistants can’t reach your library, and nothing is collected, until you start it here or open Omnesis again.",
          }),
        ],
        buttons: [
          (!state.retired || canReturn) &&
            this.#primary(
              "waiting-stopped-start",
              state.retired ? "Set Up Omnesis Again" : "Start Omnesis",
              () => session.command("connect"),
            ),
          state.retired &&
            ui.button({
              name: "waiting-review-removal",
              title: "Review Removal",
              onActivate: () => this.#app.nav.push(removalScreen(this.#app)),
            }),
        ],
        leave: !state.retired && this.#settings(),
      };
    }
    if (state.pendingSignIn) {
      return {
        title: `Finish connecting ${words.thisComputer}`,
        body: [
          session.failure &&
            ui.statusCard({
              name: "library-sign-in-failure",
              kind: "attention",
              title: session.failure,
            }),
          ui.text({
            text:
              state.pendingSignIn === "collector"
                ? `You’ve approved access to your library. Sign in once more to collect from ${words.thisComputer}.`
                : `Sign in to finish connecting ${words.thisComputer} to your library.`,
          }),
        ],
        buttons: [
          this.#primary("resume-library-sign-in", "Continue Sign-In", () =>
            session.command("connect", { intent: "existing" }),
          ),
          state.pendingSignIn === "collector" &&
            ui.button({
              name: "pending-use-only",
              title: "Just Use Omnesis Here",
              disabled: session.busy,
              onActivate: () => void session.command("setCollecting", { collect: false }),
            }),
        ],
        leave: this.#otherLibrary("Use a Different Library…"),
      };
    }
    if (waitsForLocalLibrary(state)) {
      const failure = libraryStartFailure(state, words);
      if (failure) {
        return {
          title: "Your library can’t start",
          body: ui.statusCard({
            name: "library-start-failure",
            kind: "failed",
            title: failure.title,
            message: failure.message,
          }),
          buttons:
            failure.restores &&
            ui.button({
              name: "library-start-restore",
              title: "Restore from a Backup",
              style: "suggested",
              onActivate: () => this.#app.nav.push(restoreScreen(this.#app)),
            }),
          leave: this.#settings(),
        };
      }
      return {
        key: "opening",
        title: "Starting your library",
        body: this.#prolonged
          ? [
              ui.statusCard({
                name: "waiting-local-prolonged",
                kind: "attention",
                title: "Your library is taking longer to start",
                message: `Omnesis keeps checking automatically. Your library is safe. If this lasts more than a few minutes, restart ${words.thisComputer} and open Omnesis again.`,
              }),
              this.#settings(),
            ]
          : ui.statusCard({
              name: "starting-progress",
              kind: "working",
              title: `Starting your library on ${words.thisComputer}`,
              message: "This usually takes a moment. Your library is safe.",
            }),
      };
    }
    return {
      title: "Looking for your library",
      body: ui.statusCard({
        name: "waiting-disconnected-summary",
        kind: "working",
        symbol: "connection",
        title: `Waiting for ${state.homeName ?? "the computer that keeps your library"}`,
        message: `Your library is kept there. Make sure it’s on, awake and connected to the same Omnesis account. ${words.ThisComputer} connects by itself as soon as it finds it.`,
      }),
      buttons:
        state.mode === undefined &&
        ui.button({
          name: "change-setup-choice",
          title: "Change Setup Choice",
          style: "link",
          onActivate: () => void session.command("status"),
        }),
      leave: state.mode !== undefined && this.#otherLibrary("Use a Different Library…"),
    };
  }

  /** Nothing is left here, also when the application was closed since the erase. */
  #erased(): StepView {
    const { words } = this.#app;
    return {
      title: "Ready to set up Omnesis",
      subtitle: `Omnesis erased its local data and saved connections from ${words.thisComputer}. You can now create a library or connect to an existing one.`,
      body:
        this.#fresh === "failed" &&
        ui.statusCard({
          name: "reset-setup-failure",
          kind: "failed",
          title: "Omnesis couldn’t restart setup. Quit and reopen the app to continue.",
        }),
      buttons: this.#primary(
        "reset-setup",
        "Set Up Omnesis Again",
        () => this.#startFresh(),
        this.#fresh === "working",
      ),
    };
  }

  async #startFresh(): Promise<void> {
    this.#change(() => (this.#fresh = "working"));
    try {
      await startFresh(this.#app);
    } catch {
      if (!this.disposed) this.#change(() => (this.#fresh = "failed"));
    }
  }

  #error(state: LifecycleState): StepView {
    const { session, words } = this.#app;
    if (state.locked)
      return {
        title: `Unlock ${words.keyStore}`,
        subtitle: "It holds the key to your library. Your library starts as soon as it’s unlocked.",
        body: [
          this.#inlineFailure(),
          this.#stillLocked &&
            !session.busy &&
            ui.statusCard({
              name: "unlock-library-declined",
              kind: "attention",
              title: `Omnesis couldn’t open ${words.keyStore}`,
              message: `Choose Unlock again and enter its password. It’s usually the one you sign in to ${words.thisComputer} with.`,
            }),
        ],
        leave: this.#settings(),
        buttons: this.#primary("unlock-library", "Unlock", async () => {
          await session.command("unlock");
          this.#change(() => (this.#stillLocked = session.state?.locked === true));
        }),
      };
    if (state.keyMissing) return this.#keyMissing(state);
    const search = state.searchModel?.state === "needs-download";
    // What just failed here says more than the reason this page was already open.
    const reason =
      session.failure ?? failureText(state.message, "Omnesis couldn’t finish this step.");
    return {
      title: search ? "Finish setting up search" : "Something needs your attention",
      body: [
        this.#connectedNote(),
        search && this.#inlineFailure(),
        ui.statusCard({
          name: "onboarding-error-explanation",
          kind: search ? "attention" : "failed",
          title: search ? "Search isn’t installed yet" : reason,
          message: search
            ? `Omnesis downloads it to ${words.thisComputer}.`
            : session.failure
              ? undefined
              : state.folder,
        }),
      ],
      buttons: search
        ? this.#primary("onboarding-error-retry", "Install Search", () =>
            session.command("prepare", { mode: "home" }),
          )
        : this.#primary("onboarding-error-retry", "Try Again", () => session.command("status")),
      // A library that was replaced, moved or lost with its disk can fail this way for good.
      leave: state.libraryMissing
        ? this.#buttons([
            ui.button({
              name: "missing-library-leave",
              title: "Set Up Without It…",
              style: "link",
              disabled: session.busy,
              onActivate: () => void this.#leaveMissing(state),
            }),
            this.#settings(),
          ])
        : state.mode === "joined"
          ? this.#otherLibrary("Use a Different Library…")
          : this.#settings(),
    };
  }

  /** Trying again helps only an owner who put the key back; a saved recovery file does it here. */
  #keyMissing(state: LifecycleState): StepView {
    const { nav, session, words } = this.#app;
    const home = state.mode === "home";
    return {
      title: home ? "Your library’s key is missing" : `Connect ${words.thisComputer} again`,
      subtitle: home
        ? `Your library is still on ${words.thisComputer}, but only its key opens it, and ${words.keyStore} no longer has it.`
        : `The key to its saved connection is no longer in ${words.keyStore}. Your library is safe on the computer that keeps it.`,
      body: [
        this.#inlineFailure(),
        home &&
          ui.statusCard({
            name: "key-missing",
            kind: "attention",
            title: "Did you save a recovery key?",
            message: `Its file and code open your library again. Without them nothing can open it, and you can reset ${words.thisComputer} in Settings to start over.`,
          }),
      ],
      buttons: [
        home
          ? this.#primary("key-missing-recover", "Use Your Recovery Key…", () =>
              nav.push(recoveryScreen(this.#app)),
            )
          : this.#primary("account-other-library", "Connect Again…", () => this.#useAnother()),
        ui.button({
          name: "onboarding-error-retry",
          title: "Try Again",
          disabled: session.busy,
          onActivate: () => void session.command("status"),
        }),
      ],
      leave: this.#settings(),
    };
  }

  #connectedNote(): Children {
    const connected = this.#app.session.accountConnected;
    return (
      connected &&
      ui.statusCard({
        name: "account-connected",
        kind: "ready",
        title: "Connected to your Omnesis account",
        message: connected.detail(this.#app.words),
      })
    );
  }

  #inlineFailure(again?: () => void): Children {
    const { session } = this.#app;
    return (
      session.failure &&
      ui.statusCard({
        name: "runtime-error",
        kind: "failed",
        title: session.failure,
        actions:
          again &&
          ui.button({
            name: "runtime-error-retry",
            title: "Try Again",
            disabled: session.busy,
            onActivate: again,
          }),
        // What can be tried again stays until it is.
        ...(again ? {} : { onClose: () => session.dismissFailure() }),
      })
    );
  }

  /** The page's one main button, busy while the command it started runs. */
  #primary(name: string, title: string, action: () => unknown, disabled = false): UiNode {
    const busy = this.#app.session.busy;
    return ui.button({
      name,
      title,
      style: "suggested",
      isDefault: true,
      busy,
      disabled: disabled || busy,
      onActivate: () => void action(),
    });
  }

  /** Starts again on a computer whose library was on a disk that is lost. */
  async #leaveMissing(state: LifecycleState): Promise<void> {
    const { nav, session, words } = this.#app;
    const answer = await nav.alert(
      "Set up Omnesis without this library?",
      `Do this only if the disk is lost or broken. You can then create a library, restore a backup or use a library on another computer. Omnesis won’t open the library on that disk on ${words.thisComputer} again. Nothing on the disk is changed.${state.folder ? `\n\n${state.folder}` : ""}`,
      [
        { id: "cancel", title: "Cancel", style: "cancel" },
        { id: "confirm", title: "Set Up Again", style: "destructive" },
      ],
      "missing-library-confirm",
    );
    if (answer !== "confirm") return;
    try {
      await session.lifecycle.leaveMissingLibrary();
    } catch (error) {
      session.fail(error);
      return;
    }
    await session.command("status");
  }

  /** Gives up the library this computer is set up with, for another one. */
  async #useAnother(): Promise<void> {
    try {
      const refusal = await resetOmnesis(this.#app, "switch");
      if (refusal !== undefined) this.#app.session.fail(new Error(refusal));
    } catch (error) {
      this.#app.session.fail(error);
    }
  }

  #looksElsewhere(): boolean {
    const state = this.#app.session.state;
    return (
      state?.phase === "waiting" &&
      !state.retired &&
      !state.stopped &&
      !state.pendingSignIn &&
      !waitsForLocalLibrary(state)
    );
  }

  #change(change: () => void): void {
    change();
    this.changed();
  }

  /** Keeps the choices of the first pages while they are open, and starts them again afterwards. */
  #follow(): void {
    const { state, interaction, busy } = this.#app.session;
    this.#answered = busy && (this.#answered || interaction !== undefined);
    if (state && !["welcome", "chooseHome", "error"].includes(state.phase)) {
      this.#choosingHome = false;
      this.#joining = false;
    }
    if (state?.phase === "chooseHome" && this.#phase !== "chooseHome") {
      // The sign-in ended here, so its page gives way to the one that says what it found.
      this.#joining = false;
      this.#intent = "existing";
    }
    if (!state?.locked) this.#stillLocked = false;
    this.#phase = state?.phase;
    const setup = this.#app.session.setup;
    const key = `${this.#step()}:${setup?.step ?? ""}`;
    if (key === this.#patienceKey) return;
    this.#patienceKey = key;
    this.#prolonged = false;
    clearTimeout(this.#patience);
    this.#patience = setTimeout(() => this.#change(() => (this.#prolonged = true)), PATIENCE_MS);
  }

  async #loadLocation(): Promise<void> {
    try {
      this.#location = await this.#app.session.lifecycle.location();
      this.#locationFailure = undefined;
    } catch {
      this.#locationFailure = "Reconnect the disk where you set up your library.";
    }
    this.changed();
  }

  async #setLocation(folder: string | null): Promise<void> {
    try {
      this.#location = await this.#app.session.lifecycle.setLocation(folder);
      this.changed();
    } catch (error) {
      await this.#app.nav.alert(
        "Choose another folder",
        `${error instanceof Error ? error.message : ""} Your library location hasn’t changed.`.trim(),
        [{ id: "ok", title: "OK", style: "cancel" }],
        "library-location-refused",
      );
    }
  }

  async #chooseFolder(): Promise<void> {
    const [folder] = await this.#app.call("pickFolder", {
      title: "Choose where to keep your library",
    });
    if (folder !== undefined) await this.#setLocation(folder);
  }
}

export const setupScreen = (app: App): Screen => new SetupScreen(app);
