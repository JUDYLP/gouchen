// 客户端只共享问题目录，样本留在服务端。
export const examples = [
  {id:'iphone', topic:'iPhone 电池健康度', tag:'01 · 系统版本', question:'iPhone 15 换第三方电池，升级 iOS 18 后还能看电池健康度吗？', keywords:'iPhone 15 iOS 18.1 第三方电池 健康度 未知部件'},
  {id:'mac', topic:'MacBook 外接双屏', tag:'02 · 硬件条件', question:'MacBook Air M3 不买扩展坞，外接两台显示器必须合上盖子吗？', keywords:'MacBook Air M3 外接两台显示器 合盖 直连'},
  {id:'jdk', topic:'JDK 虚拟线程', tag:'03 · 并发版本', question:'JDK 24 还要为了避免虚拟线程 pinning 把 synchronized 换掉吗？', keywords:'JDK 24 虚拟线程 synchronized pinning'}
];

// 共享题库标识与问句。原始样本和分歧对照留在服务端。
export const lakeTopics = [
  ['services','为什么现在越来越多人说不要盲目用微服务？'],
  ['jdk',examples[2].question],
  ['mysql','MySQL 千万级大表深度翻页，为什么 offset 会慢到卡死？'],
  ['kubernetes','个人开发者部署小型 AI 应用，有必要上 Kubernetes 吗？'],
  ['mac',examples[1].question],
  ['charge','笔记本长期插电使用，要不要开启 80% 电池养护限制？'],
  ['iphone','iPhone 15 换第三方电池升级 iOS 18 后还能看电池健康度吗？'],
  ['ssd','固态硬盘做冷数据长期断电保存，真的会丢数据吗？'],
  ['qin','如果给秦始皇一门意大利炮，他能打下整个欧亚大陆吗？'],
  ['skill','在绝对实力面前，所有的计谋和技巧真的毫无用处吗？'],
  ['notes','普通人坚持每天写学习笔记，三年后真的会有质变吗？'],
  ['career','程序员过了 35 岁，真正决定去留的分水岭到底是什么？'],
  ['water','租房装反渗透净水器会破坏房东水龙头吗？'],
  ['ev','新手第一辆车直接买纯电还是插混，冬天续航会打几折？']
].map(([id,question]) => ({id,question}));

export const lakeQuestions = lakeTopics.map(({question}) => question);

// 公开回答中的短引文随前端发布，完整上下文由知乎原帖提供。
export const publishedCase = {
  title: '手机拍电脑屏出现彩纹，先检查什么？',
  author: '甘苦谈',
  url: 'https://www.zhihu.com/question/2091493824090658054/answer/2092259501344814516',
  quote: '如果肉眼本来就能看到固定彩斑、换画面后仍在同一位置，那已经超出“只在拍照时出现摩尔纹”的范围，应另外检查屏幕。仅因手机拍出了纹路就买滤镜、换显示器，依据还不够。',
  scope: '适用于肉眼能看到彩斑，且换画面后彩斑仍停在原处的情况。',
  condition: '肉眼能看到彩斑，且换画面后彩斑仍停在原处',
  was: '买滤镜、换显示器（当成摩尔纹）',
  then: '换一张纯色画面；肉眼仍见同一位置彩斑，就记录位置、先查屏幕',
  next: '先换一张不同颜色的纯色画面。如果肉眼仍能看到同一位置的彩斑，就记录位置、优先检查屏幕。如果彩纹只出现在照片里，先改变拍摄距离和角度做对照。'
};
