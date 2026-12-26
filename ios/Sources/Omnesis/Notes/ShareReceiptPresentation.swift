// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

extension NoteEntry {
    var hasSharedItems: Bool {
        surface == "ios-share" || surface == "android-share"
    }

    /// Older gateways write a placeholder instead of leaving an unannotated note blank.
    func annotation(for receipt: ShareReceipt?) -> String? {
        guard hasSharedItems, let items = receipt?.items, !items.isEmpty else { return text }
        let placeholder = items.count == 1 ? "Shared item" : "Shared \(items.count) items"
        return text.isEmpty || text == placeholder ? nil : text
    }
}

extension ShareReceipt.Item {
    enum Action: Equatable {
        case enrich, expand, retry, refresh

        var label: String {
            switch self {
            case .enrich: String(localized: "Enrich link")
            case .expand: String(localized: "Fetch full content")
            case .retry: String(localized: "Retry")
            case .refresh: String(localized: "Refresh content")
            }
        }
    }

    var target: URL? {
        guard kind == "url" else { return nil }
        return url.flatMap(SharePart.webLink)
    }

    var action: Action? {
        guard let url, target != nil, status != "pending", status != "blocked",
              !SharePart(kind: .url, value: url).sensitive else { return nil }
        if refreshState == "failed" || ["failed", "unavailable", "no-text"].contains(status) { return .retry }
        switch enrich {
        case "off": return .enrich
        case "metadata": return .expand
        case "full": return .refresh
        default: return nil
        }
    }

    var actionDepth: SharePreferences.Depth {
        action == .retry && enrich == "metadata" ? .metadata : .full
    }

    var displayTitle: String {
        if let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty { return title }
        if kind == "text", let line = text?.split(whereSeparator: \.isNewline).first {
            return String(line.prefix(160))
        }
        return name
    }

    var stateLabel: String? {
        if status == "pending" {
            return kind == "url" ? String(localized: "Fetching content…") : String(localized: "Processing…")
        }
        switch refreshState {
        case "updated": return String(localized: "Content updated")
        case "unchanged": return String(localized: "Up to date")
        case "failed": return String(localized: "Failed")
        default: break
        }
        switch status {
        case "ready": return nil
        case "partial": return String(localized: "Some text was unavailable")
        case "no-text": return String(localized: "No text found")
        case "unavailable": return String(localized: "Extraction unavailable")
        case "blocked": return String(localized: "Lookup blocked")
        default: return String(localized: "Failed")
        }
    }
}
