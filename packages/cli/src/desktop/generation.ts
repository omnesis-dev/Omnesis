// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Builtins only: profile isolation is established before loading application dependencies.
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DesktopFreshInstallFailure } from "./fresh-install-errors.js";
import { desktopPlatform } from "./platform/index.js";
import { ownerOnlyMode } from "./platform/private-path.js";
import type { DesktopProfile } from "./environment.js";

export interface DesktopGeneration {
  version: 1;
  owner: "omnesis-desktop";
  configIdentity: string;
  generation: string;
  previous: { instance: string; secretService: string; retirementId: string };
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
export function desktopConfigIdentity(configDir: string): string {
  return createHash("sha256").update(resolve(configDir)).digest("hex");
}
export function desktopGenerationPath(configDir: string): string {
  return join(`${configDir}.bootstrap`, "generation.json");
}
export function desktopProfileForGeneration(
  configDir: string,
  generation?: string,
): DesktopProfile {
  if (generation !== undefined && !uuid.test(generation))
    throw new Error("Invalid desktop generation");
  const identity =
    generation === undefined
      ? desktopConfigIdentity(configDir)
      : createHash("sha256")
          .update(resolve(configDir))
          .update("\0")
          .update(generation)
          .digest("hex");
  return {
    configDir: resolve(configDir),
    instance: `desktop-${identity.slice(0, 16)}`,
    secretService: `dev.omnesis.desktop.${identity}`,
  };
}
export interface DesktopFolderProblem {
  readonly message: string;
  /** The folder the message is about. */
  readonly folder?: string;
  /** The library was put in a folder that is not there now. */
  readonly libraryMissing?: boolean;
}

/** The library's folder is not the one Omnesis made: it is away, or no longer the owner's alone. */
export class DesktopLibraryFolderError extends Error {
  constructor(
    readonly reason: "away" | "shared",
    readonly folder: string,
    message: string,
  ) {
    super(message);
    this.name = "DesktopLibraryFolderError";
  }

  /** What the application's state says about it. */
  get state(): DesktopFolderProblem {
    return {
      message: this.advice,
      folder: this.folder,
      ...(this.reason === "away" ? { libraryMissing: true } : {}),
    };
  }

  /** What the owner can do about it. The folder itself goes beside it, on a line of its own. */
  get advice(): string {
    return this.reason === "away"
      ? "Omnesis can't find your library. If it is on an external disk, connect that disk, then try again."
      : "Your library's folder must belong to you, and nobody else may be able to open it. Change its permissions, then try again.";
  }
}

function readPrivateMetadata(path: string): unknown {
  const parent = dirname(path);
  let file: number | undefined;
  try {
    const directory = lstatSync(parent);
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      !ownerOnlyMode(directory) ||
      (process.getuid && directory.uid !== process.getuid()) ||
      realpathSync(parent) !== resolve(parent)
    )
      throw new DesktopLibraryFolderError(
        "shared",
        parent,
        "The desktop generation folder must remain private and owned",
      );
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(file, { bigint: true });
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      !ownerOnlyMode(before) ||
      (process.getuid && before.uid !== BigInt(process.getuid())) ||
      before.size > 4096n
    )
      throw new Error("The desktop generation record is invalid");
    const body = Buffer.alloc(4097),
      bytes = readSync(file, body, 0, body.length, 0),
      after = fstatSync(file, { bigint: true }),
      published = lstatSync(path, { bigint: true });
    if (
      BigInt(bytes) !== before.size ||
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs ||
      published.dev !== before.dev ||
      published.ino !== before.ino ||
      realpathSync(path) !== resolve(path)
    )
      throw new Error("The desktop generation record changed");
    return JSON.parse(body.subarray(0, bytes).toString("utf8")) as unknown;
  } catch (error) {
    if (file === undefined && error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

/** Matches DesktopLibraryLocation. A missing target never means a fresh installation. */
export function selectedDesktopDirectory(anchor: string): string {
  const pointer = join(anchor, "library-location.json");
  // Legacy installations are validated by the install journal reader.
  if (!lstatSync(pointer, { throwIfNoEntry: false })) return anchor;
  const value = readPrivateMetadata(pointer);
  const invalid = () =>
    new DesktopLibraryFolderError(
      "away",
      object(value) && typeof value.path === "string" ? value.path : anchor,
      "Reconnect the original library disk and check its folder permissions",
    );
  if (
    !object(value) ||
    Object.keys(value).sort().join() !== "id,path,version" ||
    value.version !== 1 ||
    typeof value.id !== "string" ||
    !uuid.test(value.id) ||
    typeof value.path !== "string" ||
    resolve(value.path) !== value.path ||
    basename(value.path) !== "Omnesis Library"
  )
    throw invalid();
  const marker = readPrivateMetadata(join(value.path, "identity.json"));
  if (
    !object(marker) ||
    Object.keys(marker).length !== 3 ||
    marker.id !== value.id ||
    marker.version !== 1 ||
    marker.path !== value.path
  )
    throw invalid();
  return join(value.path, "Data");
}

export function readDesktopGeneration(configDir: string): DesktopGeneration | null {
  const value = readPrivateMetadata(desktopGenerationPath(configDir));
  if (value === undefined) return null;
  if (
    !object(value) ||
    Object.keys(value).sort().join() !== "configIdentity,generation,owner,previous,version" ||
    value.version !== 1 ||
    value.owner !== "omnesis-desktop" ||
    value.configIdentity !== desktopConfigIdentity(configDir) ||
    typeof value.generation !== "string" ||
    !uuid.test(value.generation) ||
    !object(value.previous) ||
    Object.keys(value.previous).sort().join() !== "instance,retirementId,secretService" ||
    typeof value.previous.instance !== "string" ||
    !/^desktop-[a-f0-9]{16}$/u.test(value.previous.instance) ||
    typeof value.previous.secretService !== "string" ||
    !/^dev\.omnesis\.desktop\.[a-f0-9]{64}$/u.test(value.previous.secretService) ||
    typeof value.previous.retirementId !== "string" ||
    !uuid.test(value.previous.retirementId)
  )
    throw new Error("The desktop generation record is invalid");
  return {
    version: 1,
    owner: "omnesis-desktop",
    configIdentity: desktopConfigIdentity(configDir),
    generation: value.generation,
    previous: {
      instance: value.previous.instance,
      secretService: value.previous.secretService,
      retirementId: value.previous.retirementId,
    },
  };
}
/** The library the local support folder selects now, which may live on another volume. */
export function currentDesktopLibrary(localSupportDir: string): string {
  return selectedDesktopDirectory(join(localSupportDir, desktopPlatform.supportName));
}
export function assertDesktopProfileGeneration(profile: DesktopProfile): void {
  if (
    profile.localSupportDir &&
    currentDesktopLibrary(profile.localSupportDir) !== profile.configDir
  )
    throw new DesktopFreshInstallFailure("FRESH_INSTALL_RECONNECT_REQUIRED");
  const generation = readDesktopGeneration(profile.configDir);
  if (!generation) return;
  const current = desktopProfileForGeneration(profile.configDir, generation.generation);
  if (current.instance !== profile.instance || current.secretService !== profile.secretService)
    throw new DesktopFreshInstallFailure("FRESH_INSTALL_RECONNECT_REQUIRED");
}
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
