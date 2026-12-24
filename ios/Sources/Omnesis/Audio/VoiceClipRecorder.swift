// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import AVFAudio
import Foundation
import Observation
import UIKit

/// Records someone reading a passage aloud, to enrol their voice.
///
/// The clip exists as one protected temporary file while it is recorded, and is
/// deleted as soon as it is read, cancelled or cut short: only the gateway's
/// summary of the voice outlives the screen.
@available(iOS 17.0, *)
@MainActor
@Observable
final class VoiceClipRecorder {
    enum Problem: Equatable { case denied, failed, interrupted }

    private(set) var isRecording = false
    private(set) var startedAt: Date?
    private(set) var problem: Problem?

    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    @ObservationIgnored private var lease = AudioSessionLease()
    @ObservationIgnored private var starting = false

    func start() async {
        guard !isRecording, !starting else { return }
        starting = true
        defer { starting = false }
        problem = nil
        guard await AVAudioApplication.requestRecordPermission() else {
            problem = .denied
            return
        }
        guard !Task.isCancelled else { return }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("voice-\(UUID().uuidString).m4a")
        do {
            try AVAudioSession.sharedInstance().setCategory(.record, mode: .default)
            try AVAudioSession.sharedInstance().setActive(true)
            lease.begin()
            FileManager.default.createFile(atPath: url.path, contents: nil, attributes: [.protectionKey: FileProtectionType.complete])
            let next = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: 44100,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 64000,
            ])
            guard next.record() else { throw CocoaError(.fileWriteUnknown) }
            recorder = next
            startedAt = Date()
            isRecording = true
            watchForInterruptions()
        } catch {
            try? FileManager.default.removeItem(at: url)
            release()
            problem = .failed
        }
    }

    /// Ends the recording and returns the clip; nil when there is none to read.
    func finish() -> RecordingsClient.VoiceClip? {
        guard let recorder else { return nil }
        recorder.stop()
        let data = try? Data(contentsOf: recorder.url)
        discard()
        guard let data, !data.isEmpty else {
            problem = .failed
            return nil
        }
        return RecordingsClient.VoiceClip(data: data, filename: "voice.m4a", contentType: "audio/mp4")
    }

    func cancel() {
        discard()
        problem = nil
    }

    private func discard() {
        recorder?.stop()
        recorder?.deleteRecording()
        recorder = nil
        isRecording = false
        startedAt = nil
        release()
    }

    private func release() {
        observers.forEach(NotificationCenter.default.removeObserver)
        observers = []
        if lease.release() {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// A call, or leaving the app, ends the reading: half a passage enrols nobody.
    private func watchForInterruptions() {
        for name in [AVAudioSession.interruptionNotification, UIApplication.didEnterBackgroundNotification] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, self.isRecording else { return }
                    self.discard()
                    self.problem = .interrupted
                }
            })
        }
    }
}
#endif
