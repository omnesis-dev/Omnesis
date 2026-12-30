// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { Screen } from "../../app/navigator.js";
import { isAbort, LibraryRefusal } from "../../library/api.js";
import { withPasskey } from "../../library/step-up.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { showSettings } from "../links.js";
import { copyText } from "../copyable.js";
import { numbered } from "../numbered.js";
import { passkeyPrompt } from "../passkey.js";
import { kindIcon, type AgentKind } from "./agents.js";
import { openRequest, waitingGroup } from "./approvals-page.js";
import {
  chatApps,
  developerTools,
  guideFor,
  kindDetail,
  kindTitle,
  pairs,
  type Guide,
  type GuideLink,
} from "./connect-guide.js";
import { findByCode } from "./connection-request.js";
import { ConnectAddress } from "./relay.js";
import { OwnerMessage, Trouble } from "./shared.js";
import type { App } from "../../app/app.js";

/** Which assistant to connect. */
export class AssistantPickerScreen extends Screen {
  constructor(private readonly app: App) {
    super();
  }

  render(): UiNode {
    const { app } = this;
    const choice = (kind: AgentKind) => ({
      name: `connect-assistant-${kind}`,
      title: kindTitle[kind],
      icon: kindIcon(app, kind),
      onActivate: () => app.nav.push(new ConnectScreen(app, kind)),
    });
    return ui.page(
      {
        name: "connect-assistant",
        title: "Connect an assistant",
        subtitle: "It can use nothing from your library until you allow it.",
        width: "wide",
      },
      ui.group(
        { title: "Chat apps" },
        ui.grid(
          { minTileWidth: 150, maxColumns: 4 },
          chatApps.map((kind) => ui.tile({ ...choice(kind), detail: kindDetail[kind] })),
        ),
      ),
      ui.group(
        { title: "Developer tools and other assistants" },
        developerTools.map((kind) => ui.row({ ...choice(kind), subtitle: kindDetail[kind] })),
      ),
    );
  }
}

const pairing = z.looseObject({ pairingCode: z.string().min(1), expiresAt: z.number() });
type Pairing = z.infer<typeof pairing>;

/** The steps for one assistant, and what arrives from it while they are followed. */
export class ConnectScreen extends Screen {
  readonly #address: ConnectAddress;
  readonly #trouble = this.adopt(new Trouble("connect-failure"));
  #code = "";
  #finding = false;
  #pairing: Pairing | undefined;
  #asking = false;
  /** Whether making a code failed, so the owner decides when to try again. */
  #refused = false;
  /** Agents that had joined before this page made its code. */
  #before: ReadonlySet<string> | undefined;

  constructor(
    private readonly app: App,
    private readonly kind: AgentKind,
  ) {
    super();
    const { library } = app;
    this.#address = this.adopt(new ConnectAddress(app));
    this.own(library.approvals.subscribe(() => this.changed()));
    this.own(library.subscribe(() => this.changed()));
    if (!pairs(kind)) return;
    this.own(() => void this.#withdraw());
    this.own(this.#address.subscribe(() => this.#keepCode()));
    this.every(3_000, async () => {
      if (this.#pairing && !this.#joined) await library.refresh();
      this.#keepCode();
    });
  }

  /** The agent that joined with this page's code. */
  get #joined(): string | undefined {
    const before = this.#before;
    return (
      before &&
      this.app.library.devices?.find(
        ({ id, kind, revokedAt }) => kind === "agent" && !revokedAt && !before.has(id),
      )?.name
    );
  }

  /** Makes the code of the command once it can be shown, and another when that one expires. */
  #keepCode(): void {
    const { mcp, library } = this.#address;
    if (mcp === undefined || library === undefined || this.#refused || this.#joined) return;
    if (!this.#pairing) void this.#makeCode();
    else if (this.#pairing.expiresAt <= Date.now()) void this.#makeCode(true);
  }

  /** A code that only replaces an expired one never opens the passkey page by itself. */
  async #makeCode(replaces = false): Promise<void> {
    const { library } = this.app;
    if (this.#asking) return;
    this.#asking = true;
    this.#refused = false;
    this.#trouble.clear();
    this.changed();
    try {
      await this.#withdraw();
      await library.refresh();
      if (!library.devices) throw new OwnerMessage("Your devices could not be checked. Try again.");
      this.#before = new Set(library.devices.map(({ id }) => id));
      const request = { method: "POST", path: "/admin/devices/pair", body: { kind: "agent" } };
      const send = (headers: Readonly<Record<string, string>>): Promise<Pairing> =>
        library.api.json(request.method, request.path, pairing, { body: request.body, headers });
      const made = await (replaces
        ? send({})
        : withPasskey(library.api, request, passkeyPrompt(this.app), send));
      this.#pairing = made;
      // The page closed while the code was made, so nobody can see it.
      if (this.disposed) await this.#withdraw();
    } catch (error) {
      this.#refused = true;
      if (!this.disposed) {
        this.#trouble.show(
          error,
          replaces
            ? "The code in the command has expired. Try again for a new one."
            : "The code for this command could not be made. Try again.",
        );
      }
    } finally {
      this.#asking = false;
      if (!this.disposed) this.changed();
    }
  }

  /** A code nobody can see any more must not let anything in. */
  async #withdraw(): Promise<void> {
    const code = this.#pairing?.pairingCode;
    this.#pairing = undefined;
    if (code === undefined) return;
    try {
      await this.app.library.api.send("DELETE", "/admin/devices/pair", {
        body: { pairingCode: code },
      });
    } catch {
      // It was used or has expired; either way it admits nothing else.
    }
  }

  async #find(): Promise<void> {
    const { app } = this;
    const code = this.#code.trim();
    if (!code || this.#finding) return;
    this.#finding = true;
    this.#trouble.clear();
    this.changed();
    const unknown = "No connection request matches this code. Check the code and try again.";
    try {
      const { request } = await findByCode(app, code);
      if (request.status !== "pending" || request.expiresAt <= Date.now()) {
        throw new OwnerMessage(
          "This request has expired. Start connecting again in your assistant.",
        );
      }
      const { approvals } = app.library;
      await approvals.refresh(["access"]);
      const item = approvals.find(`connection:${request.approvalId}`);
      if (!item) throw new OwnerMessage(unknown);
      if (this.disposed) return;
      this.#code = "";
      openRequest(app, item);
    } catch (error) {
      if (isAbort(error) || this.disposed) return;
      const missing = error instanceof LibraryRefusal && [400, 404].includes(error.status);
      this.#trouble.show(missing ? new OwnerMessage(unknown) : error, unknown);
    } finally {
      this.#finding = false;
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const { app, kind } = this;
    const title = kindTitle[kind];
    return ui.page(
      {
        name: "connect-guide",
        title: kind === "other" ? "Connect another assistant" : `Connect ${title}`,
        icon: kindIcon(app, kind),
        width: "reading",
      },
      this.#trouble.render(),
      this.#steps(title),
    );
  }

  #steps(title: string): Children {
    const { mcp, library } = this.#address;
    if (mcp === undefined || library === undefined) return this.#noAddress();
    if (pairs(this.kind)) return this.#pair(title, mcp, library);
    const name = this.kind === "other" ? "your assistant" : title;
    return [
      ui.group(
        { name: "connect-add", title: `Add Omnesis to ${name}` },
        this.#guide(guideFor(this.kind, { mcp, library }), mcp),
      ),
      ui.group(
        {
          name: "connect-confirm",
          title: "Confirm it’s you",
        },
        ui.text({
          text: "When the sign-in shows a short code, enter it here. Only enter a code for a connection you started.",
          tone: "secondary",
        }),
        ui.textRow({
          name: "assistant-comparison-code",
          label: "Code",
          placeholder: "ABCD-1234",
          value: this.#code,
          disabled: this.#finding,
          onChange: (value) => {
            this.#code = value;
            this.changed();
          },
          onSubmit: (value) => {
            this.#code = value;
            void this.#find();
          },
          trailing: ui.button({
            name: "assistant-find-request",
            title: "Continue",
            busy: this.#finding,
            disabled: this.#code.trim() === "",
            onActivate: () => void this.#find(),
          }),
        }),
      ),
      waitingGroup(this.app, "assistants"),
    ];
  }

  #noAddress(): Children {
    const { failure, waiting, needsAccount } = this.#address;
    if (failure === undefined) return ui.skeleton({ shape: "rows", count: 3 });
    if (waiting) return ui.progress({ name: "connect-address", label: failure });
    return ui.statusCard({
      name: "connect-address",
      kind: "attention",
      title: failure,
      actions:
        needsAccount &&
        ui.button({
          name: "connect-account",
          title: "Open Settings",
          style: "suggested",
          onActivate: () => showSettings(this.app, "connection"),
        }),
    });
  }

  #guide({ steps, help }: Guide, mcp: string, note?: string): UiNode {
    return ui.card(
      { padded: true },
      numbered(
        steps.map(({ text, commands = [], needsAddress, link }) => {
          const toCopy = [
            ...commands.map((command) => ({
              ...command,
              name: `assistant-copy-${command.id}`,
              copyTitle: command.id === "message" ? "Copy Message" : "Copy Command",
            })),
            ...(needsAddress
              ? [
                  {
                    name: "copy-mcp-address",
                    label: "Your library’s address",
                    text: mcp,
                    copyTitle: "Copy Address",
                  },
                ]
              : []),
          ];
          return {
            text,
            fills: toCopy.length > 0,
            content: (toCopy.length > 0 || link) && [
              toCopy.map((item) =>
                ui.code({
                  name: item.name,
                  label: item.label,
                  text: item.text,
                  copyable: true,
                  copyTitle: item.copyTitle,
                  wrap: true,
                  onCopy: () => copyText(this.app, item.text),
                }),
              ),
              link && this.#link(link),
            ],
          };
        }),
      ),
      note && ui.text({ text: note, tone: "secondary" }),
      help && this.#link(help),
    );
  }

  #link({ name, title, url }: GuideLink): UiNode {
    return ui.button({
      name,
      title,
      symbol: "external",
      style: "link",
      onActivate: () => this.app.run(this.app.call("openUrl", { url })),
    });
  }

  #pair(title: string, mcp: string, library: string): Children {
    const joined = this.#joined;
    if (joined !== undefined) {
      return [
        ui.statusCard({
          name: "assistant-connection-status",
          kind: "ready",
          title: `${joined} is connected`,
          message: "Its access level says what it may use from your library.",
        }),
        ui.stack(
          { direction: "horizontal", justify: "end" },
          ui.button({
            name: "connect-done",
            title: "Done",
            style: "suggested",
            onActivate: () => this.app.nav.leave(this),
          }),
        ),
      ];
    }
    const current = this.#pairing;
    if (!current) {
      return ui.group(
        { name: "connect-add", title: `Add Omnesis to ${title}` },
        this.#refused
          ? ui.button({
              name: "connect-make-command",
              title: "Try Again",
              style: "suggested",
              onActivate: () => void this.#makeCode(),
            })
          : ui.skeleton({ shape: "rows", count: 2 }),
      );
    }
    return [
      ui.group(
        {
          name: "connect-add",
          title: `Add Omnesis to ${title}`,
        },
        this.#guide(
          guideFor(this.kind, { mcp, library, code: current.pairingCode }),
          mcp,
          `Keep this page open: the code works until ${this.app.formats.time(current.expiresAt)}, or until you leave it.`,
        ),
      ),
    ];
  }
}
