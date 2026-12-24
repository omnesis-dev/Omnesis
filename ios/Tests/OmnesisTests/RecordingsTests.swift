// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Recorded conversations on the phone: what is sent and read, how kept audio
/// is played, and the check after a restored backup.
@MainActor
final class RecordingsTests: XCTestCase {
    private struct Session: URLSessionLike {
        let http: SafariScriptedHTTP

        func data(for request: URLRequest) async throws -> (Data, URLResponse) {
            try await http.perform(request)
        }
    }

    private func client(_ http: SafariScriptedHTTP) throws -> RecordingsClient {
        try RecordingsClient(
            baseURL: XCTUnwrap(URL(string: "https://gateway.example.test:17600")),
            token: "omn_phone",
            session: Session(http: http)
        )
    }

    private func sent(_ http: SafariScriptedHTTP) -> [String] {
        http.requests.map { request in
            let query = request.url?.query.map { "?\($0)" } ?? ""
            return "\(request.httpMethod ?? "") \(request.url?.path(percentEncoded: true) ?? "")\(query)"
        }
    }

    private func body(_ request: URLRequest?) -> String {
        String(data: request?.httpBody ?? Data(), encoding: .utf8) ?? ""
    }

    // MARK: Reading

    func testListReadsWhatItCanAndSkipsWhatItCannot() async throws {
        let http = SafariScriptedHTTP([(200, """
        {"recordings":[
          {"id":"r1","title":"Kitchen plans","startedAt":"2030-01-02T10:00:00.000Z","durationMs":3900000,"state":"done",
           "chunkCount":5,"chunks":{"received":3,"pending":1,"transcribed":1,"failed":1,"silent":0},
           "speakers":3,"namedSpeakers":2,"documentId":"d1",
           "conversations":[{"n":1,"title":"Breakfast","titled":true},{"title":"no number"}],"reviewRequired":true},
          {"id":"r2","state":"archiving","chunks":"later"}
        ]}
        """)])
        let recordings = try await client(http).list()
        XCTAssertEqual(sent(http), ["GET /recordings?limit=100"])
        let first = recordings[0]
        XCTAssertEqual(recordingChunkSummary(first), "3 of 5 chunks · 1 waiting · 1 not transcribed")
        XCTAssertEqual(recordingSpeakerSummary(first), "2 of 3 speakers named")
        XCTAssertEqual(recordingLength(first.durationMs), "1 h 05 min")
        XCTAssertEqual(first.conversations.map(\.number), [1])
        XCTAssertTrue(first.reviewRequired)
        XCTAssertNotNil(first.startedAt)
        // A gateway that says little, or a state this build does not know.
        let second = recordings[1]
        XCTAssertEqual(recordingStateLabel(second.state), "Unknown")
        XCTAssertEqual(recordingChunkSummary(second), "0 chunks")
        XCTAssertNil(recordingSpeakerSummary(second))
        XCTAssertFalse(second.reviewRequired)
    }

    func testWordsForTimesAndPeople() {
        XCTAssertEqual(recordingLength(45400), "45 s")
        XCTAssertEqual(recordingLength(12 * 60000), "12 min")
        XCTAssertEqual(recordingClock(245), "04:05")
        XCTAssertEqual(recordingClock(3845), "1:04:05")
        XCTAssertEqual(recordingSpeakerName(RecordingSpeaker(speaker: 1)), "Not named yet")
        XCTAssertEqual(
            recordingSpeakerName(RecordingSpeaker(speaker: 1, isSelf: true, selfMatched: true)),
            "You · recognised by your voice"
        )
        XCTAssertEqual(
            recordingSpeakerName(RecordingSpeaker(speaker: 1, voiceMatched: true, personId: "p", name: "Maya Reeves")),
            "Maya Reeves, from People · recognised by voice"
        )
        XCTAssertEqual(knownVoiceName(KnownVoice(id: "v", personId: "p")), "Someone no longer in People")
    }

    // MARK: Changing

    func testNamingSendsOneMappingAndEscapesKeys() async throws {
        let report = #"{"speakers":[{"speaker":2,"isSelf":false,"personId":null,"name":"Maya"}],"participants":[]}"#
        let http = SafariScriptedHTTP([(200, report), (200, report), (200, report), (200, report), (200, report)])
        let client = try client(http)
        _ = try await client.setSpeaker(2, to: .me, id: "r 1")
        _ = try await client.setSpeaker(2, to: .person(id: "p1", name: "Maya"), id: "r")
        _ = try await client.setSpeaker(2, to: nil, id: "r")
        _ = try await client.addParticipant(.name("Maya"), id: "r")
        _ = try await client.removeParticipant(key: "name:a/b", id: "r")
        XCTAssertEqual(sent(http), [
            "PUT /recordings/r%201/speakers/2",
            "PUT /recordings/r/speakers/2",
            "PUT /recordings/r/speakers/2",
            "POST /recordings/r/participants",
            "DELETE /recordings/r/participants/name%3Aa%2Fb",
        ])
        XCTAssertEqual(http.requests.prefix(4).map { body($0) }, [
            #"{"self":true}"#, #"{"personId":"p1"}"#, #"{"clear":true}"#, #"{"name":"Maya"}"#,
        ])
    }

    func testDetailShowsANameAtOnceAndKeepsAFailureWhereItHappened() async throws {
        let detail = #"{"recording":{"id":"r","title":"Plans","state":"done","speakers":2,"namedSpeakers":1},"chunks":[]}"#
        let voices = #"{"speakers":[{"speaker":1}],"participants":[{"key":"k","name":"Ines"}]}"#
        let suggestions = """
        {"suggestions":[{"key":"p","kind":"person","personId":"p1","name":"Sarah Mendez","evidence":"Planning"},
          {"key":"t","kind":"title","title":"Planning"}]}
        """
        let http = RecordingsRoutedHTTP([
            "/recordings/r/chunks": (200, detail),
            "/recordings/r/speakers": (200, voices),
            "/recordings/r/suggestions": (200, suggestions),
            "/recordings/r/speakers/1": (400, #"{"error":"No person has this id."}"#),
        ])
        let client = try RecordingsClient(baseURL: XCTUnwrap(URL(string: "https://gateway.example.test")), token: "t", session: http)
        let controller = RecordingDetailController(recordingId: "r")
        await controller.load(client: client)
        XCTAssertEqual(controller.page?.everyoneSuggested.map(\.name), ["Sarah Mendez"])
        XCTAssertEqual(controller.page?.title(for: nil)?.title, "Planning")
        XCTAssertEqual(controller.page?.participants.map(\.key), ["k"])

        await controller.setSpeaker(1, to: .person(id: "gone", name: nil), client: client)
        XCTAssertEqual(controller.failure, "No person has this id.")
        XCTAssertEqual(controller.failedTarget, .speaker(1))
        XCTAssertFalse(controller.busy)

        http.answers["/recordings/r/speakers/1"] = (200, #"{"speakers":[{"speaker":1,"isSelf":true}]}"#)
        await controller.setSpeaker(1, to: .me, client: client)
        XCTAssertNil(controller.failure)
        XCTAssertEqual(controller.page?.speakers.first?.isSelf, true)
    }

    /// Before v0.9.0 the gateway has no suggestions; the page is whole without them.
    func testDetailOnAGatewayWithoutSuggestions() async throws {
        let http = RecordingsRoutedHTTP([
            "/recordings/r/chunks": (200, #"{"recording":{"id":"r","title":"Plans","state":"done"},"chunks":[{"seq":0}]}"#),
            "/recordings/r/speakers": (200, #"{"speakers":[]}"#),
        ])
        let client = try RecordingsClient(baseURL: XCTUnwrap(URL(string: "https://gateway.example.test")), token: "t", session: http)
        let controller = RecordingDetailController(recordingId: "r")
        await controller.load(client: client)
        XCTAssertNotNil(controller.page)
        XCTAssertEqual(controller.page?.everyoneSuggested, [])

        let gone = RecordingDetailController(recordingId: "other")
        await gone.load(client: client)
        XCTAssertTrue(gone.missing)
        // One already deleted elsewhere is deleted.
        let deleted = await gone.delete(client: client)
        XCTAssertTrue(deleted)
    }

    // MARK: Voices

    func testEnrollingSendsTheClipAndWhoItIs() async throws {
        let http = SafariScriptedHTTP([(201, #"{"id":"v1","personId":null,"name":"Maya","current":true}"#)])
        let clip = RecordingsClient.VoiceClip(data: Data("sound".utf8), filename: "voice.m4a", contentType: "audio/mp4")
        let voice = try await client(http).enrolKnownVoice(clip, who: .name("Maya"), voiceId: "v1")
        XCTAssertEqual(voice.id, "v1")
        XCTAssertEqual(sent(http), ["POST /recordings/voices"])
        let form = body(http.requests.first)
        XCTAssertTrue(form.contains("name=\"name\"\r\n\r\nMaya\r\n"))
        XCTAssertTrue(form.contains("name=\"voiceId\"\r\n\r\nv1\r\n"))
        XCTAssertTrue(form.contains("filename=\"voice.m4a\"\r\nContent-Type: audio/mp4\r\n\r\nsound\r\n"))
        XCTAssertFalse(form.contains("personId"))
    }

    func testVoicesAreHiddenUnlessTheGatewayMatchesThem() async throws {
        // Off, and a gateway without the route.
        let http = RecordingsRoutedHTTP(["/recordings/self-voice": (200, #"{"setting":"off","ready":false}"#)])
        let client = try RecordingsClient(baseURL: XCTUnwrap(URL(string: "https://gateway.example.test")), token: "t", session: http)
        let controller = RecordingVoicesController()
        await controller.load(client: client)
        XCTAssertTrue(controller.loaded)
        XCTAssertFalse(controller.isOffered)

        http.answers["/recordings/self-voice"] = (200, """
        {"setting":"match","ready":true,"minSpeechMs":20000,"profile":{"deviceId":"phone","speechMs":30000,"current":true},
         "profiles":[{"deviceId":"phone"},{"deviceId":"tablet","deviceName":"Studio tablet"},{"deviceId":null}]}
        """)
        await controller.load(client: client)
        XCTAssertEqual(controller.elsewhere(thisDevice: "phone").map(\.deviceId), ["tablet", nil])
        await controller.delete(.elsewhere(SelfVoiceProfile()), client: client)
        XCTAssertTrue(http.requests.contains { $0.url?.query == "device=none" && $0.httpMethod == "DELETE" })
    }

    func testTooShortAClipSaysHowToReadIt() {
        let error = GatewayClient.Error.serverError(
            status: 422,
            body: #"{"error":"Only 6 seconds of speech were heard.","code":"VOICE_TOO_SHORT"}"#
        )
        XCTAssertEqual(
            recordingFailure(error, fallback: "x"),
            "Only 6 seconds of speech were heard. Read the whole passage at an even pace."
        )
        XCTAssertNil(recordingFailure(GatewayStepUpError.cancelled, fallback: "x"))
        XCTAssertEqual(recordingFailure(URLError(.timedOut), fallback: "x"), "x")
    }

    // MARK: Playing

    private final class Output: RecordingAudioOutput {
        var currentTime = 0.0
        var onFinish: (() -> Void)?
        var plays: [(audio: String, offset: Double)] = []
        var stopped = true

        func play(_ audio: Data, from offset: Double) {
            plays.append((String(data: audio, encoding: .utf8) ?? "", offset))
            currentTime = offset
            stopped = false
        }

        func stop() {
            stopped = true
        }
    }

    private func timeline() -> RecordingTimeline {
        let start = Date(timeIntervalSince1970: 0)
        return RecordingTimeline(recording: RecordingSummary(id: "r", title: "", startedAt: start), chunks: [
            RecordingChunk(seq: 3, startedAt: start.addingTimeInterval(300), durationMs: 20000, status: "failed", audio: true),
            RecordingChunk(seq: 0, startedAt: start, durationMs: 60000, audio: true),
            RecordingChunk(seq: 1, startedAt: start.addingTimeInterval(60), durationMs: 60000),
            RecordingChunk(seq: 2, startedAt: start.addingTimeInterval(120), durationMs: 60000, status: "pending", audio: true),
        ])
    }

    private func settle(_ player: RecordingPlayer) async {
        for _ in 0 ..< 200 where player.state == .loading {
            await Task.yield()
            try? await Task.sleep(for: .milliseconds(1))
        }
    }

    func testTimelineHoldsOnlyKeptAudio() {
        let timeline = timeline()
        XCTAssertEqual(timeline.segments.map(\.seq), [0, 3])
        XCTAssertEqual(timeline.duration, 80)
        XCTAssertEqual(timeline.index(at: 59), 0)
        XCTAssertEqual(timeline.index(at: 60), 1)
        XCTAssertEqual(timeline.recordingOffset(at: 65), 305)
        XCTAssertNil(RecordingTimeline(recording: RecordingSummary(id: "r", title: ""), chunks: []).index(at: 0))
    }

    func testPlayerSeeksReadsAChunkOnceAndGoesOnToTheNext() async {
        let output = Output()
        var reads: [Int] = []
        let player = RecordingPlayer(timeline: timeline(), output: output) { seq in
            reads.append(seq)
            return Data("chunk \(seq)".utf8)
        }
        player.seek(to: 30)
        XCTAssertEqual(player.state, .stopped)
        player.play()
        XCTAssertEqual(player.state, .loading)
        await settle(player)
        XCTAssertEqual(output.plays.last?.offset, 30)
        output.currentTime = 42
        player.pause()
        XCTAssertEqual(player.position, 42)
        XCTAssertTrue(output.stopped)
        player.play()
        XCTAssertEqual(player.state, .playing)
        XCTAssertEqual(reads, [0])

        output.onFinish?()
        await settle(player)
        XCTAssertEqual(player.currentChunk, 3)
        XCTAssertEqual(reads, [0, 3])
        output.onFinish?()
        XCTAssertEqual(player.state, .stopped)
        XCTAssertEqual(player.position, 80)
    }

    func testPlayerSaysWhenTheAudioIsGone() async {
        let output = Output()
        let player = RecordingPlayer(timeline: timeline(), output: output) { _ in throw GatewayClient.Error.notFound }
        player.play(chunk: 3)
        await settle(player)
        XCTAssertEqual(player.failure, "The audio is gone.")
        XCTAssertEqual(player.state, .stopped)
        XCTAssertTrue(output.plays.isEmpty)
    }

    func testAPausedLoadNeverStartsPlaying() async {
        let output = Output()
        let player = RecordingPlayer(timeline: timeline(), output: output) { _ in
            try? await Task.sleep(for: .milliseconds(20))
            return Data()
        }
        player.play()
        player.pause()
        try? await Task.sleep(for: .milliseconds(60))
        XCTAssertEqual(player.state, .stopped)
        XCTAssertTrue(output.plays.isEmpty)
    }

    // MARK: After a restore

    private func review(_ required: Bool, version: String = "a", model: String? = "local/whisper", pending: Bool = false) -> String {
        let assignment = model.map { "\"\($0)\"" } ?? "null"
        return """
        {"reviewRequired":\(required),"hasPendingChunks":\(pending),"keepAudioDays":0,
         "transcriberAssignment":\(assignment),"speakers":"off","version":"\(version)"}
        """
    }

    private let confirm: GatewayStepUp.Confirm = { _, _ in throw GatewayStepUpError.cancelled }

    func testResumingSendsTheReadVersionAndBelievesOnlyAFreshRead() async throws {
        let http = SafariScriptedHTTP([(200, review(true)), (200, "{}"), (200, review(false))])
        let client = try client(http)
        let model = RecordingRestoreReviewModel()
        await model.refresh(client: client)
        XCTAssertTrue(model.isPaused)
        XCTAssertFalse(model.canResume)
        model.acknowledged = true
        XCTAssertTrue(model.canResume)
        await model.resume(client: client, stepUp: confirm)
        XCTAssertTrue(model.resumed)
        XCTAssertFalse(model.isPaused)
        XCTAssertEqual(sent(http)[1], "POST /admin/recordings/restore-review/resume")
        XCTAssertEqual(body(http.requests[1]), #"{"version":"a"}"#)
        for (name, value) in PrivacyClient.appStepUpHeaders {
            XCTAssertEqual(http.requests[1].value(forHTTPHeaderField: name), value)
        }
    }

    func testAnAcceptedResumeThatChangedNothingIsNotASuccess() async throws {
        let http = SafariScriptedHTTP([(200, review(true)), (200, "{}"), (200, review(true))])
        let client = try client(http)
        let model = RecordingRestoreReviewModel()
        await model.refresh(client: client)
        model.acknowledged = true
        await model.resume(client: client, stepUp: confirm)
        XCTAssertFalse(model.resumed)
        XCTAssertTrue(model.isPaused)
        XCTAssertTrue(model.failure?.hasPrefix("Resuming could not be confirmed.") == true)
    }

    func testChangedChoicesAskAgain() async throws {
        let http = SafariScriptedHTTP([
            (200, review(true)), (409, #"{"error":"changed"}"#), (200, review(true, version: "b", model: nil, pending: true)),
        ])
        let client = try client(http)
        let model = RecordingRestoreReviewModel()
        await model.refresh(client: client)
        model.acknowledged = true
        await model.resume(client: client, stepUp: confirm)
        XCTAssertEqual(model.failure, "Recording choices changed. Review the current choices and confirm again.")
        XCTAssertFalse(model.acknowledged)
        // Waiting audio with no model to transcribe it cannot be resumed at all.
        model.acknowledged = true
        XCTAssertFalse(model.canResume)
    }

    func testPhonesThatMayNotAskShowNothing() async throws {
        for status in [403, 404] {
            let model = RecordingRestoreReviewModel()
            try await model.refresh(client: client(SafariScriptedHTTP([(status, #"{"error":"no"}"#)])))
            XCTAssertFalse(model.isPaused)
            XCTAssertNil(model.failure)
        }
    }
}

/// Answers by path, 404 for any other.
private final class RecordingsRoutedHTTP: URLSessionLike, @unchecked Sendable {
    var answers: [String: (Int, String)]
    private(set) var requests: [URLRequest] = []
    private let lock = NSLock()

    init(_ answers: [String: (Int, String)]) {
        self.answers = answers
    }

    private func answer(_ request: URLRequest) -> (Int, String) {
        lock.withLock {
            requests.append(request)
            return answers[request.url?.path ?? ""] ?? (404, #"{"error":"not found"}"#)
        }
    }

    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let (status, text) = answer(request)
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)
        else { throw URLError(.badURL) }
        return (Data(text.utf8), response)
    }
}
