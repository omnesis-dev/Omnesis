// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A local clock hour on the instant's calendar day, including DST transitions. */
export function localHour(instant: number, hour: number): number {
  const date = new Date(instant);
  date.setHours(hour, 0, 0, 0);
  return date.getTime();
}

/**
 * The local calendar day (`YYYY-MM-DD`) of an instant: the day the gateway, a
 * child of this process sharing its time zone, files a task resolution under.
 */
export function localDay(instant: number): string {
  const date = new Date(instant);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
