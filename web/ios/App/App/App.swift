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
                            QuickRecordPlugin.present(kind)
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
