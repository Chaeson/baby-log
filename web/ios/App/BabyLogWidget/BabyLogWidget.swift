import AppIntents
import SwiftUI
import WidgetKit

// The app writes these values in QuickRecord.swift (WidgetShare); keep both in step.
private enum WidgetShare {
    static let group = "group.link.chaeson.babylog"
    static let childrenKey = "quickRecord.children"
}
private let widgetKind = "BabyLogQuickRecord"

private struct Child: Equatable {
    let id: String
    let name: String

    /// Names and IDs the signed-in app shared. Empty once the family signs out or disconnects.
    static func shared() -> [Child] {
        let saved = UserDefaults(suiteName: WidgetShare.group)?.array(forKey: WidgetShare.childrenKey) as? [[String: String]] ?? []
        return saved.compactMap { item in
            guard let id = item["id"], let name = item["name"] else { return nil }
            return Child(id: id, name: name)
        }
    }
}

private struct Entry: TimelineEntry {
    let date = Date()
    /// The child this widget was set up for; nil lets BabyLog ask.
    var child: Child?
}

private struct QuickView: View {
    @Environment(\.widgetFamily) var family
    let child: Child?
    private let tint = Color(red: 0.20, green: 0.55, blue: 0.46)

    private func destination(_ key: String) -> URL {
        var link = URLComponents()
        link.scheme = "link.chaeson.babylog"
        link.host = "quick"
        link.path = "/" + key
        if let child { link.queryItems = [URLQueryItem(name: "child", value: child.id)] }
        return link.url!
    }

    func tile(_ key: String, _ title: String, _ symbol: String, _ color: Color) -> some View {
        Link(destination: destination(key)) {
            VStack(spacing: 6) {
                Image(systemName: symbol).font(.title2).foregroundStyle(color)
                Text(title).font(.subheadline.bold()).lineLimit(1).minimumScaleFactor(0.75)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(color.opacity(0.13), in: RoundedRectangle(cornerRadius: 15))
        }.accessibilityLabel((child.map { $0.name + " " } ?? "") + title + " 기록 열기")
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 9) {
            Label(child?.name ?? "BabyLog", systemImage: "heart.fill")
                .font(.headline).foregroundStyle(tint).lineLimit(1).minimumScaleFactor(0.75)
            if family == .systemMedium {
                HStack(spacing: 6) {
                    tile("feeding", "분유", "drop.fill", tint)
                    tile("pee", "소변", "drop", .blue)
                    tile("poop", "대변", "leaf.fill", .orange)
                    tile("sleep", "수면", "moon.stars.fill", .indigo)
                }
            } else {
                Spacer(minLength: 0)
                Image(systemName: "plus.circle.fill").font(.largeTitle).foregroundStyle(tint)
                Text("빠른 기록").font(.headline)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .widgetURL(destination("choose"))
    }

    var body: some View {
        if #available(iOS 17, *) {
            content.containerBackground(.background, for: .widget)
        } else {
            content.padding()
        }
    }
}

// MARK: - iOS 17 and later: each widget can be set up for one child

@available(iOS 17.0, *)
struct ChildEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "아이"
    static var defaultQuery = ChildQuery()
    let id: String
    let name: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }

    /// Lets a widget that was set up for one child go back to asking in BabyLog. Real IDs are UUIDs.
    static let everyone = ChildEntity(id: "all", name: "모든 아이 (앱에서 선택)")
}

@available(iOS 17.0, *)
struct ChildQuery: EntityQuery {
    // A child the app no longer shares (after sign-out) resolves to nothing, so the widget stops showing the name.
    func entities(for identifiers: [String]) async throws -> [ChildEntity] {
        try await suggestedEntities().filter { identifiers.contains($0.id) }
    }
    func suggestedEntities() async throws -> [ChildEntity] {
        [ChildEntity.everyone] + Child.shared().map { ChildEntity(id: $0.id, name: $0.name) }
    }
}

@available(iOS 17.0, *)
struct QuickRecordWidgetIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "빠른 기록 위젯"
    static var description = IntentDescription("이 위젯으로 기록할 아이를 고릅니다. 고르지 않으면 BabyLog에서 아이를 선택합니다.")
    @Parameter(title: "아이") var child: ChildEntity?
}

@available(iOS 17.0, *)
private struct ChildProvider: AppIntentTimelineProvider {
    private func entry(_ configuration: QuickRecordWidgetIntent) -> Entry {
        guard let child = configuration.child, child.id != ChildEntity.everyone.id else { return Entry() }
        return Entry(child: Child(id: child.id, name: child.name))
    }
    func placeholder(in context: Context) -> Entry { Entry() }
    func snapshot(for configuration: QuickRecordWidgetIntent, in context: Context) async -> Entry { entry(configuration) }
    func timeline(for configuration: QuickRecordWidgetIntent, in context: Context) async -> Timeline<Entry> {
        // The app reloads the widget whenever the shared children change.
        Timeline(entries: [entry(configuration)], policy: .never)
    }
}

@available(iOS 17.0, *)
struct ChildQuickRecordWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: widgetKind, intent: QuickRecordWidgetIntent.self, provider: ChildProvider()) { entry in
            QuickView(child: entry.child)
        }
        .configurationDisplayName("빠른 기록")
        .description("분유, 소변, 대변, 수면 기록을 바로 열어요. 위젯 편집에서 기록할 아이를 정할 수 있어요.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

// MARK: - iOS 16: one widget for every child

private struct StaticProvider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry() }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry()], policy: .never))
    }
}

struct QuickRecordWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: widgetKind, provider: StaticProvider()) { _ in QuickView(child: nil) }
            .configurationDisplayName("빠른 기록")
            .description("분유, 소변, 대변, 수면 기록을 바로 열어요.")
            .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@available(iOS 17.0, *)
private struct ChildWidgets: WidgetBundle {
    var body: some Widget { ChildQuickRecordWidget() }
}

private struct SharedWidgets: WidgetBundle {
    var body: some Widget { QuickRecordWidget() }
}

// A widget bundle cannot branch on the system version, so the entry point picks the bundle.
@main
enum BabyLogWidgets {
    static func main() {
        if #available(iOS 17.0, *) { ChildWidgets.main() } else { SharedWidgets.main() }
    }
}
