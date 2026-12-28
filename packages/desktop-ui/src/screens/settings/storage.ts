// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceIdentity } from "../../library/catalog.js";
import { isAbort, pathPart } from "../../library/api.js";
import { ui, type Children, type UiNode } from "../../runtime/element.js";
import { RecordingReview } from "../lifecycle/recording-review.js";
import {
  gibibytes,
  isActive,
  quotaBytes,
  retentionBars,
  retentionPreview,
  sourceBytes,
  storageSnapshot,
  type CleanupJob,
  type RetentionPreview,
  type StorageSnapshot,
} from "./storage-model.js";
import { keepsLibraryHere, libraryComputer, paced, Panel, unavailable, Work } from "./shared.js";
import type { App } from "../../app/app.js";
import type { SourceRow } from "../../library/library.js";

const MEASURING_MS = 3_000;
const IDLE_MS = 60_000;
/** Sources drawn by name in the picture of the space; the others are drawn together. */
const NAMED_SOURCES = 6;

const periods: readonly (number | null)[] = [null, 30, 90, 180, 365];

function periodName(days: number | null): string {
  switch (days) {
    case null:
      return "Keep everything";
    case 30:
      return "30 days";
    case 90:
      return "3 months";
    case 180:
      return "6 months";
    case 365:
      return "1 year";
    default:
      return `${days} days`;
  }
}

const targets = [
  { value: "backups", title: "Backups", words: "backups (the newest one stays)" },
  { value: "conversations", title: "Conversations", words: "conversations" },
  { value: "brain-transcripts", title: "Background notes", words: "background notes" },
] as const;
type Target = (typeof targets)[number]["value"];

/** In the unit of the limit from one of it on, so what is used and what is allowed compare. */
const limitSize = (formats: App["formats"], bytes: number): string =>
  bytes < 1024 ** 3 ? formats.bytes(bytes) : `${formats.number(Number(gibibytes(bytes)))} GiB`;

/** A new history rule the owner looks at before saving it. */
interface Draft {
  readonly sourceId: string;
  readonly days: number | null;
  readonly previous: number | null;
  readonly openedAt: Date;
}

/** A day as the date field writes it, on this computer's calendar. */
const dayText = (date: Date): string =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");

function threeMonthsAgo(): string {
  const date = new Date();
  date.setMonth(date.getMonth() - 3);
  return dayText(date);
}

/** The space the library takes, how large it may grow, and how much history it keeps. */
export class StoragePanel extends Panel {
  readonly #app: App;
  readonly #work = this.adopt(new Work());
  readonly #recordings: RecordingReview;
  #snapshot: StorageSnapshot | undefined;
  #failed = false;
  #reads = 0;
  /** The size field, while a limit is being chosen. */
  #limit: string | undefined;
  /** The owner turned the limit off, which shows until the library saved it. */
  #unlimited = false;
  #draft: Draft | undefined;
  #target: Target = "backups";
  #before = threeMonthsAgo();

  constructor(app: App) {
    super();
    this.#app = app;
    this.#recordings = this.adopt(new RecordingReview(app));
    this.every(
      1000,
      paced(
        () => (this.#moving ? MEASURING_MS : IDLE_MS),
        () => this.#load(),
      ),
    );
  }

  /** Whether the next answer is likely to differ. */
  get #moving(): boolean {
    const snapshot = this.#snapshot;
    return (
      !snapshot ||
      this.#failed ||
      snapshot.pressure.state === "unknown" ||
      !snapshot.logical ||
      [...snapshot.cleanupJobs, ...snapshot.trimJobs].some(isActive)
    );
  }

  async #load(): Promise<void> {
    const read = ++this.#reads;
    try {
      const snapshot = await this.#app.library.api.json("GET", "/admin/storage", storageSnapshot);
      if (this.disposed || read !== this.#reads) return;
      this.#show(snapshot);
    } catch (error) {
      if (this.disposed || read !== this.#reads || isAbort(error)) return;
      this.#failed = true;
      this.changed();
    }
  }

  #show(snapshot: StorageSnapshot): void {
    this.#reads++;
    this.#snapshot = snapshot;
    this.#failed = false;
    this.changed();
  }

  render(): Children {
    return [this.#recordings.card(), this.#storage()];
  }

  #storage(): Children {
    const snapshot = this.#snapshot;
    if (!snapshot) {
      return this.#failed
        ? unavailable("storage-status", "Storage details aren’t available right now.")
        : ui.skeleton({ shape: "rows", count: 5 });
    }
    return [
      this.#work.card(),
      this.#failed && unavailable("storage-status", "Storage details aren’t up to date."),
      this.#elsewhere(),
      !this.#failed && this.#pressure(snapshot),
      this.#sizeLimit(snapshot),
      this.#space(snapshot),
      this.#history(snapshot),
      this.#cleanup(snapshot),
    ];
  }

  // Space

  /** Whether there is room for what comes in, and what to do when there is not. */
  #pressure(snapshot: StorageSnapshot): UiNode | undefined {
    const { pressure } = snapshot;
    const amounts = this.#amounts(snapshot);
    const reasons = pressure.reasons ?? [];
    const disk = reasons.includes("disk-used") || reasons.includes("disk-reserve");
    const next = !reasons.includes("quota")
      ? disk
        ? `Free up space on the disk of ${libraryComputer(this.#app)}.`
        : "Check the free disk space and the size limit below."
      : disk
        ? "Free up disk space and check the size limit below."
        : "Raise the size limit or remove older history below.";
    if (pressure.state === "blocked") {
      return ui.statusCard({
        name: "storage-status",
        kind: "failed",
        title: "Collection is paused to protect storage",
        message: `Search still works. ${amounts} ${next}`,
      });
    }
    if (pressure.state === "warning") {
      return ui.statusCard({
        name: "storage-status",
        kind: "attention",
        title: "Storage is running low",
        message: `${amounts} ${next}`.trim(),
      });
    }
    if (pressure.state !== "normal") {
      return ui.statusCard({
        name: "storage-status",
        kind: "working",
        title: "Measuring storage…",
        message: amounts,
      });
    }
    return ui.statusCard({
      name: "storage-status",
      kind: "ready",
      title: "There’s room for new information",
      message: amounts,
    });
  }

  /** What the library takes of its limit and what the disk has left, as far as they were measured. */
  #amounts({ pressure, physical, policy }: StorageSnapshot): string {
    const { formats } = this.#app;
    const used = pressure.usageBytes ?? physical?.totalBytes;
    const free = (pressure.volumes ?? []).map(({ availableBytes }) => availableBytes);
    return [
      used !== undefined &&
        (policy.maxBytes != null
          ? `Using ${limitSize(formats, used)} of your ${limitSize(formats, policy.maxBytes)} limit.`
          : `Using ${formats.bytes(used)}.`),
      free.length > 0 &&
        `${formats.bytes(Math.min(...free))} free on the disk of ${libraryComputer(this.#app)}.`,
    ]
      .filter(Boolean)
      .join(" ");
  }

  /** Whose disk these sizes are about, when it is another computer's. */
  #elsewhere(): UiNode | undefined {
    if (keepsLibraryHere(this.#app)) return undefined;
    const place = libraryComputer(this.#app);
    return ui.text({
      name: "storage-elsewhere",
      tone: "secondary",
      text: `Your library is on ${place}, so these sizes are about its disk, not the one in ${this.#app.words.thisComputer}. Limits apply to all your devices.`,
    });
  }

  /** What takes the space, and how large the disk is, as far as they were measured. */
  #space(snapshot: StorageSnapshot): UiNode | undefined {
    const { formats } = this.#app;
    const used = snapshot.pressure.usageBytes ?? snapshot.physical?.totalBytes;
    const volumes = snapshot.pressure.volumes ?? [];
    if (used === undefined && volumes.length === 0) return undefined;
    const disk = `Disk of ${libraryComputer(this.#app)}`;
    return ui.card(
      { name: "storage-space", padded: true },
      used !== undefined && this.#picture(used, sourceBytes(snapshot)),
      volumes.map((volume, index) =>
        ui.text({
          name: `storage-disk-${index + 1}`,
          style: "caption",
          tone: "secondary",
          text: `${volumes.length > 1 ? `${disk}, volume ${index + 1}` : disk}: ${formats.bytes(volume.availableBytes)} free of ${formats.bytes(volume.totalBytes)}`,
        }),
      ),
    );
  }

  #picture(used: number, sizes: ReadonlyMap<string, number> | undefined): UiNode {
    const { formats } = this.#app;
    const known = [...(sizes ?? [])].filter(([, bytes]) => bytes > 0).sort(([, a], [, b]) => b - a);
    const named = known.slice(0, NAMED_SOURCES);
    const others = known.slice(NAMED_SOURCES).reduce((sum, [, bytes]) => sum + bytes, 0);
    const total = known.reduce((sum, [, bytes]) => sum + bytes, 0);
    const segment = (id: string, label: string, value: number) => ({
      id,
      label,
      value,
      valueLabel: formats.bytes(value),
    });
    return ui.meter({
      name: "storage-picture",
      label: "What your library uses",
      // Sizes measured at different moments can add up to more than the files take.
      total: Math.max(used, total),
      totalLabel: formats.bytes(used),
      legend: true,
      segments: [
        ...named.map(([id, bytes]) => segment(id, this.#sourceName(id), bytes)),
        ...(others > 0 ? [segment("other-sources", "Other sources", others)] : []),
        ...(used > total
          ? [
              segment(
                "everything-else",
                sizes ? "Everything else" : "Not measured by source yet",
                used - total,
              ),
            ]
          : []),
      ],
    });
  }

  /** A source's name, and what tells it apart when another source has the same name. */
  #sourceName(id: string): string {
    const nameOf = (source: string): string => sourceIdentity(this.#app, source).name;
    const name = nameOf(id);
    const sources = this.#app.library.sources ?? [];
    const source = sources.find((item) => item.id === id);
    const twins = sources.filter((item) => item.id !== id && nameOf(item.id) === name);
    if (!source || twins.length === 0) return name;
    const sameKind = twins.some(({ type }) => type === source.type);
    return `${name} · ${sameKind ? accountName(source) : nameOf(source.type)}`;
  }

  // Size limit

  #sizeLimit(snapshot: StorageSnapshot): UiNode {
    const { formats } = this.#app;
    const saved = snapshot.policy.maxBytes ?? undefined;
    const text =
      this.#limit ?? (saved === undefined || this.#unlimited ? undefined : gibibytes(saved));
    const bytes = text === undefined ? undefined : quotaBytes(text);
    const rule = snapshot.pressure.policy;
    const busy = this.#work.is("limit");
    const changed = bytes !== undefined && text !== (saved && gibibytes(saved));
    const save = (): void => {
      if (changed) void this.#saveLimit(bytes);
    };
    const choose = (limited: boolean): void => {
      if (limited === (text !== undefined)) return;
      this.#limit = limited ? (saved === undefined ? "50" : gibibytes(saved)) : undefined;
      this.#unlimited = !limited && (busy || saved !== undefined);
      this.changed();
      // While a limit is being saved, turning it off follows that.
      if (this.#unlimited && !busy) void this.#saveLimit(null);
    };
    return ui.group(
      {
        title: "Size limit",
        description: rule
          ? `Omnesis always pauses collection before the disk is ${formats.number(rule.maxDiskUsedPercent)}% full or has less than ${formats.bytes(rule.minFreeBytes)} free.`
          : "Omnesis always keeps some free space on the disk.",
      },
      ui.row({
        key: "limit",
        title: "Library size",
        subtitle:
          text === undefined
            ? "Uses free disk space as needed."
            : "Collection pauses at this size.",
        busy: busy && text === undefined,
        trailing: ui.tabs({
          name: "storage-limit",
          style: "segments",
          selected: text === undefined ? "none" : "limit",
          items: [
            { id: "none", title: "No Limit" },
            { id: "limit", title: "Limit" },
          ],
          onSelect: (choice) => choose(choice === "limit"),
        }),
      }),
      text !== undefined &&
        ui.textRow({
          name: "storage-limit-size",
          label: "Largest size, in GiB",
          input: "number",
          value: text,
          disabled: busy,
          ...(bytes === undefined ? { error: "Enter a size in GiB, for example 50." } : {}),
          onChange: (value) => {
            this.#limit = value;
            this.changed();
          },
          onSubmit: save,
          trailing: ui.button({
            name: "storage-save-limit",
            title: "Save Limit",
            ...(changed ? { style: "suggested" as const } : {}),
            busy,
            disabled: !changed,
            onActivate: save,
          }),
        }),
    );
  }

  async #saveLimit(maxBytes: number | null): Promise<void> {
    const chosen = this.#limit;
    await this.#work.run("limit", "Omnesis couldn’t save the limit. Try again.", async () => {
      const snapshot = await this.#app.library.api.json(
        "PATCH",
        "/admin/storage/policy",
        storageSnapshot,
        { body: { maxBytes } },
      );
      if (this.disposed) return;
      if (this.#limit === chosen) this.#limit = undefined;
      this.#show(snapshot);
    });
    if (this.disposed) return;
    if (maxBytes !== null && this.#unlimited && this.#snapshot?.policy.maxBytes) {
      return this.#saveLimit(null);
    }
    this.#unlimited = false;
    this.changed();
  }

  // History

  #history(snapshot: StorageSnapshot): UiNode | undefined {
    const sources = this.#app.library.sources ?? [];
    if (sources.length === 0) return undefined;
    const sizes = sourceBytes(snapshot);
    return ui.group(
      {
        title: "History from each source",
        description:
          "This changes only what Omnesis keeps. The original app or service is not touched.",
      },
      sources.map((source) => [
        this.#retention(source, snapshot, sizes),
        this.#draft?.sourceId === source.id && this.#review(this.#draft, snapshot),
      ]),
    );
  }

  #retention(
    source: SourceRow,
    snapshot: StorageSnapshot,
    sizes: ReadonlyMap<string, number> | undefined,
  ): UiNode {
    const { id } = source;
    const current = keptDays(snapshot, id);
    const { icon } = sourceIdentity(this.#app, id);
    const removing = snapshot.trimJobs.some((job) => job.sourceId === id && isActive(job));
    const bytes = sizes?.get(id) ?? 0;
    const size = bytes > 0 ? this.#app.formats.bytes(bytes) : undefined;
    const subtitle = removing ? "Removing older history…" : size;
    const draft = this.#draft?.sourceId === id ? this.#draft : undefined;
    const choices = periods.includes(current) ? periods : [...periods, current];
    return ui.selectRow({
      name: `storage-retention-${id}`,
      title: this.#sourceName(id),
      icon,
      ...(subtitle ? { subtitle } : {}),
      value: String(draft ? draft.days : current),
      options: choices.map((days) => ({ value: String(days), title: periodName(days) })),
      busy: this.#work.is(`retention-${id}`),
      onChange: (value) => {
        const days = value === "null" ? null : Number(value);
        this.#draft =
          days === current
            ? undefined
            : { sourceId: id, days, previous: current, openedAt: new Date() };
        this.changed();
      },
    });
  }

  #review(draft: Draft, snapshot: StorageSnapshot): UiNode {
    const elsewhere = keptDays(snapshot, draft.sourceId) !== draft.previous;
    const busy = this.#work.is(`retention-${draft.sourceId}`);
    return ui.card(
      { name: "storage-retention-preview", key: `review-${draft.sourceId}`, padded: true },
      ui.text({
        text: `Current limit · ${periodName(draft.previous)}`,
        style: "caption",
        tone: "secondary",
      }),
      elsewhere
        ? ui.text({
            name: "storage-retention-changed",
            tone: "warning",
            text: "This was changed on another device. Cancel and choose again.",
          })
        : this.#preview(
            draft,
            this.#failed
              ? undefined
              : retentionPreview(snapshot, draft.sourceId, draft.days, draft.openedAt),
          ),
      ui.stack(
        { direction: "horizontal", justify: "end" },
        ui.button({
          name: "storage-retention-cancel",
          title: "Cancel",
          disabled: busy,
          onActivate: () => {
            this.#draft = undefined;
            this.changed();
          },
        }),
        ui.button({
          name: "storage-review-retention",
          title: draft.days === null ? "Keep Everything…" : "Review Change…",
          style: "suggested",
          busy,
          disabled: elsewhere || this.#failed,
          onActivate: () => void this.#saveRetention(draft),
        }),
      ),
    );
  }

  #preview(draft: Draft, preview: RetentionPreview | undefined): Children {
    const { formats } = this.#app;
    if (draft.days === null) {
      return ui.text({
        text: "Omnesis keeps everything still in your library. History already removed doesn’t come back.",
      });
    }
    if (!preview?.cutoff) {
      return ui.text({
        name: "storage-retention-unknown",
        tone: "secondary",
        text: "Omnesis hasn’t measured this source month by month, so it can’t say how much space this would save.",
      });
    }
    const bars = retentionBars(preview.months);
    const period = (key: string): string =>
      key.length === 4
        ? key
        : formats.date(`${key}-15T00:00:00Z`, {
            month: "short",
            year: "numeric",
            timeZone: "UTC",
          });
    return [
      ui.text({
        name: "storage-retention-summary",
        text:
          preview.removable === 0
            ? `Nothing here is known to be from before ${formats.date(preview.cutoff)}. History is removed as it gets that old.`
            : `This removes history before ${formats.date(preview.cutoff)}, about ${formats.bytes(preview.removable)}.`,
      }),
      bars.length > 1 &&
        ui.histogram({
          name: "storage-retention-months",
          label: "Size by month. What this removes is marked.",
          height: 110,
          bars: bars.map(({ period: key, bytes, removed }, index) => ({
            value: bytes,
            removed,
            tooltip: `${period(key)}: ${formats.bytes(bytes)}`,
            ...(index === 0 || index === bars.length - 1 ? { label: period(key) } : {}),
          })),
        }),
      ui.facts({
        name: "storage-retention-amounts",
        items: [
          { label: "Keep", value: formats.bytes(preview.kept) },
          { label: "Estimated removal", value: formats.bytes(preview.removable) },
          ...(preview.uncertain > 0
            ? [{ label: "Uncertain", value: formats.bytes(preview.uncertain) }]
            : []),
        ],
      }),
      ui.text({
        style: "caption",
        tone: "secondary",
        text: [
          preview.uncertain > 0
            ? "“Uncertain” is the month where the limit falls and items without a reliable date."
            : "",
          preview.partial ? "The search index isn’t included." : "",
          "Protected items stay. The disk may show the space later, because Omnesis reuses it first.",
        ]
          .filter(Boolean)
          .join(" "),
      }),
    ];
  }

  async #saveRetention(draft: Draft): Promise<void> {
    const name = this.#sourceName(draft.sourceId);
    const period = periodName(draft.days);
    const agreed = await this.#app.nav.confirm(
      draft.days === null
        ? {
            name: "storage-confirm-retention",
            title: `Keep all history from ${name}?`,
            message: `Omnesis stops removing history from ${name}. History already removed doesn’t come back.`,
            action: "Keep Everything",
          }
        : {
            name: "storage-confirm-retention",
            title: `Remove history older than ${period}?`,
            message: `Omnesis removes what it saved from ${name} older than ${period}, now and from then on. The original app keeps its own copy. This can’t be undone.`,
            action: "Remove Older History",
            destructive: true,
          },
    );
    if (!agreed || this.disposed) return;
    const snapshot = this.#snapshot;
    // The limit may have changed on another device while the question was open.
    if (!snapshot || this.#failed || keptDays(snapshot, draft.sourceId) !== draft.previous) {
      this.changed();
      return;
    }
    await this.#work.run(
      `retention-${draft.sourceId}`,
      `Omnesis couldn’t change how much history from ${name} it keeps. Try again.`,
      async () => {
        const next = await this.#app.library.api.json(
          "PATCH",
          "/admin/storage/retention",
          storageSnapshot,
          { body: { sourceId: draft.sourceId, maxAgeDays: draft.days } },
        );
        if (this.disposed) return;
        if (this.#draft === draft) this.#draft = undefined;
        this.#show(next);
      },
    );
  }

  // Removing older history

  #cleanup(snapshot: StorageSnapshot): UiNode {
    const cutoff = startOfDay(this.#before);
    const valid = cutoff !== undefined && cutoff.getTime() <= Date.now();
    return ui.group(
      { title: "Remove older history" },
      ui.selectRow({
        name: "storage-cleanup-target",
        title: "What to remove",
        value: this.#target,
        options: targets.map(({ value, title }) => ({ value, title })),
        onChange: (value) => {
          this.#target = value as Target;
          this.changed();
        },
      }),
      ui.textRow({
        name: "storage-cleanup-before",
        label: "Older than",
        input: "date",
        value: this.#before,
        ...(valid
          ? { help: `Everything from before ${this.#app.formats.date(cutoff)}` }
          : { error: "Choose a day in the past." }),
        onChange: (value) => {
          this.#before = value;
          this.changed();
        },
      }),
      ui.stack(
        { direction: "horizontal" },
        ui.button({
          name: "storage-review-cleanup",
          title: "Review Cleanup…",
          busy: this.#work.is("cleanup"),
          disabled: !valid,
          onActivate: () => valid && void this.#startCleanup(cutoff),
        }),
      ),
      snapshot.cleanupJobs.map((job) => this.#job(job)),
    );
  }

  #job(job: CleanupJob): UiNode {
    const { formats } = this.#app;
    const active = isActive(job);
    const done = job.state === "completed" && !job.hasPendingRemoval;
    const what = targets.find(({ value }) => value === job.target)?.title ?? "Older history";
    const counts = `${formats.number(job.removed)} removed, ${formats.number(job.protected)} kept for safety`;
    return ui.row({
      name: `storage-job-${job.id}`,
      title: what,
      subtitle:
        job.hasPendingRemoval && !active ? `${counts}. Some items still have to go.` : counts,
      icon: { symbol: "delete" },
      status: active
        ? { kind: "working", label: "Running" }
        : done
          ? { kind: "ready", label: "Done" }
          : job.state === "cancelled"
            ? { kind: "off", label: "Stopped" }
            : { kind: "attention", label: "Not finished" },
      trailing:
        active &&
        ui.button({
          name: `storage-stop-${job.id}`,
          title: "Stop",
          busy: this.#work.is(`stop-${job.id}`),
          onActivate: () => void this.#stop(job.id),
        }),
    });
  }

  async #startCleanup(cutoff: Date): Promise<void> {
    const target = targets.find(({ value }) => value === this.#target)!;
    const agreed = await this.#app.nav.confirm({
      name: "storage-confirm-cleanup",
      title: "Permanently remove older history?",
      message: `Removes ${target.words} from before ${this.#app.formats.date(cutoff)}. This can’t be undone.`,
      action: "Remove Older History",
      destructive: true,
    });
    if (!agreed || this.disposed) return;
    await this.#work.run("cleanup", "The removal didn’t start. Try again.", async () => {
      await this.#app.library.api.send("POST", "/admin/storage/cleanup/jobs", {
        body: {
          target: target.value,
          before: cutoff.toISOString(),
          ...(target.value === "backups" ? { keepNewest: true } : {}),
        },
      });
      await this.#load();
    });
  }

  async #stop(id: string): Promise<void> {
    await this.#work.run(
      `stop-${id}`,
      "Omnesis couldn’t stop the removal. Try again.",
      async () => {
        await this.#app.library.api.send(
          "POST",
          `/admin/storage/cleanup/jobs/${pathPart(id)}/cancel`,
          { body: {} },
        );
        await this.#load();
      },
    );
  }
}

const keptDays = (snapshot: StorageSnapshot, sourceId: string): number | null =>
  snapshot.retention.find((rule) => rule.sourceId === sourceId)?.maxAgeDays ?? null;

const accountName = (source: SourceRow): string => source.account?.label ?? source.accountId;

/** The moment a day from the date field begins here, or undefined for something else. */
function startOfDay(text: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const date = new Date(`${text}T00:00:00`);
  return Number.isNaN(date.getTime()) || dayText(date) !== text ? undefined : date;
}
