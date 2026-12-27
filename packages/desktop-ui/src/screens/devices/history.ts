// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { isRefusal } from "../../app/plain-failure.js";
import { sourceIdentity } from "../../library/catalog.js";
import { pathPart, query } from "../../library/api.js";
import { ui, type UiNode } from "../../runtime/element.js";
import { accountLabel } from "../sources/identity.js";
import type { App } from "../../app/app.js";

const impact = z.looseObject({
  fingerprint: z.string(),
  sources: z.array(
    z.looseObject({
      id: z.string(),
      type: z.string(),
      otherDeviceCount: z.number(),
      /** What choosing to delete would remove. An older library does not say. */
      deleteScope: z.string().optional(),
    }),
  ),
});
/** What the library loses when a device leaves it for good. */
export type LeavingImpact = z.infer<typeof impact>;

export type Keep = "keep" | "delete";

const devicePath = (id: string): string => `/admin/devices/${pathPart(id)}`;

/** Null when the library no longer knows the device. */
export async function leavingImpact(app: App, id: string): Promise<LeavingImpact | null> {
  try {
    return await app.library.api.json("GET", `${devicePath(id)}/forget-impact`, impact);
  } catch (error) {
    if (isRefusal(error, 404)) return null;
    throw error;
  }
}

/** Ends a device's place in the library for good, unless an earlier attempt already did. */
export async function leaveLibrary(
  app: App,
  id: string,
  { fingerprint }: LeavingImpact,
  data: Keep,
): Promise<void> {
  const choice = query({ forget: true, data, impactFingerprint: fingerprint });
  try {
    await app.library.api.send("DELETE", `${devicePath(id)}${choice}`);
  } catch (error) {
    if (!isRefusal(error, 404)) throw error;
  }
}

/** The device's sources changed after its owner read about them. */
export const impactChanged = (error: unknown): boolean =>
  isRefusal(error, 409, "DEVICE_FORGET_IMPACT_CHANGED");

type LeavingSource = LeavingImpact["sources"][number];

/** Others collected it too, now or before, so the library keeps it whatever is chosen. */
const stays = ({ deleteScope }: LeavingSource): boolean => deleteScope === "none";

const note = (source: LeavingSource): string | false =>
  source.otherDeviceCount > 0
    ? "Your other computers keep collecting it"
    : stays(source) && "What’s in your library stays";

/** The sources a device collects, and what becomes of what it collected. */
export function historyChoice(
  app: App,
  options: {
    readonly name: string;
    /** The device, inside a sentence. */
    readonly device: string;
    readonly sources: readonly LeavingSource[];
    readonly value: Keep;
    readonly disabled: boolean;
    readonly onChange: (value: Keep) => void;
  },
): UiNode[] {
  const { name, device, sources, value, disabled, onChange } = options;
  const question = "What happens to what it collected?";
  return [
    ui.group(
      { title: `Sources ${device} collects` },
      sources.map((source) => {
        const { id } = source;
        const identity = sourceIdentity(app, id);
        const row = app.library.sources?.find((one) => one.id === id);
        const parts = [row && accountLabel(app, row), note(source)].filter(Boolean);
        return ui.row({
          key: id,
          title: identity.name,
          icon: identity.icon,
          subtitle: parts.join(" · ") || undefined,
        });
      }),
    ),
    sources.every(stays)
      ? ui.statusCard({
          name: `${name}-stays`,
          kind: "info",
          title: "What it collected stays in your library",
          message:
            "Other computers collected it too, or it was kept from before. To delete it, remove the source in Sources.",
        })
      : ui.group(
          {
            title: question,
            description:
              "Your other computers keep collecting. Your original mail, messages and files are not touched.",
          },
          ui.radioGroup({
            name,
            label: question,
            value,
            disabled,
            options: [
              {
                value: "keep",
                title: "Keep it",
                detail: `Keep what ${device} already collected searchable.`,
              },
              {
                value: "delete",
                title: "Delete it",
                destructive: true,
                detail: `Remove what only ${device} collected from your library.`,
              },
            ],
            onChange: (chosen) => onChange(chosen === "delete" ? "delete" : "keep"),
          }),
        ),
  ];
}
