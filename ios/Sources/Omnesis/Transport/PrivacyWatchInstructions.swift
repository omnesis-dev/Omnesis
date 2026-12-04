// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How a run woken by a watch's firing should start.
public enum PrivacyWatchPrefer: String, Decodable, Equatable, Sendable {
    /// Continue the conversation that made the watch.
    case sameConversation = "same_conversation"
    /// Start a fresh run.
    case freshRun = "fresh_run"

    /// The start as the watch request says it.
    var text: String {
        switch self {
        case .sameConversation: "When it fires: continue the conversation that made the watch."
        case .freshRun: "When it fires: start a fresh run."
        }
    }
}

/// What a connected app's watch says to do when it fires, as its request
/// shows it: the agent's own instructions, quoted exactly, and how a woken
/// run should start. The agent reads them only by asking Omnesis about one of
/// the watch's firings; changing them asks the owner again.
public struct PrivacyWatchInstructions: Decodable, Equatable, Sendable {
    public let instructions: String?
    public let prefer: PrivacyWatchPrefer?

    public init(instructions: String?, prefer: PrivacyWatchPrefer?) {
        self.instructions = instructions
        self.prefer = prefer
    }

    private enum CodingKeys: String, CodingKey {
        case instructions, prefer
    }

    /// A start this build does not know reads as none, keeping the text.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let text = try container.decodeIfPresent(String.self, forKey: .instructions)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        instructions = text?.isEmpty == false ? text : nil
        prefer = (try? container.decodeIfPresent(String.self, forKey: .prefer))?
            .flatMap(PrivacyWatchPrefer.init(rawValue:))
    }

    /// Whether either half says anything.
    var saysSomething: Bool {
        instructions != nil || prefer != nil
    }
}

extension KeyedDecodingContainer {
    /// Instructions this build cannot read, or that say nothing, read as none
    /// rather than failing the whole request: the approval detail decodes
    /// `instructions` through this overload, which is more specific than the
    /// generic one. A gateway that predates them omits them.
    func decodeIfPresent(
        _: PrivacyWatchInstructions.Type,
        forKey key: Key
    ) throws
        -> PrivacyWatchInstructions? {
        guard contains(key), try !decodeNil(forKey: key) else { return nil }
        guard let value = try? decode(PrivacyWatchInstructions.self, forKey: key), value.saysSomething else {
            return nil
        }
        return value
    }
}
