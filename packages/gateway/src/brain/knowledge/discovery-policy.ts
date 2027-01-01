// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export const KNOWLEDGE_DISCOVERY_POLICY = "knowledge-discovery-v1";

// Applied to coverage alias c. A published search gap has a deadline
// until the reconsideration finishes. Plain "considered" rows that
// lapse without such a gap still belong to ordinary discovery.
export const ORGANIZATION_RETRY_SQL = `c.phase='organization' AND
  (c.status IN ('gated','deferred','failed') OR
  (c.status='considered' AND c.retrieval_reconsidered=1 AND c.reconsider_at IS NOT NULL))`;
