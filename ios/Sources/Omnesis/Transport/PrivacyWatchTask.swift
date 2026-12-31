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
    /// The watch hook that is this task, which removing it names so a task
    /// confirmed meanwhile stays; nil from a gateway that predates it.
    public let hookId: String?
    /// Whether it still waits for the owner to confirm it.
    public let awaitingOwner: Bool
    /// The connection allowed to ask about the watch's firings.
    public let askGrantId: String?
    /// That connection's name, as Access lists it; nil when it is gone.
    public let askConnectionName: String?

    public init(
        watchId: String,
        triggerId: String,
        hookId: String? = nil,
        awaitingOwner: Bool,
        askGrantId: String?,
        askConnectionName: String?
    ) {
        self.watchId = watchId
        self.triggerId = triggerId
        self.hookId = hookId
        self.awaitingOwner = awaitingOwner
        self.askGrantId = askGrantId
        self.askConnectionName = askConnectionName
    }

    private enum CodingKeys: String, CodingKey {
        case kind, watchId, triggerId, hookId, awaitingOwner, askGrantId, askConnectionName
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
        hookId = try? container.decodeIfPresent(String.self, forKey: .hookId)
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

    /// `requestPending`: the watch request still waits, and approving it
    /// confirms the task. `answerable`: once it is decided, the page offers the
    /// owner's answers on a task still waiting; a gateway that takes them only
    /// in its portal sends the owner there.
    init(_ task: PrivacyWatchTaskDestination, requestPending: Bool = true, answerable: Bool = false) {
        explanation = String(
            localized: "When the watch matches, Claude receives only the watch and firing IDs. The task can ask Omnesis what matched."
        )
        asker = "Asks Omnesis through \(task.askConnectionName ?? "this watch's connection")."
        state = if !task.awaitingOwner {
            "Confirmed."
        } else if requestPending {
            "Approving the watch confirms the task. Until then it receives nothing."
        } else if answerable {
            String(localized: "Waiting for you to confirm it. Until then it receives nothing.")
        } else {
            String(localized: "Waiting for you to confirm it in your gateway's web portal. Until then it receives nothing.")
        }
    }
}

/// The owner's two answers to a Claude task waiting on a watch whose request
/// is no longer pending.
public enum PrivacyWatchTaskAction: Sendable {
    /// The task receives the watch's firings from now on.
    case confirm
    /// The watch delivers nothing to the task; the agent's suggestion is dropped.
    case remove
}

/// Whether the watch request's page offers the two answers on its task: only
/// for a task still waiting, once the request itself is decided (while it is
/// pending, approving it confirms the task in the same decision), and only on
/// a gateway that takes this app's answer. An older gateway, or a status not
/// read yet, shows the task without them.
func watchTaskActionsOffered(
    task: PrivacyWatchTaskDestination?,
    requestStatus: String,
    capabilities: GatewayCapabilities?
)
    -> Bool {
    guard let task, task.awaitingOwner, requestStatus != "pending" else { return false }
    return capabilities?.supportsWatchTaskConfirm ?? false
}

/// What an answer that did not go through says, or nil when there is nothing
/// to say: closing the passkey page is the owner changing their mind.
func watchTaskActionFailure(_ error: Error?) -> String? {
    guard let error else { return nil }
    if (error as? GatewayStepUpError) == .cancelled { return nil }
    if let guidance = subscriptionStepUpGuidance(error) { return guidance }
    if case GatewayClient.Error.notFound = error {
        return String(localized: "This task no longer waits for you.")
    }
    if case GatewayClient.Error.serverError(let status, _) = error, status == 409 {
        return String(localized: "This task no longer waits for you.")
    }
    return String(localized: "Your decision could not be saved. Refresh and try again.")
}

/// A connection that may ask Omnesis about a watch's firings.
public struct WatchAskConnection: Decodable, Equatable, Sendable {
    public let grantId: String
    public let name: String

    public init(grantId: String, name: String) {
        self.grantId = grantId
        self.name = name
    }
}

/// Read only the fields needed to identify an agent's Claude task. Other destinations
/// (including signed webhooks) have no action on this screen.
struct WatchTaskOptions: Decodable, Sendable {
    struct Hook: Decodable, Sendable {
        let id: String
        let watchId: String
        let format: String
        let triggerId: String?
        let suppliedBy: String
        let awaitingOwner: Bool
        let askGrantId: String?
    }

    let hook: Hook?
    let askConnections: [WatchAskConnection]

    func waitingTask(for watchId: String) -> PrivacyWatchTaskDestination? {
        guard let hook, hook.watchId == watchId, hook.suppliedBy == "agent", hook.awaitingOwner,
              hook.format == "claude_task", let trigger = hook.triggerId, !trigger.isEmpty, !hook.id.isEmpty else { return nil }
        return PrivacyWatchTaskDestination(
            watchId: watchId,
            triggerId: trigger,
            hookId: hook.id,
            awaitingOwner: true,
            askGrantId: hook.askGrantId,
            askConnectionName: askConnections.first { $0.grantId == hook.askGrantId }?.name
        )
    }

    func choices(for task: PrivacyWatchTaskDestination) -> [WatchAskConnection] {
        guard let current = waitingTask(for: task.watchId), current.triggerId == task.triggerId,
              current.askGrantId == task.askGrantId, task.hookId == nil || task.hookId == current.hookId else { return [] }
        return askConnections.filter { !$0.grantId.isEmpty && $0.grantId != task.askGrantId }
    }
}

extension WatchesClient {
    func waitingTaskOptions(watchId: String, review: WatchPage) async throws -> WatchTaskOptions? {
        guard review.awaitingTaskConfirmation == true, review.disclosure?.status != "pending_approval" else { return nil }
        return try await watchTaskOptions(watchId: watchId)
    }

    func watchTaskOptions(watchId: String) async throws -> WatchTaskOptions {
        let path = "/admin/watch/watches/\(percentEncode(watchId))/hook"
        let (data, _) = try await dispatch(method: "GET", path: path)
        return try decodeOrThrow(WatchTaskOptions.self, from: data)
    }

    /// `POST /admin/watch/watches/:id/hook/confirm` — confirm the Claude task
    /// an agent supplied as the watch's destination. A nil `askGrantId` keeps
    /// the connection the agent named as the one allowed to ask about firings.
    ///
    /// Confirming lets a firing reach the task, so the gateway asks for the
    /// owner's passkey first (428 `STEP_UP_REQUIRED`); the request says this
    /// app confirms (`X-Omnesis-App-Step-Up`) and runs `stepUp` on the
    /// gateway's page when asked. 404 when no task waits.
    public func confirmWatchTask(
        watchId: String,
        askGrantId: String? = nil,
        stepUp: @escaping GatewayStepUp.Confirm
    ) async throws {
        struct Body: Encodable {
            let askGrantId: String?
        }
        let path = "/admin/watch/watches/\(percentEncode(watchId))/hook/confirm"
        let body = try JSONEncoder().encode(Body(askGrantId: askGrantId))
        _ = try await dispatch(
            method: "POST",
            path: path,
            body: body,
            headers: PrivacyClient.appStepUpHeaders,
            stepUp: stepUp
        )
    }

    /// `DELETE /admin/watch/watches/:id/hook` — remove the watch's Claude
    /// task, which is how the owner declines one an agent supplied. Removing
    /// only narrows what the watch delivers, so it never asks for a passkey.
    ///
    /// `awaitingHookId` names the waiting task the owner saw, so a task
    /// confirmed meanwhile stays (409); nil, from a gateway that does not show
    /// it, removes whatever hook the watch has. 404 when the watch has none.
    public func removeWatchTask(watchId: String, awaitingHookId: String? = nil) async throws {
        var path = "/admin/watch/watches/\(percentEncode(watchId))/hook"
        if let awaitingHookId,
           let encoded = awaitingHookId.addingPercentEncoding(withAllowedCharacters: .alphanumerics) {
            path += "?awaitingHookId=\(encoded)"
        }
        _ = try await dispatch(method: "DELETE", path: path)
    }
}
