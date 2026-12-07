import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createApp,listen} from '../server.js';
import {liveSearch,Problem,upstreamError} from '../zhihu.js';
import { demoSets } from '../mock.js';
import { lakeQuestions, publishedCase } from '../public/examples.mjs';
import { createAuditor } from '../audit.mjs';

// 所有检索均在隔离测试进程中运行。没有真实凭证和外部检索。
delete process.env.ZHIHU_ACCESS_SECRET;
const output=new URL('../test-output/',import.meta.url);
await mkdir(output,{recursive:true});
const profile=await mkdtemp(join(tmpdir(),'gouchen-browser-'));
const checkOriginal=process.argv.includes('--verify-case-source');
const originalChecks=[];
const executable=process.env.CHROME_PATH || (process.platform==='win32'?
  'C:/Program Files/Google/Chrome/Application/chrome.exe':'chromium');
const chrome=spawn(executable,['--headless','--no-first-run','--disable-background-networking','--disable-extensions',
  ...(checkOriginal?[]:['--no-proxy-server','--host-resolver-rules=MAP *.zhihu.com ~NOTFOUND, MAP *.apple.com ~NOTFOUND']),'--user-data-dir='+profile,
  '--remote-debugging-port=0','about:blank'],{windowsHide:true,stdio:'ignore'});
const exited=new Promise(resolve=>{chrome.once('exit',resolve);chrome.once('error',resolve);});
let socket;
async function session() {
  let port;
  for (let i=0;i<100 && !port;i++) {
    try {port=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];}
    catch {await delay(80);}
  }
  assert(port,'无法启动所选 Chrome');
  const host='http://127.0.0.1:'+port;
  const version=(await (await fetch(host+'/json/version')).json()).Browser;
  const target=(await (await fetch(host+'/json/list')).json()).find(t=>t.type==='page');
  socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r,j)=>{socket.addEventListener('open',r,{once:true});socket.addEventListener('error',j,{once:true});});
  const pending=new Map(), requests=[], exceptions=[], consoleErrors=[], canceled=[];
  let seq=0;
  socket.addEventListener('message',({data})=>{
    const m=JSON.parse(data);
    if (m.method==='Network.requestWillBeSent') requests.push(m.params.request.url);
    if (m.method==='Network.loadingFailed' && m.params.canceled) canceled.push(m.params.requestId);
    if (m.method==='Runtime.exceptionThrown') exceptions.push(m.params.exceptionDetails.text);
    if (m.method==='Runtime.consoleAPICalled' && m.params.type==='error') consoleErrors.push(m.params.args.map(arg=>arg.value ?? arg.description));
    const slot=pending.get(m.id);
    if (slot) {
      pending.delete(m.id);clearTimeout(slot.timer);
      if (m.error) slot.reject(new Error(m.error.message));else slot.resolve(m.result);
    }
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++seq;
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('Chrome 超时 '+method));},5000);
    pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));
  });
  const read=async expression=>{
    const r=await send('Runtime.evaluate',{expression,returnByValue:true});
    assert(!r.exceptionDetails,'页面表达式执行失败');
    return r.result.value;
  };
  const wait=async expression=>{
    for(let i=0;i<100;i++){if(await read(expression))return;await delay(35);}
    throw Error('页面未达到预期状态 '+expression);
  };
  for(const domain of ['Runtime','Page','Network']) await send(domain+'.enable');
  return {send,read,wait,requests,exceptions,consoleErrors,canceled,version};
}

async function verify(browser,width,height) {
  let scenario='model', lastQuestion, releaseOld, oldSignal;
  const snapshot=JSON.parse(await readFile(new URL('../samples/zhihu-live-acceptance-20261202-124735-130.json',import.meta.url),'utf8'));
  const verified=[
    {rank:4, condition:'Java 21', pattern:/这个特性很爽[^。]+。/, conclusion:'同步块内阻塞 I/O 会占住载体线程。'},
    {rank:5, condition:'JDK 24', pattern:/在 JDK 21 和 22[^。]+。/, conclusion:'同步块内阻塞时可以卸载。'}
  ];
  const sourceRows=snapshot.rows.map(row=>({Title:row.title,AuthorName:'回放样本',Url:row.url,
    ContentText:row.summary+(row.rank===4?' <img src=x onerror=alert(1)> List<T>':'')}));
  const stressQuote='在 JDK 25 下，如果启用此参数，可以使用该测试路径。';
  const stressRows=sourceRows.map((row,index)=>({
    ...row, Title:'标题'+'VeryLongUnbrokenTitle'.repeat(28)+'<img src=x onerror=alert(1)>',
    AuthorName:'AuthorWithoutSpaces'.repeat(20),
    Url:index===3?'https://www.zhihu.com.invalid/question/123/answer/456':row.Url,
    ContentText:index===5?stressQuote:row.ContentText
  }));
  const modelAudit=createAuditor({env:{LLM_API_KEY:'test-fixture',LLM_MODEL:'fixture'},request:async (url,options)=>{
    if (scenario==='bad-json') return {ok:true,json:async()=>({choices:[{message:{content:'错误 JSON'}}]})};
    const input=JSON.parse(JSON.parse(options.body).messages[1].content);
    if (input.quote) {
      assert(input.quote.startsWith('在 JDK 21 和 22'));
      assert.equal(input.condition,'已升级到新运行时');
      const exact_quote = input.question.includes('吞吐量') ? '每秒新增一万次请求。' : input.quote;
      return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({exact_quote})}}]})};
    }
    const groups=scenario==='stress' ? [...verified,{
      rank:6,condition:'JDK 25 '+ 'LongCondition'.repeat(4),pattern:/在 JDK 25 下[^。]+。/,conclusion:'边界说明'.repeat(28)
    }] : verified;
    const reply={
      items:input.items.map(({id,summary})=>{
        const match=groups.find(row=>row.rank===id);
        if (id===2) return {id,has_evidence:true,condition:'JDK 24',conclusion:'伪造',exact_quote:'JDK 24 虚构引文',relevance_score:100};
        if (!match) return {id,has_evidence:false};
        return {id,has_evidence:true,condition:id===5?'已升级到新运行时':match.condition,conclusion:match.conclusion,
          exact_quote:summary.match(match.pattern)[0],relevance_score:id===5?95:85};
      }),
      condition_pills:['Java 21','JDK 24'],
      divergence_groups:groups.map(item=>({condition_label:item.condition,stance_summary:item.conclusion,item_ids:[item.rank,2]}))
    };
    return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(reply)}}]})};
  }});
  const ruleAudit=createAuditor({env:{}});
  const audit=(question,rows,options)=>(scenario==='no-model-key'?ruleAudit:modelAudit)(question,rows,options);
  audit.followUp=modelAudit.followUp;
  const server=createApp({audit,limit:32,search:async (query,{signal})=>{
    lastQuestion=query;
    if (scenario==='config') return liveSearch(query);
    if (scenario==='limit') throw upstreamError(429);
    if (scenario==='upstream') throw upstreamError(500);
    if (scenario==='timeout') throw new Problem(504,'TIMEOUT','知乎接口超时。');
    if (scenario==='stress') return stressRows;
    if (scenario==='race' && query==='第一轮慢检索') {
      oldSignal=signal;
      return new Promise(resolve=>{releaseOld=()=>resolve([]);});
    }
    if (scenario==='empty') return [];
    if (scenario==='insufficient') return [{Title:'维修笔记',AuthorName:'测试',ContentText:'请查看说明书。',Url:'https://zhuanlan.zhihu.com/p/123'}];
    if (scenario==='bad-json' || scenario==='no-model-key') return demoSets.find(set=>set.id==='jdk').items;
    return sourceRows;
  }});
  const url=await listen(server);
  const {send,read,wait}=browser;
  const touch=width<500;
  const click=async (selector,scroll=true)=>{
    const coords=await read('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if('+scroll+')e.scrollIntoView({block:"center",behavior:"instant"});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
    if(touch) {
      await send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[coords]});
      await send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    } else {
      await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...coords});
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...coords});
    }
  };
  const fill=async(selector,value)=>{
    await click(selector);
    await read('document.querySelector('+JSON.stringify(selector)+').select()');
    await send('Input.insertText',{text:value});
  };
  const snap=async name=>{
    const result=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await writeFile(new URL(width+'-'+name+'.png',output),Buffer.from(result.data,'base64'));
  };
  async function popup(selector, expected, verifyText) {
    assert.equal(await read('document.querySelector('+JSON.stringify(selector)+').href'),expected);
    const before=new Set((await send('Target.getTargets')).targetInfos.map(tab=>tab.targetId));
    await click(selector);
    let target;
    for (let i=0;i<80 && !target;i++) {
      const {targetInfos}=await send('Target.getTargets');
      target=targetInfos.find(tab=>tab.type==='page' && !before.has(tab.targetId));
      if (!target) await delay(30);
    }
    assert(target,'原文没有打开预期的知乎地址');
    try {
      if (!checkOriginal || !verifyText) return;
      const endpoint='http://'+new URL(socket.url).host+'/json/list';
      const tab=(await (await fetch(endpoint)).json()).find(t=>t.id===target.targetId);
      const page=new WebSocket(tab.webSocketDebuggerUrl);
      try {
        await new Promise((ok,fail)=>{page.onopen=ok;page.onerror=fail;});
        let id=0;
        const call=(method,params)=>new Promise((ok,fail)=>{
          const current=++id, timer=setTimeout(()=>fail(Error('原文标签页未响应')),8000);
          page.onmessage=({data})=>{
            const reply=JSON.parse(data);
            if(reply.id!==current)return;
            clearTimeout(timer);
            if(reply.error)fail(Error(reply.error.message));else ok(reply.result);
          };
          page.send(JSON.stringify({id:current,method,params}));
        });
        await call('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:touch});
        let status;
        for(let i=0;i<40;i++){
          const value=await call('Runtime.evaluate',{returnByValue:true,expression:`(()=>{
            const body=document.body?.innerText||'';
            return {verified:location.href===${JSON.stringify(expected)} && body.includes(${JSON.stringify(verifyText)}),
              url:location.href,document:document.documentURI,title:document.title,
              status:performance.getEntriesByType('navigation')[0]?.responseStatus,
              note:body.slice(0,140)};
          })()`});
          status=value.result.value;
          if(status.verified||status.document.startsWith('chrome-error:')||status.status>=400)break;
          await delay(300);
        }
        const observation={viewport:width+'×'+height,requested:expected,finalUrl:status.url,
          title:status.title,httpStatus:status.status,quoteVisible:status.verified};
        originalChecks.push(observation);
        console.log('原文实际到达',JSON.stringify(observation));
      } finally {page.close();}
    } finally {await send('Target.closeTarget',{targetId:target.targetId});}
  }

  try {
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:touch});
    await send('Emulation.setTouchEmulationEnabled',{enabled:touch,maxTouchPoints:1});
    const counter=await send('Page.addScriptToEvaluateOnNewDocument',{source:`window.snowFrames=0;
      window.plucks=0;
      window.hookTip=null;
      const arc=CanvasRenderingContext2D.prototype.arc, fill=CanvasRenderingContext2D.prototype.fill;
      CanvasRenderingContext2D.prototype.arc=function(x,y,...args){this.lastArc={x,y};return arc.call(this,x,y,...args)};
      CanvasRenderingContext2D.prototype.fill=function(...args){
        if(this.canvas.id==='snow-canvas' && this.fillStyle==='#c4362c')window.hookTip=this.lastArc;
        return fill.apply(this,args);
      };
      const synth=AudioContext.prototype.createOscillator;
      AudioContext.prototype.createOscillator=function(){window.plucks++;return synth.call(this)};
      const clear=CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect=function(...args){if(this.canvas.id==='snow-canvas') window.snowFrames++;return clear.apply(this,args)};`});
    await send('Page.navigate',{url});
    await wait('document.readyState==="complete" && document.querySelectorAll("#iphone-preview button, #examples button").length===3');
    assert(await read(`(()=>{const b=document.querySelector('#demo-iphone'),r=b.getBoundingClientRect();
      return b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })()`),'首页无法直接触控 iPhone 模拟入口');
    assert.deepEqual(browser.exceptions,[]);
    assert.deepEqual(browser.consoleErrors,[]);
    const timing=await send('Runtime.evaluate',{expression:'new Promise(resolve=>{const start=performance.now(),n=window.snowFrames;setTimeout(()=>resolve(Math.round((window.snowFrames-n)*1000/(performance.now()-start))),1000)})',awaitPromise:true,returnByValue:true});
    const scene={renderer:await read('document.querySelector("#ink").dataset.renderer'),sampleFps:timing.result.value};
    const checkTitle=async()=>{
      assert(await read(`(()=>{const title=document.querySelector('h1'),verse=document.querySelector('.verse');
        const a=title.getBoundingClientRect(), b=document.querySelector('.searchbox').getBoundingClientRect();
        return getComputedStyle(title).writingMode==='vertical-rl'
          && getComputedStyle(verse).writingMode===${touch?"'horizontal-tb'":"'vertical-rl'"}
          && a.left>innerWidth/2 && a.bottom<b.top && b.bottom<innerHeight*.48
          && document.documentElement.scrollWidth===document.documentElement.clientWidth;
      })()`),'题款或输入折痕越界');
    };
    await checkTitle();
    // 首屏判断笺：不点任何东西就能读到 A → B、适用条件与原句，且不压住搜索栏和题签。
    assert(await read(`(()=>{
      const card=document.querySelector('#first-look'), box=document.querySelector('.searchbox');
      const c=card.getBoundingClientRect(), b=box.getBoundingClientRect();
      const apart=(x,y)=>x.right<=y.left||x.left>=y.right||x.bottom<=y.top||x.top>=y.bottom;
      const inView=c.top>=0 && c.bottom<=innerHeight && c.left>=0 && c.right<=innerWidth;
      const clearOfNodes=[...document.querySelectorAll('#nodes button')].every(n=>apart(c,n.getBoundingClientRect()));
      return inView && apart(c,b) && clearOfNodes
        && document.querySelector('#flip-was').textContent.length>4
        && document.querySelector('#flip-then').textContent.length>6
        && document.querySelector('#flip-scope').textContent.length>6
        && document.querySelector('#flip-quote').textContent.includes('应另外检查屏幕');
    })()`),'首屏判断笺缺失、越界或压住主操作');
    assert.equal(await read('document.querySelector("#flip-source").href'),publishedCase.url);
    assert.equal(await read('document.querySelector("#first-look .flip-tag").textContent'),'原文排查示例｜非实时');
    const loginNoteVisible=async selector=>read(`(()=>{
      const link=document.querySelector(${JSON.stringify(selector)});
      const note=document.getElementById(link.getAttribute('aria-describedby'));
      return note?.textContent==='知乎原帖可能需要登录，关键证据见本页'
        && note.getClientRects().length>0 && getComputedStyle(note).visibility==='visible';
    })()`);
    assert(await loginNoteVisible('#flip-source'));
    await popup('#flip-source',publishedCase.url);
    if(!touch) {
      await send('Emulation.setDeviceMetricsOverride',{width:800,height:800,deviceScaleFactor:1,mobile:false});
      await wait('document.querySelector("#snow-canvas").width===800');
      await checkTitle();
      await snap('album-square-800');
      await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await wait('document.querySelector("#snow-canvas").width===1280');
    } else {
      await send('Emulation.setDeviceMetricsOverride',{width:384,height:732,deviceScaleFactor:1,mobile:true});
      for(const lakeHeight of [788,820]){
        await read(`document.querySelector('#lake').style.height='${lakeHeight}px'`);
        await wait(`document.querySelector('#snow-canvas').height===${lakeHeight}`);
        assert(await read(`(()=>{
          const card=document.querySelector('#first-look').getBoundingClientRect();
          const lake=document.querySelector('#lake').getBoundingClientRect();
          const boxes=[...document.querySelectorAll('#nodes button')].map(node=>node.getBoundingClientRect());
          const scrollable=document.documentElement.scrollHeight>=Math.max(...boxes.map(b=>b.bottom));
          return boxes.length===14 && scrollable
            && boxes.every(a=>a.top>=card.bottom && a.top>=${lakeHeight}*.52 && a.bottom<=lake.bottom)
            && boxes.slice(0).every((a,i)=>boxes.slice(i+1).every(b=>a.right<=b.left || b.right<=a.left || a.bottom<=b.top || b.bottom<=a.top));
        })()`),'短视口的题签压在判断笺上、被湖面裁掉或页面无法滚到');
      }
      await read('document.querySelector("#lake").style.removeProperty("height")');
      await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true});
      await wait(`document.querySelector('#snow-canvas').width===${width}`);
    }
    await snap('album-home');
    assert(await read('document.querySelector("#case-open").getClientRects().length && document.querySelector("#fixed-case").hidden'));
    const beforePublishedCase=browser.requests.length;
    await click('#case-open');
    await wait('!document.querySelector("#fixed-case").hidden && !document.querySelector("#published-case").hidden');
    assert.equal(await read('document.querySelector("#case-label").textContent'),'原文排查示例｜非实时');
    assert.equal(await read('document.querySelector("#published-quote").textContent'),publishedCase.quote);
    assert.equal(await read('document.querySelector("#published-author").textContent'),'知乎答主 · '+publishedCase.author);
    assert(await read('document.querySelector("#legacy-case").hidden && document.documentElement.scrollWidth===innerWidth'));
    assert(await loginNoteVisible('#published-source a'));
    await popup('#published-source a',publishedCase.url);
    assert(!browser.requests.slice(beforePublishedCase).some(url=>new URL(url).pathname.startsWith('/api/')));
    await send('Page.navigate',{url:'about:blank'});
    await wait('location.href==="about:blank"');
    await send('Page.navigate',{url});
    await wait('document.readyState==="complete" && document.querySelectorAll("#nodes button").length===14');
    assert(await loginNoteVisible('#flip-source'));
    await snap('v2-home');
    assert.equal(await read('document.querySelector("#mode-seal").textContent'),'示例态');
    if(touch) {
      await click('#mode-seal');
    } else {
      const point=await read('(()=>{const r=document.querySelector("#mode-seal").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
      await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
    }
    await wait('document.querySelector("#provenance").open && document.querySelector(".gloss").getBoundingClientRect().width>0');
    await click('#sound-toggle');
    assert(!await read('document.querySelector("#provenance").open'));
    assert.equal(await read('document.querySelector("#sound-toggle").getAttribute("aria-pressed")'),'true');
    assert.equal(lakeQuestions.length,14);
    assert.deepEqual(await read('[...document.querySelectorAll("#nodes button")].map(b=>b.textContent)'),lakeQuestions);
    assert.equal(await read(`document.querySelectorAll('#nodes button[data-depth="3"]').length`),7);
    await snap('fourteen-questions-home');
    scenario='config';
    await fill('#query','手机拍屏幕时出现横条纹要修吗？');
    await click('#submit');
    await wait('document.querySelector("#notice").dataset.state==="CONFIG" && !document.querySelector("#search-feedback").hidden');
    assert.equal(browser.requests.filter(u=>u===url+'/api/demo').length,0);
    await click('#clear');
    await wait('document.querySelectorAll("#nodes.question-bank button").length===14 && !document.querySelector("#lake-demo-hint").hidden');
    for(const [i,question] of lakeQuestions.entries()) {
      const selector='#nodes button:nth-child('+(i+1)+')';
      if(!touch){
        const before=await read('window.plucks');
        const point=await read(`(()=>{const r=document.querySelector('${selector}').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
        await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
        await wait('window.plucks>'+before);
        await delay(180);
        assert(await read(`document.querySelector('${selector}').classList.contains('illuminated')`));
        if(i===10) await snap('fourteen-questions-hover');
      }
      const boxes=await read("[...document.querySelectorAll('#nodes button')].map(b=>b.getBoundingClientRect().toJSON())");
      assert(boxes.every((a,i)=>a.left>=0 && a.right<=width && a.top>=height*.48 && a.bottom<=height &&
        boxes.slice(i+1).every(b=>a.right<=b.left || a.left>=b.right || a.bottom<=b.top || a.top>=b.bottom)),
        '浮标重叠或超出湖面 '+width+' #'+(i+1)+' '+JSON.stringify(boxes.map(b=>[b.x,b.y,b.width,b.height].map(Math.round))));
      const endpoint='/api/demo';
      const count=browser.requests.filter(u=>u===url+endpoint).length;
      await click(selector);
      await wait('!document.querySelector("#results").hidden && !document.querySelector("#divergence").hidden');
      assert.equal(await read('document.querySelector("#query").value'),question);
      assert.equal(await read('document.querySelector("#source").textContent'),'示例／非实时');
      assert.equal(browser.requests.filter(u=>u===url+endpoint).length,count+1);
      assert.equal(await read('document.querySelectorAll(".branch-choice").length'),2);
      for(let branch=1;branch<=2;branch++){
        if(branch>1) await click('#reset-premise');
        await click('.divergence-entry:nth-child('+branch+') .branch-choice');
        const quote=await read('document.querySelector("#cards mark.evidence-mark")?.textContent');
        assert(quote && quote.length>20,question);
        assert.equal(await read('document.querySelectorAll("#cards li").length'),1);
      }
      if(i===2){
        await read('document.querySelector("#cards mark").scrollIntoView({block:"center",behavior:"instant"})');
        await snap('mysql-offline-evidence');
      }
      await click('#clear');
      await wait('document.querySelectorAll("#nodes.question-bank button").length===14');
    }
    assert.equal(browser.requests.filter(u=>u===url+'/api/search').length,1);
    scenario='model';
    await click('#sound-toggle');
    assert.equal(await read('document.querySelector("#sound-toggle").getAttribute("aria-pressed")'),'false');
    // 淘汰候选只走内部回归地址。此处不计为正式案例链路验收。
    await send('Page.navigate',{url:'about:blank'});
    await wait('location.href==="about:blank"');
    await send('Page.navigate',{url:url+'/#phone-case'});
    await wait('!document.querySelector("#fixed-case").hidden');
    const caseSections=await read('[...document.querySelectorAll("#case-baseline h3,#case-context-title,#case-next h3")].map(e=>e.textContent)');
    assert.deepEqual(caseSections,['AI 怎么答','答主发现了什么','我接下来怎么做']);
    assert(await read('document.querySelector("#case-title").textContent.includes("未入选")'));
    await snap('case-entry');
    const baseline=await read('document.querySelector("#baseline-answer").textContent');
    if(baseline){
      const saved=JSON.parse(await readFile(new URL('../samples/phone-ai-baseline.json',import.meta.url),'utf8'));
      await click('#case-baseline summary');
      assert.equal(baseline,saved.answer);
      assert(await read('document.querySelector("#case-baseline details").open'));
      await click('#case-baseline summary');
    }
    if(checkOriginal){
      const led=await read('document.querySelector("#case-outbound a").href');
      await popup('#case-outbound a',led,'如果摄像头的曝光、读取时序与LED显示屏的驱动时序不匹配');
    }
    await click('#case-versions button:nth-child(2)');
    assert(await read(`(()=>{const color=selector=>getComputedStyle(document.querySelector(selector)).color;
      return color('#case-evidence h3')==='rgb(243, 241, 236)'
        && color('#case-evidence mark')==='rgb(255, 255, 255)'
        && color('#case-evidence .case-meta')==='rgba(243, 241, 236, 0.72)'
        && color('#fixed-case .original-order summary')==='rgba(243, 241, 236, 0.72)';
    })()`));
    if(!touch){
      await read('document.querySelector("#case-evidence h3").scrollIntoView({block:"start",behavior:"instant"})');
      assert(await read(`window.scrollY===0 && document.querySelector('h1').getBoundingClientRect().top>0
        && document.querySelector('#fixed-case').scrollTop>0 && document.querySelector('#crystal').getBBox().width>0`));
      await delay(950);
      await snap('contrast-fixed-case');
    } else {
      await read('document.querySelector(".original-order").scrollIntoView({block:"start",behavior:"instant"})');
      await click('.inquiry-link');
      assert(await read('window.scrollY===0 && document.activeElement.id==="query"'));
    }
    const phone = JSON.parse(await readFile(new URL('../samples/zhihu-phone-candidate-01.json',import.meta.url),'utf8'));
    const phoneRow = phone.rows.find(row=>row.rank===7);
    assert(phoneRow.summary.includes(await read('document.querySelector("#case-evidence mark").textContent')));
    await read('document.querySelector("#case-next").scrollIntoView({block:"center",behavior:"instant"})');
    assert(await read('document.documentElement.scrollWidth===document.documentElement.clientWidth && document.querySelector("#case-decision").textContent.includes("没有答主")'));
    await snap('case-decision');
    await popup('#case-outbound a',phoneRow.url,'如果波纹的大小、方向明显变化');
    await read('window.scrollTo({top:0,behavior:"instant"})');
    const liveCallsBeforeDemos=browser.requests.filter(u=>u===url+'/api/search').length;
    for (const set of demoSets) {
      await read('document.querySelector("#demo-'+set.id+'").focus()');
      await click('#demo-'+set.id);
      await wait('!document.querySelector("#results").hidden && document.querySelector("#source").textContent.includes("示例／非实时") && document.querySelector("#query").value==='+JSON.stringify(set.question));
      assert(await read('document.querySelector("#evidence-view").hidden'));
      assert.equal(await read('document.querySelectorAll("#cards li").length'),0);
      assert.equal(await read('document.querySelectorAll("#sunk-cards > li").length'),2);
      if(!touch && set.id==='mac'){
        await delay(1300);
        const labels=await read('[...document.querySelectorAll("#nodes button")].map(b=>b.textContent)');
        for(const label of labels){
          const point=await read(`(()=>{const b=[...document.querySelectorAll("#nodes button")].find(n=>n.textContent===${JSON.stringify(label)});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
          await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
          const {result}=await send('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`new Promise(resolve=>{
            const start=performance.now();
            function sample(){
              const boxes=[...document.querySelectorAll('#nodes button')].map(b=>b.getBoundingClientRect());
              if(boxes.some((a,i)=>boxes.slice(i+1).some(b=>a.left<b.right && b.left<a.right && a.top<b.bottom && b.top<a.bottom)))return resolve(false);
              if(performance.now()-start>480)return resolve(true);
              requestAnimationFrame(sample);
            }sample();
          })`});
          assert(result.value,'悬停期间标签重叠');
          assert.equal(await read('document.querySelector("#nodes button:hover")?.textContent'),label);
          if(label.startsWith('#01')) await snap('v2-node-hover');
        }
      }
      assert.equal(await read('document.querySelectorAll("#divergence-groups .divergence-entry").length'),2);
      assert.equal(await read('document.querySelectorAll("#search-conditions button").length'),3);
      assert(await read('document.querySelector("#audit-report")===null'));
      assert.equal(await read('document.querySelectorAll("#results a.source-link").length'),0);
      await delay(230); // 等首屏收拢结束后再按屏幕坐标点击。
      const expected = {iphone:[1,2],mac:[2,4],jdk:[1,2]}[set.id];
      for (const [i,rank] of expected.entries()) {
        if(i) await click('#reset-premise');
        await click('.divergence-entry:nth-child('+(i+1)+') .branch-choice');
        await wait('document.querySelectorAll("#cards li").length===1');
        assert.deepEqual(await read('[...document.querySelectorAll("#cards li")].map(row=>+row.dataset.rank)'),[rank]);
        assert.equal(await read('document.querySelector("#cards .evidence-actions .unavailable").textContent'),'模拟示例 · 无可核验原帖');
        if(set.id==='iphone'){
          const official=i===0?'https://support.apple.com/zh-cn/102658':'https://support.apple.com/zh-cn/103269';
          assert(await read('document.querySelector("#cards .iphone-reference p").textContent.length>0'));
          await popup('#cards .iphone-reference a',official);
        }else assert.equal(await read('document.querySelector("#cards .iphone-reference")'),null);
        const summary=(await read('document.querySelector("#cards .excerpt").textContent'));
        assert(summary.includes(await read('document.querySelector("#cards mark").textContent')));
      }
      assert(await read('document.querySelectorAll(".divergence-entry:not([hidden])").length===1'));
      await read('document.querySelector("#cards").scrollIntoView({block:"start",behavior:"instant"})');
      await delay(560);
      await snap('v2-demo-'+set.id);
      assert.equal(browser.requests.filter(u=>u===url+'/api/search').length,liveCallsBeforeDemos,'模拟示例误用了真实搜索路由');
    }

    const question='虚拟线程遇到同步块阻塞，两个 JDK 的载体线程会怎样？';
    await fill('#query',question);
    await click('#submit');
    await wait('!document.querySelector("#results").hidden && document.querySelector("#source").dataset.mode==="llm_verified"');
    assert.equal(lastQuestion,question);
    assert(await read('document.querySelector("#evidence-view").hidden'));
    await read('window.scrollTo({top:0,behavior:"instant"})');
    await delay(350);
    assert.equal(await read('getComputedStyle(document.querySelector(".branch-choice")).color'),'rgb(243, 241, 236)');
    if (touch) {
      assert(await read(`[...document.querySelectorAll('#nodes button')].every(node=>node.getBoundingClientRect().bottom<=document.querySelector('#divergence').getBoundingClientRect().top)`));
    }
    await snap('v2-premise-choice');
    for(const rank of [1,4,2,3,5]){
      const node='#nodes button[data-rank="'+rank+'"]';
      const card='#result-'+rank;
      await read('window.scrollTo({top:0,behavior:"instant"})');
      const target=JSON.stringify(node);
      assert(await read(`(()=>{
        const button=document.querySelector(${target}),rect=button.getBoundingClientRect();
        return document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)?.closest('button')===button && !button.inert;
      })()`),'浮标无法命中 '+rank);
      if (!touch && (rank===2 || rank===3)) {
        const point=await read(`(()=>{const r=document.querySelector(${target}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
        await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
        await wait(`document.querySelector(${target}).matches(':hover') && getComputedStyle(document.querySelector(${target})).cursor==='pointer'`);
      }
      await click(node,false);
      await wait(`(()=>{
        const button=document.querySelector(${target}),r=button.getBoundingClientRect(),lake=document.querySelector('#lake').getBoundingClientRect();
        const tip=window.hookTip;
        return button.classList.contains('illuminated') && tip && Math.hypot(tip.x-(r.x-lake.x+10),tip.y-(r.y-lake.y+15))<26;
      })()`);
      assert(await read(`document.querySelector(${JSON.stringify(card)})===document.activeElement && document.activeElement.classList.contains('landed-result')`));
      if (rank===4 || rank===5) {
        assert.equal(await read('document.querySelector(".branch-choice[aria-pressed=true] .branch-condition").textContent'),rank===4?'Java 21':'JDK 24');
      } else {
        assert(await read(`document.querySelector('#sunk-results').open && document.querySelector('${card} details').open`));
      }
      if(rank===3) await snap('deep-node-cast');
      await delay(950);
      if(rank===3) {
        if(touch) assert(await read('document.querySelector("#result-3 summary").getBoundingClientRect().top >= document.querySelector(".marginalia").getBoundingClientRect().bottom'));
        await snap('deep-node-detail');
      }
    }
    await click('#reset-premise');
    await click('#browse-evidence');
    assert.deepEqual(await read('[...document.querySelectorAll("#cards li")].map(r=>+r.dataset.rank)'),[5,4]);
    assert.match(await read('document.querySelector("#result-5 .source-line").textContent'),/原排 #05 浮出/);
    assert(await read('document.querySelector("#sunk-cards #result-2").classList.contains("insufficient")'));
    assert.equal(await read('document.querySelector("#result-4 img")'),null);
    assert(await read('document.querySelector("#result-4 .excerpt").textContent.includes("<img src=x onerror=alert(1)> List<T>")'));
    assert.deepEqual(await read('[...document.querySelectorAll(".branch-condition")].map(h=>h.textContent)'),['Java 21','JDK 24']);
    const requestCount=browser.requests.length;
    await popup('#result-4 .source-link',snapshot.rows[3].url);
    await click('.branch-choice[data-premise="JDK 24"]');
    assert.deepEqual(await read('[...document.querySelectorAll("#cards li")].map(r=>+r.dataset.rank)'),[5]);
    assert.match(await read('document.querySelector("#premise-verdict").textContent'),/JDK 24/);
    assert(await read('document.querySelectorAll(".divergence-entry:not([hidden])").length===1'));
    assert(await read(`!document.querySelector('#nodes button[data-rank="5"]').classList.contains("sunk")`));
    assert(await read(`document.querySelector('#nodes button[data-rank="4"]').matches('.sunk:not([inert])')`));
    await delay(550);
    if(!touch) {
      await read('document.querySelector("#results").scrollTop=0');
      assert(await read('window.scrollY===0 && document.querySelector(".searchbox").getBoundingClientRect().top>0'));
      await snap('contrast-results');
    }
    await snap('v2-break-bubble-filter');
    await snap('album-branch');
    await click('#reset-premise');
    await click('.branch-choice[data-premise="Java 21"]');
    assert.deepEqual(await read('[...document.querySelectorAll("#cards li")].map(r=>+r.dataset.rank)'),[4]);
    await click('#sort-order button[data-order="original"]');
    assert.deepEqual(await read('[...document.querySelectorAll("#cards li")].map(r=>+r.dataset.rank)'),Array.from({length:10},(_,i)=>i+1));
    const mark=await read('document.querySelector("#result-5 mark").textContent');
    assert(snapshot.rows[4].summary.includes(mark));
    await click('#result-2 summary');
    assert(await read('document.querySelector("#result-2 details").open'));
    assert.equal(browser.requests.length,requestCount);
    assert(await read('document.documentElement.scrollWidth===document.documentElement.clientWidth'));
    await click('#sort-order button[data-order="ranked"]');
    await click('#sunk-label');
    assert.match(await read('document.querySelector("#sunk-label").textContent'),/有 8 条摘要未找到适用条件/);
    assert.match(await read('document.querySelector("#sunk-cards .sunk-reason").textContent'),/原句/);
    await read('getSelection().removeAllRanges(); document.querySelector("#sunk-results").scrollIntoView({block:"start",behavior:"instant"})');
    await delay(350);
    await snap('v2-sunk-audit');
    await click('#sunk-label');
    await read('document.querySelector("#divergence").scrollIntoView({block:"start",behavior:"instant"})');
    await read('window.scrollBy({top:-18,behavior:"instant"})');
    await delay(330);
    await snap('v2-divergence');
    assert(await read('!document.querySelector("#optics").hasAttribute("hidden") && document.querySelector("#gold").getAttribute("d").length>5'));
    assert.equal(await read('document.querySelector("#slip-count").textContent'),'0');
    await click('#result-5 [data-save-note]');
    assert.equal(await read('document.querySelector("#slip-count").textContent'),'1');
    await click('#result-5 .evidence-actions button[aria-expanded]');
    await fill('#result-5 .follow-up input','在同步块内阻塞时可以卸载吗？');
    await click('#result-5 .follow-up button');
    await wait('Boolean(document.querySelector("#result-5 .follow-reply blockquote"))');
    assert.equal(await read('document.querySelector("#result-5 .follow-reply blockquote").textContent'),mark);
    await read('document.querySelector("#result-5").scrollIntoView({block:"start",behavior:"instant"})');
    await snap('v2-evidence-follow-up');
    await fill('#result-5 .follow-up input','具体能增加多少吞吐量？');
    await click('#result-5 .follow-up button');
    await wait('document.querySelector("#result-5 .follow-reply").textContent.includes("证据不足")');
    assert.equal(lastQuestion,question);
    await click('#make-slip');
    assert(await read('document.querySelector("#slip").open && document.querySelector("#slip-text").textContent.includes("〔原排 #5〕")'));
    assert(await read('!document.querySelector("#slip-text").textContent.includes("〔原排 #4〕")'));
    await snap('v2-slip');
    assert.equal(await read('document.querySelectorAll("#slip .fox-signature use").length'),5);
    await click('#vertical');
    assert(await read('document.querySelector("#slip-text").classList.contains("vertical")'));
    await send('Browser.grantPermissions',{origin:url,permissions:['clipboardReadWrite','clipboardSanitizedWrite']});
    await click('#copy');
    await wait('document.querySelector("#copied").textContent==="已复制"');
    const clipboard = await send('Runtime.evaluate',{expression:'navigator.clipboard.readText()',awaitPromise:true,returnByValue:true});
    assert(clipboard.result.value.includes(snapshot.rows[4].url));
    await click('#close-slip');
    await popup('#result-5 .source-link',snapshot.rows[4].url);
    await click('.link-check > summary');
    for (const [link,expected] of [[snapshot.rows[4].url,'命中且有线索'],[snapshot.rows[1].url,'命中但证据不足'],['https://zhuanlan.zhihu.com/p/789','本次搜索未命中']]){
      await fill('#url',link);
      await click('#verify button');
      await wait('document.querySelector("#verdict").textContent==='+JSON.stringify(expected));
    }
    scenario='bad-json';
    await fill('#query',demoSets[2].question);
    await click('#submit');
    await wait('!document.querySelector("#results").hidden && document.querySelector("#source").dataset.mode==="rule_fallback"');
    assert(await read('document.querySelector("#cards mark")!==null && document.querySelector("#divergence").hidden'));
    assert.match(await read('document.querySelector("#notice-text").textContent'),/暂循字句寻索/);
    await read('document.querySelector("#result-title").scrollIntoView({block:"start",behavior:"instant"})');
    await snap('v2-fallback');

    scenario='no-model-key';
    await click('#submit');
    await wait('document.querySelector("#notice-text").textContent.includes("未配置模型 API Key") && !document.querySelector("#results").hidden');
    assert(await read('document.querySelector("#source").dataset.mode==="rule_fallback" && document.querySelector("#cards mark")'));
    scenario='insufficient';
    await fill('#query','手机拍屏有条纹，需要换屏吗？');
    await click('#submit');
    await wait('document.querySelector("#notice").dataset.state==="no-evidence" && document.querySelector("#results").getAttribute("aria-busy")==="false"');
    assert.equal(await read('document.querySelector("#mode-seal").textContent'),'未得原句');
    assert(await read('!document.querySelector("#search-feedback").hidden && document.querySelector("#search-feedback").innerText.includes("暂不能据此改变下一步")'));
    assert(await read('document.querySelector("#cards").childElementCount===0 && document.documentElement.scrollWidth===document.documentElement.clientWidth'));
    await snap('v2-fox-empty');
    const demoCalls=browser.requests.filter(u=>u===url+'/api/demo').length;
    for(const [state,code] of [['empty','no-evidence'],['config','CONFIG'],['limit','LIMIT'],['upstream','UPSTREAM'],['timeout','TIMEOUT']]){
      scenario=state;
      await click('#submit');
      await wait(`document.querySelector("#notice").dataset.state===${JSON.stringify(code)} && document.querySelector("#results").hidden && !document.querySelector("#search-feedback").hidden && document.querySelector("#results").getAttribute("aria-busy")==="false"`);
      assert.match(await read('document.querySelector("#search-feedback").innerText'),state==='empty'?/未返回摘要/:/实时检索未完成/);
      assert.equal(browser.requests.filter(u=>u===url+'/api/demo').length,demoCalls);
      if(state==='empty')await snap('live-empty');
    }
    await delay(330);
    await snap('v2-upstream-fallback');

    scenario='race';
    await fill('#query','第一轮慢检索');
    const abortedBefore=browser.canceled.length;
    await click('#submit');
    await wait('document.querySelector("#notice").dataset.state==="loading"');
    for(let i=0;i<100&&!releaseOld;i++) await delay(10);
    assert(releaseOld,'第一轮慢请求未到达服务器');
    try {
      await fill('#query','第二轮最新结果');
      await read('document.querySelector("#search").requestSubmit(); document.querySelector("#search").requestSubmit()');
      await wait('!document.querySelector("#results").hidden && document.querySelector("#results").getAttribute("aria-busy")==="false"');
      assert(oldSignal.aborted);
      assert(browser.canceled.length>abortedBefore);
      assert.equal(lastQuestion,'第二轮最新结果');
    } finally { releaseOld(); }
    await delay(120);
    assert.equal(await read('document.querySelector("#source").dataset.mode'),'llm_verified');
    assert(await read('document.querySelector("#notice").hidden'));

    scenario='stress';
    await click('#submit');
    await wait('document.querySelectorAll(".branch-choice").length===3 && !document.querySelector("#results").hidden');
    await read('document.querySelector("#divergence").scrollIntoView({block:"start",behavior:"instant"})');
    assert(await read('document.documentElement.scrollWidth===document.documentElement.clientWidth'));
    assert(await read(`(()=>{const b=[...document.querySelectorAll('.divergence-entry')].map(e=>e.getBoundingClientRect());return b.every((a,i)=>b.slice(i+1).every(c=>a.right<=c.left || c.right<=a.left || a.bottom<=c.top || c.bottom<=a.top));})()`));
    await click('.divergence-entry:first-child .branch-choice');
    assert(await read('!document.querySelector("#result-4 a") && !document.querySelector("#result-4 img")'));
    assert(await read('document.querySelector("#result-4").getAttribute("aria-label").length>500'));
    const sourceLineFits = await read('document.querySelector("#result-4 .source-line").scrollWidth<=document.querySelector("#result-4 .source-line").clientWidth+1');
    assert(sourceLineFits);
    assert(await read('document.documentElement.scrollWidth===document.documentElement.clientWidth'));
    await delay(350);
    await snap('v2-layout-stress');
    const force2d=await send('Page.addScriptToEvaluateOnNewDocument',{source:`const get=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=function(type,...args){return type==='webgl2'?null:get.call(this,type,...args)}`});
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
    await send('Page.reload');
    await wait('document.querySelector("#ink")?.dataset.renderer==="canvas2d" && window.snowFrames>0');
    assert.equal(await read('document.querySelector("#slip-count").textContent'),'1');
    await click('#make-slip');
    await click('#slip .remove-note');
    assert.equal(await read('document.querySelector("#slip-count").textContent'),'0');
    await click('#close-slip');
    // 从空白页直接访问，确保触发文档导航而非页面内片段切换。
    await send('Page.navigate',{url:'about:blank'});
    await wait('location.href==="about:blank" && document.readyState==="complete"');
    await send('Page.navigate',{url:url+'/#phone-case'});
    await wait('!document.querySelector("#fixed-case").hidden && !!document.querySelector("#case-evidence mark")');
    assert(await read(`document.querySelector('#ink').dataset.renderer==='canvas2d'
      && document.querySelector('#crystal').getBBox().width>0
      && getComputedStyle(document.querySelector('#case-evidence mark')).color==='rgb(255, 255, 255)'`));
    await read('document.querySelector("#demo-mac").focus()');
    await click('#demo-mac');
    await wait('!document.querySelector("#results").hidden');
    await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:force2d.identifier});
    await send('Page.removeScriptToEvaluateOnNewDocument',{identifier:counter.identifier});
    await send('Emulation.setEmulatedMedia',{features:[]});
    return {viewport:width+'×'+height,scene,input:touch?'触控模拟':'鼠标',checked:['#01 至 #05 落钩坐标、深水摘要展开与前提切换','十四个首屏浮标无重叠，缺密钥时逐题展开两种前提','实测样本、问津入口与 Canvas 2D 回退','追问、排查笺复制、双排序和声景','空结果、API 故障和规则降级','取消旧请求、长标题、三组分歧和白名单']};
  } finally {
    releaseOld?.();
    server.closeAllConnections();
    await new Promise(r=>server.close(r));
  }
}

try {
  const browser=await session();
  const runs=[];
  for(const [width,height] of [[1280,800],[390,844]]) runs.push(await verify(browser,width,height));
  assert.deepEqual(browser.exceptions,[]);
  assert.deepEqual(browser.consoleErrors,[]);
  console.log(JSON.stringify({browser:browser.version,mode:'本地真实快照回放、模拟模型与故障注入',pageErrors:browser.exceptions.length,consoleErrors:browser.consoleErrors.length,runs},null,2));
  if(checkOriginal){
    await writeFile(new URL('case-source-checks.json',output),JSON.stringify({browser:browser.version,runs,originalChecks},null,2));
    if(originalChecks.some(check=>!check.quoteVisible))process.exitCode=2;
  }
  await browser.send('Browser.close').catch(()=>{});
} finally {
  socket?.close();
  if (chrome.exitCode===null) chrome.kill();
  await exited;
  await rm(profile,{recursive:true,force:true,maxRetries:8,retryDelay:200});
}
