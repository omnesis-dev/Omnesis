// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Screen } from "../../app/navigator.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { agentIcon } from "./agents.js";
import { editLevel } from "./level-page.js";
import {
  AccessMoved,
  deleteLevel,
  disconnect,
  freeLevelName,
  levelLeftUnused,
  levelNameProblem,
  levelUsage,
  moveConnection,
  renameConnection,
} from "./levels.js";
import { LiveAccess } from "./live-access.js";
import { askName } from "./name-dialog.js";
import { openPolicy } from "./policy-page.js";
import { OwnerMessage, Trouble } from "./shared.js";
import { policyName, reviewingPolicy, termFacts } from "./terms.js";
import type { App } from "../../app/app.js";
import type { Access, Connection, Level, SignIn } from "./access.js";
import type { Status } from "../../protocol/shapes.js";

/** A connection that no assistant ever signed in to has no state to tell. */
export function connectionStatus({ state, everSignedIn }: Connection): Status | undefined {
  switch (state) {
    case "active":
      return everSignedIn ? { kind: "ready", label: "Connected" } : undefined;
    case "pending":
      return { kind: "working", label: "Finishing sign-in" };
    case "signed-out":
      return { kind: "attention", label: "Signed out" };
    case "expired":
      return { kind: "off", label: "Access ended" };
  }
}

export function connectionLine(app: App, connection: Connection): string {
  const from =
    connection.app && connection.app !== connection.name && `Signed in from ${connection.app}`;
  const use = {
    active: connection.lastUsedAt
      ? `Last used ${app.formats.relative(connection.lastUsedAt)}`
      : "Not used yet",
    pending: "Finish signing in from the assistant",
    "signed-out": "Connect it again from the assistant to keep using it",
    expired: "It can no longer use your library",
  }[connection.state];
  // Two connections may have the same name; the start of the id tells them apart.
  return [from, use, connection.id.slice(0, 8)].filter(Boolean).join(" · ");
}

export const askConnectionName = (app: App, connection: Connection, done: () => void): void =>
  askName(app, {
    name: "connection-rename",
    title: `Rename “${connection.name}”`,
    value: connection.name,
    action: "Rename",
    fallback: "This assistant could not be renamed. Try again.",
    save: async (name) => {
      await renameConnection(app.library, connection.id, name);
      done();
    },
  });

/** Asks before a connection ends, and whether the level that nothing else uses goes with it. */
class DisconnectDialog extends Screen {
  #deletes = false;

  constructor(
    private readonly app: App,
    private readonly connection: Connection,
    private readonly unused: Level | undefined,
    private readonly answer: (choice: { readonly deletes: boolean } | undefined) => void,
  ) {
    super();
    this.own(() => answer(undefined));
  }

  render(): UiNode {
    const { app, connection, unused } = this;
    const close = (): void => app.nav.leave(this);
    return ui.dialog(
      {
        name: "assistant-disconnect-dialog",
        title: `Disconnect “${connection.name}”?`,
        size: "small",
        onClose: close,
        actions: [
          ui.button({ name: "assistant-disconnect-cancel", title: "Cancel", onActivate: close }),
          ui.button({
            name: "assistant-disconnect-confirm",
            title: "Disconnect",
            style: "destructive",
            onActivate: () => {
              this.answer({ deletes: this.#deletes });
              close();
            },
          }),
        ],
      },
      ui.text({
        text: "Its sign-in stops working immediately. To use it again, connect it from the assistant.",
      }),
      unused &&
        ui.checkRow({
          name: "assistant-disconnect-level",
          plain: true,
          title: `Also delete the access level “${unused.name}”`,
          subtitle: "Nothing else uses it.",
          value: this.#deletes,
          onChange: (deletes) => {
            this.#deletes = deletes;
            this.changed();
          },
        }),
    );
  }
}

/** Resolves to whether the connection was ended. */
export async function askDisconnect(
  app: App,
  access: Access,
  connection: Connection,
  working: () => void,
): Promise<boolean> {
  const unused = levelLeftUnused(access, connection);
  const choice = await new Promise<{ readonly deletes: boolean } | undefined>((resolve) =>
    app.nav.present(new DisconnectDialog(app, connection, unused, resolve)),
  );
  if (!choice) return false;
  working();
  await disconnect(app.library, connection.id);
  const keptLevel =
    choice.deletes && unused
      ? await deleteLevel(app.library, unused.id).then(
          () => false,
          () => true,
        )
      : false;
  app.run(
    app.call("toast", {
      text: keptLevel
        ? `${connection.name} was disconnected, but its access level could not be deleted.`
        : `${connection.name} was disconnected.`,
    }),
  );
  return true;
}

const signInState = (signIn: SignIn): string | undefined =>
  signIn.status === "pending"
    ? "Finishing sign-in"
    : signIn.expiresAt != null && signIn.expiresAt <= Date.now()
      ? "Signed out"
      : undefined;

/** One connected assistant: the level it is on, and what can be done with this connection alone. */
export class ConnectionScreen extends Screen {
  readonly #access: LiveAccess;
  readonly #trouble = this.adopt(new Trouble("connection-failure"));
  #disconnecting = false;

  constructor(
    private readonly app: App,
    private readonly id: string,
  ) {
    super();
    this.#access = this.adopt(new LiveAccess(app));
  }

  async #disconnect(access: Access, connection: Connection): Promise<void> {
    this.#trouble.clear();
    try {
      const done = await askDisconnect(this.app, access, connection, () => {
        this.#disconnecting = true;
        this.changed();
      });
      if (done) this.app.nav.leave(this);
    } catch (error) {
      this.#trouble.show(error, "This assistant could not be disconnected. Try again.");
    } finally {
      this.#disconnecting = false;
      if (!this.disposed) this.changed();
    }
  }

  render(): UiNode {
    const access = this.#access.value;
    const connection = access?.connections.find(({ id }) => id === this.id);
    return ui.page(
      {
        name: "assistant",
        title: connection?.name ?? "Assistant",
        subtitle: connection && connectionLine(this.app, connection),
        icon: connection && agentIcon(this.app, connection.app),
        width: "reading",
        actions:
          connection &&
          ui.button({
            name: "assistant-rename",
            title: "Rename…",
            symbol: "edit",
            onActivate: () =>
              askConnectionName(this.app, connection, () => void this.#access.load()),
          }),
      },
      this.#trouble.render(),
      !access
        ? (this.#access.problem() ?? ui.skeleton({ shape: "rows", count: 4 }))
        : connection
          ? this.#content(access, connection)
          : ui.empty({ title: "This assistant is no longer connected." }),
    );
  }

  #content(access: Access, connection: Connection): Children {
    const { app } = this;
    const level = access.levels.find(({ id }) => id === connection.levelId);
    const sharers = [
      ...access.connections.filter(
        (item) => item.levelId === level?.id && item.id !== connection.id,
      ),
      ...(level?.devices ?? []),
    ].map(({ name }) => name);
    const policy = reviewingPolicy(connection.rules);
    return [
      ui.card(
        { name: "assistant-level", padded: true },
        ui.row({
          name: "assistant-level-name",
          title: level ? `Access level: ${level.name}` : "Permissions of its own",
          subtitle: "Moving changes only this connection.",
          trailing: ui.button({
            name: "assistant-access-move",
            title: "Move to Another Level…",
            disabled: connection.state === "expired",
            onActivate: () => app.nav.push(new MoveScreen(app, this.#access, connection.id)),
          }),
        }),
        ui.divider({}),
        termFacts(access, connection.rules, "assistant-terms"),
        policy !== undefined &&
          ui.button({
            name: "assistant-policy-open",
            title: `Read “${policyName(access, policy)}”`,
            style: "link",
            onActivate: () => openPolicy(app, policy),
          }),
        level && [
          ui.divider({}),
          ui.row({
            name: "assistant-level-shared",
            title: "What this level allows",
            subtitle:
              sharers.length > 0
                ? `Editing it also changes access for ${sharers.join(", ")}.`
                : "No other connection uses it.",
            trailing: ui.button({
              name: "assistant-edit-level",
              title: "Edit Level…",
              onActivate: () => editLevel(app, level.id),
            }),
          }),
        ],
      ),
      connection.signIns.length > 0 &&
        ui.group(
          { title: "Sign-ins" },
          connection.signIns.map((signIn) => {
            const state = signInState(signIn);
            return ui.row({
              name: `assistant-sign-in-${signIn.id}`,
              key: signIn.id,
              title: signIn.clientName?.trim() || "An assistant",
              icon: agentIcon(app, signIn.clientName),
              subtitle: [
                signIn.createdAt && `Signed in ${app.formats.date(signIn.createdAt)}`,
                signIn.lastUsedAt
                  ? `last used ${app.formats.relative(signIn.lastUsedAt)}`
                  : "not used yet",
              ]
                .filter(Boolean)
                .join(" · "),
              ...(state ? { status: { kind: "attention", label: state } as const } : {}),
            });
          }),
        ),
      ui.group(
        {},
        ui.row({
          name: "assistant-disconnect",
          title: "Disconnect…",
          subtitle: "Its sign-in stops working at once.",
          destructive: true,
          busy: this.#disconnecting,
          onActivate: () => void this.#disconnect(access, connection),
        }),
      ),
    ];
  }
}

const NEW = "new";

/** Puts one connection on another level, or on a new one with the permissions it has. */
class MoveScreen extends Screen {
  readonly #trouble = this.adopt(new Trouble("assistant-move-failure"));
  #choice: string | undefined;
  #name: string | undefined;
  /** The level as it was when chosen, which is what the owner agrees to. */
  #chosen: Level | undefined;
  #moving = false;

  constructor(
    private readonly app: App,
    private readonly access: LiveAccess,
    private readonly id: string,
  ) {
    super();
    this.own(access.subscribe(() => this.changed()));
  }

  #choose(value: string): void {
    this.#choice = value;
    this.#chosen = this.access.value?.levels.find(({ id }) => id === value);
    this.changed();
  }

  async #move(connection: Connection, name: string): Promise<void> {
    if (this.#moving) return;
    this.#moving = true;
    this.#trouble.clear();
    this.changed();
    try {
      const target = this.#choice === NEW ? { newName: name } : this.#chosen!;
      await moveConnection(this.app.library, connection, target);
      await this.access.load();
      this.app.nav.leave(this);
    } catch (error) {
      this.#moving = false;
      if (this.disposed) return;
      if (error instanceof AccessMoved) {
        await this.access.load();
        if (this.#choice !== undefined) this.#choose(this.#choice);
        this.#trouble.show(
          new OwnerMessage(
            "These permissions changed while you were reading them, so nothing was moved. Look at them again.",
          ),
          "",
        );
      } else this.#trouble.show(error, "This connection could not be moved. Try again.");
    }
  }

  render(): UiNode {
    const access = this.access.value;
    const connection = access?.connections.find(({ id }) => id === this.id);
    if (!access || !connection) {
      return ui.page(
        { name: "assistant-move", title: "Move to another level" },
        ui.empty({ title: "This assistant is no longer connected." }),
      );
    }
    const others = access.levels.filter(({ id }) => id !== connection.levelId);
    const choice = this.#choice ?? (others.length === 0 ? NEW : undefined);
    const name = this.#name ?? freeLevelName(connection.name, access.levels);
    const problem =
      choice === NEW
        ? levelNameProblem(name, access.levels)
        : this.#chosen
          ? undefined
          : "Choose an access level.";
    return ui.page(
      {
        name: "assistant-move",
        title: `Move “${connection.name}”`,
        subtitle: "Only this connection moves. The others keep their permissions.",
        icon: agentIcon(this.app, connection.app),
        width: "reading",
        footer: ui.stack(
          { direction: "horizontal", justify: "end" },
          ui.button({
            name: "assistant-move-confirm",
            title: "Move",
            style: "suggested",
            busy: this.#moving,
            disabled: problem !== undefined,
            onActivate: () => {
              this.#choice = choice;
              void this.#move(connection, name.trim());
            },
          }),
        ),
      },
      this.#trouble.render(),
      ui.radioGroup({
        name: "assistant-move-choice",
        label: "Access level",
        style: "plain",
        value: choice,
        disabled: this.#moving,
        options: [
          ...others.map((level) => ({
            value: level.id,
            title: level.name,
            detail: levelUsage(this.app, level),
          })),
          {
            value: NEW,
            title: "A new access level",
            detail: "It starts with what this connection may do now.",
          },
        ],
        onChange: (value) => this.#choose(value),
      }),
      choice === NEW &&
        ui.textRow({
          name: "assistant-move-name",
          label: "Access level name",
          value: name,
          disabled: this.#moving,
          ...(problem ? { error: problem } : {}),
          onChange: (text) => {
            this.#name = text;
            this.changed();
          },
        }),
      choice !== undefined &&
        (choice === NEW || this.#chosen) &&
        ui.group(
          { title: "What it may do afterwards" },
          ui.card(
            { padded: true },
            termFacts(access, this.#chosen?.rules ?? connection.rules, "assistant-move-terms"),
          ),
        ),
    );
  }
}
