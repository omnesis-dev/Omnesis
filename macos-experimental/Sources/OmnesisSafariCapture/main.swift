// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Darwin
import Foundation
import os
import SafariCaptureLink
import SafariCaptureService

/// The Safari capture agent. Omnesis registers it with launchd from
/// Contents/Library/LaunchAgents/dev.omnesis.desktop.capture.plist, which declares the capture Mach
/// service; launchd starts this process when the extension, the app or the background helper first
/// connects, and only this process can receive on that name.
let log = Logger(subsystem: "dev.omnesis.desktop", category: "safari-capture")
guard let team = SafariCaptureLink.signingTeam() else {
    log.error("The Safari capture agent is not signed by a team and cannot serve")
    exit(EX_CONFIG)
}

let delegate = SafariCaptureListener.live(team: team, service: .live())
let listener = NSXPCListener(machServiceName: SafariCaptureLink.serviceName(team: team))
listener.delegate = delegate
listener.resume()
dispatchMain()
