// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** The files of a vault that are not notes: which one a link means, and its bytes. */

import { constants as fsConstants, realpathSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, posix } from "node:path";
import {
  createLogger,
  readWindowsDirectoryFlags,
  toErrorMessage,
  type WindowsDirectoryFlags,
} from "@omnesis/core";

const log = createLogger("source:obsidian-notes").child("files");

/**
 * Why a file that is in the vault is not opened: its bytes are still with a
 * cloud service, or the system refuses it to this program.
 */
type UnreadReason = "not-downloaded" | "refused";

export interface VaultFile {
  /** Vault-relative, with forward slashes. */
  path: string;
  absolutePath: string;
  unread?: UnreadReason;
}

interface FileVersion {
  mtime: number;
  size: number;
}

export type ObservedFile = { unread: UnreadReason } | (FileVersion & { realPath: string });

export interface VaultFilesOptions {
  isInsideVault: (path: string) => boolean;
  /** Told of every refusal, so a sync can report one that blocks the whole program. */
  onRefused: (error: unknown) => void;
  platform?: NodeJS.Platform;
  readDirectoryFlags?: (
    folders: readonly string[],
  ) => Promise<ReadonlyMap<string, WindowsDirectoryFlags | null>>;
}

/** The name macOS gives a file whose bytes it moved to iCloud: `.photo.png.icloud`. */
const ICLOUD_PLACEHOLDER = /^\.(.+)\.icloud$/i;

/** The name a file has once its bytes are back, when `name` stands for one in iCloud. */
export function icloudFileName(name: string): string | undefined {
  return ICLOUD_PLACEHOLDER.exec(name)?.[1];
}

/** Obsidian compares links without case, and macOS may store accents decomposed. */
const keyOf = (path: string): string =>
  path.normalize("NFC").replaceAll("\u00a0", " ").toLowerCase();

const errorCode = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

export const isRefusal = (error: unknown): boolean =>
  errorCode(error) === "EACCES" || errorCode(error) === "EPERM";

/** One walk of a vault's files. Each is looked at when a note needs it, and once. */
export class VaultFiles {
  private readonly byName = new Map<string, VaultFile[]>();
  private readonly paths = new Set<string>();
  private readonly observed = new Map<VaultFile, ObservedFile | undefined>();
  private readonly folderFlags = new Map<string, WindowsDirectoryFlags | null>();

  constructor(private readonly options: VaultFilesOptions) {}

  /**
   * Add a file found in the vault. Obsidian shows nothing whose name, or a
   * folder above it, starts with a dot, so no link can mean such a file.
   */
  add(file: VaultFile): void {
    if (this.paths.has(file.path) || file.path.split("/").some((part) => part.startsWith("."))) {
      return;
    }
    this.paths.add(file.path);
    const name = posix.basename(keyOf(file.path));
    const same = this.byName.get(name);
    if (same) same.push(file);
    else this.byName.set(name, [file]);
  }

  /**
   * The file a link in `notePath` means, by Obsidian's rules: a link starting
   * with `./` or `../` is relative to the note, any other is a path from the
   * vault's root, else the end of a path anywhere in the vault. Where several
   * files fit, those below the note's own folder come first, then the one
   * with the shortest path.
   */
  resolve(link: string, notePath: string): VaultFile | undefined {
    const folder = posix.dirname(notePath);
    const relative = /^\.\.?\//.test(link);
    const wanted = relative ? posix.join(folder, link) : posix.normalize(link.replace(/^\/+/, ""));
    const key = keyOf(wanted);
    const named = this.byName.get(posix.basename(key)) ?? [];
    const exactOnly = relative || link.startsWith("/");
    const below = folder === "." ? "" : `${keyOf(folder)}/`;
    const rank = (file: VaultFile): Array<number | string> => {
      const path = keyOf(file.path);
      return [
        path === key ? 0 : 1,
        path.startsWith(below) ? 0 : 1,
        path.length,
        // Two names that differ only by case are two files on some disks.
        file.path.endsWith(wanted) ? 0 : 1,
        file.path,
      ];
    };
    return named
      .filter((file) => {
        const path = keyOf(file.path);
        return path === key || (!exactOnly && path.endsWith(`/${key}`));
      })
      .map((file) => ({ file, rank: rank(file) }))
      .sort((a, b) => {
        const at = a.rank.findIndex((value, index) => value !== b.rank[index]);
        return at === -1 ? 0 : a.rank[at]! < b.rank[at]! ? -1 : 1;
      })[0]?.file;
  }

  /**
   * The file as it is now; undefined when it is not one this source reads: it
   * is gone, leads out of the vault, or has a second hard link, as for notes.
   */
  observe(file: VaultFile): ObservedFile | undefined {
    if (!this.observed.has(file)) this.observed.set(file, this.look(file));
    return this.observed.get(file);
  }

  private look(file: VaultFile): ObservedFile | undefined {
    if (file.unread) return { unread: file.unread };
    try {
      const realPath = realpathSync(file.absolutePath);
      if (!this.options.isInsideVault(realPath)) return undefined;
      const stat = statSync(realPath);
      if (!stat.isFile() || stat.nlink !== 1) return undefined;
      return { mtime: stat.mtimeMs, size: stat.size, realPath };
    } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") return undefined;
      this.options.onRefused(error);
      return { unread: "refused" };
    }
  }

  /**
   * Whether reading the file would make a service such as OneDrive download
   * it. Windows keeps that as an attribute Node does not report. A folder
   * that would not say counts as if it did.
   */
  async isOnlineOnly(file: VaultFile): Promise<boolean> {
    if ((this.options.platform ?? process.platform) !== "win32") return false;
    const folder = dirname(file.absolutePath);
    if (!this.folderFlags.has(folder)) {
      const read = this.options.readDirectoryFlags ?? readWindowsDirectoryFlags;
      const flags = await read([folder]).catch((error: unknown) => {
        log.warn(`Could not list which files are only online: ${toErrorMessage(error)}`);
        return undefined;
      });
      this.folderFlags.set(folder, flags?.get(folder) ?? null);
    }
    const flags = this.folderFlags.get(folder);
    return !flags || flags.onlineOnly.has(basename(file.absolutePath));
  }

  /** The bytes of the version that was observed. Throws when the file is another one by now. */
  async read(seen: FileVersion & { realPath: string }): Promise<Uint8Array> {
    if (!this.options.isInsideVault(realpathSync(seen.realPath))) {
      throw new Error("The file moved outside the vault");
    }
    const handle = await open(seen.realPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW).catch(
      (error: unknown) => {
        if (isRefusal(error)) this.options.onRefused(error);
        throw error;
      },
    );
    try {
      const verify = async (): Promise<void> => {
        const stat = await handle.stat();
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.size !== seen.size ||
          stat.mtimeMs !== seen.mtime
        ) {
          throw new Error("The file changed while it was being read");
        }
      };
      await verify();
      const data = new Uint8Array(seen.size);
      let filled = 0;
      while (filled < data.length) {
        const { bytesRead } = await handle.read(data, filled, data.length - filled, null);
        if (bytesRead === 0) throw new Error("The file ended early");
        filled += bytesRead;
      }
      await verify();
      return data;
    } finally {
      await handle.close();
    }
  }
}
