// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if os(iOS)
import ImageIO
import SwiftUI
import Vision

struct ShareImageEditor: View {
    let part: SharePart
    let apply: (SharePart) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var left = 0.0
    @State private var top = 0.0
    @State private var right = 0.0
    @State private var bottom = 0.0
    @State private var turns = 0
    @State private var redact = false
    @State private var problem = false
    @State private var thumbnail: UIImage?

    var body: some View {
        NavigationStack {
            Form {
                if let thumbnail {
                    Image(uiImage: thumbnail)
                        .resizable()
                        .scaledToFit()
                        .frame(maxHeight: 280)
                        .frame(maxWidth: .infinity)
                }
                if problem {
                    Text(String(localized: "Couldn’t read this image. Try sharing a screenshot instead.")).foregroundStyle(.red)
                }
                Section {
                    Picker("Adjustment", selection: $redact) {
                        Text(String(localized: "Crop")).tag(false)
                        Text(String(localized: "Black out")).tag(true)
                    }
                    .pickerStyle(.segmented)
                } footer: {
                    Text(redact ? "Cover private details inside the selected area." : "Keep only the selected area.")
                }
                Section("Edges") {
                    edge("Top", $top, opposite: bottom)
                    edge("Bottom", $bottom, opposite: top)
                    edge("Left", $left, opposite: right)
                    edge("Right", $right, opposite: left)
                }
                Button("Rotate right", systemImage: "rotate.right") { turns = (turns + 1) % 4 }
                Button("Reset") {
                    redact = false
                    turns = 0
                    left = 0
                    top = 0
                    right = 0
                    bottom = 0
                }
            }
            .navigationTitle("Adjust image")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") {
                        do {
                            try apply(Self.cleaned(part, crop: crop, turns: turns, redact: redact))
                            dismiss()
                        } catch { problem = true }
                    }
                    .disabled(thumbnail == nil)
                }
            }
            .task(id: [left, top, right, bottom, Double(turns), redact ? 1 : 0]) {
                if let source = part.source {
                    thumbnail = Self.thumbnail(source, maxSize: 550, crop: crop, turns: turns, redact: redact)
                }
                problem = thumbnail == nil
            }
        }
    }

    private var crop: CGRect {
        CGRect(x: left, y: top, width: 1 - left - right, height: 1 - top - bottom)
    }

    private func edge(_ label: LocalizedStringKey, _ value: Binding<Double>, opposite: Double) -> some View {
        HStack {
            Text(label).font(.subheadline)
            Slider(value: value, in: 0 ... max(0.01, 0.95 - opposite), step: 0.01).accessibilityLabel(Text(label))
        }
    }

    nonisolated static func thumbnail(_ source: URL, maxSize: Int, crop: CGRect? = nil, turns: Int = 0, redact: Bool = false) -> UIImage? {
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxSize,
        ] as CFDictionary
        guard let image = CGImageSourceCreateWithURL(source as CFURL, nil),
              let pixels = CGImageSourceCreateThumbnailAtIndex(image, 0, options) else { return nil }
        let rect = crop?.applying(CGAffineTransform(scaleX: CGFloat(pixels.width), y: CGFloat(pixels.height)))
        guard let selected = (!redact ? rect : nil).map({ pixels.cropping(to: $0) }) ?? pixels else { return nil }
        if redact, let rect {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = true
            let image = UIImage(cgImage: pixels)
            let masked = UIGraphicsImageRenderer(size: image.size, format: format).image { context in
                image.draw(at: .zero)
                UIColor.black.setFill()
                context.fill(rect.integral)
            }
            guard let result = masked.cgImage else { return nil }
            return oriented(result, turns: turns)
        }
        return oriented(selected, turns: turns)
    }

    private nonisolated static func oriented(_ selected: CGImage, turns: Int) -> UIImage {
        let orientations: [UIImage.Orientation] = [.up, .right, .down, .left]
        return UIImage(cgImage: selected, scale: 1, orientation: orientations[turns])
    }

    nonisolated static func code(_ source: URL) -> String? {
        guard let image = thumbnail(source, maxSize: 1600)?.cgImage else { return nil }
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return request.results?.first?.payloadStringValue
    }

    /// A freshly rendered bitmap drops metadata, hidden thumbnails and all
    /// pixels outside the crop. Limit the decode before creating the bitmap.
    nonisolated static func cleaned(_ part: SharePart, crop: CGRect? = nil, turns: Int = 0, redact: Bool = false) throws -> SharePart {
        guard part.isImage, let source = part.source,
              let image = thumbnail(source, maxSize: redact ? 1800 : 2400, crop: crop, turns: turns, redact: redact)
        else { throw ShareError.unsupported }
        let target = source.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
        guard let jpeg = image.jpegData(compressionQuality: 0.9) else { throw ShareError.unsupported }
        try jpeg.write(to: target, options: .completeFileProtection)
        let name = (part.value as NSString).deletingPathExtension + ".jpg"
        return SharePart(
            kind: .file,
            value: name,
            source: target,
            mimeType: "image/jpeg",
            details: SharePreviewDetails(size: jpeg.count)
        )
    }
}
#endif
