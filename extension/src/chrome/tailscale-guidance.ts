// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A hostname hint only: public Funnel addresses also use the ts.net domain. */
export function isLikelyTailscaleAddress(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.replace(/\.$/, "").endsWith(".ts.net");
  } catch {
    return false;
  }
}
