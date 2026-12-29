// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Each wire shape sits inside the one thing that reads it.
// swiftlint:disable nesting

/// A list that keeps the entries it can read and leaves out the rest, so one
/// entry from a newer gateway or collector never costs the whole list.
public struct ReadableList<Element: Decodable>: Decodable {
    public let items: [Element]

    private struct Entry: Decodable {
        let value: Element?
        init(from decoder: Decoder) throws {
            value = try? Element(from: decoder)
        }
    }

    public init(from decoder: Decoder) throws {
        items = try [Entry](from: decoder).compactMap(\.value)
    }
}

extension KeyedDecodingContainer {
    /// The value under `key`, or nil when it is missing or of another shape.
    func readable<T: Decodable>(_ type: T.Type, _ key: Key) -> T? {
        try? decodeIfPresent(type, forKey: key)
    }

    /// The readable entries of the list under `key`; empty when there is none.
    func readableList<T: Decodable>(_ type: T.Type, _ key: Key) -> [T] {
        readable(ReadableList<T>.self, key)?.items ?? []
    }
}

/// A source type the connected computers can collect, as
/// `GET /admin/source-descriptors` lists it. Everything a screen says about a
/// source comes from here; no screen knows one by name.
struct SourceOffer: Decodable, Equatable, Identifiable {
    struct Provider: Decodable, Equatable {
        let id: String
        let name: String
    }

    struct Host: Decodable, Equatable, Identifiable, Hashable {
        let id: String
        let name: String
    }

    struct Icon: Decodable, Equatable {
        let url: String?
        let imageDataUri: String?
    }

    /// Web origins a hosted sign-in may load its script and frames from.
    struct WidgetOrigins: Decodable, Equatable {
        var script: [String] = []
        var frame: [String] = []
        var connect: [String] = []

        init(script: [String] = [], frame: [String] = [], connect: [String] = []) {
            self.script = script
            self.frame = frame
            self.connect = connect
        }

        private enum CodingKeys: String, CodingKey { case script, frame, connect }

        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            script = values.readableList(String.self, .script)
            frame = values.readableList(String.self, .frame)
            connect = values.readableList(String.self, .connect)
        }
    }

    var id: String
    var name: String
    var summary = ""
    var provider: Provider
    var authType = ""
    var acceptsAuthCode = false
    var experimental = false
    var singleInstance = false
    var multiDeviceMode = "exclusive"
    var pushBased = false
    var execution: String?
    var hasAuthFlow = false
    var hasDiscover = false
    var hasResolveAccountId = false
    var icon: Icon?
    /// The settings each computer keeps for itself. Nil when the collector
    /// does not say, and the form's own `member` scope answers instead.
    var memberScopedParamNames: [String]?
    var params: [SourceFormField] = []
    /// Nil from a collector that predates source settings.
    var settings: [SourceSettingField]?
    var frameworkSettings: [SourceSettingField] = []
    /// Settings whose value only the computer itself can check.
    var hostCheckedSettings: Set<String> = []
    var credentials: SourceCredentialsSpec?
    var hosts: [Host] = []
    var widgetOrigins = WidgetOrigins()
    /// Whether the source is set up from its own companion rather than by a
    /// computer. Its guide can still be one this app cannot read.
    var hasSetupGuide = false
    var setupGuide: SourceSetupGuide?
}

extension SourceOffer {
    private enum CodingKeys: String, CodingKey {
        case id, name, description, provider, authType, acceptsAuthCode, experimental, singleInstance
        case multiDeviceMode, pushBased, execution, hasAuthFlow, hasDiscover, hasResolveAccountId, icon
        case memberScopedParamNames, params, settings, frameworkSettings, credentials, devices, widgetOrigins
        case setupGuide, setupGuideContent
    }

    private struct HostChecked: Decodable {
        let name: String
        let hostCheck: Bool?
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        name = try values.decode(String.self, forKey: .name)
        summary = values.readable(String.self, .description) ?? ""
        provider = values.readable(Provider.self, .provider) ?? Provider(id: id, name: name)
        authType = values.readable(String.self, .authType) ?? ""
        acceptsAuthCode = values.readable(Bool.self, .acceptsAuthCode) ?? false
        experimental = values.readable(Bool.self, .experimental) ?? false
        singleInstance = values.readable(Bool.self, .singleInstance) ?? false
        multiDeviceMode = values.readable(String.self, .multiDeviceMode) ?? "exclusive"
        pushBased = values.readable(Bool.self, .pushBased) ?? false
        execution = values.readable(String.self, .execution)
        hasAuthFlow = values.readable(Bool.self, .hasAuthFlow) ?? false
        hasDiscover = values.readable(Bool.self, .hasDiscover) ?? false
        hasResolveAccountId = values.readable(Bool.self, .hasResolveAccountId) ?? false
        icon = values.readable(Icon.self, .icon)
        memberScopedParamNames = values.readable([String].self, .memberScopedParamNames)
        params = values.readableList(SourceFormField.self, .params)
        settings = values.readable(ReadableList<SourceSettingField>.self, .settings)?.items
        frameworkSettings = values.readableList(SourceSettingField.self, .frameworkSettings)
        hostCheckedSettings = Set(
            values.readableList(HostChecked.self, .settings).filter { $0.hostCheck == true }.map(\.name)
        )
        credentials = values.readable(SourceCredentialsSpec.self, .credentials)
        hosts = values.readableList(Host.self, .devices)
        widgetOrigins = values.readable(WidgetOrigins.self, .widgetOrigins) ?? WidgetOrigins()
        hasSetupGuide = values.contains(.setupGuide) || values.contains(.setupGuideContent)
        setupGuide = SourceSetupGuide(
            marker: values.readable(String.self, .setupGuide),
            content: values.readable(JSONValue.self, .setupGuideContent)
        )
    }

    /// The names of the values that belong to one computer rather than to the
    /// source as a whole.
    var memberNames: Set<String> {
        Set(memberScopedParamNames ?? params.filter(\.isMemberScoped).map(\.name))
    }

    var memberParams: [SourceFormField] {
        params.filter(\.isMemberScoped)
    }
}

/// One value a source or its sign-in asks for.
struct SourceFormField: Decodable, Equatable, Identifiable {
    struct Option: Decodable, Equatable, Hashable {
        let value: String
        let label: String
    }

    var name: String
    var label: String
    /// `string`, `path`, `select` or `secret`.
    var type = "string"
    var isMemberScoped = false
    var required = false
    var placeholder: String?
    var pattern: String?
    var patternHint: String?
    var help: String?
    var options: [Option] = []
    var validateWhenEmpty = false

    var id: String {
        name
    }
}

extension SourceFormField {
    private enum CodingKeys: String, CodingKey {
        case name, label, type, scope, required, placeholder, pattern, patternHint, help, options, validateWhenEmpty
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        name = try values.decode(String.self, forKey: .name)
        label = values.readable(String.self, .label) ?? name
        type = values.readable(String.self, .type) ?? "string"
        isMemberScoped = values.readable(String.self, .scope) == "member"
        required = values.readable(Bool.self, .required) ?? false
        placeholder = values.readable(String.self, .placeholder)
        pattern = values.readable(String.self, .pattern)
        patternHint = values.readable(String.self, .patternHint)
        help = values.readable(String.self, .help)
        options = values.readableList(Option.self, .options)
        validateWhenEmpty = values.readable(Bool.self, .validateWhenEmpty) ?? false
    }
}

/// What a provider needs before anyone can sign in through it, and the guide
/// to getting it.
struct SourceCredentialsSpec: Decodable, Equatable {
    struct Field: Decodable, Equatable, Identifiable {
        var name: String
        var label: String
        var placeholder: String?
        var defaultValue: String?
        var secret: Bool?
        var pattern: String?
        var patternHint: String?
        /// Sent back with its default as it is, and never shown.
        var hidden = false
        /// The values to choose from, on the step that names this field.
        var options: [SourceFormField.Option] = []

        var id: String {
            name
        }
    }

    struct Step: Decodable, Equatable {
        var title: String
        var body: String
        var url: String?
        /// The field whose value is chosen on this step. `body` shows the
        /// field's default as code, where the chosen value goes.
        var choose: String?
    }

    struct Guide: Decodable, Equatable {
        var intro: String
        var why: String
        var estMinutes: Int?
        var steps: [Step]
    }

    var fileKey: String
    var required: Bool?
    /// The credential is the account being added, not one the provider shares.
    var perAccount: Bool?
    var fields: [Field]
    var wizard: Guide

    /// The spec with the gateway's address written into its texts and defaults.
    func expanding(gatewayOrigin: String) -> Self {
        func expand(_ text: String) -> String {
            text.replacingOccurrences(of: "{gatewayOrigin}", with: gatewayOrigin)
        }
        var copy = self
        copy.fields = fields.map { field in
            var field = field
            field.label = expand(field.label)
            field.placeholder = field.placeholder.map(expand)
            field.defaultValue = field.defaultValue.map(expand)
            return field
        }
        copy.wizard.intro = expand(wizard.intro)
        copy.wizard.why = expand(wizard.why)
        copy.wizard.steps = wizard.steps.map { step in
            var step = step
            step.title = expand(step.title)
            step.body = expand(step.body)
            step.url = step.url.map(expand)
            return step
        }
        return copy
    }
}

extension SourceCredentialsSpec.Field {
    private enum CodingKeys: String, CodingKey {
        case name, label, placeholder, secret, pattern, patternHint, hidden, options
        case defaultValue = "default"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        name = try values.decode(String.self, forKey: .name)
        label = values.readable(String.self, .label) ?? name
        placeholder = values.readable(String.self, .placeholder)
        defaultValue = values.readable(String.self, .defaultValue)
        secret = values.readable(Bool.self, .secret)
        pattern = values.readable(String.self, .pattern)
        patternHint = values.readable(String.self, .patternHint)
        hidden = values.readable(Bool.self, .hidden) ?? false
        options = values.readableList(SourceFormField.Option.self, .options)
    }
}

extension SourceCredentialsSpec.Step {
    private enum CodingKeys: String, CodingKey { case title, body, url, choose }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        title = try values.decode(String.self, forKey: .title)
        body = try values.decode(String.self, forKey: .body)
        url = values.readable(String.self, .url)
        choose = values.readable(String.self, .choose)
    }
}

/// Whether one computer holds a provider's credentials, from `GET /admin/credentials`.
struct SourceCredentialsEntry: Decodable, Equatable {
    var fileKey: String
    var providerName: String
    var configured: Bool
    /// Accounts whose credentials another service holds, so nothing is pasted.
    var brokeredAccounts: [String]?
    var spec: SourceCredentialsSpec
}

/// A source the gateway lists, with what decides who else may collect it.
struct ListedSource: Decodable, Equatable, Identifiable {
    var id: String
    var type: String
    var accountId: String
    var deviceId: String
    var enabled = true
    var members: [String] = []
    var multiDeviceMode = "exclusive"
    /// The devices the gateway would admit. Nil from one that does not say.
    var joinCandidates: [String]?
    /// Kept as history: every device that collected it was forgotten.
    var archived = false

    func isHosted(by deviceId: String) -> Bool {
        self.deviceId == deviceId || members.contains(deviceId)
    }
}

extension ListedSource {
    private enum CodingKeys: String, CodingKey {
        case id, type, accountId, deviceId, enabled, members, multiDeviceMode, joinCandidates, archived
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        type = values.readable(String.self, .type) ?? sourceTypeOf(id)
        accountId = values.readable(String.self, .accountId) ?? String(id.dropFirst(type.count + 1))
        deviceId = values.readable(String.self, .deviceId) ?? ""
        enabled = values.readable(Bool.self, .enabled) ?? true
        members = values.readable([String].self, .members) ?? []
        multiDeviceMode = values.readable(String.self, .multiDeviceMode) ?? "exclusive"
        joinCandidates = values.readable([String].self, .joinCandidates)
        archived = values.readable(Bool.self, .archived) ?? false
    }
}

/// A paired device, with what decides whether it can collect a source.
struct HostDevice: Decodable, Equatable, Identifiable {
    var id: String
    var name: String
    var kind: String
    var online: Bool?
    var isRevoked = false
    var hostableSourceTypes: [String]?
    /// Whether settings chosen while adding apply before the first sync.
    var appliesSettings = false
}

extension HostDevice {
    private enum CodingKeys: String, CodingKey { case id, name, kind, online, revokedAt, capabilities }
    private enum CapabilityKeys: String, CodingKey { case hostableSourceTypes, sourceSettings }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        name = values.readable(String.self, .name) ?? id
        kind = values.readable(String.self, .kind) ?? ""
        online = values.readable(Bool.self, .online)
        isRevoked = values.readable(JSONValue.self, .revokedAt).map { $0 != .null } ?? false
        if let capabilities = try? values.nestedContainer(keyedBy: CapabilityKeys.self, forKey: .capabilities) {
            hostableSourceTypes = capabilities.readable([String].self, .hostableSourceTypes)
            appliesSettings = capabilities.readable(Bool.self, .sourceSettings) ?? false
        }
    }
}

// swiftlint:enable nesting
