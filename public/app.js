import { castDuration, lake, sound } from './lake.js';
import { checkLink, sourceLink } from './links.mjs';
import { examples, lakeQuestions, lakeTopics, publishedCase } from './examples.mjs';

const iphoneDemoQuestions = new Set([...examples, ...lakeTopics].filter(item => item.id === 'iphone').map(item => item.question));
const iphoneReferences = new Map([
  [1, {
    next: '先查「设置 → 通用 → 关于本机 → 部件与维修历史」，看看电池是否标为「未知」。',
    label: 'Apple 官方参考 · 核对「未知部件」↗',
    url: 'https://support.apple.com/zh-cn/102658'
  }],
  [2, {
    next: '同时核对电池健康页和维修记录。出现「无法验证」提示时，别只用最大容量百分比判断电池成色。',
    label: 'Apple 官方参考 · 核对电池读数的限制 ↗',
    url: 'https://support.apple.com/zh-cn/103269'
  }]
]);

const el = id => document.getElementById(id);
const query = el('query');
let rows = [];
let queryForResults = "";
const requestLane = crypto.randomUUID();
let sequence = 0;
let currentView;
let lakeUsesDemo = false;

function add(parent, tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.append(document.createTextNode(text));
  parent.append(node);
  return node;
}

function externalLink(parent, label, link, className) {
  const anchor = add(parent, 'a', label, className);
  anchor.href = link.url;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

function source(parent, row, compact = false, simulated = false) {
  if (simulated) {
    add(parent, 'span', '模拟示例 · 无可核验原帖', 'unavailable');
    return;
  }
  const link = sourceLink(row.url);
  if (!link) {
    const label = add(parent, 'span', '无出处', 'unavailable');
    label.title = '无可核验的网页链接';
    return;
  }
  const anchor = externalLink(parent, compact ? '原文 ↗' : '溯源 ↗', link, 'source-link');
  if (compact) anchor.setAttribute('aria-label', '去知乎读原文：' + (row.title || '未提供标题'));
  return anchor;
}

// 折叠只改变展示。完整摘要留在本条结果内，原文链接与展开控件可分别聚焦。

let auditedItems = new Map();
let groupMembers = new Map();
let groupStances = new Map();
let auditMode = 'rule_fallback';
let premise = '';
let order = 'ranked';
const orderButtons = [...el('sort-order').querySelectorAll('button')];
const noteStore = 'gouchen-evidence-notes-v1';
const notes = new Map();
function noteKey(note) {
  return JSON.stringify([note.simulated,sourceLink(note.url)?.identity || note.url || note.title,note.condition,note.quote]);
}
try {
  const previous = JSON.parse(localStorage.getItem(noteStore) || '[]');
  for (const note of Array.isArray(previous) ? previous : []) {
    if (note && ['condition','quote','title','author','question'].every(field => typeof note[field] === 'string')
      && Number.isSafeInteger(note.rank) && typeof note.simulated === 'boolean') {
      note.url = note.simulated ? '' : sourceLink(note.url)?.url || '';
      notes.set(noteKey(note),note);
    }
  }
} catch { /* 私密窗口等情况下可使用当前页面的排查笺。 */ }
el('slip-count').textContent = notes.size;

function anchored(row) {
  const e = row?.evidence;
  return Boolean(e?.quote && row.summary.slice(e.start, e.end) === e.quote);
}

function matchesPremise(row, label) {
  return !label || (anchored(row) && (groupMembers.get(label)?.has(row.rank) ?? auditedItems.get(row.rank)?.condition.includes(label)));
}

let revealTimer;
function focusResult(row, fromLake = false) {
  const id = 'result-' + row.rank;
  const branch = anchored(row) && [...groupMembers].find(([,ranks]) => ranks.has(row.rank))?.[0];
  const switchBranch = fromLake && branch && (!premise || !matchesPremise(row,premise));
  if (premise === null || !el(id) || switchBranch) {
    premise = branch || '';
    renderCards();
  }
  const card = el(id);
  if (!card) return;
  el('results').querySelector('.landed-result')?.classList.remove('landed-result');
  card.classList.add('landed-result');
  if (el('sunk-cards').contains(card)) el('sunk-results').open = true;
  if (!anchored(row)) card.querySelector('details').open = true;
  card.focus({preventScroll:true});
  const reveal = () => {
    if (document.activeElement === card && !el('results').hidden) card.scrollIntoView({block:'nearest',behavior:'instant'});
  };
  clearTimeout(revealTimer);
  if (fromLake && matchMedia('(max-width: 659px) and (prefers-reduced-motion: no-preference)').matches) {
    revealTimer = setTimeout(reveal, castDuration);
  } else reveal();
}

function renderInsufficient(item, row) {
  const details = add(item, 'details');
  const line = add(details, 'summary', '', 'compact-row');
  add(line, 'span', '#' + String(row.rank).padStart(2, '0'), 'rank');
  add(line, 'span', row.title, 'compact-title').title = row.title;
  add(line, 'span', row.author || '作者未提供', 'author');
  add(line, 'span', '未见条件', 'compact-status');
  add(details, 'p', row.summary || '此篇无摘。', 'excerpt');
  source(item, row, true, auditMode === 'fixture_verified');
}

function refreshNotes() {
  el('slip-count').textContent = notes.size;
  try { localStorage.setItem(noteStore,JSON.stringify([...notes.values()])); } catch { /* 保留在当前页面。 */ }
  for (const button of document.querySelectorAll('[data-save-note]')) {
    const saved = notes.has(button.dataset.saveNote);
    button.textContent = saved ? '已收' : '收笺';
    button.title = saved ? '从诗笺移除' : '收入诗笺';
    button.setAttribute('aria-pressed', String(saved));
  }
}

function evidenceActions(card, row, audit) {
  const condition = audit?.condition || '见原句限定';
  const simulated = auditMode === 'fixture_verified';
  const note = {
    question:queryForResults, title:row.title, author:row.author || '作者未提供', rank:row.rank,
    condition, quote:row.evidence.quote, simulated, url:simulated ? '' : sourceLink(row.url)?.url || ''
  };
  const actions = add(card, 'div', '', 'evidence-actions');
  const save = add(actions, 'button', '', 'ref-chip');
  save.type = 'button';
  const key = noteKey(note);
  save.dataset.saveNote = key;
  const saved = notes.has(key);
  save.textContent = saved ? '已收' : '收笺';
  save.title = saved ? '从诗笺移除' : '收入诗笺';
  save.setAttribute('aria-pressed', String(saved));
  save.onclick = () => {
    if (notes.has(key)) notes.delete(key);
    else notes.set(key,note);
    refreshNotes();
  };
  const ask = add(actions, 'button', '再问', 'ref-chip');
  ask.type = 'button';
  ask.setAttribute('aria-expanded','false');
  source(actions,row,false,simulated);

  const reference = simulated && iphoneDemoQuestions.has(queryForResults) && iphoneReferences.get(row.rank);
  if (reference) {
    const context = add(card, 'div', '', 'iphone-reference');
    add(context, 'p', reference.next);
    externalLink(context, reference.label, reference);
  }

  const form = add(card, 'form', '', 'follow-up');
  form.hidden = true;
  ask.onclick = () => {
    form.hidden = !form.hidden;
    ask.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) input.focus();
  };
  const line = add(form, 'div', '', 'follow-row');
  const input = add(line, 'input');
  input.type = 'text';
  input.minLength = 2;
  input.maxLength = 240;
  input.required = true;
  input.placeholder = '循此一句，再问…';
  input.setAttribute('aria-label','针对这条原句的追问');
  const send = add(line, 'button', '问', 'ref-chip');
  send.type = 'submit';
  const reply = add(form, 'div', '', 'follow-reply');
  reply.setAttribute('role','status');
  form.onsubmit = async event => {
    event.preventDefault();
    if (send.disabled) return;
    send.disabled = true;
    const signal = currentView?.controller.signal;
    reply.textContent = '正在核对这条原句…';
    try {
      const response = await fetch('/api/follow-up',{
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({question:input.value.trim(),ref:row.follow_up_ref,lane:requestLane}),
        signal
      });
      const data = await response.json();
      if (signal?.aborted) return;
      if (!response.ok) { reply.textContent = data.message || '追问失败，请稍后重试。'; return; }
      if (!data.quote || !note.quote.includes(data.quote)) {
        reply.textContent = '证据不足。锁定原句未能回答这个追问，可回原文核对。';
        return;
      }
      reply.replaceChildren();
      add(reply,'blockquote',data.quote);
    } catch {
      if (!signal?.aborted) reply.textContent = '暂时无法核对，请稍后重试。';
    } finally {
      send.disabled = false;
    }
  };
}

function renderCards() {
  const awaitingChoice = premise === null;
  el('evidence-view').hidden = awaitingChoice;
  el('browse-evidence').hidden = !awaitingChoice;
  el('reset-premise').hidden = !premise;
  for (const button of orderButtons) button.setAttribute('aria-pressed', String(button.dataset.order === order));
  for (const button of document.querySelectorAll('button[data-premise]')) {
    button.setAttribute('aria-pressed', String(button.dataset.premise === premise));
  }
  for (const branch of document.querySelectorAll('.divergence-entry')) {
    branch.hidden = Boolean(premise && groupMembers.has(premise) && branch.dataset.branch !== premise);
  }
  el('divergence-groups').classList.toggle('one-branch', Boolean(premise && groupMembers.has(premise)));
  el('search-conditions').hidden = !el('divergence').hidden;
  lake.filter(row => anchored(row) && matchesPremise(row, premise));

  const list = el('cards');
  list.replaceChildren();
  const visible = awaitingChoice ? [] : rows.filter(row => matchesPremise(row, premise) && (order === 'original' || anchored(row)));
  const verdict = el('premise-verdict');
  verdict.hidden = !premise;
  verdict.replaceChildren();
  if (premise) {
    const stance = groupStances.get(premise);
    verdict.textContent = premise + (stance ? ' · ' + stance : '');
  }
  if (order === 'ranked') visible.sort((a,b) => {
    const x = auditedItems.get(a.rank), y = auditedItems.get(b.rank);
    return Number(Boolean(b.evidence)) - Number(Boolean(a.evidence))
      || (y?.relevance_score || 0) - (x?.relevance_score || 0)
      || a.rank - b.rank;
  });

  for (const [index,row] of visible.entries()) {
    const audit = auditedItems.get(row.rank);
    const hit = anchored(row);
    const item = add(list, 'li', '', hit ? 'card' : 'card insufficient');
    item.id = 'result-' + row.rank;
    item.dataset.rank = row.rank;
    item.tabIndex = -1;
    item.style.setProperty('--stagger', String(Math.min(index, 8)));
    const rank = '#' + String(row.rank).padStart(2, '0');
    if (!hit) {
      renderInsufficient(item, row);
      continue;
    }
    const raised = order === 'ranked' && row.rank >= 4 && index+1 < row.rank;
    const origin = auditMode === 'fixture_verified' ? '示例' : '知乎';
    const attribution = add(item, 'p', origin + ' · 原排 ' + rank
      + (order === 'ranked' ? ' 浮出' : '') + ' · ' + (row.author || '佚名'), 'source-line');
    attribution.title = raised ? row.title + ' · 浮列第 ' + (index+1) : row.title;
    item.setAttribute('aria-label',row.title);
    const {start,end,quote} = row.evidence;
    const excerpt = add(item, 'blockquote', '', 'excerpt quote-focus');
    excerpt.append(document.createTextNode(row.summary.slice(0,start)));
    add(excerpt,'mark',quote,'evidence-mark');
    excerpt.append(document.createTextNode(row.summary.slice(end)));
    evidenceActions(item,row,audit);
  }

  const sunk = rows.filter(row => !anchored(row));
  el('sunk-results').hidden = !sunk.length;
  el('sunk-label').textContent = '有 ' + sunk.length + ' 条摘要未找到适用条件';
  const sunkList = el('sunk-cards');
  sunkList.replaceChildren();
  for (const row of sunk) {
    const entry = add(sunkList, 'li', '', 'card insufficient');
    if (order === 'original' && !premise) {
      const jump = add(entry, 'button', '#' + row.rank + ' · ' + row.title, 'ref-chip sunk-jump');
      jump.type = 'button';
      jump.addEventListener('click', () => focusResult(row));
    } else {
      entry.id = 'result-' + row.rank;
      entry.tabIndex = -1;
      renderInsufficient(entry, row);
    }
    add(entry, 'p', row.summary
      ? '此摘未见可核对的条件原句。'
      : '此篇无摘。', 'sunk-reason');
  }
}

function showAudit(data) {
  auditedItems = new Map(data.items.map(item => [item.id, item]));
  groupMembers = new Map(data.divergence_groups.map(group => [group.condition_label, new Set(group.item_ids)]));
  groupStances = new Map(data.divergence_groups.map(group => [group.condition_label, group.stance_summary]));
  auditMode = data.audit_mode;
  premise = '';
  order = 'ranked';
  el('sunk-results').open = false;
  const pills = el('search-conditions');
  pills.replaceChildren();
  for (const label of ['', ...data.condition_pills]) {
    const count = rows.filter(row => matchesPremise(row, label)).length;
    if (!count) continue;
    const button = add(pills, 'button', label || '诸句', 'example-chip');
    button.type = 'button';
    button.dataset.premise = label;
    button.addEventListener('click', () => { premise = label; renderCards(); });
  }
  const groups = el('divergence-groups');
  groups.replaceChildren();
  const branches = data.divergence_groups.map(group => ({
    group, cited: rows.filter(row => group.item_ids.includes(row.rank) && anchored(row))
  })).filter(({cited}) => cited.length).sort((a,b) => a.cited[0].rank-b.cited[0].rank);
  for (const [index,{group,cited}] of branches.entries()) {
    const entry = add(groups, 'div', '', 'divergence-entry');
    entry.dataset.branch = group.condition_label;
    const toggle = add(entry, 'button', '', 'branch-choice');
    toggle.type = 'button';
    toggle.dataset.premise = group.condition_label;
    add(toggle, 'span', ['其一','其二','其三'][index] + ' · ', 'branch-label');
    add(toggle, 'span', group.condition_label, 'branch-condition');
    toggle.addEventListener('click', () => {
      premise = premise === group.condition_label ? null : group.condition_label;
      renderCards();
    });
    entry.addEventListener('click', event => {
      if (!event.target.closest('button, details, a') && !window.getSelection().toString()) toggle.click();
    });
    add(entry, 'p', group.stance_summary);
    toggle.title = '循此看第 ' + cited.map(row=>row.rank).join('、') + ' 条原句';
  }
  el('divergence').hidden = groups.childElementCount < 2;
  if (!el('divergence').hidden) premise = null;
  renderCards();
}

el('browse-evidence').onclick = () => {
  premise = '';
  renderCards();
  orderButtons[0].focus({preventScroll:true});
};
el('reset-premise').onclick = () => {
  premise = null;
  renderCards();
  el('divergence-groups').querySelector('button')?.focus({preventScroll:true});
};
for (const button of orderButtons) {
  button.addEventListener('click', () => {
    order = button.dataset.order;
    if (order === 'original') premise = '';
    renderCards();
  });
}
function listInOrder(target, items) {
  target.replaceChildren();
  for (const row of items) {
    const item = add(target, 'li', '', 'case-row');
    add(item, 'span', '#' + String(row.rank).padStart(2, '0'), 'rank');
    const details = add(item, 'details', '', 'case-row-title');
    add(details, 'summary', row.title);
    add(details, 'p', row.summary || '摘要为空', 'excerpt');
    source(item, row, true);
  }
}

function renderConditions(group, panel, choices) {
  group.replaceChildren();
  panel.replaceChildren();
  el('case-outbound').replaceChildren();
  el('case-decision').textContent = '证据不足，尚不能提出新的行动建议。';
  if (!choices.length) {
    add(panel, 'p', '证据不足。可以按原始顺序查看摘要，或回知乎核对上下文。');
    return;
  }

  let buttons;
  function select(index) {
    for (const [i, button] of buttons.entries()) button.setAttribute('aria-pressed', String(i === index));
    panel.replaceChildren();
    el('case-outbound').replaceChildren();
    const choice = choices[index];
    if (!choice.row) {
      el('case-decision').textContent = '这两条摘要均未覆盖我的情况，不能据此决定是否送修。';
      add(panel, 'p', '证据不足。');
      return;
    }
    const {row, quote, explanation} = choice;
    add(panel, 'h3', '哪句原文适用？');
    add(add(panel, 'blockquote', '', 'excerpt'), 'mark', quote, 'evidence-mark');
    add(panel, 'p', explanation, 'case-explanation');
    const meta = add(panel, 'div', '', 'case-meta');
    add(meta, 'span', '知乎 · 原排 #' + row.rank, 'rank');
    add(meta, 'span', row.title + (row.author ? ' · ' + row.author : ''), 'case-source');
    if (choice.linkText) {
      el('case-decision').textContent = choice.decision;
      const anchor = source(el('case-outbound'), row);
      if (anchor) anchor.textContent = choice.linkText;
    } else {
      source(meta, row);
    }
    const review = add(panel, 'details', '', 'case-review');
    add(review, 'summary', '展开该条完整摘要');
    add(review, 'p', row.summary, 'excerpt');
  }

  buttons = choices.map(({condition}, i) => {
    const button = add(group, 'button', condition, 'example-chip');
    button.type = 'button';
    button.addEventListener('click', () => select(i));
    return button;
  });
  select(0);
}

const icons = { CONFIG:'⚙', QUOTA:'−', UNKNOWN_QUOTA:'?', LIMIT:'Ⅱ', LOCAL_LIMIT:'Ⅱ', TIMEOUT:'◷', empty:'∅', loading:'…' };
const provenance=el('provenance');
provenance.addEventListener('pointerenter',event=>{
  if(event.pointerType==='mouse') provenance.open=true;
});
provenance.addEventListener('pointerleave',event=>{
  if(event.pointerType==='mouse' && !provenance.matches(':focus-within')) provenance.open=false;
});
document.addEventListener('pointerdown',event=>{
  if(!provenance.contains(event.target)) provenance.open=false;
});
provenance.addEventListener('keydown',event=>{
  if(event.key==='Escape'){provenance.open=false;el('mode-seal').focus();}
});
function notice(kind, message, mode) {
  const label=mode ?? ({idle:'示例态',loading:'探寻中',edited:'待下钩','no-evidence':'未得原句'})[kind] ?? '未成钩';
  el('mode-seal').textContent=label;
  el('mode-detail').textContent=({
    '示例态':kind==='idle'?'输入自己的问题，即可检索知乎。':'当前展示本地示例，非实时检索。',
    '实测笺':'已保存的知乎检索快照，非实时。',
    '原文笺':'随页面发布的知乎原文排查示例，非实时。',
    '知乎':'本次引文来自知乎检索返回的摘要。',
    '循字':'本次在知乎返回的摘要中按原句与前提词定位。'
  })[label] ?? '';
  const banner = el('notice');
  banner.hidden = !message;
  banner.dataset.state = kind;
  el('notice-icon').textContent = icons[kind] || '!';
  el('notice-text').textContent = message;
  const feedback = el('search-feedback');
  feedback.hidden = !message || ['loading','edited','rules'].includes(kind);
  feedback.textContent = feedback.hidden ? '' : message;
  el('lake-demo-hint').hidden = !lakeUsesDemo || !['CONFIG','idle'].includes(kind);
}

function offerRefinement(question) {
  let hint = '可以补充最影响选择的一项限制，例如使用地点、具体型号或想保留的服务。';
  if (/洗碗机/.test(question)) {
    hint = '有候选机型吗？可以补上型号；还没选型号，可以写明打算利用哪个安装位置。';
  } else if (/换乘|中转/.test(question) && /车票|高铁|火车|列车|车站/.test(question)) {
    hint = '可以补上换乘站和两段车次，再核对适用于该站的走法。';
  } else if (/宽带/.test(question) && /销户|注销|解绑|拆机/.test(question)) {
    hint = '想保留宽带，还是连同宽带一起停用？可以写明办理目标。';
  }
  const feedback = el('search-feedback');
  add(feedback, 'span', ' ' + hint + ' ');
  const edit = add(feedback, 'button', '补充原问题', 'ref-chip');
  edit.type = 'button';
  edit.addEventListener('click', () => {
    query.focus();
    query.setSelectionRange(query.value.length, query.value.length);
  });
}

function syncClear() { el('clear').hidden = !query.value; }

function beginView() {
  currentView?.controller.abort();
  currentView = {controller:new AbortController(),sequence:++sequence,pending:true};
  el('results').setAttribute('aria-busy','true');
  return currentView;
}

function finishView(view) {
  if (currentView !== view) return;
  view.pending = false;
  el('results').setAttribute('aria-busy','false');
}

function editQuery() {
  syncClear();
  if (el('search-feedback').querySelector('button')) {
    notice('edited','问题已修改，按「下钩」重新检索。');
  }
  if (currentView?.pending) {
    currentView.controller.abort();
    finishView(currentView);
    notice('edited','问题已修改，按「下钩」检索。');
  }
  if (!query.value) {
    rows=[];
    el('results').hidden=true;
    el('fixed-case').hidden=true;
    el('first-look').hidden=false;
    fitLakeHeight();
    notice('idle','');
    lake.showHome();
  }
}

async function search(demo = false) {
  const view = beginView();
  const {signal} = view.controller;
  el('first-look').hidden = true;
  fitLakeHeight();
  el('fixed-case').hidden = true;
  el('response').hidden = false;
  el('results').hidden = true;
  rows = [];
  lake.cast();
  lake.reset();
  el('url').value = '';
  el('verdict').textContent = '';
  delete el('verdict').dataset.state;
  notice('loading', demo ? '旧笺将浮…' : '钩已入水…');
  try {
    const res = await fetch(demo ? '/api/demo' : '/api/search', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({question:query.value,lane:requestLane,sequence:view.sequence}), cache:'no-store', signal
    });
    const data = await res.json();
    if (currentView !== view || signal.aborted) return;
    if (!res.ok) { notice(data.error, data.message); return; }
    // 当前会话已确认缺少密钥时，浮标直接走示例，留出实时搜索额度。
    if (!demo) lakeUsesDemo = data.degradation?.code === 'CONFIG';
    queryForResults = data.query;
    rows = data.rows;
    if (!rows.length) {
      const fault=data.degradation;
      if (fault?.kind==='unavailable') {
        if (fault.code==='CONFIG') lake.showHome();
        notice(fault.code, '实时检索未完成。' + fault.message);
      }
      else notice('no-evidence', '知乎本次未返回摘要，无法核对适用条件。可以补充设备、场景或遇到的现象再搜。');
      return;
    }
    const simulated = data.mode === 'mock';
    el('source').dataset.mode = data.audit_mode;
    el('source').textContent = simulated ? '示例／非实时' : '引自知乎';
    const hits = rows.filter(anchored).length;
    const degradation = data.degradation;
    const ruleNotice = degradation?.kind === 'rules' ? degradation.message + '，暂循字句寻索。' : '';
    notice(hits ? 'rules' : 'no-evidence', hits ? ruleNotice : '本批摘要中未找到可核对的条件原句，暂不能据此改变下一步。可展开下方摘要核对。',
      simulated ? '示例态' : !hits ? '未得原句' : ruleNotice ? '循字' : '知乎');
    if (data.mode === 'live' && !hits) offerRefinement(queryForResults);
    showAudit(data);
    el('results').hidden = false;
    el('results').scrollTop = 0;
    const representatives = new Set([...groupMembers.values()].map(ranks => rows.find(row => ranks.has(row.rank) && anchored(row))?.rank));
    lake.pool(rows, row => focusResult(row, true), !el('divergence').hidden, representatives);
    lake.filter(row => anchored(row));
  } catch {
    if (currentView === view && !signal.aborted) notice('network', '无法连接本地服务，请检查服务状态。');
  } finally {
    // 检索没有结果时把判断笺放回首屏，避免只剩一条空搜索栏。
    if (currentView === view && el('results').hidden) {
      el('first-look').hidden = false;
      fitLakeHeight();
    }
    finishView(view);
  }
}

query.addEventListener('input', editQuery);
syncClear();
el('clear').addEventListener('click', () => { query.value = ''; editQuery(); query.focus(); });
el('search').addEventListener('submit', e => { e.preventDefault(); search(); });
document.querySelector('.inquiry-link').addEventListener('click',event=>{
  event.preventDefault();
  window.scrollTo({top:0,behavior:'instant'});
  query.focus({preventScroll:true});
});
examples.forEach(example => {
  const iphone = example.id === 'iphone';
  const chip = add(el(iphone ? 'iphone-preview' : 'examples'), 'button', '', 'example-chip');
  chip.type = 'button';
  chip.id = 'demo-'+example.id;
  chip.title = example.question;
  chip.setAttribute('aria-label', iphone ? '体验 iPhone 电池模拟示例：' + example.question : example.question);
  add(chip, 'span', iphone ? '体验 iPhone 电池模拟示例' : example.topic, 'chip-text');
  chip.addEventListener('click', () => {
    query.value = example.question;
    syncClear();
    search(true);
  });
});

el('url').addEventListener('input', () => { el('verdict').textContent = ''; delete el('verdict').dataset.state; });
el('verify').addEventListener('submit', e => {
  e.preventDefault();
  const result = checkLink(el('url').value, rows);
  el('verdict').textContent = result;
  el('verdict').dataset.state = ({'命中且有线索':'hit','命中但证据不足':'partial','本次搜索未命中':'miss'})[result] || 'invalid';
});

const phoneClaims = [
  {
    rank:1, condition:'肉眼正常，拍出来是滚动黑带',
    quote:'如果摄像头的曝光、读取时序与LED显示屏的驱动时序不匹配，就有可能出现黑色横纹、滚动条纹或者亮度变化。 所以，肉眼看着没有问题，拍摄时却出现异常，并不一定意味着屏幕本身坏了。',
    explanation:'适用于肉眼正常、拍摄 LED 显示屏时才出现滚动黑带的情况。',
    decision:'先对照肉眼和相机看到的画面。摘要解释了黑带可能怎样产生，但没有给出具体设备的检测结果，不能据此决定换屏。',
    linkText:'去知乎看 LED 显示时序怎样影响滚动黑带 ↗'
  },
  {
    rank:7, condition:'彩纹随拍摄角度或距离变化',
    quote:'你可以做个不花钱的小实验：固定屏幕内容，让手机前后移动一点，再轻微旋转拍摄角度。如果波纹的大小、方向明显变化，更符合这种采样现象。',
    explanation:'适用于拍屏时看见彩纹、想区分空间采样现象的情况。不能用这个观察单独解释滚动黑带。',
    decision:'我可以固定画面、改变角度，再观察彩纹的大小和方向。这里补充的是观察方法；摘要里没有答主在具体设备上的亲测结果，仍不足以改变维修决定。',
    linkText:'去知乎看移动手机、旋转角度时要观察什么 ↗'
  }
];
const jdkClaims = [
  {rank:4, condition:'JDK 21', quote:'这个特性很爽，但有个致命前提：虚拟线程在 synchronized 块里做阻塞 I/O 会 pin 住载体线程，Java 21 上不会自动让出，等于把平台线程池耗光。', explanation:'这段限定 Java 21 在同步块内做阻塞 I/O 的行为。'},
  {rank:5, condition:'JDK 24', quote:'在 JDK 21 和 22 里虚拟线程碰到 synchronized 会 pin 住载体线程，JDK 24 通过 JEP 491 重写了对象监视器的实现，虚拟线程在 synchronized 块内阻塞时可以正常从载体线程上卸载了。', explanation:'这段明确给出 JDK 24 在同步块内阻塞时的变化。'}
];
const regression = location.hash === '#jdk-case';
const fixedPreview = regression || location.hash === '#phone-case';

function revealCase() {
  el('response').hidden = true;
  el('fixed-case').hidden = false;
  el('fixed-case').scrollTop = 0;
  window.scrollTo({top:0,behavior:'instant'});
  lake.reset();
  el('case-title').focus({preventScroll:true});
  if (matchMedia('(max-width: 659px)').matches) el('case-title').scrollIntoView({block:'start',behavior:'instant'});
}

function addSourceLoginNote(parent, anchor, id) {
  add(parent, 'p', '知乎原帖可能需要登录，关键证据见本页', 'source-login-note').id = id;
  anchor.setAttribute('aria-describedby', id);
}

// 首屏把「原本打算 → 先做」和原文短引文一起摆出来，不依赖任何接口。
function renderFirstLook() {
  el('flip-was').textContent = publishedCase.was;
  el('flip-then').textContent = publishedCase.then;
  el('flip-scope').textContent = publishedCase.condition;
  el('flip-quote').textContent = publishedCase.quote;
  el('flip-author').textContent = publishedCase.author + ' · 知乎答主';
  const link = sourceLink(publishedCase.url);
  if (!link) return;
  const foot = document.querySelector('#first-look .flip-foot');
  const anchor = externalLink(foot, '查看知乎原文 ↗', link);
  anchor.id = 'flip-source';
  foot.insertBefore(anchor, el('case-open'));
  addSourceLoginNote(foot, anchor, 'flip-login-note');
}
// 窄屏：判断笺在文档流里按内容撑高，题签区排在它下方，湖面随笔增长、页面自然滚动。
const NARROW = '(max-width: 659px)';
const BANK_ROWS = 7;
const BANK_ROW_HEIGHT = 46;

function fitLakeHeight() {
  const lakeEl = el('lake');
  if (!lakeEl) return;
  if (!matchMedia(NARROW).matches) {
    lakeEl.style.removeProperty('height');
    document.body.style.removeProperty('min-height');
    return;
  }
  const bank = document.querySelector('.shore');
  const bankBottom = bank.offsetTop + bank.offsetHeight;
  // 只有首屏题签需要为湖面留出七行；检索结果与案例面板不占这段高度。
  const banking = !el('first-look').hidden;
  const needed = bankBottom + 12 + (banking ? BANK_ROWS * BANK_ROW_HEIGHT + 16 : 0);
  const height = Math.ceil(Math.max(window.innerHeight, needed));
  // 高度先落定再同步重排，避免题签按旧湖面尺寸排一次。
  if (lakeEl.style.height !== height + 'px') {
    lakeEl.style.height = height + 'px';
    document.body.style.minHeight = height + 'px';
    lake.refit();
  }
}

renderFirstLook();
fitLakeHeight();
addEventListener('resize', fitLakeHeight);
// 搜索提示、字体替换等都会改变岸线高度，跟着重算一次。
const shore = document.querySelector('.shore');
if (shore && 'ResizeObserver' in window) new ResizeObserver(fitLakeHeight).observe(shore);
if (document.fonts?.ready) document.fonts.ready.then(fitLakeHeight).catch(() => {});

el('case-open').addEventListener('click', () => {
  const view = beginView();
  el('first-look').hidden = true;
  fitLakeHeight();
  el('results').hidden = true;
  el('legacy-case').hidden = true;
  el('published-case').hidden = false;
  el('case-label').textContent = '原文排查示例｜非实时';
  el('case-title').textContent = publishedCase.title;
  el('published-quote').textContent = publishedCase.quote;
  el('published-author').textContent = '知乎答主 · ' + publishedCase.author;
  el('published-scope').textContent = publishedCase.scope;
  el('published-action').textContent = publishedCase.next;
  const outbound = el('published-source');
  outbound.replaceChildren();
  const anchor = source(outbound, publishedCase);
  if (anchor) {
    anchor.textContent = '去知乎原帖核对拍屏彩纹的排查方法 ↗';
    addSourceLoginNote(outbound, anchor, 'case-login-note');
  }
  notice('fixed','','原文笺');
  revealCase();
  finishView(view);
});

async function openLegacyCase() {
  const view = beginView();
  const {signal} = view.controller;
  el('response').hidden = false;
  el('results').hidden = true;
  el('fixed-case').hidden = true;
  notice('loading','旧笺将浮…');
  try {
    const response = await fetch(regression ? '/api/fixed-case/jdk' : '/api/fixed-case',{signal});
    if (!response.ok) throw new Error('固定样本不可用');
    const snapshot = await response.json();
    if (currentView !== view || signal.aborted) return;
    if (snapshot.mode !== 'live' || !Array.isArray(snapshot.rows)) throw new Error('快照格式不符');
    const choices = (regression ? jdkClaims : phoneClaims).flatMap(claim => {
      const row = snapshot.rows.find(item => item.rank === claim.rank && item.summary.includes(claim.quote));
      return row ? [{...claim, row}] : [];
    });
    if (choices.length) choices.push({condition:'我的情况不在这里'});
    el('published-case').hidden = true;
    el('legacy-case').hidden = false;
    el('case-label').textContent = '实测样本 / 非实时';
    el('case-title').textContent = regression ? '虚拟线程阻塞时，会占住载体线程吗？' : '拍屏横纹 · 候选未入选';
    for (const id of ['case-baseline', 'case-context-title', 'case-background', 'case-next']) el(id).hidden = regression;
    el('case-query').textContent = snapshot.query;
    const baseline = snapshot.baseline;
    el('baseline-source').textContent = baseline
      ? '本地 Ollama · ' + baseline.model + ' · ' + baseline.createdAt.slice(0, 10) + ' · 独立会话，仅输入上面的问题'
      : '本地未保存同题 AI 回答，无法完成对照。';
    const angleAdvice = '调整拍摄角度、使用遮光罩或改变光线环境。';
    el('baseline-lead').textContent = baseline?.answer.includes(angleAdvice) ? '回答节选：“' + angleAdvice + '”' : '';
    const details = el('baseline-answer').closest('details');
    details.open = false;
    details.hidden = !baseline;
    el('baseline-answer').textContent = baseline?.answer ?? '';
    query.value = regression ? '虚拟线程阻塞时，会占住载体线程吗？' : '手机拍屏幕出现横条纹，是屏幕坏了，还是拍摄设置的问题？';
    syncClear();
    renderConditions(el('case-versions'), el('case-evidence'), choices);
    listInOrder(el('case-rows'), snapshot.rows);
    notice('fixed','','实测笺');
    revealCase();
    lake.showCase(choices.filter(choice=>choice.row).length);
  } catch {
    if (currentView !== view || signal.aborted) return;
    el('response').hidden = false;
    el('results').hidden = true;
    notice('network', '本地实测快照不可用。');
  } finally {
    finishView(view);
  }
}
lake.home(lakeQuestions, question => {
  query.value = question;
  syncClear();
  if (lakeUsesDemo) search(true);
  else el('search').requestSubmit();
});
const soundToggle = el('sound-toggle');
if (soundToggle) {
  soundToggle.addEventListener('click', () => {
    const on = sound.toggle();
    soundToggle.setAttribute('aria-pressed', String(on));
  });
  document.addEventListener('visibilitychange', () => sound.syncVisibility());
}
function noteLines(note) {
  const lines = [note.question, note.condition+' 〔原排 #'+note.rank+'〕', note.quote, note.author+' · '+note.title];
  if (note.simulated) lines.push('示例／非实时');
  else if (sourceLink(note.url)) lines.push(note.url);
  return lines;
}
function renderSlip() {
  const content = el('slip-text');
  content.replaceChildren();
  el('copy').disabled = !notes.size;
  if (!notes.size) add(content,'p','笺上尚白。');
  for (const [key,note] of notes) {
    const entry = add(content,'article','','saved-note');
    add(entry,'p',noteLines(note).join('\n'));
    const remove = add(entry,'button','移除','remove-note');
    remove.setAttribute('aria-label','移除：'+note.title);
    remove.type = 'button';
    remove.onclick = () => {
      notes.delete(key);
      refreshNotes();
      renderSlip();
      el('close-slip').focus({preventScroll:true});
    };
  }
  el('copied').textContent = '';
}
el('make-slip').onclick = () => {
  renderSlip();
  el('slip').showModal();
};
el('close-slip').onclick = () => el('slip').close();
el('vertical').onclick = () => el('slip-text').classList.toggle('vertical');
el('copy').onclick = async () => {
  const text = [...notes.values()].map(note => noteLines(note).join('\n')).join('\n\n');
  try { await navigator.clipboard.writeText(text); el('copied').textContent = '已复制'; }
  catch { const range = document.createRange(); range.selectNodeContents(el('slip-text')); getSelection().removeAllRanges(); getSelection().addRange(range); el('copied').textContent = '已选中，可用系统复制。'; }
};
if (fixedPreview) openLegacyCase();
