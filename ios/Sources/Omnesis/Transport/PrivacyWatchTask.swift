// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A Claude scheduled task an agent supplied as its watch's destination, as
/// the watch request shows it: the task's trigger id and the connection
/// allowed to ask Omnesis about each firing. Never the task's token.
///
/// While `awaitingOwner` is true the task receives nothing; approving the
/// request with the task confirms it in the same decision.
public struct PrivacyWatchTaskDestination: Decodable, Equatable, Sendable {
    /// The watch the task is the destination of.
    public let watchId: String
    /// The task's trigger id, as Claude shows it.
    public let triggerId: String
    /// Whether it still waits for the owner to confirm it.
    public let awaitingOwner: Bool
    /// The connection allowed to ask about the watch's firings.
    public let askGrantId: String?
    /// That connection's name, as Access lists it; nil when it is gone.
    public let askConnectionName: String?

    public init(
        watchId: String,
        triggerId: String,
        awaitingOwner: Bool,
        askGrantId: String?,
        askConnectionName: String?
    ) {
        self.watchId = watchId
        self.triggerId = triggerId
        self.awaitingOwner = awaitingOwner
        self.askGrantId = askGrantId
        self.askConnectionName = askConnectionName
    }

    private enum CodingKeys: String, CodingKey {
        case kind, watchId, triggerId, awaitingOwner, askGrantId, askConnectionName
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        guard try container.decode(String.self, forKey: .kind) == "claude_task" else {
            throw DecodingError.dataCorruptedError(
                forKey: .kind,
                in: container,
                debugDescription: "A destination this build does not know."
            )
        }
        watchId = try container.decode(String.self, forKey: .watchId)
        triggerId = try container.decode(String.self, forKey: .triggerId)
        awaitingOwner = try container.decode(Bool.self, forKey: .awaitingOwner)
        askGrantId = try container.decodeIfPresent(String.self, forKey: .askGrantId)
        askConnectionName = try container.decodeIfPresent(String.self, forKey: .askConnectionName)
        guard !watchId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !triggerId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            throw DecodingError.dataCorruptedError(
                forKey: .triggerId,
                in: container,
                debugDescription: "A task destination names its watch and trigger."
            )
        }
    }
}

extension KeyedDecodingContainer {
    /// A destination this build cannot read — a kind it does not know, or a
    /// malformed one — reads as none rather than failing the whole request:
    /// the approval detail decodes `deliverTo` through this overload, which is
    /// more specific than the generic one. A gateway that predates it omits it.
    func decodeIfPresent(
        _: PrivacyWatchTaskDestination.Type,
        forKey key: Key
    ) throws
        -> PrivacyWatchTaskDestination? {
        guard contains(key), try !decodeNil(forKey: key) else { return nil }
        return try? decode(PrivacyWatchTaskDestination.self, forKey: key)
    }
}

/// What a watch request says about the Claude task its agent supplied.
struct PrivacyWatchTaskCopy: Equatable {
    let explanation: String
    let asker: String
    let state: String

    init(_ task: PrivacyWatchTaskDestination) {
        explanation = "Each firing fires the Claude task \(task.triggerId). The task is told the watch "
            + "and firing ids only, and asks Omnesis about the firing through one connection."
        asker = "Asks Omnesis through \(task.askConnectionName ?? "this watch's connection")."
        state = task.awaitingOwner
            ? "Approving the watch confirms the task. Until then it receives nothing."
            : "Confirmed."
    }
}
