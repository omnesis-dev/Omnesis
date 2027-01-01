// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { execFileSync } from "node:child_process";

// Exceed the one MiB child-process default without creating thousands of
// files on disk. These tracked assets precede the text inputs in Git order.
export function addLargeGitIndex(cwd) {
  const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd,
    input: "",
    encoding: "utf8",
  }).trim();
  const stem = "assets/" + "a".repeat(170);
  const input = Array.from(
    { length: 6000 },
    (_, i) => "100644 " + blob + "\t" + stem + i + ".png\n",
  ).join("");
  execFileSync("git", ["update-index", "--index-info"], { cwd, input });
}
