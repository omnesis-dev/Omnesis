// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The instant and local-calendar interpretation snapshotted together at
/// capture time. Keeping the observed offset alongside the zone freezes the
/// wall clock across travel, DST-rule changes, slow location lookup, and
/// offline delivery.
public struct NoteCaptureTime: Codable, Equatable, Sendable {
    public let capturedAt: Date
    public let timeZoneId: String
    public let utcOffsetSeconds: Int

    public init(capturedAt: Date, timeZoneId: String, utcOffsetSeconds: Int) {
        self.capturedAt = capturedAt
        self.timeZoneId = timeZoneId
        self.utcOffsetSeconds = utcOffsetSeconds
    }

    public static func now(
        date: Date = Date(),
        timeZone: TimeZone = .autoupdatingCurrent
    )
        -> NoteCaptureTime {
        NoteCaptureTime(
            capturedAt: date,
            timeZoneId: timeZone.identifier,
            utcOffsetSeconds: timeZone.secondsFromGMT(for: date)
        )
    }

    var isoString: String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: capturedAt)
    }

    static func parseDate(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let parsed = fractional.date(from: value) { return parsed }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: value)
    }
}

/// What the iPhone answers a watch note's live message with. The watch
/// retains its copy until a positive versioned custody acknowledgement;
/// the ordinary outcome remains readable by older watch builds.
///
/// Pure and platform-free so it compiles into both the iPhone app and the
/// watch app targets.
public enum WatchNoteOutcome: Equatable, Sendable {
    /// The iPhone delivered the note to the gateway.
    case saved
    /// The iPhone saved the note to its durable queue (gateway
    /// unreachable, too old for notes, or a re-pair needed) — it
    /// will sync when the iPhone can reach the gateway.
    case queuedOnPhone
    /// The note itself was refused (too long, or a deterministic gateway
    /// rejection). Nothing was saved.
    case rejected
    /// The iPhone could neither deliver nor queue the note — it is lost.
    case captureFailed
    /// Another copy of the same note is already on the phone; it is saved
    /// once.
    case reachedPhone
    /// The message could not be read as a note.
    case relayFailed

    /// Stable string tag, used as the WatchConnectivity reply discriminator.
    var tag: String {
        switch self {
        case .saved: "saved"
        case .queuedOnPhone: "queuedOnPhone"
        case .rejected: "rejected"
        case .captureFailed: "captureFailed"
        case .reachedPhone: "reachedPhone"
        case .relayFailed: "relayFailed"
        }
    }
}

/// The WatchConnectivity message contract for the watch → iPhone note
/// relay. The watch sends `request(text:)` — live, or on the queued channel —
/// and the iPhone answers a live one with `reply(for:)`. Both directions are
/// plain `[String: String]` so the dictionaries satisfy WatchConnectivity's
/// property-list requirement, and the parsers are defensive — a malformed
/// payload is refused rather than crashing.
///
/// The `kind` key namespaces this alongside the ask relay
/// (`SiriAskWire`): the iPhone's single WCSession delegate routes a
/// message by its `kind`, so note and ask messages never collide.
public enum WatchNoteWire {
    static let kindKey = "kind"
    static let noteKind = "note"
    static let textKey = "text"
    static let capturedAtKey = "capturedAt"
    static let timeZoneIdKey = "capturedTimeZoneId"
    static let utcOffsetSecondsKey = "capturedUtcOffsetSeconds"
    static let outcomeKey = "outcome"
    /// Identifies one captured note across its live attempts and its queued
    /// copy, so the phone saves it once however it arrives.
    static let refKey = "ref"

    /// Watch → iPhone: carry the dictated note text.
    public static func request(
        text: String,
        captureTime: NoteCaptureTime,
        ref: String,
        owner: NotePairingOwner? = nil
    )
        -> [String: String] {
        var message = [
            kindKey: noteKind,
            textKey: text,
            capturedAtKey: captureTime.isoString,
            timeZoneIdKey: captureTime.timeZoneId,
            utcOffsetSecondsKey: String(captureTime.utcOffsetSeconds),
            refKey: ref,
        ]
        if let owner { message.merge(owner.metadata) { _, value in value } }
        return message
    }

    /// iPhone side: the ref carried by a note, when the watch sent one.
    public static func ref(from message: [String: Any]) -> String? {
        message[refKey] as? String
    }

    /// iPhone side: extract the trimmed note text from a received message,
    /// or nil when the message isn't a well-formed note.
    public static func text(from message: [String: Any]) -> String? {
        guard message[kindKey] as? String == noteKind,
              let raw = message[textKey] as? String
        else {
            return nil
        }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    public static func captureTime(from message: [String: Any]) -> NoteCaptureTime? {
        guard let capturedAt = message[capturedAtKey] as? String,
              let date = NoteCaptureTime.parseDate(capturedAt),
              let timeZoneId = message[timeZoneIdKey] as? String,
              !timeZoneId.isEmpty,
              let offsetText = message[utcOffsetSecondsKey] as? String,
              let offset = Int(offsetText),
              (-64800 ... 64800).contains(offset)
        else { return nil }
        return NoteCaptureTime(capturedAt: date, timeZoneId: timeZoneId, utcOffsetSeconds: offset)
    }

    /// iPhone → watch: encode the outcome as the relay reply.
    public static func reply(for outcome: WatchNoteOutcome) -> [String: String] {
        [outcomeKey: outcome.tag]
    }
}

/// App-level custody, independent of WatchConnectivity transport completion.
/// Legacy replies never authorize deletion of an upgraded Watch's sole copy.
public enum WatchCaptureCustodyWire {
    public static func acknowledgement(ref: String) -> [String: String] {
        guard let id = UUID(uuidString: ref) else { return [:] }
        return ["captureOwnershipVersion": "1", "captureCustody": "accepted", "ref": id.uuidString.lowercased()]
    }

    public static func noteReply(
        for outcome: WatchNoteOutcome,
        ref: String?,
        durablyAccepted: Bool
    )
        -> [String: String] {
        var reply = WatchNoteWire.reply(for: outcome)
        if durablyAccepted, positive(outcome), let ref {
            reply.merge(acknowledgement(ref: ref)) { _, value in value }
        }
        return reply
    }

    public static func acceptedRef(from message: [String: Any], phoneGate: WatchDictationGate?) -> String? {
        guard WatchOutboxPolicy.canTransferCaptures(to: phoneGate),
              message["captureOwnershipVersion"] as? String == "1",
              message["captureCustody"] as? String == "accepted",
              let ref = message["ref"] as? String, let id = UUID(uuidString: ref) else { return nil }
        if let raw = message[WatchNoteWire.outcomeKey] {
            guard let tag = raw as? String, ["saved", "queuedOnPhone", "reachedPhone"].contains(tag) else { return nil }
        }
        return id.uuidString.lowercased()
    }

    public static func confirms(ref: String, message: [String: Any], phoneGate: WatchDictationGate?) -> Bool {
        guard let id = UUID(uuidString: ref) else { return false }
        return acceptedRef(from: message, phoneGate: phoneGate) == id.uuidString.lowercased()
    }

    public static func positive(_ outcome: WatchNoteOutcome) -> Bool {
        outcome == .saved || outcome == .queuedOnPhone || outcome == .reachedPhone
    }
}

/// Owner-aware captures never expose legacy dispatch fields at the transport
/// boundary. An older phone cannot mistake a cached capability for permission
/// to forward the payload through its current gateway.
public enum WatchCaptureEnvelope {
    static let key = "protectedCaptureV1"

    public static func protect(_ message: [String: String]) -> [String: String] {
        guard let data = try? JSONEncoder().encode(message), let json = String(data: data, encoding: .utf8) else { return [:] }
        return [key: json]
    }

    public static func unwrap(_ message: [String: Any]) -> [String: Any] {
        guard message[key] != nil else {
            // Legacy ingress never promised a capture-time owner.
            return message.filter { !["captureOwnerOrigin", "captureOwnerDeviceId"].contains($0.key) }
        }
        guard message.count == 1, let json = message[key] as? String,
              let data = json.data(using: .utf8),
              let payload = try? JSONDecoder().decode([String: String].self, from: data),
              payload[key] == nil else { return [:] }
        return payload
    }
}
