// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Recorded conversations as the gateway reports them (`/recordings`). Every
// field but the ones a row cannot exist without is read leniently, so a gateway
// that says less, or something this build does not know, costs only that line.

/// One conversation split out of an all-day recording.
public struct RecordingConversation: Decodable, Equatable, Sendable, Identifiable {
    public let number: Int
    public let title: String
    /// Whether the owner gave it this title, rather than its time.
    public let titled: Bool
    public let startedAt: Date?
    public let endedAt: Date?
    public let documentId: String?

    public var id: Int {
        number
    }

    public init(number: Int, title: String, titled: Bool = false, startedAt: Date? = nil, endedAt: Date? = nil, documentId: String? = nil) {
        self.number = number
        self.title = title
        self.titled = titled
        self.startedAt = startedAt
        self.endedAt = endedAt
        self.documentId = documentId
    }

    private enum CodingKeys: String, CodingKey { case number = "n", title, titled, startedAt, endedAt, documentId }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        number = try values.decode(Int.self, forKey: .number)
        title = values.lenient(String.self, forKey: .title) ?? ""
        titled = values.lenient(Bool.self, forKey: .titled) ?? false
        startedAt = values.lenientInstant(forKey: .startedAt)
        endedAt = values.lenientInstant(forKey: .endedAt)
        documentId = values.lenient(String.self, forKey: .documentId)
    }
}

/// How far a recording's chunks have got.
public struct RecordingChunkCounts: Decodable, Equatable, Sendable {
    public let received: Int
    public let pending: Int
    public let failed: Int

    public init(received: Int = 0, pending: Int = 0, failed: Int = 0) {
        self.received = received
        self.pending = pending
        self.failed = failed
    }

    private enum CodingKeys: String, CodingKey { case received, pending, failed }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        received = values.lenient(Int.self, forKey: .received) ?? 0
        pending = values.lenient(Int.self, forKey: .pending) ?? 0
        failed = values.lenient(Int.self, forKey: .failed) ?? 0
    }
}

/// One recorded conversation, as the list shows it.
public struct RecordingSummary: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String
    public let startedAt: Date?
    public let durationMs: Double
    /// `recording`, `transcribing` or `done`; anything else reads as unknown.
    public let state: String
    /// How many chunks the device declared; nil while it records.
    public let chunkCount: Int?
    public let chunks: RecordingChunkCounts
    public let speakers: Int
    public let namedSpeakers: Int
    public let documentId: String?
    public let conversations: [RecordingConversation]
    /// Automatic work on it waits for the owner's review of a restored backup.
    public let reviewRequired: Bool

    public init(
        id: String,
        title: String,
        startedAt: Date? = nil,
        durationMs: Double = 0,
        state: String = "done",
        chunkCount: Int? = nil,
        chunks: RecordingChunkCounts = RecordingChunkCounts(),
        speakers: Int = 0,
        namedSpeakers: Int = 0,
        documentId: String? = nil,
        conversations: [RecordingConversation] = [],
        reviewRequired: Bool = false
    ) {
        self.id = id
        self.title = title
        self.startedAt = startedAt
        self.durationMs = durationMs
        self.state = state
        self.chunkCount = chunkCount
        self.chunks = chunks
        self.speakers = speakers
        self.namedSpeakers = namedSpeakers
        self.documentId = documentId
        self.conversations = conversations
        self.reviewRequired = reviewRequired
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, startedAt, durationMs, state, chunkCount, chunks, speakers, namedSpeakers
        case documentId, conversations, reviewRequired
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        title = values.lenient(String.self, forKey: .title) ?? ""
        startedAt = values.lenientInstant(forKey: .startedAt)
        durationMs = values.lenient(Double.self, forKey: .durationMs) ?? 0
        state = values.lenient(String.self, forKey: .state) ?? ""
        chunkCount = values.lenient(Int.self, forKey: .chunkCount)
        chunks = values.lenient(RecordingChunkCounts.self, forKey: .chunks) ?? RecordingChunkCounts()
        speakers = values.lenient(Int.self, forKey: .speakers) ?? 0
        namedSpeakers = values.lenient(Int.self, forKey: .namedSpeakers) ?? 0
        documentId = values.lenient(String.self, forKey: .documentId)
        conversations = values.lenientList(RecordingConversation.self, forKey: .conversations)
        reviewRequired = values.lenient(Bool.self, forKey: .reviewRequired) ?? false
    }
}

/// One uploaded stretch of a recording.
public struct RecordingChunk: Decodable, Equatable, Sendable, Identifiable {
    public let seq: Int
    public let startedAt: Date?
    public let durationMs: Double
    /// `pending`, `transcribed`, `failed` or `silent`.
    public let status: String
    public let interrupted: Bool
    /// Whether the gateway still keeps its audio.
    public let audio: Bool
    /// When kept audio is deleted.
    public let audioDeletedAt: Date?

    public var id: Int {
        seq
    }

    /// Whether the gateway serves its audio: kept, and no longer waiting to be transcribed.
    public var isPlayable: Bool {
        audio && status != "pending"
    }

    public init(
        seq: Int,
        startedAt: Date? = nil,
        durationMs: Double = 0,
        status: String = "transcribed",
        interrupted: Bool = false,
        audio: Bool = false,
        audioDeletedAt: Date? = nil
    ) {
        self.seq = seq
        self.startedAt = startedAt
        self.durationMs = durationMs
        self.status = status
        self.interrupted = interrupted
        self.audio = audio
        self.audioDeletedAt = audioDeletedAt
    }

    private enum CodingKeys: String, CodingKey { case seq, startedAt, durationMs, status, interrupted, audio, audioDeletedAt }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        seq = try values.decode(Int.self, forKey: .seq)
        startedAt = values.lenientInstant(forKey: .startedAt)
        durationMs = values.lenient(Double.self, forKey: .durationMs) ?? 0
        status = values.lenient(String.self, forKey: .status) ?? ""
        interrupted = values.lenient(Bool.self, forKey: .interrupted) ?? false
        audio = values.lenient(Bool.self, forKey: .audio) ?? false
        audioDeletedAt = values.lenientInstant(forKey: .audioDeletedAt)
    }
}

/// `GET /recordings/:id/chunks`.
public struct RecordingDetail: Decodable, Equatable, Sendable {
    public let recording: RecordingSummary
    public let chunks: [RecordingChunk]

    public init(recording: RecordingSummary, chunks: [RecordingChunk] = []) {
        self.recording = recording
        self.chunks = chunks
    }

    private enum CodingKeys: String, CodingKey { case recording, chunks }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        recording = try values.decode(RecordingSummary.self, forKey: .recording)
        chunks = values.lenientList(RecordingChunk.self, forKey: .chunks)
    }
}

/// A voice told apart in a recording, and who the owner says it is.
public struct RecordingSpeaker: Decodable, Equatable, Sendable, Identifiable {
    public let speaker: Int
    public let isSelf: Bool
    /// The gateway recognised the owner's enrolled voice.
    public let selfMatched: Bool
    /// The gateway recognised another enrolled voice.
    public let voiceMatched: Bool
    public let personId: String?
    public let name: String?
    public let talkMs: Double
    public let samples: [String]
    /// The conversation it spoke in, in a split all-day recording.
    public let conversation: Int?

    public var id: Int {
        speaker
    }

    public var isNamed: Bool {
        isSelf || personId != nil || name != nil
    }

    public init(
        speaker: Int,
        isSelf: Bool = false,
        selfMatched: Bool = false,
        voiceMatched: Bool = false,
        personId: String? = nil,
        name: String? = nil,
        talkMs: Double = 0,
        samples: [String] = [],
        conversation: Int? = nil
    ) {
        self.speaker = speaker
        self.isSelf = isSelf
        self.selfMatched = selfMatched
        self.voiceMatched = voiceMatched
        self.personId = personId
        self.name = name
        self.talkMs = talkMs
        self.samples = samples
        self.conversation = conversation
    }

    private enum CodingKeys: String, CodingKey {
        case speaker, isSelf, selfMatched, voiceMatched, personId, name, talkMs, samples, conversation
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        speaker = try values.decode(Int.self, forKey: .speaker)
        isSelf = values.lenient(Bool.self, forKey: .isSelf) ?? false
        selfMatched = values.lenient(Bool.self, forKey: .selfMatched) ?? false
        voiceMatched = values.lenient(Bool.self, forKey: .voiceMatched) ?? false
        personId = values.lenient(String.self, forKey: .personId)
        name = values.lenient(String.self, forKey: .name)
        talkMs = values.lenient(Double.self, forKey: .talkMs) ?? 0
        samples = values.lenientList(String.self, forKey: .samples)
        conversation = values.lenient(Int.self, forKey: .conversation)
    }
}

/// Someone who was there without being told apart as a speaker.
public struct RecordingParticipant: Decodable, Equatable, Sendable, Identifiable {
    public let key: String
    public let personId: String?
    public let name: String?

    public var id: String {
        key
    }

    public init(key: String, personId: String? = nil, name: String? = nil) {
        self.key = key
        self.personId = personId
        self.name = name
    }

    private enum CodingKeys: String, CodingKey { case key, personId, name }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        key = try values.decode(String.self, forKey: .key)
        personId = values.lenient(String.self, forKey: .personId)
        name = values.lenient(String.self, forKey: .name)
    }
}

/// `GET /recordings/:id/speakers`, and what naming someone answers.
public struct RecordingVoicesReport: Decodable, Equatable, Sendable {
    public let speakers: [RecordingSpeaker]?
    public let participants: [RecordingParticipant]?

    private enum CodingKeys: String, CodingKey { case speakers, participants }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        speakers = values.contains(.speakers) ? values.lenientList(RecordingSpeaker.self, forKey: .speakers) : nil
        participants = values.contains(.participants)
            ? values.lenientList(RecordingParticipant.self, forKey: .participants) : nil
    }
}

/// Something the owner's calendar suggests about a recording.
public struct RecordingSuggestion: Decodable, Equatable, Sendable, Identifiable {
    public let key: String
    /// `person` or `title`.
    public let kind: String
    public let personId: String?
    public let name: String?
    /// The event that names the person.
    public let evidence: String?
    public let title: String?

    public var id: String {
        key
    }

    public init(
        key: String,
        kind: String,
        personId: String? = nil,
        name: String? = nil,
        evidence: String? = nil,
        title: String? = nil
    ) {
        self.key = key
        self.kind = kind
        self.personId = personId
        self.name = name
        self.evidence = evidence
        self.title = title
    }
}

/// Who a speaker, a participant or an enrolled voice is, as the owner chose it.
public enum RecordingWho: Equatable, Sendable {
    case me
    /// `name` is for the screen; only the id is sent.
    case person(id: String, name: String?)
    case name(String)

    public var label: String? {
        switch self {
        case .me: nil
        case .person(_, let name): name
        case .name(let name): name
        }
    }
}

/// The owner's voice as one device enrolled it.
public struct SelfVoiceProfile: Decodable, Equatable, Sendable {
    /// Nil for the one enrolled in the web portal.
    public let deviceId: String?
    public let deviceName: String?
    public let enrolledAt: Date?
    public let speechMs: Double
    /// False once the gateway compares voices with another model.
    public let current: Bool

    public init(
        deviceId: String? = nil,
        deviceName: String? = nil,
        enrolledAt: Date? = nil,
        speechMs: Double = 0,
        current: Bool = true
    ) {
        self.deviceId = deviceId
        self.deviceName = deviceName
        self.enrolledAt = enrolledAt
        self.speechMs = speechMs
        self.current = current
    }

    private enum CodingKeys: String, CodingKey { case deviceId, deviceName, enrolledAt, speechMs, current }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        deviceId = values.lenient(String.self, forKey: .deviceId)
        deviceName = values.lenient(String.self, forKey: .deviceName)
        enrolledAt = values.lenientInstant(forKey: .enrolledAt)
        speechMs = values.lenient(Double.self, forKey: .speechMs) ?? 0
        current = values.lenient(Bool.self, forKey: .current) ?? true
    }
}

/// `GET /recordings/self-voice`.
public struct SelfVoiceStatus: Decodable, Equatable, Sendable {
    /// `match` when the gateway names the owner by their voice.
    public let setting: String
    /// Whether the gateway can tell voices apart now.
    public let ready: Bool
    public let minSpeechMs: Double
    /// The voice this device enrolled.
    public let profile: SelfVoiceProfile?
    public let profiles: [SelfVoiceProfile]

    public init(
        setting: String = "match",
        ready: Bool = true,
        minSpeechMs: Double = defaultVoiceSpeechMs,
        profile: SelfVoiceProfile? = nil,
        profiles: [SelfVoiceProfile] = []
    ) {
        self.setting = setting
        self.ready = ready
        self.minSpeechMs = minSpeechMs
        self.profile = profile
        self.profiles = profiles
    }

    private enum CodingKeys: String, CodingKey { case setting, ready, minSpeechMs, profile, profiles }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        setting = values.lenient(String.self, forKey: .setting) ?? ""
        ready = values.lenient(Bool.self, forKey: .ready) ?? false
        minSpeechMs = values.lenient(Double.self, forKey: .minSpeechMs) ?? defaultVoiceSpeechMs
        profile = values.lenient(SelfVoiceProfile.self, forKey: .profile)
        profiles = values.lenientList(SelfVoiceProfile.self, forKey: .profiles)
    }
}

/// How much speech an enrolment needs when the gateway does not say.
public let defaultVoiceSpeechMs: Double = 20000

/// Another person's enrolled voice.
public struct KnownVoice: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let personId: String?
    public let name: String?
    public let enrolledAt: Date?
    public let current: Bool

    public init(id: String, personId: String? = nil, name: String? = nil, enrolledAt: Date? = nil, current: Bool = true) {
        self.id = id
        self.personId = personId
        self.name = name
        self.enrolledAt = enrolledAt
        self.current = current
    }

    private enum CodingKeys: String, CodingKey { case id, personId, name, enrolledAt, current }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        personId = values.lenient(String.self, forKey: .personId)
        name = values.lenient(String.self, forKey: .name)
        enrolledAt = values.lenientInstant(forKey: .enrolledAt)
        current = values.lenient(Bool.self, forKey: .current) ?? true
    }
}

/// `GET /recordings/voices`.
public struct KnownVoicesStatus: Decodable, Equatable, Sendable {
    public let setting: String
    public let ready: Bool
    public let minSpeechMs: Double
    public var voices: [KnownVoice]

    public init(setting: String = "match", ready: Bool = true, minSpeechMs: Double = defaultVoiceSpeechMs, voices: [KnownVoice] = []) {
        self.setting = setting
        self.ready = ready
        self.minSpeechMs = minSpeechMs
        self.voices = voices
    }

    private enum CodingKeys: String, CodingKey { case setting, ready, minSpeechMs, voices }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        setting = values.lenient(String.self, forKey: .setting) ?? ""
        ready = values.lenient(Bool.self, forKey: .ready) ?? false
        minSpeechMs = values.lenient(Double.self, forKey: .minSpeechMs) ?? defaultVoiceSpeechMs
        voices = values.lenientList(KnownVoice.self, forKey: .voices)
    }
}

/// `GET /admin/recordings/restore-review`: what automatic work on restored
/// recordings would do once the owner lets it go on. Read strictly: the owner
/// agrees to exactly these choices.
public struct RecordingRestoreReview: Decodable, Equatable, Sendable {
    public let reviewRequired: Bool
    public let hasPendingChunks: Bool
    public let keepAudioDays: Int
    /// The assigned transcription model; nil when none is.
    public let transcriberAssignment: String?
    /// `off`, `local` or `replay`.
    public let speakers: String
    /// Names these choices; resuming with a stale one is refused.
    public let version: String

    /// Waiting audio cannot be transcribed until a model is assigned.
    public var needsModel: Bool {
        hasPendingChunks && transcriberAssignment == nil
    }

    public init(
        reviewRequired: Bool,
        hasPendingChunks: Bool = false,
        keepAudioDays: Int = 0,
        transcriberAssignment: String? = nil,
        speakers: String = "off",
        version: String
    ) {
        self.reviewRequired = reviewRequired
        self.hasPendingChunks = hasPendingChunks
        self.keepAudioDays = keepAudioDays
        self.transcriberAssignment = transcriberAssignment
        self.speakers = speakers
        self.version = version
    }
}

extension KeyedDecodingContainer {
    /// The elements of a list that can be read; empty when it is absent or not a list.
    fileprivate func lenientList<Value: Decodable>(_: Value.Type, forKey key: Key) -> [Value] {
        lenient([LenientElement<Value>].self, forKey: key)?.compactMap(\.value) ?? []
    }
}
