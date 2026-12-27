// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { lstatSync, readdirSync, watch } from "node:fs";
import { join, relative } from "node:path";
import type { FSWatcher } from "node:fs";

export interface TreeWatcher {
  close(): void;
}

export interface TreeListeners {
  /** Something happened to this path, given relative to the watched folder. */
  onChange: (path: string) => void;
  /** A part of the tree cannot be watched. The rest still is. */
  onError: (error: unknown) => void;
}

/**
 * Watches a folder and everything below it. Throws when the folder itself cannot be watched.
 *
 * macOS and Windows watch a tree themselves. On Linux, Node walks the tree in JavaScript and throws
 * from its own event callback, where no caller can catch it, as soon as a folder in the tree cannot be
 * read: that ends the process. There, each folder gets a watcher of its own here.
 */
export function watchTree(root: string, listeners: TreeListeners): TreeWatcher {
  if (process.platform === "linux") return new FolderByFolder(root, listeners);
  const watcher = watch(root, { recursive: true }, (_event, name) => {
    if (name) listeners.onChange(name);
  });
  watcher.on("error", listeners.onError);
  return watcher;
}

const code = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code;

class FolderByFolder implements TreeWatcher {
  readonly #folders = new Map<string, FSWatcher>();
  /** Whether the system has said that it has no watchers left. */
  #outOfWatchers = false;

  constructor(
    private readonly root: string,
    private readonly listeners: TreeListeners,
  ) {
    try {
      this.#open(root);
      this.#scan(root, false);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  close(): void {
    for (const watcher of this.#folders.values()) watcher.close();
    this.#folders.clear();
  }

  #open(folder: string): void {
    const watcher = watch(folder, (event, name) => {
      if (name) this.#changed(join(folder, name), event);
    });
    watcher.on("error", (error) => {
      this.#forget(folder);
      this.listeners.onError(error);
    });
    this.#folders.set(folder, watcher);
  }

  /** Watches the folders in this one. What a new folder holds came before its watcher did, so it is told. */
  #scan(folder: string, tell: boolean): void {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (tell) this.listeners.onChange(relative(this.root, path));
      if (entry.isDirectory()) this.#add(path, tell);
    }
  }

  #add(folder: string, tell: boolean): void {
    if (this.#folders.has(folder)) return;
    try {
      this.#open(folder);
      this.#scan(folder, tell);
    } catch (error) {
      this.#forget(folder);
      // A folder can be gone again before it is watched.
      if (code(error) === "ENOENT") return;
      // Every folder after the first would say the same.
      if (code(error) === "ENOSPC") {
        if (this.#outOfWatchers) return;
        this.#outOfWatchers = true;
      }
      this.listeners.onError(error);
    }
  }

  #changed(path: string, event: string): void {
    this.listeners.onChange(relative(this.root, path));
    try {
      if (!lstatSync(path).isDirectory()) return;
      // A folder moved over a watched one has the same path, and its watcher still follows the old one.
      if (event === "rename") this.#forget(path);
      this.#add(path, true);
    } catch (error) {
      if (code(error) === "ENOENT") this.#forget(path);
    }
  }

  /** Stops watching a folder and those below it. */
  #forget(folder: string): void {
    for (const [path, watcher] of this.#folders) {
      if (path !== folder && !path.startsWith(`${folder}/`)) continue;
      watcher.close();
      this.#folders.delete(path);
    }
  }
}
