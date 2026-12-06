// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// One source's settings as the gateway serves them at
/// `GET /admin/sources/:id/settings`: each setting with its owner and what
/// changing it does, the value in effect and where it comes from, shared
/// values and each hosting device's own. The portal and the command line
/// read the same view.
///
/// Strings the gateway may extend (a setting's kind, origin, change, …) stay
/// strings, so a newer gateway's value is shown rather than failing the
/// decode.
public struct SourceSettings: Decodable, Equatable, Sendable {
    public let sourceId: String
    public let type: String
    public let accountId: String
    /// An opaque token for the stored values this view was read from. A change
    /// that names it is refused with `SETTINGS_CHANGED` when they moved since.
    public let revision: String
    /// `declared`, `legacy` or `unavailable`: what can be said about the
    /// settings the source declares.
    public let providerSettings: String
    public let fields: [SourceSettingField]
    /// Values shared by every device hosting the source.
    public let shared: [String: SourceSettingValue]
    /// Per-device values of the settings scoped to one device.
    public let members: [SourceSettingsMember]

    public init(
        sourceId: String,
        type: String,
        accountId: String,
        revision: String,
        providerSettings: String = "declared",
        fields: [SourceSettingField],
        shared: [String: SourceSettingValue] = [:],
        members: [SourceSettingsMember] = []
    ) {
        self.sourceId = sourceId
        self.type = type
        self.accountId = accountId
        self.revision = revision
        self.providerSettings = providerSettings
        self.fields = fields
        self.shared = shared
        self.members = members
    }

    private enum CodingKeys: String, CodingKey {
        case sourceId, type, accountId, revision, providerSettings, fields, shared, members
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        sourceId = try container.decode(String.self, forKey: .sourceId)
        type = try container.decodeIfPresent(String.self, forKey: .type) ?? ""
        accountId = try container.decodeIfPresent(String.self, forKey: .accountId) ?? ""
        revision = try container.decode(String.self, forKey: .revision)
        providerSettings = try container.decodeIfPresent(String.self, forKey: .providerSettings) ?? "declared"
        fields = try container.decodeIfPresent([SourceSettingField].self, forKey: .fields) ?? []
        shared = try container.decodeIfPresent([String: SourceSettingValue].self, forKey: .shared) ?? [:]
        members = try container.decodeIfPresent([SourceSettingsMember].self, forKey: .members) ?? []
    }
}

/// One setting: its declaration (`SettingSpec` on the gateway) plus who owns
/// it and, when it cannot be changed here, why.
public struct SourceSettingField: Decodable, Equatable, Sendable, Identifiable {
    public let name: String
    /// `string`, `path`, `number`, `boolean`, `select`, `secret`, `list`, or a
    /// kind a newer collector declared (then `readOnly` is `unknown-kind`).
    public let kind: String
    public let label: String
    public let help: String?
    public let placeholder: String?
    public let required: Bool
    /// `source` (shared by every hosting device) or `member` (each device's own).
    public let scope: String
    public let advanced: Bool
    /// `fixed`, `next-sync` or `resync`; nil when the collector does not say.
    public let change: String?
    public let defaultValue: JSONValue?
    public let options: [SourceSettingOption]
    /// The kind of each entry of a `list`.
    public let elementKind: String?
    public let min: Double?
    public let max: Double?
    public let integer: Bool
    /// `omnesis` (every source has it) or `source` (the source declares it).
    public let owner: String
    /// `fixed`, `unknown-kind` or `unavailable` when the setting cannot be
    /// changed through this contract.
    public let readOnly: String?

    public var id: String {
        name
    }

    public init(
        name: String,
        kind: String,
        label: String,
        help: String? = nil,
        placeholder: String? = nil,
        required: Bool = false,
        scope: String = "source",
        advanced: Bool = false,
        change: String? = nil,
        defaultValue: JSONValue? = nil,
        options: [SourceSettingOption] = [],
        elementKind: String? = nil,
        min: Double? = nil,
        max: Double? = nil,
        integer: Bool = false,
        owner: String = "source",
        readOnly: String? = nil
    ) {
        self.name = name
        self.kind = kind
        self.label = label
        self.help = help
        self.placeholder = placeholder
        self.required = required
        self.scope = scope
        self.advanced = advanced
        self.change = change
        self.defaultValue = defaultValue
        self.options = options
        self.elementKind = elementKind
        self.min = min
        self.max = max
        self.integer = integer
        self.owner = owner
        self.readOnly = readOnly
    }

    private enum CodingKeys: String, CodingKey {
        case name, kind, label, help, placeholder, required, scope, advanced, change
        case defaultValue = "default"
        case options, of, min, max, integer, owner, readOnly
    }

    private struct Element: Decodable { let kind: String }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        name = try container.decode(String.self, forKey: .name)
        kind = try container.decode(String.self, forKey: .kind)
        label = try container.decodeIfPresent(String.self, forKey: .label) ?? name
        help = try container.decodeIfPresent(String.self, forKey: .help)
        placeholder = try container.decodeIfPresent(String.self, forKey: .placeholder)
        required = try container.decodeIfPresent(Bool.self, forKey: .required) ?? false
        scope = try container.decodeIfPresent(String.self, forKey: .scope) ?? "source"
        advanced = try container.decodeIfPresent(Bool.self, forKey: .advanced) ?? false
        change = try container.decodeIfPresent(String.self, forKey: .change)
        defaultValue = try container.decodeIfPresent(JSONValue.self, forKey: .defaultValue)
        options = try container.decodeIfPresent([SourceSettingOption].self, forKey: .options) ?? []
        elementKind = (try? container.decodeIfPresent(Element.self, forKey: .of))?.kind
        min = try container.decodeIfPresent(Double.self, forKey: .min)
        max = try container.decodeIfPresent(Double.self, forKey: .max)
        integer = try container.decodeIfPresent(Bool.self, forKey: .integer) ?? false
        owner = try container.decodeIfPresent(String.self, forKey: .owner) ?? "source"
        readOnly = try container.decodeIfPresent(String.self, forKey: .readOnly)
    }

    /// Whether each hosting device keeps its own value.
    public var isMemberScoped: Bool {
        scope == "member"
    }
}

public struct SourceSettingOption: Decodable, Equatable, Sendable, Hashable {
    public let value: String
    public let label: String

    public init(value: String, label: String) {
        self.value = value
        self.label = label
    }
}

/// The value in effect for one setting, and where it comes from.
public struct SourceSettingValue: Decodable, Equatable, Sendable {
    /// Typed by the setting's kind. Absent for a secret, and when unset
    /// without a default.
    public let value: JSONValue?
    /// `source`, `type`, `all-sources`, `retention`, `device` or `default`.
    public let origin: String
    /// For a secret: whether one is stored. Its value never leaves the gateway.
    public let secretSet: Bool?

    public init(value: JSONValue? = nil, origin: String = "default", secretSet: Bool? = nil) {
        self.value = value
        self.origin = origin
        self.secretSet = secretSet
    }

    private enum CodingKeys: String, CodingKey { case value, origin, secretSet }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let raw = try container.decodeIfPresent(JSONValue.self, forKey: .value)
        value = raw == .null ? nil : raw
        origin = try container.decodeIfPresent(String.self, forKey: .origin) ?? "default"
        secretSet = try container.decodeIfPresent(Bool.self, forKey: .secretSet)
    }
}

/// One device hosting the source, with its own values of the member-scoped settings.
public struct SourceSettingsMember: Decodable, Equatable, Sendable {
    public let deviceId: String
    public let name: String
    public let online: Bool
    public let values: [String: SourceSettingValue]

    public init(deviceId: String, name: String, online: Bool, values: [String: SourceSettingValue]) {
        self.deviceId = deviceId
        self.name = name
        self.online = online
        self.values = values
    }
}

/// The body of `PATCH /admin/sources/:id/settings`.
public struct SourceSettingsChange: Encodable, Equatable, Sendable {
    public var revision: String?
    /// The device whose own settings `set`/`unset` address; nil for shared ones.
    public var deviceId: String?
    public var set: [String: JSONValue]?
    public var unset: [String]?
    /// Read the source again, in place, once the change is saved.
    public var resync: Bool?

    public init(
        revision: String? = nil,
        deviceId: String? = nil,
        set: [String: JSONValue]? = nil,
        unset: [String]? = nil,
        resync: Bool? = nil
    ) {
        self.revision = revision
        self.deviceId = deviceId
        self.set = set
        self.unset = unset
        self.resync = resync
    }
}

/// The answer to `PATCH /admin/sources/:id/settings`.
public struct SourceSettingsChangeResult: Decodable, Equatable, Sendable {
    public let settings: SourceSettings
    /// Settings this change touched whose new value only reaches items
    /// already collected through a resync.
    public let resyncSuggested: [String]
    public let resyncStarted: Bool

    public init(settings: SourceSettings, resyncSuggested: [String] = [], resyncStarted: Bool = false) {
        self.settings = settings
        self.resyncSuggested = resyncSuggested
        self.resyncStarted = resyncStarted
    }

    private enum CodingKeys: String, CodingKey { case settings, resyncSuggested, resyncStarted }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        settings = try container.decode(SourceSettings.self, forKey: .settings)
        resyncSuggested = try container.decodeIfPresent([String].self, forKey: .resyncSuggested) ?? []
        resyncStarted = try container.decodeIfPresent(Bool.self, forKey: .resyncStarted) ?? false
    }
}
