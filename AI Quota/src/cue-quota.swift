import AppKit
import ApplicationServices

// Read Cue's own weekly usage control. Do not send keyboard events, activate the
// app, or click Reset, Upgrade, or Manage. Preserve an already-open settings page.
guard AXIsProcessTrusted() else { exit(13) }
guard let running = NSRunningApplication.runningApplications(withBundleIdentifier: "ai.manus.agents").first else { exit(3) }
let root = AXUIElementCreateApplication(running.processIdentifier)
AXUIElementSetMessagingTimeout(root, 0.4)

func attr(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}
func labels(_ element: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap {
        guard let text = attr(element, $0) as? String, !text.isEmpty, text.count <= 160 else { return nil }
        return text
    }
}
func first(_ scope: AXUIElement, roles: Set<String>, matches: ((String) -> Bool)? = nil) -> AXUIElement? {
    var queue = [scope], offset = 0
    while offset < queue.count && offset < 2200 {
        let e = queue[offset]; offset += 1
        let role = attr(e, kAXRoleAttribute) as? String ?? ""
        if roles.contains(role) {
            if let matches {
                if labels(e).contains(where:matches) { return e }
            } else { return e }
        }
        if ["AXTextArea", "AXTextField", "AXStaticText", "AXImage", "AXMenuBar"].contains(role) { continue }
        queue.append(contentsOf: attr(e,kAXChildrenAttribute) as? [AXUIElement] ?? [])
    }
    return nil
}
func press(_ e: AXUIElement?) -> Bool {
    guard let e else { return false }
    return AXUIElementPerformAction(e,kAXPressAction as CFString) == .success
}

let buttons: Set<String> = ["AXButton","AXPopUpButton","AXMenuItem"]
let weekly = { (s: String) in s.hasPrefix("每周用量") || s.hasPrefix("每週用量") || s.lowercased().hasPrefix("weekly usage") }
let personalMenu = { (s: String) in ["个人菜单","個人選單","personal menu","profile menu"].contains(s.trimmingCharacters(in:.whitespacesAndNewlines).lowercased()) }
func settings(_ scope: AXUIElement) -> AXUIElement? {
    first(scope,roles:["AXGroup","AXSheet","AXDialog"]) { ["设置","設定","Settings"].contains($0) }
}
func windows() -> [AXUIElement] { attr(root,kAXWindowsAttribute) as? [AXUIElement] ?? [] }
func quotaWindow() -> AXUIElement? {
    windows().prefix(12).first { w in
        settings(w) != nil || first(w,roles:buttons,matches:personalMenu) != nil || first(w,roles:buttons,matches:weekly) != nil
    }
}
var selected = quotaWindow()
if selected == nil {
    // Chromium may initially expose only the native frame of a background window.
    // This requests its accessibility tree without activating or raising the app.
    _ = AXUIElementSetAttributeValue(root,"AXManualAccessibility" as CFString,kCFBooleanTrue)
    selected = waitFor(attempts:5,quotaWindow)
}
guard let window = selected ?? windows().first else { exit(3) }
func settingScope() -> AXUIElement? {
    if let existing = settings(window) { return existing }
    for other in windows().prefix(4) where !CFEqual(other,window) {
        if let existing = settings(other) { return existing }
    }
    return nil
}
var panelEvidence = ""
func readPanel(_ settings: AXUIElement) -> String? {
    // Electron can expose a quota label and number as separate accessibility
    // elements. Traverse only Settings; keep the reading anchored to Weekly usage.
    var queue = [settings], lines = [String](), budget = 700
    while let item = queue.popLast(), budget > 0 {
        budget -= 1
        let role = attr(item,kAXRoleAttribute) as? String ?? ""
        if ["AXStaticText","AXHeading","AXGroup","AXProgressIndicator"].contains(role) {
            for label in labels(item) where !label.isEmpty {
                if lines.last != label { lines.append(label) }
            }
        }
        if ["AXTextField","AXTextArea","AXImage","AXButton","AXStaticText"].contains(role) { continue }
        queue.append(contentsOf:(attr(item,kAXChildrenAttribute) as? [AXUIElement] ?? []).reversed())
    }
    if lines.contains(where:{ ["使用情况","Usage"].contains($0) }) { panelEvidence = "用量设置已打开" }
    guard let index = lines.firstIndex(where: weekly) else { return nil }
    let shapes = lines[index...].prefix(9).map { s -> String in
        if weekly(s) { return s.contains("%") ? "周额度含百分比" : "周额度标题" }
        if s.contains("%") { return "百分比" }
        if s.contains("剩余") || s.contains("剩餘") || s.lowercased().contains("remaining") { return "剩余" }
        if s.contains("重置") || s.lowercased().contains("reset") { return "重置" }
        return "其他"
    }
    panelEvidence = shapes.joined(separator:"、")
    let text = lines[index...].prefix(12).joined(separator:" ")
    let pattern = #"^(?:每[周週]用量\s*剩[余餘]\s*[0-9]+(?:\.[0-9]+)?\s*%|weekly usage\s+[0-9]+(?:\.[0-9]+)?\s*%\s*(?:left|remaining))(?:\s+(?:[0-9]+\s*(?:天|小[时時]|分[钟鐘])\s*[后後]重[置設]|resets? in [0-9]+\s*(?:days?|hours?|minutes?)))?"#
    guard let range = text.range(of:pattern,options:[.regularExpression,.caseInsensitive]) else { return nil }
    return String(text[range])
}
func waitFor<T>(attempts: Int = 10, _ read: () -> T?) -> T? {
    for _ in 0..<attempts {
        if let result = read() { return result }
        Thread.sleep(forTimeInterval:0.18)
    }
    return nil
}
// Cue can open the usage sheet in a second window with no Settings label.
// Inspect only the sheet or a group explicitly named Usage. A personal menu
// item by itself cannot qualify, nor can unrelated percentages in chat text.
func alternateUsagePanel() -> (AXUIElement,String)? {
    for candidate in windows().prefix(4) {
        let named = first(candidate,roles:["AXGroup","AXSheet","AXDialog","AXWebArea"]) {
            ["使用情况","使用情況","每周用量","每週用量","usage","weekly usage"].contains($0.lowercased())
        }
        let sheet = first(candidate,roles:["AXSheet","AXDialog"])
        for panel in [named,sheet].compactMap({$0}) {
            if let text=readPanel(panel) { return (panel,text) }
        }
    }
    return nil
}
var failure: Int32 = 4
func readQuota() -> String? {
    if let existing = settingScope() {
        failure = 21
        return readPanel(existing)
    }
    if let (_,text)=alternateUsagePanel() { return text }
    func menuItem() -> AXUIElement? { first(window,roles:buttons,matches:weekly) }
    let menu = first(window,roles:buttons,matches:personalMenu)
    let wasOpen = menuItem() != nil
    if !wasOpen && !press(menu) { failure = menu == nil ? 22 : 23; return nil }
    var entered = false
    var openedPanel:AXUIElement?
    defer {
        if entered, let settings = openedPanel ?? settingScope() {
            _ = press(first(settings,roles:["AXButton"]) { ["关闭","關閉","Close"].contains($0) })
        } else if !wasOpen && menuItem() != nil {
            _ = press(menu)
        }
    }
    guard let item = waitFor(menuItem) else { failure=24; return nil }
    guard press(item) else { failure=25; return nil }
    entered = true
    failure = 26
    return waitFor(attempts: 16) {
        if let pane = settingScope() {
            openedPanel=pane; failure=27
            if let text=readPanel(pane) {return text}
        }
        if let (pane,text)=alternateUsagePanel() {openedPanel=pane;return text}
        return nil
    }
}
if let text = readQuota() {
    print(text)
} else {
    if failure == 22 {
        if windows().contains(where:{ w in first(w,roles:["AXButton"],matches:{
            ["登录","登入","sign in","log in","continue with google","使用 google 登录"].contains($0.lowercased())
        }) != nil }) { exit(4) }
        // Report structural counts only. Window titles, account names and conversation content stay private.
        let all = windows()
        let web = all.filter { first($0,roles:["AXWebArea"]) != nil }.count
        let minimized = all.filter { (attr($0,kAXMinimizedAttribute) as? Bool) == true }.count
        FileHandle.standardError.write(Data(("cue-windows:\(all.count),\(web),\(minimized)\n").utf8))
    }
    if !panelEvidence.isEmpty { FileHandle.standardError.write(Data(("cue-panel:"+panelEvidence+"\n").utf8)) }
    exit(failure)
}
