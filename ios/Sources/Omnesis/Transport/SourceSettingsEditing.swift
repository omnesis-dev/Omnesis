// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Whose values a group of settings edits: the ones every hosting device
/// shares, or one device's own.
public enum SettingScope: Hashable, Sendable {
    case shared
    case device(String)

    /// The `deviceId` a change to this scope names.
    public var deviceId: String? {
        if case .device(let id) = self { return id }
        return nil
    }
}

/// What a setting's input holds.
public enum SettingInput: Equatable, Sendable {
    /// Text, a number as typed, a secret, a select option's value, or a list
    /// one entry per line.
    case text(String)
    /// A switch with a declared default: on or off.
    case toggle(Bool)
    /// A switch without a declared default: on, off, or nil to leave the
    /// choice to the source.
    case choice(Bool?)
}

/// An unsaved edit of one setting.
public enum SettingDraft: Equatable, Sendable {
    case edit(SettingInput)
    /// Clear the value set here, so the inherited one applies.
    case unset
}

public typealias SettingDrafts = [SettingScope: [String: SettingDraft]]

/// One titled group of settings on the settings screen.
public struct SettingGroup: Identifiable, Equatable, Sendable {
    public let id: String
    public let scope: SettingScope
    public let title: String
    public let hint: String?
    public let fields: [SourceSettingField]
    public let values: [String: SourceSettingValue]
}

/// One request of a save: the change of one scope.
public struct ScopedSettingsChange: Equatable, Sendable {
    public let scope: SettingScope
    public let change: SourceSettingsChange
}

/// The rules of the source settings editor, kept free of any view so they
/// are tested on their own. The portal's editor follows the same rules.
public enum SourceSettingsEditing {
    /// Whether the Settings entry of a source's detail is offered: on a
    /// gateway that serves the settings (an older one lacks the routes), for
    /// a source that is neither gateway-internal nor historical and has a
    /// setting to show. A gateway that predates `hasSettings` leaves it offered.
    public static func isOffered(
        for source: SourceRecord,
        capabilities: GatewayCapabilities?,
        isInternal: Bool
    )
        -> Bool {
        capabilities?.supportsSourceSettings == true && !isInternal && !source.archived && source.hasSettings != false
    }

    /// Whether Save and resync can be offered: a source whose listing says it
    /// offers no resync at all (its data is only pushed to the gateway)
    /// cannot be read again. A gateway that predates resync modes leaves it offered.
    public static func canResync(_ source: SourceRecord?) -> Bool {
        source?.resyncModes?.isEmpty != true
    }

    /// Whether an unsaved edit touches an advanced setting. The editor then
    /// shows every advanced setting, so nothing is saved that cannot be seen.
    public static func advancedDrafted(_ drafts: SettingDrafts, settings: SourceSettings) -> Bool {
        let advanced = Set(settings.fields.filter(\.advanced).map(\.name))
        return drafts.values.contains { entries in entries.keys.contains { advanced.contains($0) } }
    }

    /// The groups the editor shows: the source's own shared settings,
    /// Omnesis's, then one group per hosting device for the settings each
    /// device keeps for itself. Advanced settings are left out unless asked
    /// for; `hidden` counts them.
    public static func groups(
        _ settings: SourceSettings,
        showAdvanced: Bool
    )
        -> (groups: [SettingGroup], hidden: Int) {
        let shown = settings.fields.filter { showAdvanced || !$0.advanced }
        let shared = shown.filter { !$0.isMemberScoped }
        let member = shown.filter(\.isMemberScoped)
        var groups = [
            SettingGroup(
                id: "shared:source",
                scope: .shared,
                title: "Source settings",
                hint: nil,
                fields: shared.filter { $0.owner == "source" },
                values: settings.shared
            ),
            SettingGroup(
                id: "shared:omnesis",
                scope: .shared,
                title: "Omnesis settings",
                hint: "Every source has these. A value set here applies to this source only.",
                fields: shared.filter { $0.owner == "omnesis" },
                values: settings.shared
            ),
        ]
        if !member.isEmpty {
            groups += settings.members.map { device in
                SettingGroup(
                    id: "device:\(device.deviceId)",
                    scope: .device(device.deviceId),
                    title: device.online ? "On \(device.name)" : "On \(device.name) (offline)",
                    hint: "Each device that hosts this source keeps its own value.",
                    fields: member,
                    values: device.values
                )
            }
        }
        return (groups.filter { !$0.fields.isEmpty }, settings.fields.count - shown.count)
    }

    /// Whether a switch has three positions: on, off, and unset, which leaves
    /// the choice to the source. A switch with a declared default has two.
    public static func isThreeWay(_ field: SourceSettingField) -> Bool {
        field.kind == "boolean" && field.defaultValue == nil
    }

    /// Whether the setting can be edited here at all.
    public static func isEditable(_ field: SourceSettingField) -> Bool {
        field.readOnly == nil
    }

    /// Whether the value in effect is this scope's own: set for the source
    /// in the shared settings, or set on the device in its own.
    public static func isOwn(_ current: SourceSettingValue?, scope: SettingScope) -> Bool {
        switch scope {
        case .shared: current?.origin == "source"
        case .device: current?.origin == "device"
        }
    }

    /// The inherited position of a three-way switch: the value in effect when
    /// it comes from elsewhere, which leaving the switch unset keeps. Nil when
    /// the value is this scope's own or nothing is in effect.
    public static func inheritedChoice(_ current: SourceSettingValue?, scope: SettingScope) -> Bool? {
        guard !isOwn(current, scope: scope), case .bool(let on) = current?.value else { return nil }
        return on
    }

    /// The input as the saved value fills it. A secret never shows its value.
    /// A three-way switch takes a position only from this scope's own value;
    /// an inherited one leaves it unset, labelled with what it inherits.
    public static func savedInput(
        _ field: SourceSettingField,
        current: SourceSettingValue?,
        scope: SettingScope
    )
        -> SettingInput {
        if isThreeWay(field) {
            if isOwn(current, scope: scope), case .bool(let on) = current?.value { return .choice(on) }
            return .choice(nil)
        }
        if field.kind == "boolean" {
            return .toggle((current?.value ?? field.defaultValue) == .bool(true))
        }
        if field.kind == "secret" { return .text("") }
        return .text(text(current?.value ?? field.defaultValue))
    }

    /// The input as the editor shows it: the draft when there is one.
    public static func shownInput(
        _ field: SourceSettingField,
        current: SourceSettingValue?,
        scope: SettingScope,
        draft: SettingDraft?
    )
        -> SettingInput {
        switch draft {
        case .edit(let input):
            return input
        case .unset:
            if isThreeWay(field) { return .choice(nil) }
            if field.kind == "boolean" { return .toggle(field.defaultValue == .bool(true)) }
            return .text("")
        case nil:
            return savedInput(field, current: current, scope: scope)
        }
    }

    /// The draft after the input changed to `input`. Typing the saved value
    /// back is no change; leaving a three-way switch to the source clears the
    /// value set here.
    public static func draft(
        after input: SettingInput,
        field: SourceSettingField,
        current: SourceSettingValue?,
        scope: SettingScope,
        existing: SettingDraft?
    )
        -> SettingDraft? {
        if input == savedInput(field, current: current, scope: scope), existing != .unset { return nil }
        if input == .choice(nil) { return .unset }
        return .edit(input)
    }

    /// Whether "Use inherited value" is offered: the value is this scope's
    /// own and the setting may be left without one.
    public static func canReset(_ field: SourceSettingField, current: SourceSettingValue?, scope: SettingScope) -> Bool {
        isEditable(field) && !field.required && isOwn(current, scope: scope)
    }

    /// The value a change sends for `input`. The gateway parses text by the
    /// setting's kind; a list goes as its non-blank lines.
    public static func wireValue(_ field: SourceSettingField, input: SettingInput) -> JSONValue {
        switch input {
        case .toggle(let on): return .bool(on)
        case .choice(let on): return on.map(JSONValue.bool) ?? .null
        case .text(let text):
            guard field.kind == "list" else { return .string(text) }
            let lines = text.split(whereSeparator: \.isNewline)
                .map { $0.trimmingCharacters(in: .whitespaces) }
                .filter { !$0.isEmpty }
            return .array(lines.map(JSONValue.string))
        }
    }

    /// The requests `drafts` makes, one per scope: the shared settings first,
    /// since a device's own value is read against them, then each device in
    /// the order the view lists them.
    public static func changes(_ drafts: SettingDrafts, settings: SourceSettings) -> [ScopedSettingsChange] {
        let byName = Dictionary(settings.fields.map { ($0.name, $0) }, uniquingKeysWith: { first, _ in first })
        let order: [SettingScope] = [.shared] + settings.members.map { .device($0.deviceId) }
        let extra = drafts.keys.filter { !order.contains($0) }
            .sorted { ($0.deviceId ?? "") < ($1.deviceId ?? "") }
        return (order + extra).compactMap { scope in
            guard let entries = drafts[scope], !entries.isEmpty else { return nil }
            var set: [String: JSONValue] = [:]
            var unset: [String] = []
            for (name, draft) in entries {
                switch draft {
                case .unset: unset.append(name)
                case .edit(let input):
                    guard let field = byName[name] else { continue }
                    set[name] = wireValue(field, input: input)
                }
            }
            guard !set.isEmpty || !unset.isEmpty else { return nil }
            return ScopedSettingsChange(
                scope: scope,
                change: SourceSettingsChange(
                    deviceId: scope.deviceId,
                    set: set.isEmpty ? nil : set,
                    unset: unset.isEmpty ? nil : unset.sorted()
                )
            )
        }
    }

    /// The labels of the changed settings that only reach items already
    /// collected through a resync, in the order the view lists them.
    public static func resyncLabels(_ drafts: SettingDrafts, settings: SourceSettings) -> [String] {
        let changed = Set(drafts.values.flatMap(\.keys))
        var labels: [String] = []
        for field in settings.fields where field.change == "resync" && changed.contains(field.name) {
            if !labels.contains(field.label) { labels.append(field.label) }
        }
        return labels
    }

    /// A value as the text an input shows: a list one entry per line.
    public static func text(_ value: JSONValue?) -> String {
        switch value {
        case nil, .null, .object:
            return ""
        case .string(let string):
            return string
        case .int(let number):
            return String(number)
        case .double(let number):
            if number.rounded() == number, abs(number) < 1e15 { return String(Int64(number)) }
            return String(number)
        case .bool(let flag):
            return flag ? "true" : "false"
        case .array(let items):
            return items.map { text($0) }.joined(separator: "\n")
        }
    }
}
