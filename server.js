import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { inspectItem } from './evidence.js';
import { sourceLink } from './public/links.mjs';
import { demoAudit, demoSets, lakeDemoSets } from './mock.js';
import { createAuditor, verifyAudit } from './audit.mjs';
import { liveSearch, requestZhihu, Problem } from './zhihu.js';

const assets=new Map([['/',['index.html','text/html']],['/app.js',['app.js','text/javascript']],['/lake.js',['lake.js','text/javascript']],
  ['/examples.mjs',['examples.mjs','text/javascript']],['/links.mjs',['links.mjs','text/javascript']],['/style.css',['style.css','text/css']]]);
async function bodyOf(req) {
  let size=0;
  const chunks=[];
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size+=chunk.length;
    if (size>4096) {
      req.resume();
      throw new Problem(413,'INPUT','请求过长。');
    }
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Problem(400,'INPUT','请求格式无效。'); }
}
const recoverable = new Set(['CONFIG','QUOTA','UNKNOWN_QUOTA','LIMIT','AUTH','UPSTREAM','TIMEOUT','NETWORK','FORMAT']);
const searchZhihu = (question,{signal}) => liveSearch(question,requestZhihu,{signal});

export function createApp({search=searchZhihu,audit=createAuditor(),limit=8,windowMs=60000,now=Date.now,publicDomain=''}={}) {
  const railwayHost = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.up\.railway\.app$/.test(publicDomain) ? publicDomain : '';
  let activeSearch;
  let arrivals=[];
  let followUpArrivals=[];
  const evidenceRefs = new Map();
  const latestByLane = new Map();
  function referenceEvidence(result, simulated, lane) {
    const items = new Map(result.items.map(item => [item.id,item]));
    const expires = now()+30*60_000;
    for (const row of result.rows) {
      if (!row.evidence?.quote || row.summary.slice(row.evidence.start,row.evidence.end)!==row.evidence.quote) continue;
      const ref=randomUUID();
      evidenceRefs.set(ref,{expires,simulated,lane,quote:row.evidence.quote,condition:items.get(row.rank)?.condition || ''});
      row.follow_up_ref=ref;
    }
    for (const [ref, context] of evidenceRefs) {
      if (context.expires<=now() || evidenceRefs.size>400) evidenceRefs.delete(ref);
      else break;
    }
    return result;
  }
  function demoResponse(question,lane) {
    const example=lakeDemoSets.find(set=>set.question===question)
      ?? demoSets.find(set=>set.question===question) ?? demoSets[0];
    const rows=example.items.map((item,index)=>inspectItem(item,index,example.question,sourceLink));
    const result=referenceEvidence(verifyAudit(rows,demoAudit(example.id,rows)),true,lane);
    return {mode:'mock',query:example.question,...result,audit_mode:'fixture_verified'};
  }
  return http.createServer(async (req,res)=>{
    const controller=new AbortController();
    const {signal}=controller;
    res.once('close',()=>{if (!res.writableEnded) controller.abort();});
    const json=(status,body)=>{
      if (res.destroyed) return;
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify(body));
    };
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const authority='127.0.0.1:'+req.socket.localPort;
      const host=req.headers.host;
      const origin=host===authority ? 'http://'+authority
        : railwayHost && host===railwayHost ? 'https://'+railwayHost : '';
      if (!origin || (req.headers.origin && req.headers.origin!==origin)) {
        throw new Problem(403,'ORIGIN','仅接受已配置站点的同源请求。');
      }
      if (req.method==='GET' && assets.has(req.url)) {
        const [name,type]=assets.get(req.url);
        const file=await readFile(new URL('./public/'+name,import.meta.url));
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});
        return res.end(file);
      }
      if (req.method==='GET' && ['/api/fixed-case','/api/fixed-case/jdk'].includes(req.url)) {
        const name=req.url.endsWith('/jdk')
          ? 'zhihu-live-acceptance-20261202-124735-130.json'
          : 'zhihu-phone-candidate-01.json';
        const file=new URL('./samples/'+name,import.meta.url);
        try {
          const captured=JSON.parse(await readFile(file,'utf8'));
          if (!req.url.endsWith('/jdk')) {
            const baselineFile=new URL('./samples/phone-ai-baseline.json',import.meta.url);
            try {
              const baseline=JSON.parse(await readFile(baselineFile,'utf8'));
              if(baseline.question===captured.query && typeof baseline.answer==='string')
                captured.baseline={answer:baseline.answer,model:baseline.model,createdAt:baseline.createdAt};
            } catch(error) { if(error.code!=='ENOENT') throw error; }
          }
          return json(200,captured);
        }
        catch (err) {
          if (err.code==='ENOENT') throw new Problem(404,'CASE_MISSING','本地实测快照缺失。');
          throw err;
        }
      }
      if (req.method!=='POST' || !['/api/search','/api/demo','/api/follow-up'].includes(req.url)) throw new Problem(404,'ROUTE','未找到该接口。');
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??'')) throw new Problem(415,'INPUT','需要 JSON 请求。');
      const body=await bodyOf(req);
      const input=typeof body?.question==='string' ? body.question.trim() : '';
      const lane=typeof body?.lane==='string' && /^[\da-f-]{36}$/.test(body.lane) ? body.lane : null;
      if (req.url==='/api/follow-up') {
        if (input.length<2 || input.length>240) throw new Problem(400,'INPUT','请输入 2 至 240 字的追问。');
        const context=evidenceRefs.get(body.ref);
        if (!context || context.lane!==lane || context.expires<=now()) throw new Problem(410,'EVIDENCE_EXPIRED','原句会话已过期，请重新下钩。');
        followUpArrivals=followUpArrivals.filter(t=>now()-t<windowMs);
        if (followUpArrivals.length>=limit) throw new Problem(429,'LOCAL_LIMIT','追问过于频繁，请稍后试试。');
        followUpArrivals.push(now());
        const reply=await audit.followUp?.(input,context,{signal});
        if (evidenceRefs.get(body.ref)!==context) throw new Problem(410,'EVIDENCE_EXPIRED','检索池已切换，请核对本轮原句。');
        return json(200,{mode:reply?.mode || 'rule',quote:reply?.quote && context.quote.includes(reply.quote) ? reply.quote : ''});
      }
      const demo=req.url==='/api/demo';
      if (!demo && (input.length<2 || input.length>240)) throw new Problem(400,'INPUT','请输入 2 至 240 字的问题。');
      signal.throwIfAborted();
      if (lane) {
        if (!Number.isSafeInteger(body.sequence) || body.sequence<1) throw new Problem(400,'INPUT','检索轮次无效。');
        if ((latestByLane.get(lane) ?? 0)>=body.sequence) throw new Problem(409,'SUPERSEDED','已切换到更新的检索。');
        latestByLane.delete(lane);
        latestByLane.set(lane,body.sequence);
        if (latestByLane.size>400) latestByLane.delete(latestByLane.keys().next().value);
        if (activeSearch?.lane===lane) activeSearch.controller.abort();
      }
      if (!demo) {
        arrivals=arrivals.filter(t=>now()-t<windowMs);
        const anotherSearch=activeSearch && !activeSearch.controller.signal.aborted && (!lane || activeSearch.lane!==lane);
        if (anotherSearch || arrivals.length>=limit) throw new Problem(429,'LOCAL_LIMIT','本地请求限流，请稍后手动重试。');
      }
      for (const [ref,context] of evidenceRefs) if (context.lane===lane) evidenceRefs.delete(ref);
      if (demo) return json(200,demoResponse(input,lane));

      const entry={lane,controller};
      activeSearch=entry;
      arrivals.push(now());
      try {
        const items=await search(input,{signal});
        signal.throwIfAborted();
        if (!items.length) return json(200,{mode:'live',query:input,rows:[],degradation:{kind:'empty',code:'EMPTY',message:'知乎本次未返回摘要。'}});
        const rows=items.slice(0,10).map((item,i)=>inspectItem(item,i,input,sourceLink));
        const result=await audit(input,rows,{signal});
        signal.throwIfAborted();
        return json(200,{mode:'live',query:input,...referenceEvidence(result,false,lane)});
      } catch (error) {
        if (signal.aborted) return json(409,{error:'SUPERSEDED',message:'已切换到更新的检索。'});
        if (error instanceof Problem && recoverable.has(error.code)) {
          return json(200,{mode:'unavailable',query:input,rows:[],degradation:{
            kind:'unavailable',code:error.code,message:error.message,status:error.status,upstream_status:error.upstreamStatus
          }});
        }
        throw error;
      } finally {
        if (activeSearch===entry) activeSearch=undefined;
      }
    } catch (err) {
      const known=err instanceof Problem;
      return json(known?err.status:500,{error:known?err.code:'INTERNAL',message:known?err.message:'服务暂时无法处理请求。'});
    }
  });
}
export async function listen(server,port=0,hostname='127.0.0.1') {
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(port,hostname,()=>{server.off('error',reject); resolve();});
  });
  return 'http://127.0.0.1:'+server.address().port;
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const railway=Boolean(process.env.RAILWAY_ENVIRONMENT_ID);
  const server=createApp({publicDomain:railway ? process.env.RAILWAY_PUBLIC_DOMAIN : undefined});
  const port=Number(process.env.PORT || 4173);
  try {
    let url;
    try {url=await listen(server,port,railway?'0.0.0.0':'127.0.0.1');}
    catch (err) {if (railway || err.code!=='EADDRINUSE') throw err; url=await listen(server);}
    console.log('钩沉已启动 '+url);
  } catch {console.error('本地服务启动失败，请检查端口配置。');process.exitCode=1;}
}
