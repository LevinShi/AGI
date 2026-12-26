import AppKit
import ApplicationServices

// Only operate the activity tab identified by the reader's random query marker.
// The surrounding Python reader checks the tab ID before and after the click.
guard CommandLine.arguments.count==3, let index=Int(CommandLine.arguments[2]), (0..<120).contains(index),
      let target=URL(string:CommandLine.arguments[1]), target.scheme=="https",
      target.host=="myactivity.google.com", URLComponents(url:target,resolvingAgainstBaseURL:false)?.queryItems?.contains(where:{$0.name=="quota_desk" && $0.value?.hasPrefix("activity-")==true})==true,
      target.path.range(of:"^/(u/[0-9]+/)?product/gemini/?$",options:.regularExpression) != nil else {exit(2)}
guard AXIsProcessTrusted(), let running=NSRunningApplication.runningApplications(withBundleIdentifier:"com.google.Chrome").first else {exit(13)}
let app=AXUIElementCreateApplication(running.processIdentifier)
AXUIElementSetMessagingTimeout(app,0.3)
func attr(_ e:AXUIElement,_ key:String)->CFTypeRef? {
    var v:CFTypeRef?
    return AXUIElementCopyAttributeValue(e,key as CFString,&v) == .success ? v:nil
}
func children(_ e:AXUIElement)->[AXUIElement] {attr(e,kAXChildrenAttribute) as? [AXUIElement] ?? []}
func findPage()->AXUIElement? {
    var queue=attr(app,kAXWindowsAttribute) as? [AXUIElement] ?? [],i=0
    while i<queue.count && i<1200 {
        let e=queue[i];i+=1
        let role=attr(e,kAXRoleAttribute) as? String ?? ""
        if role=="AXWebArea" {
            if (attr(e,kAXURLAttribute) as? URL)?.absoluteString == target.absoluteString {return e}
            continue
        }
        if ["AXMenuBar","AXTextField","AXStaticText","AXButton"].contains(role){continue}
        queue+=children(e)
    }
    return nil
}
func details(_ page:AXUIElement)->[AXUIElement] {
    var stack=[page],out=[AXUIElement](),seen=0
    while let e=stack.popLast(),seen<3200 {
        seen+=1
        let role=attr(e,kAXRoleAttribute) as? String ?? ""
        if role=="AXButton" || role=="AXLink" {
            let labels=[kAXTitleAttribute,kAXDescriptionAttribute].compactMap{attr(e,$0) as? String}
            if labels.contains(where:{ s in
                if ["Details","详情","詳情","详细信息","詳細資料","詳細資訊"].contains(s){return true}
                return s.count<200 && s.range(of:"(這筆|这项|這項|活動|活动|Gemini|activity).*(詳細資料|详细信息|詳細資訊|详情|詳情)|details.*(activity|Gemini)",options:[.regularExpression,.caseInsensitive]) != nil
            }){out.append(e);if out.count>index{return out}}
        }
        if ["AXTextArea","AXTextField","AXStaticText","AXImage","AXButton","AXLink"].contains(role){continue}
        stack+=children(e).reversed()
    }
    return out
}
_ = AXUIElementSetAttributeValue(app,"AXManualAccessibility" as CFString,kCFBooleanTrue)
for _ in 0..<12 {
    if let p=findPage(){
        let buttons=details(p)
        guard buttons.indices.contains(index), (attr(p,kAXURLAttribute) as? URL)?.absoluteString==target.absoluteString else {exit(22)}
        exit(AXUIElementPerformAction(buttons[index],kAXPressAction as CFString) == .success ? 0:23)
    }
    Thread.sleep(forTimeInterval:0.2)
}
exit(24)
