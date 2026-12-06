import test from 'node:test';
import assert from 'node:assert/strict';
import {createAuditor, verifyAudit} from '../audit.mjs';
import { clean } from '../evidence.js';

const quote21 = '在 JDK 21 下，如果虚拟线程在同步块内阻塞，载体线程仍会被占用。';
const quote24 = '在 JDK 24 下，如果虚拟线程在同步块内阻塞，载体线程可以释放。';
const rows = [
  {rank:1,summary:'原文 <img> List<T>。 '+quote21,evidence:{quote:quote21}},
  {rank:2,summary:quote24,evidence:null},
  {rank:3,summary:'正文只有一段。',evidence:null}
];
const audit = {
  items:[
    {id:2,has_evidence:true,condition:'JDK 24',conclusion:'载体线程可以释放。',exact_quote:quote24,relevance_score:90},
    {id:1,has_evidence:true,condition:'JDK 21',conclusion:'载体线程仍会被占用。',exact_quote:quote21.replace('下，如果','下，\n 如果').replace(' 下，\n 如果',' 下，如果'),relevance_score:82},
    {id:3,has_evidence:true,condition:'JDK 24',conclusion:'不存在的结论。',exact_quote:quote24,relevance_score:100}
  ],
  condition_pills:['JDK 24','不存在','JDK 21'],
  divergence_groups:[
    {condition_label:'JDK 24',stance_summary:'载体线程可以释放。',item_ids:[2,3,100]},
    {condition_label:'JDK 21',stance_summary:'载体线程仍会被占用。',item_ids:[1]},
    {condition_label:'虚构',stance_summary:'无效',item_ids:[3]}
  ]
};
const key = {LLM_API_KEY:'test-only-placeholder', LLM_BASE_URL:'http://127.0.0.1:9/v1', LLM_MODEL:'test-model'};
const ok = content => ({ok:true,json:async () => ({choices:[{message:{content}}]})});

test('引用逐字校验、跨条拒绝、分歧引用清理、保持 API 位次', () => {
  const result = verifyAudit(rows,audit);
  assert.equal(result.audit_mode,'llm_verified');
  assert.deepEqual(result.rows.map(row=>row.rank),[1,2,3]);
  assert.equal(result.items[2].has_evidence,false);
  assert.equal(result.items[2].exact_quote,'');
  assert.equal(result.rows[2].evidence,null);
  assert.deepEqual(result.divergence_groups.map(g=>g.item_ids),[[2],[1]]);
  assert.deepEqual(result.condition_pills,['JDK 24','JDK 21']);
  for (const row of result.rows.filter(r=>r.evidence)) {
    assert.equal(row.summary.slice(row.evidence.start,row.evidence.end),row.evidence.quote);
  }
  const paraphrase = structuredClone(audit);
  paraphrase.items[0].condition='已迁移到新版本';
  paraphrase.divergence_groups[0].condition_label='升级后的运行时';
  const paraphrased = verifyAudit(rows,paraphrase);
  assert.equal(paraphrased.items[1].has_evidence,true);
  assert.equal(paraphrased.items[1].condition,'已迁移到新版本');
  assert.equal(paraphrased.divergence_groups[0].condition_label,'升级后的运行时');
  assert(paraphrased.condition_pills.includes('升级后的运行时'));
  paraphrase.items[0].exact_quote=quote24.replace('可以','不可以');
  assert.equal(verifyAudit(rows,paraphrase).items[1].has_evidence,false);
  assert.deepEqual(verifyAudit(rows,paraphrase).divergence_groups,[]);
  const spaced = structuredClone(audit);
  spaced.items[0].exact_quote = quote24.replace('JDK 24','JDK \n 24');
  assert.equal(verifyAudit(rows,spaced).items[1].exact_quote,quote24);
  const acrossLines=rows.map(row=>({...row,summary:clean(row.summary.replace('JDK 24','JDK　\r\n 24')).text}));
  spaced.items[0].exact_quote=quote24.replace('JDK 24','JDK\t　24');
  const anchored=verifyAudit(acrossLines,spaced).rows[1];
  assert.equal(anchored.summary.slice(anchored.evidence.start,anchored.evidence.end),quote24);
});

test('只发送问题和清洗后摘要，模型失败、密钥缺失、示例模式均可降级',async () => {
  let sent = 0;
  let auditPrompt = '';
  const auditor = createAuditor({env:key,request:async (url,options)=>{
    sent++;
    assert.equal(url.pathname,'/v1/chat/completions');
    assert.equal(options.redirect,'error');
    const body=JSON.parse(options.body);
    auditPrompt = body.messages[0].content;
    assert.equal(body.model,'test-model');
    const data=JSON.parse(body.messages[1].content);
    assert.deepEqual(data.items[0],{id:1,summary:rows[0].summary});
    return ok('invalid JSON');
  }});
  assert.equal((await auditor('问题',rows)).audit_mode,'rule_fallback');
  assert.equal((await auditor('问题',rows,{useModel:false})).audit_mode,'rule_fallback');
  assert.equal((await createAuditor({env:{},request:()=>{throw Error('unexpected');}})('问题',rows)).degradation.code,'MODEL_CONFIG');
  assert.equal(sent,1);
  assert.match(auditPrompt,/各有优劣.*has_evidence=false/);
  assert.match(auditPrompt,/优先摘录.*具体版本、硬件条件、使用场景或踩坑反例/);
});

test('追问只能引用完整原句，保留句中的否定词',async () => {
  const quote='在该版本下，不能释放。';
  let exact_quote='能释放。';
  const audit=createAuditor({env:key,request:async()=>ok(JSON.stringify({exact_quote}))});
  const context={quote,condition:'该版本'};
  assert.deepEqual(await audit.followUp('能释放吗？',context),{quote:'',mode:'model'});
  exact_quote=quote;
  assert.deepEqual(await audit.followUp('能释放吗？',context),{quote,mode:'model'});
});

test('超时、中间失败和满并发都回到规则，释放后可再次模型审计',async () => {
  const timed = createAuditor({env:key,timeout:12,request:async (url,{signal})=>new Promise((resolve,reject)=>{
    const keepAlive=setTimeout(()=>resolve({ok:false}),200);
    signal.addEventListener('abort',()=>{clearTimeout(keepAlive);reject(signal.reason);},{once:true});
  })});
  assert.equal((await timed('问题',rows)).degradation.code,'MODEL_TIMEOUT');
  for (const [status,code] of [[429,'MODEL_LIMIT'],[500,'MODEL_UPSTREAM']]) {
    const offline=createAuditor({env:key,request:async()=>new Response('',{status})});
    const result=await offline('问题',rows);
    assert.equal(result.audit_mode,'rule_fallback');
    assert.equal(result.degradation.code,code);
    assert.equal(result.rows[0].evidence.quote,quote21);
  }
  let release, calls=0;
  const queued=createAuditor({env:key,concurrency:1,request:async()=>{
    if (++calls===1) await new Promise(resolve=>{release=resolve;});
    return ok(JSON.stringify(audit));
  }});
  const awaiting=queued('问题',rows);
  assert.equal((await queued('量满',rows)).degradation.code,'MODEL_BUSY');
  release();
  assert.equal((await awaiting).audit_mode,'llm_verified');
  assert.equal((await queued('已释放',rows)).audit_mode,'llm_verified');
});
