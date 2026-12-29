// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { defineCommand, type CommandDef } from "citty";
import {
  RESYNC_CONTENTS,
  hasPerDeviceCursor,
  isResyncContent,
  memberResyncModes,
  type ResyncContent,
  type ResyncContentNote,
  type ResyncMode,
} from "@omnesis/types";
import {
  c,
  gatewayFetch,
  gatewayJson,
  resolvePatterns,
  buildCliFx,
  iconFor,
  isJSON,
  withSpinner,
  pickGatewayExitCode,
  CliError,
  EXIT_CANCELLED,
  EXIT_USER_ERROR,
} from "../utils.js";
import { hiddenOption } from "../hidden-options.js";
import { unknownOption } from "../unknown-flags.js";
import {
  deviceLabel,
  loadSourcesAndDevices,
  readGatewayError,
  requireMemberDevice,
  sourceMode,
  type AdminDeviceEntry,
  type AdminSourceEntry,
} from "./members.js";

const USAGE =
  "Usage: omnesis sources resync <pattern> [pattern...] [--from-scratch] [--device <name|id>] [--yes]";

/**
 * Whether the gateway has Image Understanding on in Omnesis Lab. A gateway
 * without the feature, or one whose status cannot be read, has it off.
 */
async function imageUnderstandingOn(): Promise<boolean> {
  try {
    const status = await gatewayJson<{ lab?: { imageUnderstanding?: boolean } }>("/status");
    return status.lab?.imageUnderstanding === true;
  } catch {
    return false;
  }
}

/** How a content is named in a sentence about a source's files. */
const CONTENT_NAMES: Readonly<Record<ResyncContent, string>> = {
  pictures: "pictures",
  pdfs: "PDFs",
};

/** What a resync limited to a content can miss, after the sentence that says it was limited. */
const MISSING: Readonly<Record<ResyncContentNote, string>> = {
  "whole-source": "",
  "may-miss-expired": " Files the service no longer keeps cannot be read again.",
  "may-miss-inline": " Pictures placed inside the text of a message can be missed.",
  "may-miss-cloud-only": " Files that are only in the cloud, not on the computer, cannot be read.",
};

/**
 * The slice the gateway sent back to the start before it sent the sync: the
 * whole source, one device's stream (a partitioned source), or one device's
 * cursor alone (a replicated source, whose members all hold the same
 * documents).
 */
export type ResyncScope = "source" | "stream" | "cursor";

/**
 * The body of a successful `POST /admin/sources/:id/resync`: the mode that
 * was applied and the slice it applied to, then each online member's answer
 * to the sync that followed. A member in none of the lists was offline; it
 * syncs on its own schedule.
 */
export interface ResyncBody {
  ok: true;
  /**
   * `from-scratch` deleted the slice first; `in-place` deleted nothing.
   * Absent from a gateway that only resyncs from scratch — read it through
   * `appliedMode`.
   */
  mode?: ResyncMode;
  scope: ResyncScope;
  /** What the resync was limited to. */
  content?: ResyncContent;
  /** With `content`: whether it is read alone, or the whole source is read again to reach it. */
  narrow?: boolean;
  /** The members that started a fresh sync. */
  deviceIds: string[];
  /** The members that aborted the sync they had in flight and start over once it has stopped. */
  restarting: string[];
  /** The members that were already syncing and left the command alone. */
  skipped: string[];
  /** The members on which the source is paused; it re-syncs there once resumed. */
  disabled: string[];
}

/** The way out of a refused per-device resync, appended to every refusal that has one. */
const RESYNC_WITHOUT_DEVICE = "Resync it without --device.";

/**
 * The refusal for a `--device` on a source whose members share one cursor:
 * there is no per-device position to reset, so the only resync is the whole
 * source's.
 */
export function sharedCursorRefusal(source: Pick<AdminSourceEntry, "id" | "multiDeviceMode">) {
  return (
    `${source.id} syncs as ${sourceMode(source)}: its members share one cursor, ` +
    `so there is no per-device resync.\n${RESYNC_WITHOUT_DEVICE}`
  );
}

/** The refusal for a `--device` that does not host the source. Names the devices that do. */
export function notMemberRefusal(
  source: Pick<AdminSourceEntry, "id">,
  device: Pick<AdminDeviceEntry, "name">,
  memberNames: readonly string[],
): string {
  return `${device.name} does not host ${source.id} — members: ${memberNames.join(", ")}`;
}

/**
 * The refusal for `--from-scratch --device` on a replicated source: the
 * member shares its documents with its siblings, so there is nothing of its
 * own to delete.
 */
export function replicatedFromScratchRefusal(
  source: Pick<AdminSourceEntry, "id">,
  device: Pick<AdminDeviceEntry, "name">,
): string {
  return (
    `${device.name} shares the documents of ${source.id} with the other members, so there is nothing of its own to delete.\n` +
    `Resync it in place (drop --from-scratch), or resync the whole source from scratch (drop --device).`
  );
}

/**
 * The refusal for an in-place resync against a gateway whose source listing
 * names no resync modes: that gateway wipes on every resync, whatever it is
 * asked, so the request is never sent.
 */
export function inPlaceUnsupportedRefusal(source: Pick<AdminSourceEntry, "id">): string {
  return (
    `This gateway can only resync ${source.id} from scratch, which deletes its data first.\n` +
    `Update the gateway to resync in place, or re-run with --from-scratch.`
  );
}

/**
 * The refusal for `--only` on sources whose listing does not offer it. A
 * gateway that cannot limit a resync would read everything again, so the
 * request is never sent.
 */
export function contentNotOfferedRefusal(
  sources: readonly Pick<AdminSourceEntry, "id">[],
  content: ResyncContent,
): string {
  return (
    `No resync limited to ${CONTENT_NAMES[content]} for ${sources.map((s) => s.id).join(", ")}.\n` +
    `The source has no such files, its settings do not keep them, or the gateway or the device that syncs it needs an update.`
  );
}

/** The refusal for `--only --device` on a source whose members hold the same documents. */
export function sharedContentRefusal(
  source: Pick<AdminSourceEntry, "id">,
  content: ResyncContent,
): string {
  return (
    `The members of ${source.id} share its documents, so its ${CONTENT_NAMES[content]} are read again for the whole source.\n` +
    RESYNC_WITHOUT_DEVICE
  );
}

/**
 * The confirmation question a from-scratch resync asks: the whole source
 * without a device, that member's contribution with one. An in-place resync
 * deletes nothing and asks nothing.
 */
export function confirmMessage(target: string, device?: Pick<AdminDeviceEntry, "name">): string {
  if (!device) {
    return `This will delete all data for ${target} and import it again from scratch. Continue?`;
  }
  return (
    `This removes everything ${device.name} contributed to ${target} and imports it again from that device; ` +
    `the other members' data stays. Continue?`
  );
}

/**
 * The mode a resync was carried out in. A gateway that names none wiped the
 * slice, except a replicated member's cursor, which has nothing to wipe.
 */
export function appliedMode(body: Pick<ResyncBody, "mode" | "scope">): ResyncMode {
  return body.mode ?? (body.scope === "cursor" ? "in-place" : "from-scratch");
}

/** What the gateway did before it sent the sync, in a sentence or two. */
function resyncSummary(
  body: ResyncBody,
  device?: Pick<AdminDeviceEntry, "name">,
  note?: ResyncContentNote,
): string {
  const name = device?.name;
  if (body.content) {
    const files = CONTENT_NAMES[body.content];
    if (!body.narrow)
      return `Its ${files} cannot be read alone, so everything is read again in place. Nothing was deleted.`;
    return `Only its ${files} are read; nothing was deleted.${note ? MISSING[note] : ""}`;
  }
  if (appliedMode(body) === "from-scratch") {
    return body.scope === "source"
      ? "Every document of the source was deleted."
      : `Everything ${name ?? "the device"} contributed was removed; the other members' data stays.`;
  }
  switch (body.scope) {
    case "source":
      return "Nothing was deleted; the source is read again and updates the records already here.";
    case "stream":
      return `Nothing was deleted; ${name ?? "the device"} reads the source again and updates what it contributed.`;
    case "cursor":
      return `${name ?? "The device"}'s sync position was reset; nothing was deleted.`;
  }
}

/**
 * The lines printed once a resync went through: what each member did with
 * the sync — started it, is restarting the one it had in flight, was already
 * syncing and skipped it, or has the source paused and re-syncs it once
 * resumed — then what the gateway did first in plain words. `device` is the
 * member the resync was scoped to, when it was. A member that is mid-sync
 * reads a content it was asked for alone once that sync is over.
 */
export function renderResync(
  body: ResyncBody,
  idLabel: string,
  deviceName: (id: string) => string,
  device?: Pick<AdminDeviceEntry, "name">,
  note?: ResyncContentNote,
): string[] {
  const follows = body.narrow === true;
  const names = (ids: readonly string[]) => ids.map(deviceName).join(", ");
  const verdicts = [
    body.deviceIds.length > 0 ? `sent to ${names(body.deviceIds)}` : "",
    body.restarting.length > 0 ? `restarting the sync in flight on ${names(body.restarting)}` : "",
    body.skipped.length > 0
      ? `${names(body.skipped)} ${body.skipped.length === 1 ? "was" : "were"} already syncing${follows ? " and will read them next" : ""}`
      : "",
    body.disabled.length > 0
      ? `the source is paused on ${names(body.disabled)}; it re-syncs when resumed`
      : "",
  ].filter(Boolean);
  let head: string;
  if (verdicts.length === 0) {
    head = `${c.green}${device ? `Resync queued; ${device.name} is offline` : "Resync queued; no member is online"}`;
  } else if (body.deviceIds.length > 0 || body.restarting.length > 0) {
    head = `${c.green}Resync ${verdicts.join("; ")}`;
  } else if (body.skipped.length > 0 && follows) {
    head = `${c.green}Resync queued; ${verdicts.join("; ")}`;
  } else if (body.skipped.length > 0) {
    head = `${c.yellow}Resync skipped; ${verdicts.join("; ")}`;
  } else {
    // Only paused members answered: the sync waits, as it does for an offline one.
    head = `${c.yellow}Resync queued; ${verdicts.join("; ")}`;
  }
  const lines = [`${head}:${c.reset} ${idLabel}`];
  lines.push(`${c.dim}${resyncSummary(body, device, note)}${c.reset}`);
  return lines;
}

/**
 * `omnesis sources resync <pattern...> [--from-scratch] [--device <name|id>]`
 * — resync matching sources through `POST /admin/sources/:id/resync`, one
 * request per source. In place unless `--from-scratch`: nothing is deleted,
 * each source is read again from the start and every item updates the record
 * it already has. `--from-scratch` deletes the source's data first and asks
 * for confirmation. `--only`, an option of Image Understanding, limits a
 * resync in place to one kind of file, for a source that offers it. With `--device` the resync is scoped to that member,
 * which only a mode with per-device cursors allows: a device that is not a
 * member, a source whose members share one cursor, or a from-scratch resync
 * of a replicated member is refused before any request, and the gateway's
 * own refusals are rendered the same way. `--device` takes one source, since
 * what it does depends on that source's mode. With `--json`, each source's
 * result is printed as one JSON line.
 */
export const resyncCommand = defineCommand({
  meta: {
    name: "resync",
    description:
      "Read matching sources again from the start (in place; --from-scratch deletes their data first)",
  },
  args: {
    "from-scratch": {
      type: "boolean",
      description:
        "Delete the source's data first, then import everything again (new records; individually deleted items come back)",
    },
    only: hiddenOption({
      type: "string",
      description: "Read only the pictures or only the PDFs again, in place",
    }),
    device: {
      type: "string",
      description: "Resync one member only (with --from-scratch, a partitioned member only)",
    },
    yes: { type: "boolean", alias: "y", description: "Skip the --from-scratch confirmation" },
    json: { type: "boolean", description: "Print JSON" },
  },
  async run(ctx) {
    const content = ctx.args.only;
    if (content !== undefined && !(await imageUnderstandingOn())) {
      throw await unknownOption(resyncCommand as CommandDef, "--only");
    }
    const patterns = ((ctx.args._ as string[] | undefined) ?? []).filter((a) => !a.startsWith("-"));
    if (patterns.length === 0) {
      throw new CliError(
        `${c.red}${USAGE}${c.reset}\n\n` +
          `Reads matching sources again from the start and updates the records already indexed.\n` +
          `Nothing is deleted: records keep their ids, items you deleted stay deleted, and search\n` +
          `keeps working meanwhile. It does not clear duplicate or stray records.\n\n` +
          `With --from-scratch, everything indexed from the source is deleted first and imported\n` +
          `again: search for it is empty until that finishes, and items you had deleted one by one\n` +
          `come back.\n\n` +
          `With --device, only that member is resynced.\n\n` +
          `Examples:\n` +
          `  ${c.cyan}omnesis sources resync gmail:user@gmail.com${c.reset}        Resync a source in place\n` +
          `  ${c.cyan}omnesis sources resync gmail:${c.reset}                      Resync all Gmail accounts\n` +
          `  ${c.cyan}omnesis sources resync apple: --from-scratch${c.reset}       Delete and import again\n` +
          `  ${c.cyan}omnesis sources resync health:me --device Phone${c.reset}    Resync one member only\n\n` +
          `Run ${c.cyan}omnesis sources${c.reset} to see available source IDs.`,
        EXIT_USER_ERROR,
      );
    }
    const mode: ResyncMode = ctx.args["from-scratch"] === true ? "from-scratch" : "in-place";
    const json = ctx.args.json === true;
    if (content !== undefined && !isResyncContent(content)) {
      throw new CliError(
        `${c.red}--only takes ${RESYNC_CONTENTS.join(" or ")}.${c.reset}`,
        EXIT_USER_ERROR,
      );
    }
    if (content !== undefined && mode === "from-scratch") {
      throw new CliError(
        `${c.red}--only resyncs in place, so it cannot be used with --from-scratch.${c.reset}`,
        EXIT_USER_ERROR,
      );
    }

    const { sources, devices } = await loadSourcesAndDevices();
    if (sources.length === 0) {
      throw new CliError(
        `${c.red}No sources registered with the gateway.${c.reset}`,
        EXIT_USER_ERROR,
      );
    }
    const sourceIds = resolvePatterns(
      patterns,
      sources.map((s) => ({ id: s.id, providerId: s.type })),
    );
    if (sourceIds.length === 0) {
      throw new CliError(
        `${c.red}No sources match: ${patterns.join(", ")}${c.reset}`,
        EXIT_USER_ERROR,
      );
    }
    const targets = sourceIds.map((id) => sources.find((s) => s.id === id)!);

    let device: AdminDeviceEntry | undefined;
    if (ctx.args.device !== undefined) {
      if (targets.length > 1) {
        throw new CliError(
          `${c.red}--device resyncs one source at a time; ${patterns.join(", ")} matches ${targets.length}: ` +
            `${sourceIds.join(", ")}${c.reset}`,
          EXIT_USER_ERROR,
        );
      }
      device = requireMemberDevice(devices, ctx.args.device, USAGE);
      const source = targets[0]!;
      if (!hasPerDeviceCursor(sourceMode(source))) {
        throw new CliError(`${c.red}${sharedCursorRefusal(source)}${c.reset}`, EXIT_USER_ERROR);
      }
      if (!source.members.includes(device.id)) {
        const names = source.members.map((id) => deviceLabel(devices, id));
        throw new CliError(
          `${c.red}${notMemberRefusal(source, device, names)}${c.reset}`,
          EXIT_USER_ERROR,
        );
      }
      if (content !== undefined && sourceMode(source) !== "partitioned") {
        throw new CliError(
          `${c.red}${sharedContentRefusal(source, content)}${c.reset}`,
          EXIT_USER_ERROR,
        );
      }
      if (!memberResyncModes(sourceMode(source)).includes(mode)) {
        throw new CliError(
          `${c.red}${replicatedFromScratchRefusal(source, device)}${c.reset}`,
          EXIT_USER_ERROR,
        );
      }
    }
    if (mode === "in-place") {
      const wipesOnly = targets.find((source) => source.resyncModes === undefined);
      if (wipesOnly) {
        throw new CliError(
          `${c.red}${inPlaceUnsupportedRefusal(wipesOnly)}${c.reset}`,
          EXIT_USER_ERROR,
        );
      }
    }
    if (content !== undefined) {
      const without = targets.filter(
        (source) => !source.resyncContents?.some((entry) => entry.content === content),
      );
      if (without.length > 0) {
        throw new CliError(
          `${c.red}${contentNotOfferedRefusal(without, content)}${c.reset}`,
          EXIT_USER_ERROR,
        );
      }
    }

    const fx = await buildCliFx();
    const iconPrefixFor = (id: string): string => {
      const icon = iconFor(id, fx);
      return icon ? `${icon} ` : "";
    };

    // Confirm before a wipe — unless `--yes`. A non-interactive run (piped or
    // `--json`) never blocks on a prompt: it needs `--yes` so a script cannot
    // hang. An in-place resync deletes nothing, so it runs unasked.
    if (mode === "from-scratch" && ctx.args.yes !== true) {
      if (isJSON || !process.stdout.isTTY) {
        throw new CliError(
          `${c.red}Refusing to resync from scratch without confirmation. Re-run with --yes.${c.reset}`,
          EXIT_USER_ERROR,
        );
      }
      if (sourceIds.length > 1) {
        for (const id of sourceIds) console.log(`  ${iconPrefixFor(id)}${c.dim}${id}${c.reset}`);
      }
      const target = sourceIds.length === 1 ? sourceIds[0]! : `these ${sourceIds.length} sources`;
      const prompts = await import("@clack/prompts");
      const answer = await prompts.confirm({
        message: confirmMessage(target, device),
        initialValue: false,
      });
      if (prompts.isCancel(answer) || answer !== true) {
        prompts.cancel("Cancelled.");
        throw new CliError("", EXIT_CANCELLED);
      }
    }

    const deviceName = (id: string): string => deviceLabel(devices, id);
    const failures: Array<{ id: string; exitCode: number }> = [];
    for (const source of targets) {
      const res = await withSpinner(`Resyncing ${source.id}`, () =>
        gatewayFetch(`/admin/sources/${encodeURIComponent(source.id)}/resync`, {
          method: "POST",
          body: JSON.stringify({
            ...(device ? { deviceId: device.id } : {}),
            mode,
            ...(content ? { content } : {}),
          }),
        }),
      );
      if (!res.ok) {
        const body = await readGatewayError(res);
        // The two per-device refusals are the operator's to act on and mirror
        // the checks above; the listing was stale if the gateway raised them,
        // so the mode refusal repeats the gateway's sentence rather than the
        // listing's mode.
        let message: string;
        if (body.code === "RESYNC_NOT_PER_DEVICE") {
          message = `${body.error}\n${RESYNC_WITHOUT_DEVICE}`;
        } else if (body.code === "DEVICE_NOT_MEMBER" && device) {
          const names = source.members.map(deviceName);
          message = notMemberRefusal(source, device, names);
        } else {
          message = `Resync failed for ${source.id}: ${body.error}`;
        }
        console.error(`${c.red}${message}${c.reset}`);
        failures.push({ id: source.id, exitCode: pickGatewayExitCode(res.status) });
        continue;
      }
      const body = (await res.json()) as ResyncBody;
      if (json) {
        console.log(JSON.stringify({ sourceId: source.id, ...body }));
        continue;
      }
      const idLabel = `${iconPrefixFor(source.id)}${c.bold}${source.id}${c.reset}`;
      const note = source.resyncContents?.find((entry) => entry.content === body.content)?.note;
      for (const line of renderResync(body, idLabel, deviceName, device, note)) console.log(line);
    }
    if (failures.length > 0) {
      throw new CliError(
        targets.length > 1
          ? `${c.red}${failures.length} of ${targets.length} sources did not resync: ${failures.map((f) => f.id).join(", ")}${c.reset}`
          : "",
        failures[0]!.exitCode,
      );
    }
  },
});
