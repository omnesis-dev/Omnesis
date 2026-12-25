// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A sweep as it is being written.
public struct SweepDraft: Equatable, Sendable {
    public enum Problem: Equatable, Sendable {
        case id, days, prompt
    }

    public var id: String
    public var name: String
    public var days: Int
    /// `HH:mm`, or nil to let the gateway pick a time.
    public var at: String?
    public var enabled: Bool
    public var steeringPrompt: String
    public let isNew: Bool
    /// Sent back unchanged; the gateway clears it from a file that is saved without it.
    let temporalAnnotationPrimeDays: Double?

    public init() {
        id = ""
        name = ""
        days = 7
        at = nil
        enabled = true
        steeringPrompt = ""
        isNew = true
        temporalAnnotationPrimeDays = nil
    }

    public init(_ sweep: SweepList.Sweep) {
        id = sweep.id
        name = sweep.name
        days = sweep.days
        // A time the gateway picked stays the gateway's to move.
        at = sweep.anchorExplicit == false ? nil : sweep.at
        enabled = sweep.enabled
        steeringPrompt = sweep.steeringPrompt ?? ""
        isNew = false
        temporalAnnotationPrimeDays = sweep.temporalAnnotationPrimeDays
    }

    public var problem: Problem? {
        if isNew, id.wholeMatch(of: #/[a-z0-9][a-z0-9-]{0,63}/#) == nil { return .id }
        if days < 1 { return .days }
        if steeringPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return .prompt }
        return nil
    }

    /// An id made from the name, until the owner writes one.
    public static func suggestedId(_ name: String) -> String {
        let plain = name.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en"))
        let parts = plain.lowercased().split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }
        return String(parts.joined(separator: "-").prefix(64))
    }

    var body: JSONValue {
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines)
        var fields: [String: JSONValue] = [
            "name": .string(title.isEmpty ? id : title),
            "cadenceHours": .int(Int64(days * 24)),
            "at": .optional(at),
            "enabled": .bool(enabled),
            "steeringPrompt": .string(steeringPrompt),
        ]
        if let temporalAnnotationPrimeDays { fields["temporalAnnotationPrimeDays"] = .double(temporalAnnotationPrimeDays) }
        return .object(fields)
    }
}
