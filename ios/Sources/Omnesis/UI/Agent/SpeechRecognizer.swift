// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// A pending permission prompt cannot start recording after its capture was
/// cancelled or another request replaced it. All accesses use the main thread.
struct SpeechPermissionRequest {
    private var generation: UUID?

    mutating func begin() -> UUID {
        let generation = UUID()
        self.generation = generation
        return generation
    }

    func owns(_ generation: UUID) -> Bool {
        self.generation == generation
    }

    mutating func cancel() {
        generation = nil
    }
}

#if canImport(Speech) && canImport(UIKit)
import AVFoundation
import Speech
import SwiftUI

/// Wraps iOS on-device speech recognition into an `@Observable` class
/// that the agent composer can drive. Manages the full lifecycle:
/// permission requests, audio session configuration, and streaming
/// transcription via `SFSpeechAudioBufferRecognitionRequest`.
@available(iOS 17.0, *)
@Observable
final class SpeechRecognizer {
    // MARK: - Public state

    enum State: Equatable {
        /// Idle — mic button shows the default microphone icon.
        case idle
        /// Actively listening — mic button pulses, waveform animates.
        case listening
        /// The recognizer is finishing up after the user stopped.
        case finishing
        /// Permission was denied or the device lacks speech support.
        case unavailable
    }

    private(set) var state: State = .idle
    /// Live transcript updated as the user speaks.
    private(set) var transcript: String = ""

    var isListening: Bool {
        state == .listening
    }

    /// Also receives the microphone's buffers while listening, when set —
    /// Tell Omnesis records a capture for gateway transcription this way.
    /// Read when a session starts.
    @ObservationIgnored var audioSink: DictationAudioSink?

    // MARK: - Private

    private let speechRecognizer = SFSpeechRecognizer(locale: Locale.current)
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private let audioEngine = AVAudioEngine()
    private var audioSessionLease = AudioSessionLease()
    @ObservationIgnored private var permissionRequest = SpeechPermissionRequest()

    // MARK: - Lifecycle

    #if DEBUG
    private var previewOnly = false
    /// Snapshot rendering must not request live microphone or speech access.
    /// The snapshot suite scopes this override and restores its previous value.
    static var permissionRequestsDisabledForSnapshots = false
    #endif

    /// Read permission state without presenting a system prompt over another app task.
    /// Undecided permissions remain available to request when the owner starts dictation.
    func refreshPermissions() {
        #if DEBUG
        if previewOnly || Self.permissionRequestsDisabledForSnapshots { return }
        if ProcessInfo.processInfo.environment["DEMO_AUTO_SEND"] != nil {
            state = .unavailable
            return
        }
        #endif
        guard state != .listening, state != .finishing else { return }
        let speech = SFSpeechRecognizer.authorizationStatus()
        let microphone = AVAudioApplication.shared.recordPermission
        state = speech == .denied || speech == .restricted || microphone == .denied ? .unavailable : .idle
    }

    /// Request permissions only when the owner starts dictation or opens a recording capture.
    /// Listening begins after both grants; denial never starts the microphone.
    func requestPermissionsAndStart() {
        #if DEBUG
        if previewOnly {
            startListening()
            return
        }
        if Self.permissionRequestsDisabledForSnapshots { return }
        // Recorded demos use scripted input and never request live speech access.
        if ProcessInfo.processInfo.environment["DEMO_AUTO_SEND"] != nil {
            state = .unavailable
            return
        }
        #endif
        let permissionGeneration = permissionRequest.begin()
        SFSpeechRecognizer.requestAuthorization { [weak self] authStatus in
            DispatchQueue.main.async {
                guard let self, self.permissionRequest.owns(permissionGeneration) else { return }
                guard authStatus == .authorized else {
                    self.state = .unavailable
                    return
                }
                AVAudioApplication.requestRecordPermission { [weak self] granted in
                    DispatchQueue.main.async {
                        guard let self, self.permissionRequest.owns(permissionGeneration) else { return }
                        if granted {
                            self.startListening()
                        } else {
                            self.state = .unavailable
                        }
                    }
                }
            }
        }
    }

    /// Toggle: start listening if idle, stop if already listening.
    func toggle() {
        switch state {
        case .idle:
            requestPermissionsAndStart()
        case .listening:
            stopListening()
        case .finishing, .unavailable:
            break
        }
    }

    /// Begin streaming speech recognition.
    func startListening() {
        permissionRequest.cancel()
        #if DEBUG
        if previewOnly { state = .listening
            return
        }
        #endif
        guard state == .idle else { return }
        guard let speechRecognizer, speechRecognizer.isAvailable else {
            state = .unavailable
            return
        }

        // Recording starts only after the explicit permission request has succeeded.
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
            state = .unavailable
            return
        }

        do {
            try startAudioSession()
        } catch {
            state = .unavailable
            return
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        // Prefer on-device recognition for privacy + latency.
        if #available(iOS 18.0, *) {
            request.requiresOnDeviceRecognition = true
        } else {
            request.requiresOnDeviceRecognition = speechRecognizer.supportsOnDeviceRecognition
        }

        // UIKit drives this synchronous session lifecycle on the main thread.
        // The executor assertion keeps cached hints off a background caller.
        MainActor.assumeIsolated {
            TranscriptionVocabularyCache.shared.apply(
                to: request,
                supportsOnDeviceRecognition: speechRecognizer.supportsOnDeviceRecognition
            )
        }

        recognitionRequest = request
        transcript = ""
        state = .listening

        let activeGeneration = audioSessionLease.generation
        recognitionTask = speechRecognizer.recognitionTask(with: request) { [weak self] result, error in
            guard let self else { return }
            DispatchQueue.main.async {
                guard self.audioSessionLease.owns(activeGeneration) else { return }
                if let result {
                    self.transcript = result.bestTranscription.formattedString
                }
                if error != nil || (result?.isFinal ?? false) {
                    self.finishSession(expectedGeneration: activeGeneration)
                }
            }
        }

        let inputNode = audioEngine.inputNode
        let recordingFormat = inputNode.outputFormat(forBus: 0)
        let sink = audioSink
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: recordingFormat) { buffer, _ in
            request.append(buffer)
            sink?.append(buffer)
        }

        audioEngine.prepare()
        do {
            try audioEngine.start()
        } catch {
            finishSession()
        }
    }

    /// Stop listening and finalize the transcript.
    func stopListening() {
        #if DEBUG
        if previewOnly { state = .idle
            return
        }
        #endif
        guard state == .listening else { return }
        state = .finishing
        audioEngine.stop()
        audioEngine.inputNode.removeTap(onBus: 0)
        recognitionRequest?.endAudio()
        // The recognition task's completion handler will call
        // `finishSession` once `isFinal` arrives.

        // Safety timeout — if the task never fires isFinal (can happen
        // when the user stops after very short input), force-finish
        // after 1.5s.
        let activeGeneration = audioSessionLease.generation
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
            guard let self, self.audioSessionLease.owns(activeGeneration), self.state == .finishing else { return }
            self.finishSession(expectedGeneration: activeGeneration)
        }
    }

    /// Hard cancel — discard everything without committing.
    func cancel() {
        permissionRequest.cancel()
        recognitionTask?.cancel()
        finishSession()
        transcript = ""
    }

    // MARK: - Preview support

    #if DEBUG
    /// Creates a recognizer pre-set to a given state for SwiftUI previews
    /// and snapshot tests. Not available in release builds.
    static func preview(state: State, transcript: String = "") -> SpeechRecognizer {
        let r = SpeechRecognizer()
        r.previewOnly = true
        r.state = state
        r.transcript = transcript
        return r
    }
    #endif

    // MARK: - Private helpers

    private func startAudioSession() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: .duckOthers)
        try session.setActive(true, options: .notifyOthersOnDeactivation)
        audioSessionLease.begin()
    }

    private func finishSession(expectedGeneration: UUID? = nil) {
        guard audioSessionLease.release(expectedGeneration: expectedGeneration) else { return }
        audioEngine.stop()
        audioEngine.inputNode.removeTap(onBus: 0)
        recognitionRequest = nil
        recognitionTask = nil
        // `.unavailable` is sticky: permission denial or a missing
        // recognizer isn't cured by tearing down a session, and
        // resetting to .idle here would re-enable mic buttons that can
        // never record.
        if state != .unavailable { state = .idle }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

// MARK: - Pulsing mic animation

/// A pulsating circle that radiates outward from the mic button while
/// speech recognition is active. Two concentric rings scale up and
/// fade out on a perpetual loop, staggered by half a period.
@available(iOS 17.0, *)
struct MicPulseRing: View {
    let color: Color
    @State private var animate = false

    var body: some View {
        ZStack {
            ring(delay: 0)
            ring(delay: 0.6)
        }
        .onAppear { animate = true }
        // Lazy containers (List rows) tear down the display subtree on
        // recycle but keep @State: without this reset, re-insertion
        // would see `animate` already true, fire no new animation
        // transaction, and freeze the rings at their invisible end
        // state.
        .onDisappear { animate = false }
    }

    private func ring(delay: Double) -> some View {
        Circle()
            .stroke(color, lineWidth: 2)
            .scaleEffect(animate ? 2.2 : 1.0)
            .opacity(animate ? 0 : 0.6)
            .animation(
                .easeOut(duration: 1.2)
                    .repeatForever(autoreverses: false)
                    .delay(delay),
                value: animate
            )
    }
}
#endif
