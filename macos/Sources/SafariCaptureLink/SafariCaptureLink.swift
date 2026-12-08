// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Security

/// The private channel between the Safari extension, the Omnesis app and this Mac's Safari capture
/// service. The service is a launchd agent inside Omnesis.app that owns one Mach service, named
/// under the app group so the sandboxed extension may look it up. launchd holds that name for the
/// agent alone: no other process can listen on it, whether or not the agent is running, and launchd
/// starts the agent when a client connects. Each XPC message carries one request and its reply, each
/// a JSON object.
///
/// The extension sends the messages its JavaScript sent Safari (`native`); the app hands the
/// service the capture credential (`store`, `repin`, `clear`, `status`); the app and the background
/// helper drop it when Omnesis is removed (`forget`). Both ends check the other's code signature:
/// every client accepts only the capture service, and the service decides who may send which
/// operation from the client's signature, never from anything in the message.
public enum SafariCaptureLink {
    public static let version = 1
    /// A page's text and its screenshot are capped well below this by the extension.
    public static let maxFrameBytes = 3 * 1024 * 1024
    /// The group's identifier after the team prefix, shared by the app, the service and the extension.
    public static let groupSuffix = "dev.omnesis.desktop"
    /// The Mach service's name after the group identifier.
    public static let serviceSuffix = "capture"

    public enum Failure: Error, Equatable {
        /// This build is not signed by a team, so there is no capture service to reach.
        case unavailable
        case invalidFrame
        case timeout
        /// The service is not there, refused the connection, or is not the code it must be.
        case closed
    }

    public enum Operation: String, Sendable {
        /// One message from the extension's JavaScript, answered as the iPhone app's handler answers it.
        case native
        /// The credential the service sends with: what it holds, a new one, or none.
        case status, store, clear
        /// The credential the service holds, pinned to the library's renewed certificate.
        case repin
        /// Omnesis is being removed: the credential and everything the service remembers go.
        case forget
    }

    // MARK: - Identity

    /// The team identifier this process is signed with, when it is signed by a team.
    public static func signingTeam() -> String? {
        var own: SecCode?
        guard SecCodeCopySelf([], &own) == errSecSuccess, let own else { return nil }
        var staticCode: SecStaticCode?
        guard SecCodeCopyStaticCode(own, [], &staticCode) == errSecSuccess, let staticCode else { return nil }
        var information: CFDictionary?
        guard SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let values = information as? [String: Any],
              let team = values[kSecCodeInfoTeamIdentifier as String] as? String,
              isTeam(team) else { return nil }
        return team
    }

    public static func isTeam(_ value: String) -> Bool {
        value.count == 10 && value.utf8.allSatisfy { (48 ... 57).contains($0) || (65 ... 90).contains($0) }
    }

    public static func groupIdentifier(team: String) -> String {
        "\(team).\(groupSuffix)"
    }

    /// The capture service's Mach name. The App Sandbox lets the extension look up only names that
    /// begin with one of its app groups followed by a period.
    public static func serviceName(team: String) -> String {
        "\(groupIdentifier(team: team)).\(serviceSuffix)"
    }

    // MARK: - Frames

    public static func request(_ operation: Operation, fields: [String: Any] = [:]) throws -> Data {
        var object = fields
        object["v"] = version
        object["op"] = operation.rawValue
        return try encode(object)
    }

    public static func encode(_ object: [String: Any]) throws -> Data {
        guard JSONSerialization.isValidJSONObject(object) else { throw Failure.invalidFrame }
        let data = try JSONSerialization.data(withJSONObject: object)
        guard data.count <= maxFrameBytes else { throw Failure.invalidFrame }
        return data
    }

    public static func decode(_ data: Data) throws -> [String: Any] {
        guard !data.isEmpty, data.count <= maxFrameBytes,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw Failure.invalidFrame }
        return object
    }

    /// The operation a request names, when it is a request of this version.
    public static func operation(of request: [String: Any]) -> Operation? {
        guard request["v"] as? Int == version, let name = request["op"] as? String else { return nil }
        return Operation(rawValue: name)
    }
}

/// What the capture service answers over XPC.
@objc public protocol SafariCaptureXPC {
    /// Answers with the channel's version and carries nothing. A client sends it first, so that the
    /// service's signature has been checked on a reply before any request leaves the client.
    func hello(reply: @escaping (Int) -> Void)
    /// A request frame in, its reply frame out.
    func exchange(_ request: Data, reply: @escaping (Data) -> Void)
}
