export class Problem extends Error {
  constructor(status,code,message) { super(message); this.status=status; this.code=code; }
}

export function upstreamError(status, code) {
  let problem;
  if (status===429 || code===30001) problem=new Problem(429,'LIMIT','知乎接口限流，请稍后手动重试。');
  else if ([401,403].includes(status) || code===20001) problem=new Problem(403,'AUTH','知乎鉴权失败，请检查服务端凭证。');
  else problem=new Problem(502,'UPSTREAM','知乎接口请求失败，未自动重试。');
  problem.upstreamStatus=status;
  return problem;
}

export async function requestZhihu(path, params, {signal, env=process.env, request=fetch, timeout=8000}={}) {
  const secret=env.ZHIHU_ACCESS_SECRET?.trim();
  if (!secret) throw new Problem(503,'CONFIG','未配置知乎 Access Secret。可点选「试一试」中的问题查看模拟摘要。');
  const url=new URL(path,'https://developer.zhihu.com');
  url.search=new URLSearchParams(params);
  const deadline=AbortSignal.timeout(timeout);
  try {
    const res=await request(url,{method:'GET',redirect:'error',signal:signal ? AbortSignal.any([signal,deadline]) : deadline,
      headers:{Authorization:'Bearer '+secret,'X-Request-Timestamp':String(Math.floor(Date.now()/1000)),'Content-Type':'application/json'}});
    signal?.throwIfAborted();
    deadline.throwIfAborted();
    if (!res.ok) throw upstreamError(res.status);
    const body=await res.json();
    signal?.throwIfAborted();
    deadline.throwIfAborted();
    if (body.Code!==0) throw upstreamError(res.status,body.Code);
    return body.Data;
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    if (err instanceof Problem) throw err;
    if (['AbortError','TimeoutError'].includes(err.name)) throw new Problem(504,'TIMEOUT','知乎接口超时，未自动重试。');
    throw new Problem(502,'NETWORK','无法读取知乎接口响应，未自动重试。');
  }
}

// 构造知乎检索词。只改请求用词，保留原始问句做后续证据审计。
export function buildZhihuQuery(question) {
  const compact = question.normalize('NFKC')
    .replace(/^(?:请问|想问一下|我想知道|有人知道)[，、：:\s]*/u, '')
    .replace(/还要为了|还需要为了|有没有必要|是不是|能不能|可不可以|后?还能(?:看到|查看|看)|怎么|如何|为什么|是否|要不要|还是|回事/gu, ' ')
    .replace(/(?:换掉)?[吗么呢吧呀啊]+(?=\s*[？?！!。。，,；;]|\s*$)/gu, ' ')
    .replace(/(?:为了)?避免(?=\s*(?:[A-Za-z]|虚拟线程))/gu, ' ')
    .replace(/把(?=\s*[A-Za-z])/gu, ' ')
    .replace(/必须|仅在|前提是/gu, term => ' ' + term + ' ');
  const words = compact.match(/\p{Script=Han}+|\.?[A-Za-z0-9]+(?:[._/-][A-Za-z0-9]+)*(?:\+\+|#)?/gu) ?? [];
  return [...new Set(words)].join(' ') || question;
}

export async function liveSearch(query, request=requestZhihu, {verbatim=false,signal}={}) {
  signal?.throwIfAborted();
  const quota=await request('/api/v1/quota',{APIIDs:'zhihu_search'},{signal});
  signal?.throwIfAborted();
  const item=Array.isArray(quota) && quota.find(row=>row.APIID==='zhihu_search');
  if (!Number.isSafeInteger(item?.RemainingQuota)) throw new Problem(503,'UNKNOWN_QUOTA','未能确认免费余量，本次未发起搜索。');
  if (item.RemainingQuota<=0) throw new Problem(409,'QUOTA','知乎搜索免费余量不足，本次未发起搜索。');
  const result=await request('/api/v1/content/zhihu_search',{Query:verbatim ? query : buildZhihuQuery(query),Count:'10'},{signal});
  signal?.throwIfAborted();
  if (!Array.isArray(result?.Items) || result.Items.some(row=>!row || !['Title','AuthorName','ContentText','Url'].every(k=>typeof row[k]==='string'))) {
    throw new Problem(502,'FORMAT','搜索结果结构与接口文档不符。');
  }
  return result.Items;
}
