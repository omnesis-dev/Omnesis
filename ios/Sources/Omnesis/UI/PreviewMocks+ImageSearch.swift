// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import Foundation
import UIKit

/// Invented photos, drawn in code, wherever a kept picture shows: search
/// results, a photo's page and the documents an answer cites.
@available(iOS 17.0, *)
extension PreviewMocks {
    /// The paired gateway has Image Understanding on.
    static var statusSnapshotImageUnderstanding: StatusSnapshot {
        var status = statusSnapshot
        status.lab = LabFlags(imageUnderstanding: true)
        return status
    }

    /// The same gateway at work on its pictures.
    static func statusSnapshot(imageSearch: ImageSearchStatus? = nil, imageCaptions: ImageCaptionsStatus? = nil) -> StatusSnapshot {
        var status = statusSnapshotImageUnderstanding
        status.imageSearch = imageSearch
        status.imageCaptions = imageCaptions
        return status
    }

    /// Every document of `statusSnapshot` is indexed.
    static let indexStatsComplete = IndexStats(
        enabled: true,
        state: "running",
        totalIndexed: statusSnapshot.documents.total,
        totalIndexErrors: 0,
        totalChunks: indexStats.totalChunks,
        watermark: indexStats.watermark,
        model: indexStats.model,
        bySource: indexStats.bySource
    )

    private static func photoPreview(_ id: String, _ width: Int, _ height: Int, _ capturedAt: String) -> DocumentPreview {
        DocumentPreview(url: "/documents/\(id)/preview", contentType: "image/jpeg", width: width, height: height, capturedAt: capturedAt)
    }

    static let bicyclePhotoPreview = photoPreview("photo-bicycle", 768, 576, "2026-06-20T10:41:00Z")
    static let lakePhotoPreview = photoPreview("photo-lake", 768, 512, "2026-08-09T17:32:00Z")
    static let cakePhotoPreview = photoPreview("photo-cake", 576, 768, "2026-04-11T15:05:00Z")

    /// The encoded picture of each photo above, by preview address.
    static let photoPreviewImageData: [String: Data] = [
        bicyclePhotoPreview.url: PreviewPhotoArt.bicycle.jpeg(size: bicyclePhotoPreview),
        lakePhotoPreview.url: PreviewPhotoArt.lake.jpeg(size: lakePhotoPreview),
        cakePhotoPreview.url: PreviewPhotoArt.cake.jpeg(size: cakePhotoPreview),
    ]

    /// Hits for "red bicycle": two found by what the picture shows, and an
    /// email found by its words.
    static let searchResultsMatchedByImage: [SearchResultItem] = [
        photoResult(
            id: "photo-bicycle",
            title: "Photo · Harbour Lane · 20 Jun 2026",
            text: "Place: Harbour Lane",
            preview: bicyclePhotoPreview,
            imageRank: 1
        ),
        SearchResultItem(
            documentId: "mail-bicycle",
            sourceId: sourceGmail.id,
            documentType: "email",
            title: "Your red bicycle is ready to collect",
            sourceUrl: nil,
            appUrl: nil,
            sourceCreatedAt: "2026-06-18T08:12:00Z",
            author: "Studio Northstar",
            chunkText: "The new chain is fitted and the brakes are adjusted. Collect it any day before six.",
            score: 0.79,
            refCount: nil,
            scoreBreakdown: nil
        ),
        photoResult(
            id: "photo-lake",
            title: "Photo · Lake Verrin · 9 Aug 2026",
            text: "Place: Lake Verrin",
            preview: lakePhotoPreview,
            imageRank: 4
        ),
    ]

    private static func photoResult(
        id: String, title: String, text: String, preview: DocumentPreview, imageRank: Int
    )
        -> SearchResultItem {
        SearchResultItem(
            documentId: id,
            sourceId: sourceLocalPhotos.id,
            documentType: "photo",
            title: title,
            sourceUrl: nil,
            appUrl: nil,
            sourceCreatedAt: preview.capturedAt,
            author: nil,
            chunkText: text,
            score: 0.86,
            refCount: nil,
            scoreBreakdown: SearchScoreBreakdown(
                bm25Rank: nil,
                vectorRank: nil,
                imageRank: imageRank,
                rrfScore: 0.016,
                rankBonus: nil,
                typeBoost: nil,
                relevanceBoost: nil,
                sourcePrior: nil,
                finalScore: 0.86
            ),
            preview: preview,
            imageMatch: true
        )
    }

    /// A photo's page, decoded from the wire shape.
    static let photoDocumentDetail: DocumentDetail = {
        let json = """
        {
          "id": "photo-cake",
          "provider_id": "photos",
          "source_id": "\(sourceLocalPhotos.id)",
          "external_id": "photo-cake",
          "title": "Photo · Riverside Estate · 11 Apr 2026",
          "content": "Happy birthday Jamie\\nPlace: Riverside Estate",
          "content_hash": "sha256:preview-photo",
          "metadata": "{\\"documentType\\":\\"photo\\"}",
          "source_created_at": "2026-04-11T15:05:00Z",
          "source_updated_at": "2026-04-11T15:05:00Z",
          "ingested_at": "2026-04-11T16:00:05Z",
          "updated_at": "2026-04-11T16:00:05Z",
          "preview": {
            "url": "\(cakePhotoPreview.url)",
            "contentType": "image/jpeg",
            "width": \(cakePhotoPreview.width),
            "height": \(cakePhotoPreview.height),
            "capturedAt": "\(cakePhotoPreview.capturedAt)"
          },
          "caption": {
            "text": "A birthday cake with four lit candles on a wooden table, seen from the side.",
            "model": "vision-chat-2",
            "createdAt": "2026-04-12T08:00:00Z"
          }
        }
        """
        do {
            return try JSONDecoder().decode(DocumentDetail.self, from: Data(json.utf8))
        } catch {
            preconditionFailure("The photo fixture does not decode: \(error)")
        }
    }()

    /// The documents cited by an answer about a bicycle: two photos and an email.
    static let citedPhotoAnnotations: AgentTrailAnnotations = {
        func ms(_ iso: String) -> Double {
            (ISO8601DateFormatter().date(from: iso)?.timeIntervalSince1970 ?? 0) * 1000
        }
        func cited(_ id: String, _ title: String, at: String, source: SourceRecord, note: String) -> AgentDocAnnotations {
            AgentDocAnnotations(
                ref: AgentDocRef(
                    documentId: id,
                    sourceType: source.type,
                    sourceId: source.id,
                    documentType: source.id == sourceGmail.id ? "email" : "photo",
                    title: title,
                    ts: ms(at)
                ),
                note: note,
                quotes: []
            )
        }
        return AgentTrailAnnotations(byDoc: [
            "photo-bicycle": cited(
                "photo-bicycle",
                "Photo · Harbour Lane · 20 Jun 2026",
                at: "2026-06-20T10:41:00Z",
                source: sourceLocalPhotos,
                note: "The red bicycle leaning on the yellow wall"
            ),
            "mail-bicycle": cited(
                "mail-bicycle",
                "Your red bicycle is ready to collect",
                at: "2026-06-18T08:12:00Z",
                source: sourceGmail,
                note: "Studio Northstar finished the repair two days earlier"
            ),
            "photo-lake": cited(
                "photo-lake",
                "Photo · Lake Verrin · 9 Aug 2026",
                at: "2026-08-09T17:32:00Z",
                source: sourceLocalPhotos,
                note: "Where you rode it in August"
            ),
        ])
    }()

    static let citedPhotoPreviews: [String: DocumentPreview] = [
        "photo-bicycle": bicyclePhotoPreview,
        "photo-lake": lakePhotoPreview,
    ]

    static let bicycleCaption = DocumentCaption(
        text: "A red bicycle leaning on a yellow wall in a narrow street, with a wicker basket on the handlebars.",
        model: "vision-chat-2",
        createdAt: "2026-06-21T09:00:00Z"
    )

    /// A description longer than a timeline entry shows at first.
    static let longCaption = DocumentCaption(
        text: """
        A red bicycle leaning on a yellow wall in a narrow street, with a wicker basket on the handlebars. A paper \
        label hangs from the saddle on a piece of string. Behind it a row of flower pots stands under a blue window \
        with its shutters open, and a grey cat sleeps on the sill. The cobblestones are wet and reflect the wall, \
        and at the far end of the street two people walk away under a green umbrella.
        """,
        model: "vision-chat-2",
        createdAt: "2026-06-21T09:00:00Z"
    )

    /// An answer that quotes the words in a photo which is also described.
    static let quotedPhotoAnnotations = AgentTrailAnnotations(byDoc: [
        "photo-bicycle": AgentDocAnnotations(
            ref: citedPhotoAnnotations.byDoc["photo-bicycle"]?.ref,
            note: nil,
            quotes: [AgentQuoteEntry(quote: "Repaired by\nStudio Northstar", note: nil, quoteAuthor: nil)]
        ),
    ])

    static let quotedPhotoPictures = DocumentPictures(
        previews: citedPhotoPreviews,
        captions: ["photo-bicycle": longCaption]
    )

    /// What the bulk lookup answers for the documents above: two pictures, one
    /// of them described.
    static let citedPhotoPictures = DocumentPictures(
        previews: citedPhotoPreviews,
        captions: ["photo-bicycle": bicycleCaption]
    )
}

/// Simple scenes with the light, depth and framing of a snapshot.
enum PreviewPhotoArt {
    case bicycle
    case lake
    case cake

    func jpeg(size preview: DocumentPreview) -> Data {
        let size = CGSize(width: preview.width, height: preview.height)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
            let canvas = Canvas(cg: context.cgContext, across: size.width, down: size.height)
            switch self {
            case .bicycle: canvas.bicycle()
            case .lake: canvas.lake()
            case .cake: canvas.cake()
            }
        }
        return image.jpegData(compressionQuality: 0.85) ?? Data()
    }

    /// Draws in fractions of the picture's width and height.
    private struct Canvas {
        let cg: CGContext
        let across: CGFloat
        let down: CGFloat

        func bicycle() {
            gradient(0xF2C14E, 0xE3A02F, from: 0, to: 0.74)
            gradient(0xA89F94, 0x7D756C, from: 0.74, to: 1)
            fill(0x3E7C8C, x: 0.68, y: 0.1, width: 0.2, height: 0.34)
            fill(0xF7F1E3, x: 0.775, y: 0.1, width: 0.01, height: 0.34)
            fill(0xF7F1E3, x: 0.68, y: 0.265, width: 0.2, height: 0.012)
            fill(0x8C5A2B, x: 0.66, y: 0.44, width: 0.24, height: 0.03)
            ellipse(0x5D564E, x: 0.13, y: 0.83, width: 0.66, height: 0.05)
            let back = CGPoint(x: 0.27, y: 0.68)
            let front = CGPoint(x: 0.64, y: 0.68)
            for wheel in [back, front] {
                ring(0x2B2B2E, center: wheel, radius: 0.13, line: 0.016)
                for spoke in 0 ..< 6 {
                    let angle = CGFloat(spoke) * .pi / 6
                    let dx = cos(angle) * 0.12
                    let dy = sin(angle) * 0.12 * across / down
                    line(0xB9B4AA, [CGPoint(x: wheel.x - dx, y: wheel.y - dy), CGPoint(x: wheel.x + dx, y: wheel.y + dy)], width: 0.002)
                }
            }
            let pedals = CGPoint(x: 0.42, y: 0.69)
            let seat = CGPoint(x: 0.37, y: 0.43)
            let head = CGPoint(x: 0.58, y: 0.44)
            line(0xC62828, [back, pedals, head, seat, back], width: 0.016)
            line(0xC62828, [seat, pedals], width: 0.016)
            line(0xC62828, [CGPoint(x: 0.565, y: 0.37), front], width: 0.016)
            line(0x2B2B2E, [CGPoint(x: 0.5, y: 0.35), CGPoint(x: 0.565, y: 0.37), CGPoint(x: 0.61, y: 0.34)], width: 0.012)
            line(0x2B2B2E, [seat, CGPoint(x: 0.36, y: 0.39)], width: 0.012)
            ellipse(0x3A2A20, x: 0.3, y: 0.365, width: 0.12, height: 0.035)
            ring(0x2B2B2E, center: pedals, radius: 0.028, line: 0.01)
        }

        func lake() {
            gradient(0x6FA8DC, 0xF9D9B0, from: 0, to: 0.56)
            ellipse(0xFFF3D6, x: 0.7, y: 0.18, width: 0.09, height: 0.135)
            polygon(0x7E8FA8, [(0, 0.56), (0.18, 0.24), (0.33, 0.44), (0.5, 0.16), (0.74, 0.46), (0.88, 0.32), (1, 0.5), (1, 0.56)])
            polygon(0xF4F6FA, [(0.5, 0.16), (0.44, 0.263), (0.49, 0.25), (0.53, 0.28), (0.57, 0.247)])
            polygon(0xF4F6FA, [(0.18, 0.24), (0.135, 0.32), (0.18, 0.31), (0.225, 0.3)])
            polygon(0x3F6B4F, [(0, 0.47), (0.2, 0.52), (0.45, 0.55), (0.75, 0.52), (1, 0.46), (1, 0.58), (0, 0.58)])
            gradient(0x9CC3DB, 0x2F6690, from: 0.57, to: 1)
            for (index, y) in [0.62, 0.68, 0.75, 0.83].enumerated() {
                fill(0xD9E8F0, x: 0.12 + CGFloat(index) * 0.17, y: y, width: 0.18, height: 0.006)
            }
            for (index, x) in [0.03, 0.09, 0.92].enumerated() {
                let top = 0.3 + CGFloat(index) * 0.05
                polygon(0x23462F, [(x, top), (x - 0.055, 0.72), (x + 0.055, 0.72)])
                fill(0x4A3220, x: x - 0.007, y: 0.72, width: 0.014, height: 0.06)
            }
            polygon(0xB4552D, [(0.42, 0.78), (0.68, 0.78), (0.64, 0.84), (0.46, 0.84)])
            line(0x5B3A22, [CGPoint(x: 0.5, y: 0.74), CGPoint(x: 0.6, y: 0.88)], width: 0.007)
        }

        func cake() {
            gradient(0x5B4636, 0x8A6A50, from: 0, to: 0.62)
            for (x, y) in [(0.12, 0.12), (0.34, 0.07), (0.62, 0.13), (0.86, 0.08), (0.78, 0.27), (0.16, 0.31)] {
                ellipse(0xF1C27A, x: x, y: y, width: 0.07, height: 0.0525, alpha: 0.55)
            }
            gradient(0xD9B48A, 0xB98B5E, from: 0.62, to: 1)
            ellipse(0x8F6A45, x: 0.1, y: 0.8, width: 0.8, height: 0.12)
            ellipse(0xF4F1EC, x: 0.1, y: 0.77, width: 0.8, height: 0.12)
            fill(0xF7D9DC, x: 0.2, y: 0.52, width: 0.6, height: 0.3)
            ellipse(0xF7D9DC, x: 0.2, y: 0.77, width: 0.6, height: 0.1)
            fill(0xB85C6E, x: 0.2, y: 0.66, width: 0.6, height: 0.03)
            ellipse(0xFFF7F3, x: 0.2, y: 0.47, width: 0.6, height: 0.1)
            for index in 0 ..< 7 {
                let x = 0.2 + CGFloat(index) * 0.086
                ellipse(0xFFF7F3, x: x, y: 0.51, width: 0.086, height: index.isMultiple(of: 2) ? 0.1 : 0.07)
            }
            for index in 0 ..< 5 {
                let x = 0.31 + CGFloat(index) * 0.09
                fill(index.isMultiple(of: 2) ? 0x4C8EBF : 0xE0A030, x: x, y: 0.37, width: 0.018, height: 0.13)
                ellipse(0xFFB338, x: x - 0.008, y: 0.315, width: 0.034, height: 0.055)
                ellipse(0xFFF1B8, x: x + 0.001, y: 0.338, width: 0.016, height: 0.028)
            }
            for x in [0.27, 0.45, 0.66] {
                ellipse(0xC9303E, x: x, y: 0.5, width: 0.05, height: 0.036)
            }
        }

        // MARK: - Shapes

        private func color(_ hex: Int, alpha: CGFloat = 1) -> UIColor {
            UIColor(
                red: CGFloat((hex >> 16) & 0xFF) / 255,
                green: CGFloat((hex >> 8) & 0xFF) / 255,
                blue: CGFloat(hex & 0xFF) / 255,
                alpha: alpha
            )
        }

        private func gradient(_ top: Int, _ bottom: Int, from: CGFloat, to: CGFloat) {
            let colors = [color(top).cgColor, color(bottom).cgColor] as CFArray
            guard let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1]) else { return }
            cg.saveGState()
            cg.clip(to: CGRect(x: 0, y: from * down, width: across, height: (to - from) * down))
            cg.drawLinearGradient(gradient, start: CGPoint(x: 0, y: from * down), end: CGPoint(x: 0, y: to * down), options: [])
            cg.restoreGState()
        }

        private func fill(_ hex: Int, x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat) {
            color(hex).setFill()
            cg.fill(CGRect(x: x * across, y: y * down, width: width * across, height: height * down))
        }

        private func ellipse(_ hex: Int, x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat, alpha: CGFloat = 1) {
            color(hex, alpha: alpha).setFill()
            cg.fillEllipse(in: CGRect(x: x * across, y: y * down, width: width * across, height: height * down))
        }

        private func polygon(_ hex: Int, _ points: [(CGFloat, CGFloat)]) {
            color(hex).setFill()
            cg.addLines(between: points.map { CGPoint(x: $0.0 * across, y: $0.1 * down) })
            cg.closePath()
            cg.fillPath()
        }

        private func line(_ hex: Int, _ points: [CGPoint], width: CGFloat) {
            cg.setStrokeColor(color(hex).cgColor)
            cg.setLineWidth(width * across)
            cg.setLineCap(.round)
            cg.setLineJoin(.round)
            cg.addLines(between: points.map { CGPoint(x: $0.x * across, y: $0.y * down) })
            cg.strokePath()
        }

        /// A circle whose radius is a fraction of the width.
        private func ring(_ hex: Int, center: CGPoint, radius: CGFloat, line: CGFloat) {
            cg.setStrokeColor(color(hex).cgColor)
            cg.setLineWidth(line * across)
            let side = radius * 2 * across
            cg.strokeEllipse(in: CGRect(x: (center.x - radius) * across, y: center.y * down - side / 2, width: side, height: side))
        }
    }
}
#endif
