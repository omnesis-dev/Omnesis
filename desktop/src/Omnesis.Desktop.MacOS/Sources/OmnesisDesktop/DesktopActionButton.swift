// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// The phases every action that calls the library goes through on screen.
enum DesktopActionPhase: Equatable {
    case idle
    case working
    case done
    case failed(String)

    var isWorking: Bool { self == .working }
}

/// Runs one library action at a time and reports its phase, so a view can show
/// "working", a brief confirmation, or the error, and refuse repeat clicks.
/// Use it directly for actions in menus or rows; ``DesktopActionButton`` wraps it
/// for a single button.
@MainActor
final class DesktopActionRunner: ObservableObject {
    @Published private(set) var phases: [String: DesktopActionPhase] = [:]
    private var settle: [String: Task<Void, Never>] = [:]
    private let confirmation: Duration

    init(confirmation: Duration = .seconds(2)) { self.confirmation = confirmation }

    func phase(_ key: String = "") -> DesktopActionPhase { phases[key] ?? .idle }
    func isWorking(_ key: String = "") -> Bool { phase(key).isWorking }

    /// Starts `action` under `key` unless one is already running there.
    /// Returns false when the click was ignored because the action is still running.
    @discardableResult
    func run(_ key: String = "", _ action: @escaping @MainActor () async throws -> Void) -> Bool {
        guard !isWorking(key) else { return false }
        settle[key]?.cancel()
        phases[key] = .working
        Task { @MainActor in
            do {
                try await action()
                finish(key, .done)
            } catch is CancellationError {
                phases[key] = .idle
            } catch {
                finish(key, .failed(error.localizedDescription))
            }
        }
        return true
    }

    func clear(_ key: String = "") {
        settle[key]?.cancel()
        phases[key] = .idle
    }

    private func finish(_ key: String, _ phase: DesktopActionPhase) {
        phases[key] = phase
        guard phase == .done else { return }
        let delay = confirmation
        settle[key] = Task { @MainActor [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled, self?.phases[key] == .done else { return }
            self?.phases[key] = .idle
        }
    }
}

/// A button whose action calls the library: while it runs the label shows a
/// progress indicator and `workingTitle` and further clicks are ignored; success shows
/// `doneTitle` with a check for a moment; failure shows the error under the button.
struct DesktopActionButton: View {
    let title: String
    var workingTitle: String?
    var doneTitle: String?
    var systemImage: String?
    var primary = false
    var role: ButtonRole?
    var showsFailure = true
    /// The edge the button and the failure under it share.
    var alignment = HorizontalAlignment.trailing
    /// The accessibility identifier of the button itself, not of the failure text under it.
    var identifier: String?
    let action: @MainActor () async throws -> Void
    @StateObject private var runner = DesktopActionRunner()

    var body: some View {
        VStack(alignment: alignment, spacing: DesktopDesignTokens.Space.xSmall) {
            Button(role: role) { runner.run("", action) } label: { label }
                .buttonStyle(DesktopButtonStyle(primary: primary))
                .disabled(runner.isWorking())
                .accessibilityValue(accessibilityValue)
                .accessibilityIdentifier(identifier ?? "")
            if showsFailure, case let .failed(message) = runner.phase() {
                Text(message).font(DesktopDesignTokens.Typography.secondary)
                    .foregroundStyle(DesktopTheme.danger)
                    .fixedSize(horizontal: false, vertical: true)
                    .multilineTextAlignment(alignment == .leading ? .leading : .trailing)
            }
        }
    }

    @ViewBuilder private var label: some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            switch runner.phase() {
            case .working:
                DesktopActivityIndicator().controlSize(.small)
                Text(workingTitle ?? title)
            case .done:
                // On a filled button the tick takes the colour of its words.
                if primary { Image(systemName: "checkmark") }
                else { Image(systemName: "checkmark").foregroundStyle(DesktopTheme.success) }
                Text(doneTitle ?? title)
            case .idle, .failed:
                if let systemImage { Image(systemName: systemImage) }
                Text(title)
            }
        }
    }

    private var accessibilityValue: String {
        switch runner.phase() {
        case .working: "Working"
        case .done: "Done"
        case let .failed(message): message
        case .idle: ""
        }
    }
}
