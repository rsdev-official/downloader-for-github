import SwiftUI

/// The same text as docs/privacy-policy.html; tests/unit/release.test.ts holds the two together.
struct PrivacyPolicyView: View {
    @Environment(\.dismiss) private var dismiss

    private let paragraphs = [
        "Downloader for GitHub collects nothing. It has no analytics, no accounts and no servers, and it stores nothing on your Mac.",
        "It runs only on github.com. When you download something, your browser asks GitHub for the list of files and for the files themselves, and saves them on your Mac.",
        "Files come from github.com, api.github.com, raw.githubusercontent.com and media.githubusercontent.com, all run by GitHub. For private repositories the request uses the GitHub sign-in already in your browser. The extension never reads or keeps your password, tokens or cookies.",
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Privacy Policy")
                .font(.title2.bold())
            ForEach(paragraphs, id: \.self) { paragraph in
                Text(paragraph)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button("Done") { dismiss() }
                .keyboardShortcut(.defaultAction)
                .controlSize(.large)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(24)
        .frame(width: 420)
    }
}
