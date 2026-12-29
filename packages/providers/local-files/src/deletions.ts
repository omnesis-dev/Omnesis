// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { displayLocalFilePath } from "./paths.js";
import type { SyncIssue } from "@omnesis/types";

const MAX_NAME = 140;

/** A folder with nothing at all in it, which is also what an unmounted disk leaves behind. */
export function isEmptyDirectory(path: string): boolean {
  try {
    return readdirSync(path).length === 0;
  } catch {
    // Unreadable: the scan reports it as a gap, and nothing under it is judged.
    return false;
  }
}

/**
 * Whether the disk that held a missing file is still the one there, asked of
 * the nearest folder above the file that still exists. A disk mounted inside a
 * configured folder leaves an ordinary folder of the disk underneath once it is
 * gone, and that folder reads perfectly well. Each folder is asked once.
 */
export function createDiskCheck(): (path: string, root: string, device: number) => boolean {
  const deviceOf = new Map<string, number | undefined>();
  const find = (directory: string, root: string): number | undefined => {
    if (deviceOf.has(directory)) return deviceOf.get(directory);
    let device: number | undefined;
    try {
      device = statSync(directory).dev;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      const parent = dirname(directory);
      if ((code === "ENOENT" || code === "ENOTDIR") && directory !== root && parent !== directory)
        device = find(parent, root);
    }
    deviceOf.set(directory, device);
    return device;
  };
  return (path, root, device) => find(dirname(path), root) === device;
}

/** Each name is cut to its end, so three long paths still fit a remedy step's 500 characters. */
function named(label: string, paths: readonly string[]): string {
  const clipped = paths
    .slice(0, 3)
    .map((path) => displayLocalFilePath(path))
    .map((path) => (path.length > MAX_NAME ? `…${path.slice(1 - MAX_NAME)}` : path));
  const more = paths.length > 3 ? ` and ${paths.length - 3} more` : "";
  return `${label}: ${clipped.join(", ")}${more}.`;
}

/** Deleted files whose documents go at the next scan that still misses them. */
export function pendingIssue(paths: readonly string[]): SyncIssue {
  const many = paths.length !== 1;
  return {
    scope: "item",
    kind: "unknown",
    severity: "info",
    code: "local-files-pending-deletion",
    count: paths.length,
    message: `${paths.length} deleted file${many ? "s" : ""} will leave search at the next sync that still finds ${many ? "them" : "it"} gone.`,
    remediation: {
      summary:
        "Omnesis looks twice, at least 10 minutes apart, in case a file is only being moved or saved.",
      steps: [
        named(many ? "Files" : "File", paths),
        `Nothing needs doing. To remove ${many ? "them" : "it"} sooner, sync this source again in 10 minutes.`,
      ],
      restartRequired: false,
    },
  };
}

/** Files gone together with everything around them, or with their disk. */
export function heldIssue(paths: readonly string[]): SyncIssue {
  const many = paths.length !== 1;
  const folders = [...new Set(paths.map((path) => dirname(path)))];
  return {
    scope: "item",
    kind: "unknown",
    code: "local-files-held-deletion",
    count: paths.length,
    message: `${paths.length} file${many ? "s are" : " is"} missing from a folder that is empty or whose disk may be disconnected.`,
    remediation: {
      summary: `${many ? "They stay" : "It stays"} in search for at least a day by default, in case the disk comes back.`,
      steps: [
        named(folders.length === 1 ? "Folder" : "Folders", folders),
        `If the disk is disconnected, reconnect it and ${many ? "the files are" : "the file is"} kept.`,
        `If you deleted ${many ? "them" : "it"}, nothing needs doing.`,
      ],
      restartRequired: false,
    },
  };
}
