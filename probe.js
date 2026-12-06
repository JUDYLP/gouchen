import { mkdir, writeFile } from 'node:fs/promises';
import { liveSearch,Problem } from './zhihu.js';
import { examples } from './public/examples.mjs';
import { inspectItem } from './evidence.js';
import { sourceLink } from './public/links.mjs';

// 由操作者显式启动。每组独立预查余量，任一失败即停止。
try {
  const selected = process.argv[2] ?? 'hardware';
  const topics = selected === 'hardware' ? examples.slice(0,2) : examples.filter(example => example.id === selected);
  if (!topics.length) throw new Problem(400,'TOPIC','题目可选 hardware、iphone、mac 或 jdk。');
  for (const {id, question, keywords} of topics) {
    for (const [name,query] of [['full',question],['short',keywords]]) {
      const items=await liveSearch(query, undefined, {verbatim:true});
      const rows=items.map((item,i)=>({
        ...inspectItem(item,i,question,sourceLink),
        hasEm:/<\/?em>/i.test(item.ContentText),
        hasEntity:/&(?:#\w+|\w+);/.test(item.ContentText),
      }));
      const folder=new URL('./samples/',import.meta.url);
      await mkdir(folder,{recursive:true});
      await writeFile(new URL(id+'-'+name+'-'+Date.now()+'.json',folder),JSON.stringify({mode:'live',query,rows},null,2),{flag:'wx'});
      console.log(id+' '+name+' · '+rows.length+' 条，命中位次 '+(rows.filter(r=>r.evidence).map(r=>r.rank).join('、')||'无')+
        '，含 em '+rows.filter(r=>r.hasEm).length+' 条，含实体 '+rows.filter(r=>r.hasEntity).length+' 条。链接可打开性待人工核验。');
    }
  }
} catch (err) {
  console.error(err instanceof Problem?err.message:'探测停止。');
  process.exitCode=1;
}
