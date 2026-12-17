// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { sourceIdAddresses } from "@omnesis/types";
import { nodeInputs, type DocumentSourceNode, type WatchNode } from "../dsl/schema.js";
import { canonicalHandle, type Binding } from "../journal/binding.js";
import { sourceIdsOf, type ValidationContext } from "./context.js";

export function checkBinding(
  ctx: ValidationContext,
  node: DocumentSourceNode,
  bind: Binding,
  path: string,
): void {
  const reject = (reason: string) =>
    ctx.diag.error("IDENTITY_BINDING_INVALID", `${path}/filter/bind`, reason);
  if (node.type === "source.document_item") {
    if (bind.role !== "item_author") {
      reject(
        "An item binds its own item_author. A participant in the document need not have written this item.",
      );
      return;
    }
    for (const id of sourceIdsOf(node)) {
      if (!ctx.ontology.source(id)?.profile.items?.authored)
        reject(`'${id}' does not declare item authors.`);
    }
  } else if (bind.role === "item_author") {
    reject("A document cannot name an item's author. Use source.document_item.");
  } else {
    for (const id of sourceIdsOf(node)) {
      const profile = ctx.ontology.source(id)?.profile;
      if (node.recall && profile?.items)
        reject(
          "A document handle cannot establish who wrote its individual items. Match item_author on source.document_item.",
        );
      const roles: readonly string[] = profile?.personRoles ?? [];
      if (!roles.includes(bind.role)) reject(`'${id}' does not declare the '${bind.role}' role.`);
    }
    if (node.filter.people?.some((person) => person.role === bind.role)) {
      reject(
        "Use one predicate for the bound role. Resolved people and reported addresses are independent evidence.",
      );
    }
  }

  const account = bind.sourceId;
  if (bind.kind === "lid" && bind.value !== undefined) {
    if (!account || !sourceIdsOf(node).some((id) => sourceIdAddresses(id, account)))
      reject(
        "A literal platform identifier requires bind.sourceId naming its exact account within the filtered sources.",
      );
  } else if (account !== undefined) {
    reject("Only a literal platform identifier uses bind.sourceId.");
  }

  if (bind.value !== undefined) {
    if (!canonicalHandle(bind.kind, bind.value))
      reject(
        "Supply an exact email address, E.164 phone number or platform identifier of the declared kind.",
      );
    return;
  }

  if (ctx.watch.sink.input === node.id) reject(KEY_REQUIRED);
}

const KEY_REQUIRED =
  "Without an exact value, project $e.binding and use that output on every outgoing edge as a key component or a collection member.";

/**
 * A missing value cannot silently widen a named-person watch to everybody.
 * Every edge out of a dynamic bind must address an instance or member by that handle.
 * An email hash and a phone hash are both strings, but can never meet.
 */
export function checkBindingKeys(ctx: ValidationContext, node: WatchNode, path: string): void {
  const kinds = new Map<string, Binding["kind"]>();
  for (const [id, edge] of Object.entries(nodeInputs(node))) {
    const source = ctx.nodes.get(id);
    if (source?.type !== "source.document_event" && source?.type !== "source.document_item")
      continue;
    const bind = source.filter.bind;
    if (!bind) continue;
    const projected = Object.entries(source.output_map ?? {})
      .filter(([, expr]) => expr.trim() === "$e.binding")
      .map(([name]) => "." + name);
    let keyed =
      node.type === "stateful.collection" &&
      edge.role === "arm" &&
      projected.includes(node.member.trim());
    const keyPath = `${path}/inputs/${id}/key`;
    for (const [component, expression] of Object.entries(edge.key ?? {})) {
      if (!projected.includes(expression.trim())) continue;
      keyed = true;
      const other = kinds.get(component);
      if (other !== undefined && other !== bind.kind) {
        ctx.diag.error(
          "IDENTITY_BINDING_INVALID",
          `${keyPath}/${component}`,
          `The '${component}' key joins a ${other} to a ${bind.kind}. Bind the same identifier kind on both edges.`,
        );
      }
      kinds.set(component, bind.kind);
    }
    if (!keyed && bind.value === undefined)
      ctx.diag.error("IDENTITY_BINDING_INVALID", keyPath, KEY_REQUIRED);
  }
}
