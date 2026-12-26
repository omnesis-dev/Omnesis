// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isSecureUrl } from "../app/lifecycle.js";
import { Model } from "../runtime/model.js";
import { isAbort, query, type LibraryApi } from "./api.js";

const option = z.looseObject({ value: z.string(), label: z.string() });

/** One field of the form that adds a source, or of a question a sign-in asks. */
export const sourceParam = z.looseObject({
  name: z.string(),
  label: z.string(),
  type: z.string(),
  required: z.boolean().nullish(),
  placeholder: z.string().nullish(),
  help: z.string().nullish(),
  options: z.array(option).nullish(),
  scope: z.string().nullish(),
  pattern: z.string().nullish(),
  patternHint: z.string().nullish(),
  mustExist: z.string().nullish(),
  validateWhenEmpty: z.boolean().nullish(),
  provesLocalAvailabilityForAccount: z.string().nullish(),
});
export type SourceParam = z.infer<typeof sourceParam>;

/** One setting of a source, as its declaration describes it. */
export const settingField = z.looseObject({
  name: z.string(),
  kind: z.string(),
  label: z.string(),
  help: z.string().nullish(),
  placeholder: z.string().nullish(),
  required: z.boolean().nullish(),
  scope: z.string().nullish(),
  advanced: z.boolean().nullish(),
  change: z.string().nullish(),
  default: z.unknown().optional(),
  options: z.array(option).nullish(),
  of: z.looseObject({ kind: z.string(), mustExist: z.string().nullish() }).nullish(),
  min: z.number().nullish(),
  max: z.number().nullish(),
  integer: z.boolean().nullish(),
  pattern: z.string().nullish(),
  patternHint: z.string().nullish(),
  maxLength: z.number().nullish(),
  unit: z.string().nullish(),
  owner: z.string().nullish(),
  readOnly: z.string().nullish(),
  mustExist: z.string().nullish(),
});
export type SettingField = z.infer<typeof settingField>;

const credentials = z.looseObject({
  fileKey: z.string(),
  required: z.boolean().nullish(),
  perAccount: z.boolean().nullish(),
  fields: z.array(
    z.looseObject({
      name: z.string(),
      label: z.string(),
      placeholder: z.string().nullish(),
      default: z.string().nullish(),
      secret: z.boolean().nullish(),
      required: z.boolean().nullish(),
      pattern: z.string().nullish(),
      patternHint: z.string().nullish(),
      /** Sent back with its default and never shown. */
      hidden: z.boolean().nullish(),
      options: z.array(z.looseObject({ value: z.string(), label: z.string() })).nullish(),
    }),
  ),
  wizard: z
    .looseObject({
      intro: z.string(),
      why: z.string(),
      estMinutes: z.number(),
      steps: z.array(
        z.looseObject({
          kind: z.string(),
          title: z.string(),
          body: z.string(),
          url: z.string().nullish(),
          /** The field with options that is settled on this step. */
          choose: z.string().nullish(),
        }),
      ),
    })
    .nullish(),
});
export type SourceCredentials = z.infer<typeof credentials>;

const historyImport = z.looseObject({
  label: z.string(),
  description: z.string(),
  fields: z.array(
    z.looseObject({
      key: z.string(),
      label: z.string(),
      type: z.string(),
      required: z.boolean().nullish(),
      help: z.string().nullish(),
      options: z.array(option).nullish(),
      when: z.looseObject({ field: z.string(), equals: z.string() }).nullish(),
    }),
  ),
});
export type HistoryImport = z.infer<typeof historyImport>;

/** What one kind of source is and how to add it, from the source registry. */
export const sourceDescriptor = z.looseObject({
  id: z.string(),
  name: z.string(),
  description: z.string().catch(""),
  icon: z
    .looseObject({
      imageDataUri: z.string().nullish(),
      color: z.string().nullish(),
      bgColor: z.string().nullish(),
    })
    .nullish()
    .catch(null),
  unitName: z.string().nullish(),
  primaryCount: z.string().nullish(),
  provider: z.looseObject({ id: z.string(), name: z.string() }).nullish(),
  acceptsAuthCode: z.boolean().nullish(),
  experimental: z.boolean().nullish(),
  multiDeviceMode: z.string().nullish(),
  /** Each computer has at most one. */
  singleInstance: z.boolean().nullish(),
  pushBased: z.boolean().nullish(),
  gatewayHosted: z.boolean().nullish(),
  hasAuthFlow: z.boolean().nullish(),
  authType: z.string().nullish(),
  hasDiscover: z.boolean().nullish(),
  hasResolveAccountId: z.boolean().nullish(),
  catalogRank: z.number().nullish(),
  devices: z.array(z.looseObject({ id: z.string(), name: z.string() })).nullish(),
  params: z.array(sourceParam).nullish(),
  memberScopedParamNames: z.array(z.string()).nullish(),
  settings: z.array(settingField).nullish(),
  frameworkSettings: z.array(settingField).nullish(),
  credentials: credentials.nullish().catch(null),
  historyImport: historyImport.nullish().catch(null),
  permissionRequirements: z.array(z.unknown()).nullish(),
  setupGuide: z.string().nullish(),
  setupGuideContent: z.unknown().optional(),
});
export type SourceDescriptor = z.infer<typeof sourceDescriptor>;

const guideContent = z.looseObject({
  version: z.literal(1),
  title: z.string().trim().min(1).max(200),
  paragraphs: z.array(z.string().trim().min(1).max(2000)).min(1).max(8),
  links: z
    .array(z.object({ label: z.string().trim().min(1).max(200), url: z.string() }))
    .max(4)
    .nullish(),
  note: z.string().max(2000).nullish(),
  pairing: z.object({ deviceKind: z.string().min(1), label: z.string().min(1) }).nullish(),
});
export type CompanionGuide = z.infer<typeof guideContent>;

/** Whether something other than this library's computers collects it, set up by following a guide. */
export const hasGuide = (descriptor: SourceDescriptor): boolean =>
  (descriptor.setupGuide ?? "") !== "" || descriptor.setupGuideContent != null;

/** The guide, unless any part of it is one Omnesis should not show. */
export function readGuide(descriptor: SourceDescriptor): CompanionGuide | undefined {
  const guide = guideContent.safeParse(descriptor.setupGuideContent);
  if (!guide.success || guide.data.links?.some(({ url }) => !isSecureUrl(url))) return undefined;
  return guide.data;
}

/** The names of the settings each computer keeps for itself. */
export const memberParamNames = (descriptor: SourceDescriptor): ReadonlySet<string> =>
  new Set([
    ...(descriptor.memberScopedParamNames ?? []),
    ...(descriptor.params ?? []).flatMap(({ scope, name }) => (scope === "member" ? [name] : [])),
  ]);

/** A setup question whose setting of the same name is a list takes one entry for each line. */
export const listSetting = (
  descriptor: SourceDescriptor | undefined,
  param: SourceParam,
): SettingField | undefined => {
  const field = descriptor?.settings?.find(({ name }) => name === param.name);
  return param.type === "string" && field?.kind === "list" && field.of ? field : undefined;
};

/** A descriptor that this version cannot read is left out instead of hiding every other one. */
const descriptorList = z
  .object({ items: z.array(z.unknown()) })
  .transform(({ items }) => items.flatMap((item) => sourceDescriptor.safeParse(item).data ?? []));

const REFRESH_MS = 60_000;
const RETRY_MS = 5_000;

/** The kinds of source that the library's computers can add now. */
export class SourceDescriptors extends Model {
  readonly #api: LibraryApi;
  #items: readonly SourceDescriptor[] | undefined;
  #refreshing: Promise<void> | undefined;
  #timer: NodeJS.Timeout | undefined;

  constructor(api: LibraryApi) {
    super();
    this.#api = api;
    this.own(() => clearTimeout(this.#timer));
    void this.refresh();
  }

  /** Undefined until they are first read. */
  get items(): readonly SourceDescriptor[] | undefined {
    return this.#items;
  }

  /** Whether no computer that collects has said yet what it can add, as while this one starts. */
  get waiting(): boolean {
    return this.#items?.every(({ gatewayHosted }) => gatewayHosted === true) ?? true;
  }

  get(type: string): SourceDescriptor | undefined {
    return this.#items?.find(({ id }) => id === type);
  }

  /** What one computer can collect, asked of that computer. */
  async forDevice(deviceId: string, type: string): Promise<SourceDescriptor | undefined> {
    const items = await this.#api.json(
      "GET",
      `/admin/sources/descriptors${query({ deviceId })}`,
      descriptorList,
    );
    return items.find(({ id }) => id === type);
  }

  refresh(): Promise<void> {
    return (this.#refreshing ??= this.#read().finally(() => (this.#refreshing = undefined)));
  }

  async #read(): Promise<void> {
    clearTimeout(this.#timer);
    let next = REFRESH_MS;
    try {
      const items = await this.#api.json("GET", "/admin/source-descriptors", descriptorList);
      if (this.disposed) return;
      this.#items = items;
      if (this.waiting) next = RETRY_MS;
      this.changed();
    } catch (error) {
      // The list of sources already says when the library is out of reach.
      if (isAbort(error)) return;
      next = RETRY_MS;
    }
    if (!this.disposed) this.#timer = setTimeout(() => void this.refresh(), next);
  }
}
