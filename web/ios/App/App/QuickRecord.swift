import AppIntents
import Capacitor
import WidgetKit

enum RecordKind: String, AppEnum {
    case feeding, pee, poop, sleep
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "육아 기록"
    static var caseDisplayRepresentations: [Self: DisplayRepresentation] = [
        .feeding: "분유", .pee: "소변", .poop: "대변", .sleep: "수면"
    ]
}

struct QuickRecordIntent: AppIntent {
    static var title: LocalizedStringResource = "빠른 기록 열기"
    static var description = IntentDescription("BabyLog에서 아이를 선택해 저장합니다. 분유량은 분유 기록에만 적용됩니다.")
    static var openAppWhenRun: Bool = true
    @Parameter(title: "기록 종류") var kind: RecordKind
    @Parameter(title: "분유량(ml)", inclusiveRange: (1, 2000)) var amount: Int?

    @MainActor
    func perform() async throws -> some IntentResult {
        QuickRecordPlugin.present(kind.rawValue, amount: kind == .feeding ? amount : nil)
        return .result()
    }
}

struct BabyLogShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: QuickRecordIntent(), phrases: ["\(.applicationName) 빠른 기록"],
                    shortTitle: "빠른 기록", systemImageName: "plus.circle")
    }
}

// The widget extension reads the same values; keep both in step with BabyLogWidget.swift.
enum WidgetShare {
    static let group = "group.link.chaeson.babylog"
    static let childrenKey = "quickRecord.children"
    static let maxChildren = 20
    static let maxTextLength = 100
}

// Both entry points only prepare a draft. The signed-in user confirms the child in BabyLog.
@objc(QuickRecordPlugin)
final class QuickRecordPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "QuickRecordPlugin"
    let jsName = "QuickRecord"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setChildren", returnType: CAPPluginReturnPromise),
    ]
    @MainActor private static weak var current: QuickRecordPlugin?
    @MainActor private static var pending: (kind: String, amount: Int?, childId: String?, date: Date)?

    @MainActor static func present(_ kind: String, amount: Int? = nil, childId: String? = nil) {
        pending = (kind, amount, childId, Date())
        current?.notifyListeners("ready", data: [:])
    }

    @objc func take(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            Self.current = self
            guard let draft = Self.pending else { call.resolve(); return }
            Self.pending = nil
            guard Date().timeIntervalSince(draft.date) < 120 else { call.resolve(); return }
            var data: [String: Any] = ["kind": draft.kind]
            if let amount = draft.amount { data["amount"] = amount }
            if let childId = draft.childId { data["childId"] = childId }
            call.resolve(data)
        }
    }

    /// Shares only child names and IDs with the widget, so its settings can offer a child to pick.
    @objc func setChildren(_ call: CAPPluginCall) {
        guard let items = call.getArray("children") as? [[String: Any]] else {
            call.reject("children must be a list of { id, name }")
            return
        }
        let children: [[String: String]] = items.prefix(WidgetShare.maxChildren).compactMap { item in
            guard let id = item["id"] as? String, let name = item["name"] as? String,
                  !id.isEmpty, !name.isEmpty,
                  id.count <= WidgetShare.maxTextLength, name.count <= WidgetShare.maxTextLength else { return nil }
            return ["id": id, "name": name]
        }
        guard let shared = UserDefaults(suiteName: WidgetShare.group) else {
            call.reject("The widget's shared storage is unavailable")
            return
        }
        if children.isEmpty { shared.removeObject(forKey: WidgetShare.childrenKey) }
        else { shared.set(children, forKey: WidgetShare.childrenKey) }
        WidgetCenter.shared.reloadAllTimelines()
        call.resolve()
    }
}
