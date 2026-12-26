"""Count only rendered Google Gemini activity labels in our temporary Chrome tab."""
from datetime import datetime, timedelta
import ctypes
import email.policy
import hashlib
import importlib.util
import json
import re
import subprocess
import sys
import tempfile
import time
import uuid
from email.parser import BytesParser
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qs,urlsplit

spec = importlib.util.spec_from_file_location('quota_chrome', Path(__file__).with_name('gemini-export.py'))
chrome = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chrome)

class Detail(HTMLParser):
    def __init__(self):
        super().__init__()
        self.stack=[]; self.prompt=[]; self.reply=[]; self.linked=False; self.links=set(); self.modal=False; self.stamps=[]; self.reply_regions=0
    def handle_starttag(self,tag,attrs):
        a=dict(attrs); classes=(a.get('class') or '').split()
        dialog,field= self.stack[-1][1:] if self.stack else (False,'')
        dialog=dialog or tag=='dialog' or a.get('role')=='dialog' or a.get('aria-modal')=='true'
        if dialog:
            self.modal=True
            if 'QTGV3c' in classes:field='prompt'
            if 'w8Zere' in classes:field='reply';self.reply_regions+=1
            if 'jiqmSb' in classes and not field:field='meta'
            if tag=='a':
                url=urlsplit(a.get('href') or '')
                if url.scheme=='https' and url.netloc=='gemini.google.com' and re.fullmatch(r'/(?:u/\d+/)?app/[a-zA-Z0-9_-]+/?',url.path):
                    self.linked=True;self.links.add(url._replace(query='',fragment='').geturl())
            if field=='reply' and tag in ('br','p','li','div','h1','h2','h3','pre'):self.reply.append('\n')
        if tag not in Cards.void:self.stack.append((tag,dialog,field))
    def handle_endtag(self,tag):
        for i in range(len(self.stack)-1,-1,-1):
            if self.stack[i][0]==tag:
                del self.stack[i:];return
    def handle_data(self,data):
        if self.stack and self.stack[-1][2] in ('prompt','reply'):
            getattr(self,self.stack[-1][2]).append(data)
        elif self.stack and self.stack[-1][2]=='meta' and data.strip():self.stamps.append(data.strip())

def prompted(label):
    quoted=re.fullmatch(r'提到「([\s\S]*)」',label)
    prompt=re.match(r'^(?:Prompted\s+|收到以下提示[：:]\s*|提示(?:词|詞)[：:]\s*)([\s\S]+)$',label,re.I)
    return (quoted or prompt).group(1).strip() if quoted or prompt else ''

def count_text(text):
    ascii_count=sum(ord(c)<128 for c in text)
    return len(text)-ascii_count+(ascii_count+3)//4

def detail_minute(label, observed):
    # Calendar labels and list cards are rendered in the same browser locale.
    match=re.fullmatch(r'(今天|今日|昨天|昨日|前天|(?:(\d{4})年)?\s*(\d{1,2})月\s*(\d{1,2})日?)(?:星期[一二三四五六日天])?[，,\s]*(上午|下午|晚上|清晨|凌晨|中午|早上)?\s*(\d{1,2}):(\d{2})',label)
    if not match:return None
    date,year,month,day,period,hour,minute=match.groups()
    today=datetime.fromtimestamp(observed/1000).date()
    try:
        if month:
            day=today.replace(year=int(year or today.year),month=int(month),day=int(day))
            if not year and day>today:day=day.replace(year=day.year-1)
        else:day=today-timedelta(days={'今天':0,'今日':0,'昨天':1,'昨日':1,'前天':2}[date])
    except ValueError:return None
    return day.strftime('%Y%m%d'),(period or '')+hour+':'+minute

def same_preview(preview,full):
    compact=lambda s:re.sub(r'\s+','',s)
    prefix=re.sub(r'(?:…|\.\.\.)+$','',compact(preview))
    answer=compact(full)
    return bool(prefix) and (prefix==answer or (len(prefix)>=12 and answer.startswith(prefix)))

class Cards(HTMLParser):
    void = set('area base br col embed hr img input link meta param source track wbr'.split())
    def __init__(self):
        super().__init__()
        self.stack = []
        self.rows = []
        self.current = None
    def handle_starttag(self, tag, attrs):
        if tag in self.void: return
        d = dict(attrs)
        parent = self.stack[-1] if self.stack else ('', '', '', False)
        classes = (d.get('class') or '').split()
        day = d.get('data-date') or parent[1]
        field = parent[2]
        start = 'GqCJpe' in classes and d.get('role') == 'listitem'
        if start: self.current = {'day':day, 'clock':[], 'label':[]}
        if 'QTGV3c' in classes: field = 'label'
        if 'H3Q9vf' in classes: field = 'clock'
        if tag in ('a','button','script','style'): field = ''
        self.stack.append((tag,day,field,start))
    def handle_endtag(self, tag):
        for i in range(len(self.stack)-1,-1,-1):
            if self.stack[i][0] != tag: continue
            if any(v[3] for v in self.stack[i:]) and self.current:
                if len(self.rows)<120: self.rows.append(self.current)
                self.current=None
            del self.stack[i:]
            return
    def handle_data(self, data):
        field = self.stack[-1][2] if self.stack else ''
        if self.current is not None and field: self.current[field].append(data)

def read_page(path,detail_rows=None):
    if path.stat().st_size > 20*1024*1024: return None
    with path.open('rb') as f: doc = BytesParser(policy=email.policy.default).parse(f)
    page = doc.get('Snapshot-Content-Location')
    u = urlsplit(page or '')
    if u.scheme != 'https' or u.netloc != 'myactivity.google.com' or not re.fullmatch(r'/(?:u/\d+/)?product/gemini/?',u.path): return None
    part=next(iter(doc.iter_parts()),None)
    if part is None or part.get_content_type()!='text/html' or part.get('Content-Location')!=page:return None
    html=part.get_payload(decode=True).decode(part.get_content_charset() or 'utf8',errors='replace')
    labels=chrome.Labels();labels.feed(html);labels.close()
    if len(labels.accounts)!=1:return None
    subject=next(iter(labels.accounts))
    parser=Cards();parser.feed(html);parser.close()
    if not parser.rows:return None
    rows=[];previews={}
    for row in parser.rows:
        day=row['day'];clock=' '.join(' '.join(row['clock']).split());label=''.join(row['label']).strip()
        text=prompted(label);tokens=count_text(text)
        key=json.dumps([subject,day,clock,text],separators=(',',':'),ensure_ascii=False)
        rows.append({'day':day,'clock':clock[:32],'tokens':tokens,'id':hashlib.sha256(key.encode()).hexdigest() if text else '',
                     'clipped':len(label)>=127 or bool(re.search(r'(…|\.\.\.)[」"]?$',label))})
        previews[rows[-1]['id']]=text
    data={'subject':subject,'rows':rows,'observedAt':int(time.time()*1000)}
    if detail_rows is not None:
        detail=Detail();detail.feed(html);detail.close()
        text=prompted(''.join(detail.prompt).strip())
        stamps={stamp for label in detail.stamps if (stamp:=detail_minute(label,data['observedAt']))}
        def match(r):
            clock=re.sub(r'[\s·•]','',r['clock'])
            return (r['day'],clock) in stamps and same_preview(previews.get(r['id'],''),text)
        matches=[r for r in detail_rows if match(r)]
        output=count_text(''.join(detail.reply).strip()) if detail.reply_regions==1 else 0
        data['detailState']='dialog' if not detail.modal else 'link' if not detail.linked else 'prompt' if not text else 'noanswer' if not output else 'mismatch'
        if not output and len(matches)==1 and len(detail.links)==1:
            data['_thread']={'id':matches[0]['id'],'link':next(iter(detail.links)),'prompt':text}
        if detail.linked and output>0 and text:
            data['detail']={'subject':subject,'inputTokens':count_text(text),'outputTokens':output,'turns':1,'observedAt':data['observedAt']}
            if len(matches)==1:data['detail']['eventId']=matches[0]['id']
    return data

class ThreadTurns(HTMLParser):
    def __init__(self):
        super().__init__();self.stack=[];self.turns=[]
    def handle_starttag(self,tag,attrs):
        fields=dict(attrs);classes=(fields.get('class') or '').split()
        turn,region,field=self.stack[-1][1:] if self.stack else (None,'','')
        if 'conversation-container' in classes:
            turn={'prompt':[],'reply':[],'queries':0,'responses':0};self.turns.append(turn)
        if turn is not None:
            if tag=='user-query':region='prompt';turn['queries']+=1
            if tag=='model-response':region='reply';turn['responses']+=1
            if region=='prompt' and 'query-text' in classes:field='prompt'
            if region=='reply' and tag=='message-content':field='reply'
            if tag in ('button','svg','script','style'):field=''
            if field and tag in ('br','p','li','pre','div'):turn[field].append('\n')
        if tag not in Cards.void:self.stack.append((tag,turn,region,field))
    def handle_endtag(self,tag):
        for i in range(len(self.stack)-1,-1,-1):
            if self.stack[i][0]==tag:del self.stack[i:];return
    def handle_data(self,data):
        if self.stack:
            _,turn,_,field=self.stack[-1]
            if field:turn[field].append(data)

def thread_output(html,subject,prompt):
    labels=chrome.Labels();labels.feed(html)
    if labels.accounts!={subject}:return 0
    turns=ThreadTurns();turns.feed(html)
    compact=lambda s:re.sub(r'\s+','',s)
    matches=[t for t in turns.turns if t['queries']==1 and compact(''.join(t['prompt']))==compact(prompt)]
    if len(matches)!=1 or matches[0]['responses']!=1:return 0
    return count_text(''.join(matches[0]['reply']).strip())

OPEN_THREAD = '''
on run argv
    tell application id "com.google.Chrome"
        set scratch to tab id (item 2 of argv as integer) of window id (item 1 of argv as integer)
        if URL of scratch is not (item 3 of argv) then return ""
        set URL of scratch to item 4 of argv
        return "opened"
    end tell
end run
'''

def read_thread(ids,origin,folder,ref,subject):
    target=ref['link']
    if chrome.browser(OPEN_THREAD,[*ids,origin,target],5).stdout.strip()!=b'opened':return 0
    for i in range(3):
        time.sleep(1.2)
        path=Path(folder,'thread%d.mhtml'%i)
        if chrome.browser(chrome.SAVE_TAB,[*ids,str(path)],14).returncode or not path.exists() or path.stat().st_size>20*1024*1024:continue
        with path.open('rb') as f:doc=BytesParser(policy=email.policy.default).parse(f)
        loc=doc.get('Snapshot-Content-Location') or ''
        url=urlsplit(loc); expected=urlsplit(target).path.rstrip('/').split('/')[-1]
        if url.scheme!='https' or url.netloc!='gemini.google.com' or not re.fullmatch(r'/(?:u/\d+/)?app/'+re.escape(expected)+r'/?',url.path):continue
        part=next(iter(doc.iter_parts()),None)
        if not part or part.get_content_type()!='text/html' or part.get('Content-Location')!=loc:continue
        tokens=thread_output(part.get_payload(decode=True).decode('utf8','replace'),subject,ref['prompt'])
        if tokens:return tokens
    return 0

SELECT_TAB = '''
on run argv
    tell application id "com.google.Chrome"
        set w to window id (item 1 of argv as integer)
        set scratchID to item 2 of argv as text
        set originalID to item 3 of argv as text
        set currentID to (id of active tab of w) as text
        if currentID is not originalID and currentID is not scratchID then return ""
        repeat with idx from 1 to (count of tabs of w)
            if ((id of tab idx of w) as text) is scratchID then
                set active tab index of w to idx
                return URL of tab idx of w
            end if
        end repeat
    end tell
end run
'''

def export_page(ids,path,detail_rows=None):
    status=chrome.browser(chrome.SAVE_TAB,[*ids,str(path)],16)
    if status.returncode:return None
    for _ in range(15):
        if path.exists() and path.stat().st_size>1024:break
        time.sleep(.12)
    return read_page(path,detail_rows) if path.exists() else None

def read_detail(ids,old,marker,folder,data,known,misses):
    rows=data['rows']
    cutoff=(datetime.now().date()-timedelta(days=7)).strftime('%Y%m%d')
    candidates=[i for i,r in enumerate(rows) if r['id'] and r['id'] not in known and r['day']>=cutoff]
    if not candidates:return
    index=min(candidates,key=lambda i:misses.index(rows[i]['id'])+1 if rows[i]['id'] in misses else 0)
    data['attempted']=rows[index]['id']
    ax=ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
    if not ax.AXIsProcessTrusted():return 'permission'
    target=chrome.browser(SELECT_TAB,[*ids,old],4).stdout.decode().strip()
    url=urlsplit(target)
    if url.scheme!='https' or url.netloc!='myactivity.google.com' or parse_qs(url.query).get('quota_desk') != [marker]:return 'tab'
    script=str(Path(__file__).with_name('gemini-detail.swift'))
    action=subprocess.run(['/usr/bin/swift',script,target,str(index)],capture_output=True,timeout=16)
    if action.returncode:return {13:'permission',22:'control',23:'click',24:'document'}.get(action.returncode,'reader')
    state='archive'
    for attempt in range(3):
        time.sleep(1.2)
        fresh=export_page(ids,Path(folder,'detail%d.mhtml'%attempt),rows)
        if fresh:state=fresh.get('detailState','archive')
        if attempt==2 and fresh and fresh['subject']==data['subject'] and fresh.get('_thread'):
            ref=fresh['_thread']
            output=read_thread(ids,target,folder,ref,data['subject'])
            if output:fresh['detail']={'subject':data['subject'],'inputTokens':count_text(ref['prompt']),'outputTokens':output,
                                      'turns':1,'eventId':ref['id'],'observedAt':int(time.time()*1000)}
        if fresh and fresh['subject']==data['subject'] and fresh.get('detail'):
            data['detail']=fresh['detail']
            matched=data['detail'].get('eventId')
            if not matched:return 'mismatch'
            row=next(r for r in rows if r['id']==matched)
            row.update(tokens=data['detail']['inputTokens'],outputTokens=data['detail']['outputTokens'],clipped=False)
            return
    return state

def main():
    known=set()
    if len(sys.argv)>1:
        known={x for x in json.loads(sys.argv[1]) if isinstance(x,str) and re.fullmatch(r'[a-f0-9]{64}',x)}
    misses=json.loads(sys.argv[2]) if len(sys.argv)>2 else []
    marker='activity-'+uuid.uuid4().hex
    create = chrome.CREATE_TAB.replace('"https://gemini.google.com" & originSlot & "usage"', '"https://myactivity.google.com" & originSlot & "product/gemini?quota_desk='+marker+'"')
    create=create.replace('& (newID as string)','& (newID as string) & ":" & (oldID as string)')
    tab=chrome.browser(create,[],8)
    ids=tab.stdout.strip().decode()
    if tab.returncode or not re.fullmatch(r'\d+:\d+:\d+',ids):return 3
    w,t,old=ids.split(':');args=[w,t]
    try:
        with tempfile.TemporaryDirectory(prefix='quota-gemini-activity-') as folder:
            for i in range(2):
                data=export_page(args,Path(folder,'activity%d.mhtml'%i))
                if data:
                    try:data['detailIssue']=read_detail(args,old,marker,folder,data,known,misses)
                    except subprocess.TimeoutExpired:data['detailIssue']='timeout'
                    except Exception:data['detailIssue']='reader'
                    print(json.dumps(data,separators=(',',':')));return 0
                time.sleep(.6)
        return 4
    finally:
        # Restore only if our scratch tab is still selected. The close action
        # addresses its original window/tab IDs, never an active arbitrary tab.
        try:chrome.browser(SELECT_TAB,[w,old,t],4)
        finally:chrome.browser(chrome.CLOSE_TAB,args,4)

if __name__=='__main__':
    try: sys.exit(main())
    except Exception: sys.exit(4)
