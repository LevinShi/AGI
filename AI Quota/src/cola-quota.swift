import AppKit
import ApplicationServices
import Foundation

// Feature-pack reader. Only export quota labels from the billing panel.
guard AXIsProcessTrusted() else { exit(13) }
var failure:Int32=3
var expandedByReader=false
func readMemberPanel() -> String? {
    let identifier = "ai.colaos.desktop"
    guard AXIsProcessTrusted(), let app = NSRunningApplication.runningApplications(withBundleIdentifier: identifier).first else { return nil }
    let root = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 0.4)
    _ = AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    func attr(_ e: AXUIElement, _ k: String) -> CFTypeRef? {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(e,k as CFString,&v) == .success ? v : nil
    }
    func txt(_ e: AXUIElement, _ key: String) -> String { (attr(e,key) as? String) ?? "" }
    func strings(_ e: AXUIElement) -> [String] {
        [kAXTitleAttribute,kAXDescriptionAttribute,kAXValueAttribute,kAXHelpAttribute,"AXLabel"].map{txt(e,$0).trimmingCharacters(in:.whitespacesAndNewlines)}.filter{ !$0.isEmpty && $0.count < 150 }
    }
    func walk(_ e: AXUIElement, _ depth:Int, _ budget:inout Int, _ visit:(AXUIElement,String)->Bool) -> Bool {
        if budget <= 0 || depth > 36 { return false }; budget -= 1
        let role = txt(e,kAXRoleAttribute)
        if visit(e,role) { return true }
        if ["AXTextArea","AXTextField","AXMenuBar","AXList","AXLink","AXButton","AXStaticText","AXPopUpButton"].contains(role) { return false }
        if role=="AXGroup" && ["聊天","聊天工具","项目列表"].contains(txt(e,kAXDescriptionAttribute)) {return false}
        for c in attr(e,kAXChildrenAttribute) as? [AXUIElement] ?? [] {
            if walk(c,depth+1,&budget,visit) { return true }
        }; return false
    }
    // Electron may list an invisible utility window before the actual workspace.
    // Wait for the renderer's AX tree, and choose only a window with product navigation.
    for _ in 0..<7 {
        Thread.sleep(forTimeInterval:0.22)
        let windows=attr(root,kAXWindowsAttribute) as? [AXUIElement] ?? []
        for window in windows.prefix(10) {
            var budget=180
            let main=walk(window,0,&budget){ item,role in
                ["AXButton","AXHeading","AXPopUpButton","AXMenuButton"].contains(role) &&
                  !Set(["聊天","项目","余额及用量","设置","更多","菜单"]).isDisjoint(with:strings(item))
            }
            if main { return visitColaBalance(window) }
        }
    }
    failure=30
    return nil

    func visitColaBalance(_ window: AXUIElement) -> String? {
        func named(_ roles: Set<String>, _ names: Set<String>, in scope: AXUIElement) -> AXUIElement? {
            var match: AXUIElement?, budget = 1600
            _ = walk(scope, 0, &budget) { item, role in
                guard roles.contains(role), !names.isDisjoint(with: strings(item)) else { return false }
                match = item
                return true
            }
            return match
        }
        func press(_ item: AXUIElement?) -> Bool {
            guard let item else { return false }
            return AXUIElementPerformAction(item, kAXPressAction as CFString) == .success
        }
        func button(_ label: String) -> AXUIElement? { named(["AXButton","AXMenuItem","AXRadioButton","AXTab"], [label], in: window) }
        func waitForButton(_ label: String) -> AXUIElement? {
            for _ in 0..<9 {
                if let item = button(label) { return item }
                Thread.sleep(forTimeInterval: 0.16)
            }
            return nil
        }
        let tabs:Set<String>=["项目","聊天","探索","生长","看见"]
        let previousTab=named(["AXHeading"],tabs,in:window).flatMap{ strings($0).first(where:tabs.contains) }
        let otherSections = ["通用","快捷键","朗读及音色","通知","隐私","关于"]
        let settingsOpen = button("余额及用量") != nil
        let previousSection = settingsOpen ? otherSections.first(where: {
            named(["AXHeading"], [$0], in: window) != nil
        }) : nil
        // Restore a settings subpage if we started there. Outside settings, the
        // product navigation button returns the user to their Cola workspace.
        var enteredSettings = false, changedSection = false
        defer {
            if !enteredSettings && !changedSection && expandedByReader { _ = press(button("收起")) }
            if enteredSettings || changedSection {
                if named(["AXHeading"], ["余额及用量","设置"], in: window) != nil {
                    if let previousSection { _ = press(button(previousSection)) }
                    else if enteredSettings { _ = press(button(previousTab ?? "Cola") ?? button("聊天")) }
                }
            }
        }
        if !settingsOpen {
            var settings = button("设置")
            if settings == nil {
                let kinds:Set<String>=["AXPopUpButton","AXMenuButton","AXButton","AXMenuItem","AXGroup"]
                guard let menu=named(kinds,["菜单","更多"],in:window) else {failure=31;return nil}
                if !press(menu) && AXUIElementPerformAction(menu,kAXShowMenuAction as CFString) != .success {
                    failure=37;return nil
                }
                Thread.sleep(forTimeInterval:0.25)
                settings = waitForButton("设置")
            }
            guard press(settings) else { failure=32;return nil }
            Thread.sleep(forTimeInterval:0.35)
            enteredSettings = true
        }
        guard let balance = waitForButton("余额及用量") else { failure=33;return nil }
        if named(["AXHeading"], ["余额及用量"], in: window) == nil {
            guard press(balance) else {failure=34;return nil }
            changedSection = true
        }
        failure=35
        for _ in 0..<14 {
            if let text = readWindow(window) { return text }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return nil
    }

    func readWindow(_ w: AXUIElement) -> String? {
        var limit=1800, inPanel=false, lines=[String]()
        var hasGeneral=false, expand:AXUIElement?, amount:String?
        var started=false
        _ = walk(w,0,&limit) { e,r in
            if !inPanel && !["AXHeading","AXStaticText"].contains(r) {return false}
            let labels=strings(e)
            if (r=="AXHeading" || r=="AXStaticText") && labels.contains("余额及用量") {inPanel=true}
            if inPanel && labels.contains(where: { ["月度积分","月度通用积分"].contains($0) }) {hasGeneral=true;started=true}
            if labels.contains(where:{$0.hasPrefix("永久积分") || $0.hasPrefix("月度 Auto")}) {started=false}
            if started && r=="AXButton" && labels.contains("查看更多") {expand=e}
            if started && labels.contains(where: { ["月度积分","月度通用积分"].contains($0) }),
               let remaining=attr(e,kAXValueAttribute) as? NSNumber,
               let limit=attr(e,kAXMaxValueAttribute) as? NSNumber,
               limit.doubleValue>100, remaining.doubleValue>=0, remaining.doubleValue<=limit.doubleValue {
                amount="已用 "+String(limit.doubleValue-remaining.doubleValue)+" / 共 "+limit.stringValue
            }
            if started && r=="AXLevelIndicator", let value=attr(e,kAXValueAttribute) as? NSNumber, amount==nil {
                amount="通用可用 "+value.stringValue
            }
            guard inPanel && ["AXStaticText","AXHeading","AXGroup"].contains(r) else {return false}
            for raw in labels {
                let text = raw == "月度积分" ? "月度通用积分" : raw
                if text == lines.last { continue }
                if text.range(of:"^(?:(?:基础|进阶|高级|专业|旗舰)会员卡|月度通用积分|月度 Auto 积分|永久积分|总积分|积分余额|到期时间|已用|剩余|会员有效期|奖励剩余|[0-9])[ 0-9/.,，时间年:：月日刷新已用共剩余积分到期续订%至-]*$",options:.regularExpression) != nil {
                    lines.append(text)
                }
            }
            return lines.count>55
        }
        let text=lines.joined(separator:"\n")
        guard hasGeneral else {return nil}
        failure=36
        if text.contains("已用") && text.contains("共") {return text}
        if let expand, amount?.hasPrefix("已用") != true, AXUIElementPerformAction(expand,kAXPressAction as CFString) == .success {
            expandedByReader=true
            Thread.sleep(forTimeInterval:0.18)
            return nil
        }
        if let amount, let start=lines.firstIndex(of:"月度通用积分"){
            lines.insert(amount,at:start+1)
            return lines.joined(separator:"\n")
        }
        return nil
    }
}
guard let result=readMemberPanel() else {exit(failure)}
print(result)
