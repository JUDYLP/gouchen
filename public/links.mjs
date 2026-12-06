// 保留原始 URL（包括查询参数），仅用严格的网页路径生成比对键。
export function sourceLink(raw) {
  if (typeof raw !== 'string' || /[\s\\\x00-\x1f\x7f]/u.test(raw)) return null;
  const path = raw.split(/[?#]/,1)[0];
  const match = /^https:\/\/(?:www\.zhihu\.com\/question\/([1-9]\d*)(?:\/answer\/([1-9]\d*))?|zhuanlan\.zhihu\.com\/p\/([1-9]\d*))\/?$/.exec(path);
  if (!match) return null;
  try { new URL(raw); } catch { return null; }
  const identity = match[3] ? 'article:'+match[3] : match[2] ? 'answer:'+match[2] : null;
  return {url:raw,identity};
}

export function checkLink(input, rows) {
  const link = sourceLink(input.trim());
  if (!link?.identity) return '请输入有效的知乎回答或专栏文章网页链接。';
  const hits = rows.filter(row => row.identity === link.identity);
  if (!hits.length) return '本次搜索未命中';
  return hits.some(row => row.evidence) ? '命中且有线索' : '命中但证据不足';
}