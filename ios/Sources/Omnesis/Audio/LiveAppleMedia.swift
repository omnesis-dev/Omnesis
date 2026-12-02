// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import AVFAudio
import Foundation

/// In-memory PCM over the paired gateway's Apple TLS transport. The gateway
/// retains provider credentials and owns all conversation and tool authority.
@MainActor
final class LiveAppleMedia: LiveVoiceMedia {
    var onEvent: ((Data) -> Void)?
    var onFailure: ((Error) -> Void)?
    var onLevels: ((Double, Double) -> Void)?
    private let pairing: Pairing
    private var socket: URLSessionWebSocketTask?
    private var receiver: Task<Void, Never>?
    private var sender: Task<Void, Never>?
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var captureMixer: AVAudioMixerNode?
    private var observers: [NSObjectProtocol] = []
    private var pending: [Data] = []
    private var pendingBytes = 0
    private var playback = RealtimePlaybackBuffer(maximumBytes: LiveAudioProtocol.maximumPlaybackBytes)
    private var muted = true
    private var closed = false
    private var captureWaiter: CheckedContinuation<Void, Error>?
    private var captureDeadline: Task<Void, Never>?
    private var captureReady = false
    private var outputLevel = 0.0
    private var captureTapInstalled = false
    private var epoch = UUID()
    private static var audioLease = AudioSessionLease()
    private var leaseGeneration: UUID?

    init(pairing: Pairing) {
        self.pairing = pairing
    }

    #if DEBUG
    /// Replaces only the network write; microphone capture and PCM serialization stay live.
    var sendForTesting: (@MainActor (String) async throws -> Void)?
    var captureReadyForTesting: Bool {
        captureReady
    }

    var resourcesHeldForTesting: Bool {
        engine != nil || socket != nil || leaseGeneration != nil
    }

    var playbackBytesForTesting: Int {
        playback.retainedPCMBytes
    }

    func receiveForTesting(_ data: Data) throws {
        guard !closed else { throw CancellationError() }
        try receive(data)
    }
    #endif

    func connect(path: String) async throws {
        guard !closed, socket == nil else { throw CancellationError() }
        let socket = try OmnesisURLSession.shared.webSocketTask(with: LiveAudioProtocol.mediaRequest(pairing: pairing, path: path))
        self.socket = socket
        socket.maximumMessageSize = LiveAudioProtocol.maximumPlaybackBytes
        socket.resume()
        receiver = Task { [weak self] in
            do {
                while !Task.isCancelled {
                    let message = try await socket.receive()
                    guard let self, !closed else { return }
                    let data: Data
                    switch message {
                    case .data(let value): data = value
                    case .string(let value): data = Data(value.utf8)
                    @unknown default: throw URLError(.cannotDecodeContentData)
                    }
                    try receive(data)
                }
            } catch {
                guard let self, !closed, !Task.isCancelled else { return }
                fail(error)
            }
        }
    }

    private func receive(_ data: Data) throws {
        guard let event = RealtimeProtocol.event(data) else { throw URLError(.cannotDecodeContentData) }
        if event["type"] as? String == "session.output_audio.delta" {
            let pcm = try LiveAudioProtocol.outputPCM(event, retainedBytes: playback.retainedPCMBytes)
            guard playback.append(pcm, itemID: nil) else {
                throw RealtimeCallFailure(code: "playback_failed", fatal: true, retryable: true)
            }
            outputLevel = Self.level(pcm)
            pumpPlayback()
        } else { onEvent?(data) }
    }

    func startMicrophone() async throws {
        try await withTaskCancellationHandler {
            do {
                try Task.checkCancellation()
                try await beginMicrophone()
                try Task.checkCancellation()
            } catch {
                close()
                throw error
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.close() }
        }
    }

    private func beginMicrophone() async throws {
        var hasTransport = socket != nil
        #if DEBUG
        hasTransport = hasTransport || sendForTesting != nil
        #endif
        guard !closed, hasTransport else { throw CancellationError() }
        guard leaseGeneration == nil, !Self.audioLease.owns(Self.audioLease.generation) else {
            throw RealtimeCallFailure(code: "session_busy", fatal: true, retryable: true)
        }
        Self.audioLease.begin()
        leaseGeneration = Self.audioLease.generation
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
        try session.setActive(true)
        let engine = AVAudioEngine()
        self.engine = engine
        let input = engine.inputNode
        try input.setVoiceProcessingEnabled(true)
        input.isVoiceProcessingInputMuted = false
        let format = input.outputFormat(forBus: 0)
        let encoder = try RealtimePCMEncoder(inputFormat: format)
        let player = AVAudioPlayerNode()
        self.player = player
        engine.attach(player)
        guard let playbackFormat = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1) else {
            throw URLError(.cannotDecodeContentData)
        }
        captureMixer = RealtimeAudioGraph.connect(
            input: input,
            inputFormat: format,
            playback: player,
            playbackFormat: playbackFormat,
            engine: engine
        )
        let generation = epoch
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            do {
                guard let pcm = try encoder.encode(buffer) else { return }
                let level = Self.level(pcm)
                Task { @MainActor [weak self] in
                    guard let self, !closed, epoch == generation else { return }
                    if !captureReady {
                        captureReady = true
                        captureDeadline?.cancel()
                        captureWaiter?.resume()
                        captureWaiter = nil
                    }
                    if !muted { enqueue(pcm) }
                    onLevels?(muted ? 0 : level, playback.isEmpty ? 0 : outputLevel)
                }
            } catch {
                Task { @MainActor [weak self] in
                    guard let self, epoch == generation else { return }
                    fail(RealtimeCallFailure(code: "microphone_failed", fatal: true, retryable: true))
                }
            }
        }
        captureTapInstalled = true
        observeInterruptions(engine: engine, generation: generation)
        engine.prepare()
        try engine.start()
        player.play()
        muted = false
        pumpPlayback()
        if !captureReady {
            try await withCheckedThrowingContinuation { continuation in
                captureWaiter = continuation
                captureDeadline = Task { [weak self] in
                    do { try await Task.sleep(for: .seconds(8)) } catch { return }
                    self?.fail(RealtimeCallFailure(code: "microphone_failed", fatal: true, retryable: true))
                }
            }
        }
    }

    private func observeInterruptions(engine: AVAudioEngine, generation: UUID) {
        for name in [AVAudioSession.interruptionNotification, Notification.Name.AVAudioEngineConfigurationChange] {
            observers.append(NotificationCenter.default.addObserver(
                forName: name,
                object: name == Notification.Name.AVAudioEngineConfigurationChange ? engine : AVAudioSession.sharedInstance(),
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self, !closed, epoch == generation else { return }
                    if name == Notification.Name.AVAudioEngineConfigurationChange, self.engine?.isRunning == true { return }
                    fail(RealtimeCallFailure(code: "audio_interrupted", fatal: true, retryable: true))
                }
            })
        }
    }

    private nonisolated static func level(_ data: Data) -> Double {
        data.withUnsafeBytes { bytes in
            var peak = 0.0
            for offset in stride(from: 0, to: data.count, by: 2) {
                let sample = Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: offset, as: Int16.self))
                peak = max(peak, abs(Double(sample)) / 32768)
            }
            return peak
        }
    }

    private func enqueue(_ pcm: Data) {
        // At 24 kHz mono PCM16 this bounds unsent microphone audio to 500 ms.
        guard pendingBytes + pcm.count <= 24000 else {
            fail(URLError(.networkConnectionLost))
            return
        }
        pending.append(pcm)
        pendingBytes += pcm.count
        guard sender == nil else { return }
        sender = Task { [weak self] in
            defer { self?.sender = nil }
            do {
                while let self, !closed, !Task.isCancelled, !pending.isEmpty {
                    let pcm = pending.removeFirst()
                    pendingBytes -= pcm.count
                    let data = try JSONSerialization.data(withJSONObject: [
                        "type": "session.input_audio.append",
                        "audio": pcm.base64EncodedString(),
                    ])
                    guard let message = String(data: data, encoding: .utf8) else {
                        throw URLError(.cannotDecodeContentData)
                    }
                    try await sendMessage(message)
                }
            } catch {
                guard let self, !closed else { return }
                fail(error)
            }
        }
    }

    private func sendMessage(_ message: String) async throws {
        #if DEBUG
        if let sendForTesting { try await sendForTesting(message)
            return
        }
        #endif
        guard let socket, !closed else { throw CancellationError() }
        try await socket.send(.string(message))
    }

    private func pumpPlayback() {
        guard let player, let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1) else { return }
        let frame: Int64 = if let time = player.lastRenderTime, let position = player.playerTime(forNodeTime: time),
                              position.sampleRate > 0 {
            max(0, Int64(Double(position.sampleTime) * 24000 / position.sampleRate))
        } else { 0 }
        while let packet = playback.nextPacket(renderedFrame: frame) {
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(packet.frameCount)),
                  let samples = buffer.floatChannelData?[0] else {
                fail(RealtimeCallFailure(code: "playback_failed", fatal: true, retryable: true))
                return
            }
            buffer.frameLength = buffer.frameCapacity
            packet.data.withUnsafeBytes { bytes in
                for index in 0 ..< Int(buffer.frameLength) {
                    samples[index] = Float(Int16(littleEndian: bytes.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32768
                }
            }
            let generation = epoch
            player.scheduleBuffer(
                buffer,
                at: AVAudioTime(sampleTime: packet.startFrame, atRate: 24000),
                completionCallbackType: .dataPlayedBack
            ) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self, !closed, epoch == generation else { return }
                    playback.complete(token: packet.token)
                    pumpPlayback()
                    if playback.isEmpty { onLevels?(0, 0) }
                }
            }
        }
    }

    func enableMicrophone(_ enabled: Bool) {
        muted = !enabled
        if !enabled { pending.removeAll()
            pendingBytes = 0
        }
    }

    private func fail(_ error: Error) {
        guard !closed else { return }
        let waiter = captureWaiter
        captureWaiter = nil
        close()
        waiter?.resume(throwing: error)
        onFailure?(error)
    }

    func close() {
        guard !closed else { return }
        closed = true
        epoch = UUID()
        muted = true
        receiver?.cancel()
        sender?.cancel()
        captureDeadline?.cancel()
        captureWaiter?.resume(throwing: CancellationError())
        captureWaiter = nil
        socket?.cancel(with: .goingAway, reason: nil)
        socket = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        if let engine {
            if captureTapInstalled { engine.inputNode.removeTap(onBus: 0) }
            engine.stop()
        }
        captureTapInstalled = false
        player?.stop()
        engine = nil
        player = nil
        captureMixer = nil
        playback.reset()
        pending.removeAll()
        pendingBytes = 0
        if let leaseGeneration, Self.audioLease.release(expectedGeneration: leaseGeneration) {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
        leaseGeneration = nil
    }
}
#endif
