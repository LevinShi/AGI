"""Read rendered Gemini usage in Chrome. Never persist the archive or print page content."""
import email.policy
import hashlib
import re
import subprocess
import sys
import tempfile
import time
from email.parser import BytesParser
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlsplit

CREATE_TAB = '''
on accountPath(u)
  if u is missing value then return missing value
  if u does not start with "https://gemini.google.com/" then return missing value
  set prefixLength to count of "https://gemini.google.com"
  set pathPart to text (prefixLength + 1) thru -1 of u
  repeat with delim in {"?", "#"}
    set cut to offset of (contents of delim) in pathPart
    if cut is 1 then return missing value
    if cut > 1 then set pathPart to text 1 thru (cut - 1) of pathPart
  end repeat
  set accountSlot to "/"
  if pathPart starts with "/u/" then
    set rest to text 4 thru -1 of pathPart
    set sep to offset of "/" in rest
    if sep < 2 then return missing value
    set slotNumber to text 1 thru (sep - 1) of rest
    if length of slotNumber > 3 then return missing value
    repeat with ch in characters of slotNumber
      if "0123456789" does not contain contents of ch then return missing value
    end repeat
    set accountSlot to "/u/" & slotNumber & "/"
  end if
  return {accountSlot, pathPart is (accountSlot & "usage") or pathPart is (accountSlot & "usage/")}
end accountPath
on run
  if not (application id "com.google.Chrome" is running) then return "missing"
  tell application id "com.google.Chrome"
    if (count of windows) = 0 then return "missing"
    set chosen to front window
    set originSlot to "/"
    set matchRank to 0
    set conflict to false
    repeat with w in windows
      repeat with t in tabs of w
        set matchData to my accountPath(URL of t)
        if matchData is not missing value then
          set thisRank to 1
          if item 2 of matchData then set thisRank to 2
          set thisSlot to item 1 of matchData
          if thisRank > matchRank then
            set matchRank to thisRank
            set chosen to contents of w
            set originSlot to thisSlot
            set conflict to false
          else if thisRank is matchRank and (id of w is not id of chosen or thisSlot is not originSlot) then
            set conflict to true
          end if
        end if
      end repeat
    end repeat
    if conflict then return "ambiguous"
    set winID to id of chosen
    set oldID to id of active tab of chosen
    set freshTab to make new tab at end of tabs of chosen with properties {URL:"https://gemini.google.com" & originSlot & "usage"}
    set newID to id of freshTab
    -- Some Chrome versions select newly created tabs. Restore only if our tab
    -- is still selected; do not override a switch made by the user.
    try
      if id of active tab of chosen is newID then
        repeat with i from 1 to (count tabs of chosen)
          if id of tab i of chosen is oldID then
            set active tab index of chosen to i
            exit repeat
          end if
        end repeat
      end if
    end try
    return (winID as string) & ":" & (newID as string)
  end tell
end run
'''

SAVE_TAB = '''
on run argv
  if not (application id "com.google.Chrome" is running) then return "missing"
  set winID to item 1 of argv as integer
  set tabID to item 2 of argv as integer
  tell application id "com.google.Chrome"
    set tmpTab to tab id tabID of window id winID
    repeat 40 times
      if not loading of tmpTab then exit repeat
      delay 0.2
    end repeat
    delay 0.4
    save tmpTab in POSIX file (item 3 of argv) as "single file"
    return "saved"
  end tell
end run
'''

CLOSE_TAB = '''
on run argv
  if not (application id "com.google.Chrome" is running) then return
  set winID to item 1 of argv as integer
  set tabID to item 2 of argv as integer
  tell application id "com.google.Chrome"
    if exists (tab id tabID of window id winID) then close (tab id tabID of window id winID)
  end tell
end run
'''

def browser(script, args, timeout):
    return subprocess.run(['/usr/bin/osascript','-e',script,*args],capture_output=True,timeout=timeout)

def official(s):
    u = urlsplit(s or '')
    return u.scheme == 'https' and u.netloc == 'gemini.google.com' and re.fullmatch(r'/(?:u/\d+/)?usage/?', u.path)

class Labels(HTMLParser):
    def __init__(self):
        super().__init__(); self.skip=0; self.lines=[]; self.accounts=set(); self.login=False
    def handle_starttag(self,tag,attrs):
        if tag in ('script','style','noscript','template'): self.skip+=1
        fields=dict(attrs)
        if self.skip: return
        for name in ('aria-label','title','alt','data-tooltip'):
            label=fields.get(name) or ''
            if not re.match(r'^Google\s*(?:Account|账户|帐户|帐号|账号|帳戶|帳號|賬戶)\s*[:：]',label,re.I): continue
            addresses=re.findall(r'[\w.+-]+@[\w.-]+\.[a-z]{2,}',label,re.I|re.ASCII)
            if len(addresses)==1:
                digest=hashlib.sha256(('Quota Desk:gemini-account:v1:'+addresses[0].lower()).encode()).hexdigest()
                self.accounts.add(digest)
    def handle_endtag(self,tag):
        if tag in ('script','style','noscript','template'): self.skip=max(0,self.skip-1)
    def handle_data(self,data):
        s=data.strip()
        if self.skip or not s or len(s)>140: return
        if re.fullmatch(r'Sign in(?: to (?:Google|Gemini))?|登入|登录',s,re.I): self.login=True
        if re.fullmatch(r'(?:Google AI )?(?:Plus|Pro|Ultra)(?: \d+x)?',s,re.I) or re.match(
            r'^(?:將於|将于|重設|重置|resets?\b|目前使用量|当前(?:用量|使用量)|當前用量|每[週周]|本[週周]|current (?:session|usage)|weekly|5[ -]?(?:小时|小時|hours?)|已使用|已用|剩[餘余]|used|tokens used|remaining|\d+(?:\.\d+)?\s*%)',s,re.I):
            self.lines.append(s)

class ArchiveFailure(Exception):
    def __init__(self,status):
        self.status=status

def read_archive(path):
    if path.stat().st_size>12*1024*1024: raise ArchiveFailure(12)
    with path.open('rb') as f: doc=BytesParser(policy=email.policy.default).parse(f)
    loc=doc.get('Snapshot-Content-Location')
    if doc.get_content_type()!='multipart/related' or not loc: raise ArchiveFailure(12)
    if urlsplit(loc).hostname=='accounts.google.com': raise ArchiveFailure(11)
    if not official(loc): raise ArchiveFailure(14)
    part=next(iter(doc.iter_parts()),None)
    if not part or part.get_content_type()!='text/html' or part.get('Content-Location')!=loc: raise ArchiveFailure(12)
    parser=Labels(); parser.feed(part.get_payload(decode=True).decode(part.get_content_charset() or 'utf-8',errors='replace')); parser.close()
    lines='\n'.join(parser.lines)[:7800]
    if '%' not in lines: raise ArchiveFailure(11 if parser.login else 8)
    if not re.search('每[週周]|weekly|本[週周]',lines,re.I): raise ArchiveFailure(10)
    if len(parser.accounts)!=1: raise ArchiveFailure(9)
    return lines+'\ncapacity-subject '+next(iter(parser.accounts))

def main():
    try: tab=browser(CREATE_TAB,[],8)
    except subprocess.TimeoutExpired: return 16
    if tab.returncode: return 13 if b'-1743' in tab.stderr else 15
    ids=tab.stdout.strip().decode('ascii')
    if ids in ('missing','ambiguous'): return 3 if ids=='missing' else 5
    if not re.fullmatch(r'\d+:\d+',ids): return 15
    args=ids.split(':')
    try:
        # A cold background tab can report loading=false before the account
        # and both quota widgets hydrate. Re-save only this tab, within budget.
        deadline=time.monotonic()+36
        status=8
        with tempfile.TemporaryDirectory(prefix='quota-gemini-') as folder:
            for i in range(5):
                remaining=deadline-time.monotonic()
                if remaining<3: break
                path=Path(folder)/('usage%d.mhtml'%i)
                try: r=browser(SAVE_TAB,[*args,str(path)],min(14,remaining))
                except subprocess.TimeoutExpired:
                    status=16; continue
                if r.returncode:
                    if b'-1743' in r.stderr: return 13
                    if b'-1728' in r.stderr: return 18
                    status=12
                elif r.stdout.strip()==b'saved':
                    for _ in range(12):
                        if path.exists() and path.stat().st_size: break
                        time.sleep(.12)
                    if path.exists():
                        try:
                            print(read_archive(path));return 0
                        except ArchiveFailure as e:
                            status=e.status
                            if status==11: return status
                        except (ValueError,UnicodeError,OSError):
                            status=12
                    else: status=12
                else: status=18
                time.sleep(1.2)
        return status
    finally:
        browser(CLOSE_TAB,args,4)

if __name__=='__main__':
    try: sys.exit(main())
    except subprocess.TimeoutExpired: sys.exit(16)
    except (OSError, ValueError, subprocess.SubprocessError): sys.exit(12)
