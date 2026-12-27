// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { namedPagesNote, renderKnowledgePageDirectory } from "./page-directory.js";
import { renderKnowledgeRootContext } from "./root-context.js";
import type { ReadPort } from "../../scheduler/read-port.js";

/**
 * The maintained pages a system prompt opens with. Each is judged against every
 * source its pages cite, so the gateway renders them on its read worker.
 */
export const KNOWLEDGE_CONTEXT_READS = {
  knowledgeRootContext: renderKnowledgeRootContext,
  knowledgePageDirectory: renderKnowledgePageDirectory,
  knowledgePageNote: namedPagesNote,
};
export type KnowledgeContextReads = ReadPort<typeof KNOWLEDGE_CONTEXT_READS>;
