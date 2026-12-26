import AppKit
import ApplicationServices
import Foundation

// Read only the named subscription page in the running Hark app. Navigation from
// Home uses the same two visible controls as a user, and restores the prior page.
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier:"com.harklabs.hark.mac").first else { exit(3) }
guard AXIsProcessTrusted() else { exit(13) }
let root = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root, 0.5)
func value(_ e: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var v: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, attribute as CFString, &v) == .success ? v : nil
}
func role(_ e: AXUIElement) -> String { value(e,kAXRoleAttribute) as? String ?? "" }
func children(_ e: AXUIElement) -> [AXUIElement] { value(e,kAXChildrenAttribute) as? [AXUIElement] ?? [] }
func labels(_ e: AXUIElement) -> [String] {
    [kAXDescriptionAttribute,kAXTitleAttribute,kAXValueAttribute].compactMap { value(e,$0) as? String }.filter { !$0.isEmpty && $0.count <= 100 }
}
func visit(_ root: AXUIElement, _ predicate:(AXUIElement,String)->Bool) -> AXUIElement? {
    var nodes = [(root,0)], limit = 1800
    while let (e,depth) = nodes.popLast(), limit > 0 {
        limit -= 1
        let r = role(e)
        if predicate(e,r) { return e }
        if depth < 35 && !["AXTextArea","AXTextField","AXStaticText","AXMenuBar"].contains(r) {
            nodes.append(contentsOf:children(e).reversed().map{($0,depth+1)})
        }
    }
    return nil
}
func document(_ window: AXUIElement) -> (AXUIElement,URL)? {
    var url:URL?
    guard let e=visit(window,{ item,r in
        guard r=="AXWebArea" else { return false }
        let raw=value(item,kAXURLAttribute)
        url=(raw as? URL) ?? (raw as? String).flatMap(URL.init(string:))
        return url?.scheme=="https" && url?.host=="hark.com"
    }), let url else { return nil }
    return (e,url)
}
func button(_ label:String, in node:AXUIElement)->AXUIElement? {
    visit(node,{e,r in r=="AXButton" && labels(e).contains(label)})
}
func press(_ e:AXUIElement?) -> Bool {
    guard let e else { return false }
    return AXUIElementPerformAction(e,kAXPressAction as CFString) == .success
}
func wait(_ window: AXUIElement, _ path:String) -> AXUIElement? {
    for _ in 0..<20 {
        if let (doc,url)=document(window), url.path.trimmingCharacters(in:CharacterSet(charactersIn:"/"))==path.trimmingCharacters(in:CharacterSet(charactersIn:"/")) { return doc }
        Thread.sleep(forTimeInterval:0.15)
    }
    return nil
}
func waitButton(_ window:AXUIElement, _ path:String, _ label:String) -> AXUIElement? {
    for _ in 0..<24 {
        if let (doc,url)=document(window), normalizedPath(url)==path, let target=button(label,in:doc) {return target}
        Thread.sleep(forTimeInterval:0.15)
    }
    return nil
}
func normalizedPath(_ url:URL) -> String {
    "/" + url.path.trimmingCharacters(in:CharacterSet(charactersIn:"/"))
}
func historyShape(_ doc:AXUIElement, _ path:String) -> String {
    var chatLinks=Set<String>(), dateElements=0
    // AXLink destinations and semantic HTML time elements are enough to
    // establish what this window exposes without copying any chat contents.
    _=visit(doc,{ e,r in
        if r=="AXLink" {
            let raw=value(e,kAXURLAttribute)
            if let link=(raw as? URL) ?? (raw as? String).flatMap(URL.init(string:)),
               link.host=="hark.com",link.path.range(of:#"^/chat/[^/]+/?$"#,options:.regularExpression) != nil {
                chatLinks.insert(link.path)
            }
        }
        if (value(e,"AXDOMTag") as? String)?.lowercased()=="time" {dateElements += 1}
        return false
    })
    let kind=path.hasPrefix("/chat/") ? "thread":"home"
    return "hark-history:\(kind),\(chatLinks.count),\(dateElements)"
}
func quota(_ doc:AXUIElement) -> [String]? {
    // WebKit can expose the reset caption and its date as different AX children
    // or as a single value with a newline/nonbreaking space. Read the rendered
    // text in document order, returning only complete allowlisted billing labels.
    var text = [String]()
    let dateWord = "Today|Tomorrow|[A-Za-z]{3,9} [0-9]{1,2},? [0-9]{4}"
    let clock = "(?:at )?[0-9]{1,2}:[0-9]{2} ?(?:AM|PM)"
    let resets = "(?:Daily|Monthly) resets[: ]+(" + dateWord + ") " + clock
    _ = visit(doc,{ e,r in
        if !["AXTextField","AXTextArea"].contains(r) {
            var parts = [String]()
            for attr in [kAXValueAttribute,kAXDescriptionAttribute,kAXTitleAttribute,kAXHelpAttribute] {
                let raw=value(e,attr)
                guard let label=(raw as? String) ?? (raw as? NSAttributedString)?.string, label.count < 450 else {continue}
                let t=label.split(whereSeparator:{$0.isWhitespace}).joined(separator:" ")
                if !t.isEmpty && !parts.contains(t) {parts.append(t)}
            }
            for part in parts where text.last != part {text.append(part)}
        }
        return false
    })
    let joined = text.joined(separator:" ")
    func matches(_ pattern:String)->[String] {
        guard let regex=try? NSRegularExpression(pattern:pattern, options:.caseInsensitive) else {return []}
        let range=NSRange(joined.startIndex..<joined.endIndex,in:joined)
        var result=[String]()
        for match in regex.matches(in:joined,range:range) {
            guard let span=Range(match.range,in:joined) else {continue}
            let line=String(joined[span])
            if !result.contains(line) {result.append(line)}
        }
        return result
    }
    let usage=matches(#"[0-9]+(?:\.[0-9]+)?% of (?:daily|monthly) limit used"#)
    guard usage.count == 2 else {return nil}
    return usage + matches(resets) + matches(#"\bhark pro[²³23]?(?![A-Za-z0-9])"#)
}
func inspect(_ window: AXUIElement) -> [String]? {
    guard let (initial,url)=document(window) else { return nil }
    let path=normalizedPath(url)
    let home = ["/","/home","/chat"].contains(path) || path.hasPrefix("/chat/")
    guard home || ["/settings/billing","/settings"].contains(path) else { return nil }
    let context=home ? [historyShape(initial,path)] : []
    var openedSettings=false, openedBilling=false
    defer {
        if let (doc,at)=document(window) {
            if openedSettings && ["/settings","/settings/billing"].contains(at.path) { _ = press(button("Close settings",in:doc)) }
            else if openedBilling && at.path=="/settings/billing" { _ = press(button("Back",in:doc)) }
        }
    }
    if home {
        guard press(button("Settings",in:initial) ?? waitButton(window,path,"Settings")) else { return nil }
        openedSettings=true
    }
    if path != "/settings/billing" {
        guard press(waitButton(window,"/settings","Usage and plan")) else {return nil}
        openedBilling=true
    }
    guard let doc=wait(window,"/settings/billing") else {return nil}
    var partial:[String]?
    for _ in 0..<15 {
        if let lines=quota(doc) {
            partial=lines+context
            if lines.contains(where:{$0.lowercased().hasPrefix("daily resets")}) &&
                lines.contains(where:{$0.lowercased().hasPrefix("monthly resets")}) {return lines+context}
        }
        Thread.sleep(forTimeInterval:0.2)
    }
    return partial
}
// Cold WebKit windows can change URL before their new controls exist. Retry
// from the current view after restoration; missing permissions exit above.
for attempt in 0..<2 {
    if attempt > 0 {Thread.sleep(forTimeInterval:0.45)}
    for window in value(root,kAXWindowsAttribute) as? [AXUIElement] ?? [] {
        if let lines=inspect(window) {
            print(lines.joined(separator:"\n"))
            exit(0)
        }
    }
}
exit(4)
