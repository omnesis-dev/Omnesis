// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

const roles = z.record(z.string(), z.array(z.string())).nullish();
const verdict = z.looseObject({
  role: z.string(),
  model: z.string(),
  supported: z.boolean(),
  inconclusive: z.boolean().nullish(),
  detail: z.string().nullish(),
});

const backend = z.looseObject({
  type: z.string(),
  url: z.string().nullish(),
  status: z.string(),
  hasApiKey: z.boolean().nullish(),
  models: z.array(z.string()).nullish(),
  modelRoles: roles,
  verdicts: z.array(verdict).nullish(),
  preset: z.string().nullish(),
  protocol: z.string().nullish(),
  confidential: z.looseObject({ state: z.string() }).nullish(),
});
export type Backend = z.infer<typeof backend>;

const modelDetail = z.looseObject({
  id: z.string(),
  name: z.string().nullish(),
  recommended: z.boolean().nullish(),
});

/** A plan the owner signs in to: ChatGPT or Claude. */
const signedInService = z.looseObject({
  configured: z.boolean().nullish(),
  installed: z.boolean().nullish(),
  loggedIn: z.boolean().nullish(),
  status: z.string().nullish(),
  models: z.array(z.string()).default([]),
  modelDetails: z.array(modelDetail).nullish(),
  modelRoles: roles,
  runtime: z.looseObject({ supported: z.boolean().nullish() }).nullish(),
});
export type SignedInService = z.infer<typeof signedInService>;

const catalogEntry = z.looseObject({
  kind: z.string(),
  id: z.string(),
  name: z.string(),
  roles: z.array(z.string()),
  sizeBytes: z.number().nullish(),
  minRamGb: z.number().nullish(),
  recommended: z.boolean().nullish(),
});
export type CatalogEntry = z.infer<typeof catalogEntry>;

const preset = z.looseObject({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  defaultUrl: z.string().nullish(),
  apiPathPrefix: z.string().nullish(),
  capabilities: z.array(z.string()).nullish(),
  confidential: z.unknown().optional(),
  builtIn: z.unknown().optional(),
  knownModels: z.array(z.string()).nullish(),
});
export type Preset = z.infer<typeof preset>;

const apply = z.discriminatedUnion("type", [
  z.object({ type: z.literal("assign"), value: z.string() }),
  z.object({ type: z.literal("activate"), catalogId: z.string(), catalogRole: z.string() }),
]);
export type Apply = z.infer<typeof apply>;

const recentModel = z.looseObject({ assignment: z.string(), apply });
export type RecentModel = z.infer<typeof recentModel>;

const display = z.looseObject({
  providerId: z.string(),
  providerLabel: z.string(),
  modelName: z.string(),
  available: z.boolean(),
  configured: z.boolean(),
  confidential: z.unknown().optional(),
});
export type AssignmentDisplay = z.infer<typeof display>;

const assignment = z.looseObject({
  kind: z.string(),
  /** A model that is part of the library computer's system. */
  nativeRuntime: z.string().nullish(),
  model: z.string().nullish(),
  catalogId: z.string().nullish(),
  backendKey: z.string().nullish(),
  reason: z.string().nullish(),
  /** Names the reason when it is one said here in other words. */
  reasonCode: z.string().nullish(),
  onHost: z.boolean().nullish(),
  available: z.boolean().nullish(),
});
export type Assignment = z.infer<typeof assignment>;

const control = z.looseObject({
  key: z.string(),
  type: z.string(),
  label: z.string().nullish(),
  values: z.array(z.union([z.string(), z.number()])).nullish(),
});
export type ModelControl = z.infer<typeof control>;

const capability = z.looseObject({
  role: z.string(),
  title: z.string(),
  description: z.string(),
  backendFamily: z.string().nullish(),
  /** The work whose model does this one too, until the owner chooses another. */
  fallbackRole: z.string().nullish(),
  /** The only services to offer for this work, in place of the general ones. */
  providers: z.array(preset).nullish(),
});
export type Capability = z.infer<typeof capability>;

const localSetup = z.looseObject({
  state: z.string(),
  /** Why no private model can do this work. */
  reason: z.string().nullish(),
  name: z.string().nullish(),
  modelId: z.string().nullish(),
  sizeBytes: z.number().nullish(),
});

const nativeRuntime = z.looseObject({
  id: z.string(),
  role: z.string(),
  name: z.string(),
  available: z.boolean(),
  issue: z.string().nullish(),
  reason: z.string().nullish(),
});
export type NativeRuntime = z.infer<typeof nativeRuntime>;

export const modelsOverview = z.looseObject({
  catalog: z.array(catalogEntry),
  installed: z.array(z.looseObject({ id: z.string() })),
  inference: z.looseObject({
    allowRemoteInference: z.boolean().default(false),
    backends: z.record(z.string(), backend).default({}),
    assignments: z.record(z.string(), assignment).default({}),
    nativeRuntimes: z
      .array(nativeRuntime)
      .nullish()
      .transform((runtimes) => runtimes ?? []),
    codex: signedInService.nullish(),
    claudeCode: signedInService.nullish(),
  }),
  presets: z.array(preset).default([]),
  assignmentDisplays: z.record(z.string(), display).default({}),
  capabilities: z.array(capability).default([]),
  activeDownloads: z
    .array(
      z.looseObject({
        modelId: z.string(),
        progress: z
          .looseObject({ downloadedBytes: z.number().nullish(), totalBytes: z.number().nullish() })
          .nullish(),
      }),
    )
    .default([]),
  modelControls: z
    .record(
      z.string(),
      z.looseObject({ controls: z.array(control).default([]), logoUrl: z.string().nullish() }),
    )
    .default({}),
  modelSettings: z
    .record(
      z.string(),
      z.looseObject({
        /** The model the owner chose for this work itself. */
        assignment: z.string().nullish(),
        values: z.record(z.string(), z.unknown()).nullish(),
      }),
    )
    .nullish(),
  recentModels: z.record(z.string(), z.array(recentModel)).default({}),
  localSetup: z.record(z.string(), localSetup).default({}),
});
export type ModelsOverview = z.infer<typeof modelsOverview>;

const credentialField = z.looseObject({
  name: z.string(),
  label: z.string(),
  placeholder: z.string().nullish(),
  pattern: z.string().nullish(),
  patternHint: z.string().nullish(),
});
export const modelCredentials = z.object({
  items: z.array(
    z.looseObject({
      fileKey: z.string(),
      providerType: z.string(),
      providerName: z.string(),
      configured: z.boolean(),
      spec: z.looseObject({
        fields: z.array(credentialField),
        wizard: z
          .looseObject({
            steps: z
              .array(z.looseObject({ title: z.string().nullish(), url: z.string().nullish() }))
              .nullish(),
          })
          .nullish(),
      }),
    }),
  ),
});
export type ModelCredential = z.infer<typeof modelCredentials>["items"][number];

export const probeResult = z.looseObject({
  ok: z.boolean(),
  models: z.array(z.string()).default([]),
  reason: z.string().nullish(),
});
export const verifyResult = z.looseObject({
  supported: z.boolean(),
  inconclusive: z.boolean().nullish(),
  detail: z.string().nullish(),
});

export const loginFlow = z.looseObject({
  id: z.string().nullish(),
  status: z.string(),
  verificationUri: z.string().nullish(),
  userCode: z.string().nullish(),
  error: z.string().nullish(),
});
export type LoginFlow = z.infer<typeof loginFlow>;
