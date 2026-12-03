// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export const SUPPORTED_NODE_RANGE = ">=24.22.1 <25 || >=26.12.1";

/** Dependency-free qualification before configuration or application code evaluates. */
export function assertNodeRuntimeSupported(version: string = process.versions.node): void {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);
  if (match) {
    const [, majorText, minorText, patchText] = match;
    const major = Number(majorText),
      minor = Number(minorText),
      patch = Number(patchText);
    if (
      (major === 24 && (minor > 22 || (minor === 22 && patch >= 1))) ||
      (major === 26 && (minor > 12 || (minor === 12 && patch >= 1))) ||
      major > 26
    )
      return;
  }
  throw new Error(
    `Node ${version} is unsupported. Omnesis requires Node ${SUPPORTED_NODE_RANGE}. Upgrade Node in this command or service runtime, then retry.`,
  );
}
