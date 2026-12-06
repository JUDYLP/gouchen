import test from 'node:test';
import assert from 'node:assert/strict';
import {request} from 'node:http';
import {readFile,readdir} from 'node:fs/promises';
import {clean,locate,inspectItem} from '../evidence.js';
import {sourceLink,checkLink} from '../public/links.mjs';
import {demoSets,lakeDemoSets} from '../mock.js';
import {lakeQuestions} from '../public/examples.mjs';
import {buildZhihuQuery,liveSearch,requestZhihu,upstreamError,Problem} from '../zhihu.js';
import {createApp,listen} from '../server.js';
import {createAuditor} from '../audit.mjs';

const {question,items:mockItems} = demoSets.find(set=>set.id==='jdk');
const inspect=(item,i=0)=>inspectItem(item,i,question,sourceLink);
test('白名单标签、泛型、单次实体解码、标点和否定词',()=>{
  assert.equal(clean('<em>21.0.1</em>\\n<b>不再</b>　<strong>无需</strong> 不能 未 List<T> Map<K,V> &lt;T&gt; &amp;lt; &quot;x&quot; &#39;y&#39;').text,
    '21.0.1\\n不再 无需 不能 未 List<T> Map<K,V> <T> &lt; "x" \'y\'');
  assert.equal(clean('&lt;em&gt; &amp;#65; &#x1F600; &nbsp; &hellip;').text,'<em> &#65; 😀 …');
  assert.equal(clean('<custom>甲</custom>').text,'<custom>甲</custom>');
});
test('完整上下文、UTF-16 偏移、换行边界、数字点号',()=>{
  const claim='JDK 21.0.1 中，当虚拟线程进入 synchronized 时，仍会发生 pinning。';
  const data=clean('🌱前情 \r\n  '+claim+'<br>后记。');
  const hit=locate(data,'JDK 21.0.1 虚拟线程 synchronized pinning');
  assert.equal(hit.quote,claim);
  assert.equal(data.text.slice(hit.start,hit.end),claim);
  assert.equal(data.text,'🌱前情 '+claim+' 后记。');
});
test('不跨分号、换行或句号拼凑，不读取标题',()=>{
  for (const sep of ['；','。','\n','<br />']) {
    const row=inspect({...mockItems[1],Title:mockItems[1].ContentText,ContentText:'JDK 24'+sep+'当虚拟线程进入 synchronized 时，无需为 pinning 换锁。'});
    assert.equal(row.evidence,null);
  }
});
test('错版、邻近版本、缺少前提、无结论、表述未确认',()=>{
  for (const text of [
    'JDK 21 中，当虚拟线程进入 synchronized 时，无需为 pinning 换锁。',
    'JDK 240 中，当虚拟线程进入 synchronized 时，无需为 pinning 换锁。',
    'JDK 24.0.1 中，当虚拟线程进入 synchronized 时，无需为 pinning 换锁。',
    'JDK 24 中，虚拟线程无需只为 pinning 替换 synchronized。',
    'JDK 24 中，如果虚拟线程进入 synchronized，本文讨论 pinning。',
    'JDK 24 尚未验证，当 JDK 21 虚拟线程进入 synchronized 时，仍会导致 pinning。',
  ]) assert.equal(locate(clean(text),question),null);
});
test('必须满足用户声明的附加前提',()=>{
  const query='JDK 24 在只读模式下虚拟线程 synchronized pinning';
  assert.equal(locate(clean(mockItems[1].ContentText),query),null);
  assert(locate(clean(mockItems[1].ContentText.replace('当虚拟线程','当只读模式下的虚拟线程')),query));
});
test('顺序、作者与溯源参数完整保留，不跳过无效链接',()=>{
  const rows=mockItems.map(inspect);
  assert.deepEqual(rows.map(r=>r.rank),[1,2,3,4]);
  assert.deepEqual(rows.map(r=>r.author),mockItems.map(r=>r.AuthorName));
  assert.deepEqual(rows.map(r=>r.url),mockItems.map(r=>r.Url));
  assert.deepEqual(rows.map(r=>!!r.evidence),[false,true,false,true]);
  assert.equal(inspect({...mockItems[0],Url:'https://api.zhihu.com/answer/3'}).url,null);
});
test('白名单与三态自测：只比较内容类型与 ID',()=>{
  const rows=mockItems.map(inspect);
  assert.equal(checkLink('https://zhuanlan.zhihu.com/p/301?other=1',rows),'命中且有线索');
  assert.equal(checkLink('https://www.zhihu.com/question/101/answer/201',rows),'命中但证据不足');
  assert.equal(checkLink('https://www.zhihu.com/question/101/answer/301',rows),'本次搜索未命中');
  assert.equal(sourceLink('https://www.zhihu.com/question/123').identity,null);
  for (const bad of ['https://api.zhihu.com/question/1','https://www.zhihu.com.fake.test/question/1',
    'javascript:alert(1)','https://u@www.zhihu.com/question/1','https://www.zhihu.com:80/question/1',
    'https://www.zhihu.com/question/1/../2','https://www.zhihu.com\\@evil.test/question/1',
    'http://zhuanlan.zhihu.com/p/123','https://www.zhihu.com/redirect?target=x']) assert.equal(sourceLink(bad),null);
});
test('每次先查额度，最多十条，不传 SortBy，不重试',async()=>{
  const calls=[];
  const request=async(path,params)=>{
    calls.push([path,params]);
    return calls.length===1?[{APIID:'zhihu_search',RemainingQuota:1}]:{Items:[]};
  };
  assert.deepEqual(await liveSearch(question,request),[]);
  assert.deepEqual(calls,[['/api/v1/quota',{APIIDs:'zhihu_search'}],['/api/v1/content/zhihu_search',{Query:'JDK 24 虚拟线程 pinning synchronized',Count:'10'}]]);
  for (const data of [[],[{APIID:'other',RemainingQuota:20}],[{APIID:'zhihu_search',RemainingQuota:0}]]) {
    let count=0;
    await assert.rejects(liveSearch(question,async()=>{count++;return data;}),Problem);
    assert.equal(count,1);
  }
  let count=0;
  await assert.rejects(liveSearch(question,async()=>{if (++count===1)return [{APIID:'zhihu_search',RemainingQuota:1}];throw upstreamError(429);}),{code:'LIMIT'});
  assert.equal(count,2);
  const controller=new AbortController();
  const canceledCalls=[];
  await assert.rejects(liveSearch(question,async(path,params,{signal})=>{
    canceledCalls.push(path);
    assert.equal(signal,controller.signal);
    controller.abort();
    return [{APIID:'zhihu_search',RemainingQuota:1}];
  },{signal:controller.signal}),{name:'AbortError'});
  assert.deepEqual(canceledCalls,['/api/v1/quota']);
});
test('缺凭证直接拒绝，绝不发网络请求',async()=>{
  // 测试子进程独立，此用例仅移除变量，不读取或保存已有值。
  delete process.env.ZHIHU_ACCESS_SECRET;
  await assert.rejects(liveSearch(question),{code:'CONFIG'});
});

test('Railway 仅接受配置域名及对应 HTTPS Origin，预设样本不调用外部搜索',async t=>{
  const domain='gouchen-test.up.railway.app';
  const server=createApp({publicDomain:domain,search:async()=>{throw Error('示例调用了实时检索');}});
  const url=await listen(server,0,'0.0.0.0');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  assert.equal(server.address().address,'0.0.0.0');
  const get=(path,headers,body)=>new Promise((resolve,reject)=>{
    const req=request(new URL(path,url),{method:body?'POST':'GET',headers},res=>{
      let text='';
      res.setEncoding('utf8');
      res.on('data',chunk=>{text+=chunk;});
      res.on('end',()=>resolve({status:res.statusCode,text}));
      res.on('error',reject);
    });
    req.on('error',reject);
    req.end(body);
  });
  assert.equal((await get('/',{host:domain})).status,200);
  assert.equal((await get('/',{host:'other.up.railway.app','x-forwarded-host':domain})).status,403);
  const body=JSON.stringify({question});
  const headers={host:domain,'content-type':'application/json'};
  assert.equal((await get('/api/demo',{...headers,origin:'http://'+domain},body)).status,403);
  const result=await get('/api/demo',{...headers,origin:'https://'+domain},body);
  assert.equal(result.status,200);
  assert.equal(JSON.parse(result.text).mode,'mock');
});
test('输入、空结果、并发和频率闸门、超时以及来源校验',async t=>{
  let release, clock=0, n=0;
  const server=createApp({limit:1,now:()=>clock,search:async()=>{
    if (++n===1) return new Promise(resolve=>{release=()=>resolve([]);});
    throw new Problem(504,'TIMEOUT','接口超时');
  }});
  const url=await listen(server);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const post=(body,headers={})=>fetch(url+'/api/search',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  assert.equal((await post({question:''})).status,400);
  assert.equal((await post({question},{Origin:'https://example.org'})).status,403);
  const first=post({question});
  while (!release) await new Promise(r=>setTimeout(r,5));
  assert.equal((await post({question})).status,429);
  release();
  const empty=await (await first).json();
  assert.equal(empty.mode,'live');
  assert.equal(empty.query,question);
  assert.equal(empty.degradation.code,'EMPTY');
  assert.deepEqual(empty.rows,[]);
  assert.equal((await post({question})).status,429);
  clock+=61000;
  const timeout=await (await post({question})).json();
  assert.equal(timeout.degradation.code,'TIMEOUT');
  assert.equal(timeout.degradation.status,504);
  assert.equal((await post({question:'中'.repeat(1500)})).status,413);
});

test('实时检索缺密钥、429、500、超时保留原问题和故障信息，绝不注入示例',async t=>{
  let scenario='CONFIG';
  let calls=0;
  const upstream=async (url,{signal})=>{
    calls++;
    if (url.pathname.endsWith('/quota')) return Response.json({Code:0,Data:[{APIID:'zhihu_search',RemainingQuota:1}]});
    if (scenario==='TIMEOUT') return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    return new Response('',{status:scenario==='LIMIT'?429:500});
  };
  const server=createApp({search:(input,{signal})=>liveSearch(input,(path,params,options)=>
    requestZhihu(path,params,{...options,env:scenario==='CONFIG'?{}:{ZHIHU_ACCESS_SECRET:'test-only'},request:upstream,timeout:25}),{signal})});
  const url=await listen(server);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  for (const [code,status,upstreamStatus] of [['CONFIG',503],['LIMIT',429,429],['UPSTREAM',502,500],['TIMEOUT',504]]) {
    scenario=code;
    const before=calls;
    const response=await fetch(url+'/api/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question})});
    assert.equal(response.status,200);
    const result=await response.json();
    assert.equal(result.mode,'unavailable');
    assert.equal(result.query,question);
    assert.equal(result.degradation.code,code);
    assert.equal(result.degradation.status,status);
    assert.equal(result.degradation.upstream_status,upstreamStatus);
    assert.deepEqual(result.rows,[]);
    assert.equal(calls-before,code==='CONFIG'?0:2);
  }
});

test('同一页面替换旧检索，较晚返回的旧轮次无法签发追问凭证',async t=>{
  const lane='84aac4ab-0b85-455c-83e4-e11dda87cf8a';
  let release, oldSignal;
  const server=createApp({search:(input,{signal})=>{
    if (input==='较旧的问题') {
      oldSignal=signal;
      return new Promise(resolve=>{release=()=>resolve(mockItems);});
    }
    return mockItems;
  },audit:createAuditor({env:{}})});
  const url=await listen(server);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const post=body=>fetch(url+'/api/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({lane,...body})});
  const first=post({question:'较旧的问题',sequence:1});
  while (!release) await new Promise(resolve=>setTimeout(resolve,5));
  try {
    const fresh=await (await post({question,sequence:2})).json();
    assert.equal(fresh.query,question);
    assert.equal(fresh.mode,'live');
    assert.equal(fresh.degradation.code,'MODEL_CONFIG');
    assert(oldSignal.aborted);
  } finally { release(); }
  assert.equal((await first).status,409);
  assert.equal((await post({question,sequence:1})).status,409);
});
test('不把版本范围或反向限定当作已确认的前提',()=>{
  const claim=clean(mockItems[1].ContentText).text;
  for (const version of ['JDK 24 之前','早于 JDK 24','不适用于 JDK 24']) {
    assert.equal(locate(clean(claim.replace('JDK 24',version)),question),null);
  }
  const q='JDK 24 启用 JNI 时虚拟线程 synchronized pinning';
  assert.equal(locate(clean(claim.replace('当虚拟线程','当未启用 JNI 的虚拟线程')),q),null);
  assert(locate(clean(claim.replace('当虚拟线程','当启用 JNI 的虚拟线程')),q));
});

test('追问仅使用已签发的原句，拒绝越界、过期和跨域请求',async t=>{
  let clock=0;
  const server=createApp({now:()=>clock,search:async()=>{throw Error('追问不应检索知乎');}});
  const url=await listen(server);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const post=(route,body,headers={})=>fetch(url+route,{
    method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)
  });
  const demo=await (await post('/api/demo',{question})).json();
  const row=demo.rows.find(item=>item.rank===2);
  assert(row.follow_up_ref);
  assert.equal(demo.rows.find(item=>item.rank===3).follow_up_ref,undefined);
  const body={ref:row.follow_up_ref,question};
  const answer=await (await post('/api/follow-up',body)).json();
  assert.equal(answer.mode,'rule');
  assert.equal(answer.quote,row.evidence.quote);
  const forged={...body,question:'JDK 99 synchronized pinning',quote:'在 JDK 99 下，当虚拟线程在 synchronized 内阻塞时，可以避免 pinning。'};
  assert.deepEqual(await (await post('/api/follow-up',forged)).json(),{mode:'rule',quote:''});
  assert.equal((await post('/api/follow-up',{...body,ref:'fake'})).status,410);
  assert.equal((await post('/api/follow-up',body,{Origin:'https://example.org'})).status,403);
  const replacement=await (await post('/api/demo',{question})).json();
  assert.equal((await post('/api/follow-up',body)).status,410);
  clock+=30*60_000;
  assert.equal((await post('/api/follow-up',{...body,ref:replacement.rows[1].follow_up_ref})).status,410);
});

test('前端没有不可信 HTML 渲染入口，动态外链经白名单生成',async ()=>{
  const directory=new URL('../public/',import.meta.url);
  const files=(await readdir(directory)).filter(file=>/\.(?:html|js|mjs)$/u.test(file));
  for (const file of files) {
    const text=await readFile(new URL(file,directory),'utf8');
    assert.doesNotMatch(text,/\b(?:innerHTML|outerHTML|insertAdjacentHTML|srcdoc)\b|document\.write\s*\(/u,file);
    if (file.endsWith('.html')) assert.doesNotMatch(text,/\b(?:href|src)\s*=\s*["'](?:https?:|\/\/|javascript:)/iu,file);
    if (/\.(?:js|mjs)$/.test(file)) {
      const outgoing=[...text.matchAll(/\.href\s*=\s*([^;]+)|setAttribute\(\s*['"]href['"]\s*,\s*([^\n]+)/gu)];
      assert.deepEqual(outgoing.map(match=>match[1] ?? match[2]),file==='app.js'?['link.url']:[],file);
    }
  }
});

test('危险形状的未知标签与双编码标签仅作为文本处理',()=>{
  const row=inspect({...mockItems[1],ContentText:'<unknown> &lt;em&gt; &amp;lt;strong&amp;gt; List<T>'});
  assert.equal(row.summary,'<unknown> <em> &lt;strong&gt; List<T>');
});

test('单个无前提的独立句不能借邻句的结论',()=>{
  const snippet=clean('JDK 24 中，当虚拟线程进入 synchronized 时要关注 pinning。下一段才会得出结论。');
  assert.equal(locate(snippet,question),null);
});

test('三组模拟样本各四条，条件原句逐字回指且不跨样本', () => {
  assert.deepEqual(demoSets.map(set => set.id), ['iphone','mac','jdk']);
  const identities = new Set();
  for (const set of demoSets) {
    const rows = set.items.map((item,i) => inspectItem(item,i,set.question,sourceLink));
    const expected = {iphone:[2,3], mac:[2], jdk:[2,4]};
    assert.deepEqual(rows.filter(row => row.evidence).map(row => row.rank), expected[set.id], set.id);
    for (const row of rows) {
      assert(row.identity && !identities.has(row.identity));
      identities.add(row.identity);
      if (row.evidence) {
        const {start,end,quote} = row.evidence;
        assert.equal(row.summary.slice(start,end),quote);
      }
    }
  }
  assert(clean(demoSets[0].items[1].ContentText).text.includes('"未知部件"'));
  assert(clean(demoSets[2].items[2].ContentText).text.includes('List<T> & Map<K,V>'));
});
test('iOS 大版本允许返回限定小版本的原句，具体小版本与机型不可替代', () => {
  const set = demoSets[0], raw = set.items[1].ContentText;
  assert(locate(clean(raw),set.question).quote.includes('iOS 18.1'));
  assert(locate(clean(raw.replace('iOS 18.1','iOS 18.1 及以上')),set.question).quote.includes('iOS 18.1 及以上'));
  assert(locate(clean(raw),set.question.replace('iOS 18','iOS 18.1')));
  assert.equal(locate(clean(raw),set.question.replace('iOS 18','iOS 18.0')),null);
  for (const [from,to] of [['iPhone 15','iPhone 15 Pro'],['iOS 18.1','iOS 17.1'],['第三方电池','原装电池'],['iOS 18.1','低于 iOS 18.1']]) {
    assert.equal(locate(clean(raw.replace(from,to)),set.question),null,to);
  }
});
test('M3 双屏要求机型、原生直连、合盖和输出条件在同一句', () => {
  const set = demoSets[1], text = 'MacBook Air M3 仅在合盖时支持原生直连两台外接显示器。';
  assert.equal(locate(clean(text),set.question).quote,text);
  for (const [from,to] of [['Air','Pro'],['M3','M4'],['M3','M3 Max'],['合盖','接电'],['原生直连','通过扩展坞连接'],['两台','一台']]) {
    assert.equal(locate(clean(text.replace(from,to)),set.question),null,to);
  }
  assert.equal(locate(clean('MacBook Air M3 支持双屏。前提是合盖。'),set.question),null);
});
test('模拟接口按问题选池，保留原序和溯源，示例不占真实搜索', async t => {
  const server = createApp({search:async () => { throw Error('示例调用了真实检索'); }});
  const url = await listen(server);
  t.after(() => new Promise(resolve => server.close(resolve)));
  for (const set of demoSets) {
    const res = await fetch(url+'/api/demo',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:set.question})});
    assert.equal(res.status,200);
    const data = await res.json();
    assert.equal(data.mode,'mock');
    assert.equal(data.audit_mode,'fixture_verified');
    assert.equal(data.divergence_groups.length,2);
    assert(data.condition_pills.length>=2);
    for(const group of data.divergence_groups){
      for(const id of group.item_ids){
        const {evidence,summary}=data.rows.find(row=>row.rank===id);
        assert.equal(summary.slice(evidence.start,evidence.end),evidence.quote);
      }
    }
    assert.equal(data.query,set.question);
    assert.deepEqual(data.rows.map(row=>row.url),set.items.map(item=>item.Url));
  }
});

test('十四道浮标题在未配置密钥时返回同题的两组逐字原句', async t => {
  assert.equal(new Set(lakeQuestions).size,14);
  const server=createApp({limit:14,search:async()=>{throw new Problem(503,'CONFIG','未配置知乎访问密钥。');}});
  const url=await listen(server);
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  for(const question of lakeQuestions) {
    const set=lakeDemoSets.find(item=>item.question===question);
    const response=await fetch(url+'/api/demo',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({question})});
    assert.equal(response.status,200,question);
    const data=await response.json();
    assert.equal(data.query,question);
    assert.equal(data.mode,'mock');
    assert.equal(data.degradation,undefined);
    assert.equal(data.audit_mode,'fixture_verified');
    assert.equal(new Set(data.condition_pills).size,2);
    assert.deepEqual(data.rows.map(row=>row.rank),[1,2,3,4]);
    assert.equal(data.divergence_groups.length,2);
    for(const group of data.divergence_groups) {
      assert.equal(group.item_ids.length,1);
      const rank=group.item_ids[0];
      const {summary,evidence}=data.rows[rank-1];
      assert.equal(summary.slice(evidence.start,evidence.end),evidence.quote);
      assert(clean(set.items[rank-1].ContentText).text.includes(evidence.quote));
    }
    if(!demoSets.some(existing=>existing.id===set.id)) {
      assert.deepEqual(data.divergence_groups.map(group=>group.item_ids),[[1],[4]]);
      assert(data.rows.every(row=>row.url===null));
    }
  }
});

test('短查询去掉口语标记，保留版本、主体和限制，探测可传原问句',async ()=>{
  assert.equal(buildZhihuQuery(demoSets[0].question),'iPhone 15 换第三方电池 升级 iOS 18 电池健康度');
  assert.equal(buildZhihuQuery(demoSets[1].question),'MacBook Air M3 不买扩展坞 外接两台显示器 必须 合上盖子');
  assert.equal(buildZhihuQuery('请问 C++ 20 和 .NET 8 在 Linux 下怎么配置？'),'C++ 20 和 .NET 8 在 Linux 下 配置');
  assert.equal(buildZhihuQuery('怎么？'),'怎么？');
  let sent;
  await liveSearch(demoSets[0].question,async(path,params)=>{
    if (path.endsWith('/quota')) return [{APIID:'zhihu_search',RemainingQuota:1}];
    sent=params.Query;
    return {Items:[]};
  },{verbatim:true});
  assert.equal(sent,demoSets[0].question);
});

