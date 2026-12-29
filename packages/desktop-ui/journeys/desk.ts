// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { connect } from "node:net";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { Automation } from "./automation.js";
import type { WindowsDesktop } from "./input.js";

const icon = z.object({
  tooltip: z.string(),
  /** Whether it asks for the owner's attention. */
  attention: z.boolean(),
  menu: z.array(z.object({ title: z.string(), enabled: z.boolean() })),
});
const notice = z.object({ title: z.string(), body: z.string() });

export type TrayIcon = z.infer<typeof icon>;
export type Notice = z.infer<typeof notice>;

/** What the desktop shows of the application outside its window. */
export interface Desk {
  /** The application's icon in the tray, with the menu a click of the right button opens. */
  tray(): Promise<TrayIcon | undefined>;
  /** A click on the icon. */
  activate(): Promise<void>;
  /** A click on an entry of the icon's menu. */
  choose(title: string): Promise<void>;
  /** The application's notifications that are still there. */
  notices(): Promise<readonly Notice[]>;
  /** A click on the notification with this title. */
  open(title: string): Promise<void>;
}

const answer = z.object({ value: z.unknown(), error: z.string().optional() });
const shownIcons = z.array(
  z.object({
    icon: z.string(),
    id: z.string(),
    status: z.string(),
    tooltip: z.string(),
    menu: icon.shape.menu,
  }),
);
const shownNotifications = z.array(notice.extend({ notification: z.number() }));

/** The panel of `scripts/desktop/linux/panel.py`, which `session.sh` gives a session of its own. */
export function linuxPanel(socketPath: string): Desk {
  const ask = async (request: object): Promise<unknown> => {
    const socket = connect(socketPath);
    try {
      const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
      socket.write(`${JSON.stringify(request)}\n`);
      const { value, done } = await lines.next();
      if (done) throw new Error("The panel closed.");
      const { value: result, error } = answer.parse(JSON.parse(value));
      if (error !== undefined) throw new Error(`The panel: ${error}`);
      return result;
    } finally {
      socket.destroy();
    }
  };
  const find = async () =>
    shownIcons.parse(await ask({ do: "icons" })).find(({ id }) => id === "dev.omnesis.Omnesis");
  const mine = async () => {
    const found = await find();
    if (!found) throw new Error("The application has no icon in the tray.");
    return found.icon;
  };
  const notifications = async () => shownNotifications.parse(await ask({ do: "notifications" }));
  return {
    async tray() {
      const found = await find();
      // An application takes its icon back by calling it passive.
      if (!found || found.status === "Passive") return undefined;
      const { tooltip, menu, status } = found;
      return { tooltip, menu, attention: status === "NeedsAttention" };
    },
    async activate() {
      await ask({ do: "activate", icon: await mine() });
    },
    async choose(title) {
      await ask({ do: "choose", icon: await mine(), title });
    },
    async notices() {
      return (await notifications()).map(({ title, body }) => ({ title, body }));
    },
    async open(title) {
      const found = (await notifications()).find((shown) => shown.title === title);
      if (!found) throw new Error(`No notification says "${title}".`);
      await ask({ do: "open", notification: found.notification });
    },
  };
}

/**
 * The desktop that Windows shows. A hosted runner folds the icons away and has no notification centre,
 * so the application is told of a click as the taskbar tells it. Its menu is the real one, clicked
 * with the real pointer.
 */
/** What the Windows input script says about a choice it clicked. */
const chosen = z.object({ tries: z.number(), closed: z.boolean() });

/** `note` keeps what the desktop did with each choice, for the journey's folder. */
export function windowsDesk(
  desktop: WindowsDesktop,
  automation: Automation,
  note: (line: string) => void = () => {},
): Desk {
  return {
    async tray() {
      const { nodes } = await automation.snapshot();
      const props = nodes.find(({ kind }) => kind === "tray")?.props;
      if (!props) return undefined;
      const { tooltip, status } = z
        .object({ tooltip: z.string(), status: z.object({ kind: z.string() }) })
        .parse(props);
      return {
        tooltip,
        attention: ["attention", "failed"].includes(status.kind),
        menu: icon.shape.menu.parse(await desktop.ask({ do: "tray-menu" })),
      };
    },
    async activate() {
      await desktop.ask({ do: "tray-activate" });
    },
    async choose(title) {
      const { tries, closed } = chosen.parse(await desktop.ask({ do: "tray-choose", title }));
      note(
        `tray-choose "${title}": clicked on try ${tries}, menu ${closed ? "closed" : "still open"} after the click`,
      );
    },
    notices: () => automation.notices(),
    async open(title) {
      const shown = await automation.notices();
      if (!shown.some((entry) => entry.title === title))
        throw new Error(`No notification says "${title}".`);
      await desktop.ask({ do: "tray-message" });
    },
  };
}
