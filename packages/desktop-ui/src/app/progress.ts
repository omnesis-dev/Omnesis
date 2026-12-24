// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isSecureUrl, type LifecycleInteraction } from "./lifecycle.js";
import type { Words } from "./words.js";
import type { Step } from "../protocol/shapes.js";

const accountIntent = z.enum(["create", "existing", "find"]);
export type AccountIntent = z.infer<typeof accountIntent>;

const secureUrl = z.string().refine(isSecureUrl);
const accountStage = z.discriminatedUnion("stage", [
  z.object({ stage: z.literal("starting") }),
  z.object({ stage: z.literal("verify"), url: secureUrl }),
  z.object({
    stage: z.literal("signIn"),
    url: secureUrl,
    code: z
      .string()
      .regex(/^[A-Z0-9-]{4,16}$/)
      .optional()
      .catch(undefined),
    connectUrl: secureUrl.optional().catch(undefined),
  }),
  z.object({ stage: z.literal("secureAddress"), step: z.string().optional() }),
  z.object({ stage: z.literal("linking") }),
  z.object({ stage: z.literal("done"), existingAccount: z.boolean().default(false) }),
]);
type AccountStage = z.infer<typeof accountStage>;

const rank: { readonly [S in AccountStage["stage"]]: number } = {
  starting: 0,
  verify: 1,
  signIn: 2,
  secureAddress: 3,
  linking: 4,
  done: 5,
};

/** Connecting an Omnesis account, as the lifecycle reports it. */
export class AccountProgress {
  private constructor(
    readonly id: string,
    readonly intent: AccountIntent,
    readonly role: string | undefined,
    readonly stage: AccountStage,
    /** The connection went through the person check, so it stays listed once passed. */
    private readonly checkedPerson: boolean,
  ) {}

  /** Undefined when the report is malformed or names a page that is not served over HTTPS. */
  static read(
    interaction: LifecycleInteraction,
    previous: AccountProgress | undefined,
  ): AccountProgress | undefined {
    const intent = accountIntent.safeParse(interaction.intent);
    const stage = accountStage.safeParse(interaction);
    if (!intent.success || !stage.success) return undefined;
    const carried = previous?.id === interaction.id && previous.checkedPerson;
    return new AccountProgress(
      interaction.id,
      intent.data,
      interaction.role,
      stage.data,
      stage.data.stage === "verify" || carried,
    );
  }

  get browserUrl(): string | undefined {
    return "url" in this.stage ? this.stage.url : undefined;
  }

  get finished(): boolean {
    return this.stage.stage === "done";
  }

  steps(words: Words): Step[] {
    const listed: { id: string; title: string; rank: number }[] = [];
    if (this.checkedPerson)
      listed.push({ id: "verify", title: "Confirm you’re a person", rank: 1 });
    listed.push({
      id: "signIn",
      title:
        this.intent === "create"
          ? "Create your Omnesis account"
          : "Sign in to your Omnesis account",
      rank: 2,
    });
    if (this.intent !== "find") {
      listed.push(
        {
          id: "secureAddress",
          title: `Set up the secure address of ${words.thisComputer}`,
          rank: 3,
        },
        { id: "linking", title: `Link ${words.thisComputer} to your account`, rank: 4 },
      );
    }
    const current = rank[this.stage.stage] || listed[0]!.rank;
    return listed.map((item) => ({
      id: item.id,
      title: item.title,
      state: item.rank < current ? "done" : item.rank === current ? "active" : "pending",
    }));
  }

  detail(words: Words): string {
    const stage = this.stage;
    switch (stage.stage) {
      case "starting":
        return "Opening the sign-in page…";
      case "verify":
        return "A short check in your browser confirms a person is connecting. Omnesis moves on by itself when it’s done.";
      case "signIn":
        return this.intent === "create"
          ? "Create your account in your browser. Omnesis moves on by itself as soon as you’re done."
          : "Sign in to your account in your browser. Omnesis moves on by itself as soon as you’re done.";
      case "secureAddress":
        if (stage.step === "certificate") {
          return `Getting the certificate that lets your devices verify ${words.thisComputer}. This can take a few minutes.`;
        }
        if (stage.step === "tunnel") {
          return `Checking that your devices can reach ${words.thisComputer}…`;
        }
        return `Registering ${words.thisComputer} with the Omnesis connection service…`;
      case "linking":
        return `Linking ${words.thisComputer} to your account…`;
      case "done":
        return stage.existingAccount
          ? `You already had an Omnesis account, so ${words.thisComputer} is now linked to it. Your invitation wasn’t used.`
          : `${words.ThisComputer} is linked to your Omnesis account and has its own secure address.`;
    }
  }
}

const setupStage = z.enum(["install", "background", "start", "search"]);
const setupReport = z
  .object({
    id: z.string(),
    mode: z.enum(["home", "joined"]),
    step: setupStage,
    steps: z.array(setupStage),
  })
  .refine(
    ({ step, steps }) => steps.includes(step) && new Set(steps).size === steps.length,
    "The current stage is not one of the listed stages.",
  );
export type SetupProgress = z.infer<typeof setupReport>;

export const readSetupProgress = (interaction: LifecycleInteraction): SetupProgress | undefined =>
  setupReport.safeParse(interaction).data;

export const setupTitle = (progress: SetupProgress, words: Words): string =>
  progress.mode === "home"
    ? `Setting up your library on ${words.thisComputer}`
    : `Setting up Omnesis on ${words.thisComputer}`;

export function setupSteps(progress: SetupProgress, words: Words, prolonged: boolean): Step[] {
  const home = progress.mode === "home";
  const position = progress.steps.indexOf(progress.step);
  const texts: { readonly [S in z.infer<typeof setupStage>]: { title: string; detail: string } } = {
    install: {
      title: home
        ? "Create your library and its encryption key"
        : `Create the encryption key of ${words.thisComputer}`,
      detail: `The key stays in ${words.keyStore}. Your library is encrypted on disk.`,
    },
    background: {
      title: "Hand it to Omnesis’s background service",
      detail: "The background service keeps your library running when this window is closed.",
    },
    start: {
      title: home ? "Start your library" : `Start Omnesis on ${words.thisComputer}`,
      detail: home
        ? prolonged
          ? "Starting the library can take a few minutes. Keep Omnesis open while it waits for the background service."
          : "Your library opens its database and gets ready for your devices."
        : `Omnesis gets ready to connect ${words.thisComputer}.`,
    },
    search: {
      title: "Get search ready",
      detail: "Omnesis checks whether it needs to download its search model.",
    },
  };
  return progress.steps.map((stage, index) => ({
    id: stage,
    title: texts[stage].title,
    ...(index === position ? { detail: texts[stage].detail } : {}),
    state: index < position ? "done" : index === position ? "active" : "pending",
  }));
}
