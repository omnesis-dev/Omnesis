// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ui, type Children, type UiNode } from "../runtime/element.js";
import { interactionContent, interactionTitle } from "../screens/interaction.js";
import { ChecklistReadiness } from "../screens/checklist/index.js";
import { ApprovalNotices } from "../screens/assistants/index.js";
import { explainClosing } from "../screens/closing-notice.js";
import { postponable, restores } from "../screens/lifecycle/index.js";
import { closedSettingsScreen } from "../screens/settings/index.js";
import { askQuestion, draftQuestion, showConversation } from "../screens/links.js";
import { setupScreen } from "../screens/setup/setup.js";
import { placeScreens } from "../screens/places.js";
import { sidebar } from "../screens/sidebar.js";
import { cornerCard, failureStrip, strips } from "../screens/strips.js";
import { Tray } from "../screens/tray.js";
import { Unsent } from "../library/conversations.js";
import { ApplicationClosedError, type UiRuntime } from "../runtime/runtime.js";
import { Formats, interfaceLocale } from "./formats.js";
import { openAtLoginByDefault, restoreAppearance } from "./desktop-choices.js";
import { dropHandover, leaveHandover, takeHandover } from "./handover.js";
import { Front } from "./front.js";
import { Navigator, type Place, type Screen } from "./navigator.js";
import { Session } from "./session.js";
import { wordsFor, type Words } from "./words.js";
import { Preferences } from "./preferences.js";
import { Updates } from "./updates.js";
import type { Lifecycle } from "./lifecycle.js";
import type { Hello, HostCallName, HostParams, HostResult } from "../protocol/host.js";
import type { Library } from "../library/library.js";

export interface AppOptions {
  /** Where choices about the window are kept. Without it they end with the application. */
  readonly preferencesPath?: string | undefined;
  /** Where what the owner is writing waits while the application opens itself again. */
  readonly handoverPath?: string | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
  /** A line about what the application did, free of the owner's content, for diagnosing it. */
  readonly onNote?: ((line: string) => void) | undefined;
}

/** How long the owner can still be expecting the answer to a question asked before setup. */
const HELD_QUESTION_MS = 120_000;
/** Coming back to the window sooner than this shows what was read a moment ago. */
const RETURN_MS = 10_000;

interface HeldQuestion {
  readonly question: string;
  readonly expiry: NodeJS.Timeout;
}

interface Left {
  readonly unsent: Unsent;
  readonly place: Place;
  readonly conversation: string | undefined;
}

/** The strips stand above the page in front. */
function withBanner(pages: UiNode[], strips: readonly (UiNode | undefined)[]): UiNode[] {
  const top = pages.at(-1);
  if (!top) return pages;
  const banner = [...strips.filter((strip) => strip !== undefined), ...(top.slots.banner ?? [])];
  return [...pages.slice(0, -1), { ...top, slots: { ...top.slots, banner } }];
}

/** News that can wait lies in the corner of the page in front, while nothing stands above it. */
function withNews(pages: UiNode[], card: UiNode | undefined): UiNode[] {
  const top = pages.at(-1);
  if (!top || !card || (top.slots.banner?.length ?? 0) > 0) return pages;
  return [...pages.slice(0, -1), { ...top, slots: { ...top.slots, corner: [card] } }];
}

/** Everything a screen can reach. */
export class App {
  readonly runtime: UiRuntime;
  readonly hello: Hello;
  readonly words: Words;
  readonly formats: Formats;
  readonly session: Session;
  readonly nav: Navigator;
  readonly preferences: Preferences;
  readonly updates: Updates;
  /** Whether this computer is set up to do its part. */
  readonly readiness: ChecklistReadiness;
  /** Kept once made, because it also ends a pause the owner chose there. */
  #tray: Tray | undefined;
  #showsTray = false;
  readonly front: Front;
  readonly #notices: ApprovalNotices;
  readonly #handoverPath: string | undefined;
  readonly #record: (error: unknown) => void;
  #setup: Screen | undefined;
  #library: Library | undefined;
  /** The setup of the library that was last open. */
  #installation: string | undefined;
  #takeover: Screen | undefined;
  #visible: boolean;
  #focused = false;
  #refreshedAt = 0;
  /** Asked before a library was open. After a while it is no longer sent by itself. */
  #held: HeldQuestion | undefined;
  #sendsHeld = false;
  /** Where the owner was when the connection to a library ended. */
  #left: Left | undefined;

  constructor(runtime: UiRuntime, hello: Hello, lifecycle: Lifecycle, options: AppOptions = {}) {
    this.runtime = runtime;
    this.hello = hello;
    this.words = wordsFor(hello.platform);
    this.formats = new Formats(interfaceLocale(hello.locale), hello.timeZone, hello.clock24);
    this.session = new Session(lifecycle, {
      openUrl: (url) => this.run(this.call("openUrl", { url })),
      presentWindow: () => this.present(),
      record: (error) => options.onError?.(error),
    });
    this.preferences = new Preferences(options.preferencesPath, options.onError);
    this.#visible = hello.hidden !== true;
    this.front = new Front(runtime, hello.hidden === true);
    this.#handoverPath = options.handoverPath;
    this.#record = options.onError ?? (() => {});
    this.#takeOver();
    this.updates = new Updates(this.session, this.preferences, {
      openInstaller: (path) => this.call("openInstaller", { path }),
      relaunch: () => this.#relaunch(),
      inUse: () => this.#visible && this.#focused,
    });
    this.updates.subscribe(runtime.invalidate);
    this.readiness = new ChecklistReadiness(this);
    this.readiness.subscribe(runtime.invalidate);
    this.nav = new Navigator((place) => placeScreens[place](this));
    this.nav.subscribe(runtime.invalidate);
    this.session.subscribe(() => {
      this.#follow();
      this.#opensByDefault();
      runtime.invalidate();
    });
    this.#notices = new ApprovalNotices(this);
    explainClosing(this);
    const showTray = (shows: boolean): void => {
      this.#showsTray = shows;
      if (shows && !this.#tray) {
        this.#tray = new Tray(
          this,
          (error) => options.onError?.(error),
          (line) => options.onNote?.(line),
        );
        this.#tray.subscribe(runtime.invalidate);
      }
      runtime.invalidate();
    };
    showTray(hello.hasTray === true);
    runtime.on("tray", showTray);
    runtime.on("command", (command) => this.#command(command));
    runtime.on("visibility", (visible) => (this.#visible = visible));
    runtime.on("focus", (focused) => {
      const back = focused && !this.#focused;
      this.#focused = focused;
      if (back && Date.now() - this.#refreshedAt > RETURN_MS) this.#refresh();
    });
    runtime.on("ask", (question) => this.#ask(question));
    this.#follow();
  }

  start(): void {
    this.session.start();
    this.updates.start();
    this.readiness.start();
    this.runtime.start();
    this.run(restoreAppearance(this));
  }

  async close(): Promise<void> {
    clearTimeout(this.#held?.expiry);
    this.#notices.dispose();
    this.nav.dispose();
    this.front.dispose();
    this.#tray?.dispose();
    this.#takeover?.dispose();
    this.updates.dispose();
    this.readiness.dispose();
    this.#setup?.dispose();
    this.session.dispose();
    this.runtime.close();
    await this.session.lifecycle.close();
  }

  /** The open library. Pages of a place exist only while there is one. */
  get library(): Library {
    if (!this.#library) throw new Error("No library is open.");
    return this.#library;
  }

  /** Whether the desktop shows the tray icon. */
  get showsTray(): boolean {
    return this.#showsTray;
  }

  /** A question from outside the window is sent as soon as a library opens. */
  get holdsQuestion(): boolean {
    return this.#sendsHeld;
  }

  async call<N extends HostCallName>(method: N, params: HostParams<N>): Promise<HostResult<N>> {
    try {
      return await this.runtime.call(method, params);
    } catch (error) {
      if (method !== "openUrl" || error instanceof ApplicationClosedError) throw error;
      throw new Error(
        `Omnesis couldn’t open the page. Check that ${this.words.thisComputer} has a web browser.`,
        { cause: error },
      );
    }
  }

  /** Follows work started by the owner, showing a failure in the window. */
  run(work: Promise<unknown>): void {
    work.catch((error: unknown) => this.session.fail(error));
  }

  show(place: Place): void {
    if (this.#library) this.nav.show(place);
    else if (place === "settings") this.#showClosedSettings();
    this.present();
  }

  #showClosedSettings(): void {
    // What the owner has already opened over setup stays as they left it.
    if (this.#takeover || this.nav.top) return;
    this.nav.push(closedSettingsScreen(this));
  }

  /** Brings the window to the front, opening it again when it was closed. */
  present(): void {
    this.run(this.call("presentWindow", {}));
  }

  /** Whether a restore has the window to itself, with setup's pages over it when it needs them. */
  get restoring(): boolean {
    return this.#takeover !== undefined && restores(this.#takeover);
  }

  /** Whether the restore behind the sign-in can still be left for later. */
  get canPostponeRestore(): boolean {
    return this.#takeover !== undefined && postponable(this.#takeover);
  }

  /** Back from the sign-in to the restore page that asked for it. */
  postponeRestore(): void {
    if (this.#takeover && this.canPostponeRestore) this.handBack(this.#takeover);
  }

  /** Shows one page alone while the library behind it is replaced or removed. */
  takeOver(screen: Screen): void {
    if (this.#takeover === screen) return;
    this.nav.detach(screen);
    this.#takeover?.dispose();
    this.#takeover = screen;
    this.runtime.invalidate();
  }

  /** Puts a page that was shown alone back in front of the others, with all it holds. */
  handBack(screen: Screen): void {
    if (this.#takeover !== screen) return;
    this.#takeover = undefined;
    this.nav.push(screen);
  }

  release(screen: Screen): void {
    if (this.#takeover !== screen) {
      this.nav.leave(screen);
      return;
    }
    this.#takeover = undefined;
    screen.dispose();
    this.runtime.invalidate();
  }

  render(): UiNode {
    const open = this.#library !== undefined && !this.#takeover;
    return ui.window(
      {
        title: "Omnesis",
        layout: open ? "library" : "setup",
        // A sign-in is finished in the browser, which brings the window back.
        keepsWorking: !open && (this.session.busy || this.session.account !== undefined),
        sidebar: open && sidebar(this),
        overlays: [
          this.#showsTray && this.#tray?.render(),
          (open || this.nav.top !== undefined) && !this.#takeover && this.#question(),
          ...this.nav.overlays(),
        ],
      },
      ui.pageStack(
        { key: open ? "library" : "setup", onBack: () => this.nav.back() },
        open
          ? withNews(withBanner(this.nav.pages(), strips(this)), cornerCard(this))
          : this.#closedPages(),
      ),
    );
  }

  /** Setup, or the page that took over with setup's sign-in and questions over it. */
  #closedPages(): Children {
    if (!this.#takeover) {
      return [
        this.#setup?.render(),
        ...withBanner(this.nav.pages(), [failureStrip(this, "page-failure")]),
      ];
    }
    const { state, account, interaction, setup } = this.session;
    const asks = account || interaction || setup || state?.phase === "accountRequired";
    return [{ ...this.#takeover.render(), key: "takeover" }, asks && this.#asking().render()];
  }

  #asking(): Screen {
    if (this.#setup) return this.#setup;
    this.#setup = setupScreen(this);
    this.#setup.subscribe(this.runtime.invalidate);
    return this.#setup;
  }

  /** A question from an operation that runs while the library stays open. */
  #question(): UiNode | undefined {
    const { interaction } = this.session;
    return (
      interaction &&
      ui.dialog(
        {
          key: `question-${interaction.id}`,
          name: "runtime-prompt",
          title: interactionTitle(interaction),
          size: "small",
          onClose: () => this.session.refuse(interaction),
        },
        interactionContent(this.session, interaction, "end"),
      )
    );
  }

  /** Setup and the library replace each other as the library opens and closes. */
  #follow(): void {
    const library = this.session.library;
    if (library === this.#library && (library || this.#setup)) return;
    const previous = this.#library;
    if (previous) this.#left = this.#standing(previous);
    // Pages still reach their own library while they close.
    if (previous && !library) this.nav.close();
    this.#library = library;
    this.#tray?.libraryChanged();
    if (library) {
      this.#setup?.dispose();
      this.#setup = undefined;
      if (this.#held) this.#takeHeld(this.#held);
      else this.#return(library);
      return;
    }
    // Set up again after a removal, the same library decides it anew.
    this.#installation = undefined;
    this.#asking();
  }

  #opensByDefault(): void {
    const installation = this.session.state?.installationId;
    if (!this.#library || !installation || installation === this.#installation) return;
    this.#installation = installation;
    // Settings says whether it is on, and the next start tries again when the system refused.
    openAtLoginByDefault(this, installation).catch(this.#record);
  }

  #standing({ conversations: { unsent, open } }: Library): Left {
    return { unsent, place: this.nav.place, conversation: open };
  }

  /** Opens the application again, where the owner is and with what they are writing. */
  async #relaunch(): Promise<void> {
    const path = this.#handoverPath;
    const owner = this.session.unsent?.owner;
    const left = this.#library ? this.#standing(this.#library) : this.#left;
    if (path === undefined || owner === undefined || !left) return this.call("relaunch", {});
    const { unsent, place, conversation } = left;
    const { drafts, held, note } = unsent;
    leaveHandover(path, {
      owner,
      drafts: Object.fromEntries(drafts),
      held,
      note,
      place,
      conversation,
    });
    try {
      await this.call("relaunch", {});
    } catch (error) {
      // The application closes before it answers when it does as asked.
      if (error instanceof ApplicationClosedError) return;
      dropHandover(path);
      throw error;
    }
  }

  #takeOver(): void {
    const taken = this.#handoverPath === undefined ? undefined : takeHandover(this.#handoverPath);
    if (!taken) return;
    const unsent = new Unsent();
    for (const [id, text] of Object.entries(taken.drafts)) unsent.drafts.set(id, text);
    unsent.held = taken.held;
    unsent.note = taken.note;
    this.session.resume(taken.owner, unsent);
    this.#left = { unsent, place: taken.place, conversation: taken.conversation };
  }

  /** A new connection starts every page again, in the place the owner was in. */
  #return(library: Library): void {
    const left = this.#left?.unsent === library.conversations.unsent ? this.#left : undefined;
    if (left?.place === "ask" && left.conversation !== undefined) {
      showConversation(this, left.conversation);
    } else this.nav.show(left?.place ?? "ask");
  }

  #ask(text: string): void {
    const question = text.trim();
    if (!question) return this.show("ask");
    if (this.#library) askQuestion(this, question);
    else this.#hold(question);
    this.present();
  }

  #hold(question: string): void {
    clearTimeout(this.#held?.expiry);
    const expiry = setTimeout(() => {
      this.#sendsHeld = false;
      this.runtime.invalidate();
    }, HELD_QUESTION_MS);
    this.#held = { question, expiry };
    this.#sendsHeld = true;
    this.runtime.invalidate();
  }

  #takeHeld({ question, expiry }: HeldQuestion): void {
    clearTimeout(expiry);
    if (this.#sendsHeld) askQuestion(this, question);
    else draftQuestion(this, question);
    this.#held = undefined;
    this.#sendsHeld = false;
  }

  /** Reads everything in view again, as the timers do by themselves in a while. */
  #refresh(): void {
    if (!this.#library) return;
    this.#refreshedAt = Date.now();
    const { conversations, health, approvals } = this.#library;
    for (const part of [this.#library, conversations, health, approvals]) void part.refresh();
    this.nav.top?.shown();
  }

  #command(command: string): void {
    switch (command) {
      case "newConversation":
        return this.show("ask");
      case "find":
        return this.show("search");
      case "tellOmnesis":
        return this.show("notes");
      case "settings":
        return this.show("settings");
      case "refresh":
        return this.#refresh();
      case "back":
        return this.nav.back();
      case "quit":
        return this.run(this.call("quit", {}));
    }
  }
}
