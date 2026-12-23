// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// Whose voice is being enrolled.
enum VoiceEnrolment: Equatable, Identifiable {
    case mine
    /// Someone else, or `voiceId`'s owner reading again.
    case other(RecordingWho, voiceId: String?)

    var id: String {
        switch self {
        case .mine: "mine"
        case .other(let who, let voiceId): voiceId ?? who.label ?? "other"
        }
    }
}

/// A voice the owner is about to delete.
enum VoiceDeletion: Equatable {
    /// The one enrolled on this phone.
    case mine
    /// The owner's, enrolled on another device or in the web portal.
    case elsewhere(SelfVoiceProfile)
    case known(KnownVoice)
}

/// The voices the gateway names on its own in new recordings.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
final class RecordingVoicesController {
    /// Nil while unread, and where the gateway has none to offer.
    private(set) var mine: SelfVoiceStatus?
    private(set) var known: KnownVoicesStatus?
    private(set) var loaded = false
    private(set) var busy = false
    private(set) var failure: String?

    init() {}

    #if DEBUG
    init(mine: SelfVoiceStatus?, known: KnownVoicesStatus?, failure: String? = nil) {
        self.mine = mine
        self.known = known
        self.failure = failure
        loaded = true
    }
    #endif

    /// Whether there is anything to manage: the gateway names speakers by voice.
    var isOffered: Bool {
        mine != nil || known != nil
    }

    /// Each half is read on its own: a gateway that offers neither, or before
    /// v0.9.0, shows no voices at all.
    func load(client: RecordingsClient) async {
        async let selfVoice = try? client.selfVoice()
        async let knownVoices = try? client.knownVoices()
        let (selfStatus, knownStatus) = await (selfVoice, knownVoices)
        guard !Task.isCancelled else { return }
        mine = selfStatus.flatMap { $0.setting == "match" ? $0 : nil }
        known = knownStatus.flatMap { $0.setting == "match" ? $0 : nil }
        loaded = true
    }

    /// Voices of the owner's this phone did not enrol.
    func elsewhere(thisDevice: String?) -> [SelfVoiceProfile] {
        (mine?.profiles ?? []).filter { $0.deviceId == nil || $0.deviceId != thisDevice }
    }

    func enrol(_ enrolment: VoiceEnrolment, clip: RecordingsClient.VoiceClip, client: RecordingsClient) async -> Bool {
        await run(fallback: String(localized: "The voice could not be enrolled.")) {
            switch enrolment {
            case .mine:
                mine = try await client.enrolSelfVoice(clip)
            case .other(let who, let voiceId):
                let voice = try await client.enrolKnownVoice(clip, who: who, voiceId: voiceId)
                known?.voices.removeAll { $0.id == voice.id }
                known?.voices.append(voice)
            }
        }
    }

    func delete(_ deletion: VoiceDeletion, client: RecordingsClient) async {
        await run(fallback: String(localized: "The voice could not be deleted.")) {
            switch deletion {
            case .mine: try await client.deleteSelfVoice()
            case .elsewhere(let profile): try await client.deleteSelfVoice(device: profile.deviceId ?? "none")
            case .known(let voice):
                do {
                    try await client.deleteKnownVoice(id: voice.id)
                } catch GatewayClient.Error.notFound {
                    // Deleted somewhere else already.
                }
            }
            await load(client: client)
        }
    }

    func clearFailure() {
        failure = nil
    }

    func report(_ problem: String) {
        failure = problem
    }

    @discardableResult
    private func run(fallback: String, _ work: () async throws -> Void) async -> Bool {
        guard !busy else { return false }
        busy = true
        failure = nil
        defer { busy = false }
        do {
            try await work()
            return true
        } catch {
            failure = recordingFailure(error, fallback: fallback)
            return false
        }
    }
}
