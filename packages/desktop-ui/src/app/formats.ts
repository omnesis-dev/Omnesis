// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The interface is in English wherever it runs, so dates and "2 hours ago" are too. How they are
 * written still follows the region of the system.
 */
export function interfaceLocale(system: string): string {
  try {
    const locale = new Intl.Locale(system);
    if (locale.language === "en") return system;
    const { region } = locale.maximize();
    return region ? `en-${region}` : "en";
  } catch {
    return "en";
  }
}

/** Dates, numbers and sizes the way a locale writes them. */
export class Formats {
  readonly locale: string;
  readonly #timeZone: string;
  readonly #relative: Intl.RelativeTimeFormat;
  /** What the owner chose for the system's clock, which can differ from what the locale does. */
  readonly #hours: Intl.DateTimeFormatOptions;

  constructor(locale: string, timeZone: string, clock24?: boolean) {
    this.#hours = clock24 === undefined ? {} : { hourCycle: clock24 ? "h23" : "h12" };
    this.locale = locale;
    this.#timeZone = timeZone;
    this.#relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  }

  number(value: number, options?: Intl.NumberFormatOptions): string {
    return new Intl.NumberFormat(this.locale, options).format(value);
  }

  bytes(value: number): string {
    const units = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;
    let amount = value;
    let unit = 0;
    while (amount >= 1000 && unit < units.length - 1) {
      amount /= 1000;
      unit++;
    }
    return this.number(amount, {
      style: "unit",
      unit: units[unit]!,
      unitDisplay: unit === 0 ? "long" : "short",
      maximumFractionDigits: unit < 2 || amount >= 100 ? 0 : 1,
    });
  }

  /** In units of 1024, which a library's size limit is given in. */
  binaryBytes(value: number): string {
    const units = ["B", "KiB", "MiB", "GiB", "TiB"] as const;
    let amount = Math.max(0, value);
    let unit = 0;
    while (amount >= 1024 && unit < units.length - 1) {
      amount /= 1024;
      unit++;
    }
    return `${this.number(amount, { maximumFractionDigits: unit === 0 ? 0 : 1 })} ${units[unit]!}`;
  }

  date(value: Date | number | string, options?: Intl.DateTimeFormatOptions): string {
    return new Intl.DateTimeFormat(this.locale, {
      timeZone: this.#timeZone,
      ...this.#hours,
      ...(options ?? { dateStyle: "medium" }),
    }).format(new Date(value));
  }

  dateTime(value: Date | number | string): string {
    return this.date(value, { dateStyle: "medium", timeStyle: "short" });
  }

  time(value: Date | number | string): string {
    return this.date(value, { timeStyle: "short" });
  }

  /** "5 minutes ago", and the date once that says more. */
  relative(value: Date | number | string, now: number = Date.now()): string {
    const seconds = Math.round((new Date(value).getTime() - now) / 1000);
    const size = Math.abs(seconds);
    // The formatter's own "now" doesn't complete a sentence such as "Backed up now".
    if (size < 45) return "just now";
    if (size < 3600) return this.#relative.format(Math.round(seconds / 60), "minute");
    if (size < 86_400) return this.#relative.format(Math.round(seconds / 3600), "hour");
    if (size < 7 * 86_400) return this.#relative.format(Math.round(seconds / 86_400), "day");
    return this.date(value);
  }
}
