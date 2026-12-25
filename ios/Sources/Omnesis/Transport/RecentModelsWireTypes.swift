// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// `GET /admin/models/recent/:capability` — the "Recently used" picker entries
/// for the capability being configured: deduplicated models recently used for
/// it or a similar capability, the reference's own first. An empty list means
/// the picker hides the section. Mirrors `RecentModelsResult` in
/// `packages/gateway/src/models/recent-models.ts`.
public struct RecentModelsResponse: Decodable, Equatable, Sendable {
    public var capability = ""
    public var entries: [RecentModelEntry] = []
}

/// One "Recently used" entry: the raw assignment value, its provider display
/// (brand id + label + friendly model name), and how to apply it. `assign`
/// applies via `PATCH /admin/config` with the raw value; `activate` via
/// `POST /admin/models/activate` with the catalog id + role.
public struct RecentModelEntry: Decodable, Equatable, Sendable, Identifiable {
    public var assignment = ""
    public var providerId = ""
    public var providerLabel = ""
    public var modelName = ""
    /// True when the model runs on a confidential backend; absent → nil.
    public var confidential: Bool?
    public var apply = RecentModelApply()

    public var id: String {
        assignment
    }

    public var isConfidential: Bool {
        confidential == true
    }
}

/// How to apply a `RecentModelEntry`. Kept flat (nullable per-type fields)
/// instead of a polymorphic hierarchy: `type` is `assign` (with `value`) or
/// `activate` (with `catalogId` + `catalogRole`).
public struct RecentModelApply: Decodable, Equatable, Sendable {
    public var type = ""
    public var value: String?
    public var catalogId: String?
    public var catalogRole: String?
}
