// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { AppEventName, Hello, HostCallName } from "./host.js";
import type { NodeKind } from "./nodes.js";

/** Both sides exchange one JSON object for each line. A different number means no conversation. */
export const PROTOCOL_VERSION = 1;

export type JsonObject = { readonly [name: string]: unknown };

/**
 * One change to the tree, applied in order. In an update, a null property returns to absent.
 * `events` lists the events something listens for, so a row without `activate` is not a button.
 */
export type PatchOperation =
  | {
      readonly op: "create";
      readonly node: number;
      readonly kind: NodeKind;
      /** Stable name for tests and assistive technology. */
      readonly name?: string;
      readonly props: JsonObject;
      readonly events: readonly string[];
      /** 0 for the root. */
      readonly parent: number;
      readonly slot: string;
      readonly index: number;
    }
  | {
      readonly op: "update";
      readonly node: number;
      /** Present when the name changed; null when the node no longer has one. */
      readonly name?: string | null;
      readonly props?: JsonObject;
      readonly events?: readonly string[];
    }
  | { readonly op: "move"; readonly node: number; readonly index: number }
  | { readonly op: "remove"; readonly node: number };

export type ToApplication =
  | {
      readonly type: "patch";
      /**
       * The last event taken into account. The application keeps text typed after it when a patch
       * carries an older value for the same field.
       */
      readonly seen: number;
      readonly operations: readonly PatchOperation[];
    }
  | {
      readonly type: "asset";
      readonly id: string;
      readonly mime: string;
      /** Base64. */
      readonly data: string;
    }
  /** Images nothing draws any more. One that is needed again is sent again. */
  | { readonly type: "release"; readonly ids: readonly string[] }
  | {
      readonly type: "host";
      readonly call: number;
      readonly method: HostCallName;
      readonly params: JsonObject;
    };

export type FromApplication =
  | ({ readonly type: "hello" } & Hello)
  | {
      readonly type: "event";
      readonly seq: number;
      readonly node: number;
      readonly name: string;
      readonly value?: unknown;
    }
  | { readonly type: "app"; readonly name: AppEventName; readonly value?: unknown }
  | { readonly type: "hostResult"; readonly call: number; readonly value?: unknown }
  | { readonly type: "hostError"; readonly call: number; readonly message: string };
