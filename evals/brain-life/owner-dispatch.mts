// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { bindFreshContext, dispatchContext, type TurnInput } from "@omnesis/agent/src/backend.js";
import { SourcePassageDelivery } from "@omnesis/agent/src/source-passage-delivery.js";
import type { SendOptions } from "@omnesis/agent";

// The passage studies isolate the owner's addition to a single turn.
// Count and generation each bind anew. Only a completed generation
// confirms receipt, even if the preview and both bindings are identical.
export function ownerDispatch(
  context: Awaited<ReturnType<NonNullable<SendOptions["prepareContext"]>>>,
  text: string,
  turn: Pick<TurnInput, "sessionId" | "messageId">,
  signal: AbortSignal,
) {
  const dispatch: NonNullable<TurnInput[typeof dispatchContext]> = {
    guardStart: context.guardStart,
    sourcePassages: context.sourcePassages,
    read(guard, mode) {
      const { systemPromptSection = "", modelNote = "" } = guard?.readSections?.(mode) ?? context;
      return {
        systemPrompt: systemPromptSection,
        userMessage: modelNote ? text + "\n\n" + modelNote : text,
        modelNote,
      };
    },
  };
  const delivery = new SourcePassageDelivery({
    ...turn,
    ...dispatch.read(),
    caller: { kind: "operator" },
    history: [],
    tools: [],
    [dispatchContext]: dispatch,
  });
  return {
    async bind(stage: "count" | "generate") {
      const { guard, prompt: sections } = await bindFreshContext(dispatch, signal);
      const { systemPrompt: base, modelNote = "" } = sections;
      const prompt = delivery.bind(base, stage);
      if (!guard?.()) throw Error("No stable prompt");
      return { guard, base, prompt, modelNote };
    },
    confirm: (sent: boolean) => delivery.confirm(sent, signal),
  };
}
