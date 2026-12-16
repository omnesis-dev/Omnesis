// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// eslint-disable-next-line no-restricted-imports -- the eval uses the collector's isolated gateway harness
import type { PushDocumentInput } from "../../packages/collector/src/e2e/synth-harness.js";

import type { AnalyticsTableSchema } from "@omnesis/source-sdk";

export type Arrival = { at: string } & (
  | { doc: PushDocumentInput & { externalId: string } }
  | {
      table: string;
      schema?: AnalyticsTableSchema;
      row: Record<string, unknown>;
      sourceId: string;
      primaryKey: string[];
    }
);
export interface Expected {
  at: string;
  withinMs?: number;
  evidence?: string[];
  subject?: string;
}
export interface Case {
  id: string;
  family?: string;
  request: string;
  tags: string[];
  expected: Expected[];
  variants?: Record<string, Expected[]>;
  frontier?: boolean;
  once?: boolean;
  paraphrases?: string[];
}
export interface World {
  owner: { name: string; emails: string[] };
  start: string;
  end: string;
  events: Arrival[];
  cases: Case[];
  variants?: Record<string, Arrival[]>;
}
