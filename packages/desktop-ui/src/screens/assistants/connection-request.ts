// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { pathPart } from "../../library/api.js";
import { NoLongerWaiting, type WaitingFor } from "../../library/approvals.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { isLive, readAccess, type Access, type Connection, type Level } from "./access.js";
import { agentIcon, agentKind } from "./agents.js";
import { ConnectionProgress } from "./connection-progress.js";
import { levelNameProblem, levelUsage } from "./levels.js";
import { openPolicy } from "./policy-page.js";
import { newRule, writeNewRules, type Rules } from "./rules.js";
import { RulesForm } from "./rules-form.js";
import { expiry, Loaded, OwnerMessage, refusalCode, sentence } from "./shared.js";
import { termRows } from "./terms.js";
import { RequestScreen } from "./waiting.js";
import type { App } from "../../app/app.js";

const envelope = z.looseObject({
  request: z.looseObject({
    approvalId: z.string(),
    status: z.string(),
    clientName: z.string(),
    redirectOrigin: z.string().nullish(),
    userCode: z.string().nullish(),
    resource: z.string(),
    expiresAt: z.number(),
    requiresAnswer: z.boolean().nullish(),
  }),
  connection: z
    .looseObject({
      defaultName: z.string(),
      defaultLevelName: z.string(),
      match: z.looseObject({ connectionId: z.string(), levelId: z.string().nullish() }).nullish(),
      recommended: z.string().nullish(),
    })
    .nullish(),
});
export type ConnectionEnvelope = z.infer<typeof envelope>;

export const findByCode = (app: App, code: string): Promise<ConnectionEnvelope> =>
  app.library.api.json("POST", "/admin/access/authorizations/lookup", envelope, {
    body: { code },
  });

interface Shown {
  readonly found: ConnectionEnvelope;
  readonly access: Access;
}
type Choice =
  { readonly kind: "new" | "replace" } | { readonly kind: "level"; readonly id: string };

const STALE = new Set(["stale-revision", "stale-level-revision", "stale-grant-revision"]);

/** An assistant that signs in for the first time or again: which permissions it gets, if any. */
export class ConnectionRequestScreen extends RequestScreen<"connection"> {
  readonly #shown = this.adopt(
    new Loaded("connection-request-failure", "This request could not be opened.", () =>
      this.#read(),
    ),
  );
  #choice: Choice | undefined;
  #replaced: string | undefined;
  #name: string | undefined;
  #levelName: string | undefined;
  #form: RulesForm | undefined;
  #progress: ConnectionProgress | undefined;

  constructor(app: App, item: WaitingFor<"connection">) {
    super(app, item);
    void this.#open();
  }

  protected readonly fallback = {
    approve: "This connection could not be saved. Try again.",
    deny: "This connection could not be declined. Try again.",
  };

  get #path(): string {
    return `/admin/access/authorizations/${pathPart(this.item.request.id)}`;
  }

  async #read(): Promise<Shown> {
    const { api } = this.app.library;
    const [found, access] = await Promise.all([
      api.json("GET", this.#path, envelope),
      readAccess(api),
    ]);
    const { request } = found;
    if (request.approvalId !== this.item.request.id) throw new NoLongerWaiting("answered");
    if (request.status !== "pending" || request.expiresAt <= Date.now()) {
      throw new NoLongerWaiting("answered");
    }
    if (!access.resources.some(({ resource }) => resource === request.resource)) {
      throw new OwnerMessage(
        "This request was meant for another address. Start connecting again in your assistant.",
      );
    }
    return { found, access };
  }

  async #open(): Promise<void> {
    if (!(await this.#shown.load())) return;
    const { found, access } = this.#shown.value!;
    const { connection } = found;
    const match = access.connections.find(({ id }) => id === connection?.match?.connectionId);
    this.#replaced ??= match?.id;
    this.#name ??= connection?.defaultName ?? found.request.clientName;
    this.#levelName ??= connection?.defaultLevelName ?? found.request.clientName;
    const level = access.levels.find(({ id }) => id === connection?.match?.levelId);
    this.#choice ??=
      connection?.recommended === "replace" && match
        ? { kind: "replace" }
        : connection?.recommended === "existing-level" && level && this.#fits(level.rules)
          ? { kind: "level", id: level.id }
          : { kind: "new" };
    const start: Rules = { answer: newRule("answer", access.defaultPolicy) };
    const draft = this.#form?.rules;
    this.#form?.dispose();
    this.#form = this.adopt(
      new RulesForm(
        this.app,
        access,
        start,
        { levelId: "new", requiresAnswer: found.request.requiresAnswer === true },
        draft ?? start,
      ),
    );
    this.changed();
  }

  #fits(rules: Rules): boolean {
    return this.#shown.value?.found.request.requiresAnswer !== true || !!rules.answer;
  }

  /** The connections this sign-in could be taking over. */
  get #replaceable(): Connection[] {
    return this.#shown.value?.access.connections.filter(isLive) ?? [];
  }

  get #level(): Level | undefined {
    const choice = this.#choice;
    if (choice?.kind !== "level") return undefined;
    return this.#shown.value?.access.levels.find(({ id }) => id === choice.id);
  }

  get #problem(): string | undefined {
    const choice = this.#choice;
    if (!choice || !this.#form) return "";
    if (choice.kind === "replace") {
      const chosen = this.#replaceable.find(({ id }) => id === this.#replaced);
      if (!chosen) return "Choose the connection it takes over.";
      return this.#fits(chosen.rules) ? undefined : "This assistant needs Answer.";
    }
    if (!this.#name?.trim()) return "Enter a name for this connection.";
    if (choice.kind === "level") {
      const level = this.#level;
      if (!level) return "Choose an access level.";
      return this.#fits(level.rules) ? undefined : "This assistant needs Answer.";
    }
    const { access } = this.#shown.value!;
    return levelNameProblem(this.#levelName ?? "", access.levels) ?? this.#form.problem;
  }

  /** The decision names the revision of whatever the owner was shown, so a change refuses it. */
  #selection(): unknown {
    const choice = this.#choice!;
    if (choice.kind === "replace") {
      const chosen = this.#replaceable.find(({ id }) => id === this.#replaced)!;
      return {
        kind: "replace-connection",
        connectionId: chosen.id,
        expectedGrantRevision: chosen.grantRevision,
      };
    }
    const name = this.#name!.trim();
    if (choice.kind === "level") {
      const level = this.#level!;
      return {
        kind: "new-connection",
        name,
        level: { kind: "existing", levelId: level.id, expectedLevelRevision: level.revision },
      };
    }
    const rules = writeNewRules(this.#form!.rules);
    if (!this.#shown.value!.found.connection) {
      return { kind: "connect", rules, credentialLabel: name };
    }
    return {
      kind: "new-connection",
      name,
      level: { kind: "new", name: this.#levelName!.trim(), rules },
    };
  }

  protected async approve(): Promise<void> {
    if (this.#problem !== undefined) return;
    const { access } = this.#shown.value!;
    const replaced = this.#choice?.kind === "replace" ? this.#replaced : undefined;
    try {
      await this.#send({ decision: "approve", selection: this.#selection() });
    } catch (error) {
      const code = refusalCode(error);
      if (code === "level-name-taken") {
        throw new OwnerMessage("An access level already uses this name. Choose another.");
      }
      if (code !== undefined && STALE.has(code)) throw new NoLongerWaiting("changed");
      throw error;
    }
    this.#progress = this.adopt(
      new ConnectionProgress(this.app, {
        kind: agentKind(this.item.request.clientName),
        connectionId: replaced,
        known: new Set(access.connections.map(({ id }) => id)),
      }),
    );
  }

  protected deny(): Promise<void> {
    return this.#send({ decision: "deny" });
  }

  #send(body: unknown): Promise<void> {
    const { api, approvals } = this.app.library;
    return approvals.decide(this.item, () =>
      api.send("POST", `${this.#path}/decision?sourceFilterReview=1`, { body }),
    );
  }

  protected override reread(): void {
    void this.#open();
  }

  protected override finished(answer: "approve" | "deny"): void {
    // Once allowed, the page stays to say what is left to do in the assistant.
    if (answer === "approve") return;
    super.finished(answer);
    this.app.run(
      this.app.call("toast", { text: "The assistant was refused. Nothing was shared." }),
    );
  }

  render(): UiNode {
    const { clientName } = this.item.request;
    const request = this.#shown.value?.found.request;
    const over = this.#progress !== undefined;
    return ui.page(
      {
        name: "connection-request",
        title: over
          ? `${clientName} may use your library`
          : `${clientName} wants to use your library`,
        subtitle: over
          ? undefined
          : [
              request?.redirectOrigin && `It returns to ${request.redirectOrigin}.`,
              "Allow it only if you just started connecting it.",
            ]
              .filter(Boolean)
              .join(" "),
        icon: agentIcon(this.app, clientName),
        width: "reading",
      },
      this.trouble.render(),
      over ? this.#outcome() : this.gone ? this.answered() : this.#question(),
    );
  }

  #outcome(): Children {
    return [
      this.#progress?.render(),
      ui.stack(
        { direction: "horizontal", justify: "end" },
        ui.button({
          name: "connection-request-done",
          title: "Done",
          style: "suggested",
          onActivate: () => this.app.nav.leave(this),
        }),
      ),
    ];
  }

  #question(): Children {
    const shown = this.#shown.value;
    if (!shown || !this.#form) {
      return this.#shown.problem() ?? ui.skeleton({ shape: "rows", count: 4 });
    }
    const { request } = shown.found;
    const problem = this.#problem;
    return [
      request.userCode &&
        ui.group(
          { title: "Does the assistant’s sign-in page show this code?" },
          ui.code({
            name: "connection-code",
            text: request.userCode,
            label: "Comparison code",
            copyable: false,
          }),
        ),
      this.#permissions(shown),
      ui.text({
        text: `${sentence(expiry(request.expiresAt))}.`,
        style: "caption",
        tone: "secondary",
      }),
      problem && ui.text({ name: "connection-request-problem", text: problem, tone: "secondary" }),
      this.buttons(
        {
          approve: { name: "assistant-allow", title: "Allow" },
          deny: { name: "assistant-deny", title: "Deny" },
        },
        problem === undefined,
      ),
    ];
  }

  #permissions({ found, access }: Shown): Children {
    const choice = this.#choice!;
    const policy = (id: string): void => openPolicy(this.app, id);
    const replaceable = this.#replaceable;
    const chosen = replaceable.find(({ id }) => id === this.#replaced);
    const level = this.#level;
    const change = (work: () => void) => (): void => {
      work();
      this.changed();
    };
    return [
      found.connection &&
        ui.radioGroup({
          name: "connection-access",
          label: "What may it do?",
          value: choice.kind === "level" ? `level:${choice.id}` : choice.kind,
          disabled: this.deciding,
          options: [
            ...(replaceable.length > 0
              ? [
                  {
                    value: "replace",
                    title: "The same as a connection you already have",
                    detail: "For an assistant that is signing in again.",
                  },
                ]
              : []),
            ...access.levels.map((item) => ({
              value: `level:${item.id}`,
              title: item.name,
              detail: this.#fits(item.rules)
                ? `Access level · ${levelUsage(this.app, item)}`
                : "This assistant needs Answer",
              disabled: !this.#fits(item.rules),
            })),
            {
              value: "new",
              title: "A new access level",
              detail: "Choose its permissions here.",
            },
          ],
          onChange: (value) =>
            change(() => {
              this.#choice = value.startsWith("level:")
                ? { kind: "level", id: value.slice("level:".length) }
                : { kind: value === "replace" ? "replace" : "new" };
            })(),
        }),
      choice.kind === "replace"
        ? [
            ui.selectRow({
              name: "connection-replace",
              title: "It takes over",
              value: this.#replaced,
              placeholder: "Choose a connection",
              disabled: this.deciding,
              options: replaceable.map((item) => ({
                value: item.id,
                title: item.name,
                detail: item.lastUsedAt
                  ? `Last used ${this.app.formats.relative(item.lastUsedAt)}`
                  : "Not used yet",
                icon: agentIcon(this.app, item.app),
              })),
              onChange: (id) => change(() => (this.#replaced = id))(),
            }),
            chosen &&
              ui.group(
                { title: "It may do what that connection could" },
                termRows(access, chosen.rules, "connection-term", policy),
              ),
          ]
        : ui.textRow({
            name: "connection-name",
            label: "Connection name",
            value: this.#name ?? "",
            disabled: this.deciding,
            onChange: (name) => change(() => (this.#name = name))(),
          }),
      level &&
        ui.group({ title: level.name }, termRows(access, level.rules, "connection-term", policy)),
      choice.kind === "new" && [
        found.connection &&
          ui.textRow({
            name: "connection-level-name",
            label: "Access level name",
            value: this.#levelName ?? "",
            disabled: this.deciding,
            onChange: (name) => change(() => (this.#levelName = name))(),
          }),
        this.#form!.render(this.deciding),
      ],
    ];
  }
}
