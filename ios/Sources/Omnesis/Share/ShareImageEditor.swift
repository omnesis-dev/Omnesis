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
    @State private var left = 0.25
    @State private var top = 0.25
    @State private var right = 0.25
    @State private var bottom = 0.25
    @State private var turns = 0
    @State private var redact: Bool
    @State private var problem = false
    @State private var thumbnail: UIImage?

    init(part: SharePart, redact: Bool = false, apply: @escaping (SharePart) -> Void) {
        self.part = part
        self.apply = apply
        _redact = State(initialValue: redact)
    }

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
                    Button("Rotate right", systemImage: "rotate.right") { turns = (turns + 1) % 4 }
                    Toggle("Black out an area", isOn: $redact)
                }
                if redact {
                    Section("Blackout edges") {
                        edge("Top", $top, opposite: bottom)
                        edge("Bottom", $bottom, opposite: top)
                        edge("Left", $left, opposite: right)
                        edge("Right", $right, opposite: left)
                    }
                }
                Button("Reset") {
                    redact = false
                    turns = 0
                    left = 0.25
                    top = 0.25
                    right = 0.25
                    bottom = 0.25
                }
                .disabled(!redact && turns == 0)
            }
            .navigationTitle("Adjust image")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Apply") {
                        do {
                            try apply(Self.cleaned(part, mask: mask, turns: turns))
                            dismiss()
                        } catch { problem = true }
                    }
                    .disabled(thumbnail == nil)
                }
            }
            .task(id: [left, top, right, bottom, Double(turns), redact ? 1 : 0]) {
                if let source = part.source {
                    thumbnail = Self.thumbnail(source, maxSize: 550, mask: mask, turns: turns)
                }
                problem = thumbnail == nil
            }
        }
    }

    private var mask: CGRect? {
        guard redact else { return nil }
        return CGRect(x: left, y: top, width: 1 - left - right, height: 1 - top - bottom)
    }

    private func edge(_ label: LocalizedStringKey, _ value: Binding<Double>, opposite: Double) -> some View {
        HStack {
            Text(label).font(.subheadline)
            Slider(value: value, in: 0 ... max(0.01, 0.95 - opposite), step: 0.01).accessibilityLabel(Text(label))
        }
    }

    nonisolated static func thumbnail(_ source: URL, maxSize: Int, mask: CGRect? = nil, turns: Int = 0) -> UIImage? {
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxSize,
        ] as CFDictionary
        guard let image = CGImageSourceCreateWithURL(source as CFURL, nil),
              let pixels = CGImageSourceCreateThumbnailAtIndex(image, 0, options) else { return nil }
        let orientations: [UIImage.Orientation] = [.up, .right, .down, .left]
        let frame = UIImage(cgImage: pixels, scale: 1, orientation: orientations[turns])
        guard let mask else { return frame }

        // Draw the rotated frame first so Top always controls the visible top edge.
        let rect = mask.applying(CGAffineTransform(scaleX: frame.size.width, y: frame.size.height))
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: frame.size, format: format).image { context in
            frame.draw(at: .zero)
            UIColor.black.setFill()
            context.fill(rect.integral)
        }
    }

    nonisolated static func code(_ source: URL) -> String? {
        guard let image = thumbnail(source, maxSize: 1600)?.cgImage else { return nil }
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        try? VNImageRequestHandler(cgImage: image).perform([request])
        return request.results?.first?.payloadStringValue
    }

    /// Re-encode the full frame without source metadata or embedded thumbnails.
    /// Redacted pixels are overwritten before encoding.
    nonisolated static func cleaned(_ part: SharePart, mask: CGRect? = nil, turns: Int = 0) throws -> SharePart {
        guard part.isImage, let source = part.source,
              let image = thumbnail(source, maxSize: mask == nil ? 2400 : 1800, mask: mask, turns: turns)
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
