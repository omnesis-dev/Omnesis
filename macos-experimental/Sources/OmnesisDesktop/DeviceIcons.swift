// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import os

/// How a device is drawn wherever the app shows one: the platform's own mark for an iPhone, an
/// Android phone and the browser extension, the marks the web portal shows on its pairing tiles, and
/// a symbol for every other kind. A computer is drawn as a laptop or a desktop.
enum DesktopDeviceIcon {
    /// The symbol for a device of `kind`. For a computer, `laptop` is what this Mac knows about itself
    /// when the device is this Mac; any other computer is read from the name it reports, and one whose
    /// name says neither is drawn as the portal draws every computer, a laptop.
    static func symbol(kind: String?, name: String, thisMac: Bool = false, laptop: Bool? = nil) -> String {
        guard let kind = DesktopDeviceKind(rawValue: kind ?? "collector") else { return "questionmark.square.dashed" }
        guard kind == .collector else { return kind.symbol }
        if thisMac, let laptop { return laptop ? "laptopcomputer" : "desktopcomputer" }
        return computerIsDesktop(name) ? "desktopcomputer" : "laptopcomputer"
    }

    /// Whether a computer's own name says it stays on a desk ("Studio iMac", "Mac mini").
    static func computerIsDesktop(_ name: String) -> Bool {
        let name = name.lowercased()
        if ["macbook", "laptop", "notebook"].contains(where: name.contains) { return false }
        return ["imac", "mac mini", "mac studio", "mac pro", "desktop"].contains(where: name.contains)
    }

    /// The art for a device: its platform's mark when the library serves one, else its symbol.
    @MainActor
    static func art(kind: String?, name: String = "", thisMac: Bool = false, laptop: Bool? = nil) -> DesktopIdentityArt {
        if let mark = DesktopPlatformMark(kind: kind), let art = DesktopPlatformMarks.shared.art(mark) { return art }
        return DesktopIdentityArt(symbol: symbol(kind: kind, name: name, thisMac: thisMac, laptop: laptop))
    }
}

/// The platform marks the portal bundles for its pairing tiles (`/portal/img/<file>`), with their
/// attribution in TRADEMARKS.md. They come from the library, so no brand art ships with the app.
enum DesktopPlatformMark: String, CaseIterable {
    case apple = "apple-logo.svg"
    case android = "android-logo.svg"
    case chrome = "chrome-logo.svg"

    init?(kind: String?) {
        switch kind {
        case "ios": self = .apple
        case "android": self = .android
        case "browser": self = .chrome
        default: return nil
        }
    }

    /// The Apple mark is black; it is drawn in the page's ink so it reads in both appearances.
    var template: Bool {
        self == .apple
    }
}

/// The platform marks loaded from the current library, as images the icon views draw.
@MainActor @Observable
final class DesktopPlatformMarks {
    static let shared = DesktopPlatformMarks()
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "devices")
    private static let maximumBytes = 64 * 1024
    private(set) var images: [DesktopPlatformMark: String] = [:]
    private var attempted: Set<DesktopPlatformMark> = []
    private var scope: UInt64?

    func art(_ mark: DesktopPlatformMark) -> DesktopIdentityArt? {
        images[mark].map { DesktopIdentityArt(image: $0, template: mark.template) }
    }

    func store(_ mark: DesktopPlatformMark, svg: Data) {
        guard !svg.isEmpty, svg.count <= Self.maximumBytes else { return }
        images[mark] = "data:image/svg+xml;base64," + svg.base64EncodedString()
    }

    /// Loads each mark once per library connection.
    func load(_ context: DesktopAPIContext) async {
        if scope != context.id {
            scope = context.id
            attempted.removeAll()
        }
        for mark in DesktopPlatformMark.allCases where !attempted.contains(mark) && images[mark] == nil {
            attempted.insert(mark)
            do {
                let data = try await context.perform { api in try await api.file("portal/img/" + mark.rawValue) }
                guard scope == context.id else { return }
                store(mark, svg: data)
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                Self.log.info("A platform mark could not be loaded: \(String(describing: error), privacy: .private)")
            }
        }
    }
}
