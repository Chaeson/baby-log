import SwiftUI
import WidgetKit

private struct Entry: TimelineEntry { let date = Date() }
private struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry { Entry() }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        completion(Timeline(entries: [Entry()], policy: .never))
    }
}

private struct QuickView: View {
    @Environment(\.widgetFamily) var family
    private let base = "link.chaeson.babylog://quick/"
    private let tint = Color(red: 0.20, green: 0.55, blue: 0.46)

    func tile(_ key: String, _ title: String, _ symbol: String, _ color: Color) -> some View {
        Link(destination: URL(string: base + key)!) {
            VStack(spacing: 6) {
                Image(systemName: symbol).font(.title2).foregroundStyle(color)
                Text(title).font(.subheadline.bold()).lineLimit(1).minimumScaleFactor(0.75)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(color.opacity(0.13), in: RoundedRectangle(cornerRadius: 15))
        }.accessibilityLabel(title + " 기록 열기")
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 9) {
            Label("BabyLog", systemImage: "heart.fill").font(.headline).foregroundStyle(tint)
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
        .widgetURL(URL(string: base + "choose"))
    }

    var body: some View {
        if #available(iOS 17, *) {
            content.containerBackground(.background, for: .widget)
        } else {
            content.padding()
        }
    }
}

@main
struct BabyLogWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "BabyLogQuickRecord", provider: Provider()) { _ in QuickView() }
            .configurationDisplayName("빠른 기록")
            .description("분유, 소변, 대변, 수면 기록을 바로 열어요.")
            .supportedFamilies([.systemSmall, .systemMedium])
    }
}
