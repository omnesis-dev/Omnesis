// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { deletionBlocked, type Access, type Connection, type Level } from "./access.js";
import { agentIcon } from "./agents.js";
import { waitingGroup } from "./approvals-page.js";
import { AssistantPickerScreen } from "./connect-page.js";
import {
  askConnectionName,
  askDisconnect,
  ConnectionScreen,
  connectionLine,
  connectionStatus,
} from "./connection-page.js";
import { editLevel } from "./level-page.js";
import { AccessMoved, deleteLevel, levelNameProblem, levelUsage, saveLevel } from "./levels.js";
import { LiveAccess } from "./live-access.js";
import { askName } from "./name-dialog.js";
import { PoliciesScreen } from "./policies-page.js";
import { openPolicy } from "./policy-page.js";
import { OwnerMessage, Trouble } from "./shared.js";
import { policyName, reviewingPolicy, termFacts } from "./terms.js";
import { WatchesScreen } from "./watches-page.js";
import type { App } from "../../app/app.js";

/** Every access level with the assistants on it, and the way to connect another. */
export class AssistantsScreen extends Screen {
  readonly #access: LiveAccess;
  readonly #trouble = this.adopt(new Trouble("assistants-failure"));
  /** The level or connection a change is being made to. */
  #working: string | undefined;

  constructor(private readonly app: App) {
    super();
    this.#access = this.adopt(new LiveAccess(app));
    this.own(app.library.approvals.subscribe(() => this.changed()));
  }

  override shown(): void {
    if (this.#access.value) void this.#access.load();
  }

  /** Runs a change to one row, which alone shows that it is under way. */
  async #change(id: string, work: () => Promise<unknown>, fallback: string): Promise<void> {
    this.#trouble.clear();
    try {
      await work();
    } catch (error) {
      const moved = error instanceof AccessMoved;
      this.#trouble.show(
        moved ? new OwnerMessage("This changed on another device. Look at it again.") : error,
        fallback,
      );
    } finally {
      if (this.#working === id) this.#working = undefined;
      if (!this.disposed) {
        this.changed();
        void this.#access.load();
      }
    }
  }

  #start(id: string): void {
    this.#working = id;
    this.changed();
  }

  #renameLevel(level: Level): void {
    askName(this.app, {
      name: "level-rename",
      title: `Rename “${level.name}”`,
      value: level.name,
      action: "Rename",
      fallback: "This access level could not be renamed. Try again.",
      problem: (name) => levelNameProblem(name, this.#access.value?.levels ?? [], level.id),
      save: async (name) => {
        try {
          await saveLevel(this.app.library, level, { name });
        } catch (error) {
          if (!(error instanceof AccessMoved)) throw error;
          throw new OwnerMessage(
            "This access level changed on another device. Close this and try again.",
          );
        } finally {
          await this.#access.load();
        }
      },
    });
  }

  async #deleteLevel(level: Level): Promise<void> {
    const agreed = await this.app.nav.confirm({
      name: "level-delete-confirm",
      title: `Delete the access level “${level.name}”?`,
      message: "Nothing uses it. This can’t be undone.",
      action: "Delete Access Level",
      destructive: true,
    });
    if (!agreed) return;
    this.#start(level.id);
    await this.#change(
      level.id,
      () => deleteLevel(this.app.library, level.id),
      "This access level could not be deleted. Try again.",
    );
  }

  render(): UiNode {
    const { app } = this;
    const access = this.#access.value;
    const open = (screen: () => Screen) => () => app.nav.push(screen());
    return ui.page(
      {
        name: "assistants",
        title: "Assistants",
        width: "wide",
        actions: [
          ui.button({
            name: "assistant-policies",
            title: "Privacy Policies",
            symbol: "privacy",
            onActivate: open(() => new PoliciesScreen(app)),
          }),
          app.library.approvals.features.watches &&
            ui.button({
              name: "assistant-watches",
              title: "Watches",
              symbol: "watch",
              onActivate: open(() => new WatchesScreen(app)),
            }),
          ui.button({
            name: "assistant-connect",
            title: "Connect an Assistant…",
            symbol: "add",
            style: "suggested",
            onActivate: open(() => new AssistantPickerScreen(app)),
          }),
        ],
      },
      this.#trouble.render(),
      waitingGroup(app, "assistants"),
      access
        ? this.#levels(access)
        : (this.#access.problem() ?? ui.skeleton({ shape: "rows", count: 4 })),
    );
  }

  #levels(access: Access): Children {
    const known = new Set(access.levels.map(({ id }) => id));
    const others = access.connections.filter(({ levelId }) => !known.has(levelId ?? ""));
    return [
      ui.group(
        {
          name: "access-levels",
          title: "Access levels",
          actions: ui.button({
            name: "access-level-create",
            title: "New Access Level…",
            symbol: "add",
            onActivate: () => editLevel(this.app),
          }),
        },
        ui.text({
          text: "Each level sets the permissions for all connections listed under it.",
          tone: "secondary",
        }),
        access.connections.length === 0 &&
          ui.text({
            name: "assistants-none",
            text: "No assistants connected yet. Connect one, such as ChatGPT or Claude, and choose what it may use from your library.",
            tone: "secondary",
          }),
      ),
      access.levels.map((level) => this.#level(access, level)),
      others.length > 0 &&
        ui.group(
          { name: "assistants-others", title: "Other connections" },
          others.map((connection) => this.#connection(access, connection)),
        ),
    ];
  }

  #level(access: Access, level: Level): UiNode {
    const connections = access.connections.filter(({ levelId }) => levelId === level.id);
    const blocked = deletionBlocked(level, access.connections);
    const policy = reviewingPolicy(level.rules);
    const busy = this.#working === level.id;
    return ui.card(
      { key: level.id, padded: true },
      ui.row({
        name: `level-${level.id}`,
        title: level.name,
        subtitle: levelUsage(this.app, level),
        busy,
        trailing: [
          ui.button({
            name: `access-level-${level.id}`,
            title: "Edit Level…",
            disabled: busy,
            onActivate: () => editLevel(this.app, level.id),
          }),
          ui.menuButton({
            name: `level-menu-${level.id}`,
            title: `Actions for ${level.name}`,
            symbol: "more",
            iconOnly: true,
            style: "flat",
            disabled: busy,
            items: [
              ...(policy === undefined
                ? []
                : [
                    {
                      id: "policy",
                      title: `Read “${policyName(access, policy)}”`,
                      symbol: "privacy" as const,
                    },
                  ]),
              { id: "rename", title: "Rename…", symbol: "edit" },
              {
                id: "delete",
                title: blocked ? `Delete: ${blocked}` : "Delete…",
                symbol: "delete",
                destructive: true,
                disabled: blocked !== undefined,
              },
            ],
            onChoose: (choice) => {
              if (choice === "policy") openPolicy(this.app, policy!);
              else if (choice === "rename") this.#renameLevel(level);
              else void this.#deleteLevel(level);
            },
          }),
        ],
      }),
      ui.divider({}),
      termFacts(access, level.rules, `level-terms-${level.id}`),
      connections.length + level.devices.length > 0 && ui.divider({}),
      connections.map((connection) => this.#connection(access, connection)),
      level.devices.map((device) =>
        ui.row({
          name: `integration-${device.id}`,
          title: device.name,
          subtitle: "Integration",
          icon: agentIcon(this.app, device.name),
        }),
      ),
    );
  }

  #connection(access: Access, connection: Connection): UiNode {
    const { app } = this;
    return ui.row({
      name: `connection-${connection.id}`,
      title: connection.name,
      subtitle: connectionLine(app, connection),
      icon: agentIcon(app, connection.app),
      status: connectionStatus(connection),
      busy: this.#working === connection.id,
      onActivate: () => app.nav.push(new ConnectionScreen(app, connection.id)),
      menu: [
        { id: "rename", title: "Rename…", symbol: "edit" },
        { id: "copy", title: "Copy Connection ID", symbol: "copy" },
        {
          id: "disconnect",
          title: "Disconnect…",
          symbol: "disconnect",
          destructive: true,
          sectionStart: true,
        },
      ],
      onMenu: (choice) => {
        if (choice === "copy") {
          app.run(app.call("copyText", { text: connection.id }));
          return;
        }
        if (choice === "rename") {
          askConnectionName(app, connection, () => void this.#access.load());
          return;
        }
        void this.#change(
          connection.id,
          () => askDisconnect(app, access, connection, () => this.#start(connection.id)),
          "This assistant could not be disconnected. Try again.",
        );
      },
    });
  }
}
