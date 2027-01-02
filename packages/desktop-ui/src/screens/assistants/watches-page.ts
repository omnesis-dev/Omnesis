// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { sourceIdentity } from "../../library/catalog.js";
import { withPasskey } from "../../library/step-up.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { DocumentPictures, TIMELINE_PICTURE } from "../../library/document-pictures.js";
import { openDocument } from "../links.js";
import { passkeyPrompt } from "../passkey.js";
import { itemTitle } from "../library/item-title.js";
import { iconOf } from "./agents.js";
import { openRequest, waitingGroup } from "./approvals-page.js";
import { Loaded, plural, quoted, Trouble } from "./shared.js";
import { WatchDestinationScreen } from "./watch-destination.js";
import { describeInstructions, instructionsState } from "./watch-request.js";
import {
  firingStatus,
  driftSentences,
  isDrifted,
  isStopped,
  keeperOf,
  offersPause,
  readFirings,
  readHook,
  readWatch,
  readWatches,
  routeText,
  watchPath,
  watchStatus,
  watchTitle,
  type WatchDetail,
  type WatchHook,
  type WatchItem,
} from "./watches.js";
import type { App } from "../../app/app.js";
import type { Icon } from "../../protocol/shapes.js";

const REFRESH_MS = 15_000;
const PAGE = 25;
const MOST = 200;

/** What any reading of a watch says; the pages show it until they have read the rest. */
type AnyWatch = Pick<WatchItem | WatchDetail, "id" | "name" | "status"> &
  Partial<WatchItem | WatchDetail>;

const iconFor = (app: App, watch: AnyWatch): Icon => {
  const keeper = keeperOf(watch);
  return keeper ? iconOf(app, keeper) : { symbol: "notification" };
};

const setPaused = (app: App, { id }: AnyWatch, paused: boolean): Promise<void> =>
  app.library.api.send("POST", `${watchPath(id)}/${paused ? "pause" : "resume"}`, { body: {} });

/** Asks first, and resolves to whether the watch is gone. */
async function removeWatch(app: App, watch: AnyWatch): Promise<boolean> {
  const agreed = await app.nav.confirm({
    name: "watch-remove-confirm",
    title: `Remove “${watchTitle(watch)}”?`,
    message:
      "It stops watching, and any app it worked for can no longer ask about what it found. The matches it recorded are deleted; what was already shared stays on record. This can’t be undone.",
    action: "Remove Watch",
    destructive: true,
  });
  if (!agreed) return false;
  await app.library.api.send("DELETE", watchPath(watch.id));
  return true;
}

/** Everything assistants keep an eye on in the library. */
export class WatchesScreen extends Screen {
  readonly #watches: Loaded<WatchItem[]>;
  readonly #trouble = this.adopt(new Trouble("watches-change-failure"));
  #working: string | undefined;

  constructor(private readonly app: App) {
    super();
    const { library } = app;
    this.#watches = this.adopt(
      new Loaded("watches-failure", "Your watches could not be loaded.", () =>
        readWatches(library),
      ),
    );
    this.every(REFRESH_MS, async () => void (await this.#watches.load()));
    this.own(library.approvals.subscribe(() => this.changed()));
  }

  override shown(): void {
    if (this.#watches.value) void this.#watches.load();
  }

  async #choose(choice: string, watch: WatchItem): Promise<void> {
    if (this.#working !== undefined) return;
    const removing = choice === "remove";
    this.#trouble.clear();
    this.#working = watch.id;
    this.changed();
    try {
      if (removing) await removeWatch(this.app, watch);
      else await setPaused(this.app, watch, choice === "pause");
    } catch (error) {
      this.#trouble.show(
        error,
        removing ? "This watch could not be removed." : "This watch could not be changed.",
      );
    } finally {
      await this.#watches.load();
      this.#working = undefined;
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const { app } = this;
    const watches = this.#watches.value;
    return ui.page(
      {
        name: "watches",
        title: "Watches",
        subtitle: "What your assistants keep an eye on in your library.",
      },
      this.#trouble.title !== this.#watches.trouble.title && this.#trouble.render(),
      watches && this.#watches.trouble.render(),
      waitingGroup(app, "assistants"),
      watches
        ? this.#list(watches)
        : (this.#watches.problem() ?? ui.skeleton({ shape: "rows", count: 4 })),
    );
  }

  #list(watches: readonly WatchItem[]): Children {
    if (watches.length === 0) {
      return ui.empty({
        name: "watches-none",
        title: "No watches yet",
        message: "Ask an assistant to keep an eye on something, and its watch shows here.",
        symbol: "watch",
      });
    }
    const finished = watches.filter(({ status }) => status === "retired");
    const current = watches.filter(({ status }) => status !== "retired");
    return [
      current.length > 0 && ui.group({ name: "watches-current" }, current.map(this.#row)),
      finished.length > 0 &&
        ui.group({ name: "watches-finished", title: "Finished" }, finished.map(this.#row)),
    ];
  }

  readonly #row = (watch: WatchItem): UiNode => {
    const { app } = this;
    const matches =
      watch.firings === 0 ? "No matches yet" : plural(app, watch.firings, "match", "matches");
    const keeper = keeperOf(watch)?.displayName;
    const request =
      watch.request && watch.request !== watchTitle(watch) ? watch.request : undefined;
    return ui.row({
      name: `watch-${watch.id}`,
      title: watchTitle(watch),
      subtitle: [request, [keeper, matches].filter(Boolean).join(" · ")].filter(Boolean).join("\n"),
      maxLines: 3,
      icon: iconFor(app, watch),
      status: watchStatus(app, watch),
      busy: this.#working === watch.id,
      onActivate: () => app.nav.push(new WatchScreen(app, watch)),
      menu: [
        ...(!offersPause(app, watch)
          ? []
          : watch.status === "active"
            ? [{ id: "pause", title: "Pause", symbol: "pause" as const }]
            : [{ id: "resume", title: "Resume", symbol: "play" as const }]),
        {
          id: "remove",
          title: "Remove…",
          symbol: "delete" as const,
          destructive: true,
          sectionStart: true,
        },
      ],
      onMenu: (choice) => void this.#choose(choice, watch),
    });
  };
}

/** Opens a watch that another page only names; the page reads the rest. */
export const openWatch = (app: App, id: string, name = "Watch"): void =>
  app.nav.push(new WatchScreen(app, { id, name, status: "unread" }));

/** One watch: what it looks for, what it caught, and where its matches go. */
export class WatchScreen extends Screen {
  readonly #watch: Loaded<WatchDetail>;
  readonly #firings;
  readonly #pictures: DocumentPictures;
  readonly #instructions;
  readonly #trouble = this.adopt(new Trouble("watch-change-problem"));
  #limit = PAGE;
  #working: string | undefined;
  #notice: string | undefined;

  constructor(
    private readonly app: App,
    /** The watch as the list showed it, until its page has been read. */
    private readonly from: AnyWatch,
  ) {
    super();
    const { library } = app;
    const { id } = from;
    this.#watch = this.adopt(
      new Loaded("watch-failure", "This watch could not be loaded. It may have been removed.", () =>
        readWatch(library, id),
      ),
    );
    this.#pictures = this.adopt(new DocumentPictures(app));
    this.#firings = this.adopt(
      new Loaded("watch-matches-failure", "Its matches could not be loaded.", async () => {
        const firings = await readFirings(library, id, this.#limit);
        await this.#pictures.load(firings.flatMap((each) => each.documents.map((item) => item.id)));
        return firings;
      }),
    );
    this.#instructions = this.adopt(
      new Loaded("watch-instructions-failure", "Its instructions could not be loaded.", () =>
        library.api.json("GET", `${watchPath(id)}/instructions`, instructionsState),
      ),
    );
    this.every(REFRESH_MS, () => this.#read());
    // What the library offers here is read with what waits for its owner.
    this.own(library.approvals.subscribe(() => this.changed()));
  }

  override shown(): void {
    if (this.#watch.value) void this.#read();
  }

  async #read(): Promise<void> {
    await Promise.all([this.#watch.load(), this.#firings.load()]);
    // Only an assistant's watch has instructions.
    if (this.#keeper) await this.#instructions.load();
  }

  get #current(): AnyWatch {
    return this.#watch.value ?? this.from;
  }

  get #keeper(): string | undefined {
    return keeperOf(this.#current)?.displayName;
  }

  async #change(what: string, work: () => Promise<unknown>, fallback: string): Promise<void> {
    if (this.#working !== undefined) return;
    this.#working = what;
    this.#notice = undefined;
    this.#trouble.clear();
    this.changed();
    try {
      await work();
    } catch (error) {
      if (!this.disposed) this.#trouble.show(error, fallback);
    } finally {
      // What waits on this watch may just have been answered.
      if (!this.disposed) void this.app.library.approvals.refresh(["watches"]);
      if (!this.disposed) await this.#watch.load();
      this.#working = undefined;
      if (!this.disposed) this.changed();
    }
  }

  async #destination(detail: WatchDetail): Promise<void> {
    const { app } = this;
    await this.#change(
      "destination",
      async () => {
        const { hook, askConnections } = await readHook(app.library, detail.id);
        app.nav.present(
          new WatchDestinationScreen(app, {
            watchId: detail.id,
            hook: hook ?? undefined,
            grantId: detail.delivery?.grantId ?? "",
            keeper: this.#keeper ?? "the assistant that asked",
            connections: askConnections,
            saved: () => void this.#watch.load(),
          }),
        );
      },
      "Where its matches go could not be loaded.",
    );
  }

  #declineTask(detail: WatchDetail, hook: WatchHook): void {
    void this.#change(
      "decline-task",
      () =>
        // Names the task that was shown, so one confirmed meanwhile stays.
        this.app.library.api.send(
          "DELETE",
          `${watchPath(detail.id)}/hook?awaitingHookId=${encodeURIComponent(hook.id)}`,
        ),
      "This task could not be removed.",
    );
  }

  #confirmTask(detail: WatchDetail, shown: WatchHook): void {
    const { app } = this;
    const { api } = app.library;
    void this.#change(
      "confirm-hook",
      async () => {
        const { hook, askConnections } = await readHook(app.library, detail.id);
        if (hook?.id !== shown.id || hook.triggerId !== shown.triggerId || !hook.awaitingOwner) {
          this.#notice = "This task changed or was already decided. Look at it again.";
          return;
        }
        const ask = hook.askGrantId ?? detail.delivery?.grantId;
        const asks = askConnections.some(({ grantId }) => grantId === ask);
        const change = {
          method: "POST",
          path: `${watchPath(detail.id)}/hook/confirm`,
          body: asks ? { askGrantId: ask } : {},
        };
        await withPasskey(api, change, passkeyPrompt(app), (headers) =>
          api.send(change.method, change.path, { body: change.body, headers }),
        );
      },
      "This task could not be confirmed.",
    );
  }

  render(): UiNode {
    const { app } = this;
    const watch = this.#current;
    const loaded = this.#watch.value;
    const paused = watch.status !== "active";
    return ui.page(
      {
        name: "watch",
        title: watchTitle(watch),
        subtitle: this.#keeper ? `Kept by ${this.#keeper}` : "Keeps an eye out for you",
        icon: iconFor(app, watch),
        // One that cannot be opened may be gone, so there is nothing to change.
        actions: (loaded || this.#watch.waiting) && [
          offersPause(app, watch) &&
            ui.button({
              name: "watch-pause",
              title: paused ? "Resume" : "Pause",
              symbol: paused ? "play" : "pause",
              busy: this.#working === "pause",
              onActivate: () =>
                void this.#change(
                  "pause",
                  () => setPaused(app, watch, !paused),
                  "This watch could not be changed.",
                ),
            }),
          ui.button({
            name: "watch-remove",
            title: "Remove…",
            symbol: "delete",
            busy: this.#working === "remove",
            onActivate: () =>
              void this.#change(
                "remove",
                async () => {
                  if (await removeWatch(app, watch)) app.nav.leave(this);
                },
                "This watch could not be removed.",
              ),
          }),
        ],
      },
      this.#trouble.title !== this.#watch.trouble.title && this.#trouble.render(),
      this.#watch.problem(),
      this.#notice !== undefined &&
        ui.statusCard({ name: "watch-notice", kind: "attention", title: this.#notice }),
      this.#state(watch),
      loaded
        ? this.#about(loaded)
        : this.#watch.waiting && ui.skeleton({ shape: "text", count: 2 }),
      this.#matches(),
    );
  }

  #state(watch: AnyWatch): Children {
    const { app } = this;
    const waiting = app.library.approvals.of("watchChange");
    const change = waiting.find(({ request }) => request.watchId === watch.id);
    const detail = this.#watch.value;
    const needsOk = isDrifted(app, watch) && detail?.drift?.validates === true;
    // Until its detail is read, a drifted watch may need only an OK.
    const broken = isStopped(app, watch) && !needsOk && (!isDrifted(app, watch) || !!detail);
    return [
      change &&
        ui.statusCard({
          name: "watch-change-waiting",
          kind: "attention",
          title: "Its assistant asked to change what it does when it fires",
          actions: ui.button({
            name: "watch-change-review",
            title: "Review",
            style: "suggested",
            onActivate: () => openRequest(app, change),
          }),
        }),
      needsOk &&
        ui.statusCard({
          name: "watch-drifted",
          kind: "attention",
          title: "Omnesis was updated and this watch needs your OK to continue",
          message: driftSentences(detail).join(" ") || undefined,
          actions: ui.button({
            name: "watch-drift-resume",
            title: "Resume",
            style: "suggested",
            busy: this.#working === "restamp",
            onActivate: () =>
              void this.#change(
                "restamp",
                () => app.library.api.send("POST", `${watchPath(watch.id)}/restamp`, { body: {} }),
                "This watch could not be resumed.",
              ),
          }),
        }),
      broken &&
        ui.statusCard({
          name: "watch-stopped",
          kind: "failed",
          title: "Omnesis stopped this watch because it can no longer read what it needs",
          message: "Ask its assistant to make it again, or repair it on your library’s web page.",
          actions: this.#webPage("watch-repair"),
        }),
    ];
  }

  #webPage(name: string): UiNode {
    const { app } = this;
    const path = `/portal/watches/${encodeURIComponent(this.from.id)}`;
    return ui.button({
      name,
      title: "Open the Web Page",
      symbol: "external",
      onActivate: () => app.run(app.call("openUrl", { url: app.library.api.webPage(path) })),
    });
  }

  #about(watch: WatchDetail): Children {
    const { app } = this;
    const { features } = app.library.approvals;
    const keeper = this.#keeper;
    const { request, disclosure, delivery } = watch;
    const readAs = disclosure?.condition || disclosure?.interpretation;
    const instructions = this.#instructions.value;
    const says = instructions ? describeInstructions(instructions) : disclosure?.instruction;
    const hook = delivery?.hook ?? undefined;
    return [
      ui.group(
        { title: "What it looks for" },
        request && quoted("watch-request", request),
        readAs &&
          readAs !== request &&
          ui.row({ name: "watch-read-as", title: "Omnesis reads it as", subtitle: readAs }),
      ),
      keeper &&
        ui.group(
          { title: `What ${keeper} does with a match` },
          says
            ? quoted("watch-instructions", says)
            : (this.#instructions.problem() ??
                (this.#instructions.waiting
                  ? ui.skeleton({ shape: "text", count: 1 })
                  : ui.text({ text: "No instructions.", tone: "secondary" }))),
        ),
      delivery
        ? ui.group(
            {
              name: "watch-delivery",
              title: "Where its matches go",
              // A library that takes this only on its web page does not offer it here.
              actions:
                features.has("ownerActions") &&
                ui.button({
                  name: "watch-destination-change",
                  title: "Change…",
                  busy: this.#working === "destination",
                  onActivate: () => void this.#destination(watch),
                }),
            },
            ui.text({
              name: "watch-route",
              text: routeText(delivery.route, keeper ?? "the assistant"),
            }),
            hook && this.#hook(watch, hook),
          )
        : !keeper &&
          ui.group(
            { title: "When it finds something" },
            ui.switchRow({
              name: "watch-notify",
              title: "Notify me",
              value: watch.reaction === "omnesis-notify",
              busy: this.#working === "notify",
              onChange: (notify) => {
                // The switch answers at once; the library's answer replaces it.
                this.#watch.set({ ...watch, reaction: notify ? "omnesis-notify" : undefined });
                void this.#change(
                  "notify",
                  () =>
                    app.library.api.send("PUT", `${watchPath(watch.id)}/delivery`, {
                      body: { kind: notify ? "omnesis-notify" : null },
                    }),
                  "This could not be changed.",
                );
              },
            }),
          ),
    ];
  }

  #hook(watch: WatchDetail, hook: WatchHook): UiNode {
    const task = hook.format === "claude_task";
    const name = task ? `Claude task ${hook.triggerId ?? ""}`.trim() : `Webhook at ${hook.host}`;
    if (hook.awaitingOwner) {
      return ui.statusCard({
        name: "watch-task-waiting",
        kind: "attention",
        title: `${name} receives nothing until you confirm it`,
        message: "The assistant asked for each match to start this task.",
        actions: this.app.library.approvals.features.has("watchTaskConfirm")
          ? [
              ui.button({
                name: "watch-task-decline",
                title: "Remove Task",
                busy: this.#working === "decline-task",
                onActivate: () => this.#declineTask(watch, hook),
              }),
              ui.button({
                name: "watch-task-confirm",
                title: "Confirm Task",
                style: "suggested",
                busy: this.#working === "confirm-hook",
                onActivate: () => this.#confirmTask(watch, hook),
              }),
            ]
          : this.#webPage("watch-task-open"),
      });
    }
    return ui.row({
      name: "watch-hook",
      title: name,
      subtitle: hook.lastError
        ? `Last error: ${hook.lastError}`
        : hook.lastDeliveryAt
          ? `Last delivery ${this.app.formats.relative(hook.lastDeliveryAt)}`
          : "Nothing delivered yet",
      icon: { symbol: "send" },
      ...(hook.suspended ? { status: { kind: "failed", label: "Suspended" } } : {}),
    });
  }

  #matches(): Children {
    const { app } = this;
    const firings = this.#firings.value;
    const name = this.#keeper ?? "the assistant";
    return ui.group(
      { name: "watch-matches", title: "Recent matches" },
      !firings
        ? (this.#firings.problem() ?? ui.skeleton({ shape: "rows", count: 2 }))
        : firings.length === 0
          ? ui.text({
              name: "watch-matches-none",
              text: "It has not found anything yet.",
              tone: "secondary",
            })
          : ui.timeline(
              { label: "Recent matches" },
              firings.map((firing) => {
                const at = new Date(firing.noticedAt ?? firing.firedAt).getTime();
                const { documents } = firing;
                const single = documents.length === 1 ? documents[0] : undefined;
                const iconOfItem = (document: (typeof documents)[number]): Icon =>
                  sourceIdentity(app, document.sourceId).icon;
                return ui.timelineItem(
                  {
                    key: `${firing.seq}`,
                    title:
                      documents.length > 1
                        ? plural(app, documents.length, "item")
                        : single
                          ? itemTitle(single.title)
                          : "The condition was met",
                    subtitle: firing.delivery?.error ?? undefined,
                    time: app.formats.time(at),
                    group: app.formats.date(at),
                    icon: single ? iconOfItem(single) : { symbol: "watch" },
                    status: firingStatus(app, firing, name),
                    ...(single ? { onActivate: () => openDocument(app, single.id, single) } : {}),
                  },
                  single &&
                    this.#pictures.draw(single.id, single.title || "Untitled", TIMELINE_PICTURE),
                  documents.length > 1 &&
                    documents.map((document) =>
                      ui.row({
                        key: document.id,
                        title: itemTitle(document.title),
                        icon: this.#pictures.icon(document.id, iconOfItem(document)),
                        onActivate: () => openDocument(app, document.id, document),
                      }),
                    ),
                );
              }),
            ),
      firings &&
        firings.length >= this.#limit &&
        this.#limit < MOST &&
        ui.button({
          name: "watch-matches-more",
          title: "Show More",
          busy: this.#firings.busy,
          onActivate: () => {
            this.#limit = Math.min(MOST, this.#limit * 2);
            void this.#firings.load();
          },
        }),
    );
  }
}
