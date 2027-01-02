// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { ACCESS_SUMMARY_READS } from "../access/summary-reads.js";
import { PICTURE_DOCUMENT_READS } from "../data/picture-documents.js";
import { SEARCH_FILTER_READS } from "../search/filter-reads.js";
import { DOCUMENT_VERSION_READS } from "../data/document-version-reads.js";
import { RESTORER_SNAPSHOT_READS } from "../absence/restorer-snapshot.js";
import { SOURCE_FILTER_READS } from "../access/source-filter-editor.js";
import { FILTER_VALUE_READS } from "../access/filter-values.js";
import { ANSWER_HISTORY_READS } from "../privacy/context-reads.js";
import { STORAGE_READS } from "../storage/reads.js";
import { STATUS_CACHE_READS } from "../http/services/status-cache-reads.js";
import { ANALYTICS_REPLICA_READS } from "../http/services/analytics-replica-reads.js";
import { KNOWLEDGE_CONTEXT_READS } from "../brain/knowledge/context-reads.js";
import { KNOWLEDGE_ENGINE_READS } from "../brain/knowledge/selection-reads.js";
import { COLLISION_SWEEP_READS } from "../brain/rhythm/collision-sweep-reads.js";
import { RESOLVED_TASK_READS } from "../brain/tasks/resolved-lookup.js";
import { BRAIN_ADMIN_READS } from "../brain/admin-reads.js";
import { SOURCE_BROWSE_READS } from "../agent/source-browse-reads.js";
import { INVESTIGATION_READS } from "../watch/investigation-tools.js";
import { mergeReadPorts } from "./read-port.js";

/**
 * Every read port the io worker serves (`read-port.ts`). `io-handlers.ts` and
 * `io-ops.ts` register this whole set, so a new port is one argument here.
 */
export const IO_READS = mergeReadPorts(
  ACCESS_SUMMARY_READS,
  SOURCE_BROWSE_READS,
  DOCUMENT_VERSION_READS,
  PICTURE_DOCUMENT_READS,
  SEARCH_FILTER_READS,
  RESTORER_SNAPSHOT_READS,
  STORAGE_READS,
  STATUS_CACHE_READS,
  SOURCE_FILTER_READS,
  FILTER_VALUE_READS,
  ANSWER_HISTORY_READS,
  KNOWLEDGE_ENGINE_READS,
  KNOWLEDGE_CONTEXT_READS,
  ANALYTICS_REPLICA_READS,
  COLLISION_SWEEP_READS,
  BRAIN_ADMIN_READS,
  RESOLVED_TASK_READS,
  INVESTIGATION_READS,
);
