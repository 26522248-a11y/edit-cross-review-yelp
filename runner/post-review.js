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
