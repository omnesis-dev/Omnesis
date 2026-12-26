// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { AskingAssistant, VisitingAssistant } from "../assistant.js";
import { library } from "../library.js";
import type { Journey } from "../journey.js";
import type { Stage } from "../stage.js";

const STILL_RUNNING = "Omnesis is still running";
const WAITS_FOR_ANSWER = "An assistant is waiting for your approval to receive an answer.";
const WAITS_TO_CONNECT = "An assistant is asking to connect to your library.";
const CALENDAR = "apple-calendar:john.smith@icloud.example";

interface Source {
  readonly id: string;
  readonly enabled: boolean;
  readonly lastSyncedAt?: string | null;
}
/** The application reads the health of the sources again every half minute. */
const HEALTH_MS = 60_000;

/** Syncs again what did not come through while the library started, which takes "Sync Now" away. */
async function repairSources(): Promise<void> {
  const { items } = await library.get<{ items: { sourceId: string; state: string }[] }>(
    "/admin/sync/status",
  );
  const sourceIds = items.filter(({ state }) => state === "error").map(({ sourceId }) => sourceId);
  if (sourceIds.length > 0) await library.send("POST", "/admin/sync-now", { sourceIds });
}

const sources = async (): Promise<Source[]> =>
  (await library.get<{ items: Source[] }>("/admin/sources")).items;

/** Waits until the icon's menu has an entry with this title, and gives the title in full. */
const offered = (stage: Stage, title: string | RegExp): Promise<string> =>
  stage.until(
    `The tray does not offer "${title}".`,
    async () =>
      (await stage.desk.tray())?.menu.find(
        (entry) =>
          entry.enabled &&
          (typeof title === "string" ? entry.title === title : title.test(entry.title)),
      )?.title,
    HEALTH_MS,
  );

/** What happens around the window: the tray, the notifications and the launcher. */
export const desktopJourneys: readonly Journey[] = [
  {
    id: "window-closed",
    title: "Close the window, come back from the notification and the tray, and go on writing",
    areas: ["shell/window", "shell/tray", "notifications"],
    starts: "library",
    outside: true,
    async run(stage) {
      const question = "When does the budget review";
      await stage.click("sidebar-place-ask");
      await stage.fill("chat-input", question);
      const isAsWritten = async (): Promise<void> => {
        await stage.selected("navItem", "sidebar-place-ask");
        const { props } = await stage.see("chat-input");
        if (String(props?.["value"]).trimEnd() !== question)
          throw new Error(`The question became "${String(props?.["value"])}".`);
      };
      await stage.close();
      await stage.noticed(STILL_RUNNING);
      await stage.picture("closed");
      const [notice] = await stage.desk.notices();
      if (!notice?.body.includes("system tray"))
        throw new Error("The notice does not say where the application went.");
      await stage.desk.open(STILL_RUNNING);
      await stage.returned();
      await isAsWritten();
      await stage.picture("returned");
      // The owner is told once. The icon brings the window back as well.
      await stage.close();
      await stage.desk.activate();
      await stage.returned();
      await isAsWritten();
      if ((await stage.desk.notices()).length > 0) throw new Error("The owner was told again.");
    },
  },
  {
    id: "tray-menu",
    title: "Go to a page, sync, and pause and resume collecting from the tray",
    areas: ["shell/tray"],
    starts: "library",
    outside: true,
    async run(stage) {
      await stage.see("sidebar-place-search");
      await stage.until(
        "The icon and its menu do not say the same about the library.",
        async () => {
          const icon = await stage.desk.tray();
          const [, label] = /^Omnesis: (.+)$/u.exec(icon?.tooltip ?? "") ?? [];
          return icon?.menu.some(({ title }) => title === label) ? true : undefined;
        },
      );
      for (const [title, place] of [
        ["Search Anything…", "search"],
        ["Tell Omnesis…", "notes"],
        ["Settings…", "settings"],
        ["Ask Omnesis…", "ask"],
      ] as const) {
        await stage.close();
        await stage.desk.choose(title);
        await stage.returned();
        await stage.selected("navItem", `sidebar-place-${place}`);
      }
      await stage.picture("place");

      const synced = async (): Promise<string | null | undefined> =>
        (await sources()).find(({ id }) => id === CALENDAR)?.lastSyncedAt;
      await repairSources();
      await offered(stage, "Sync Now");
      const before = await synced();
      await stage.desk.choose("Sync Now");
      await stage.until("The library did not sync.", async () =>
        (await synced()) !== before ? true : undefined,
      );

      const running = (await sources()).filter(({ enabled }) => enabled).length;
      const collecting = (count: number): Promise<true> =>
        stage.until(
          `The library does not collect from ${count} sources.`,
          async () =>
            (await sources()).filter(({ enabled }) => enabled).length === count ? true : undefined,
          HEALTH_MS,
        );
      const pause = /^Pause Collecting on This (?:Computer|PC)$/u;
      await stage.desk.choose(await offered(stage, pause));
      await collecting(0);
      const resume = await offered(stage, /^Resume Collecting on This (?:Computer|PC)$/u);
      await stage.click("sidebar-place-sources");
      await stage.picture("paused");
      await stage.desk.choose(resume);
      await collecting(running);
      await offered(stage, pause);
    },
  },
  {
    id: "tray-quit",
    title: "Quit from the tray",
    areas: ["shell/tray"],
    starts: "library",
    outside: true,
    async run(stage) {
      await stage.see("sidebar-place-search");
      const quit = "Quit (library keeps running)";
      await offered(stage, quit);
      await stage.clean();
      await stage.desk.choose(quit);
      await stage.ended();
      if ((await sources()).length === 0) throw new Error("The library went away as well.");
    },
  },
  {
    id: "launcher-shortcuts",
    title: "Tell Omnesis something, search and start a conversation from the launcher",
    areas: ["notes/quick", "shell/window"],
    starts: "library",
    outside: true,
    async run(stage) {
      await stage.see("sidebar-place-search");
      for (const [shortcut, place, control] of [
        ["tell", "notes", "notes-composer"],
        ["find", "search", "library-search-input"],
        ["new-conversation", "ask", "chat-input"],
      ] as const) {
        await stage.close();
        await stage.shortcut(shortcut);
        await stage.returned();
        await stage.selected("navItem", `sidebar-place-${place}`);
        // The owner goes on writing at once.
        await stage.focused(control);
        await stage.picture(shortcut);
      }
    },
  },
  {
    id: "notification-answer",
    title:
      "Refuse an answer an assistant waits for, from a notification while the window is closed",
    areas: ["notifications", "assistants/approvals"],
    starts: "library",
    outside: true,
    async run(stage) {
      const name = `Planner ${Date.now() % 100_000}`;
      await stage.see("sidebar-place-assistants");
      await stage.close();
      const assistant = await AskingAssistant.asks(name);
      await stage.noticed(WAITS_FOR_ANSWER);
      // It can show on a locked screen, so it names nobody.
      if (JSON.stringify(await stage.desk.notices()).includes(name))
        throw new Error("The notification names who asks.");
      await stage.desk.open(WAITS_FOR_ANSWER);
      await stage.returned();
      await stage.front(`${name} is waiting`);
      await stage.withdrawn(WAITS_FOR_ANSWER);
      await stage.picture("request");
      await stage.click("held-answer-deny");
      await stage.gone("held-answer-deny");
      const { status, received } = await assistant.standing();
      if (status !== "denied" || received) throw new Error(`The refused answer is ${status}.`);
    },
  },
  {
    id: "notification-withdrawn",
    title: "Decide on another device, which takes the notification here away",
    areas: ["notifications"],
    starts: "library",
    outside: true,
    async run(stage) {
      await stage.see("sidebar-place-assistants");
      await stage.close();
      const assistant = await AskingAssistant.asks(`Planner ${Date.now() % 100_000}`);
      await stage.noticed(WAITS_FOR_ANSWER);
      await assistant.refusedElsewhere();
      await stage.withdrawn(WAITS_FOR_ANSWER);
      const visitor = `Visitor ${Date.now() % 100_000}`;
      await VisitingAssistant.asks(visitor);
      await stage.noticed(WAITS_TO_CONNECT);
      await stage.desk.open(WAITS_TO_CONNECT);
      await stage.returned();
      await stage.front(`${visitor} wants to use your library`);
      await stage.click("assistant-deny");
      await stage.gone("assistant-deny");
    },
  },
];
