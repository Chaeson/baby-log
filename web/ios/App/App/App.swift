import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .onOpenURL { url in
                    if url.scheme == "link.chaeson.babylog", url.host == "quick" {
                        let kind = url.lastPathComponent
                        if kind == "choose" || RecordKind(rawValue: kind) != nil {
                            // A widget set up for one child names that child; BabyLog still checks it against the signed-in family.
                            let childId = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                                .queryItems?.first { $0.name == "child" }?.value
                            QuickRecordPlugin.present(kind, childId: childId)
                        }
                        return
                    }
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
