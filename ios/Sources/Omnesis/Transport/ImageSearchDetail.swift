// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The small copies the gateway keeps of one source's pictures.
struct KeptPictureCopies: Decodable, Equatable, Identifiable {
    let sourceId: String
    let images: Int
    let bytes: Int64

    var id: String {
        sourceId
    }
}

/// `GET /admin/image-search`: how far image search has got, and what it works
/// on, by source.
struct ImageSearchDetail: Decodable, Equatable {
    /// Nil when the reply does not say.
    let status: ImageSearchStatus?
    /// The sources that have copies.
    let copies: [KeptPictureCopies]
    /// Whether the gateway lets this app delete the copies of any source. One
    /// that does not say so lets a phone delete only what it sent.
    let deletesCopies: Bool
    /// The sources with pictures from before small copies were kept. Nil from
    /// a gateway that does not list them.
    let olderPictures: [OlderPictures]?

    private enum CodingKeys: String, CodingKey { case state, sources, deletesCopies, olderPictures }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        status = values.contains(.state) ? try ImageSearchStatus(from: decoder) : nil
        copies = values.readableList(KeptPictureCopies.self, .sources).filter { $0.images > 0 }
        deletesCopies = (try? values.decodeIfPresent(Bool.self, forKey: .deletesCopies)) ?? false
        olderPictures = values.contains(.olderPictures) ? values.readableList(OlderPictures.self, .olderPictures) : nil
    }
}

extension AdminClient {
    /// GET `/admin/image-search`.
    func imageSearchDetail() async throws -> ImageSearchDetail {
        let (data, _) = try await dispatch(method: "GET", path: "/admin/image-search", body: nil)
        return try decodeOrThrow(ImageSearchDetail.self, from: data)
    }

    /// POST `/admin/image-search/reembed` — have the model read every small
    /// copy from the beginning.
    func readImagesAgain() async throws {
        _ = try await dispatch(method: "POST", path: "/admin/image-search/reembed", body: Data("{}".utf8))
    }

    /// DELETE `/admin/image-search/copies` — every small copy of the source,
    /// whichever device sent it. Only for a gateway that reports
    /// `deletesCopies`.
    func deletePictureCopies(sourceId: String) async throws {
        _ = try await dispatch(
            method: "DELETE", path: "/admin/image-search/copies?sourceId=\(percentEncode(sourceId))", body: nil
        )
    }
}

/// What the image search page says about its copies.
enum ImageSearchCopy {
    static var needs: String {
        String(localized: "It needs a server running a model that understands both pictures and words, such as Qwen3-VL-Embedding.")
    }

    static var steps: [String] {
        [
            String(localized: "Start one with vLLM, or get a key from Jina or Voyage."),
            String(localized: "Add its address or key here."),
            String(localized: "Choose the model."),
        ]
    }

    static let guide = URL(string: "https://omnesis.dev/docs/experimental#image-search")!

    static func readAgainMessage(paid: Bool) -> String {
        let message = String(localized: """
        The model reads every kept copy from the beginning. Until it finishes, searches may miss pictures by what they \
        show. Text search is unaffected.
        """)
        return paid ? message + "\n\n" + PictureCopy.paidPerPicture : message
    }

    static func size(_ copies: KeptPictureCopies) -> String {
        let bytes = ModelManagement.formatBytes(Int(clamping: copies.bytes))
        return copies.images == 1
            ? String(localized: "1 picture · \(bytes)")
            : String(localized: "\(copies.images.formatted()) pictures · \(bytes)")
    }

    /// What deleting costs, and who decides about new copies: the gateway, or
    /// the device that sends them.
    static func deleteMessage(sentByDevice: Bool, keepsDescriptions: Bool) -> String {
        let message = sentByDevice
            ? String(localized: """
            These pictures will no longer show in results or be found by what they show. Their text stays searchable. New \
            copies are controlled on the device that sends them: for phone photos, turn off “Find photos by what they \
            show” on the phone.
            """)
            : String(localized: """
            These pictures will no longer show in results or be found by what they show. Their text stays searchable. New \
            pictures still get copies while “Keep small image copies” is on. Getting deleted copies back needs a resync, \
            which may not recover all of them.
            """)
        return keepsDescriptions ? message + " " + PictureCopy.descriptionsStay : message
    }
}
