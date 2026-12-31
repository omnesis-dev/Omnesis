// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import OmnesisDesktop

/// What a library answers about its AI models, for the pictures of Settings › AI. Its services are invented: Acme AI,
/// which is connected, and Sealed AI, which is not.
enum DesktopGalleryModelsAnswers {
    typealias Json = [String: Any]
    typealias Answers = DesktopGalleryLibrary.Answers

    static let overview = "GET /admin/models"
    /// The short test of a model of Acme AI.
    static let verify = "POST /admin/inference/backends/acme/verify"

    static func json(_ value: Json) -> PortalFixture.Reply {
        .json(String(decoding: (try? JSONSerialization.data(withJSONObject: value)) ?? Data(), as: UTF8.self))
    }

    static func capability(_ role: String, _ more: Json = [:]) -> Json {
        ["role": role, "title": role, "description": "", "icon": "sparkles"].merging(more) { $1 }
    }

    static func display(_ id: String, _ provider: String, _ model: String, available: Bool = true) -> Json {
        ["providerId": id, "providerLabel": provider, "modelName": model, "available": available, "configured": true]
    }

    static func server(_ url: String, _ models: [String: [String]], preset: String? = nil) -> Json {
        var server: Json = ["type": "http", "url": url, "status": "ok", "models": models.keys.sorted(), "modelRoles": models]
        server["preset"] = preset
        return server
    }

    static let acme: Json = server(
        "https://ai.example.com/v1", ["acme-large": ["agent", "privacy-reviewer"], "acme-small": ["agent"], "acme-old": []], preset: "acme"
    ).merging(["hasApiKey": true]) { $1 }

    // MARK: Models

    static let smallSearch: Json = [
        "kind": "gguf", "id": "small-embed", "name": "small-embed", "roles": ["embed"], "sizeBytes": 500_000_000, "recommended": true,
    ]
    static let largeSearch: Json = [
        "kind": "gguf", "id": "large-embed", "name": "large-embed", "roles": ["embed"], "sizeBytes": 2_000_000_000,
    ]
    static let privateAnswers: Json = [
        "kind": "gguf", "id": "northstar-1b", "name": "Northstar 1B", "roles": ["agent"], "sizeBytes": 1_600_000_000, "recommended": true,
    ]
    static let claude: Json = [
        "kind": "anthropic-api", "id": "anthropic/claude-example", "name": "Claude Example", "roles": ["agent"], "recommended": true,
    ]

    private static let presets: [Json] = [
        [
            "id": "acme", "name": "Acme AI", "kind": "cloud", "defaultUrl": "https://ai.example.com/v1", "capabilities": ["agent"],
            "knownModels": ["acme-large"],
        ],
        ["id": "sealed", "name": "Sealed AI", "kind": "cloud", "defaultUrl": "https://sealed.example.com/v1", "capabilities": ["agent"]],
    ]

    /// ChatGPT as the library reports it: `models` is nil until someone signs in.
    static func chatGPT(models: [String]? = nil) -> Json {
        [
            "type": "codex", "configured": models != nil, "status": "ok", "loggedIn": models != nil, "models": models ?? [],
            "modelRoles": Dictionary(uniqueKeysWithValues: (models ?? []).map { ($0, ["agent"]) }),
            "runtime": ["source": "bundled", "command": "", "supported": true] as Json,
        ]
    }

    /// Its search runs on a private model, Acme AI is connected, and nothing answers questions yet.
    static func models(_ inference: Json = [:], _ more: Json = [:]) -> PortalFixture.Reply {
        let services: Json = [
            "allowRemoteInference": false, "backends": ["acme": acme], "assignments": ["embedder": search],
            "claudeCode": ["installed": true, "status": "unreachable", "loggedIn": false, "models": []] as Json,
        ]
        let whole: Json = [
            "catalog": [smallSearch, largeSearch, claude], "installed": [["id": "small-embed"]], "presets": presets,
            "capabilities": ["embedder", "agent", "transcriber"].map { capability($0) },
            "assignmentDisplays": ["embedder": display("local", "Private model", "small-embed")],
            "inference": services.merging(inference) { $1 },
        ]
        return json(whole.merging(more) { $1 })
    }

    static let search: Json = ["kind": "local", "available": true, "model": "small-embed"]
    static let agent: Json = ["kind": "http", "available": true, "backendKey": "acme", "model": "acme-large", "onHost": false]

    /// The same library with a model of Acme AI answering questions.
    static func answering(_ inference: Json = [:], _ more: Json = [:]) -> PortalFixture.Reply {
        models(
            ["allowRemoteInference": true, "assignments": ["embedder": search, "agent": agent], "codex": chatGPT()]
                .merging(inference) { $1 },
            ["assignmentDisplays": [
                "embedder": display("local", "Private model", "small-embed"), "agent": display("acme", "Acme AI", "acme-large"),
            ]].merging(more) { $1 }
        )
    }

    /// Answers are reviewed before another app gets them. `assignment` is the model chosen for that, if one is.
    static func reviewing(_ assignment: String?, _ resolved: Json = agent) -> PortalFixture.Reply {
        let working = resolved["kind"] as? String == "http"
        var displays: Json = ["embedder": display("local", "Private model", "small-embed")]
        if resolved["kind"] as? String != "disabled" { displays["agent"] = display("acme", "Acme AI", "acme-large") }
        if working { displays["privacy-reviewer"] = display("acme", "Acme AI", "acme-large") }
        var assignments: Json = ["embedder": search, "privacy-reviewer": resolved]
        if resolved["kind"] as? String != "disabled" { assignments["agent"] = agent }
        return answering(["assignments": assignments], [
            "assignmentDisplays": displays,
            "capabilities": ["embedder", "agent", "transcriber"].map { capability($0) }
                + [capability("privacy-reviewer", ["fallbackRole": "agent"])],
            "modelSettings": ["privacy-reviewer": ["assignment": assignment ?? NSNull(), "values": Json()] as Json],
        ])
    }

    // MARK: The rest of the page

    static func keys(claude configured: Bool = false) -> PortalFixture.Reply {
        json([
            "items": [[
                "fileKey": "claude-key", "providerType": "anthropic", "providerName": "Anthropic", "configured": configured,
                "spec": ["fields": [["name": "apiKey", "label": "API key", "pattern": "^sk-"]]],
            ] as Json],
            "pageInfo": ["hasMore": false, "limit": 50] as Json,
        ])
    }

    static let recent = json(["capability": "agent", "entries": [[
        "assignment": "acme/acme-small", "providerId": "acme", "providerLabel": "Acme AI", "modelName": "acme-small",
        "apply": ["type": "assign", "value": "acme/acme-small"],
    ] as Json]])

    static let nothingRecent = json(["capability": "agent", "entries": [Json]()])

    static func instructions(_ content: String, at time: Int = 5) -> PortalFixture.Reply {
        json(["exists": true, "content": content, "updatedAt": time])
    }

    /// What every page here reads, beside the models.
    static var usual: Answers {
        [
            "GET /admin/model-credentials": keys(), "GET /admin/models/recent/agent": recent,
            "GET /admin/models/recent/transcriber": nothingRecent, "GET /admin/models/recent/embedder": nothingRecent,
            "PATCH /admin/config": .json("{}"), verify: json(["supported": true]),
            "GET /admin/instructions": instructions("Keep answers short."),
        ]
    }
}
