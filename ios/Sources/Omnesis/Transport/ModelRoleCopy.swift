// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What each kind of work a model does is called and is for, in the phone's
/// language. The gateway describes its roles in English only (`CAPABILITY_METADATA`
/// in `packages/core/src/models/capabilities.ts`), so its words serve the roles
/// this build does not know.
extension CapabilityMeta {
    var localizedTitle: String {
        Self.title(ofRole: role) ?? title
    }

    var localizedDescription: String {
        Self.description(ofRole: role) ?? description
    }

    static func title(ofRole role: String) -> String? {
        switch role {
        case "embedder": String(localized: "Embedder")
        case "image-embedder": String(localized: "Image search")
        case imageDescriptionsRole: PictureCopy.descriptionsTitle
        case "agent": String(localized: "Agent")
        case "privacy-reviewer": String(localized: "Privacy reviewer")
        case "transcriber": String(localized: "Transcriber")
        case "ocr": String(localized: "OCR")
        case "background-agent": String(localized: "Brain agent")
        case "watch-compiler": String(localized: "Watch compiler")
        case "watch-judge": String(localized: "Watch judge")
        case "entailment-verifier": String(localized: "Entailment verifier")
        case "speech-to-speech": String(localized: "Speech to speech")
        case "decision": String(localized: "Decision model")
        default: nil
        }
    }

    /// The roles with a page of their own that introduces them.
    private static func description(ofRole role: String) -> String? {
        switch role {
        case "embedder":
            String(localized: """
            Turns your documents into vectors so search can find things by meaning, not just exact words.
            """)
        case "image-embedder":
            String(localized: """
            Finds photos and picture attachments by what they show. Reads the small copies your gateway keeps, with a \
            model that understands both pictures and words. Text search works the same with or without it.
            """)
        case imageDescriptionsRole:
            String(localized: """
            Writes a short description of each photo and picture attachment, so text search and the assistant can use \
            what it shows. Reads the small copies your gateway keeps, with a chat model that understands pictures.
            """)
        case "agent":
            String(localized: """
            The model for chats and Tell Omnesis notes from the portal and companion apps. Also powers every step of \
            Deep Research — the planner, the parallel readers, and the final cited report.
            """)
        case "privacy-reviewer":
            String(localized: """
            Checks answers against your privacy policy without using tools before sharing them with external agents. \
            Uses the Agent model unless you choose a different model here.
            """)
        case "transcriber":
            String(localized: "Converts voice notes and audio into searchable text as sources sync.")
        case "ocr":
            String(localized: "Reads text out of images and scanned PDFs so they become searchable.")
        default: experimentalDescription(ofRole: role)
        }
    }

    private static func experimentalDescription(ofRole role: String) -> String? {
        switch role {
        case "background-agent":
            String(localized: """
            Uses the Agent model for background work unless you choose another model here. Turn on Brain in Omnesis Lab \
            to enable task suggestions, memory maintenance and model-based people judgements.
            """)
        case "watch-compiler":
            String(localized: """
            Turns requests into Watches using read tools over your corpus. Uses the Agent model unless you choose \
            another model here.
            """)
        case "watch-judge":
            String(localized: """
            Evaluates evidence when Watches is on in Omnesis Lab. Uses the Agent model by default. Choose a different \
            model here if Agent uses Replay or a Responses-only HTTP backend.
            """)
        case "entailment-verifier":
            String(localized: """
            Checks whether quoted evidence supports a memory claim. Uses the Agent model unless you choose another model \
            here. A small, fast chat model can handle this check.
            """)
        default: nil
        }
    }
}
