// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Select an eligible firing received by the loopback trigger stand-in. */
export function taskFiringTarget(isEligible: (id: string) => Promise<boolean>) {
  let firingId: string | undefined;
  return {
    get firingId() {
      return firingId;
    },
    async matches(text: string): Promise<boolean> {
      const id = /firingId "([^"]+)"/u.exec(text)?.[1];
      if (id === undefined) return false;
      if (firingId !== undefined) return id === firingId;
      if (!(await isEligible(id))) return false;
      // Eligibility reads may interleave; the first accepted response owns the script.
      firingId ??= id;
      return id === firingId;
    },
  };
}
