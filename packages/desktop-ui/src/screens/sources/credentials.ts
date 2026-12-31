// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { stepBody, stepChoice } from "@omnesis/core/credentials-tokens";
import { z } from "zod";
import { isSecureUrl } from "../../app/lifecycle.js";
import { inlineSpans } from "../../app/markdown.js";
import { OwnerError } from "../../app/plain-failure.js";
import { Model } from "../../runtime/model.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { copyable } from "../copyable.js";
import { deviceInSentence } from "./identity.js";
import { prose } from "./prose.js";
import { fieldInSentence, matches } from "./settings-editing.js";
import type { App } from "../../app/app.js";
import type { SourceCredentials, SourceDescriptor } from "../../library/descriptors.js";

/** Stands for the public address of the library in a provider's own instructions. */
const ORIGIN = "{gatewayOrigin}";

type Field = SourceCredentials["fields"][number];
type Step = NonNullable<SourceCredentials["wizard"]>["steps"][number];

export type CredentialValues = Readonly<Record<string, string>>;

/** "Client ID and Client secret". */
function fieldNames(fields: readonly Field[]): string {
  const labels = fields
    .filter(({ required, hidden }) => required !== false && !hidden)
    .map(({ label }) => label);
  if (labels.length < 2) return labels[0] ?? "details";
  return `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;
}

/** What the provider says a value looks like, as a sentence. */
function hint({ patternHint }: Field): string | undefined {
  const text = patternHint?.trim();
  return text && !/[.!?…]$/.test(text) ? `${text}.` : text || undefined;
}

/** The text of a step. Each value to enter at the provider has a line of its own to copy it from. */
function guidance(app: App, text: string): Children {
  const parts: UiNode[] = [];
  const copies = (value: string) =>
    copyable(app, {
      key: `value-${parts.length}`,
      name: "source-credentials-value",
      text: value,
      wrap: true,
    });
  let lines: string[] = [];
  const endText = (): void => {
    const paragraph = lines.join("\n").replace(/^\n+|\n+$/g, "");
    lines = [];
    if (!paragraph) return;
    parts.push(prose(app, paragraph));
    for (const { text: value, code } of inlineSpans(paragraph)) if (code) parts.push(copies(value));
  };
  for (const line of text.split("\n")) {
    // A line that is nothing but a value needs no text to repeat it.
    const spans = inlineSpans(line.replace(/^[\s•*-]+/, "").trimEnd());
    if (spans.length === 1 && spans[0]!.code) {
      endText();
      parts.push(copies(spans[0]!.text));
    } else lines.push(line);
  }
  endText();
  return parts;
}

/** Walks the owner through getting an access key from a provider, then takes it. */
export class CredentialsStep extends Model {
  readonly #app: App;
  readonly #descriptor: SourceDescriptor;
  readonly #spec: SourceCredentials;
  readonly #deviceId: string;
  readonly #origin: string | undefined;
  readonly #onDone: (values: CredentialValues) => void;
  readonly #values = new Map<string, string>();
  readonly #opened = new Set<number>();
  #step = 0;
  /** Problems show once the owner tried to go on, not while they paste. */
  #tried = false;
  #sent = false;
  /** The steps are where the owner registers what a hidden field holds. */
  #sawSteps: boolean;

  constructor(
    app: App,
    options: {
      readonly descriptor: SourceDescriptor;
      readonly spec: SourceCredentials;
      readonly deviceId: string;
      readonly origin: string | undefined;
      /** The owner has the key already and only needs to check it. */
      readonly fieldsOnly: boolean;
      readonly onDone: (values: CredentialValues) => void;
    },
  ) {
    super();
    this.#app = app;
    this.#descriptor = options.descriptor;
    this.#spec = options.spec;
    this.#deviceId = options.deviceId;
    this.#origin = options.origin;
    this.#onDone = options.onDone;
    if (options.fieldsOnly) this.#step = this.#steps.length;
    this.#sawSteps = this.#steps.length === 0;
    for (const field of this.#spec.fields) {
      if (field.default) this.#values.set(field.name, this.#expand(field.default));
    }
  }

  get #steps() {
    return this.#spec.wizard?.steps ?? [];
  }

  #expand(text: string): string {
    return this.#origin === undefined ? text : text.replaceAll(ORIGIN, this.#origin);
  }

  render(): Children {
    return this.#step < this.#steps.length ? this.#instruction() : this.#form();
  }

  #go(step: number): void {
    this.#step = step;
    this.changed();
  }

  #instruction(): Children {
    const wizard = this.#spec.wizard!;
    const index = this.#step;
    const step = this.#steps[index]!;
    const last = index === this.#steps.length - 1;
    const url = step.kind === "open-url" && step.url ? this.#expand(step.url) : undefined;
    const link = url !== undefined && isSecureUrl(url) ? url : undefined;
    const waits = link !== undefined && !this.#opened.has(index);
    return [
      index === 0 &&
        ui.card(
          { name: "source-credentials-why", padded: true },
          ui.text({ text: this.#expand(wizard.intro), style: "heading" }),
          prose(this.#app, this.#expand(wizard.why), "secondary"),
        ),
      ui.card(
        { key: `step-${index}`, name: "source-credentials-step", padded: true },
        ui.progress({
          label: `Step ${index + 1} of ${this.#steps.length}`,
          detail: index === 0 ? `About ${wizard.estMinutes} minutes in all` : undefined,
          value: (index + 1) / this.#steps.length,
        }),
        ui.text({ text: this.#expand(step.title), style: "heading" }),
        this.#choice(step),
        guidance(this.#app, this.#expand(stepBody(step, this.#spec.fields, this.#chosen))),
      ),
      ui.stack(
        { direction: "horizontal", gap: "normal", justify: index > 0 ? "fill" : "end" },
        index > 0 &&
          ui.button({
            name: "source-credentials-back",
            title: "Previous Step",
            onActivate: () => this.#go(index - 1),
          }),
        ui.stack(
          { direction: "horizontal", gap: "normal" },
          link !== undefined &&
            ui.button({
              name: "source-credentials-open",
              title: waits
                ? `Open ${new URL(link).hostname.replace(/^www\./, "")}`
                : "Open It Again",
              symbol: "external",
              ...(waits ? { style: "suggested" as const } : {}),
              onActivate: () => {
                this.#opened.add(index);
                this.changed();
                this.#app.run(this.#app.call("openUrl", { url: link }));
              },
            }),
          ui.button({
            name: "source-credentials-next",
            title: last ? `I Have the ${fieldNames(this.#spec.fields)}` : "Next",
            ...(waits ? {} : { style: "suggested" as const, isDefault: true }),
            onActivate: () => {
              this.#sawSteps ||= last;
              this.#go(index + 1);
            },
          }),
        ),
      ),
    ];
  }

  get #chosen(): Readonly<Record<string, string>> {
    return Object.fromEntries(this.#values);
  }

  /** The value settled on this step rather than pasted at the end, such as a callback domain. */
  #choice(step: Step): Children {
    const field = stepChoice(step, this.#spec.fields);
    if (!field) return undefined;
    return ui.group({}, [
      ui.selectRow({
        name: "source-credentials-choice",
        title: field.label,
        value: this.#values.get(field.name) ?? "",
        options: field.options.map(({ value, label }) => ({ value, title: label })),
        onChange: (value) => {
          this.#values.set(field.name, value);
          this.changed();
        },
      }),
    ]);
  }

  #form(): Children {
    const { wizard } = this.#spec;
    const fields = this.#spec.fields.filter(({ hidden }) => !hidden);
    const provider = this.#descriptor.provider?.name ?? this.#descriptor.name;
    const where = deviceInSentence(this.#app, this.#deviceId);
    const from = wizard ? `the window ${provider} showed when you created it` : provider;
    const them = fields.length === 1 ? "it" : "them";
    return [
      ui.card(
        { name: "source-credentials-form", padded: true },
        ui.text({ style: "heading", text: `Paste your ${fieldNames(fields)}` }),
        ui.text({
          tone: "secondary",
          text: `Copy ${them} from ${from}. Omnesis keeps ${them} on ${where}.`,
        }),
        fields.map((field) =>
          ui.textRow({
            name: `source-credentials-${field.name}`,
            label: field.required === false ? `${field.label} (optional)` : field.label,
            value: this.#values.get(field.name) ?? "",
            placeholder: field.placeholder ? this.#expand(field.placeholder) : undefined,
            help: hint(field),
            error: this.#tried ? this.#problem(field) : undefined,
            input: field.secret ? "secret" : "text",
            disabled: this.#sent,
            onChange: (value) => {
              this.#values.set(field.name, value);
              this.changed();
            },
            onSubmit: () => this.#finish(),
          }),
        ),
      ),
      ui.stack(
        {
          direction: "horizontal",
          gap: "normal",
          justify: this.#steps.length > 0 ? "fill" : "end",
        },
        this.#steps.length > 0 &&
          ui.button({
            name: "source-credentials-steps",
            title: "Show the Steps Again",
            disabled: this.#sent,
            onActivate: () => this.#go(0),
          }),
        ui.button({
          name: "source-credentials-connect",
          title: "Connect",
          style: "suggested",
          isDefault: true,
          busy: this.#sent,
          disabled: this.#sent,
          onActivate: () => this.#finish(),
        }),
      ),
    ];
  }

  #problem(field: Field): string | undefined {
    const value = this.#values.get(field.name)?.trim() ?? "";
    if (value === "") {
      return field.required === false ? undefined : `Enter the ${fieldInSentence(field.label)}.`;
    }
    if (matches(field.pattern, value)) return undefined;
    return [
      `This doesn’t look like the ${fieldInSentence(field.label)}.`,
      hint(field),
      "Copy it again.",
    ]
      .filter(Boolean)
      .join(" ");
  }

  #finish(): void {
    this.#tried = true;
    if (!this.#sent && this.#spec.fields.every((field) => !this.#problem(field))) {
      this.#sent = true;
      this.#onDone(
        Object.fromEntries(
          this.#spec.fields
            .map(
              ({ name, hidden }) => [name, this.#values.get(name)?.trim() ?? "", hidden] as const,
            )
            // A hidden field has a default or nothing to say.
            .filter(([, value, hidden]) => !hidden || (value !== "" && this.#sawSteps))
            .map(([name, value]) => [name, value]),
        ),
      );
    }
    this.changed();
  }
}

const needsOrigin = (spec: SourceCredentials): boolean => JSON.stringify(spec).includes(ORIGIN);

const configuration = z.looseObject({
  config: z.looseObject({
    gateway: z.looseObject({ publicBaseUrl: z.string().nullish() }).nullish(),
  }),
});
const account = z.looseObject({
  publicOrigin: z.string().nullish(),
  account: z.looseObject({ linked: z.boolean() }).nullish(),
});

/** The provider calls back over the internet, and the library has no address there yet. */
export class NeedsOmnesisAccount extends OwnerError {}

/** The library's public address, for a provider that asks for it. */
export async function publicOrigin(
  app: App,
  spec: SourceCredentials,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (!needsOrigin(spec)) return undefined;
  const { api } = app.library;
  const { config } = await api.json("GET", "/admin/config", configuration, { signal });
  let address = config.gateway?.publicBaseUrl;
  if (!address) {
    const relay = await api.json("GET", "/admin/cloud-relay", account, { signal });
    if (relay.account?.linked) address = relay.publicOrigin;
  }
  if (!address || !isSecureUrl(address)) {
    throw new NeedsOmnesisAccount(
      "This provider needs an address of your library that works on the internet. Connect your Omnesis account in Settings, then come back.",
    );
  }
  return new URL(address).origin;
}
