// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

public enum DesktopPhase: String, Codable, Sendable {
    case welcome, accountRequired, chooseHome, preparing, ready, waiting, error
}

public struct DesktopConnection: Codable, Equatable, Sendable {
    public let url: URL
    public let token: String
    public let deviceId: String?
    public let collectorDeviceId: String?
    public let certificatePEM: String?
    /// The library's own address and certificate identity, for a library on another computer: what
    /// the background service sends Safari captures to while no window is open.
    public let capture: CaptureRoute?

    /// Whether a client made for `previous` can take this connection in place, keeping the pages
    /// open on it: the same library at the same address, credential and certificate. The first
    /// status can precede registration, so missing IDs may be filled but a known one never
    /// substituted. A capture route keeps its address and pins; only the library's direct addresses
    /// in it may change, because a joined Mac's transport learns and saves them while it runs (#2340).
    public func refreshesInPlace(of previous: DesktopConnection) -> Bool {
        guard self != previous, deviceId?.isEmpty != true, collectorDeviceId?.isEmpty != true else { return false }
        return self == DesktopConnection(
            url: previous.url,
            token: previous.token,
            deviceId: previous.deviceId ?? deviceId,
            collectorDeviceId: previous.collectorDeviceId ?? collectorDeviceId,
            certificatePEM: previous.certificatePEM,
            capture: previous.capture.map {
                CaptureRoute(
                    url: $0.url,
                    fingerprint: $0.fingerprint,
                    spkiFingerprint: $0.spkiFingerprint,
                    directCandidates: capture?.directCandidates
                )
            }
        )
    }

    /// Whether this is the library of `previous` after it gave the application a credential of its own.
    /// A new library first opens with the credential it was made with, which names no device, and
    /// replaces it soon after setup.
    public func replacesFirstCredential(of previous: DesktopConnection) -> Bool {
        guard previous.deviceId == nil, deviceId?.isEmpty != true, collectorDeviceId?.isEmpty != true,
              token != previous.token else { return false }
        return self == DesktopConnection(
            url: previous.url,
            token: token,
            deviceId: deviceId,
            collectorDeviceId: previous.collectorDeviceId ?? collectorDeviceId,
            certificatePEM: previous.certificatePEM,
            capture: previous.capture
        )
    }

    public struct CaptureRoute: Codable, Equatable, Sendable {
        public let url: URL
        public let fingerprint: String
        public let spkiFingerprint: String?
        public let directCandidates: [DirectCandidate]?
    }

    public struct DirectCandidate: Codable, Equatable, Sendable {
        public let address: String
        public let port: Int
    }
}

public struct DesktopState: Codable, Equatable, Sendable {
    public let phase: DesktopPhase
    public let mode: String?
    public let message: String?
    public let connection: DesktopConnection?
    public let homeName: String?
    public let separateLibrary: Bool?
    /// First-run guidance only. All permissions still come from account sign-in.
    public let commandLineSetup: Bool?
    public let pendingSignIn: String?
    public let encrypted: Bool?
    public let signup: Signup?
    public let searchModel: SearchModel?
    public let retired: Bool?
    public let retirement: Retirement?
    public let installationId: String?
    public let storageAdmission: DesktopServiceAdmission?
    public let remoteRoute: DesktopServiceAdmission?
    /// Optional display evidence. Unknown future values cannot alter library authorization.
    public let nearby: String?
    /// The owner stopped the library on this Mac; it stays stopped until they start it.
    public let stopped: Bool?
    /// The library stays stopped until a version change finishes: "update" (including a newer copy
    /// of the app placed in Applications) or "restore". Unknown values are shown as an update.
    public let pending: String?
    /// Whether this Mac collects for its library. A Mac joined to a library elsewhere may only use it.
    public let collecting: Bool?
    /// Display-only evidence that this joined Mac needs an explicit account sign-in.
    public let pairingRepairRequired: Bool?
    /// Why a library kept on this Mac does not start, when the runtime knows. See `startProblem`.
    public let startFailure: String?
    /// The folder the message is about.
    public let folder: String?
    /// The library was put in a folder that is not there now, as when its disk is unplugged.
    public let libraryMissing: Bool?
    /// The Keychain answers and no longer holds the key that opens what Omnesis keeps on this Mac.
    public let keyMissing: Bool?

    public struct Signup: Codable, Equatable, Sendable {
        public let policy: String?
        public let acmeTermsUrl: URL?
    }

    public struct Retirement: Codable, Equatable, Sendable {
        public let mode: String
        public let phase: String
    }

    public struct SearchModel: Codable, Equatable, Sendable {
        public let state: String
        public let downloadedBytes: Int64?
        public let totalBytes: Int64?
    }

    public init(
        phase: DesktopPhase,
        mode: String? = nil,
        message: String? = nil,
        connection: DesktopConnection? = nil,
        homeName: String? = nil,
        separateLibrary: Bool? = nil,
        commandLineSetup: Bool? = nil,
        pendingSignIn: String? = nil,
        encrypted: Bool? = nil,
        signup: Signup? = nil,
        searchModel: SearchModel? = nil,
        retired: Bool? = nil,
        retirement: Retirement? = nil,
        installationId: String? = nil,
        storageAdmission: DesktopServiceAdmission? = nil,
        remoteRoute: DesktopServiceAdmission? = nil,
        nearby: String? = nil,
        stopped: Bool? = nil,
        pending: String? = nil,
        collecting: Bool? = nil,
        pairingRepairRequired: Bool? = nil,
        startFailure: String? = nil,
        folder: String? = nil,
        libraryMissing: Bool? = nil,
        keyMissing: Bool? = nil
    ) {
        self.phase = phase
        self.mode = mode
        self.message = message
        self.connection = connection
        self.homeName = homeName
        self.separateLibrary = separateLibrary
        self.commandLineSetup = commandLineSetup
        self.pendingSignIn = pendingSignIn
        self.encrypted = encrypted
        self.signup = signup
        self.searchModel = searchModel
        self.retired = retired
        self.retirement = retirement
        self.installationId = installationId
        self.storageAdmission = storageAdmission
        self.remoteRoute = remoteRoute
        self.nearby = nearby
        self.stopped = stopped
        self.pending = pending
        self.collecting = collecting
        self.pairingRepairRequired = pairingRepairRequired
        self.startFailure = startFailure
        self.folder = folder
        self.libraryMissing = libraryMissing
        self.keyMissing = keyMissing
    }

    /// A separate setup may already be collecting from this Mac. The person can still opt in.
    public var collectOnJoinByDefault: Bool {
        commandLineSetup != true
    }

    public var needsPairingRepair: Bool {
        phase == .error && mode == "joined" && pairingRepairRequired == true
    }

    /// A Mac joined to a library elsewhere that only uses it: no collector, nothing to collect here.
    public var usesLibraryOnly: Bool {
        mode == "joined" && collecting == false
    }

    /// A library out of reach comes without word on whether this Mac collects for it, so the last word stands.
    public func keepingCollecting(from previous: DesktopState) -> DesktopState {
        guard collecting == nil, let known = previous.collecting, mode == "joined", previous.mode == mode, retired != true,
              installationId == nil || installationId == previous.installationId else { return self }
        return DesktopState(
            phase: phase, mode: mode, message: message, connection: connection, homeName: homeName,
            separateLibrary: separateLibrary, commandLineSetup: commandLineSetup, pendingSignIn: pendingSignIn,
            encrypted: encrypted, signup: signup, searchModel: searchModel, retired: retired, retirement: retirement,
            installationId: installationId, storageAdmission: storageAdmission, remoteRoute: remoteRoute, nearby: nearby,
            stopped: stopped, pending: pending, collecting: known, pairingRepairRequired: pairingRepairRequired,
            startFailure: startFailure, folder: folder, libraryMissing: libraryMissing, keyMissing: keyMissing
        )
    }

    /// Opening a library requires verified protection for this Mac and its library home.
    public var canOpenLibrary: Bool {
        retired != true && phase == .ready && connection != nil && encrypted == true && ["home", "joined"].contains(mode ?? "")
    }

    public var statusLabel: String {
        if retired == true || stopped == true { return "Omnesis is stopped" }
        if let pending { return pending == "restore" ? "Finish restoring your backup" : "Finish updating Omnesis" }
        return switch phase {
        case .welcome: "Welcome to Omnesis"
        case .accountRequired: "Connect your Omnesis account"
        case .chooseHome: "Choose where your library lives"
        case .preparing: "Preparing your private library"
        case .ready: canOpenLibrary ? "Connected" : "Checking your library’s protection"
        case .waiting: startProblem != nil ? "Your library can’t start"
            : waitingForLocalLibrary ? "Starting your library" : "Waiting to connect"
        case .error: missingKeyTitle ?? (searchModel?.state == "needs-download" ? "Finish setting up search" : "Omnesis needs your attention")
        }
    }
}

public struct RuntimeInteraction: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: String
    public let url: URL?
    public let choices: [Choice]?
    public let code: String?
    public let role: String?
    public let message: String?
    /// Typed platform interactions retain their complete payload without logging it.
    public let payload: [String: BridgeValue]

    private enum CodingKeys: String, CodingKey { case id, kind, url, choices, code, role, message }
    public init(from decoder: Decoder) throws {
        let values = try decoder.singleValueContainer().decode([String: BridgeValue].self)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(String.self, forKey: .kind)
        url = try c.decodeIfPresent(URL.self, forKey: .url)
        choices = try c.decodeIfPresent([Choice].self, forKey: .choices)
        code = try c.decodeIfPresent(String.self, forKey: .code)
        role = try c.decodeIfPresent(String.self, forKey: .role)
        message = try c.decodeIfPresent(String.self, forKey: .message)
        payload = values
    }

    public struct Choice: Decodable, Equatable, Sendable, Identifiable {
        public let id: String
        public let name: String
        public let online: Bool?
    }
}

public enum BridgeValue: Codable, Equatable, Sendable {
    case string(String), bool(Bool), number(Double), object([String: BridgeValue]), array([BridgeValue]), null
    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let v = try? c.decode(Bool.self) { self = .bool(v) }
        else if let v = try? c.decode(String.self) { self = .string(v) }
        else if let v = try? c.decode(Double.self) { self = .number(v) }
        else if let v = try? c.decode([String: BridgeValue].self) { self = .object(v) }
        else { self = try .array(c.decode([BridgeValue].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let v): try c.encode(v)
        case .bool(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .null: try c.encodeNil()
        }
    }
}

public struct BridgeRequest: Encodable, Sendable {
    public let version = 1
    public let id: String
    public let command: String
    public let params: [String: BridgeValue]
    public init(id: String = UUID().uuidString, command: String, params: [String: BridgeValue] = [:]) {
        self.id = id
        self.command = command
        self.params = params
    }
}

public struct BridgeEnvelope: Decodable, Sendable {
    public let version: Int
    public let id: String?
    public let ok: Bool?
    public let result: DesktopState?
    public let rawResult: BridgeValue?
    public let recoveryStatus: DesktopRecoveryStatus?
    public let recoveryDraft: DesktopRecoveryDraft?
    public let recoveryImportOutcome: DesktopRecoveryImportOutcome?
    public let recoveryCommit: DesktopRecoveryCommit?
    public let removalPlan: DesktopRemovalPlan?
    public let removalOutcome: DesktopRemovalOutcome?
    public let update: DesktopUpdatePresentation?
    public let event: String?
    public let state: DesktopState?
    public let interaction: RuntimeInteraction?
    public let error: Failure?

    private enum CodingKeys: String, CodingKey { case version, id, ok, result, event, state, interaction, error }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 1
        guard version == 1 else {
            throw DecodingError.dataCorruptedError(forKey: .version, in: c, debugDescription: "Unsupported desktop bridge protocol version")
        }
        id = try c.decodeIfPresent(String.self, forKey: .id)
        ok = try c.decodeIfPresent(Bool.self, forKey: .ok)
        // Commands such as cancel/respond may acknowledge without returning a state.
        result = try? c.decodeIfPresent(DesktopState.self, forKey: .result)
        rawResult = try? c.decode(BridgeValue.self, forKey: .result)
        recoveryStatus = try? c.decodeIfPresent(DesktopRecoveryStatus.self, forKey: .result)
        recoveryDraft = try? c.decodeIfPresent(DesktopRecoveryDraft.self, forKey: .result)
        recoveryImportOutcome = try? c.decodeIfPresent(DesktopRecoveryImportOutcome.self, forKey: .result)
        recoveryCommit = try? c.decodeIfPresent(DesktopRecoveryCommit.self, forKey: .result)
        removalPlan = try? c.decodeIfPresent(DesktopRemovalPlan.self, forKey: .result)
        removalOutcome = try? c.decodeIfPresent(DesktopRemovalOutcome.self, forKey: .result)
        update = try? c.decodeIfPresent(DesktopUpdatePresentation.self, forKey: .result)
        event = try c.decodeIfPresent(String.self, forKey: .event)
        state = try c.decodeIfPresent(DesktopState.self, forKey: .state)
        interaction = try c.decodeIfPresent(RuntimeInteraction.self, forKey: .interaction)
        error = try c.decodeIfPresent(Failure.self, forKey: .error)
    }

    public struct Failure: Decodable, Sendable {
        public let code: String
        public let message: String
    }
}

/// Bounds an untrusted helper's output without ever logging credential lines.
public struct JSONLineBuffer {
    private var pending = Data()
    public static let maximumLineBytes = 1_048_576
    public init() {}
    public mutating func append(_ bytes: Data) throws -> [Data] {
        pending.append(bytes)
        var lines: [Data] = []
        while let newline = pending.firstIndex(of: 10) {
            guard pending.distance(from: pending.startIndex, to: newline) <= Self.maximumLineBytes else {
                throw CocoaError(.fileReadTooLarge)
            }
            let line = pending[..<newline]
            if !line.isEmpty { lines.append(Data(line)) }
            pending.removeSubrange(...newline)
        }
        guard pending.count <= Self.maximumLineBytes else { throw CocoaError(.fileReadTooLarge) }
        return lines
    }
}
