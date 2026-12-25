// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// How something that serves models is doing.
enum BackendHealth: Equatable {
    case connected, checking, noModelList, unreachable, keyUnreadable, needsAttention, notConfigured

    var label: String {
        switch self {
        case .connected: String(localized: "Connected")
        case .checking: String(localized: "Checking…")
        case .noModelList: String(localized: "No model list")
        case .unreachable: String(localized: "Unreachable")
        case .keyUnreadable: String(localized: "Key unreadable")
        case .needsAttention: String(localized: "Needs attention")
        case .notConfigured: String(localized: "Not configured")
        }
    }

    /// A server with only a decision API has no model list to be reached for, so nothing is known about it unless its
    /// key cannot be read.
    static func of(_ status: BackendStatus) -> BackendHealth? {
        guard status.servesOpenAI else { return status.status == "unreachable" ? .keyUnreadable : nil }
        return switch status.status {
        case "ok": .connected
        // It answered, but not with its models. A model can still be named by hand.
        case "reachable": .noModelList
        case "unreachable": .unreachable
        case "probing": .checking
        default: nil
        }
    }

    static func of(_ status: CodexBackendStatus) -> BackendHealth {
        if status.status == "ok", status.loggedIn { return .connected }
        if status.status == "probing" { return .checking }
        return status.configured ? .needsAttention : .notConfigured
    }

    static func of(_ status: ClaudeCodeBackendStatus) -> BackendHealth {
        switch status.state {
        case .ready: .connected
        case .checking: .checking
        default: .needsAttention
        }
    }
}

extension BackendStatus {
    /// The address a row or a page names it by.
    var shownURL: String? {
        url?.isEmpty == false ? url : decision?.url
    }
}

extension CodexBackendStatus {
    /// Which Codex program the gateway runs, and how it learned of its models.
    var program: String? {
        guard let runtime else { return discovery }
        let source = runtime.source == "managed"
            ? runtime.packageVersion.map { "@openai/codex \($0)" } ?? "managed"
            : "override"
        return [source, runtime.version.map { "CLI \($0)" }, discovery].compactMap(\.self).joined(separator: " · ")
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

extension BackendHealth {
    var color: Color {
        switch self {
        case .connected: Theme.success
        case .checking, .notConfigured: Theme.textSecondary
        case .noModelList, .needsAttention: Theme.warning
        case .unreachable, .keyUnreadable: Theme.danger
        }
    }

    /// In a list only what needs a look has a colour.
    var rowColor: Color {
        self == .connected ? Theme.textSecondary : color
    }
}
#endif
