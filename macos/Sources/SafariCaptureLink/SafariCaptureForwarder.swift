// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import os

/// The Safari extension handler's whole job: wrap the message Safari delivered, pass it to the
/// background service and return the service's answer unchanged. It never adds an address, a
/// credential or a path; the service decides what is sent and where.
///
/// Nothing is written to the socket until its listener has proved it is this Mac's Omnesis
/// background service (`SafariCaptureServerTrust`).
///
/// When the service cannot be reached, or the listener is not the service, a status question is
/// answered as unknown, never as "not paired", which would make the extension drop the pages it
/// holds; a request is answered as a network failure, which keeps the page queued in Safari.
public enum SafariCaptureForwarder {
    public typealias Exchange = (Data) throws -> Data

    public static func forward(_ message: Any?) -> [String: Any] {
        forward(message) { request in
            try verifiedExchange(at: SafariCaptureLink.socketURL(), server: SafariCaptureServerTrust.backgroundService())(request)
        }
    }

    /// One exchange with the listener at `path`, sent only once it runs `server`'s code.
    public static func verifiedExchange(at path: URL, server: SafariCaptureServerTrust.Identity) -> Exchange {
        { request in
            try SafariCaptureLink.exchange(request, at: path) { fd in
                try SafariCaptureServerTrust.verify(socket: fd, is: server)
            }
        }
    }

    public static func forward(_ message: Any?, exchange: Exchange) -> [String: Any] {
        guard let message = message as? [String: Any], let type = message["type"] as? String else {
            return ["ok": false, "reason": "refused"]
        }
        let unreachable: [String: Any] = type == "status"
            ? ["ok": false, "reason": "unavailable"]
            : ["ok": false, "reason": "network"]
        let request: Data
        do {
            request = try SafariCaptureLink.request(.native, fields: ["message": message])
        } catch {
            return ["ok": false, "reason": "refused"]
        }
        do {
            return try SafariCaptureLink.decode(exchange(request))
        } catch {
            log.notice("The Omnesis background service did not answer Safari: \(String(describing: error), privacy: .public)")
            return unreachable
        }
    }

    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "safari-extension")
}
