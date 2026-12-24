// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The words of the source settings editor.
public enum SourceSettingsCopy {
    public static let none = "—"
    public static let on = "On"
    public static let off = "Off"
    public static let sourceDefault = "Source default"
    public static let unsaved = "Changed, not saved yet"
    public static let willInherit = "Will use the inherited value"
    public static let undo = "Undo"
    public static let reset = "Use inherited value"
    public static let hideAdvanced = "Hide advanced settings"
    public static let discard = "Discard changes"
    public static let save = "Save"
    public static let saveAndResync = "Save and resync"
    public static let saving = "Saving…"
    public static let saved = "Saved."
    public static let savedResyncStarted = "Saved. The source is being read again in place."
    public static let changedElsewhere =
        "These settings changed since you opened them. The current values are shown; save again to apply your changes."
    public static let legacyNote =
        "The computer that reads this source runs an older Omnesis: it lists only some of its settings and does not say "
            + "what changing them does. Update it to see them all."
    public static let unavailableNote =
        "No device that reads this source is connected. Its own settings are shown as stored; they can be changed "
            + "once one connects."
    public static let empty = "This source has no settings to change."
    public static let loading = "Loading settings…"
    public static let loadContext = "load the settings"
    public static let refused = "Not saved. Check the settings marked in red."
    public static let resyncPending =
        "No device that reads this source is connected now. It will be read again when one connects."
    public static let discardTitle = "Discard changes?"
    public static let discardMessage = "Your changes to these settings have not been saved."
    public static let discardConfirm = "Discard"
    public static let keepEditing = "Keep editing"
    public static let back = "Back"

    public static func resyncRefused(_ reason: String) -> String {
        "The source was not read again: \(reason)"
    }

    /// The unset position of a three-way switch: the value it inherits when
    /// there is one, else the source's own default.
    public static func unsetChoice(inherited: Bool?) -> String {
        guard let inherited else { return sourceDefault }
        return "Inherited (\(inherited ? on : off))"
    }

    public static func problemRequired(_ label: String) -> String {
        "\(label) is required"
    }

    public static func problemNumber(_ label: String) -> String {
        "\(label) must be a number"
    }

    public static func problemInteger(_ label: String) -> String {
        "\(label) must be a whole number"
    }

    public static func problemMin(_ label: String, _ min: Double) -> String {
        "\(label) must be at least \(SourceSettingsEditing.text(.double(min)))"
    }

    public static func problemMax(_ label: String, _ max: Double) -> String {
        "\(label) must be at most \(SourceSettingsEditing.text(.double(max)))"
    }

    public static func problemMaxLength(_ label: String, _ max: Int) -> String {
        "\(label) must be at most \(max) characters"
    }

    public static func problemOption(_ label: String) -> String {
        "Choose one of the options for \(label)"
    }

    public static func problemPattern(_ label: String) -> String {
        "\(label) is not in the expected form"
    }

    public static func showAdvanced(_ count: Int) -> String {
        "Show advanced settings (\(count))"
    }

    /// Shown by the Mac app when it could not read the settings.
    public static func loadFailed(_ error: String) -> String {
        "Could not read the settings: \(error)"
    }

    /// The note above the providers' settings, when the source's collector says something about them.
    public static func providerNote(_ state: String) -> String? {
        switch state {
        case "legacy": legacyNote
        case "unavailable": unavailableNote
        default: nil
        }
    }

    /// Where a value comes from, in words.
    public static func origin(_ origin: String) -> String {
        switch origin {
        case "source": "Set for this source"
        case "type": "Inherited from all sources of this type"
        case "all-sources": "Inherited from all sources"
        case "retention": "Inherited from data retention"
        case "device": "Set on this device"
        default: "Default"
        }
    }

    /// What changing a setting does, or why it cannot be changed here.
    public static func change(_ field: SourceSettingField) -> String {
        switch field.readOnly {
        case "unknown-kind": return "Update Omnesis to change this setting."
        case "unavailable": return "Connect a device that reads this source to change it."
        default: break
        }
        switch field.change {
        case "fixed": return "Defines this source. To use another value, add another source."
        case "next-sync": return "Applies from the next sync."
        case "resync": return "Applies to new items; a resync updates the ones already here."
        default: return "The source does not say what changing it does."
        }
    }

    /// The first half of a setting's meta line: its unsaved edit, or where its value comes from.
    public static func status(draft: SettingDraft?, current: SourceSettingValue?) -> String {
        switch draft {
        case .unset: willInherit
        case .edit: unsaved
        case nil: origin(current?.origin ?? "default")
        }
    }

    /// A read-only setting's value in effect, as one line.
    public static func readOnlyValue(_ current: SourceSettingValue?) -> String {
        if let secretSet = current?.secretSet { return secretSet ? "Stored" : none }
        switch current?.value {
        case nil, .null: return none
        case .bool(let on): return on ? self.on : off
        case .array(let items):
            return items.isEmpty ? none : items.map { SourceSettingsEditing.text($0) }.joined(separator: ", ")
        case let value:
            let text = SourceSettingsEditing.text(value)
            return text.isEmpty ? none : text
        }
    }

    /// The placeholder of a text input: a stored secret says so; an empty
    /// value says the source's own default applies.
    public static func placeholder(
        _ field: SourceSettingField,
        current: SourceSettingValue?,
        saved: SettingInput
    )
        -> String {
        if field.kind == "secret", current?.secretSet == true { return "Stored. Type to replace it." }
        if let placeholder = field.placeholder { return placeholder }
        return saved == .text("") ? "Not set: the source's own default applies" : ""
    }

    /// The note beside Save and resync.
    public static func saveResyncHint(_ labels: [String]) -> String {
        "\(labels.joined(separator: ", ")): items already here keep the old value until the source is read again. "
            + "Save and resync reads it again in place; nothing is deleted."
    }

    /// What a finished save says.
    public static func savedMessage(resyncStarted: Bool, suggestedLabels: [String]) -> String {
        if resyncStarted { return savedResyncStarted }
        if suggestedLabels.isEmpty { return saved }
        return "Saved. \(suggestedLabels.joined(separator: ", ")) applies to new items; "
            + "resync the source to update the ones already here."
    }
}
