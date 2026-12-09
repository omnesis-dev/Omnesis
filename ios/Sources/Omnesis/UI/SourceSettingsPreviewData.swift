// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Invented source settings for the settings screen's previews and snapshots:
/// a synthetic notes source hosted by two devices.
@available(iOS 17.0, *)
extension PreviewMocks {
    /// A `/status` snapshot from a gateway that serves source settings.
    static let statusSnapshotSourceSettings = StatusSnapshot(
        documents: statusSnapshot.documents,
        dbSizeBytes: statusSnapshot.dbSizeBytes,
        latestActivityBySource: statusSnapshot.latestActivityBySource,
        capabilities: GatewayCapabilities(sourceSettings: GatewayCapabilityRange(min: 1, max: 1))
    )

    static let sourceSettingsFields: [SourceSettingField] = [
        SourceSettingField(
            name: "vault",
            kind: "path",
            label: "Notes folder",
            help: "The folder the notes are read from.",
            required: true,
            change: "fixed",
            readOnly: "fixed"
        ),
        SourceSettingField(
            name: "format",
            kind: "select",
            label: "Note format",
            help: "How each note is split before it is indexed.",
            change: "resync",
            defaultValue: .string("markdown"),
            options: [
                SourceSettingOption(value: "markdown", label: "Markdown"),
                SourceSettingOption(value: "plain", label: "Plain text"),
            ]
        ),
        SourceSettingField(
            name: "includeDrafts",
            kind: "boolean",
            label: "Include drafts",
            change: "next-sync"
        ),
        SourceSettingField(
            name: "followLinks",
            kind: "boolean",
            label: "Follow linked notes",
            help: "Read notes another note links to, even outside the folder.",
            change: "next-sync"
        ),
        SourceSettingField(
            name: "apiToken",
            kind: "secret",
            label: "Sharing token",
            help: "Lets the source read shared notebooks.",
            change: "next-sync"
        ),
        SourceSettingField(
            name: "exclude",
            kind: "list",
            label: "Skip folders",
            help: "One folder per line, relative to the notes folder.",
            advanced: true,
            change: "resync",
            elementKind: "string"
        ),
        SourceSettingField(
            name: "localCache",
            kind: "path",
            label: "Local cache folder",
            help: "Where this device keeps its copy of attachments.",
            scope: "member",
            change: "next-sync"
        ),
        SourceSettingField(
            name: "syncInterval",
            kind: "string",
            label: "Sync interval",
            help: "How often the source is read, such as 15m or 1h.",
            change: "next-sync",
            defaultValue: .string("30m"),
            owner: "omnesis"
        ),
        SourceSettingField(
            name: "maxAge",
            kind: "string",
            label: "Keep items for",
            help: "Older items are removed from the index.",
            change: "next-sync",
            owner: "omnesis"
        ),
        SourceSettingField(
            name: "attachments",
            kind: "boolean",
            label: "Read attachments",
            change: "resync",
            defaultValue: .bool(true),
            owner: "omnesis"
        ),
        SourceSettingField(
            name: "attachmentMaxSizeBytes",
            kind: "number",
            label: "Largest attachment to read (bytes)",
            advanced: true,
            change: "resync",
            defaultValue: .int(26_214_400),
            min: 1,
            integer: true,
            owner: "omnesis"
        ),
    ]

    static let sourceSettings = SourceSettings(
        sourceId: "notes-synth:main",
        type: "notes-synth",
        accountId: "main",
        revision: "rev-preview-1",
        fields: sourceSettingsFields,
        shared: [
            "vault": SourceSettingValue(value: .string("~/Notes/Main"), origin: "source"),
            "format": SourceSettingValue(value: .string("markdown"), origin: "default"),
            "includeDrafts": SourceSettingValue(value: .bool(false), origin: "source"),
            "followLinks": SourceSettingValue(value: .bool(true), origin: "type"),
            "apiToken": SourceSettingValue(origin: "source", secretSet: true),
            "exclude": SourceSettingValue(value: .array([.string("Archive"), .string("Templates")]), origin: "source"),
            "syncInterval": SourceSettingValue(value: .string("15m"), origin: "source"),
            "maxAge": SourceSettingValue(value: .string("2y"), origin: "retention"),
            "attachments": SourceSettingValue(value: .bool(true), origin: "all-sources"),
            "attachmentMaxSizeBytes": SourceSettingValue(value: .int(26_214_400), origin: "default"),
        ],
        members: [
            SourceSettingsMember(
                deviceId: "dev-laptop-2",
                name: "laptop-2",
                online: true,
                values: ["localCache": SourceSettingValue(value: .string("~/Library/Caches/notes"), origin: "device")]
            ),
            SourceSettingsMember(
                deviceId: "dev-studio-1",
                name: "studio-1",
                online: false,
                values: ["localCache": SourceSettingValue(origin: "default")]
            ),
        ]
    )

    /// Unsaved edits: one setting a resync applies to existing items, one to clear, one device's own.
    static let sourceSettingsDrafts: SettingDrafts = [
        .shared: ["format": .edit(.text("plain")), "syncInterval": .unset],
        .device("dev-laptop-2"): ["localCache": .edit(.text("~/Caches/notes-2"))],
    ]

    /// Unsaved edits the editor refuses before a save: an advanced byte
    /// count below its minimum, which keeps the advanced settings in view.
    static let sourceSettingsInvalidDrafts: SettingDrafts = [
        .shared: ["attachmentMaxSizeBytes": .edit(.text("0")), "syncInterval": .edit(.text("soon"))],
    ]

    /// The gateway's reason for refusing one of `sourceSettingsInvalidDrafts`.
    static let sourceSettingsRefused: [SettingScope: [String: String]] = [
        .shared: ["syncInterval": "must be a duration such as 15m or 2h"],
    ]

    /// No device that hosts the source is connected: its stored settings, read-only.
    static let sourceSettingsUnavailable = SourceSettings(
        sourceId: "notes-synth:archive",
        type: "notes-synth",
        accountId: "archive",
        revision: "rev-preview-2",
        providerSettings: "unavailable",
        fields: [
            SourceSettingField(name: "vault", kind: "string", label: "vault", readOnly: "unavailable"),
            SourceSettingField(name: "exclude", kind: "string", label: "exclude", readOnly: "unavailable"),
            SourceSettingField(
                name: "syncInterval",
                kind: "string",
                label: "Sync interval",
                help: "How often the source is read, such as 15m or 1h.",
                change: "next-sync",
                defaultValue: .string("30m"),
                owner: "omnesis"
            ),
        ],
        shared: [
            "vault": SourceSettingValue(value: .string("~/Notes/Archive"), origin: "source"),
            "exclude": SourceSettingValue(value: .string("Old"), origin: "source"),
            "syncInterval": SourceSettingValue(value: .string("30m"), origin: "default"),
        ]
    )
}
#endif
