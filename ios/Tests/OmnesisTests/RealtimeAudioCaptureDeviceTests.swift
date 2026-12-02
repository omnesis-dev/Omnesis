// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(UIKit)
import AVFoundation
import Foundation
@testable import Omnesis
import SwiftUI
import UIKit
import XCTest

/// Hardware-backed capture; no model inference and no audio content is retained or printed.
@MainActor
final class RealtimeAudioCaptureDeviceTests: XCTestCase {
    func testLiveMicrophoneReachesSerializedGatewayAudioFrames() async throws {
        try await assertLiveCapture(voiceProcessing: true, name: "realtime-live-microphone")
    }

    func testPlainRemoteIOControlReachesSerializedGatewayAudioFrames() async throws {
        try await assertLiveCapture(voiceProcessing: false, name: "realtime-live-remote-io")
    }

    private func assertLiveCapture(voiceProcessing: Bool, name: String) async throws {
        try requireHardwareProbeOptIn()
        let session = RealtimeCallSession()
        session.setupStageForTesting = { stage in
            FileHandle.standardError.write(Data("Realtime capture setup: \(stage)\n".utf8))
        }
        session.configurationRecoveryEnabledForTesting = false
        session.voiceProcessingEnabledForTesting = voiceProcessing
        defer { session.stop() }
        defer { try? renderProof(session, name: name) }
        let granted = await AVAudioApplication.requestRecordPermission()
        XCTAssertTrue(granted, "Grant microphone access to the owned test simulator before running this test")
        guard granted else { return }
        let sent = expectation(description: "Production microphone pipeline emits a gateway PCM message")
        sent.assertForOverFulfill = false
        var packets = 0
        var diagnostics = 0
        session.outgoingMessageForTesting = { message in
            if RealtimeProtocol.event(Data(message.utf8))?["type"] as? String == "client.audio_diagnostics" {
                diagnostics += 1
            }
            guard Self.audioBytes(message) > 0 else { return }
            packets += 1
            sent.fulfill()
        }
        try session.receiveForTesting(["type": "session.ready", "conversationId": "capture-test", "protocolVersion": 2])
        await fulfillment(of: [sent], timeout: 10)
        XCTAssertGreaterThan(packets, 0, session.microphoneStartupDiagnostic)
        XCTAssertEqual(session.status, "Listening", session.microphoneStartupDiagnostic)
        XCTAssertNil(session.error, session.microphoneStartupDiagnostic)
        XCTAssertEqual(diagnostics, 0, "Older gateways must not receive optional diagnostic events")
    }

    func testEngineConfigurationChangeRecoversActualMicrophoneFrames() async throws {
        try requireHardwareProbeOptIn()
        let session = RealtimeCallSession()
        session.setupStageForTesting = { stage in
            FileHandle.standardError.write(Data("Realtime capture setup: \(stage)\n".utf8))
        }
        defer { session.stop() }
        defer { try? renderProof(session, name: "realtime-live-microphone-recovery") }
        let granted = await AVAudioApplication.requestRecordPermission()
        XCTAssertTrue(granted)
        guard granted else { return }
        let initial = expectation(description: "Initial microphone frames")
        initial.assertForOverFulfill = false
        var packets = 0
        session.outgoingMessageForTesting = { message in
            guard Self.audioBytes(message) > 0 else { return }
            packets += 1
            initial.fulfill()
        }
        try session.receiveForTesting([
            "type": "session.ready", "conversationId": "capture-restart-test", "clientAudioDiagnostics": true, "protocolVersion": 2,
        ])
        await fulfillment(of: [initial], timeout: 10)
        guard packets > 0 else { XCTFail(session.microphoneStartupDiagnostic)
            return
        }
        let initialRestarts = session.captureCountersForTesting.restarts
        session.configurationRecoveryEnabledForTesting = false
        session.stopEngineForConfigurationTest()
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(session.engineRunningForTesting, "The build-320 control stays stopped without configuration recovery")
        session.configurationRecoveryEnabledForTesting = true
        let resumed = expectation(description: "Microphone frames resume after configuration stops the engine")
        resumed.assertForOverFulfill = false
        session.outgoingMessageForTesting = { message in
            guard Self.audioBytes(message) > 0 else { return }
            resumed.fulfill()
        }
        session.stopEngineForConfigurationTest()
        await fulfillment(of: [resumed], timeout: 10)
        XCTAssertNil(session.error, session.microphoneStartupDiagnostic)
        XCTAssertEqual(session.captureCountersForTesting.restarts, initialRestarts + 1, session.microphoneStartupDiagnostic)
    }

    private func appleMedia() throws -> LiveAppleMedia {
        LiveAppleMedia(pairing: try Pairing(
            url: XCTUnwrap(URL(string: "https://gateway.example.com")), token: "test-token",
            accountId: "test-account", deviceId: "test-device", gatewayName: "Example gateway"
        ))
    }

    func testAppleMediaCloseDiscardsPlaybackAndCannotRestart() async throws {
        let media = try appleMedia()
        let pcm = Data(repeating: 0, count: 4800)
        let event = try JSONSerialization.data(withJSONObject: ["type": "session.output_audio.delta", "delta": pcm.base64EncodedString()])
        try media.receiveForTesting(event)
        XCTAssertEqual(media.playbackBytesForTesting, pcm.count)
        media.close()
        media.close()
        XCTAssertEqual(media.playbackBytesForTesting, 0)
        XCTAssertFalse(media.resourcesHeldForTesting)
        XCTAssertThrowsError(try media.receiveForTesting(event))
        do {
            try await media.startMicrophone()
            XCTFail("A closed media lease cannot acquire the microphone")
        } catch is CancellationError {} catch { XCTFail("Unexpected error: \(error)") }
        XCTAssertFalse(media.resourcesHeldForTesting)
    }

    func testAppleMediaCancelledStartupAcquiresNoMicrophoneOrNetwork() async throws {
        let media = try appleMedia()
        media.sendForTesting = { _ in XCTFail("Cancelled startup sent audio") }
        let start = Task { @MainActor in try await media.startMicrophone() }
        start.cancel()
        do {
            try await start.value
            XCTFail("Cancelled capture must not start")
        } catch is CancellationError {} catch { XCTFail("Unexpected error: \(error)") }
        XCTAssertFalse(media.resourcesHeldForTesting)
        XCTAssertFalse(media.captureReadyForTesting)
    }

    func testAppleMediaActualCaptureReadinessCleanupAndReopen() async throws {
        try requireHardwareProbeOptIn()
        let granted = await AVAudioApplication.requestRecordPermission()
        XCTAssertTrue(granted)
        guard granted else { return }
        // Two consecutive real audio engines prove that the first call released
        // its process-wide lease and that the next one gets fresh microphone frames.
        for _ in 0 ..< 2 {
            let media = try appleMedia()
            defer { media.close() }
            XCTAssertFalse(media.captureReadyForTesting)
            let sent = expectation(description: "Apple microphone reaches the production serialized sender")
            sent.assertForOverFulfill = false
            var packets = 0
            var failure: Error?
            media.onFailure = { failure = $0 }
            media.sendForTesting = { message in
                let event = try XCTUnwrap(RealtimeProtocol.event(Data(message.utf8)))
                XCTAssertEqual(event["type"] as? String, "session.input_audio.append")
                let encoded = try XCTUnwrap(event["audio"] as? String)
                let pcm = try XCTUnwrap(Data(base64Encoded: encoded))
                XCTAssertGreaterThan(pcm.count, 0)
                XCTAssertTrue(pcm.count.isMultiple(of: 2))
                packets += 1
                sent.fulfill()
            }
            try await media.startMicrophone()
            await fulfillment(of: [sent], timeout: 10)
            XCTAssertTrue(media.captureReadyForTesting)
            XCTAssertGreaterThan(packets, 0)
            XCTAssertNil(failure)
            XCTAssertTrue(media.resourcesHeldForTesting)
            let drained = expectation(description: "Apple audio player renders the queued PCM")
            drained.assertForOverFulfill = false
            let output = try JSONSerialization.data(withJSONObject: [
                "type": "session.output_audio.delta", "delta": Data(repeating: 0, count: 4800).base64EncodedString(),
            ])
            try media.receiveForTesting(output)
            XCTAssertEqual(media.playbackBytesForTesting, 4800)
            media.onLevels = { [weak media] _, _ in
                if media?.playbackBytesForTesting == 0 { drained.fulfill() }
            }
            await fulfillment(of: [drained], timeout: 10)
            XCTAssertEqual(media.playbackBytesForTesting, 0)
            media.onLevels = nil
            media.close()
            XCTAssertFalse(media.resourcesHeldForTesting)
            XCTAssertEqual(media.playbackBytesForTesting, 0)
        }
    }

    private func requireHardwareProbeOptIn() throws {
        struct Configuration: Decodable { let enabled: Bool }
        let file = URL(fileURLWithPath: "/tmp/omnesis-ios-audio-capture-test.json")
        guard let data = try? Data(contentsOf: file),
              let configuration = try? JSONDecoder().decode(Configuration.self, from: data), configuration.enabled else {
            throw XCTSkip("Live microphone tests require the explicit local audio-capture test fixture")
        }
    }

    private func renderProof(_ session: RealtimeCallSession, name: String) throws {
        let view = RealtimeCallView(pairing: nil, session: session)
            .environment(AppStore.preview())
            .frame(width: 393, height: 852)
        let renderer = ImageRenderer(content: view)
        let image = try XCTUnwrap(renderer.uiImage)
        let data = try XCTUnwrap(image.pngData())
        let directory = URL(fileURLWithPath: "/tmp/omnesis-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try data.write(to: directory.appendingPathComponent("\(name).png"))
    }

    private static func audioBytes(_ message: String) -> Int {
        guard let event = RealtimeProtocol.event(Data(message.utf8)),
              event["type"] as? String == "input_audio_buffer.append",
              let encoded = event["audio"] as? String,
              let data = Data(base64Encoded: encoded), data.count.isMultiple(of: 2) else { return 0 }
        return data.count
    }
}
#endif
