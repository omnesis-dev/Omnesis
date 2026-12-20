// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The logo a recognised agent app is drawn with, and where the paired
/// gateway serves it. The app bundles no brand art: the portal's own agent
/// images, or the provider marks the Models screen already reads.
///
/// Matched only on the app name an OAuth client registered for itself
/// (`clientName`), never on a display or connection name the owner or the
/// agent can type, which proves nothing about who is behind it. Mirrors the
/// portal's `agentIconForApp` (`views/access/agent-brand.js`).
enum AgentBrandMark: Equatable, Sendable {
    /// An image under the portal's static files, present since 0.7.0.
    case portalImage(path: String)
    /// A model provider's mark from the gateway's provider-logo route.
    case provider(id: String)
}

private let agentBrandMarks: [String: AgentBrandMark] = [
    "claude": .portalImage(path: "portal/img/agents/claude.svg"),
    "anthropic": .provider(id: "anthropic"),
    "openai": .provider(id: "openai"),
    "xai": .provider(id: "xai"),
    "meta": .provider(id: "meta"),
    "antigravity": .portalImage(path: "portal/img/agents/antigravity.svg"),
    "openclaw": .portalImage(path: "portal/img/agents/openclaw.svg"),
    "hermes": .portalImage(path: "portal/img/agents/hermes.png"),
]

private let agentBrandAliases: [String: String] = [
    "chatgpt": "openai",
    "claude": "claude",
    "claude apps": "claude",
    "claude desktop": "claude",
    "claude code": "anthropic",
    "claude cli": "anthropic",
    "codex": "openai",
    "codex cli": "openai",
    "codex cli rs": "openai",
    "grok": "xai",
    "grok bot": "xai",
    "grokbot": "xai",
    "muse": "meta",
    "antigravity": "antigravity",
    "openclaw": "openclaw",
    "hermes": "hermes",
    "hermes agent": "hermes",
]

/// Leading words that name a family of apps under several client names.
private let agentBrandPrefixes: [(pattern: String, brand: String)] = [
    (#"^(?:openai|chatgpt|codex)\b"#, "openai"),
    (#"^(?:anthropic|claude)\b"#, "claude"),
    (#"^(?:google )?antigravity\b"#, "antigravity"),
    (#"^openclaw\b"#, "openclaw"),
    (#"^hermes\b"#, "hermes"),
]

func agentBrandMark(clientName: String?) -> AgentBrandMark? {
    guard let clientName else { return nil }
    let alias = clientName
        .trimmingCharacters(in: .whitespacesAndNewlines)
        .lowercased()
        .replacingOccurrences(of: #"[\s_-]+"#, with: " ", options: .regularExpression)
        .replacingOccurrences(of: #" [0-9]+$"#, with: "", options: .regularExpression)
    guard !alias.isEmpty else { return nil }
    let brand = agentBrandAliases[alias] ?? agentBrandPrefixes.first {
        alias.range(of: $0.pattern, options: .regularExpression) != nil
    }?.brand
    return brand.flatMap { agentBrandMarks[$0] }
}
