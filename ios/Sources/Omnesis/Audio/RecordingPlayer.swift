// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
#if os(iOS)
import AVFAudio
import UIKit
#endif

/// The kept audio of a recording laid end to end, so one scrubber covers it.
/// Chunks whose audio is gone take no room.
struct RecordingTimeline: Equatable {
    struct Segment: Equatable {
        let seq: Int
        /// Where it begins on the scrubber, in seconds.
        let start: Double
        let duration: Double
        /// Where it begins in the recording itself, in seconds.
        let offset: Double
    }

    let segments: [Segment]

    var duration: Double {
        segments.last.map { $0.start + $0.duration } ?? 0
    }

    init(recording: RecordingSummary, chunks: [RecordingChunk]) {
        var next = 0.0
        var segments: [Segment] = []
        for chunk in chunks.sorted(by: { $0.seq < $1.seq }) where chunk.isPlayable && chunk.durationMs > 0 {
            let length = chunk.durationMs / 1000
            let offset = if let from = recording.startedAt, let at = chunk.startedAt {
                max(0, at.timeIntervalSince(from))
            } else {
                next
            }
            segments.append(Segment(seq: chunk.seq, start: next, duration: length, offset: offset))
            next += length
        }
        self.segments = segments
    }

    /// The segment that holds `position`; the last one at the very end.
    func index(at position: Double) -> Int? {
        segments.lastIndex { $0.start <= max(0, position) }
    }

    func start(ofChunk seq: Int) -> Double? {
        segments.first { $0.seq == seq }?.start
    }

    /// Where `position` on the scrubber is in the recording itself.
    func recordingOffset(at position: Double) -> Double {
        guard let index = index(at: position) else { return 0 }
        return segments[index].offset + min(position - segments[index].start, segments[index].duration)
    }
}

/// One loaded stretch of audio, played from memory.
@MainActor
protocol RecordingAudioOutput: AnyObject {
    var currentTime: Double { get }
    /// Called when it played to its end.
    var onFinish: (() -> Void)? { get set }
    /// Loads `audio` and plays it from `offset` seconds in.
    func play(_ audio: Data, from offset: Double) throws
    func stop()
}

/// Plays a recording's kept audio, one chunk after the other.
///
/// The chunk being played is held in memory and nowhere else: nothing private
/// is written to the phone. It plays under the silent switch like any sound
/// from an app in front, and stops for a call, when headphones come out and
/// when the app leaves the screen; it goes on only when the owner says so.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
final class RecordingPlayer {
    enum State: Equatable { case stopped, loading, playing }

    private(set) var state = State.stopped
    /// Seconds along the scrubber.
    private(set) var position = 0.0
    private(set) var failure: String?
    private(set) var timeline: RecordingTimeline

    @ObservationIgnored private let load: (Int) async throws -> Data
    @ObservationIgnored private let output: RecordingAudioOutput
    /// The last chunk read, so pausing and seeking inside it reads nothing again.
    @ObservationIgnored private var held: (seq: Int, audio: Data)?
    @ObservationIgnored private var playing: Int?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var generation = 0

    init(
        timeline: RecordingTimeline,
        output: RecordingAudioOutput,
        load: @escaping (Int) async throws -> Data
    ) {
        self.timeline = timeline
        self.output = output
        self.load = load
        output.onFinish = { [weak self] in self?.finishedSegment() }
    }

    /// The chunk under the scrubber.
    var currentChunk: Int? {
        timeline.index(at: position).map { timeline.segments[$0].seq }
    }

    /// Takes a re-read recording, keeping the place when its audio did not change.
    func update(_ next: RecordingTimeline) {
        guard next != timeline else { return }
        pause()
        let seq = currentChunk
        timeline = next
        position = seq.flatMap(next.start(ofChunk:)) ?? 0
        held = nil
    }

    func toggle() {
        if state == .stopped { play() } else { pause() }
    }

    func play() {
        guard !timeline.segments.isEmpty else { return }
        if position >= timeline.duration { position = 0 }
        start()
    }

    func play(chunk seq: Int) {
        guard let start = timeline.start(ofChunk: seq) else { return }
        seek(to: start)
        play()
    }

    func pause() {
        generation += 1
        work?.cancel()
        work = nil
        if state == .playing { tick() }
        output.stop()
        playing = nil
        state = .stopped
    }

    /// Moves along the scrubber, going on playing from there if it was playing.
    func seek(to seconds: Double) {
        let wasRunning = state != .stopped
        pause()
        position = min(max(0, seconds), timeline.duration)
        if wasRunning { play() }
    }

    func skip(_ seconds: Double) {
        tick()
        seek(to: position + seconds)
    }

    /// Reads the output's clock into `position`; the page calls it while playing.
    func tick() {
        guard state == .playing, let playing else { return }
        let segment = timeline.segments[playing]
        position = segment.start + min(max(0, output.currentTime), segment.duration)
    }

    private func start() {
        guard let index = timeline.index(at: position) else { return }
        let segment = timeline.segments[index]
        generation += 1
        let current = generation
        failure = nil
        if let held, held.seq == segment.seq {
            begin(index, audio: held.audio)
            return
        }
        state = .loading
        work = Task { [weak self, load] in
            do {
                let audio = try await load(segment.seq)
                guard let self, generation == current else { return }
                held = (segment.seq, audio)
                begin(index, audio: audio)
            } catch {
                guard let self, generation == current else { return }
                state = .stopped
                failure = if case .notFound? = error as? GatewayClient.Error {
                    String(localized: "The audio is gone.")
                } else {
                    recordingFailure(error, fallback: String(localized: "The audio could not be loaded."))
                }
            }
        }
    }

    private func begin(_ index: Int, audio: Data) {
        do {
            try output.play(audio, from: position - timeline.segments[index].start)
            playing = index
            state = .playing
        } catch {
            playing = nil
            state = .stopped
            failure = String(localized: "The audio could not be played.")
        }
    }

    private func finishedSegment() {
        guard state == .playing, let playing else { return }
        self.playing = nil
        output.stop()
        guard playing + 1 < timeline.segments.count else {
            position = timeline.duration
            state = .stopped
            return
        }
        position = timeline.segments[playing + 1].start
        start()
    }
}

#if os(iOS)
/// The phone's speaker, for one chunk at a time.
@available(iOS 17.0, *)
@MainActor
final class RecordingSpeakerOutput: NSObject, RecordingAudioOutput, AVAudioPlayerDelegate {
    var onFinish: (() -> Void)?
    /// Called when the system, not the owner, wants the sound to stop.
    var onInterrupted: (() -> Void)?
    private var player: AVAudioPlayer?
    private var observers: [NSObjectProtocol] = []
    private var lease = AudioSessionLease()

    var currentTime: Double {
        player?.currentTime ?? 0
    }

    override init() {
        super.init()
        let center = NotificationCenter.default
        observe(center, AVAudioSession.interruptionNotification) { note in
            note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue
        }
        observe(center, AVAudioSession.routeChangeNotification) { note in
            note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
                == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
        }
        observe(center, UIApplication.didEnterBackgroundNotification) { _ in true }
    }

    private func observe(
        _ center: NotificationCenter,
        _ name: Notification.Name,
        when matches: @escaping @Sendable (Notification) -> Bool
    ) {
        observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
            guard matches(note) else { return }
            MainActor.assumeIsolated { self?.onInterrupted?() }
        })
    }

    deinit {
        observers.forEach(NotificationCenter.default.removeObserver)
    }

    func play(_ audio: Data, from offset: Double) throws {
        let next = try AVAudioPlayer(data: audio)
        // Quiet while the phone is on silent, and nothing else plays over it.
        try AVAudioSession.sharedInstance().setCategory(.soloAmbient, mode: .default)
        try AVAudioSession.sharedInstance().setActive(true)
        lease.begin()
        next.delegate = self
        next.currentTime = min(max(0, offset), next.duration)
        player = next
        guard next.play() else {
            stop()
            throw CocoaError(.fileReadCorruptFile)
        }
    }

    func stop() {
        player?.delegate = nil
        player?.stop()
        player = nil
        if lease.release() {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully _: Bool) {
        let finished = ObjectIdentifier(player)
        Task { @MainActor [weak self] in
            guard let self, self.player.map(ObjectIdentifier.init) == finished else { return }
            onFinish?()
        }
    }
}
#endif
