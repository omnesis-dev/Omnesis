// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension AdminClient {
    /// GET `/admin/sources/:id/settings` — every setting of the source, with
    /// its value in effect and where it comes from. Only a gateway that
    /// advertises `capabilities.sourceSettings` serves it.
    public func sourceSettings(sourceId: String) async throws -> SourceSettings {
        let (data, _) = try await dispatch(
            method: "GET", path: "/admin/sources/\(settingsEncode(sourceId))/settings", body: nil
        )
        return try decodeOrThrow(SourceSettings.self, from: data)
    }

    /// PATCH `/admin/sources/:id/settings` — set or clear the settings of one
    /// scope: the shared ones, or one device's own when `deviceId` is set.
    public func changeSourceSettings(
        sourceId: String,
        change: SourceSettingsChange
    ) async throws
        -> SourceSettingsChangeResult {
        let (data, _) = try await dispatch(
            method: "PATCH",
            path: "/admin/sources/\(settingsEncode(sourceId))/settings",
            body: encoder.encode(change)
        )
        return try decodeOrThrow(SourceSettingsChangeResult.self, from: data)
    }

    private func settingsEncode(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? value
    }
}
