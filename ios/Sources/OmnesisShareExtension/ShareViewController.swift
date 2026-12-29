// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import OSLog
import SwiftUI
import UIKit

@MainActor
final class ShareViewController: UIViewController {
    /// One notice per step of opening and saving, so a slow share shows whether the time went
    /// to starting this process, to reading the shared items, to preparing the share, to the
    /// request, or to closing the composer (#2355).
    private static let log = Logger(subsystem: "dev.omnesis.ios", category: "share")
    private let draft = ShareDraft()
    private var owner: NotePairingOwner?
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    private var operation: Task<Void, Never>?
    private var finished = false

    override func viewDidLoad() {
        super.viewDidLoad()
        let age = Self.processAge().map { "\($0) ms" } ?? "an unknown time"
        Self.log.notice("Open: composer loading \(age, privacy: .public) after this process started")
        draft.close = { [weak self] in self?.finish() }
        draft.save = { [weak self] in self?.save() }
        let host = UIHostingController(rootView: ShareComposer(draft: draft))
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        host.didMove(toParent: self)
        operation = Task { [weak self] in await self?.load() }
    }

    private func load() async {
        let started = ContinuousClock.now
        func elapsed() -> Int {
            Int(started.duration(to: .now) / .milliseconds(1))
        }
        guard let access = ShareAccess.current, let credential = try? access.read(),
              let destination = credential.url.host, let preferences = try? access.preferences(),
              let inputs = extensionContext?.inputItems as? [NSExtensionItem] else {
            Self.log.notice("Open: unavailable after \(elapsed(), privacy: .public) ms")
            draft.phase = .unavailable
            return
        }
        Self.log.notice("Open: pairing read after \(elapsed(), privacy: .public) ms, reading \(inputs.count, privacy: .public) input(s)")
        owner = credential.shareOwner
        draft.destination = destination
        draft.keepsSmallCopies = access.keepsSmallCopies()
        do {
            let selected = try await ShareProviderLoader(folder: folder).read(inputs)
            try Task.checkCancellation()
            draft.install(selected, preferences: preferences)
            Self.log.notice("Open: composer ready after \(elapsed(), privacy: .public) ms")
        } catch {
            Self.log.notice("Open: items not read after \(elapsed(), privacy: .public) ms")
            draft.phase = .unavailable
            draft.problem = error as? ShareError == .tooLarge
                ? "Share up to 16 items and 32 MB of files. Trim long clips first."
                : "Try sharing a web link, selected text, a screenshot or an exported document."
        }
    }

    private func save() {
        guard draft.canSave, let owner, let access = ShareAccess.current,
              (try? access.read().shareOwner) == owner else {
            draft.phase = .unavailable
            return
        }
        draft.problem = nil
        draft.phase = .saving
        let items = draft.parts
        let annotation = draft.annotation
        let choices = draft.rememberedChoices
        let started = ContinuousClock.now
        func elapsed() -> Int {
            Int(started.duration(to: .now) / .milliseconds(1))
        }
        Self.log.notice("Save: preparing \(items.count, privacy: .public) item(s)")
        operation = Task {
            do {
                let (outbox, entry) = try await Task.detached(priority: .userInitiated) {
                    let outbox = try ShareAccess.outbox()
                    let sanitized = try items.map { part in
                        try autoreleasepool {
                            try part.isImage ? ShareImage.cleaned(part) : part
                        }
                    }
                    let capture = try ShareCapture(annotation: annotation, items: sanitized)
                    guard try access.read().shareOwner == owner else { throw ShareError.ownerChanged }
                    let entry = try outbox.enqueue(capture, owner: owner)
                    if !choices.isEmpty, var settings = try? access.preferences() {
                        settings.remember(choices)
                        try? access.save(settings)
                    }
                    return (outbox, entry)
                }.value
                Self.log.notice("Save: share \(entry.noteId, privacy: .public) prepared after \(elapsed(), privacy: .public) ms, sending")
                try? FileManager.default.removeItem(at: folder)
                do {
                    try await ShareTransport(access: access).deliver(entry, in: outbox, timeout: 6)
                    Self.log.notice("Save: share \(entry.noteId, privacy: .public) delivered after \(elapsed(), privacy: .public) ms")
                    draft.phase = .sent
                    try? await Task.sleep(for: .milliseconds(750))
                    Self.log.notice("Save: closing after \(elapsed(), privacy: .public) ms")
                    finish()
                } catch {
                    let failure = error as NSError
                    let reason = "\(failure.domain) \(failure.code)"
                    let after = elapsed()
                    Self.log.notice("Save: queued after \(after, privacy: .public) ms: \(reason, privacy: .public)")
                    draft.phase = .queued
                }
            } catch {
                Self.log.notice("Save: not prepared after \(elapsed(), privacy: .public) ms")
                draft.phase = .editing
                switch error as? ShareError {
                case .tooLarge: draft.problem = "The selected files exceed 32 MB. Remove an item and try again."
                case .full: draft.problem = "The queue is full. Open Settings → Share sheet in Omnesis to review waiting items."
                case .ownerChanged: draft.phase = .unavailable
                default: draft.problem = "Couldn’t prepare this share. Check the files and available storage."
                }
            }
        }
    }

    /// Milliseconds since the kernel started this process, so the first notice also says how
    /// long the system took to launch the extension before its composer began loading.
    private static func processAge() -> Int? {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var name: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&name, u_int(name.count), &info, &size, nil, 0) == 0, size > 0 else { return nil }
        let start = info.kp_proc.p_un.__p_starttime
        let started = Double(start.tv_sec) + Double(start.tv_usec) / 1_000_000
        return Int((Date().timeIntervalSince1970 - started) * 1000)
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        operation?.cancel()
        try? FileManager.default.removeItem(at: folder)
        extensionContext?.completeRequest(returningItems: nil)
    }
}
