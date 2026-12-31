// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// What a connected app's watch says to do when it fires, and a change its
// agent asked for since. The change waits for the owner: until the owner
// approves it, firings keep following the approved instructions, and keeping
// the current ones drops it. The gateway serves this under
// `/admin/watch/watches/:id/instructions`; a gateway without it answers 404,
// which reads as nothing waiting.

/// The change a watch's listing row marks: that one waits, and since when.
public struct WatchInstructionsChangeRef: Decodable, Equatable, Sendable {
    public let id: String
    /// ISO 8601, as the gateway sends it.
    public let requestedAt: String

    public init(id: String, requestedAt: String) {
        self.id = id
        self.requestedAt = requestedAt
    }
}

extension KeyedDecodingContainer {
    /// A change marker this build cannot read reads as none rather than
    /// failing the whole watch listing: `WatchRecord` decodes
    /// `instructionsChange` through this overload, which is more specific
    /// than the generic one.
    func decodeIfPresent(
        _: WatchInstructionsChangeRef.Type,
        forKey key: Key
    ) throws
        -> WatchInstructionsChangeRef? {
        guard contains(key), try !decodeNil(forKey: key) else { return nil }
        return try? decode(WatchInstructionsChangeRef.self, forKey: key)
    }
}

/// A change an agent asked for, waiting for the owner.
public struct WatchInstructionsChange: Equatable, Sendable {
    /// Names the change, so a decision applies to the text the owner read.
    public let id: String
    /// What the agent wants firings to do instead; nil when it asks to remove
    /// the instructions altogether.
    public let proposed: PrivacyWatchInstructions?
    public let requestedAt: Date?
    /// Approving will ask for the owner's passkey: the gateway says so for
    /// this request. Absent (an older gateway) reads as false; the gateway's
    /// own 428 still asks when it must.
    public let stepUpRequired: Bool

    public init(
        id: String,
        proposed: PrivacyWatchInstructions?,
        requestedAt: Date?,
        stepUpRequired: Bool = false
    ) {
        self.id = id
        self.proposed = proposed
        self.requestedAt = requestedAt
        self.stepUpRequired = stepUpRequired
    }
}

/// A watch's instructions: the version that serves firings, and a change
/// that waits for the owner.
public struct WatchInstructionsState: Decodable, Equatable, Sendable {
    /// What firings follow now; nil when the watch carries no instructions.
    public let current: PrivacyWatchInstructions?
    public let change: WatchInstructionsChange?

    public init(current: PrivacyWatchInstructions?, change: WatchInstructionsChange?) {
        self.current = current
        self.change = change
    }

    private enum CodingKeys: String, CodingKey {
        case change
    }

    private enum ChangeKeys: String, CodingKey {
        case id, requestedAt, stepUpRequired
    }

    /// The current version sits at the top level beside `change`. A change
    /// without an id cannot be decided, so it reads as none.
    public init(from decoder: Decoder) throws {
        let version = try? PrivacyWatchInstructions(from: decoder)
        current = version?.saysSomething == true ? version : nil
        let container = try decoder.container(keyedBy: CodingKeys.self)
        guard container.contains(.change), try !container.decodeNil(forKey: .change),
              let keys = try? container.nestedContainer(keyedBy: ChangeKeys.self, forKey: .change),
              let id = try? keys.decode(String.self, forKey: .id),
              !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else {
            change = nil
            return
        }
        let proposed = try? container.decode(PrivacyWatchInstructions.self, forKey: .change)
        let requestedAt = (try? keys.decodeIfPresent(String.self, forKey: .requestedAt))
            .flatMap(watchInstructionsDate)
        change = WatchInstructionsChange(
            id: id,
            proposed: proposed?.saysSomething == true ? proposed : nil,
            requestedAt: requestedAt,
            stepUpRequired: (try? keys.decodeIfPresent(Bool.self, forKey: .stepUpRequired)) ?? false
        )
    }
}

/// The owner's two answers to a change.
public enum WatchInstructionsDecision: String, Sendable {
    /// Firings follow the agent's new instructions from now on.
    case approve
    /// Firings keep following the current instructions; the change is dropped.
    case keep
}

/// What waits for the owner across Watches: new watches to approve and
/// instruction changes to decide.
public struct WatchPendingDecisions: Decodable, Equatable, Sendable {
    public let total: Int
    public let newWatches: Int
    public let instructionChanges: Int
    public let taskConfirmations: Int
    public let watchIds: [String]

    public init(total: Int, newWatches: Int, instructionChanges: Int, watchIds: [String], taskConfirmations: Int = 0) {
        self.total = total
        self.newWatches = newWatches
        self.instructionChanges = instructionChanges
        self.taskConfirmations = taskConfirmations
        self.watchIds = watchIds
    }

    private enum CodingKeys: String, CodingKey {
        case total, newWatches, instructionChanges, watchIds, taskConfirmations
    }

    /// A count a gateway does not send reads as zero.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        total = (try? container.decodeIfPresent(Int.self, forKey: .total)) ?? 0
        newWatches = (try? container.decodeIfPresent(Int.self, forKey: .newWatches)) ?? 0
        instructionChanges = (try? container.decodeIfPresent(Int.self, forKey: .instructionChanges)) ?? 0
        taskConfirmations = (try? container.decodeIfPresent(Int.self, forKey: .taskConfirmations)) ?? 0
        watchIds = (try? container.decodeIfPresent([String].self, forKey: .watchIds)) ?? []
    }
}

/// Whether a gateway with these capabilities takes this app's decision on an
/// instruction change; nil is a status not read yet, which offers the two
/// answers: a gateway that decides only in its portal refuses the decision
/// with a plain 403, and the card then turns read-only.
func gatewayTakesWatchInstructionsDecision(_ capabilities: GatewayCapabilities?) -> Bool {
    capabilities?.supportsWatchInstructionsDecide ?? true
}

/// A plain 403: the gateway takes this decision only from its portal (one that
/// predates the app's decision). A passkey refusal is a 403 too, and reads as a
/// step-up error instead (`StepUpRefusal.forbidden`), so it is not this.
func watchInstructionsDecidedOnlyInPortal(_ error: Error) -> Bool {
    if case GatewayClient.Error.forbidden = error { return true }
    return false
}

/// The watch's page in the gateway's portal, where a gateway that takes the
/// decision only there decides it. The address carries no credential: the
/// app's device token is long-lived and administers the gateway, and a link
/// opened in a browser lands in its history and may be shared. The owner signs
/// in to the portal as they normally do.
public func watchPortalURL(baseURL: URL, watchId: String) -> URL? {
    var segment = CharacterSet.urlPathAllowed
    segment.remove("/")
    guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
          let id = watchId.addingPercentEncoding(withAllowedCharacters: segment)
    else { return nil }
    let base = components.percentEncodedPath.hasSuffix("/")
        ? String(components.percentEncodedPath.dropLast())
        : components.percentEncodedPath
    components.percentEncodedPath = "\(base)/portal/watches/\(id)"
    components.query = nil
    components.fragment = nil
    return components.url
}

/// The gateway's ISO 8601 time, with or without fractional seconds.
func watchInstructionsDate(_ text: String) -> Date? {
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = fractional.date(from: text) { return date }
    return ISO8601DateFormatter().date(from: text)
}

extension WatchesClient {
    /// `GET /admin/watch/watches/:id/instructions` — what the watch says to do
    /// when it fires, and a change waiting for the owner. 404 (`notFound`) for
    /// a watch no connected app keeps, and on a gateway without the surface.
    /// The read says this app runs the passkey step-up, so the change's
    /// `stepUpRequired` answers for the approval this app would send.
    public func fetchInstructions(watchId: String) async throws -> WatchInstructionsState {
        let path = "/admin/watch/watches/\(percentEncode(watchId))/instructions"
        let (data, _) = try await dispatch(method: "GET", path: path, headers: PrivacyClient.appStepUpHeaders)
        return try decodeOrThrow(WatchInstructionsState.self, from: data)
    }

    /// `POST /admin/watch/watches/:id/instructions/decide` — approve the change
    /// or keep the current instructions, naming the change the owner read.
    ///
    /// Approving loosens what a firing tells the agent, so a gateway that
    /// requires a step-up for this request asks for the owner's passkey first
    /// (428 `STEP_UP_REQUIRED`), whatever the app says; an approval therefore
    /// always says this app confirms (`X-Omnesis-App-Step-Up`) and runs
    /// `stepUp` on the gateway's page when asked. Keeping never asks. A 404
    /// means the change no longer waits: the agent asked for another, or it was
    /// decided elsewhere.
    public func decideInstructions(
        watchId: String,
        changeId: String,
        decision: WatchInstructionsDecision,
        stepUp: @escaping GatewayStepUp.Confirm
    ) async throws
        -> WatchInstructionsState {
        struct Body: Encodable {
            let changeId: String
            let decision: String
        }
        let path = "/admin/watch/watches/\(percentEncode(watchId))/instructions/decide"
        let body = try JSONEncoder().encode(Body(changeId: changeId, decision: decision.rawValue))
        let confirm = decision == .approve ? stepUp : nil
        let (data, _) = try await dispatch(
            method: "POST",
            path: path,
            body: body,
            headers: confirm == nil ? [:] : PrivacyClient.appStepUpHeaders,
            stepUp: confirm
        )
        return try decodeOrThrow(WatchInstructionsState.self, from: data)
    }

    /// `GET /admin/watch/pending-decisions` — how many decisions wait across
    /// Watches. 404 on a gateway without Watches or without the count.
    public func pendingDecisions() async throws -> WatchPendingDecisions {
        let (data, _) = try await dispatch(method: "GET", path: "/admin/watch/pending-decisions")
        return try decodeOrThrow(WatchPendingDecisions.self, from: data)
    }
}

/// How a decision on an instruction change ended.
enum WatchInstructionsDecisionOutcome: Equatable {
    /// The gateway took it, or a re-read shows it was taken.
    case decided(WatchInstructionsState)
    /// The change no longer waits as the owner read it: the agent asked for
    /// another, or it was decided elsewhere. `latest` is what waits now.
    case superseded(WatchInstructionsState?)
    /// Nothing was decided; `latest` is the re-read, when it succeeded.
    case failed(WatchInstructionsState?)
}

/// Decide a change, and re-read before reporting a failure: a lost response
/// does not prove the gateway refused, and an already-decided change must
/// never be offered again as waiting. The caller keeps the error.
func decideWatchInstructionsAndReconcile(
    changeId: String,
    decide: () async throws -> WatchInstructionsState,
    reload: () async throws -> WatchInstructionsState
) async throws
    -> (WatchInstructionsDecisionOutcome, Error?) {
    do {
        return try await (.decided(decide()), nil)
    } catch is CancellationError {
        throw CancellationError()
    } catch {
        let latest: WatchInstructionsState?
        do {
            latest = try await reload()
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            latest = nil
        }
        if case GatewayClient.Error.notFound = error {
            return (.superseded(latest), nil)
        }
        guard let latest else { return (.failed(nil), error) }
        switch latest.change?.id {
        case changeId: return (.failed(latest), error)
        case nil: return (.decided(latest), nil)
        default: return (.superseded(latest), nil)
        }
    }
}

/// What the card says when the change it showed no longer waits (the same
/// words on Android).
var watchInstructionsAlreadyDecided: String {
    String(localized: "This change was already decided.")
}

var watchInstructionsSuperseded: String {
    String(localized: "The agent asked for another change since. This is what waits now.")
}

/// What the card says after a read moved it from the change that was on screen, which a decision
/// names by its id: another one waits now, or none does. Nil while the same one waits.
func watchInstructionsMoved(from shown: String?, to latest: String?) -> String? {
    guard let shown, shown != latest else { return nil }
    return latest == nil ? watchInstructionsAlreadyDecided : watchInstructionsSuperseded
}
