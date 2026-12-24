// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Client for recorded conversations (`/recordings`) and the check that a
/// restored backup asks for (`/admin/recordings/restore-review`).
///
/// The whole `/recordings` surface answers 404 while Recordings is off in
/// Omnesis Lab, and a gateway before v0.9.0 answers 404 for audio, voices and
/// suggestions; each caller says which of those a 404 means where it asks.
public final class RecordingsClient: Sendable {
    /// A clip of someone reading aloud, as it is sent to enrol a voice.
    public struct VoiceClip: Equatable, Sendable {
        public let data: Data
        public let filename: String
        public let contentType: String

        public init(data: Data, filename: String, contentType: String) {
            self.data = data
            self.filename = filename
            self.contentType = contentType
        }
    }

    public let baseURL: URL
    public let token: String
    private let session: URLSessionLike

    /// Reading a clip takes the gateway longer than an ordinary request.
    static let enrolmentTimeout: TimeInterval = 120

    public init(baseURL: URL, token: String, session: URLSessionLike = OmnesisURLSession.client) {
        self.baseURL = baseURL
        self.token = token
        self.session = session
    }

    // MARK: - Recordings

    /// `GET /recordings` — the most recent recordings.
    public func list(limit: Int = 100) async throws -> [RecordingSummary] {
        struct Wrap: Decodable { let recordings: [RecordingSummary] }
        return try await decode(Wrap.self, from: send("GET", "/recordings?limit=\(limit)")).recordings
    }

    /// `GET /recordings/:id/chunks` — one recording with its chunks.
    public func detail(id: String) async throws -> RecordingDetail {
        try await decode(RecordingDetail.self, from: send("GET", path(id, "/chunks")))
    }

    /// `GET …/chunks/:seq/audio` — a chunk's kept audio, held in memory only:
    /// the request neither reads nor fills any cache.
    public func chunkAudio(id: String, seq: Int) async throws -> Data {
        var request = try request("GET", path(id, "/chunks/\(seq)/audio"))
        request.setValue("audio/*", forHTTPHeaderField: "Accept")
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        return try await perform(request)
    }

    /// `DELETE /recordings/:id` — its transcript, chunks and kept audio.
    public func delete(id: String) async throws {
        _ = try await send("DELETE", path(id))
    }

    /// `PUT …/title`, or a conversation's; returns the recording as it now is.
    public func setTitle(_ title: String, id: String, conversation: Int? = nil) async throws -> RecordingSummary {
        struct Body: Encodable { let title: String }
        let tail = conversation.map { "/conversations/\($0)/title" } ?? "/title"
        return try await decode(RecordingSummary.self, from: send("PUT", path(id, tail), body: JSONEncoder().encode(Body(title: title))))
    }

    // MARK: - Who was there

    public func voices(id: String) async throws -> RecordingVoicesReport {
        try await decode(RecordingVoicesReport.self, from: send("GET", path(id, "/speakers")))
    }

    /// `PUT …/speakers/:n` — say who a speaker is; nil clears it.
    public func setSpeaker(_ speaker: Int, to who: RecordingWho?, id: String) async throws -> RecordingVoicesReport {
        let body = try JSONEncoder().encode(WhoBody(who))
        return try await decode(RecordingVoicesReport.self, from: send("PUT", path(id, "/speakers/\(speaker)"), body: body))
    }

    /// `POST …/participants` — add someone who did not speak or was not told apart.
    public func addParticipant(_ who: RecordingWho, id: String) async throws -> RecordingVoicesReport {
        let body = try JSONEncoder().encode(WhoBody(who))
        return try await decode(RecordingVoicesReport.self, from: send("POST", path(id, "/participants"), body: body))
    }

    public func removeParticipant(key: String, id: String) async throws -> RecordingVoicesReport {
        try await decode(RecordingVoicesReport.self, from: send("DELETE", path(id, "/participants/\(encode(key))")))
    }

    /// `GET …/suggestions` — who and what the calendar says this was.
    public func suggestions(id: String, conversation: Int? = nil) async throws -> [RecordingSuggestion] {
        struct Wrap: Decodable { let suggestions: [RecordingSuggestion] }
        let tail = "/suggestions" + (conversation.map { "?conversation=\($0)" } ?? "")
        return try await decode(Wrap.self, from: send("GET", path(id, tail))).suggestions
    }

    public func dismissSuggestion(key: String, id: String) async throws {
        _ = try await send("POST", path(id, "/suggestions/dismiss"), body: JSONEncoder().encode(["key": key]))
    }

    // MARK: - Enrolled voices

    public func selfVoice() async throws -> SelfVoiceStatus {
        try await decode(SelfVoiceStatus.self, from: send("GET", "/recordings/self-voice"))
    }

    /// `PUT /recordings/self-voice` — enrol the owner's voice for this device.
    public func enrolSelfVoice(_ clip: VoiceClip) async throws -> SelfVoiceStatus {
        try await decode(SelfVoiceStatus.self, from: upload("PUT", "/recordings/self-voice", clip: clip))
    }

    /// `DELETE /recordings/self-voice` — this device's, or the one another
    /// device enrolled (`none`: enrolled with no device).
    public func deleteSelfVoice(device: String? = nil) async throws {
        _ = try await send("DELETE", "/recordings/self-voice" + (device.map { "?device=\(encode($0))" } ?? ""))
    }

    public func knownVoices() async throws -> KnownVoicesStatus {
        try await decode(KnownVoicesStatus.self, from: send("GET", "/recordings/voices"))
    }

    /// `POST /recordings/voices` — enrol someone's voice, or enrol `voiceId` again.
    public func enrolKnownVoice(_ clip: VoiceClip, who: RecordingWho, voiceId: String? = nil) async throws -> KnownVoice {
        let body = WhoBody(who)
        var fields: [(name: String, value: String)] = []
        if let personId = body.personId { fields.append(("personId", personId)) }
        if let name = body.name { fields.append(("name", name)) }
        if let voiceId { fields.append(("voiceId", voiceId)) }
        return try await decode(KnownVoice.self, from: upload("POST", "/recordings/voices", clip: clip, fields: fields))
    }

    public func deleteKnownVoice(id: String) async throws {
        _ = try await send("DELETE", "/recordings/voices/\(encode(id))")
    }

    // MARK: - After a restore

    public func restoreReview() async throws -> RecordingRestoreReview {
        var request = try request("GET", "/admin/recordings/restore-review")
        request.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        return try await decode(RecordingRestoreReview.self, from: perform(request))
    }

    /// `POST …/restore-review/resume` — let automatic work go on with the
    /// choices `version` names. 409 when they changed since.
    public func resumeRestored(version: String, stepUp: @escaping GatewayStepUp.Confirm) async throws {
        var request = try request("POST", "/admin/recordings/restore-review/resume")
        request.httpBody = try JSONEncoder().encode(["version": version])
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        for (name, value) in PrivacyClient.appStepUpHeaders {
            request.setValue(value, forHTTPHeaderField: name)
        }
        _ = try await perform(request, stepUp: stepUp)
    }

    // MARK: - Internals

    private struct WhoBody: Encodable {
        var `self`: Bool?
        var personId: String?
        var name: String?
        var clear: Bool?

        init(_ who: RecordingWho?) {
            switch who {
            case .me: self.`self` = true
            case .person(let id, _): personId = id
            case .name(let text): name = text
            case nil: clear = true
            }
        }
    }

    private func path(_ id: String, _ tail: String = "") -> String {
        "/recordings/\(encode(id))\(tail)"
    }

    /// Letters and digits only: a participant's key can hold any character.
    private func encode(_ value: String) -> String {
        value.addingPercentEncoding(withAllowedCharacters: .alphanumerics.intersection(.urlPathAllowed)) ?? value
    }

    private func request(_ method: String, _ path: String) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: baseURL)?.absoluteURL else { throw GatewayClient.Error.invalidURL }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private func send(_ method: String, _ path: String, body: Data? = nil) async throws -> Data {
        var request = try request(method, path)
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
        }
        return try await perform(request)
    }

    private func upload(
        _ method: String,
        _ path: String,
        clip: VoiceClip,
        fields: [(name: String, value: String)] = []
    ) async throws
        -> Data {
        var request = try request(method, path)
        request.timeoutInterval = Self.enrolmentTimeout
        let boundary = "omnesis-\(UUID().uuidString)"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        var body = Data()
        for field in fields {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(field.name)\"\r\n\r\n\(field.value)\r\n".utf8))
        }
        // The name is this app's own, never the picked file's: that one could
        // break out of the header it is quoted in.
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"\(clip.filename)\"\r\n".utf8))
        body.append(Data("Content-Type: \(clip.contentType)\r\n\r\n".utf8))
        body.append(clip.data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        request.httpBody = body
        return try await perform(request)
    }

    private func perform(_ request: URLRequest, stepUp: GatewayStepUp.Confirm? = nil) async throws -> Data {
        let (data, response) = if let stepUp {
            try await GatewayStepUp(request: { [session] in try await session.data(for: $0) }, confirm: stepUp).send(request)
        } else {
            try await session.data(for: request)
        }
        guard let http = response as? HTTPURLResponse else { throw GatewayClient.Error.invalidResponse }
        switch http.statusCode {
        case 200 ... 299: return data
        case 401: throw GatewayClient.Error.unauthorized
        case 403: throw StepUpRefusal.forbidden(data)
        case 404: throw GatewayClient.Error.notFound
        default:
            throw GatewayClient.Error.serverError(status: http.statusCode, body: String(data: data, encoding: .utf8) ?? "")
        }
    }

    private func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw GatewayClient.Error.decoding("\(error)")
        }
    }
}
