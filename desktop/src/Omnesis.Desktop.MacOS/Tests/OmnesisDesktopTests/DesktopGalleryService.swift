// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
@testable import OmnesisDesktop
import XCTest

/// The background service behind a photographed window: it answers each command the app sends from `answers`, keyed by
/// the command's name. A command with no answer stays under way, which is the state a picture of work in progress needs.
///
/// Its bridge is given to a `DesktopGalleryLibrary` or a `DesktopGalleryBackground`; `end` belongs in the scene's.
@MainActor
final class DesktopGalleryService {
    enum Answer {
        /// The result, as the service sends it.
        case result(String)
        /// The result, once the service has reported a new state.
        case state(String, result: String)
        case fails(String, code: String = "UPDATE_TEST_UNAVAILABLE")
    }

    var answers: [String: Answer]
    private let runtime: UpdateStepRuntimeFixture
    private var pump: Task<Void, Never>?
    private var answered = Set<String>()

    var bridge: RuntimeBridge {
        runtime.bridge
    }

    /// The app asks by itself whether an update is under way, and does nothing else until it knows.
    private static let noUpdate = Answer.result(
        #"{"kind":"desktopUpdate","phase":"idle","currentVersion":"1.2.0","message":"Omnesis is up to date."}"#
    )

    init(_ answers: [String: Answer] = [:]) async throws {
        self.answers = ["updateStatus": Self.noUpdate].merging(answers) { $1 }
        runtime = try UpdateStepRuntimeFixture()
        try await runtime.bridge.start()
        pump = Task { [weak self] in
            while !Task.isCancelled {
                do { try self?.answerNewRequests() } catch { XCTFail("The service could not answer: \(error)") }
                try? await Task.sleep(for: .milliseconds(20))
            }
        }
    }

    /// Whether the app has sent a command.
    func received(_ command: String) throws -> Bool {
        try runtime.requests().contains { $0["command"] as? String == command }
    }

    /// Reports a state, as after something changed on this Mac.
    func says(_ state: String) throws {
        try runtime.publish(["event": "state", "state": Self.object(state)])
    }

    /// Asks a question, or reports the progress of what it does.
    func asks(_ interaction: String) throws {
        try runtime.publish(["event": "interaction", "interaction": Self.object(interaction)])
    }

    func end() async {
        pump?.cancel()
        await pump?.value
        do {
            try await runtime.bridge.disconnectAndJoin()
            try FileManager.default.removeItem(at: runtime.root)
        } catch { XCTFail("The service did not stop: \(error)") }
    }

    private func answerNewRequests() throws {
        for request in try runtime.requests() {
            guard let id = request["id"] as? String, let command = request["command"] as? String,
                  let answer = answers[command], answered.insert(id).inserted else { continue }
            switch answer {
            case .result(let result): try runtime.reply(to: request, result: Self.object(result))
            case .state(let state, let result):
                try says(state)
                try runtime.reply(to: request, result: Self.object(result))
            case .fails(let message, let code):
                try runtime.publish(["id": id, "ok": false, "error": ["code": code, "message": message]])
            }
        }
    }

    private static func object(_ json: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any], "Not an object: \(json)")
    }
}

extension DesktopGalleryLibrary {
    /// An open library whose app talks to a service.
    static func scene(
        _ service: DesktopGalleryService, _ answers: Answers = [:], mode: String = "home", tab: DesktopSettingsTab = .general
    ) async throws
        -> DesktopGallery.Scene {
        let library = try await DesktopGalleryLibrary(answers, mode: mode, bridge: service.bridge)
        return library.settings(tab, service: service)
    }

    /// The scene with a section of Settings in front.
    func settings(_ tab: DesktopSettingsTab = .general, service: DesktopGalleryService? = nil) -> DesktopGallery.Scene {
        store.settingsTab = tab.rawValue
        let open = at(.settings)
        return DesktopGallery.Scene(store: open.store) {
            await open.end()
            await service?.end()
        }
    }

    /// The library is kept on another computer, called `name`.
    func kept(on name: String) {
        let open = store.state
        store.state = DesktopState(
            phase: open.phase, mode: open.mode, connection: open.connection, homeName: name, encrypted: open.encrypted,
            installationId: open.installationId, storageAdmission: open.storageAdmission, remoteRoute: open.remoteRoute,
            collecting: open.collecting
        )
    }
}

extension DesktopGalleryBackground {
    /// No library is open, and the app talks to a service.
    static func scene(
        _ service: DesktopGalleryService, _ state: String, setUp: Bool = false, prepare: (DesktopStore) -> Void = { _ in }
    ) throws
        -> DesktopGallery.Scene {
        let background = try DesktopGalleryBackground(state, setUp: setUp, bridge: service.bridge)
        prepare(background.store)
        return DesktopGallery.Scene(store: background.store) { await service.end() }
    }
}

extension DesktopGalleryPage {
    /// Writes in the text area of the sheet over the page.
    func write(_ text: String) async throws {
        func areas(_ view: NSView) -> [NSTextView] {
            ((view as? NSTextView).map { [$0] } ?? []) + view.subviews.flatMap(areas)
        }
        let area = try XCTUnwrap(window.sheets.compactMap(\.contentView).flatMap(areas).first, "The sheet has no text area")
        area.window?.makeFirstResponder(area)
        area.insertText(text, replacementRange: NSRange(location: NSNotFound, length: 0))
        try await settle()
    }
}

/// Answers the panels in which a person chooses a file, so that a picture needs nobody at the Mac: while `during` runs,
/// every panel closes at once with the file that `next` gives.
@MainActor
enum DesktopGalleryPanel {
    static func choosing<T>(
        _ next: @escaping @MainActor () -> URL, during work: @MainActor () async throws -> T
    ) async throws
        -> T {
        let chosen = Locked<URL?>(nil)
        let runs: @convention(block) (NSSavePanel) -> Int = { _ in
            let file = MainActor.assumeIsolated { next() }
            chosen.withLock { $0 = file }
            return NSApplication.ModalResponse.OK.rawValue
        }
        let chooses: @convention(block) (NSSavePanel) -> NSURL? = { _ in chosen.withLock { $0 } as NSURL? }
        var own: [(Method, IMP)] = []
        defer {
            for (method, implementation) in own.reversed() {
                method_setImplementation(method, implementation)
            }
        }
        // An open panel has some of these itself and inherits the others from the save panel.
        for panel in [NSSavePanel(), NSOpenPanel()] {
            for (selector, block) in [
                (#selector(NSSavePanel.runModal), unsafeBitCast(runs, to: AnyObject.self)),
                (#selector(getter: NSSavePanel.url), unsafeBitCast(chooses, to: AnyObject.self)),
            ] {
                let method = try XCTUnwrap(class_getInstanceMethod(type(of: panel), selector))
                guard !own.contains(where: { $0.0 == method }) else { continue }
                own.append((method, method_setImplementation(method, imp_implementationWithBlock(block))))
            }
        }
        return try await work()
    }

    /// The same with new files called `name`, each in a folder of its own that is removed afterwards.
    static func saving<T>(as name: String, during work: @MainActor () async throws -> T) async throws -> T {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-gallery-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        return try await choosing({
            let folder = root.appendingPathComponent(UUID().uuidString)
            try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            return folder.appendingPathComponent(name)
        }, during: work)
    }

    /// The same with one file that holds `contents`.
    static func opening<T>(_ name: String, _ contents: String, during work: @MainActor () async throws -> T) async throws -> T {
        let made = FileManager.default.temporaryDirectory.appendingPathComponent("omnesis-gallery-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: made, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: made) }
        let file = try URL(fileURLWithPath: DesktopCanonicalPath.resolve(made.path)).appendingPathComponent(name)
        try Data(contents.utf8).write(to: file)
        return try await choosing({ file }, during: work)
    }
}
