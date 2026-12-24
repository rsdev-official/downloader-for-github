import SwiftUI

@main
struct GHDownloaderApp: App {
    @State private var showsPrivacy = false

    var body: some Scene {
        // A single Window, unlike a WindowGroup, also quits the app when it closes.
        Window("Downloader for GitHub", id: "main") {
            OnboardingView(showsPrivacy: $showsPrivacy)
        }
        .windowStyle(.hiddenTitleBar)
        .windowResizability(.contentSize)
        .commands {
            CommandGroup(replacing: .help) {
                Link("Contact Support", destination: URL(string: "mailto:support@reliably.software")!)
                Button("Privacy Policy") { showsPrivacy = true }
            }
        }
    }
}
