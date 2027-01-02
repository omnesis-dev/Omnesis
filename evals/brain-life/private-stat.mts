// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Ownership and mode checks for the study's private scratch. POSIX reports an
// owner uid and permission bits, so both are checked there. Windows reports
// neither: every entry reads as uid 0, its permission bits reflect only the
// read-only attribute, and access is governed by the entry's ACL instead.
// On Windows these two checks therefore hold, while the callers' checks that
// apply everywhere (absolute, canonical, not a symlink, one link, the expected
// kind of entry) still refuse what they refuse on POSIX.

type Stat = { uid: number | bigint; mode: number | bigint };

const windows = () => process.platform === "win32";

/** True when the entry belongs to the calling user. */
export function callerOwns(stat: Stat): boolean {
  if (windows()) return true;
  const uid = process.getuid?.();
  return uid !== undefined && Number(stat.uid) === uid;
}

/** True when none of the given permission bits are set on the entry. */
export function modeLacks(stat: Stat, bits: number): boolean {
  return windows() || (Number(stat.mode) & bits) === 0;
}
