// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One frame of the gateway's signal stream that matters to the approval centre.
enum DesktopApprovalSignal: Equatable, Sendable {
    /// The stream (re)opened: everything may have changed while it was away.
    case ready
    /// The waiting items of `topic` were created or decided.
    case changed(DesktopApprovalTopic)
    /// The stream is alive.
    case beat
}

/// Reads `event:`/`data:` lines into signals. A topic this build does not know is skipped, so a
/// gateway that signals more topics later changes nothing here.
struct DesktopApprovalSignalParser {
    private var event = ""
    private var data = ""

    /// Takes one line without its line ending; a blank line ends a frame and may yield its signal.
    mutating func consume(line raw: String) -> DesktopApprovalSignal? {
        let line = raw.hasSuffix("\r") ? String(raw.dropLast()) : raw
        guard line.isEmpty else {
            if line.hasPrefix("event:") {
                event = line.dropFirst(6).trimmingCharacters(in: .whitespaces)
            } else if line.hasPrefix("data:") {
                data += line.dropFirst(5).trimmingCharacters(in: .whitespaces)
            }
            return nil
        }
        defer {
            event = ""
            data = ""
        }
        switch event {
        case "ready": return .ready
        case "beat": return .beat
        case "changed":
            struct Payload: Decodable { let topic: String }
            guard let payload = try? JSONDecoder().decode(Payload.self, from: Data(data.utf8)),
                  let topic = DesktopApprovalTopic(rawValue: payload.topic) else { return nil }
            return .changed(topic)
        default: return nil
        }
    }
}

/// The gateway's live line for this connection's credential: `GET /portal/api/signals`, the
/// stream the portal and the phones listen to, which names a topic whenever its waiting items
/// change. It needs the admin scope every Mac's library credential carries. When it cannot be
/// held (an older gateway, a proxy that closes streams, too many listeners), the approval centre
/// keeps reading on its own schedule.
enum DesktopApprovalSignalStream {
    /// How long after the last frame the stream still counts as alive: two of the gateway's
    /// 25-second beats and some slack.
    static let staleAfter: TimeInterval = 60

    /// Holds the stream until cancelled, reconnecting with a growing pause. `onSignal` hears every
    /// signal; `onClosed` hears that the current stream ended.
    @MainActor
    static func follow(
        api: DesktopAPI,
        onSignal: @escaping @MainActor (DesktopApprovalSignal) async -> Void,
        onClosed: @escaping @MainActor () -> Void
    ) async {
        var pause: Double = 1
        while !Task.isCancelled {
            do {
                let opened = try await stream(api: api, onSignal: onSignal)
                if opened { pause = 1 }
            } catch {
                if Task.isCancelled { return }
            }
            onClosed()
            do { try await Task.sleep(for: .seconds(pause)) } catch { return }
            pause = min(pause * 2, 60)
        }
    }

    /// One stream, until it ends. True when it opened and delivered `ready`.
    @MainActor
    private static func stream(api: DesktopAPI, onSignal: @escaping @MainActor (DesktopApprovalSignal) async -> Void) async throws -> Bool {
        guard let url = URL(string: "portal/api/signals", relativeTo: api.connection.url)?.absoluteURL,
              url.host == api.connection.url.host else { return false }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(api.connection.token)", forHTTPHeaderField: "Authorization")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        // Beats arrive every 25 seconds; a stream silent for longer than this is gone.
        request.timeoutInterval = staleAfter
        let (bytes, response) = try await api.session.bytes(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        var parser = DesktopApprovalSignalParser()
        var opened = false
        for try await line in bytes.eventLines {
            try Task.checkCancellation()
            guard let signal = parser.consume(line: line) else { continue }
            if signal == .ready { opened = true }
            await onSignal(signal)
        }
        return opened
    }
}

extension URLSession.AsyncBytes {
    /// Lines with their blank separators kept: `lines` drops empty lines, and a blank line is what
    /// ends a server-sent event.
    var eventLines: AsyncThrowingStream<String, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                var buffer: [UInt8] = []
                do {
                    for try await byte in self {
                        if byte == 10 {
                            continuation.yield(String(decoding: buffer, as: UTF8.self))
                            buffer.removeAll(keepingCapacity: true)
                        } else {
                            buffer.append(byte)
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
