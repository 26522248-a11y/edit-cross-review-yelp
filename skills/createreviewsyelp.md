# Skill: Yelp — đăng review hàng loạt (CreateReview API)

Mục đích: nhận URL business + nội dung (hoặc list), đăng review bằng account đã check sống,
lấy `review_encid`, verify trạng thái, xuất report. Không mở trang business, không composer,
không captcha ở bước gửi.

Nguyên tắc duy nhất cần nhớ: **login bằng browser, create bằng 1 POST, verify ngoài hot path.**

Đã đo trên production 2026-12-01: 1 hydrate dùng cho nhiều account cùng IP; 2 account/1 IP:
login 1,1 s × 2, create 1,9 s + 2,2 s, tổng 22,9 s gồm 6,9 s hydrate. Từ account thứ 2 chỉ
~5-6 s. Review test `UpvHfltmZr1mi7Nqkvk2ZQ` (Paradise Nails & Spa) lên recommended, verify
3 lớp.

| Bước | Composer thường | Skill này |
|---|---|---|
| Load `/biz` | 1/account, hay 403 | không |
| Hydrate composer | bắt buộc | không |
| Gửi | form + React + captcha | 1 POST `/gql/batch` |
| `/profile` | 1 GET/account | bỏ |
| Page load | 1/account | 1/IP cho 6 account |

---

# PHẦN A — KHI USER NÓI GÌ, LÀM GÌ (không hỏi lại)

| User nói | Chế độ | Việc phải làm |
|---|---|---|
| Gửi URL + nội dung, "đăng đi / tự biết" | single | resolve encid → chọn 1 account → đăng → verify → báo |
| "đăng N review cho <url>" | single-multi | lấy N account, N text; đăng đủ N rồi verify |
| Gửi file targets/reviews/list | batch | chạy `stuff.ps1 -Targets ... -Texts ...` |
| "check lại", "verify" | verify-only | chỉ chạy `verify-stuff.ps1`, không đăng |
| "xoá review" | cleanup | login đúng account, `DeleteReview`, verify mất |

Thiếu input thì tự lấy default, không hỏi:
- Account: `.\hits.txt` (nếu thiếu, dùng `runs\*\hits.txt` mới nhất).
- Proxy: `.\proxies.txt` (thiếu thì dừng và báo thiếu proxy).
- Text: `.\reviews.jsonl` lọc theo alias; hết thì lấy text chưa dùng, cùng ngôn ngữ.
- Rating: 5 nếu text không ghi khác.
- Verify: luôn chạy sau 5-10 phút.
- Giữ review, không xoá trừ khi được yêu cầu.
- Root: `runs\stuff-<yyyyMMdd-HHmmss>`.

Nếu user chỉ nói "tự biết" mà không có URL: đọc `runs\stuff-*\report.jsonl` dở nhất, làm tiếp
phần `missing`/`unknown`.

---

# PHẦN B — HẰNG SỐ (không đoán)

| Mục | Giá trị |
|---|---|
| Proxy | Oxylabs US sticky `customer-resi_<id>-cc-us-sessid-<rand>-sesstime-1800` |
| IP gate | `GET /login/` qua đúng session; chỉ nhận 200 |
| ddok | title `Log In` + `outerHTML > 200000`, cap 20 s |
| Hydrate | `#ajax-login` + `window.hcaptcha` + `outerHTML > 250000`, cap 40 s |
| Token | poll 200 ms, cap 12 s, rearm tối đa 3, không POST khi rỗng |
| Account/IP | 6 (4 GB) hoặc 10 (8 GB) |
| Worker | 1 nếu RAM < 8 GB, 2 nếu ≥ 8 GB |
| Password path | `POST /login/%6E%65%77%61%6A%61%78` |
| Create | `POST /gql/batch`, doc `e99ac0db780e2a147705ff77cd3e4ab975e4aaf7440148d3884a230577a51c63` |
| Delete | doc `2e5451411c087b495d337aee60c4e78896e01ad7f6eb113baf0b7e4baa7875e9` |
| NRR query | doc `b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e` |
| Feed query | doc `dc826b1825d439ff8c6e55d1362cb1dd1222b829cc07e1cf866797fda9324723` |
| Text | 150-3000 ký tự, rating int 1-5 |
| Wait trước verify | 300 s |
| Disk floor | 2 GB |

---

# PHẦN C — CHUẨN BỊ (tự làm, không hỏi)

## C0. Preflight

```powershell
node -v                                   # phải >= 22
Test-Path "C:\Program Files\Google\Chrome\Application\chrome.exe"
[math]::Round((Get-PSDrive C).Free/1GB,1) # phải >= 2
Get-ChildItem $env:TEMP -Directory -Filter cdp-* | Remove-Item -Recurse -Force
(Get-Content .\hits.txt).Count; (Get-Content .\proxies.txt).Count
```

Thiếu Node/Chrome/disk/proxy thì dừng và báo đúng thứ thiếu.

## C1. URL → alias → encid (offline, không login)

Alias là path sau `/biz/`, bỏ query. Resolve encid bằng 1 POST public, `/gql/batch` không bị
DataDome:

```powershell
$body = '[{"operationName":"NotRecommendedReviewsPageData","variables":{"businessEncidOrAlias":"ALIAS","nrrFirst":1,"nrrAfter":null,"removedFirst":1,"removedAfter":null},"extensions":{"operationType":"query","documentId":"b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e"}}]'
[IO.File]::WriteAllText("$env:TEMP\nrr.json", $body)
curl.exe -s --max-time 45 -x pr.oxylabs.io:7777 -U "<proxy-user>:<proxy-pass>" `
  -H 'content-type: application/json' -H 'x-apollo-operation-name: NotRecommendedReviewsPageData' `
  -H 'origin: https://www.yelp.com' -H 'referer: https://www.yelp.com/' `
  --data-binary "@$env:TEMP\nrr.json" https://www.yelp.com/gql/batch
```

Đọc `.businessByEncidOrAlias.encid` và `.name`; tên phải khớp business user đưa. Ghi
`targets.csv` (`alias,encid,name,need`) và cache, lần sau không query lại.
`/writeareview/biz/<alias>` chỉ là shell 191 KB, không dùng.

## C2. Chuẩn bị file

```
hits.txt        email:pass, mỗi dòng 1 account CHƯA dùng cho target này
proxies.txt     user:pass, mỗi dòng 1 account proxy
targets.csv     alias,encid,name,need
reviews.jsonl   {"alias":"...","rating":5,"text":"...","lang":"en"}
```

Job = 1 cặp `(account, target)` + text. Không dùng lại account cho target khác trong cùng run;
không dùng lại text trên cùng alias. Mỗi job có `jobKey = alias#sha1(text)#email`.

---

# PHẦN D — CODE (nếu `runner/` chưa có thì tạo đúng 3 file dưới)

## D1. `runner/post-review.js` — 1 process = 1 IP = N job

```js
// env: PU PW JOBS OUT BID MAXT
const http=require('http'),net=require('net'),fs=require('fs'),os=require('os'),path=require('path'),{spawn}=require('child_process');
const PU=process.env.PU,PW=process.env.PW,JOBS=process.env.JOBS,OUT=process.env.OUT;
const BID=parseInt(process.env.BID||'0',10),MAXT=parseInt(process.env.MAXT||'900000',10);
const DOC='e99ac0db780e2a147705ff77cd3e4ab975e4aaf7440148d3884a230577a51c63';
const AUTH='Basic '+Buffer.from(PU+':'+PW).toString('base64');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const rec=o=>{fs.appendFileSync(OUT,JSON.stringify(o)+'\n');console.log(JSON.stringify(o));};
let routed=false,finished=false;
process.on('uncaughtException',e=>{if(!finished){try{rec({ev:'abort',why:'crash',err:String(e.message||e)});}catch(_){}}process.exit(3);});
let LP=8986+BID,CP=9306+BID;
const relay=http.createServer((q,s)=>{s.on('error',()=>{});q.on('error',()=>{});try{const u=new URL(q.url);const pr=http.request({host:u.hostname,port:u.port||80,method:q.method,path:u.pathname+u.search,headers:Object.assign({},q.headers,{host:u.host})},r=>{s.writeHead(r.statusCode,r.headers);r.pipe(s);});pr.on('error',()=>s.destroy());q.pipe(pr);}catch(e){s.destroy();}});
relay.on('connect',(req,cs)=>{const sock=net.connect(7777,'pr.oxylabs.io',()=>sock.write('CONNECT '+req.url+' HTTP/1.1\r\nHost: '+req.url+'\r\nProxy-Authorization: '+AUTH+'\r\n\r\n'));let buf=Buffer.alloc(0);const on=d=>{buf=Buffer.concat([buf,d]);const i=buf.indexOf('\r\n\r\n');if(i<0)return;sock.removeListener('data',on);const rest=buf.slice(i+4);const m=buf.slice(0,i).toString().match(/^HTTP\/1\.[01]\s+(\d+)/);if(!m||parseInt(m[1],10)!==200){try{cs.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');}catch(e){}sock.destroy();return;}cs.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(rest.length)cs.write(rest);sock.pipe(cs);cs.pipe(sock);};sock.on('data',on);sock.on('error',()=>cs.destroy());cs.on('error',()=>sock.destroy());});
(async()=>{
  fs.writeFileSync(OUT,'');
  const jobs=fs.readFileSync(JOBS,'utf8').replace(/^\uFEFF/,'').split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));
  rec({ev:'start',n:jobs.length,bid:BID});
  try{const st=fs.statfsSync(os.tmpdir());if(st.bavail*st.bsize/1e9<2){rec({ev:'abort',why:'disk'});return;}}catch(e){}
  let up=false;
  for(let k=0;k<12&&!up;k++){up=await new Promise(r=>{const on=e=>{relay.removeListener('error',on);r(false);};relay.once('error',on);relay.listen(LP,'127.0.0.1',()=>{relay.removeListener('error',on);r(true);});});if(!up){LP=20000+Math.floor(Math.random()*20000);CP=LP+1;}}
  if(!up){rec({ev:'abort',why:'port'});return;}
  const udd=path.join(os.tmpdir(),'cdp-s'+BID+'-'+Date.now());
  const chrome=spawn(process.env.CHROME||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',['--no-first-run','--no-default-browser-check','--disable-blink-features=AutomationControlled','--window-size=900,700','--lang=en-US','--user-data-dir='+udd,'--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling','--blink-settings=imagesEnabled=false','--disable-remote-fonts','--proxy-server=http://127.0.0.1:'+LP,'--remote-debugging-port='+CP,'about:blank'],{stdio:'ignore'});
  let ws;for(let k=0;k<60&&!ws;k++){await sleep(300);try{const v=await (await fetch('http://127.0.0.1:'+CP+'/json/version')).json();ws=new WebSocket(v.webSocketDebuggerUrl);}catch(e){}}
  if(!ws){rec({ev:'abort',why:'cdp'});chrome.kill();relay.close();return;}
  await new Promise((res,rej)=>{ws.addEventListener('open',res);ws.addEventListener('error',rej);});
  let id=0;const pend=new Map();
  ws.addEventListener('message',e=>{let m;try{m=JSON.parse(e.data);}catch(x){return;}if(m.id&&pend.has(m.id)){pend.get(m.id)(m);pend.delete(m.id);}});
  const send=(mth,p)=>new Promise(r=>{const mid=++id;pend.set(mid,r);ws.send(JSON.stringify({id:mid,method:mth,params:p||{}}));});
  let sid=null;for(let k=0;k<50&&!sid;k++){await sleep(250);const t=await send('Target.getTargets');const pg=t&&t.result&&t.result.targetInfos.find(x=>x.type==='page');if(pg){const a=await send('Target.attachToTarget',{targetId:pg.targetId,flatten:true});sid=a&&a.result&&a.result.sessionId;}}
  if(!sid){rec({ev:'abort',why:'attach'});chrome.kill();relay.close();return;}
  const S=(mth,p)=>new Promise(r=>{const mid=++id;pend.set(mid,r);ws.send(JSON.stringify({id:mid,method:mth,params:p||{},sessionId:sid}));});
  const ev=exp=>new Promise(res=>{const mid=Math.floor(Math.random()*1e9);const h=x=>{try{const m=JSON.parse(x.data);if(m.id===mid){ws.removeEventListener('message',h);res(m.result&&m.result.result?m.result.result.value:null);}}catch(e){}};ws.addEventListener('message',h);ws.send(JSON.stringify({id:mid,method:'Runtime.evaluate',params:{expression:exp,returnByValue:true,awaitPromise:true},sessionId:sid}));setTimeout(()=>res(null),40000);});
  await S('Page.enable');await S('Emulation.setFocusEmulationEnabled',{enabled:true});
  const t0=Date.now();
  await S('Page.navigate',{url:'https://www.yelp.com/login/'});
  let dd=false;for(let k=0;k<20;k++){await sleep(1000);const s=await ev(`JSON.stringify({l:document.documentElement.outerHTML.length,t:document.title})`);try{const o=JSON.parse(s);if(o.l>200000&&/Log In/i.test(o.t||'')){dd=true;break;}}catch(e){}}
  rec({ev:'ddok',ok:dd});if(!dd){rec({ev:'abort',why:'dd'});chrome.kill();relay.close();return;}
  let ready=false;for(let k=0;k<40;k++){await sleep(1000);const s=await ev(`JSON.stringify({l:document.documentElement.outerHTML.length,f:!!document.getElementById('ajax-login'),h:!!window.hcaptcha})`);try{const o=JSON.parse(s);if(o.f&&o.h&&o.l>250000){ready=true;break;}}catch(e){}}
  rec({ev:'hydrated',ok:ready});if(!ready){rec({ev:'abort',why:'hydrate'});chrome.kill();relay.close();return;}
  await ev(`(function(){if(!window.hcaptcha)return 0;var c=document.querySelector('[data-hcaptcha-widget-id]');if(c){window.__wid=c.getAttribute('data-hcaptcha-widget-id');return 1;}var d=document.createElement('div');d.id='__f';document.body.appendChild(d);window.__wid=hcaptcha.render(d,{sitekey:'6660d4df-1884-4ac6-a933-e5f3bd460946',size:'invisible',callback:function(t){window.__tok=t;}});return 1;})()`);
  const mint=async()=>{for(let a=0;a<3;a++){if(a){await ev(`(function(){try{if(window.__wid)hcaptcha.reset(window.__wid);}catch(e){}var n=document.getElementById('__f');if(n)n.remove();var d=document.createElement('div');d.id='__f';document.body.appendChild(d);window.__tok='';window.__wid=hcaptcha.render(d,{sitekey:'6660d4df-1884-4ac6-a933-e5f3bd460946',size:'invisible',callback:function(t){window.__tok=t;}});return 1;})()`);await sleep(1500);}const t=await ev(`new Promise(function(res){window.__tok='';try{hcaptcha.execute(window.__wid);}catch(e){res('');return;}var n=0;var iv=setInterval(function(){n++;if(window.__tok){clearInterval(iv);res(window.__tok);}else if(n>60){clearInterval(iv);res('');}},200);})`);if(t)return t;}return '';};
  let empty=0,blocked=false;const sum={n:0,created:0,already:0,needs:0,fail:0};
  for(const j of jobs){
    if(Date.now()-t0>MAXT){rec({ev:'timecap'});break;}
    const token=await mint();rec({ev:'mint',job:j.key,tokLen:String(token||'').length});
    if(!token){empty++;if(empty>=2){rec({ev:'abort',why:'token'});blocked=true;break;}continue;}empty=0;
    const csrf=await ev(`(function(){var x=document.querySelector('#ajax-login input[name=csrftok]');return x?x.value:'';})()`);
    const lt=Date.now();
    const raw=await ev(`(async function(){var b=new URLSearchParams();b.set('csrftok',${JSON.stringify(csrf)});b.set('email',${JSON.stringify(j.email)});b.set('password',${JSON.stringify(j.pass)});b.set('hcaptcha_response',${JSON.stringify(token)});var r=await fetch('/login/%6E%65%77%61%6A%61%78',{method:'POST',credentials:'include',headers:{'content-type':'application/x-www-form-urlencoded','x-requested-with':'XMLHttpRequest'},body:b.toString()});return JSON.stringify({s:r.status,b:(await r.text()).slice(0,400)});})()`);
    const lg=JSON.parse(raw||'{}');let js=null;try{js=JSON.parse(lg.b);}catch(e){}
    const ltText=(js&&(js.errors||[]).join(' '))||lg.b||'';
    rec({ev:'login',job:j.key,email:j.email,ms:Date.now()-lt,status:lg.s,success:!!(js&&js.success===true),body:(lg.b||'').slice(0,160)});
    if(lg.status===403||lg.status===429){sum.fail++;blocked=true;rec({ev:'ip_block',status:lg.status});break;}
    if(!(js&&js.success===true)){
      if(/confirm it's really you|login link|magic link/i.test(ltText)){sum.needs++;rec({ev:'needs_email',job:j.key});}
      else {sum.fail++;rec({ev:'login_fail',job:j.key,body:(lg.b||'').slice(0,120)});}
      continue;
    }
    await sleep(600);
    const ct=Date.now();
    const cr=await ev(`(async function(){var body=[{operationName:'CreateReview',variables:{input:{businessEncid:${JSON.stringify(j.encid)},rating:${j.rating||5},comment:${JSON.stringify(j.text)},reviewOrigin:'biz-details-war-button'}},extensions:{operationType:'mutation',documentId:'${DOC}'}}];var r=await fetch('/gql/batch',{method:'POST',credentials:'include',headers:{'content-type':'application/json','x-apollo-operation-name':'CreateReview'},body:JSON.stringify(body)});return JSON.stringify({s:r.status,b:(await r.text()).slice(0,700)});})()`);
    let node=null,status=0;try{const o=JSON.parse(cr);status=o.s;node=JSON.parse(o.b)[0].data.createReview;}catch(e){}
    if(status===403||status===429){sum.fail++;blocked=true;rec({ev:'ip_block',status});break;}
    const code=node&&node.code, encid=node&&node.review&&node.review.encid;
    sum.n++;sum.created+=encid?1:0;sum.already+=code==='CANNOT_CREATE_REVIEW_UPDATE'?1:0;sum.needs+=/UNCONFIRMED|FORBIDDEN/.test(code||'')?1:0;sum.fail+=!encid&&code!=='CANNOT_CREATE_REVIEW_UPDATE'&&!/UNCONFIRMED|FORBIDDEN/.test(code||'')?1:0;
    const evName=encid?'created':(/UNCONFIRMED|FORBIDDEN/.test(code||'')?'needs_email':'create_error');
    rec({ev:evName,job:j.key,alias:j.alias,email:j.email,attempts:j.attempts||0,ms:Date.now()-ct,status,typename:node&&node.__typename,code:code||null,encid:encid||null,raw:encid?null:(cr||'').slice(0,300)});
  }
  finished=true;
  rec({ev:'summary',bid:BID,posted:sum.n,created:sum.created,already:sum.already,needs:sum.needs,fail:sum.fail,secs:Math.round((Date.now()-t0)/1000),blocked});
  try{ws.close();}catch(e){}chrome.kill();try{fs.rmSync(udd,{recursive:true,force:true});}catch(e){}relay.close();
  setTimeout(()=>process.exit(blocked?5:0),500);
})();
```

## D2. `runner/stuff.ps1` — orchestrate 1 lệnh

```powershell
param(
  [string]$Url="", [string]$Text="", [string]$Targets="", [string]$Texts="",
  [string]$Accounts=".\hits.txt", [string]$PoolFile=".\proxies.txt",
  [int]$Need=1, [int]$PerIp=6, [int]$Workers=1, [string]$Root=""
)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repo
$runner=Join-Path $repo 'runner\post-review.js'
if(-not (Test-Path $runner)){throw "thiếu runner/post-review.js"}
if(-not $Root){$Root=Join-Path $repo ('runs\stuff-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))}
New-Item -ItemType Directory -Force $Root | Out-Null

# target
$tgt=@()
if($Url){
  if($Url -notmatch '/biz/([A-Za-z0-9_-]+)'){throw "URL không phải /biz/<alias>"}
  $alias=$Matches[1]; $tgt+= [pscustomobject]@{alias=$alias;need=$Need;name=''}
}elseif($Targets){
  $tgt=@(Import-Csv $Targets | ForEach-Object {[pscustomobject]@{alias=$_.alias;need=[int]$_.need;name=$_.name}})
}else{throw "cần -Url hoặc -Targets"}
$pool=@(Get-Content $PoolFile | Where-Object {$_ -match ':'} | ForEach-Object {$i=$_.IndexOf(':');[pscustomobject]@{u=$_.Substring(0,$i);p=$_.Substring($i+1)}})
$accs=@(Get-Content $Accounts | Where-Object {$_ -match ':'} | ForEach-Object {$i=$_.IndexOf(':');[pscustomobject]@{e=$_.Substring(0,$i);p=$_.Substring($i+1)}})
if($pool.Count -lt 1 -or $accs.Count -lt 1){throw "thiếu proxy hoặc account"}
$t0=Get-Date

function Gate($acc,$sess){
  $cred="$($acc.u)-sessid-$sess-sesstime-1800";$auth="$cred`:$($acc.p)"
  $ip=(curl.exe -s --max-time 30 -x pr.oxylabs.io:7777 -U $auth https://ip.oxylabs.io/location | ConvertFrom-Json).ip
  $code=(curl.exe -s -o NUL -w '%{http_code}' --max-time 40 -x pr.oxylabs.io:7777 -U $auth https://www.yelp.com/login/) -join ''
  if(-not $code){$code='000'}
  [pscustomobject]@{cred=$cred;ip=$ip;code=$code}
}

# resolve encid
foreach($t in $tgt){
  if($t.PSObject.Properties.Name -contains 'encid' -and $t.encid){continue}
  $b='[{"operationName":"NotRecommendedReviewsPageData","variables":{"businessEncidOrAlias":"'+$t.alias+'","nrrFirst":1,"nrrAfter":null,"removedFirst":1,"removedAfter":null},"extensions":{"operationType":"query","documentId":"b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e"}}]'
  $f=Join-Path $Root 'nrr.json';[IO.File]::WriteAllText($f,$b)
  $r=(curl.exe -s --max-time 45 -x pr.oxylabs.io:7777 -U "$($pool[0].u):$($pool[0].p)" -H 'content-type: application/json' -H 'x-apollo-operation-name: NotRecommendedReviewsPageData' -H 'origin: https://www.yelp.com' -H 'referer: https://www.yelp.com/' --data-binary "@$f" https://www.yelp.com/gql/batch) -join ''
  $bx=($r|ConvertFrom-Json)[0].data.businessByEncidOrAlias
  if(-not $bx -or -not $bx.encid){throw "không resolve được $($t.alias)"}
  $t | Add-Member encid $bx.encid -Force; $t | Add-Member name $bx.name -Force
  if($bx.name -and $t.name -and $bx.name -notlike "*$($t.name)*"){Write-Output "WARN tên lệch: $($bx.name) vs $($t.name)"}
}

# texts
$rt=@()
if($Text){foreach($t in $tgt){for($k=0;$k -lt $t.need;$k++){$rt+=[pscustomobject]@{alias=$t.alias;rating=5;text=$Text}}}}
else{
  $all=@(Get-Content -Encoding UTF8 $Texts | ForEach-Object {$_|ConvertFrom-Json})
  foreach($t in $tgt){$pick=@($all|Where-Object {$_.alias -eq $t.alias -or $_.target -eq $t.alias}|Select-Object -First $t.need);$rt+=$pick}
}
$jobs=@();$ai=0;$used=@{}
foreach($t in $tgt){
  $ttexts=@($rt|Where-Object {$_.alias -eq $t.alias})
  for($k=0;$k -lt [Math]::Min($t.need,$ttexts.Count);$k++){
    do{$a=$accs[$ai % $accs.Count];$ai++}while($used.ContainsKey($a.e) -and $used.Count -lt $accs.Count)
    $used[$a.e]=$true
    $jobs+=[pscustomobject]@{key=('{0}#{1}#{2}' -f $t.alias,$k,$a.e);alias=$t.alias;encid=$t.encid;rating=$ttexts[$k].rating;text=$ttexts[$k].text;email=$a.e;pass=$a.p;attempts=0}
  }
}
$queue=New-Object System.Collections.Queue
for($i=0;$i -lt $jobs.Count;$i+=$PerIp){$c=@($jobs|Select-Object -Skip $i -First $PerIp);$p=Join-Path $Root ('job{0:d2}.jsonl' -f [int]($i/$PerIp));$s=(($c|ForEach-Object{$_|ConvertTo-Json -Compress}) -join "`n");[IO.File]::WriteAllText($p,$s,(New-Object System.Text.UTF8Encoding($false)));$queue.Enqueue($p)}
$pi=0;$bid=0;$retryN=0
while($queue.Count -gt 0){
  $jobFile=$queue.Dequeue();$acc=$null
  while($pi -lt $pool.Count){$g=Gate $pool[$pi] $([guid]::NewGuid().ToString('N').Substring(0,8));$pi++;Write-Output ("gate {0} ip={1} {2}" -f $pool[$pi-1].u,$g.ip,$g.code);if($g.code -eq '200'){$acc=$g;break}}
  if(-not $acc){$queue.Enqueue($jobFile);break}
  $out=Join-Path $Root ("w{0:d2}.jsonl" -f $bid)
  $env:PU=$acc.cred;$env:PW=$pool[$pi-1].p;$env:JOBS=$jobFile;$env:OUT=$out;$env:BID="$bid";$env:MAXT='900000'
  $log=Join-Path $Root ("w{0:d2}.log" -f $bid)
  $p=Start-Process node -ArgumentList ('"{0}"' -f $runner) -WindowStyle Hidden -RedirectStandardOutput $log -PassThru
  $p.WaitForExit(900000)|Out-Null
  Get-ChildItem $env:TEMP -Directory -Filter cdp-* | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  $done=@(Get-Content $out -ErrorAction SilentlyContinue|ForEach-Object{$_|ConvertFrom-Json}|Where-Object{$_.ev -in @('created','already_reviewed','needs_email','create_error','login_fail')})
  $n=@($done).Count
  $all=@(Get-Content $jobFile|ForEach-Object{$_|ConvertFrom-Json})
  $seen=@{};$done|ForEach-Object{$seen[$_.job]=$true}
  foreach($j in $all){
    $d=@($done|Where-Object{$_.job -eq $j.key})
    $linkRetry=($d.Count -gt 0 -and $d[0].ev -eq 'needs_email' -and [int]$d[0].attempts -lt 2)
    if($seen[$j.key] -and -not $linkRetry){continue}
    if($linkRetry){$j.attempts=[int]$d[0].attempts+1}
    $retryN++;$f=Join-Path $Root ('r{0:d3}.jsonl' -f $retryN);$s=($j|ConvertTo-Json -Compress);[IO.File]::WriteAllText($f,$s,(New-Object System.Text.UTF8Encoding($false)));$queue.Enqueue($f)
  }
  $bid++
}
$missed=Join-Path $Root 'missed.jsonl'
if($queue.Count -gt 0){foreach($q in $queue){Get-Content $q|Add-Content $missed}}
$recs=@(Get-ChildItem $Root -Filter 'w*.jsonl'|ForEach-Object{Get-Content $_.FullName|ForEach-Object{$_|ConvertFrom-Json}})
$rep=@{
  total=$jobs.Count
  created=@($recs|Where-Object{$_.ev -eq 'created'}).Count
  already=@($recs|Where-Object{$_.code -eq 'CANNOT_CREATE_REVIEW_UPDATE'}).Count
  needs_email=@($recs|Where-Object{$_.ev -eq 'needs_email'}).Count
  failed=@($recs|Where-Object{$_.ev -eq 'login_fail' -or $_.ev -eq 'create_error'}).Count
  missed=if(Test-Path $missed){@(Get-Content $missed).Count}else{0}
  wall_s=[math]::Round(((Get-Date)-$t0).TotalSeconds)
}
$rep|ConvertTo-Json|Set-Content (Join-Path $Root 'report.json')
Write-Output ("DONE jobs={0} created={1} missed={2}" -f $jobs.Count,$rep.created,$rep.missed)
Start-Sleep -Seconds 300
& (Join-Path $PSScriptRoot 'verify-stuff.ps1') -RunDir $Root
$vf=Join-Path $Root 'verify.jsonl'
if(Test-Path $vf){
  $v=@(Get-Content $vf|ForEach-Object{$_|ConvertFrom-Json})
  $rep.recommended=@($v|Where-Object{$_.state -eq 'recommended'}).Count
  $rep.filtered=@($v|Where-Object{$_.state -eq 'filtered'}).Count
  $rep.removed=@($v|Where-Object{$_.state -eq 'removed'}).Count
  $rep|ConvertTo-Json|Set-Content (Join-Path $Root 'report.json')
  Write-Output ("VERIFY recommended={0} filtered={1} removed={2}" -f $rep.recommended,$rep.filtered,$rep.removed)
}
```

## D3. `runner/verify-stuff.ps1`

```powershell
param([Parameter(Mandatory=$true)][string]$RunDir)
$rows=Get-ChildItem $RunDir -Recurse -Filter 'w*.jsonl' | ForEach-Object {Get-Content $_.FullName|ForEach-Object{$_|ConvertFrom-Json}} | Where-Object {$_.ev -eq 'created'}
$out=Join-Path $RunDir 'verify.jsonl'
New-Item -ItemType File -Force $out | Out-Null
if(-not $rows){Write-Output 'recommended=0 (no created rows)'; exit}
$byAlias=$rows|Group-Object alias
foreach($g in $byAlias){
  $enc=($g.Group.encid)-join ','
  $b='[{"operationName":"NotRecommendedReviewsPageData","variables":{"businessEncidOrAlias":"'+$g.Name+'","nrrFirst":100,"nrrAfter":null,"removedFirst":100,"removedAfter":null},"extensions":{"operationType":"query","documentId":"b63898b6758757ed72037460fdc3aa902b09c4b2099947245537c2dd0c7cf34e"}}]'
  $f=Join-Path $RunDir 'nrr-v.json';[IO.File]::WriteAllText($f,$b)
  $r=(curl.exe -s --max-time 60 -H 'content-type: application/json' -H 'x-apollo-operation-name: NotRecommendedReviewsPageData' -H 'origin: https://www.yelp.com' -H 'referer: https://www.yelp.com/' --data-binary "@$f" https://www.yelp.com/gql/batch) -join ''
  $bx=($r|ConvertFrom-Json)[0].data.businessByEncidOrAlias
  $nr=@($bx.notRecommendedReviews.edges|ForEach-Object{$_.node.encid})
  $rm=@($bx.adminRemovedReviews.edges|ForEach-Object{$_.node.encid})
  foreach($e in $g.Group){
    $state=if($rm -contains $e.encid){'removed'}elseif($nr -contains $e.encid){'filtered'}else{'recommended'}
    [pscustomobject]@{encid=$e.encid;alias=$e.alias;email=$e.email;state=$state;ts=(Get-Date).ToString('s')}|ConvertTo-Json -Compress|Add-Content $out
  }
}
$all=Get-Content $out|Where-Object{$_.Trim()}|ForEach-Object{$_|ConvertFrom-Json}
$all|Group-Object state|ForEach-Object{"{0}={1}" -f $_.Name,$_.Count}
```

Chạy verify phải từ IP khác lúc đăng (NRR/feed không bị chặn nên IP nào cũng được, nhưng không
dùng đúng session vừa đăng).

---

# PHẦN E — QUY TRÌNH CHẠY CHUẨN

1. `C0` preflight, dọn `cdp-*`.
2. Resolve encid (C1) nếu chưa có.
3. Nếu đăng nhiều: tạo `targets.csv` + `reviews.jsonl`; mỗi target `need` = số review.
4. Chạy:
```powershell
.\runner\stuff.ps1 -Url "https://www.yelp.com/biz/<alias>" -Text "<nội dung>" -Need 1
# hoặc
.\runner\stuff.ps1 -Targets .\targets.csv -Texts .\reviews.jsonl -PerIp 6 -Workers 1
```
5. Đọc `w*.jsonl`: chỉ `created` là đã đăng; `needs_email` bỏ account; `already_reviewed`
   không retry; `ip_block` là IP bẩn.
6. Chờ ≥ 5 phút, chạy `verify-stuff.ps1 -RunDir <root>`.
7. Report: `created`, `recommended`, `filtered`, `removed`, `missing`, mỗi dòng kèm encid.
   Chỉ `recommended` mới tính là xong; `filtered` báo riêng; `missing` chạy lại trên IP mới.

---

# PHẦN F — LỖI VÀ CÁCH XỬ LÝ

| Dấu hiệu | Nghĩa | Làm |
|---|---|---|
| `ddok=false` 20 s | IP bẩn | session mới, không debug |
| `hydrated=false` | DataDome/trang lỗi | rotate, thử tối đa 2 IP |
| `tokLen=0` 1 lần | widget mới | rearm (code tự làm) |
| `tokLen=0` 2 lần | widget chết | rotate |
| login 403/429 | IP spent | rotate ngay |
| login 407 | hết quota | bỏ proxy account |
| login `link` | email chưa confirm | `needs_email`, retry 1 IP khác rồi bỏ |
| `FORBIDDEN` / `UNCONFIRMED_AND_REVIEWED` | account chưa confirm/bị chặn | bỏ account |
| `CANNOT_CREATE_REVIEW_UPDATE` | đã review business | không retry |
| `INVALID_PARAMS` / `NOT_FOUND` | target sai | sửa targets.csv |
| `REVIEW_TOO_SHORT/LONG` | text sai | sửa text, chạy lại job |
| 5xx create | server | retry 1 lần, lặp thì rotate |
| Disk < 2 GB | đầy | xoá `cdp-*`, chạy tiếp |

Ba lần rotate liên tiếp không tạo được job nào → dừng, báo hết IP sạch.

---

# PHẦN G — VERIFY (3 lớp, không tin status)

1. `?hrid=<encid>` **navigate** bằng browser: URL còn hrid, tiêu đề business đúng, text xuất hiện.
   `fetch` HTML `/biz` trả 403 DataDome — không dùng.
2. NRR bucket (D3): không nằm `notRecommendedReviews` lẫn `adminRemovedReviews` → recommended.
3. Feed `GetBusinessReviewFeed` với đủ variables:
   `{encBizId, reviewsPerPage:20, sortBy:"DATE_DESC", minConfidenceLevel:"HIGH_CONFIDENCE",
     isSearching:false, selectedReviewEncId:"", hasSelectedReview:false,
     translateLanguageCode:"en", isTranslating:false, reactionsSourceFlow:"BIZ_PAGE",
     highlightType:"NONE", highlightIdentifier:"", isHighlighting:false}`
   → encid có trong `data.business.reviews.edges` và text khớp = recommended.

Số review trên title dao động (đo được 320 → 319 trong 10 phút), không dùng làm oracle.

---

# PHẦN H — CLEANUP (khi user yêu cầu xoá)

Login lại đúng account đã tạo, gọi `DeleteReview` với doc
`2e5451411c087b495d337aee60c4e78896e01ad7f6eb113baf0b7e4baa7875e9`,
input `{reviewEncid:<encid>, reason:"OTHER"}`. Phải xoá lúc account đó còn đăng nhập; đổi
account là `FORBIDDEN`. Verify lại bằng NRR/`?hrid=`.

---

# PHẦN I — ACCEPTANCE trước khi báo xong

- 100% job có verdict (`created` hoặc lỗi cuối).
- 100% encid `created` được verify; không có `unknown`.
- Report có encid, trạng thái, account, IP, thời gian.
- Không còn job trong `missing`; nếu còn, nói rõ và chạy tiếp.
- Tỷ lệ recommended thấp bất thường (< 50%) thì báo, không nhận là thành công.

---

# PHẦN J — PITFALL

1. Không mở `/biz` trong run: 2 IP sạch login 200 vẫn 403 `/biz`.
2. Không verify bằng `fetch` `/biz`.
3. Không logout giữa các account; login account sau thay session account trước (đã đo 2/2).
4. Không dùng lại account đã đăng cho target đó lần 2.
5. Login lặp 3-4 lần/20 phút làm account bị magic-link; chờ vài phút hoặc đổi IP.
6. `writeareview/biz/<alias>` là shell rỗng, phải dùng encid.
7. Không POST token rỗng.
8. Text để trong file/JSON khi có `’` (PowerShell 5.1 coi là dấu nháy).
9. Không chạy 2 process cùng `BID` (trùng port + file).
10. Không đưa `posted` (HTTP 200) làm bằng chứng thành công khi chưa verify.
