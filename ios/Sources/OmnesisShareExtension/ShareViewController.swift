// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI
import UIKit

@MainActor
final class ShareViewController: UIViewController {
    private let draft = ShareDraft()
    private var owner: NotePairingOwner?
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
    private var operation: Task<Void, Never>?
    private var finished = false

    override func viewDidLoad() {
        super.viewDidLoad()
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
        guard let access = ShareAccess.current, let credential = try? access.read(),
              let destination = credential.url.host, let preferences = try? access.preferences(),
              let inputs = extensionContext?.inputItems as? [NSExtensionItem] else {
            draft.phase = .unavailable
            return
        }
        owner = credential.shareOwner
        draft.destination = destination
        do {
            let selected = try await ShareProviderLoader(folder: folder).read(inputs)
            try Task.checkCancellation()
            if let owner, let records = try? ShareAccess.outbox().list(for: owner) {
                let recent = records.filter {
                    !$0.pending && $0.appendTo == nil && $0.count + selected.parts.count <= ShareCapture.maxItems
                }
                draft.recent = Array(recent.prefix(5))
            }
            draft.install(selected, preferences: preferences)
        } catch {
            draft.phase = .unavailable
            draft.problem = error as? ShareError == .tooLarge
                ? "Share up to 16 items and 32 MB of files at a time."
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
        let appendTo = draft.appendTo
        operation = Task {
            do {
                let (outbox, entry) = try await Task.detached(priority: .userInitiated) {
                    let outbox = try ShareAccess.outbox()
                    let sanitized = try items.map { part in
                        try autoreleasepool {
                            try part.isImage ? ShareImageEditor.cleaned(part) : part
                        }
                    }
                    let capture = try ShareCapture(appendTo: appendTo, annotation: annotation, items: sanitized)
                    guard try access.read().shareOwner == owner else { throw ShareError.ownerChanged }
                    return try (outbox, outbox.enqueue(capture, owner: owner))
                }.value
                if var settings = try? access.preferences(),
                   !draft.remember.isEmpty || (draft.acknowledged && !settings.acknowledged) {
                    settings.acknowledged = settings.acknowledged || draft.acknowledged
                    settings.rules.merge(draft.remember) { _, latest in latest }
                    try? access.save(settings)
                }
                try? FileManager.default.removeItem(at: folder)
                do {
                    try await ShareTransport(access: access).deliver(entry, in: outbox, timeout: 6)
                    draft.phase = .sent
                    try? await Task.sleep(for: .milliseconds(750))
                    finish()
                } catch {
                    draft.phase = .queued
                }
            } catch {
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

    private func finish() {
        guard !finished else { return }
        finished = true
        operation?.cancel()
        try? FileManager.default.removeItem(at: folder)
        extensionContext?.completeRequest(returningItems: nil)
    }
}
