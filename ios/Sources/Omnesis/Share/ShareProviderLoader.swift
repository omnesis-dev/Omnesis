// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import UniformTypeIdentifiers

/// One representation per provider. An image with a JPEG and a PNG form
/// should be one attachment. Never treat an arbitrary file URL in shared
/// text as permission to read from the containing app's filesystem.
struct ShareProviderLoader {
    struct Selection {
        var parts: [SharePart] = []
        var skipped = 0
    }

    let folder: URL

    func read(_ inputs: [NSExtensionItem]) async throws -> Selection {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var result = Selection()
        var budget = ShareCapture.maxBytes
        for input in inputs {
            let providers = input.attachments ?? []
            let content = input.attributedContentText?.string
            let first = result.parts.count
            for provider in providers {
                try Task.checkCancellation()
                guard result.parts.count < ShareCapture.maxItems else { throw ShareError.tooLarge }
                do {
                    let items = try await parts(provider, title: input.attributedTitle?.string, budget: budget)
                    for item in items {
                        if item.kind == .url, result.parts.contains(where: { $0.kind == .url && $0.value == item.value }) { continue }
                        if let url = item.source { budget -= try Self.size(url, budget: budget) }
                        result.parts.append(item)
                    }
                } catch ShareError.tooLarge {
                    throw ShareError.tooLarge
                } catch {
                    result.skipped += 1
                }
            }
            if let content, !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               !result.parts[first...].contains(where: { $0.value == content || $0.title == content }) {
                let parts = try SharePart.fromText(content)
                result.parts += parts.filter { part in
                    !result.parts.contains(where: { $0.value == part.value })
                }
            }
            guard result.parts.count <= ShareCapture.maxItems else { throw ShareError.tooLarge }
        }
        guard !result.parts.isEmpty else { throw ShareError.unsupported }
        return result
    }

    private func parts(_ provider: NSItemProvider, title: String?, budget: Int) async throws -> [SharePart] {
        let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
        if !types.contains(.fileURL), provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
           let link = try? await Self.link(provider), SharePart.webLink(link) != nil {
            return [SharePart(kind: .url, value: link, title: title ?? provider.suggestedName)]
        }
        guard !types.contains(where: ShareFilePolicy.blocked),
              !ShareFilePolicy.blockedName(provider.suggestedName ?? "") else { throw ShareError.unsupported }
        if !types.contains(.fileURL),
           let type = types.first(where: { $0.conforms(to: .plainText) || $0 == .text }),
           let text = try? await Self.string(provider, type: type) {
            return try SharePart.fromText(text, title: title)
        }
        let destination = folder.appendingPathComponent(UUID().uuidString)
        if let type = types.first(where: { !$0.conforms(to: .url) && Self.mime(for: $0) != nil }) {
            let suggested = provider.suggestedName
            let part: SharePart = try await withCheckedThrowingContinuation { continuation in
                provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                    guard let url else {
                        continuation.resume(throwing: error ?? ShareError.unavailable)
                        return
                    }
                    // The representation expires as soon as this callback returns.
                    continuation.resume(with: Result {
                        try Self.stage(url, suggested: suggested, type: type, to: destination, budget: budget)
                    })
                }
            }
            if part.mimeType == "text/vcard" { return try ShareContactField.read(destination) }
            return [part]
        }
        guard types.contains(.fileURL) else { throw ShareError.unsupported }
        let file: SharePart = try await withCheckedThrowingContinuation { continuation in
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { object, _ in
                guard let url = object as? URL, url.isFileURL,
                      let type = Self.fileType(url.pathExtension),
                      url.startAccessingSecurityScopedResource() else {
                    continuation.resume(throwing: ShareError.unsupported)
                    return
                }
                defer { url.stopAccessingSecurityScopedResource() }
                continuation.resume(with: Result {
                    try Self.stage(url, suggested: nil, type: type, to: destination, budget: budget)
                })
            }
        }
        if file.mimeType == "text/vcard" { return try ShareContactField.read(destination) }
        return [file]
    }

    private static func string(_ provider: NSItemProvider, type: UTType) async throws -> String {
        // UIKit sends strings across the extension boundary as public.plain-text.
        // That representation can be readable even without an NSString bridge.
        if provider.canLoadObject(ofClass: NSString.self) {
            let value: String? = await withCheckedContinuation { continuation in
                provider.loadObject(ofClass: NSString.self) { object, _ in
                    continuation.resume(returning: object as? String)
                }
            }
            if let value { return value }
        }
        return try await withCheckedThrowingContinuation { continuation in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, _ in
                if let text = item as? String {
                    continuation.resume(returning: text)
                } else if let text = item as? NSAttributedString {
                    continuation.resume(returning: text.string)
                } else if let bytes = item as? Data, bytes.count <= 65536 * 4,
                          let text = String(data: bytes, encoding: .utf8), !text.utf8.contains(0) {
                    continuation.resume(returning: text)
                } else {
                    continuation.resume(throwing: ShareError.unsupported)
                }
            }
        }
    }

    private static func link(_ provider: NSItemProvider) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadObject(ofClass: NSURL.self) { object, _ in
                guard let url = object as? URL else { return continuation.resume(throwing: ShareError.unsupported) }
                continuation.resume(returning: url.absoluteString)
            }
        }
    }

    private static func fileType(_ suffix: String) -> UTType? {
        if suffix.lowercased() == "ts" { return .plainText }
        return UTType(filenameExtension: suffix)
    }

    static func mime(for type: UTType) -> String? {
        guard !ShareFilePolicy.blocked(type) else { return nil }
        if type.conforms(to: .vCard) { return "text/vcard" }
        if type.conforms(to: .sourceCode) { return "text/plain" }
        let aliases = [
            "audio/mp3": "audio/mpeg", "audio/x-aac": "audio/aac", "application/ogg": "audio/ogg",
            "application/x-pdf": "application/pdf", "application/vcard": "text/vcard",
            "application/ics": "text/calendar", "application/csv": "text/csv",
            "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/x-flac": "audio/flac",
            "application/x-msexcel": "application/vnd.ms-excel", "audio/m4a": "audio/x-m4a",
            "text/x-vcard": "text/vcard", "text/x-markdown": "text/markdown",
        ]
        if let raw = type.preferredMIMEType?.lowercased() {
            let canonical = aliases[raw] ?? raw
            if ShareFilePolicy.accepted.contains(canonical) { return canonical }
        }
        if type.conforms(to: .plainText) { return "text/plain" }
        guard let suffix = type.preferredFilenameExtension else { return nil }
        return [
            "eml": "message/rfc822", "ics": "text/calendar", "md": "text/markdown",
            "pkpass": "application/vnd.apple.pkpass", "pkpasses": "application/vnd.apple.pkpasses",
            "flac": "audio/flac", "opus": "audio/opus", "ogg": "audio/ogg", "m4a": "audio/x-m4a",
        ][suffix]
    }

    static func size(_ url: URL, budget: Int) throws -> Int {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              let count = values.fileSize, count > 0 else { throw ShareError.unsupported }
        guard count <= budget else { throw ShareError.tooLarge }
        return count
    }

    static func stage(_ url: URL, suggested: String?, type: UTType, to destination: URL, budget: Int) throws -> SharePart {
        guard let mime = mime(for: type), !ShareFilePolicy.blockedName(url.lastPathComponent),
              !ShareFilePolicy.blockedName(suggested ?? "") else { throw ShareError.unsupported }
        _ = try size(url, budget: budget)
        try FileManager.default.copyItem(at: url, to: destination)
        let size = try Self.size(destination, budget: budget)
        var name = suggested ?? url.lastPathComponent
        if (name as NSString).pathExtension.isEmpty, let suffix = type.preferredFilenameExtension { name += "." + suffix }
        try ShareFilePolicy.validate(destination, mime: mime, name: name)
        return SharePart(
            kind: .file,
            value: SharePart.filename(name),
            source: destination,
            mimeType: mime,
            details: SharePreviewDetails.read(destination, mime: mime, size: size)
        )
    }
}
