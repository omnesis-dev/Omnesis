// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension AdminClient {
    /// POST `/admin/sources/:id/resync` — read the whole source again in
    /// `mode`: in place deletes nothing, from scratch deletes what the
    /// source indexed first. Only a gateway whose source listing carries
    /// `resyncModes` reads the mode; an older one ignores it and deletes.
    /// An answer this build cannot read was still accepted.
    @discardableResult
    public func resyncSource(sourceId: String, mode: SourceResyncMode) async throws -> SourceResyncOutcome {
        // A gateway can change at the same address while the confirmation is open.
        // Check this account again before either the filter editor or Sources asks for an in-place read.
        if mode == .inPlace {
            let source = try await listSources(fresh: true).first { $0.id == sourceId }
            guard source?.resyncModes?.contains(mode.rawValue) == true else { throw SourceResyncError.notOffered }
            try Task.checkCancellation()
        }
        struct Body: Encodable { let mode: String }
        let encodedId = sourceId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? sourceId
        let (data, _) = try await dispatch(
            method: "POST",
            path: "/admin/sources/\(encodedId)/resync",
            body: encoder.encode(Body(mode: mode.rawValue))
        )
        return (try? decodeOrThrow(SourceResyncOutcome.self, from: data)) ?? SourceResyncOutcome(mode: mode.rawValue)
    }

    /// Send the requests of one resync, in order, stopping at the first
    /// that fails. Returns what the last request that syncs answered.
    @discardableResult
    func runResync(_ steps: [SourceResyncStep], sourceId: String) async throws -> SourceActionAnswer? {
        var answer: SourceActionAnswer?
        for step in steps {
            switch step {
            case .resync(let mode): answer = try await .resync(resyncSource(sourceId: sourceId, mode: mode))
            case .deleteAll: try await deleteAllForSource(sourceId: sourceId)
            case .sync: answer = try await .sync(syncSource(sourceId: sourceId))
            }
        }
        return answer
    }
}
