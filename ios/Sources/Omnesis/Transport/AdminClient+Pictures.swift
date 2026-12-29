// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// Describing the pictures the gateway keeps, and fetching the ones from before
// it kept any.

extension AdminClient {
    /// GET `/admin/image-captions`.
    public func imageCaptions() async throws -> ImageCaptionsStatus {
        let (data, _) = try await dispatch(method: "GET", path: "/admin/image-captions", body: nil)
        return try decodeOrThrow(ImageCaptionsStatus.self, from: data)
    }

    /// POST `/admin/image-captions/redescribe` — write every description again
    /// with the model in use.
    @discardableResult
    public func describeImagesAgain() async throws -> ImageCaptionsStatus {
        let (data, _) = try await dispatch(method: "POST", path: "/admin/image-captions/redescribe", body: Data("{}".utf8))
        return try decodeOrThrow(ImageCaptionsStatus.self, from: data)
    }

    /// POST `/admin/image-captions/redescribe?only=failed` — retry the pictures
    /// the model failed on. Only for a gateway that reports `retriesFailed`:
    /// another ignores the query and describes every picture again.
    @discardableResult
    public func retryFailedImages() async throws -> ImageCaptionsStatus {
        let (data, _) = try await dispatch(method: "POST", path: "/admin/image-captions/redescribe?only=failed", body: nil)
        return try decodeOrThrow(ImageCaptionsStatus.self, from: data)
    }

    /// Whether the model in use also describes the pictures kept before it.
    public func setDescribeExistingImages(_ describe: Bool) async throws {
        let body = ["inference": ["imageCaptions": ["describeExisting": describe]]]
        _ = try await dispatch(method: "PATCH", path: "/admin/config", body: encoder.encode(body))
    }

    /// Have `model` describe the pictures, with or without the ones already
    /// kept. One change, so a model the gateway refuses changes neither.
    public func assignDescriber(_ model: String, describeExisting: Bool) async throws {
        let body = ["inference": DescriberChoice(
            assignments: [CapabilityMeta.imageDescriptionsRole: model],
            imageCaptions: ["describeExisting": describeExisting]
        )]
        _ = try await dispatch(method: "PATCH", path: "/admin/config", body: encoder.encode(body))
    }

    /// The sources with pictures from before small copies were kept, from
    /// GET `/admin/image-search`. Nil from a gateway that predates the list.
    public func olderPictures() async throws -> [OlderPictures]? {
        let (data, _) = try await dispatch(method: "GET", path: "/admin/image-search", body: nil)
        return try decodeOrThrow(OlderPicturesReply.self, from: data).sources
    }

    /// POST `/admin/sources/:id/resync` for one kind of content, always in
    /// place. A gateway that does not list the content would drop the field
    /// and read everything, and one that predates modes would delete first, so
    /// the source is read again and nothing is sent unless it offers both.
    @discardableResult
    public func resyncSource(
        sourceId: String,
        content: ResyncContent,
        deviceId: String? = nil
    ) async throws
        -> SourceResyncOutcome {
        let source = try await listSources(fresh: true).first { $0.id == sourceId }
        guard let source,
              source.resyncModes?.contains(SourceResyncMode.inPlace.rawValue) == true,
              source.resyncContents.contains(where: { $0.content == content }) else { throw SourceResyncError.notOffered }
        try Task.checkCancellation()
        struct Body: Encodable {
            let mode: String
            let content: String
            let deviceId: String?
        }
        let (data, _) = try await dispatch(
            method: "POST",
            path: "/admin/sources/\(percentEncode(sourceId))/resync",
            body: encoder.encode(Body(mode: SourceResyncMode.inPlace.rawValue, content: content.rawValue, deviceId: deviceId))
        )
        return (try? decodeOrThrow(SourceResyncOutcome.self, from: data))
            ?? SourceResyncOutcome(mode: SourceResyncMode.inPlace.rawValue, content: content.rawValue)
    }

    /// POST `/admin/sources/:id/content-passes/:content/cancel` — stop fetching;
    /// what already arrived stays.
    public func stopContentPass(sourceId: String, content: ResyncContent) async throws {
        _ = try await dispatch(
            method: "POST",
            path: "/admin/sources/\(percentEncode(sourceId))/content-passes/\(content.rawValue)/cancel",
            body: Data("{}".utf8)
        )
    }
}

private struct DescriberChoice: Encodable {
    let assignments: [String: String]
    let imageCaptions: [String: Bool]
}

private struct OlderPicturesReply: Decodable {
    let sources: [OlderPictures]?

    private enum CodingKeys: String, CodingKey { case olderPictures }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        sources = values.contains(.olderPictures)
            ? values.readableList(OlderPictures.self, .olderPictures)
            : nil
    }
}
