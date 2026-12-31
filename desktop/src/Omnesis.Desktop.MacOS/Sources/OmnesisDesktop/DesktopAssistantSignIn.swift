// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import SwiftUI

/// The assistant an approval let in, which tells its connection from every other.
struct DesktopApprovedAssistant: Equatable {
    /// The connection it took over, when it did.
    let connectionId: String?
    /// The connections there were before, among which a new one is not.
    let known: Set<String>
    /// When it was approved, in milliseconds since 1970.
    let since: Int64

    /// How far it is with signing in.
    enum Progress: Equatable {
        case waiting, signedIn, reached(Int64), unconfirmed
    }

    func progress(in access: DesktopAssistantAccess) -> Progress {
        let owner = access.principals.first { owner in
            guard let id = owner.id else { return false }
            return connectionId.map { $0 == id } ?? !known.contains(id)
        }
        let signIns = (owner?.grants ?? []).flatMap(\.credentials).filter { signIn in
            if case .value = signIn.revokedAt { return false }
            // A connection that is taken over keeps the sign-ins it had, which say nothing about this one.
            guard connectionId != nil else { return true }
            guard case .value(let created) = signIn.createdAt else { return false }
            return created >= since - 60000
        }
        let active = signIns.filter { $0.status == "active" }
        // An older library lists a sign-in without saying how far it is.
        guard !active.isEmpty else { return signIns.contains { $0.status == nil } ? .unconfirmed : .waiting }
        let used = active.compactMap { signIn -> Int64? in
            if case .value(let time) = signIn.lastUsedAt { return time }
            return nil
        }.max()
        if let used, used >= since { return .reached(used) }
        return .signedIn
    }
}

/// Follows one approved assistant until it has signed in and asked for something.
@MainActor @Observable
final class DesktopAssistantSignIn {
    /// Checks that fail one after another before the page stops implying that it will know.
    private static let lostAfter = 2
    var interval: Duration = .seconds(3)
    private(set) var progress = DesktopApprovedAssistant.Progress.waiting
    private var failures = 0

    func observe(_ assistant: DesktopApprovedAssistant, context: DesktopAPIContext) async {
        while !Task.isCancelled, context.isCurrent {
            do {
                let access: DesktopAssistantAccess = try await context.request("GET", "admin/access")
                guard context.isCurrent, !Task.isCancelled else { return }
                failures = 0
                progress = assistant.progress(in: access)
                if case .reached = progress { return }
            } catch {
                guard !DesktopPlainFailure.isCancellation(error), context.isCurrent else { return }
                failures += 1
                if failures >= Self.lostAfter, progress == .waiting { progress = .unconfirmed }
            }
            do { try await Task.sleep(for: interval) } catch { return }
        }
    }
}

/// What is left to do in an assistant that was just allowed, until it reached the library.
struct DesktopAssistantSignInCard: View {
    let kind: DesktopAssistantKind
    let progress: DesktopApprovedAssistant.Progress

    private var ask: String {
        kind == .chatgpt ? "In your personal plugins, choose + on Omnesis, then start a new chat and mention @Omnesis."
            : "Start a new conversation there and ask it to use Omnesis."
    }

    private var status: DesktopStatusKind {
        switch progress {
        case .waiting: .working
        case .signedIn, .reached: .ready
        case .unconfirmed: .off
        }
    }

    private var title: String {
        switch progress {
        case .waiting: "Permission saved. Finish signing in from your assistant."
        case .signedIn, .reached: "Connected"
        case .unconfirmed: "Permission saved"
        }
    }

    private var message: String {
        switch progress {
        case .waiting: "Return to its sign-in window. \(ask)"
        case .signedIn: ask
        case .reached(let time):
            "It last reached your library \(Date(timeIntervalSince1970: Double(time) / 1000).formatted()). "
                + "This confirms a connection, not an answer or that the assistant is online."
        case .unconfirmed:
            "Omnesis could not confirm whether the assistant signed in. "
                + "Finish in its sign-in window if it is still open. \(ask)"
        }
    }

    private var reached: Bool {
        if case .reached = progress { return true }
        return false
    }

    var body: some View {
        DesktopStatusCard(kind: status, title: title, message: message) {
            if kind == .chatgpt, !reached {
                Link("Open My ChatGPT Plugins", destination: URL(string: "https://chatgpt.com/plugins?view=personal")!).desktopButtonLink()
                    .accessibilityIdentifier("assistant-personal-plugins-link")
            }
        }
        .accessibilityIdentifier("assistant-connection-status")
    }
}
