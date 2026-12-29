// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Options of a feature the connected gateway may have off. Help cannot ask the
 * gateway, so it never lists them, and neither does the refusal of another
 * option; the command itself refuses one while its feature is off.
 */

import type { ArgsDef, CommandDef } from "citty";

/** Declare an option that is parsed like any other and never listed. */
export function hiddenOption<T extends ArgsDef[string]>(definition: T): T {
  return { ...definition, hidden: true };
}

export function isHiddenOption(definition: ArgsDef[string]): boolean {
  return (definition as { hidden?: boolean }).hidden === true;
}

/** `command` as its help renders it. */
export function withoutHiddenOptions(command: CommandDef): CommandDef {
  const args = command.args;
  if (!args || typeof args === "function" || args instanceof Promise) return command;
  const listed = Object.entries(args as ArgsDef).filter(
    ([, definition]) => !isHiddenOption(definition),
  );
  return { ...command, args: Object.fromEntries(listed) };
}
