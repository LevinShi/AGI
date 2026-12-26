import AppKit
import ApplicationServices
import Foundation

// Read member panels and refresh ZCode through its named quota refresh control.
func readMemberPanel(_ provider: String) -> String? {
    let identifiers = ["gemini":"com.google.Chrome", "cola":"ai.colaos.desktop", "zcode":"dev.zcode.app"]
    guard let identifier = identifiers[provider] else { return nil }
    guard AXIsProcessTrusted(), let app = NSRunningApplication.runningApplications(withBundleIdentifier: identifier).first else { return nil }
    let root = AXUIElementCreateApplication(app.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 0.4)
    func attr(_ e: AXUIElement, _ k: String) -> CFTypeRef? {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(e,k as CFString,&v) == .success ? v : nil
    }
    func txt(_ e: AXUIElement, _ key: String) -> String { (attr(e,key) as? String) ?? "" }
    func strings(_ e: AXUIElement) -> [String] {
        [kAXTitleAttribute,kAXDescriptionAttribute,kAXValueAttribute].map{txt(e,$0)}.filter{ !$0.isEmpty && $0.count < 150 }
    }
    func walk(_ e: AXUIElement, _ depth:Int, _ budget:inout Int, _ visit:(AXUIElement,String)->Bool) -> Bool {
        if budget <= 0 || depth > 36 { return false }; budget -= 1
        let role = txt(e,kAXRoleAttribute)
        if visit(e,role) { return true }
        if ["AXTextArea","AXTextField","AXMenuBar"].contains(role) { return false }
        for c in attr(e,kAXChildrenAttribute) as? [AXUIElement] ?? [] {
            if walk(c,depth+1,&budget,visit) { return true }
        }; return false
    }
    guard let windows = attr(root,kAXWindowsAttribute) as? [AXUIElement] else { return nil }
    for window in windows.prefix(16) {
        if let result = readWindow(window) { return result }
    }
    if provider == "cola", let window = windows.first {
        return visitColaBalance(window)
    }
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
        func button(_ label: String) -> AXUIElement? { named(["AXButton"], [label], in: window) }
        func waitForButton(_ label: String) -> AXUIElement? {
            for _ in 0..<9 {
                if let item = button(label) { return item }
                Thread.sleep(forTimeInterval: 0.16)
            }
            return nil
        }
        let otherSections = ["通用","快捷键","朗读及音色","通知","隐私","关于"]
        let settingsOpen = button("余额及用量") != nil
        let previousSection = settingsOpen ? otherSections.first(where: {
            named(["AXHeading"], [$0], in: window) != nil
        }) : nil
        // Restore a settings subpage if we started there. Outside settings, the
        // product navigation button returns the user to their Cola workspace.
        var enteredSettings = false, changedSection = false
        defer {
            if enteredSettings || changedSection {
                if named(["AXHeading"], ["余额及用量","设置"], in: window) != nil {
                    if let previousSection { _ = press(button(previousSection)) }
                    else if enteredSettings { _ = press(button("Cola")) }
                }
            }
        }
        if !settingsOpen {
            var settings = button("设置")
            if settings == nil {
                guard press(named(["AXPopUpButton","AXButton"], ["菜单"], in: window)) else { return nil }
                settings = waitForButton("设置")
            }
            guard press(settings) else { return nil }
            enteredSettings = true
        }
        guard let balance = waitForButton("余额及用量") else { return nil }
        if named(["AXHeading"], ["余额及用量"], in: window) == nil {
            guard press(balance) else { return nil }
            changedSection = true
        }
        for _ in 0..<14 {
            if let text = readWindow(window) { return text }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return nil
    }

    func readWindow(_ w: AXUIElement) -> String? {
    if provider == "zcode" {
        var heading: AXUIElement?, budget = 950
        _ = walk(w,0,&budget) { e,role in
            if role == "AXHeading" && strings(e).contains("剩余额度") { heading = e; return true }
            return false
        }
        guard let element = heading, let parent = attr(element,kAXParentAttribute),
              CFGetTypeID(parent) == AXUIElementGetTypeID() else { return nil }
        let panel = parent as! AXUIElement
        var search = 130
        _ = walk(panel,0,&search) { e,role in
            guard role == "AXButton", strings(e).contains("刷新") else { return false }
            // Only the read-only Refresh control inside Remaining Quota.
            AXUIElementPerformAction(e,kAXPressAction as CFString)
            return true
        }
        func quotaLines() -> [String] {
        var lines = [String](), left = 130
        _ = walk(panel,0,&left) { e,role in
            guard ["AXStaticText","AXGroup"].contains(role) else { return false }
            for line in strings(e) where line.range(of: "^(?:最近刷新时间|5\\s*小时剩余|每周剩余|[0-9.]+\\s*%).{0,125}$", options:.regularExpression) != nil {
                if !lines.contains(line) { lines.append(line) }
            }
            return false
        }
        return lines
        }
        let clock = DateFormatter()
        clock.locale = Locale(identifier:"en_US_POSIX")
        clock.timeZone = .current
        clock.dateFormat = "yyyy/MM/dd HH:mm"
        var lines = quotaLines()
        for _ in 0..<15 {
            if lines.contains(where: { $0.contains(clock.string(from:Date())) }) { break }
            Thread.sleep(forTimeInterval:0.2); lines = quotaLines()
        }
        return lines.isEmpty ? nil : lines.joined(separator:"\n")
    }
    if provider == "gemini" {
        var doc:AXUIElement?, budget=1600
        _ = walk(w,0,&budget) { e,r in
            guard r == "AXWebArea" else { return false }
            let raw = attr(e,kAXURLAttribute)
            let url = (raw as? URL) ?? (raw as? String).flatMap(URL.init(string:))
            guard let url = url, url.scheme == "https", url.host == "gemini.google.com",
                url.path.range(of:"^/(?:u/[0-9]+/)?usage/?$",options:.regularExpression) != nil else { return false }
            doc=e;return true
        }
        guard let doc=doc else{return nil};var lines=[String](),left=650
        _ = walk(doc,0,&left) { e,r in
            if ["AXStaticText","AXHeading","AXGroup"].contains(r) {
                for s in strings(e) {
                    if s.range(of:"^(?:(?:Google AI )?(?:PRO|PLUS|ULTRA)|(?:目前使用量|当前用量|每週上限|每周上限|Current usage|Current session|Weekly (?:limit|usage)|5.hour|將於|将于|Resets?|已使用|已用|剩餘|剩余|[0-9.]+%).{0,100})$",options:[.regularExpression,.caseInsensitive]) != nil {lines.append(s)}
                }
            };return false
        }
        return lines.isEmpty ? nil : lines.joined(separator:"\n")
    }
    var budget=1400, heading:AXUIElement?
    _ = walk(w,0,&budget) { e,r in
        if r=="AXHeading" && strings(e).contains("余额及用量") {heading=e;return true};return false
    }
    guard var scope=heading else {return nil}
    for _ in 0..<4 {
        guard let parent=attr(scope,kAXParentAttribute), CFGetTypeID(parent)==AXUIElementGetTypeID() else {break}
        scope=(parent as! AXUIElement)
        var lines=[String](), nextIsTotal=false, limit=500
        _ = walk(scope,0,&limit) { e,r in
            guard ["AXGroup","AXStaticText","AXHeading"].contains(r) else{return false}
            for s in strings(e) {
                if s.range(of:"^(总积分|积分余额)[:： ]+[0-9,.]+(?: ?分)?$",options:.regularExpression) != nil {lines.append(s);nextIsTotal=false}
                else if s=="总积分" || s=="积分余额" {nextIsTotal=true}
                else if nextIsTotal && s.range(of:"^[0-9,.]+$",options:.regularExpression) != nil {lines.append("总积分 "+s);nextIsTotal=false}
                else {nextIsTotal=false;if s.range(of:"^(基础|进阶|高级|专业|旗舰)会员卡(?: 会员续订时间[:：][ 0-9/-]+)?$",options:.regularExpression) != nil {lines.append(s)}}
            };return false
        }
        if lines.contains(where:{$0.hasPrefix("总积分 ") || $0.hasPrefix("积分余额 ")}) {return lines.joined(separator:"\n")}
    }
    return nil
}
}
