// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { pathPart } from "../../library/api.js";
import { agent, NoLongerWaiting, type WaitingFor } from "../../library/approvals.js";
import { sourceIdentity } from "../../library/catalog.js";
import { withPasskey } from "../../library/step-up.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { DocumentPictures } from "../../library/document-pictures.js";
import { openDocument } from "../links.js";
import { passkeyPrompt } from "../passkey.js";
import { itemTitle } from "../library/item-title.js";
import { nameOf } from "./agents.js";
import { reviewSchema } from "./audit.js";
import { findingLabels, modelText, watchCheckText } from "./audit-wording.js";
import { openPolicy } from "./policy-page.js";
import { Loaded, OwnerMessage, quoted } from "./shared.js";
import { RequestScreen } from "./waiting.js";
import type { App } from "../../app/app.js";
import type { StatusKind } from "../../protocol/shapes.js";

const instructions = z.looseObject({
  instructions: z.string().nullish(),
  prefer: z.string().nullish(),
});
export type WatchInstructions = z.infer<typeof instructions>;

export const taskDestination = z.looseObject({
  triggerId: z.string(),
  awaitingOwner: z.boolean(),
  askConnectionName: z.string().nullish(),
});

const estimate = z.looseObject({
  perDay: z.number().nullish(),
  basis: z.string().nullish(),
  samples: z
    .array(
      z.looseObject({
        docId: z.string().nullish(),
        title: z.string().nullish(),
        sourceId: z.string().nullish(),
      }),
    )
    .nullish()
    .transform((list) => list ?? []),
  unavailableRevisions: z.number().nullish(),
  shortWindowDays: z.number().nullish(),
  requiresOwnerApproval: z.boolean().nullish(),
});

const detail = z.looseObject({
  id: z.string(),
  workflowHandle: z.string(),
  integration: agent,
  status: z.string(),
  interpretedCondition: z.looseObject({ summary: z.string(), pushDetail: z.string().nullish() }),
  workflow: z.looseObject({ purpose: z.string() }),
  revisionId: z.string(),
  revision: z.number(),
  reaction: z.looseObject({ instruction: z.string() }),
  categories: z
    .array(z.string())
    .nullish()
    .transform((list) => list ?? []),
  policyRevision: z.string().nullish(),
  privacyReview: reviewSchema.nullish(),
  resolvedBy: z.string().nullish(),
  deliverTo: taskDestination.nullish(),
  instructions: instructions.nullish(),
  firingEstimate: estimate.nullish(),
  expiresAt: z.number(),
  resolvedAt: z.number().nullish(),
});
type Detail = z.infer<typeof detail>;

/** What a watch's instructions say to do when it fires. */
export function describeInstructions(value: WatchInstructions | null | undefined): string {
  const start =
    value?.prefer === "same_conversation"
      ? "Continue the conversation that made the watch."
      : value?.prefer === "fresh_run"
        ? "Start a fresh run."
        : undefined;
  return [value?.instructions, start].filter(Boolean).join("\n\n");
}

export function describeEstimate(
  app: App,
  value: z.infer<typeof estimate>,
  pending: boolean,
): string {
  const lines: string[] = [];
  if (value.perDay === null || value.perDay === undefined) {
    lines.push("There isn’t enough history to estimate how often this watch might find a match.");
  } else if (value.perDay < 0.05) {
    lines.push("This watch would rarely find a match.");
  } else {
    const count = app.formats.number(value.perDay, { maximumFractionDigits: 1 });
    const about = value.basis === "nominations" ? "Up to" : "About";
    const matches = count === "1" ? "match" : "matches";
    lines.push(`${about} ${count} ${matches} per day, based on recent activity.`);
  }
  if ((value.unavailableRevisions ?? 0) > 0) lines.push("Some past items weren’t available.");
  if (value.shortWindowDays) lines.push("The estimate covers only a short time.");
  if (pending && value.requiresOwnerApproval) {
    lines.push("You need to approve this watch before it starts.");
  }
  return lines.join(" ");
}

function standing(value: Detail): { kind: StatusKind; title: string } {
  const owner = value.resolvedBy === "owner" || value.resolvedBy === "operator";
  const policy = value.resolvedBy === "policy";
  switch (value.status) {
    case "approved":
      return {
        kind: "ready",
        title: policy ? "Allowed by your privacy policy" : owner ? "You approved" : "Approved",
      };
    case "denied":
      return {
        kind: "off",
        title: policy ? "Refused by your privacy policy" : owner ? "You declined" : "Not allowed",
      };
    default:
      return { kind: "off", title: "Expired without a decision" };
  }
}

/** Everything the page says about the watch, which an approval holds for. */
const reading = (value: Detail): string =>
  JSON.stringify([
    value.revisionId,
    value.integration.displayName,
    value.interpretedCondition,
    value.workflow.purpose,
    value.reaction,
    value.instructions,
    value.deliverTo,
  ]);

/** A watch an assistant asked for: what it watches, what happens then, and where that goes. */
export class WatchRequestScreen extends RequestScreen<"watchRequest"> {
  /** Whether approving asks for the owner's passkey, said on the button before it is pressed. */
  #needsPasskey = false;
  #outcome: Detail | undefined;
  readonly #detail = this.adopt(
    new Loaded(
      "watch-request-failure",
      "This watch request could not be opened. It may have expired.",
      () => this.#read(),
    ),
  );

  readonly #pictures = this.adopt(new DocumentPictures(this.app));

  constructor(app: App, item: WaitingFor<"watchRequest">) {
    super(app, item);
    this.own(
      this.#detail.subscribe(() => {
        const samples = this.#detail.value?.firingEstimate?.samples ?? [];
        void this.#pictures.load(samples.flatMap(({ docId }) => docId ?? []));
      }),
    );
    void this.#detail.load();
    void this.#readPasskey();
  }

  protected readonly fallback = {
    approve: "This watch could not be approved. It may have expired.",
    deny: "This watch could not be declined. Try again.",
  };

  get #path(): string {
    return `/admin/privacy/subscription-approvals/${pathPart(this.item.request.id)}`;
  }

  async #read(): Promise<Detail> {
    const { approval } = await this.app.library.api.json(
      "GET",
      this.#path,
      z.looseObject({ approval: detail }),
    );
    return approval;
  }

  get #stepsUp(): Readonly<Record<string, string>> {
    return this.app.library.approvals.features.has("watchApprovalStepUp")
      ? { "x-omnesis-app-step-up": "1" }
      : {};
  }

  async #readPasskey(): Promise<void> {
    const headers = this.#stepsUp;
    if (Object.keys(headers).length === 0) return;
    try {
      const { stepUpRequired } = await this.app.library.api.json(
        "GET",
        "/admin/privacy/subscription-approvals?status=pending&limit=1",
        z.looseObject({ stepUpRequired: z.boolean().nullish() }),
        { headers },
      );
      this.#needsPasskey = stepUpRequired === true;
      this.changed();
    } catch {
      // The button keeps its plain words; the library still asks when it has to.
    }
  }

  get #confirmsTask(): boolean {
    return (
      this.#detail.value?.deliverTo?.awaitingOwner === true &&
      this.app.library.approvals.features.has("watchTaskConfirm")
    );
  }

  protected async approve(): Promise<void> {
    const shown = this.#detail.value;
    if (!shown) return;
    const now = await this.#read();
    if (now.status !== "pending") throw new NoLongerWaiting("answered");
    if (reading(now) !== reading(shown)) throw new NoLongerWaiting("changed");
    await this.#resolve({
      decision: "approve",
      ...(this.#confirmsTask ? { confirmTask: true } : {}),
    });
  }

  protected deny(): Promise<void> {
    return this.#resolve({ decision: "deny" });
  }

  async #resolve(body: { decision: string; confirmTask?: true }): Promise<void> {
    const { api, approvals } = this.app.library;
    const change = { method: "POST", path: `${this.#path}/resolve`, body };
    await approvals.decide(this.item, () =>
      withPasskey(api, change, passkeyPrompt(this.app), (headers) =>
        api.send(change.method, change.path, { body, headers: { ...this.#stepsUp, ...headers } }),
      ),
    );
    // What became of the watch is told below; its own failure takes nothing back.
    this.#outcome = await this.#read().catch(() => undefined);
  }

  protected override reread(): void {
    void this.#detail.load();
  }

  protected override finished(answer: "approve" | "deny"): void {
    // The watch runs, but its destination still waits: the page stays to say so.
    if (this.#outcome?.status === "approved" && this.#outcome.deliverTo?.awaitingOwner) {
      this.#detail.set(this.#outcome);
    } else super.finished(answer);
  }

  render(): UiNode {
    const value = this.#detail.value;
    const pending = value?.status === "pending";
    const by = value?.integration ?? this.item.request.integration;
    return ui.page(
      {
        name: "watch-request",
        title: !value
          ? "Watch request"
          : !pending
            ? standing(value).title
            : value.revision > 1
              ? `Approve watch revision ${value.revision}?`
              : "Approve this watch?",
        subtitle: `${nameOf(by)} ${pending ? "wants" : "asked for"} a watch on your private library.`,
        width: "reading",
      },
      this.trouble.render(),
      this.#detail.problem(),
      this.#detail.waiting && ui.skeleton({ shape: "text", count: 3 }),
      value && this.#content(value, pending),
    );
  }

  #content(value: Detail, pending: boolean): Children {
    const { app } = this;
    const push = value.interpretedCondition.pushDetail;
    const taskWaits = value.status === "approved" && value.deliverTo?.awaitingOwner === true;
    const request = [
      { label: "Workflow", value: value.workflowHandle },
      { label: "Revision", value: app.formats.number(value.revision) },
      { label: "Notification detail", value: push || "existence" },
      {
        label: pending ? "Expires" : "Request expiry",
        value: app.formats.dateTime(value.expiresAt),
      },
      value.resolvedAt != null && {
        label: "Decided",
        value: app.formats.dateTime(value.resolvedAt),
      },
      value.categories.length > 0 && {
        label: "Privacy categories",
        value: value.categories.join(", "),
      },
    ].filter((fact) => fact !== false);
    return [
      !pending &&
        ui.statusCard({
          name: "watch-request-outcome",
          ...standing(value),
          message: taskWaits
            ? "Its Claude task is not confirmed yet. Confirm it on the watch’s page."
            : undefined,
        }),
      ui.group(
        { title: "It watches for" },
        quoted("watch-request-condition", value.interpretedCondition.summary),
      ),
      value.firingEstimate && [
        ui.group(
          { title: "How often it might happen" },
          ui.text({
            name: "watch-request-estimate",
            text: describeEstimate(app, value.firingEstimate, pending),
          }),
        ),
        value.firingEstimate.samples.length > 0 &&
          ui.group(
            { title: "Recent examples" },
            value.firingEstimate.samples.map((sample, index) => {
              const source = sample.sourceId ? sourceIdentity(app, sample.sourceId) : undefined;
              const { docId } = sample;
              const icon = source?.icon ?? { symbol: "document" };
              return ui.row({
                name: `watch-example-${index}`,
                title: itemTitle(sample.title, docId ? undefined : "Example unavailable"),
                subtitle: source?.name,
                icon: docId ? this.#pictures.icon(docId, icon) : icon,
                onActivate: docId ? () => openDocument(app, docId) : undefined,
              });
            }),
          ),
      ],
      value.deliverTo &&
        ui.group(
          { title: "Delivers to a Claude scheduled task" },
          quoted(
            "watch-request-task",
            [
              `The assistant asks for each firing to fire the Claude task ${value.deliverTo.triggerId}. The task is told the watch and firing ids only, and asks Omnesis about the firing through ${value.deliverTo.askConnectionName ?? "this watch’s connection"}.`,
              !value.deliverTo.awaitingOwner
                ? "Confirmed."
                : pending && this.#confirmsTask
                  ? "Approving the watch confirms the task. Until then it receives nothing."
                  : "Not confirmed yet: it receives nothing until you confirm it on the watch.",
            ].join("\n\n"),
          ),
        ),
      ui.group(
        { title: "When it fires" },
        quoted(
          "watch-request-reaction",
          describeInstructions(value.instructions) || value.reaction.instruction,
        ),
      ),
      ui.group({ title: "Why" }, quoted("watch-request-purpose", value.workflow.purpose)),
      this.#check(value),
      ui.group(
        { title: "Request" },
        ui.card({ padded: true }, ui.facts({ name: "watch-request-facts", items: request })),
      ),
      ui.text({
        style: "caption",
        tone: "secondary",
        text: "What the assistant says it will do is its own text, quoted exactly. Omnesis adds nothing to it.",
      }),
      pending &&
        this.buttons({
          deny: { name: "watch-request-deny", title: "Don’t Allow" },
          approve: {
            name: "watch-request-approve",
            title: this.#needsPasskey
              ? "Approve with Passkey"
              : this.#confirmsTask
                ? "Approve Watch and Task"
                : "Approve Watch",
          },
        }),
    ];
  }

  /** What the automatic privacy check said about it, when it ran. */
  #check({ privacyReview: review, status, resolvedBy }: Detail): Children {
    if (!review) return undefined;
    const { app } = this;
    const policy = review.policyFamilyId;
    const model = modelText(review);
    const findings = findingLabels(review);
    return ui.group(
      { name: "watch-request-check", title: "Privacy check" },
      ui.text({ key: "conclusion", text: watchCheckText(review, status, resolvedBy) }),
      review.rationale?.trim() && quoted("watch-request-check-reason", review.rationale),
      findings.length > 0 &&
        ui.stack(
          { key: "findings", direction: "horizontal", gap: "tight", wrap: true },
          findings.map((text) => ui.badge({ key: text, text })),
        ),
      policy &&
        review.policyFamilyName &&
        ui.row({
          name: "reviewed-under",
          title: "Reviewed under",
          value: review.policyFamilyName,
          icon: { symbol: "privacy" },
          onActivate: () => openPolicy(app, policy),
        }),
      model &&
        ui.text({ key: "model", style: "caption", tone: "secondary", text: `Checked by ${model}` }),
    );
  }
}

export const instructionsState = z.looseObject({
  instructions: z.string().nullish(),
  prefer: z.string().nullish(),
  change: z
    .looseObject({
      id: z.string(),
      instructions: z.string().nullish(),
      prefer: z.string().nullish(),
      stepUpRequired: z.boolean().nullish(),
    })
    .nullish(),
});

/** What an assistant wants one of its watches to do instead, beside what it does now. */
export class WatchChangeScreen extends RequestScreen<"watchChange"> {
  readonly #state = this.adopt(
    new Loaded(
      "watch-change-failure",
      "This change could not be opened. It may have been decided already.",
      () => this.app.library.api.json("GET", `${this.#path}/instructions`, instructionsState),
    ),
  );

  constructor(app: App, item: WaitingFor<"watchChange">) {
    super(app, item);
    void this.#state.load();
  }

  protected readonly fallback = {
    approve: "This change could not be saved. Try again.",
    deny: "This change could not be declined. Try again.",
  };

  get #path(): string {
    return `/admin/watch/watches/${pathPart(this.item.request.watchId)}`;
  }

  protected approve(): Promise<void> {
    return this.#decide("approve");
  }

  protected deny(): Promise<void> {
    return this.#decide("keep");
  }

  /** The change is named, so an answer meant for one never settles another that replaced it. */
  async #decide(decision: "approve" | "keep"): Promise<void> {
    const change = this.#state.value?.change;
    if (!change) return;
    const { api, approvals } = this.app.library;
    const request = {
      method: "POST",
      path: `${this.#path}/instructions/decide`,
      body: { changeId: change.id, decision },
    };
    try {
      await approvals.decide(this.item, () =>
        withPasskey(api, request, passkeyPrompt(this.app), (headers) =>
          api.send(request.method, request.path, { body: request.body, headers }),
        ),
      );
    } catch (error) {
      if (!approvals.features.has("watchInstructionsDecide")) {
        throw new OwnerMessage("Your library takes this decision only on its web page.");
      }
      throw error;
    }
  }

  render(): UiNode {
    const { name } = this.item.request;
    const state = this.#state.value;
    const change = state?.change;
    const decidesHere = this.app.library.approvals.features.has("watchInstructionsDecide");
    return ui.page(
      {
        name: "watch-change",
        title: `Change “${name}”?`,
        subtitle:
          "Its assistant asked to change what this watch does when it fires. Until you approve, it keeps doing what it does now.",
        width: "reading",
      },
      this.trouble.render(),
      this.#state.problem(),
      this.#state.waiting && ui.skeleton({ shape: "text", count: 2 }),
      state && !change && this.answered(),
      change &&
        change.id !== this.item.request.changeId &&
        this.answered("The assistant replaced this request with a newer one."),
      state &&
        change?.id === this.item.request.changeId && [
          ui.group(
            { title: "Now" },
            quoted("watch-change-current", describeInstructions(state) || "No instructions."),
          ),
          ui.group(
            { title: "Proposed" },
            quoted(
              "watch-change-proposed",
              describeInstructions(change) || "Remove its instructions.",
            ),
          ),
          decidesHere
            ? this.buttons({
                deny: { name: "watch-change-keep", title: "Keep Current" },
                approve: { name: "watch-change-approve", title: "Use New Instructions" },
              })
            : ui.button({
                name: "watch-change-browser",
                title: "Decide in Browser",
                symbol: "external",
                style: "suggested",
                onActivate: () =>
                  this.app.run(
                    this.app.call("openUrl", {
                      url: this.app.library.api.webPage("/portal/watches"),
                    }),
                  ),
              }),
        ],
    );
  }
}
