// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isAbort } from "../../library/api.js";
import { Model } from "../../runtime/model.js";
import { connectionState } from "../assistants/access.js";
import { addedOf, browserChoice } from "./choices.js";
import type { App } from "../../app/app.js";
import type { SourceDescriptor } from "../../library/descriptors.js";
import type { DeviceRow } from "../../library/library.js";

const REFRESH_MS = 30_000;
const PHONES = ["ios", "android"];

const ending = {
  status: z.string().nullish(),
  expiresAt: z.number().nullish(),
  revokedAt: z.number().nullish(),
};
const access = z.looseObject({
  /** Absent while assistants have no address to connect to. */
  oauth: z.looseObject({}).nullish(),
  principals: z
    .array(
      z.looseObject({
        ...ending,
        grants: z
          .array(
            z.looseObject({ ...ending, credentials: z.array(z.looseObject(ending)).default([]) }),
          )
          .default([]),
      }),
    )
    .nullish(),
});

type Assistant = NonNullable<z.infer<typeof access>["principals"]>[number];

/** What the assistants that were given access make of it. */
export type AssistantProgress = "none" | "finishing" | "connected" | "lapsed";

/** One assistant that can use the library counts for more than another that has to sign in. */
function progressOf(assistants: readonly Assistant[], now: number): AssistantProgress {
  if (assistants.length === 0) return "none";
  const states = assistants.flatMap((owner) =>
    owner.grants
      .filter(({ revokedAt }) => revokedAt == null)
      .map((held) => connectionState(owner, held, now)),
  );
  if (states.length === 0 || states.includes("active")) return "connected";
  return states.includes("pending") ? "finishing" : "lapsed";
}

const paired = (device: DeviceRow): boolean =>
  device.revokedAt == null && device.needsPairing !== true;

/** The phones that are, or were and should be again, part of the library. */
export const phones = (app: App): DeviceRow[] =>
  (app.library.devices ?? []).filter(
    ({ kind, revokedAt, needsPairing }) =>
      PHONES.includes(kind) && (revokedAt == null || needsPairing === true),
  );

/** A phone brought one of the sources, even if it is no longer connected. */
function phoneCollected(app: App): boolean {
  const { sources, devices } = app.library;
  const known = new Set(
    (devices ?? []).flatMap(({ id, kind }) => (PHONES.includes(kind) ? id : [])),
  );
  return (sources ?? []).some(
    ({ deviceId, members, archivedDevices }) =>
      [deviceId, ...(members ?? [])].some((id) => known.has(id)) ||
      (archivedDevices ?? []).some(({ kind }) => kind != null && PHONES.includes(kind)),
  );
}

/** What else can be connected to the library, leaving out what already is. */
export class Connections extends Model {
  readonly #app: App;
  #assistants: AssistantProgress | undefined;
  #takesAssistants = false;

  constructor(app: App) {
    super();
    this.#app = app;
    this.every(REFRESH_MS, () => this.#read());
  }

  /** Where the assistants stand, or nothing while that is not known. */
  get assistantProgress(): AssistantProgress | undefined {
    return this.#assistants;
  }

  get offersPhone(): boolean {
    const { sources, devices } = this.#app.library;
    if (!sources || !devices) return false;
    return !phones(this.#app).some(paired) && !phoneCollected(this.#app);
  }

  /** No assistant uses the library yet, and one can be connected. */
  get offersAssistant(): boolean {
    return this.#takesAssistants && this.#assistants === "none";
  }

  /** The kind a browser extension collects, while no browser is connected. */
  get browser(): SourceDescriptor | undefined {
    const { devices, sources } = this.#app.library;
    const choice = browserChoice(this.#app);
    const connected =
      devices?.some((device) => device.kind === "browser" && paired(device)) !== false ||
      (choice !== undefined && addedOf(sources ?? [], choice.id).length > 0);
    return connected ? undefined : choice;
  }

  async #read(): Promise<void> {
    try {
      const { principals, oauth } = await this.#app.library.api.json(
        "GET",
        "/admin/access",
        access,
      );
      if (this.disposed) return;
      this.#assistants = progressOf(
        (principals ?? []).filter(({ revokedAt }) => revokedAt == null),
        Date.now(),
      );
      this.#takesAssistants = oauth != null;
      this.changed();
    } catch (error) {
      if (isAbort(error)) return;
      // A library without this offers no assistants, and the next read follows on its own.
    }
  }
}
