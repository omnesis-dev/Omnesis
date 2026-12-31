// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
import SwiftUI

/// How a model did on a short test of the work it was chosen for.
struct DesktopModelCheck: Decodable, Equatable {
    let supported: Bool
    /// The test could not tell. Such a model is used as if it had passed.
    var inconclusive: Bool?

    var refused: Bool {
        !supported && inconclusive != true
    }
}

extension DesktopAISettingsModel {
    /// The work the library has a short test for.
    static let checkedRoles: Set<String> = [
        "embedder", "agent", "privacy-reviewer", "background-agent", "watch-compiler", "watch-judge", "entailment-verifier", "transcriber",
    ]

    /// Whether the library can try a model of the service `backend` on `role`'s work.
    func canCheck(_ role: String, backend: String?) -> Bool {
        Self.checkedRoles.contains(role) && backend.flatMap { overview?.inference.backends[$0] }?.type == "http"
    }

    /// Tries a model on a real request. `again` ignores what an earlier test found.
    func check(backend: String, model: String, for role: String, again: Bool) async throws -> DesktopModelCheck {
        guard let context else { throw CancellationError() }
        return try await context.request(
            "POST", "admin/inference/backends/\(pathPart(backend))/verify",
            body: ["model": model, "role": role, "force": again], timeout: 120
        )
    }

    /// Tries `choice` before it is used. The library asks a service outside its computer only once the owner's
    /// permission is saved, so that is saved first, and taken back when the model does not pass.
    func tryOut(_ choice: DesktopModelChoice, for role: String) async throws -> DesktopModelCheck {
        let allows = !choice.onHost && overview?.inference.allowRemoteInference != true
        if allows { try await allowRemoteServices() }
        let name = String(choice.id.dropFirst(choice.backend.count + 1))
        do {
            let found = try await check(backend: choice.backend, model: name, for: role, again: role == "transcriber")
            if found.refused, allows { try? await allowRemoteServices(false) }
            return found
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            if allows { try? await allowRemoteServices(false) }
            throw CheckFailure(underlying: error)
        }
    }

    /// The model could not be tried at all.
    struct CheckFailure: Error {
        let underlying: Error
    }

    // MARK: - Private models

    /// Downloads a private model, and uses it for `role` once it is here.
    func download(_ choice: DesktopModelChoice, for role: String) async throws {
        guard let context, case .activate(let id, _) = choice.apply else { throw CancellationError() }
        _ = try await context.perform { try await $0.admin.installModel(id: id) }
        awaited[role] = choice
        await reloadAfterWrite()
    }

    /// Whether `role` starts to use the model `id` once its download is here.
    func awaits(_ id: String, for role: String) -> Bool {
        awaited[role]?.apply.catalogId == id
    }

    /// Uses the models that were downloaded for a kind of work and have arrived.
    func useDownloaded() async {
        for (role, choice) in awaited where overview?.installed.contains(where: { $0.id == choice.apply.catalogId }) == true {
            awaited[role] = nil
            do { try await apply(choice, for: role) } catch {
                DesktopSettingsError.record(error, "Using a downloaded model failed")
            }
        }
    }

    func cancelDownload(_ id: String) async throws {
        guard let context else { throw CancellationError() }
        awaited = awaited.filter { $0.value.apply.catalogId != id }
        _ = try await context.perform { try await $0.admin.cancelModelDownload(id: id) }
        await reloadAfterWrite()
    }

    func deleteDownload(_ id: String) async throws {
        guard let context else { throw CancellationError() }
        try await context.perform { try await $0.admin.uninstallModel(id: id) }
        await reloadAfterWrite()
    }
}

extension DesktopModelChoice.Apply {
    /// The library's own name of a private model.
    var catalogId: String? {
        if case .activate(let id, _) = self { id } else { nil }
    }
}

/// A private model on its way to the library's computer: how far it is, and stopping it.
struct DesktopModelDownloadCard: View {
    let name: String
    let download: ActiveDownload
    /// Whether the work of this page starts to use it once it is here.
    let awaited: Bool
    let model: DesktopAISettingsModel
    @StateObject private var actions = DesktopActionRunner()

    private var message: String {
        let progress = download.progress
        return [
            progress.totalBytes > 0
                ? "\(DesktopLocalModelSetup.bytes(progress.downloadedBytes)) of \(DesktopLocalModelSetup.bytes(progress.totalBytes))." :
                nil,
            awaited ? "Omnesis uses it once it’s here." : nil,
        ].compactMap(\.self).joined(separator: " ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            DesktopStatusCard(
                kind: .working, title: "Downloading \(name)", message: message,
                progress: .init(fraction: min(1, Double(download.progress.downloadedBytes) / Double(max(download.progress.totalBytes, 1))))
            ) {
                Button("Cancel") {
                    actions.run("cancel") {
                        try await DesktopSettingsError.explained("The download didn’t stop. Try again.") {
                            try await model.cancelDownload(download.modelId)
                        }
                    }
                }
                .buttonStyle(DesktopButtonStyle()).disabled(actions.isWorking("cancel"))
                .accessibilityIdentifier("download-cancel-" + download.modelId)
            }
            .accessibilityIdentifier("downloading-" + download.modelId)
            if case .failed(let problem) = actions.phase("cancel") { DesktopInlineNotice(tone: .error, text: problem) }
        }
    }
}
