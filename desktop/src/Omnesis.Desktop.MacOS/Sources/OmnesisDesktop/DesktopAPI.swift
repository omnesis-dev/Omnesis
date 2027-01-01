// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CryptoKit
import DesktopCore
import Foundation
import Observation
import Omnesis
import os
import Security

private struct DesktopAPIRefusal: Decodable {
    let error: String?
    let code: String?
}

/// Missing desktop administration operations over the existing gateway API.
/// Chat and its streaming protocol use the shared Apple client unchanged.
@Observable
final class DesktopAPI: @unchecked Sendable {
    // Requests can read the connection away from the main actor. Publish a refresh as one value.
    private let registration: OSAllocatedUnfairLock<DesktopConnection>
    var connection: DesktopConnection {
        access(keyPath: \.connection)
        return registration.withLock { $0 }
    }

    @MainActor
    func refresh(_ next: DesktopConnection) -> Bool {
        guard next.refreshesInPlace(of: connection) else { return false }
        withMutation(keyPath: \.connection) { registration.withLock { $0 = next } }
        return true
    }

    /// Keeps its connections open between requests, for reads such as streams and previews. A change
    /// goes through `transport`, which sends it on a connection of its own.
    let session: URLSession
    let transport: DesktopLibrarySession
    let sessionOverride: URLSession?
    let previews: DocumentPreviewLoader
    let agent: AgentClient
    let admin: AdminClient
    /// The owner session some changes need, opened on first use (`DesktopPortalSession.swift`).
    let ownerSession = DesktopOwnerSessionCache()
    private let pin: PinnedSession?

    init(connection: DesktopConnection, sessionOverride: URLSession? = nil) throws {
        guard connection.url.user == nil, connection.url.password == nil,
              connection.url.query == nil, connection.url.fragment == nil,
              connection.url.path.isEmpty || connection.url.path == "/" else {
            throw DesktopAPIError.message("Omnesis received an invalid library address.")
        }
        let local = ["localhost", "127.0.0.1", "::1", "[::1]"].contains(connection.url.host?.lowercased() ?? "")
        guard connection.url.scheme == "https" || (connection.url.scheme == "http" && local) else {
            throw DesktopAPIError.message("Omnesis requires an encrypted connection to your library.")
        }
        registration = OSAllocatedUnfairLock(initialState: connection)
        self.sessionOverride = sessionOverride
        if let sessionOverride {
            pin = nil
            session = sessionOverride
        } else if let pem = connection.certificatePEM {
            let base64 = pem.replacingOccurrences(of: "-----BEGIN CERTIFICATE-----", with: "")
                .replacingOccurrences(of: "-----END CERTIFICATE-----", with: "")
                .components(separatedBy: .whitespacesAndNewlines).joined()
            guard let der = Data(base64Encoded: base64), SecCertificateCreateWithData(nil, der as CFData) != nil else {
                throw DesktopAPIError.message("Omnesis could not verify the library’s certificate.")
            }
            let fingerprint = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
            let pinned = PinnedSession(fingerprintHex: fingerprint, host: connection.url.host)
            pin = pinned
            session = pinned.session
        } else {
            pin = nil
            session = URLSession(configuration: .ephemeral.withoutResponseCache())
        }
        transport = DesktopLibrarySession(reads: session)
        // A joined library can reuse the same local proxy address after a switch.
        previews = DocumentPreviewLoader(
            baseURL: connection.url,
            token: connection.token,
            session: session,
            cache: DocumentPreviewCache(directory: nil)
        )
        agent = AgentClient(baseURL: connection.url, token: connection.token, session: session, requests: transport)
        admin = AdminClient(baseURL: connection.url, token: connection.token, session: transport)
    }

    func request<T: Decodable>(
        _ method: String,
        _ path: String,
        body: [String: Any]? = nil,
        expectedRevision: String? = nil,
        timeout: TimeInterval = 70
    ) async throws
        -> T {
        var request = try authorizedRequest(path, method: method)
        if let expectedRevision {
            guard expectedRevision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else {
                throw DesktopAPIError.message("Refresh these settings before continuing.")
            }
            request.setValue("\"\(expectedRevision)\"", forHTTPHeaderField: "If-Match")
        }
        request.timeoutInterval = timeout
        if let body {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await transport.data(for: request)
        guard let response = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        guard (200 ..< 300).contains(response.statusCode) else {
            let refusal = try? JSONDecoder().decode(DesktopAPIRefusal.self, from: data)
            throw DesktopAPIError.refusal(
                status: response.statusCode,
                code: refusal?.code,
                message: refusal?.error ?? "Omnesis could not complete this request (\(response.statusCode))."
            )
        }
        return try JSONDecoder().decode(T.self, from: data)
    }

    func sources() async throws -> [DesktopSource] {
        let page: Rows<DesktopSource> = try await request("GET", "admin/sources")
        return page.items
    }

    func devices() async throws -> [DesktopDevice] {
        let page: Rows<DesktopDevice> = try await request("GET", "admin/devices")
        return page.items
    }

    func descriptors() async throws -> [DesktopDescriptor] {
        let page: Rows<DesktopDescriptor> = try await request("GET", "admin/source-descriptors")
        return page.items
    }

    /// This endpoint asks the selected collector, rather than the fleet's merged descriptor cache.
    func descriptors(deviceId: String) async throws -> [DesktopDescriptor] {
        struct ScopedDescriptors: Decodable {
            let deviceId: String
            let items: [DesktopDescriptor]
        }
        guard !deviceId.isEmpty else {
            throw DesktopAPIError.message("Choose a collection computer before checking its source settings.")
        }
        let page: ScopedDescriptors = try await request("GET", "admin/sources/descriptors?deviceId=\(pathPart(deviceId))")
        try Task.checkCancellation()
        guard page.deviceId == deviceId, Set(page.items.map(\.id)).count == page.items.count else {
            throw DesktopAPIError.message("The source descriptions do not match the selected computer. Refresh before continuing.")
        }
        return page.items
    }

    func descriptor(id: String, deviceId: String) async throws -> DesktopDescriptor {
        let items = try await descriptors(deviceId: deviceId)
        guard let descriptor = items.first(where: { $0.id == id }) else {
            throw DesktopAPIError.message("This computer no longer offers this source. Refresh its connection before continuing.")
        }
        return descriptor
    }

    func mutate(_ method: String = "POST", _ path: String, body: [String: Any] = [:]) async throws {
        let _: LooseReply = try await request(method, path, body: body)
    }

    struct Rows<T: Decodable>: Decodable { let items: [T] }
    struct LooseReply: Decodable {}
}

/// One path segment or query value of a library API path, carrying an identifier the library or
/// the person supplied. Only RFC 3986 unreserved ASCII characters stay as they are; everything
/// else, including `/`, `?`, `#`, `%` and every non-ASCII character, is percent-encoded byte by
/// byte. "." and ".." would name the current or parent path when resolved, so they are refused,
/// as is an empty value.
func pathPart(_ value: String) throws -> String {
    guard !value.isEmpty, value != ".", value != ".." else {
        throw DesktopAPIError.message("That item can’t be reached by its name.")
    }
    var encoded = ""
    for byte in value.utf8 {
        switch byte {
        case UInt8(ascii: "A") ... UInt8(ascii: "Z"), UInt8(ascii: "a") ... UInt8(ascii: "z"), UInt8(ascii: "0") ... UInt8(ascii: "9"),
             UInt8(ascii: "-"), UInt8(ascii: "."), UInt8(ascii: "_"), UInt8(ascii: "~"):
            encoded.unicodeScalars.append(Unicode.Scalar(byte))
        default:
            encoded += String(format: "%%%02X", byte)
        }
    }
    return encoded
}

enum DesktopAPIError: LocalizedError {
    case message(String)
    case refusal(status: Int, code: String?, message: String)
    /// What the library's answer 507 means. Its own words there are figures and folders.
    static let libraryFull =
        "The computer that keeps your library doesn’t have enough free space. Free some space, then try again."

    var errorDescription: String? {
        switch self {
        case .refusal(507, _, let text) where !DesktopFailureNotice.isPlain(text): Self.libraryFull
        case .message(let text), .refusal(_, _, let text): text
        }
    }
}

struct DesktopSource: Decodable, Identifiable {
    let id: String
    let type: String
    let accountId: String
    let account: Account?
    let enabled: Bool
    let deviceId: String
    let members: [String]?
    let multiDeviceMode: String?
    let config: [String: SourceJSONValue]?
    let archived: Bool?
    let archivedDevices: [ArchivedDevice]?
    let dormantHosts: [String]?
    let joinCandidates: [String]?
    let lastSyncedAt: String?
    /// The resync modes the gateway offers for this source; absent from a gateway that predates them.
    let resyncModes: [String]?
    /// The kinds of content that can be read again on their own, always without deleting anything.
    let resyncContents: ReadableList<ResyncContentOffer>?
    /// Whether the source has any setting to show; absent from a gateway that predates it, which reads as yes.
    let hasSettings: Bool?
    /// Whether its device pushes what it collects (a phone, a browser), so the library can't ask it to collect now.
    let pushBased: Bool?

    struct Account: Decodable {
        let id: String
        let label: String?
    }

    struct ArchivedDevice: Decodable, Identifiable {
        let deviceId: String
        let name: String
        let kind: String
        let forgottenAt: Double
        var id: String {
            deviceId
        }
    }
}

struct DesktopDevice: Decodable, Identifiable {
    let id: String
    let name: String
    let kind: String
    let online: Bool?
    let pairedAt: Double?
    let revokedAt: Double?
    let needsPairing: Bool?
    let capabilities: Capabilities?

    struct Capabilities: Decodable {
        /// Whether its collector applies settings chosen while a source is added. An older one does not say.
        let sourceSettings: Bool?
    }
}

struct DesktopDescriptor: Decodable, Equatable, Identifiable {
    let id: String
    let name: String
    let description: String
    let hasAuthFlow: Bool
    let hasDiscover: Bool
    let gatewayHosted: Bool?
    let hasResolveAccountId: Bool?
    let acceptsAuthCode: Bool?
    let multiDeviceMode: String?
    /// Each computer has at most one.
    let singleInstance: Bool?
    let authType: String?
    let experimental: Bool?
    let provider: Provider?
    struct Provider: Decodable, Equatable { let id: String
        let name: String
    }

    let memberScopedParamNames: [String]?
    let params: [Param]?
    /// Setup sends lists as strings. The selected collector's setting of the same name
    /// records the list shape without adding advanced fields to the setup form.
    let settings: [Setting]?
    /// The settings Omnesis keeps for a source of this kind.
    let frameworkSettings: [Setting]?

    struct Setting: Decodable, Equatable {
        let name: String
        let kind: String
        let separator: String?
        let of: Element?
        let maxLength: Int?
        /// Everything a form needs to ask for it.
        let field: SourceSettingField

        struct Element: Decodable, Equatable {
            let kind: String
            let mustExist: String?
        }

        private enum CodingKeys: String, CodingKey { case name, kind, separator, of, maxLength }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            name = try container.decode(String.self, forKey: .name)
            kind = try container.decode(String.self, forKey: .kind)
            separator = try container.decodeIfPresent(String.self, forKey: .separator)
            of = try container.decodeIfPresent(Element.self, forKey: .of)
            maxLength = try container.decodeIfPresent(Int.self, forKey: .maxLength)
            field = try SourceSettingField(from: decoder)
        }
    }

    func listSetting(for param: Param) -> Setting? {
        guard param.type == "string", let matches = settings?.filter({ $0.name == param.name }),
              matches.count == 1, let field = matches.first, field.kind == "list", field.of != nil else { return nil }
        return field
    }

    /// Whether the collector's setting of the same name holds a number or a few characters. Parameters say only `string`.
    func takesShortValue(_ param: Param) -> Bool {
        settings?.first { $0.name == param.name }.map { SourceFieldLength.isShort(kind: $0.kind, maxLength: $0.maxLength) } == true
    }

    let devices: [Host]?
    var credentials: Credentials?
    @DeclaredSourceGuideField var setupGuide: String?
    // Raw optional JSON permits unknown/malformed future guide content without failing the descriptor list.
    @DeclaredSourceGuideField var setupGuideContent: BridgeValue?
    var hasCompanionGuide: Bool {
        $setupGuide || $setupGuideContent
    }

    let pushBased: Bool?
    /// The source family's own art; the gateway rasterises a hosted URL into `imageDataUri`.
    let icon: Icon?
    /// The provider's noun for one item ("emails", "messages").
    let unitName: String?
    /// Which count headlines this source: "documents" or "analytics"; absent, the count heuristic decides.
    let primaryCount: String?
    /// Where the descriptor asks to be suggested to a person adding a source: lower comes first.
    let catalogRank: Int?
    /// A one-time import of older history the source offers, as a form its fields describe.
    let historyImport: HistoryImport?

    struct HistoryImport: Decodable, Equatable {
        let label: String
        let description: String
        let fields: [Field]

        struct Field: Decodable, Equatable, Identifiable {
            struct Option: Decodable, Equatable { let value: String
                let label: String
            }

            struct Condition: Decodable, Equatable { let field: String
                let equals: String
            }

            let key: String
            let label: String
            /// "file", "directory", "secret", "string" or "select".
            let type: String
            let required: Bool?
            let help: String?
            let options: [Option]?
            let when: Condition?
            var id: String {
                key
            }
        }
    }

    struct Icon: Decodable, Equatable {
        let imageDataUri: String?
        let url: String?
        let color: String?
        let bgColor: String?
    }

    var art: DesktopIdentityArt {
        DesktopIdentityArt(image: icon?.imageDataUri ?? icon?.url, color: icon?.color, background: icon?.bgColor)
    }

    /// The descriptor without the guide to its credentials: the steps' text and the values that go back
    /// unseen. They name the library's addresses, which can change while someone signs in, and say nothing
    /// about how the source is set up.
    var withoutCredentialsGuide: DesktopDescriptor {
        var rest = self
        rest.credentials?.fields.removeAll { $0.hidden == true }
        rest.credentials?.wizard = nil
        return rest
    }

    let widgetOrigins: WidgetOrigins?
    let permissionRequirements: [DesktopPermissionRequirement]?

    struct WidgetOrigins: Decodable, Equatable {
        let script: [String]?
        let frame: [String]?
        let connect: [String]?
    }

    struct Host: Decodable, Equatable, Identifiable { let id: String
        let name: String?
    }

    struct Param: Decodable, Equatable, Identifiable {
        let name: String
        let label: String
        let type: String
        let required: Bool?
        let placeholder: String?
        let help: String?
        let options: [Option]?
        let scope: String?
        let pattern: String?
        let patternHint: String?
        let validateWhenEmpty: Bool?
        let provesLocalAvailabilityForAccount: String?
        let mustExist: String?
        var id: String {
            name
        }

        struct Option: Decodable, Equatable, Identifiable { let value: String
            let label: String
            var id: String {
                value
            }
        }
    }

    struct Credentials: Decodable, Equatable {
        let fileKey: String
        var fields: [Field]
        let required: Bool?
        let perAccount: Bool?
        var wizard: Wizard?
        struct Wizard: Decodable, Equatable {
            let intro: String
            let why: String
            let estMinutes: Int
            let steps: [Step]
            struct Step: Decodable, Equatable {
                let kind: String
                let title: String
                let body: String
                let url: URL?
                /// The field whose value is chosen on this step. `body` shows the field's default as
                /// code, where the chosen value goes.
                let choose: String?
            }
        }

        struct Field: Decodable, Equatable, Identifiable {
            let name: String
            let label: String
            let secret: Bool?
            let placeholder: String?
            let `default`: String?
            let required: Bool?
            let pattern: String?
            let patternHint: String?
            /// Sent back with its default as it is, and never shown.
            let hidden: Bool?
            /// The values to choose from, on the step that names this field.
            let options: [Param.Option]?
            var id: String {
                name
            }

            /// Whether `value` was picked for this field among several, and can still be.
            func offers(_ value: String) -> Bool {
                guard let options, options.count > 1 else { return false }
                return options.contains { $0.value == value }
            }
        }

        /// `values` as far as they still hold: what was typed, and what was picked while it is offered.
        /// Every other hidden value is the descriptor's to give.
        func current(_ values: [String: String]) -> [String: String] {
            values.filter { name, value in
                guard let field = fields.first(where: { $0.name == name }), field.hidden == true else { return true }
                return field.offers(value)
            }
        }

        /// The fields the person fills in.
        var shownFields: [Field] {
            fields.filter { $0.hidden != true }
        }

        /// The field chosen on `step`, when there is more than one value to choose from.
        func choice(on step: Wizard.Step) -> Field? {
            fields.first { $0.name == step.choose && ($0.options?.count ?? 0) > 1 }
        }

        /// The text of `step`, showing the value chosen on it.
        func text(of step: Wizard.Step, with values: [String: String]) -> String {
            guard let field = choice(on: step), let usual = field.default, !usual.isEmpty,
                  let chosen = values[field.name], !chosen.isEmpty else { return step.body }
            return step.body.replacingOccurrences(of: "`\(usual)`", with: "`\(chosen)`")
        }
    }
}
