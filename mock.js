import { examples, lakeTopics } from './public/examples.mjs';
import { lakeDemos } from './lake-demo.js';

// 作者、摘要和内容 ID 全部为合成。位次取数组中的位置。
const fixtures = {
  iphone: [
    ['换完电池，设置里那一栏怎么空了','螺丝留一颗','这台示例 iPhone 15 换第三方电池后，在 <em>iOS 17.4</em> 的电池设置里只有无法验证提示，电池健康度读不出来。','111','211'],
    ['看得到最大容量，读数就可靠吗','口袋里的维修单','同一页设置，上下两行说的是两件事。<br>这台示例 iPhone 15 在 <em>iOS 18.1</em> 下使用第三方电池时，可以看到电池健康度，但维修记录显示&quot;未知部件&quot;。','311'],
    ['为什么有容量百分比，维修记录却还在','抽屉里的万用表','先把「最大容量」和「部件与维修历史」分开看。示例 iPhone 15 在 iOS 18.1 下使用第三方电池时，可以显示电池健康度，但系统仍提示无法验证该部件。只凭这个数字判断成色，很容易看走眼。','312'],
    ['看图能认出这块电池的来历吗','慢半格快门','截图上半截是循环次数，下半截是电池健康度。有读者问过，这是不是升级 iOS 18 就会有的界面？光凭这张裁过的图，连换的是什么电池都说不准。','112','212']
  ],
  mac: [
    ['有两个雷雳口，就能带两块屏吗','桌角的卷尺','我手边那台是 M2 款。显示器一左一右都摆好了，接上才发现原生外接数量和接口数量是两件事。先查芯片，再量桌深。','121','221'],
    ['第二块屏不亮，先看看盖子','线材收纳员','先接电源和外置键鼠，显示器各走一根线。<br><em>MacBook Air M3</em> 不用扩展坞直连两台外接显示器时，必须合盖才能同时点亮两台，开盖只支持一台外接显示器。我的排查顺序是先合盖，再换线。','321'],
    ['一根线的工位，实际用了哪些配件','像素与桌沿','摆桌照片里写着 MacBook Air M3 支持双屏，显示器后面还藏了一个底座。配件清单倒是列得很细：USB-C &amp; HDMI，各一根。照片没有拍到笔记本盖子。','122','222'],
    ['先确认朋友那台是哪一代','窗口排布师','同事把笔记本摊开，两块外接屏也都亮着。仔细问才知道，那是 MacBook Air M4，可以在使用内建屏时再带两台外接显示器。照片里的铰链角度不能回答 M3 的问题。','322']
  ],
  jdk: [
    ['当年为什么要换那把锁','线程边上的椅子','那份排查笔记跑的是 <em>JDK 21</em>。当虚拟线程在 synchronized 里等网络时，长时间的 pinning 会占住载体线程，若需避免这类固定，可评估改用 ReentrantLock。升级运行时后，我会先重新录一份事件。','101','201'],
    ['升级后，先别急着改锁','栈帧之间','这次评审核对的是监视器内的阻塞。<br><em>JDK 24</em> 中，当虚拟线程在 synchronized 同步块内阻塞时，无需仅为避免 pinning 把它换成显式锁。锁竞争本身仍要量。','301'],
    ['在代码评审里贴一张火焰图够吗','日志留白','服务已经升到 JDK 24，评审里贴的是 List<T> &amp; Map&lt;K,V&gt; 的缓存接口。仅凭方法签名，看不出等待发生在哪里。','102','202'],
    ['把监视器和本地调用分开看','半拍采样','在 JDK 24，如果虚拟线程的 pinning 顾虑只来自 synchronized 监视器，就不再需要为此改写同步块。进入本地方法是另一条路径，最好把两段栈分开读。','302']
  ]
};

export const demoSets = examples.map(example => ({
  ...example,
  items: fixtures[example.id].map(([Title,AuthorName,ContentText,id,answer]) => ({
    Title, AuthorName, ContentText, ContentType: answer ? 'Answer' : 'Article', ContentID: answer ?? id,
    Url: (answer ? 'https://www.zhihu.com/question/'+id+'/answer/'+answer : 'https://zhuanlan.zhihu.com/p/'+id) + '?utm_source=mock&utm_medium=demo'
  }))
}));

export const lakeDemoSets = lakeTopics.map(topic => {
  const existing = demoSets.find(set => set.id === topic.id);
  if (existing) return {...existing, ...topic};
  const {front, context, later} = lakeDemos[topic.id];
  const withContext = ([title, author, , , quote, detail]) => [title, author, quote + detail];
  const items = [withContext(front), ...context, withContext(later)]
    .map(([Title, AuthorName, ContentText]) => ({Title, AuthorName, ContentText}));
  return {...topic, items};
});

// 模拟分歧使用固定人工标注，原句仍经过与模型结果相同的逐字校验。
const comparisons = {
  iphone: [
    [1,'iOS 17.4 · 看不到读数','这台模拟设备没有显示健康度。','这台示例 iPhone 15 换第三方电池后，在 iOS 17.4 的电池设置里只有无法验证提示，电池健康度读不出来。'],
    [2,'iOS 18.1 · 有读数但部件未知','这台模拟设备显示了健康度，系统仍未验证该电池。','这台示例 iPhone 15 在 iOS 18.1 下使用第三方电池时，可以看到电池健康度，但维修记录显示"未知部件"。']
  ],
  mac: [
    [2,'MacBook Air M3 · 不经扩展坞','原生直连两台外接屏需要合盖，开盖仅支持一台。','MacBook Air M3 不用扩展坞直连两台外接显示器时，必须合盖才能同时点亮两台，开盖只支持一台外接显示器。'],
    [4,'MacBook Air M4 · 使用内建屏','该机型使用内建屏时仍支持两台外接显示器。','仔细问才知道，那是 MacBook Air M4，可以在使用内建屏时再带两台外接显示器。']
  ],
  jdk: [
    [1,'JDK 21 · 持有同步锁等待网络','这类阻塞可能占住载体线程，可评估显式锁。','那份排查笔记跑的是 JDK 21。当虚拟线程在 synchronized 里等网络时，长时间的 pinning 会占住载体线程，若需避免这类固定，可评估改用 ReentrantLock。'],
    [2,'JDK 24 · 同步块内阻塞','仅为避免这类 pinning，无需把同步块换成显式锁。','JDK 24 中，当虚拟线程在 synchronized 同步块内阻塞时，无需仅为避免 pinning 把它换成显式锁。']
  ]
};

export function demoAudit(id, rows) {
  const lakeDemo = lakeDemos[id];
  const cases = lakeDemo
    ? [[1,...lakeDemo.front.slice(2,5)],[4,...lakeDemo.later.slice(2,5)]]
    : comparisons[id];
  return {
    items:rows.map(row => {
      const match = cases.find(([rank]) => rank === row.rank);
      if (!match) return {id:row.rank,has_evidence:false};
      const [,condition,conclusion,exact_quote] = match;
      return {id:row.rank,has_evidence:true,condition,conclusion,exact_quote,relevance_score:92};
    }),
    divergence_groups:cases.map(([rank,condition,conclusion]) => ({
      condition_label:condition,stance_summary:conclusion,item_ids:[rank]
    })),
    condition_pills:cases.map(([,condition]) => condition)
  };
}
