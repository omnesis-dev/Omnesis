// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the screens have learnt about one item a filter names: its full name, how many records it matches, the
/// source's word for its kind, and whether the account's list still holds it. Saved filters hold ids only, so
/// every list of a filter's items names them from these.
public struct ScopeItemHint: Equatable, Sendable {
    public var ref: ScopeRef
    public var label: String
    public var count: Int?
    /// "chat", "label", "owner", "device": what the source calls the item.
    public var noun: String?
    public var missing = false
    /// Why a missing item may have no name: "not-in-list" or "list-gone", as the gateway says.
    public var reason: String?
}

public func scopeLabelHint(for ref: ScopeRef, in hints: [ScopeItemHint]) -> ScopeItemHint? {
    hints.first { scopeRefIdentityMatches($0.ref, ref) }
}

/// `incoming` over `existing`, item by item. A newer hint that only knows an item is gone keeps the name an
/// earlier one gave it, and a newer hint without a word for the item's kind keeps the earlier word.
public func mergingScopeLabelHints(_ existing: [ScopeItemHint], _ incoming: [ScopeItemHint], preserveMissing: Bool = false)
    -> [ScopeItemHint] {
    var result: [ScopeItemHint] = []
    var indices: [ScopePickerItemIdentity: Int] = [:]
    for item in existing + incoming {
        let key = ScopePickerItemIdentity(item.ref)
        guard let index = indices[key] else {
            indices[key] = result.count
            result.append(item)
            continue
        }
        var value = item
        let earlier = result[index]
        if preserveMissing, earlier.missing {
            value.missing = true
            if value.reason == nil { value.reason = earlier.reason }
        }
        if value.noun == nil { value.noun = earlier.noun }
        if item.missing, !earlier.label.isEmpty, earlier.label != item.ref.id { value.label = earlier.label }
        result[index] = value
    }
    return result
}

/// What a tree calls an item `depth` levels down: a word per level, the last standing for every deeper level.
public func scopeLevelNoun(_ field: FilterEditorField?, depth: Int?) -> FilterNoun? {
    guard let levels = field?.levels, !levels.isEmpty, let depth, depth >= 0 else { return nil }
    return levels[min(depth, levels.count - 1)]
}

/// The source's word for the item an entry names, from the editor's fields: "device" for a whole device, a tree's
/// word for the item's level when it names its levels, and the field's word otherwise.
public func scopeFieldNoun(_ ref: ScopeRef, fields: [FilterEditorField], depth: Int? = nil) -> String? {
    if ref.isDevice { return String(localized: "device") }
    let field = fields.first { $0.field == ref.editorField }
    return scopeLevelNoun(field, depth: depth)?.one ?? field?.noun.one ?? (ref.isPerson ? String(localized: "person") : nil)
}

/// The names a filter's counts give its items. A gone account's preview names them but counts nothing.
public func scopeItemHints(_ preview: ScopePreview, fields: [FilterEditorField]) -> [ScopeItemHint] {
    preview.items.map {
        ScopeItemHint(
            ref: $0.ref,
            label: $0.label,
            count: preview.connected ? $0.count : nil,
            noun: scopeFieldNoun($0.ref, fields: fields, depth: $0.depth),
            missing: $0.missing == true,
            reason: $0.reason
        )
    }
}

/// The names a page of a field's items gives them, in their full form.
public func scopeItemHints(_ options: ScopeOptions, fields: [FilterEditorField]) -> [ScopeItemHint] {
    options.items.map {
        ScopeItemHint(ref: $0.ref, label: $0.label, count: $0.count, noun: scopeFieldNoun($0.ref, fields: fields, depth: $0.depth))
    }
}

/// What an item is called when nothing names it: the source's word for its kind, from what named the item or from
/// the editor's fields (`noun`).
public func scopeSavedItemNoun(_ ref: ScopeRef, hint: ScopeItemHint?, noun: String? = nil) -> String {
    hint?.noun ?? noun
        ?? (ref.isPerson ? String(localized: "person") : ref.isDevice ? String(localized: "device") : String(localized: "item"))
}

/// The kind of item an entry names, as a short caption: Label, Folder, Chat, Person.
func accessScopeKindName(_ ref: ScopeRef, hint: ScopeItemHint?, noun: String? = nil) -> String {
    let noun = scopeSavedItemNoun(ref, hint: hint, noun: noun)
    return noun.prefix(1).uppercased() + noun.dropFirst()
}

/// Whether nothing names a saved item: it was saved by id alone, and no list or count has named it since.
/// An account that is no longer connected leaves every such item this way; a person keeps the saved name.
public func scopeNameUnavailable(_ ref: ScopeRef, hint: ScopeItemHint?) -> Bool {
    guard ref.label == nil, ref.identifiers?.isEmpty != false else { return false }
    guard let hint else { return true }
    return hint.missing && (hint.label.isEmpty || hint.label == ref.id)
}

/// The line under an item whose name cannot be loaded.
let scopeNameUnavailableNote = String(localized: "Name unavailable")

/// The line under an item the account's list no longer holds.
let scopeNoLongerListedNote = String(localized: "No longer in this account")

/// The one line under a saved item that says something is wrong with it, the same on every Omnesis app: that the
/// account's list no longer holds it, or that its name is unavailable. Nil for an item the list holds.
public func scopeItemNote(_ ref: ScopeRef, hint: ScopeItemHint?) -> String? {
    if let hint, hint.missing { return hint.reason == "not-in-list" ? scopeNoLongerListedNote : scopeNameUnavailableNote }
    return scopeNameUnavailable(ref, hint: hint) ? scopeNameUnavailableNote : nil
}

public func scopeDisplayLabel(_ ref: ScopeRef, hint: ScopeItemHint?) -> String {
    let saved = ref.label ?? ref.identifiers?.map(\.value).joined(separator: ", ")
        ?? String(localized: "Saved \(scopeSavedItemNoun(ref, hint: hint)) selection")
    guard let hint else { return saved }
    if hint.missing { return hint.label.isEmpty || hint.label == ref.id ? saved : hint.label }
    return hint.label
}

func scopeCatalogueLabelHints(_ session: ScopePickerSession, sourceId: String, fields: [FilterEditorField]) -> [ScopeItemHint] {
    let current = session.location(for: sourceId)
    let keys = session.catalogues.keys.filter { $0.sourceId == sourceId && $0 != current }.sorted {
        ($0.field, $0.query, $0.device ?? "", $0.parentId ?? "", $0.trail.joined(separator: "/")) <
            ($1.field, $1.query, $1.device ?? "", $1.parentId ?? "", $1.trail.joined(separator: "/"))
    } + [current]
    return keys.reduce(into: [ScopeItemHint]()) { hints, key in
        guard let catalogue = session.catalogues[key], catalogue.sourceId == sourceId else { return }
        hints = mergingScopeLabelHints(hints, scopeItemHints(catalogue, fields: fields))
    }
}

/// A field's tab: its word for several items, with a capital: "Labels", "Project folders".
public func scopeFieldTabTitle(_ field: FilterEditorField) -> String {
    field.noun.many.prefix(1).uppercased() + field.noun.many.dropFirst()
}

/// A row's name in the picker: the last part of its name inside a tree, where its parent is already shown, and the
/// full name in a list and in search results.
public func scopePickerRowTitle(_ item: ScopeOption, inTree: Bool, searching: Bool) -> String {
    inTree && !searching ? item.shortLabel : item.label
}

/// The addresses a known person is matched by, for the line under their name: the first three, then how many
/// more. Nil for any other entry, and for an address typed by hand, which is already its own title.
public func scopePickerAddressLine(_ ref: ScopeRef) -> String? {
    guard ref.capability == "person", let identifiers = ref.identifiers, !identifiers.isEmpty else { return nil }
    if identifiers.count == 1, identifiers[0].value == ref.label { return nil }
    let shown = identifiers.prefix(3).map(\.value).joined(separator: ", ")
    return identifiers.count > 3 ? String(localized: "\(shown) and \(identifiers.count - 3) more") : shown
}

/// What an empty list of a field's items says: "No labels match this search." or "No folders here."
public func scopePickerEmptyText(_ many: String, searching: Bool) -> String {
    searching ? String(localized: "No \(many) match this search.") : String(localized: "No \(many) here.")
}

/// What a field's search says it looks through: "Search labels", or for a tree whose levels have their own names,
/// each of them from the deepest up, "Search repositories and owners".
public func scopeSearchPrompt(_ field: FilterEditorField?) -> String {
    guard let field else { return String(localized: "Search people") }
    var names: [String] = []
    for level in (field.levels ?? []).reversed() where !names.contains(level.many) {
        names.append(level.many)
    }
    let subject = names.count > 1 ? names.dropFirst().reduce(names[0]) { String(localized: "\($0) and \($1)") } : field.noun.many
    return String(localized: "Search \(subject)")
}
