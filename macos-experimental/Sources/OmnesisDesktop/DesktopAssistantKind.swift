// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import Omnesis
import os

/// The assistants the Assistants page offers to connect, in the order and with the setup the portal's
/// Connect an agent dialog uses (`client-setup.js`), then any other assistant that speaks MCP.
enum DesktopAssistantKind: String, CaseIterable, Identifiable {
    case claudeCode, codex, chatgpt, claude, grok, muse, antigravity, openclaw, hermes, other

    /// Lead with chat apps on the Mac. Terminal and plugin instructions live together below.
    var isChatApp: Bool {
        switch self {
        case .chatgpt, .claude, .grok, .muse: true
        case .claudeCode, .codex, .antigravity, .openclaw, .hermes, .other: false
        }
    }

    var id: String {
        rawValue
    }

    var title: String {
        switch self {
        case .claudeCode: "Claude Code"
        case .codex: "Codex"
        case .chatgpt: "ChatGPT"
        case .claude: "Claude apps"
        case .grok: "Grok bot"
        case .muse: "Muse"
        case .antigravity: "Antigravity"
        case .openclaw: "OpenClaw"
        case .hermes: "Hermes"
        case .other: "Another assistant"
        }
    }

    var detail: String {
        switch self {
        case .claudeCode: "In your terminal or editor"
        case .codex: "OpenAI’s coding assistant"
        case .chatgpt: "On the web, Mac or phone"
        case .claude: "Claude.ai and the Claude apps"
        case .grok: "xAI’s assistant"
        case .muse: "Meta’s assistant"
        case .antigravity: "Google’s coding assistant"
        case .openclaw: "Your own OpenClaw agent"
        case .hermes: "Your own Hermes agent"
        case .other: "Any assistant that supports MCP"
        }
    }

    /// The brand mark, as the portal's `agent-brand.js` assigns it: a provider logo the library serves
    /// for model providers, or one of the agent marks the portal bundles.
    var mark: DesktopAssistantMark? {
        switch self {
        case .claudeCode: .provider("anthropic")
        case .claude: .bundled("claude.svg")
        case .codex, .chatgpt: .provider("openai")
        case .grok: .provider("xai")
        case .muse: .provider("meta")
        case .antigravity: .bundled("antigravity.svg")
        case .openclaw: .bundled("openclaw.svg")
        case .hermes: .bundled("hermes.png")
        case .other: nil
        }
    }

    /// Agents Omnesis installs a plugin into, which join the library as a device with a pairing code
    /// instead of signing in with a confirmation code.
    var pairs: Bool {
        self == .openclaw || self == .hermes
    }

    /// Matches the name an assistant reports about itself, never a name the owner gave a connection.
    static func reported(_ name: String?) -> DesktopAssistantKind? {
        let words = (name ?? "").lowercased().split { $0 == " " || $0 == "_" || $0 == "-" }.joined(separator: " ")
        let base = words.replacingOccurrences(of: #" [0-9]+$"#, with: "", options: .regularExpression)
        if base == "claude code" || base == "claude cli" { return .claudeCode }
        if base == "muse" { return .muse }
        switch words {
        case "codex", "codex cli", "codex cli rs": return .codex
        case "grok", "grok bot", "grokbot": return .grok
        case "hermes agent": return .hermes
        default: break
        }
        if words.hasPrefix("openai") || words.hasPrefix("chatgpt") || words.hasPrefix("codex") { return .chatgpt }
        if words.hasPrefix("anthropic") || words.hasPrefix("claude") { return .claude }
        if words.hasPrefix("antigravity") || words.hasPrefix("google antigravity") { return .antigravity }
        if words.hasPrefix("openclaw") { return .openclaw }
        if words.hasPrefix("hermes") { return .hermes }
        return nil
    }

    /// What the person copies to add Omnesis: commands for a terminal, a message to paste into an
    /// assistant that sets itself up, or nothing for an assistant set up in its own settings.
    /// `gateway` is the library's address without `/mcp`; `code` the pairing code a plugin joins with.
    func commands(mcp: URL, gateway: URL?, code: String?) -> [DesktopAssistantCommand] {
        let url = Self.shellQuote(mcp.absoluteString)
        switch self {
        case .claudeCode:
            return [
                DesktopAssistantCommand(
                    id: "plugin", label: "Install the plugin (recommended)",
                    value: "claude plugin marketplace add omnesis-dev/Omnesis --sparse .claude-plugin plugins/omnesis-claude && "
                        + "claude plugin install omnesis@omnesis --config omnesis_mcp_url=\(url)"
                ),
                DesktopAssistantCommand(id: "server", label: "Only add the server",
                                        value: "claude mcp add --transport http --scope user omnesis \(url)"),
            ]
        case .codex:
            return [
                DesktopAssistantCommand(id: "server", label: "Add the server",
                                        value: "codex mcp add omnesis --url \(url) --oauth-resource \(url)"),
                DesktopAssistantCommand(
                    id: "plugin", label: "Recommended: add the skills that teach Codex to use Omnesis",
                    value: "codex plugin marketplace add omnesis-dev/Omnesis --sparse .agents/plugins --sparse plugins/omnesis && "
                        + "codex plugin add omnesis@omnesis"
                ),
            ]
        case .grok:
            return [DesktopAssistantCommand(
                id: "message", label: "Paste this into Grok bot", kind: .message,
                value: "Please connect to Omnesis using my MCP server at \(mcp.absoluteString) and authenticate with OAuth."
            )]
        case .muse:
            return [DesktopAssistantCommand(
                id: "message", label: "Paste this into Muse", kind: .message,
                value: "Please install this MCP server in Muse: \(mcp.absoluteString) (Omnesis). Authenticate with OAuth."
            )]
        case .antigravity:
            return [DesktopAssistantCommand(id: "server", label: "Add the server", value: "agy mcp add omnesis \(url)")]
        case .openclaw, .hermes:
            guard let gateway else { return [] }
            let flags = (["--gateway-url \(Self.shellQuote(gateway.absoluteString))"]
                + (code.map { ["--code \(Self.shellQuote($0))"] } ?? [])).joined(separator: " ")
            return [
                DesktopAssistantCommand(id: "install", label: "Omnesis not installed there",
                                        value: "curl -fsSL https://omnesis.dev/install.sh | sh -s -- --\(rawValue) \(flags)"),
                DesktopAssistantCommand(id: "connect", label: "Omnesis command line installed",
                                        value: "omnesis connect \(rawValue) \(flags)"),
            ]
        case .chatgpt, .claude, .other:
            return []
        }
    }

    /// POSIX-shell single quoting, so a value can never split a pasted command.
    static func shellQuote(_ value: String) -> String {
        if value.range(of: "^[A-Za-z0-9_./:@%+=,-]+$", options: .regularExpression) != nil { return value }
        return "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }
}

/// One value the person copies during setup.
struct DesktopAssistantCommand: Identifiable, Equatable {
    enum Kind { case command, message }
    let id: String
    let label: String
    var kind = Kind.command
    let value: String
}

/// Where an assistant's brand mark comes from: a provider logo the library serves for its model
/// providers (`/model-logos/<id>.svg`), or a mark the portal bundles (`/portal/img/agents/<file>`).
/// Both come from the library, so no brand art ships with the app.
enum DesktopAssistantMark: Hashable {
    case provider(String)
    case bundled(String)
}

/// Assistant marks loaded from the library, as images the icon views draw. A provider logo is
/// monochrome and drawn in the page's ink colour; a bundled mark keeps its own colours.
@MainActor @Observable
final class DesktopAssistantMarks {
    static let shared = DesktopAssistantMarks()
    private static let log = Logger(subsystem: "dev.omnesis.desktop", category: "assistants")
    private static let maximumBytes = 256 * 1024
    private(set) var images: [DesktopAssistantMark: String] = [:]
    private var attempted: Set<DesktopAssistantMark> = []
    private var scope: UInt64?

    func art(_ mark: DesktopAssistantMark?) -> DesktopIdentityArt {
        guard let mark, let image = images[mark] else { return DesktopIdentityArt(symbol: "sparkles") }
        if case .provider = mark { return DesktopIdentityArt(image: image, template: true) }
        return DesktopIdentityArt(image: image)
    }

    /// Keeps a mark's file as the image it is drawn from; the library's routes and renders arrive here.
    func store(_ mark: DesktopAssistantMark, data: Data) {
        guard !data.isEmpty, data.count <= Self.maximumBytes else { return }
        let type = if case .bundled(let file) = mark, file.hasSuffix(".png") { "image/png" } else { "image/svg+xml" }
        images[mark] = "data:\(type);base64," + data.base64EncodedString()
    }

    /// Loads every assistant mark once per library connection.
    func load(_ context: DesktopAPIContext) async {
        if scope != context.id {
            scope = context.id
            attempted.removeAll()
        }
        let marks = Set(DesktopAssistantKind.allCases.compactMap(\.mark)).subtracting(attempted).subtracting(images.keys)
        for mark in marks {
            attempted.insert(mark)
            do {
                let data = try await context.perform { api -> Data in
                    switch mark {
                    case .provider(let id):
                        return try await api.admin.modelProviderLogo(providerId: id)
                    case .bundled(let file):
                        return try await api.file("portal/img/agents/" + file)
                    }
                }
                guard scope == context.id else { return }
                store(mark, data: data)
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                Self.log.info("An assistant mark could not be loaded: \(String(describing: error), privacy: .private)")
            }
        }
    }
}

/// The mark for an assistant, matched on the name it reports.
enum DesktopAssistantBrand {
    /// The mark for the name an assistant reports about itself. Never a name the owner chose:
    /// a connection the owner named "Claude notes" is not Claude.
    @MainActor
    static func art(for name: String?) -> DesktopIdentityArt {
        DesktopAssistantMarks.shared.art(DesktopAssistantKind.reported(name)?.mark)
    }

    /// The mark for an agent from what it reported when it signed in, or the integration it is.
    @MainActor
    static func art(for agent: PrivacyExternalAgent?) -> DesktopIdentityArt {
        DesktopAssistantMarks.shared.art(kind(for: agent)?.mark)
    }

    static func kind(for agent: PrivacyExternalAgent?) -> DesktopAssistantKind? {
        DesktopAssistantKind.reported(agent?.clientName ?? agent?.integrationSlug)
    }
}
