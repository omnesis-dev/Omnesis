// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import UIKit

/// A separate simulator app with no Keychain group, no gateway access and no
/// dependency on Omnesis. The system owns both the picker and extension launch.
@main
final class ShareSender: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?
    )
        -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        let screen = UIViewController()
        screen.view.backgroundColor = .systemBackground
        let controls = UIStackView()
        controls.axis = .vertical
        controls.spacing = 20
        guard let url = URL(string: "https://example.invalid/simulator-share") else { return false }
        let samples: [(String, Any)] = [
            ("Share sample link", url),
            ("Share sample text", url.absoluteString),
            ("Share sample PDF", Self.document()),
            ("Share sample image", Self.image()),
        ]
        for (label, item) in samples {
            let button = UIButton(type: .system)
            button.setTitle(label, for: .normal)
            button.addAction(UIAction { [weak screen] _ in
                let picker = UIActivityViewController(activityItems: [item], applicationActivities: nil)
                screen?.present(picker, animated: true)
            }, for: .touchUpInside)
            controls.addArrangedSubview(button)
        }
        controls.translatesAutoresizingMaskIntoConstraints = false
        screen.view.addSubview(controls)
        NSLayoutConstraint.activate([
            controls.centerXAnchor.constraint(equalTo: screen.view.centerXAnchor),
            controls.centerYAnchor.constraint(equalTo: screen.view.centerYAnchor),
        ])
        window.rootViewController = screen
        window.makeKeyAndVisible()
        self.window = window
        return true
    }

    private static func document() -> URL {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("Exercises.pdf")
        let renderer = UIGraphicsPDFRenderer(bounds: CGRect(x: 0, y: 0, width: 600, height: 500))
        do {
            try renderer.writePDF(to: file) { page in
                page.beginPage()
                let instructions = "Ultramarinepalette workshop. Mix the blue and green samples, then write down the proportions for each."
                (instructions as NSString).draw(at: CGPoint(x: 25, y: 25), withAttributes: [.font: UIFont.systemFont(ofSize: 11)])
            }
        } catch {
            preconditionFailure("Could not create the PDF fixture")
        }
        return file
    }

    private static func image() -> URL {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("Diagram.png")
        let image = UIGraphicsImageRenderer(size: CGSize(width: 200, height: 120)).image { context in
            UIColor.blue.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 200, height: 120))
            ("Blue sample" as NSString).draw(at: CGPoint(x: 25, y: 25), withAttributes: [.foregroundColor: UIColor.white])
        }
        guard let data = image.pngData(), FileManager.default.createFile(atPath: file.path, contents: data) else {
            preconditionFailure("Could not create the image fixture")
        }
        return file
    }
}
