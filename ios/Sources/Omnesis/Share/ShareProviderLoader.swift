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
            if providers.isEmpty, let content {
                result.parts += try SharePart.fromText(content)
            }
            for provider in providers {
                try Task.checkCancellation()
                guard result.parts.count < ShareCapture.maxItems else { throw ShareError.tooLarge }
                do {
                    let items = try await parts(provider, title: input.attributedTitle?.string ?? content, budget: budget)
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
        if !types.contains(.fileURL), !types.contains(.vCard), provider.canLoadObject(ofClass: NSString.self),
           let text = try? await Self.string(provider) {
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
                      let type = UTType(filenameExtension: url.pathExtension),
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

    private static func string(_ provider: NSItemProvider) async throws -> String {
        try await withCheckedThrowingContinuation { continuation in
            provider.loadObject(ofClass: NSString.self) { object, _ in
                guard let text = object as? String else { return continuation.resume(throwing: ShareError.unsupported) }
                continuation.resume(returning: text)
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

    static func mime(for type: UTType) -> String? {
        if type.conforms(to: .vCard) { return "text/vcard" }
        if type.conforms(to: .sourceCode) { return "text/plain" }
        guard let raw = type.preferredMIMEType?.lowercased(), SharePart.validMIME(raw) else { return nil }
        if ["image/", "audio/", "video/"].contains(where: raw.hasPrefix) { return raw }
        let allowed: Set = [
            "application/pdf", "text/rtf", "application/rtf", "text/calendar", "text/plain", "text/html",
            "text/csv", "text/markdown", "application/json", "message/rfc822",
            "application/vnd.apple.pkpass", "application/vnd.apple.pkpasses",
            "application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            "application/vnd.oasis.opendocument.text", "application/vnd.oasis.opendocument.spreadsheet",
            "application/vnd.oasis.opendocument.presentation",
        ]
        return allowed.contains(raw) ? raw : nil
    }

    static func size(_ url: URL, budget: Int) throws -> Int {
        let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
        guard values.isRegularFile == true, values.isSymbolicLink != true,
              let count = values.fileSize, count > 0 else { throw ShareError.unsupported }
        guard count <= budget else { throw ShareError.tooLarge }
        return count
    }

    static func stage(_ url: URL, suggested: String?, type: UTType, to destination: URL, budget: Int) throws -> SharePart {
        guard let mime = mime(for: type) else { throw ShareError.unsupported }
        _ = try size(url, budget: budget)
        try FileManager.default.copyItem(at: url, to: destination)
        _ = try size(destination, budget: budget)
        var name = suggested ?? url.lastPathComponent
        if (name as NSString).pathExtension.isEmpty, let suffix = type.preferredFilenameExtension { name += "." + suffix }
        return SharePart(kind: .file, value: SharePart.filename(name), source: destination, mimeType: mime)
    }
}
