// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Map a `documentType` string (from doc metadata or search results) to a
/// user-facing label. Mirrors the portal's `docTypeLabel()` helper.
func docTypeLabel(_ type: String?) -> String? {
    guard let type, !type.isEmpty else { return nil }
    switch type {
    case "email": return "Email"
    case "event": return "Event"
    case "conversation": return "Conversation"
    case "note": return "Note"
    case "page": return "Page"
    case "task": return "Task"
    case "reminder": return "Reminder"
    case "contact": return "Contact"
    case "bookmark": return "Bookmark"
    case "history": return "History"
    case "message": return "Message"
    case "activity": return "Activity"
    case "file", "document": return "Document"
    default:
        // For unknown types capitalise the first letter so it still
        // looks like a label rather than a raw enum value.
        return type.prefix(1).uppercased() + type.dropFirst()
    }
}
