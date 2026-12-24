import AppIntents
import Capacitor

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

// Both entry points only prepare a draft. The signed-in user chooses a child in BabyLog.
@objc(QuickRecordPlugin)
final class QuickRecordPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "QuickRecordPlugin"
    let jsName = "QuickRecord"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "take", returnType: CAPPluginReturnPromise)]
    @MainActor private static weak var current: QuickRecordPlugin?
    @MainActor private static var pending: (kind: String, amount: Int?, date: Date)?

    @MainActor static func present(_ kind: String, amount: Int? = nil) {
        pending = (kind, amount, Date())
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
            call.resolve(data)
        }
    }
}
