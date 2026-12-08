// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

export type ManagedItem =
  | { kind: "device"; id: string }
  | { kind: "account-link" }
  | { kind: "config"; key: string }
  | { kind: "runtime" };

export interface ManagedInstallation {
  managerId?: string;
  by: string;
  owns: ManagedItem[];
}

export function setManagedInstallation(managed: unknown): void;
export function managedInstallation(): ManagedInstallation | null;
export function useManagedInstallation(): ManagedInstallation | null;
export function managedReason(managed: ManagedInstallation | null): string;
export function keepsDevicePaired(managed: ManagedInstallation | null, deviceId: string): boolean;
export function keepsAccountLinked(managed: ManagedInstallation | null): boolean;
