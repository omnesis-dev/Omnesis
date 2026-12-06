// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { getAnswerBoundary } from "./answer-boundary.js";
import type { CorpusAuthorization } from "../access/corpus-authorization.js";
import type { AnswerService } from "../privacy/answer-service.js";

import type { WatchRefusalCandidate } from "../subscriptions/connection-watches.js";

/** Compilation reads the whole corpus, so a restricted source grant cannot project its prose. */
export function watchRefusalAnswerProjection(input: {
  service: AnswerService;
  ownerId: string;
  authorization: CorpusAuthorization;
}) {
  if (input.authorization.restricted) return null;
  return {
    async prepareRefusalAnswer(candidate: WatchRefusalCandidate): Promise<string> {
      const requestKey = createHash("sha256")
        .update(JSON.stringify([candidate.watchId, candidate.requestId, candidate.candidate]))
        .digest("hex");
      const answer = await input.service.answerCandidate(
        {
          ownerId: input.ownerId,
          question: `Why could this requested watch not be compiled? ${candidate.condition}`,
          clientRequestId: `watch-refusal:${requestKey}`,
          workflowName: "Watch compilation explanation",
          workflowPurpose:
            candidate.purpose ?? "Explain why the requested watch could not be compiled.",
          approvalMode: "never",
          corpusAuthorization: input.authorization,
        },
        { answer: candidate.candidate.slice(0, 4_000), citations: [] },
      );
      return answer.taskId;
    },
    async readRefusalAnswer(taskId: string): Promise<string | null> {
      const { response } = await getAnswerBoundary(input.service, taskId, input.ownerId, "/mcp");
      return response.status === "released" || response.status === "released_with_reductions"
        ? response.answer
        : null;
    },
  };
}
