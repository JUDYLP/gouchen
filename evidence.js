import { readFileSync } from 'node:fs';
const entities = JSON.parse(readFileSync(new URL('./entities.json', import.meta.url)));
const entity = /&(#x[\da-f]+|#\d+|[a-z][a-z\d]*);/gi;

function decode(match, body) {
  if (!body.startsWith('#')) return Object.hasOwn(entities, body) ? entities[body] : match;
  const hex = body[1].toLowerCase() === 'x';
  const n = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
    ? String.fromCodePoint(n) : '\ufffd';
}

// 先处理白名单标签，再单次解码。折叠空白时另存换行边界，坐标始终指向最终字符串。
export function clean(raw) {
  const decoded = raw.replace(/<br\s*\/?>/gi, '\n').replace(/<\/?(?:em|b|strong)>/gi, '')
    .replace(entity, decode).trim();
  let text = '';
  const breaks = [];
  for (const part of decoded.match(/\s+|\S+/gu) ?? []) {
    if (/\s/u.test(part)) {
      if (/[\n\r\u2028\u2029]/u.test(part)) breaks.push(text.length);
      text += ' ';
    } else text += part;
  }
  return {text, breaks};
}

function sentences({text, breaks}) {
  const ends = new Set([...breaks, text.length]);
  for (const match of text.matchAll(/[。！？；]+[”’」』）]*/gu)) ends.add(match.index + match[0].length);
  const slices = [];
  let start = 0;
  for (const end of [...ends].sort((a,b) => a-b)) {
    while (start < end && text[start] === ' ') start++;
    if (end > start) slices.push({start, end, quote:text.slice(start,end)});
    start = end;
  }
  return slices;
}

const stop = new Set('jdk java python node js v version do does i need should is the in to for on a an of when and if 在 为了 避免 是否 可以 需要 如何 怎么 这个 还要 条件 情况 下 时 把 换掉 为什么 什么 使用 对于 环境 版本'.split(' '));
const vocabulary = ['虚拟线程','只读模式','严格模式','阻塞','高并发','本地方法','事务','索引','缓存','分区','快照','同步块'];
const seg = new Intl.Segmenter('zh-CN',{granularity:'word'});
const familyVersion = /\b(jdk|java|python|node(?:\.js)?|mysql|postgresql|redis|go|rust|typescript|kubernetes|spring(?:\s+boot)?|ios|iphone|m(?=\d))\s*[-v]?\s*(\d+(?:\.\d+)*(?:[-+][a-z\d.]+)?)(?![\w.])/gi;
const versionNumber = /(?<![a-z\d.])v?(\d+(?:\.\d+)*)(?![a-z\d.])/gi;
function versions(text) {
  const paired = [...text.matchAll(familyVersion)].map(m => {
    const family = m[1].toLowerCase();
    const suffix = ['iphone','m'].includes(family)
      ? text.slice(m.index + m[0].length).match(/^\s*(pro\s+max|pro|max|plus|ultra|mini)\b/i)?.[1] : '';
    return [family, m[2].toLowerCase() + (suffix ? ' ' + suffix.toLowerCase() : '')];
  });
  const rest = text.replace(familyVersion,' ');
  return [...paired,...[...rest.matchAll(versionNumber)].map(m => ['',m[1]])];
}
// 所有显式硬件条件逐句核对，允许口语同义写法。
const hardwareConcepts = [
  /第三方电池|非(?:原装|原厂)电池/i,
  /电池健康(?:度|状况)?|最大容量/i,
  /(?:不(?:买|用|接|使用)|无需(?:购买|使用)?|不通过|没有)扩展坞|(?:原生)?直连/i,
  /外接(?:两台|两块|两个|双)(?:显示器|屏幕|屏)|(?:两台|两块|两个)外接(?:显示器|屏幕|屏)|外接双屏|双屏输出/i,
  /合(?:上|起)?(?:笔记本)?盖(?:子)?|闭盖|盒盖/i,
  /开盖|打开(?:笔记本)?盖(?:子)?/i,
  /\bmacbook\s*air\b/i
];
function versionMatches([family,value], [foundFamily,foundValue]) {
  if (family && foundFamily !== family) return false;
  // iOS 大版本问题可返回该分支内更具体的线索，原句保留完整小版本条件。
  return value === foundValue || (family === 'ios' && /^\d+$/.test(value) && foundValue.startsWith(value + '.'));
}

function confirmsQualifier(sentence, qualifier) {
  const text=sentence.toLowerCase().replace(/\s+/g,'');
  const term=qualifier.toLowerCase().replace(/\s+/g,'');
  let pos=text.indexOf(term);
  while (pos!==-1) {
    if (!/(?:不|未|非|并非|没有|尚未|不再|除外)$/.test(text.slice(0,pos))) return true;
    pos=text.indexOf(term,pos+1);
  }
  return false;
}

function includesTerm(sentence, term) {
  if (/^[a-z]/i.test(term)) {
    return (sentence.toLowerCase().match(/[a-z][a-z\d_.+#-]*/g) ?? []).includes(term);
  }
  return sentence.includes(term);
}

export function conditions(question) {
  const rest = question.toLowerCase().replace(familyVersion,' ').replace(versionNumber,' ');
  const terms = (rest.match(/[a-z][a-z\d_.+#-]*/g) ?? []).filter(term => !stop.has(term));
  terms.push(...vocabulary.filter(term => rest.includes(term)));
  // 显式限定短语必须在原句中得到确认；不会把缺失前提的句子算作命中。
  const qualifiers = [...rest.matchAll(/(?:仅在|只有在|如果|当|在)([^，。？！,?]{1,36}?)(?:的情况下|情况下|模式下|环境下|时|下)(?=[，,。？！?\s]|[\u3400-\u9fff]|$)/gu)]
    .map(m => m[0].replace(/^(?:仅在|只有在|如果|当|在)/,'').replace(/(?:的情况下|情况下|时|下)$/,'').trim()).filter(Boolean);
  // 带明确方向的开关条件整体匹配，避免把“禁用”与“启用”混为一谈。
  const modes = rest.match(/(?:未启用|未开启|未禁用|未关闭|启用|开启|禁用|关闭)\s*[a-z][a-z\d_.+-]*/gi) ?? [];
  qualifiers.push(...modes);
  const hardware = hardwareConcepts.filter(pattern => pattern.test(question));
  if (!terms.length && !hardware.length) {
    for (const {segment,isWordLike} of seg.segment(rest)) {
      if (isWordLike && segment.length >= 2 && !stop.has(segment)) terms.push(segment);
    }
  }
  return {versions:versions(question), terms:[...new Set(terms)], qualifiers, hardware};
}

const premise = /如果|若|仅在|前提是|除非|必须.{1,24}才|(?:合盖|闭盖|开盖)(?:时|后|状态)|及以上版本|当.{1,56}时|(?:启用|开启|关闭|禁用|持有|使用|运行在|执行|进入).{1,56}(?:时|下|期间|情况下)|(?:模式|环境|条件)下|在.{1,56}(?:时|期间)|\b(?:if|when|provided)\b/i;
const outcome = /仅支持|只支持|可(?:以)?(?:查看|显示|看到)|才能|不再|无需|不必|不能|并不|不会|仍会|仍需|必须|可以|能够|才会|会导致|需要|应当|不支持|支持|则.{1,30}|\b(?:must|can|cannot|no longer|need not)\b/i;

export function locate(cleaned, query) {
  const {versions:wanted, terms, qualifiers, hardware} = conditions(query);
  if ((!terms.length && !hardware.length) || (!wanted.length && !qualifiers.length && !hardware.length && !terms.some(t => vocabulary.includes(t) || /linux|windows|macos/i.test(t)))) return null;
  return sentences(cleaned).find(({quote}) => {
    if (/[？?]|尚未(?:确认|验证)|有待(?:验证|确认)|未能确认|待验证/.test(quote)) return false;
    // 不推断范围的覆盖关系，也不把“在 JDK 24 之前”解释成适用于 JDK 24。
    const rangeText = wanted.some(([family]) => family === 'ios')
      ? quote.replace(/(\biOS\s*\d+(?:\.\d+)*)\s*及以上/gi, '$1') : quote;
    if (wanted.length && /(?:早于|低于|小于|高于|超过|除去|不适用于|不包括|并非|不是|[<>])\s*(?:[A-Za-z]+\s*)?v?\d|\d(?:\.\d+)*\s*(?:之前|以前|之后|以后|以上|以下|以外|除外|及以上|及以下|及更[早晚])|\d\s*[-~至到]\s*(?:[a-z]+\s*)?\d/i.test(rangeText)) return false;
    const found = versions(quote);
    if (!wanted.every(target => found.some(candidate => versionMatches(target,candidate)))) return false;
    if (found.some(candidate => wanted.some(([family]) => family === candidate[0]) && !wanted.some(target => versionMatches(target,candidate)))) return false;
    if (!hardware.every(pattern => pattern.test(quote))) return false;
    return terms.every(t => includesTerm(quote,t)) && qualifiers.every(q => confirmsQualifier(quote,q))
      && premise.test(quote) && outcome.test(quote);
  }) ?? null;
}

export function inspectItem(item, index, query, parseLink) {
  const cleaned = clean(item.ContentText);
  const source = parseLink(item.Url);
  return {rank:index+1, title:clean(item.Title).text, author:item.AuthorName, summary:cleaned.text,
    evidence:locate(cleaned,query), url:source?.url ?? null, identity:source?.identity ?? null};
}
