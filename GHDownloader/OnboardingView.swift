import SafariServices
import SwiftUI

struct OnboardingView: View {
    private enum Status {
        case unknown, off, on
    }

    @Binding var showsPrivacy: Bool
    @State private var status = Status.unknown
    @State private var failedToOpen = false
    @Environment(\.openURL) private var openURL

    private let extensionID = Bundle.main.bundleIdentifier! + ".Extension"

    var body: some View {
        VStack(spacing: 24) {
            Image(nsImage: NSApp.applicationIconImage)
                .resizable()
                .frame(width: 128, height: 128)
                .accessibilityHidden(true)

            VStack(spacing: 8) {
                Text("Downloader for GitHub")
                    .font(.title.bold())
                Text(status == .on
                    ? "On in Safari. Open any folder on GitHub and click Download."
                    : "Tick Downloader for GitHub in Safari’s settings, then choose Always Allow on GitHub.")
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .multilineTextAlignment(.center)

            Button(action: act) {
                Text(status == .on ? "Open GitHub" : "Open Safari Settings")
                    .frame(width: 200)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.extraLarge)
            .keyboardShortcut(.defaultAction)

            Button("Privacy Policy") { showsPrivacy = true }
                .buttonStyle(.link)
                .font(.callout)
        }
        .padding(EdgeInsets(top: 20, leading: 40, bottom: 28, trailing: 40))
        .frame(width: 420)
        .opacity(status == .unknown ? 0 : 1)
        .sheet(isPresented: $showsPrivacy) { PrivacyPolicyView() }
        .alert("Safari did not open its settings", isPresented: $failedToOpen) {
            Button("OK") {}
        } message: {
            Text("In Safari, choose Safari › Settings › Extensions.")
        }
        .task {
            // Follows the switch while Safari's settings are open next to this window.
            var unanswered = 0
            while !Task.isCancelled {
                if let isOn = await isOn() {
                    status = isOn ? .on : .off
                } else {
                    // Safari takes a moment to notice a new install; don't call that "off" at once.
                    unanswered += 1
                    if unanswered > 3 { status = .off }
                }
                try? await Task.sleep(for: .seconds(status == .unknown ? 0.3 : 1))
            }
        }
    }

    private func isOn() async -> Bool? {
        try? await SFSafariExtensionManager.stateOfSafariExtension(withIdentifier: extensionID).isEnabled
    }

    private func act() {
        if status == .on {
            openURL(URL(string: "https://github.com")!)
            return
        }
        Task {
            do {
                try await SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionID)
            } catch {
                failedToOpen = true
            }
        }
    }
}
