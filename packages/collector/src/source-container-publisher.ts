// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger, toErrorMessage } from "@omnesis/core";
import { FilterListPublisher, newFilterListCycle } from "./filter-list-publisher.js";
import type { CommittedPage, FilterListCycle } from "./filter-list-publisher.js";
import type { GatewayClient } from "@omnesis/source-sdk";
import type { SourceId } from "@omnesis/types";
import type { RegisteredSource } from "./sync-engine-types.js";

const log = createLogger("collector:sync").child("source-containers");
type ContainerState = NonNullable<
  Awaited<ReturnType<NonNullable<GatewayClient["getSourceContainerListState"]>>>
>;
export interface SourceContainerCycle {
  publication: FilterListCycle;
  state?: ContainerState | null;
}
export function newSourceContainerCycle(): SourceContainerCycle {
  return { publication: newFilterListCycle() };
}

/** Publish only navigation trees on gateways whose access-filter publisher is inactive. */
export class SourceContainerPublisher {
  private readonly states = new Map<SourceId, ContainerState>();
  private readonly publisher: FilterListPublisher;
  constructor(
    private readonly gateway: Pick<
      GatewayClient,
      "getSourceContainerListState" | "getFilterListDigests" | "upsertWithCursor"
    >,
  ) {
    this.publisher = new FilterListPublisher({
      getFilterListDigests: async (id) => this.states.get(id)?.digests,
      upsertWithCursor: (args) => gateway.upsertWithCursor(args),
    });
  }

  async publish(
    source: Pick<RegisteredSource, "id" | "providerId" | "instance" | "containerFields">,
    page: CommittedPage,
    cycle: SourceContainerCycle,
  ): Promise<void> {
    if (
      !source.containerFields?.length ||
      !source.instance.filterLists ||
      !page.holder ||
      !this.gateway.getSourceContainerListState
    )
      return;
    try {
      if (cycle.state === undefined) {
        const filterDigests = await this.gateway.getFilterListDigests?.(source.id);
        cycle.state =
          filterDigests === undefined
            ? ((await this.gateway.getSourceContainerListState(source.id)) ?? null)
            : null;
      }
      if (!cycle.state) return;
      const fields = new Set(cycle.state.fields);
      const filterLists = Object.fromEntries(
        Object.entries(source.instance.filterLists).filter(([field]) => fields.has(field)),
      );
      if (Object.keys(filterLists).length === 0) return;
      this.states.set(source.id, cycle.state);
      // The bounded publisher consumes only filterLists from this instance view.
      await this.publisher.publish(
        { ...source, instance: { ...source.instance, filterLists } },
        page,
        cycle.publication,
      );
    } catch (error) {
      log.warn(`Could not publish source containers for ${source.id}: ${toErrorMessage(error)}`);
    } finally {
      this.states.delete(source.id);
    }
  }
}
