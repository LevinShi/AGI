import AppKit
import CryptoKit
import ApplicationServices

// Read Antigravity's Settings → Usage controls without changing the
// selected model, sending keystrokes, or raising the app.
guard AXIsProcessTrusted() else { exit(13) }
guard let app = NSRunningApplication.runningApplications(withBundleIdentifier:"com.google.antigravity").first else { exit(3) }
let root = AXUIElementCreateApplication(app.processIdentifier)
AXUIElementSetMessagingTimeout(root, 0.4)
_ = AXUIElementSetAttributeValue(root, "AXManualAccessibility" as CFString, kCFBooleanTrue)

func attr(_ e:AXUIElement, _ key:String) -> CFTypeRef? {
    var out:CFTypeRef?
    return AXUIElementCopyAttributeValue(e,key as CFString,&out) == .success ? out:nil
}
func role(_ e:AXUIElement) -> String { attr(e,kAXRoleAttribute) as? String ?? "" }
func labels(_ e:AXUIElement) -> [String] {
    [kAXTitleAttribute,kAXDescriptionAttribute,kAXValueAttribute].compactMap { key in
        guard let s=attr(e,key) as? String, !s.isEmpty, s.count < 250 else { return nil }
        return s
    }
}
func children(_ e:AXUIElement) -> [AXUIElement] { attr(e,kAXChildrenAttribute) as? [AXUIElement] ?? [] }
func find(_ roots:[AXUIElement], _ matches:(AXUIElement,String)->Bool) -> AXUIElement? {
    var stack=roots, count=0
    while let e=stack.popLast(),count < 1400 {
        count+=1
        let r=role(e)
        if ["AXTextArea","AXTextField","AXImage","AXLink","AXStaticText"].contains(r){continue}
        if matches(e,r){return e}
        // Large conversation logs never contain the model picker.
        if ["AXList","AXButton","AXPopUpButton"].contains(r){continue}
        stack.append(contentsOf:children(e))
    }
    return nil
}
func waitFor<T>(_ read:()->T?) -> T? {
    for _ in 0..<25 {
        if let item=read(){return item}
        Thread.sleep(forTimeInterval:0.15)
    }
    return nil
}
func windows()->[AXUIElement] {attr(root,kAXWindowsAttribute) as? [AXUIElement] ?? []}
func button(_ roots:[AXUIElement], _ name:String)->AXUIElement? {
    find(roots) { e,r in r == "AXButton" && (labels(e).contains(name) || (name=="Models" && labels(e).contains("Models & Usage"))) }
}
func usageTab(_ window:AXUIElement)->AXUIElement? {
    button([window],"Usage") ?? button([window],"Models")
}
func settings()->AXUIElement? {
    windows().first { window in usageTab(window) != nil && button([window],"Close") != nil }
}
func press(_ e:AXUIElement)->Bool { AXUIElementPerformAction(e,kAXPressAction as CFString) == .success }

func panelText(_ pane:AXUIElement)->String? {
    var fields:[String]=[], stack=[pane], groups=0, percentages=0
    var suppressed=0
    while let e=stack.popLast() {
        let r=role(e)
        if ["AXTextArea","AXTextField","AXButton","AXLink"].contains(r){continue}
        let values=labels(e)
        if let heading=values.first(where:{$0=="Gemini Models" || $0=="Claude and GPT models"}) {
            if !fields.contains(heading) {
                fields.append(heading)
                groups+=1
            }
            continue
        }
        let descendants=children(e)
        if descendants.isEmpty || values.contains(where:{$0.contains("Limit Remaining") && $0.contains("%")}) {
            if groups>0, let value=values.first {
                if percentages+suppressed>=4 && value.range(of:"refresh|reset|day|hour|minute",options:.caseInsensitive)==nil {break}
                fields.append(value)
                if value.contains("%"){percentages+=1}
                // An exhausted week can replace the short percentage with explanatory text.
                // The parser validates the matching group's zero and the window label.
                if value.range(of:#"(?:5|five)[ -]hour limit does not currently apply"#,options:[.regularExpression,.caseInsensitive]) != nil {
                    suppressed+=1
                }
                if fields.count > 55 {break}
            }
        } else {stack.append(contentsOf:descendants.reversed())}
    }
    return groups>0 && percentages+suppressed>=2 ? fields.joined(separator:" ") : nil
}
// Hash the signed-in address in Settings, never send the address to the host.
func panelSubject(_ pane:AXUIElement)->String? {
    var subjects=Set<String>(), stack=[pane]
    while let e=stack.popLast() {
        let r=role(e)
        if ["AXButton","AXStaticText"].contains(r) {
            for value in labels(e) {
                guard let match=value.range(of:#"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}$"#,options:.regularExpression) else{continue}
                subjects.insert(String(value[match]).lowercased())
            }
        } else if !["AXTextArea","AXTextField","AXLink"].contains(r) {stack.append(contentsOf:children(e))}
    }
    guard subjects.count==1,let email=subjects.first else{return nil}
    return SHA256.hash(data:Data(("Quota Desk:gemini-account:v1:"+email).utf8)).map{String(format:"%02x",$0)}.joined()
}
// Restrict actions to known quota controls. A readable panel does not require a button.
func quotaRefresh(_ pane:AXUIElement)->AXUIElement? {
    find([pane]) { e,r in
        guard r=="AXButton" else{return false}
        let names=labels(e)+[attr(e,kAXHelpAttribute) as? String ?? ""]
        return names.contains { ["refresh quota and credits data","refresh quota","refresh usage","refresh quotas","refresh usage data"].contains($0.lowercased()) }
    }
}
func readQuota()->(String?,Int32) {
    guard waitFor({windows().first}) != nil else{return(nil,3)}
    let existing=settings()
    if let existing, app.isActive, quotaRefresh(existing)==nil, panelText(existing)==nil{return(nil,24)}
    if existing==nil {
        if let value=attr(root,kAXFocusedUIElementAttribute), CFGetTypeID(value)==AXUIElementGetTypeID(), app.isActive,
           ["AXTextArea","AXTextField"].contains(role(value as! AXUIElement)){return(nil,24)}
        guard let open=waitFor({button(windows(),"Settings")}),press(open) else{return(nil,21)}
    }
    guard let pane=waitFor({settings()}) else{return(nil,25)}
    defer {
        if existing==nil, let page=settings(), let close=button([page],"Close") { _ = press(close) }
    }
    if quotaRefresh(pane)==nil && panelText(pane)==nil {
        guard let tab=usageTab(pane),press(tab) else{return(nil,22)}
    }
    let before=settings().flatMap(panelSubject)
    func loading(_ e:AXUIElement)->Bool {
        (attr(e,kAXEnabledAttribute) as? Bool)==false
    }
    var attempted=false, previous:String?, stableSince=Date()
    let deadline=Date().addingTimeInterval(15)
    while Date()<deadline {
        Thread.sleep(forTimeInterval:0.25)
        guard let page=settings() else{continue}
        if let control=quotaRefresh(page) {
            if loading(control) {attempted=true; previous=nil; continue}
            if !attempted {
                attempted=true
                if press(control) {previous=nil;continue}
            }
        }
        // Let the two sections settle independently of the presence of a reset clock.
        guard let text=panelText(page) else{previous=nil;continue}
        if text != previous {previous=text;stableSince=Date();continue}
        let both=text.contains("Gemini Models") && text.contains("Claude and GPT models") && text.filter({$0=="%"}).count>=4
        if Date().timeIntervalSince(stableSince) >= (both ? 0.6 : 2.5) {break}
    }
    guard let text=previous else{return(nil,23)}
    let after=settings().flatMap(panelSubject)
    if before != after {return(nil,27)}
    if let subject=after {return("account "+subject+"\n"+text,0)}
    return(text,0)
}
let (text,status)=readQuota()
if let text{print(text)}
exit(status)
