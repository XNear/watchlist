/* R21 三条命脉之一：纯函数单测 + 导入导出 round-trip
   零依赖，直接把 index.html 里的主脚本塞进 Node vm 跑，不需要浏览器。
   用法：node tools/selftest.mjs */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.resolve(here, '..', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const main = scripts[scripts.length - 1].replace(/\ninit\(\);\s*$/, '\n');

const noopEl = () => ({
  innerHTML: '', textContent: '', value: '', hidden: false, disabled: false,
  dataset: {}, style: {}, classList: { add(){}, remove(){}, toggle(){}, contains(){return false;} },
  querySelector(){ return null; }, querySelectorAll(){ return []; },
  addEventListener(){}, removeEventListener(){}, appendChild(){}, insertAdjacentHTML(){},
  setAttribute(){}, getAttribute(){ return ''; }, focus(){}, select(){}, closest(){ return null; },
  getClientRects(){ return []; }, scrollIntoView(){}, dispatchEvent(){}
});
const doc = {
  getElementById(){ return null; }, querySelector(){ return null; }, querySelectorAll(){ return []; },
  addEventListener(){}, createElement(){ return noopEl(); },
  documentElement: { classList: { add(){}, remove(){}, toggle(){}, contains(){return false;} } },
  body: { classList: { add(){}, remove(){}, toggle(){} } }, activeElement: null
};
const store = {};
const sandbox = {
  document: doc,
  window: {
    addEventListener(){}, crypto: {}, localStorage: null,
    print(){}, __TAURI__: undefined
  },
  crypto: { _n: 0, getRandomValues(a){ this._n++; for (let i=0;i<a.length;i++) a[i] = (i*37+11+this._n*13)&255; } },
  localStorage: { getItem(k){ return store[k] ?? null; }, setItem(k,v){ store[k]=String(v); } },
  TextEncoder, Uint8Array, URL, Blob, Event,
  console, setTimeout, clearTimeout, setInterval(){ return 0; }, clearInterval(){},
  fetch: async()=>{ throw new Error('offline'); }
};
sandbox.window.window = sandbox.window;
sandbox.globalThis = sandbox;

const TEST = String.raw`
/* ---------- 断言器 ---------- */
const R=[];
function ok(name,cond,extra){R.push({name,pass:!!cond,extra:extra===undefined?'':String(extra)});}
function eq(name,a,b){ok(name,a===b,'got '+JSON.stringify(a)+' expected '+JSON.stringify(b));}
function near(name,a,b){ok(name,Math.abs(a-b)<1e-6,'got '+a);}

/* ---------- 1. 校验 / 转义 / 去重 / 合并 ---------- */
ok('esc 转义尖括号与引号', esc('<img onerror="x">')==='&lt;img onerror=&quot;x&quot;&gt;');
ok('esc 处理 null', esc(null)==='');
ok('协议白名单拒绝 javascript:', safeCoverSrc('javascript:alert(1)')==='');
ok('协议白名单拒绝 file/blob/vbscript', ['file:///c/x','blob:xx','vbscript:xx'].every(x=>safeCoverSrc(x)===''));
ok('协议白名单放行本地封面', safeCoverSrc('cover/abc-1.jpg')==='cover/abc-1.jpg');
ok('协议白名单放行 http 图片', safeCoverSrc('https://image.tmdb.org/a.jpg').startsWith('https://'));
ok('genId 是 UUID v4 格式', /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(genId()));
ok('两次 genId 不重复', genId()!==genId());
ok('四态含弃剧', STATUS_ZH.dropped==='弃剧' && statusOf({status:'dropped'})==='dropped');
eq('未知状态回落为看过', statusOf({status:'???'}), 'watched');

/* ---------- 2. v3 数据模型与归一化 ---------- */
const it0=normalizeItem({name:'测试片',recommend:12,releaseDate:'1800-01-01',cover:'javascript:x',
  tags:'科幻;悬疑',scores:{script:99,music:3.3},epRatings:{1:8},rewatch:'2'});
eq('片名保留',it0.name,'测试片');
eq('标签字符串拆数组',it0.tags.length,2);
ok('恶意封面被清空',it0.cover==='');
ok('分项评分被夹到 0–10',it0.scores.script===10 && it0.scores.music===3.3);
eq('单集评分保留',it0.epRatings['1'],8);
eq('重看次数转数字',it0.rewatch,2);
ok('v3 字段齐全',['tmdbId','imdbId','doubanId','channel','edition','place',
  'episodeCur','episodeTotal','airState','epRatings','scores'].every(k=>k in it0));
ok('已删字段不再写入数据层',['subtitle','quality','mood','withWhom','spoiler','season']
  .every(k=>!(k in it0)));
/* 旧数据即使带着这 6 个字段，加载时也要被 normalizeItem 白名单剥掉 */
const itLegacy=normalizeItem({name:'旧片',subtitle:'中字',quality:'4K',mood:'开心',
  withWhom:'朋友',spoiler:true,season:2});
ok('旧数据里的 6 字段加载即清除',['subtitle','quality','mood','withWhom','spoiler','season']
  .every(k=>!(k in itLegacy)));
const db0=normalizeDb({movieList:[it0],dramaList:[],varietyList:[],
  settings:{tmdb:'SECRETKEY',omdb:'X'},filterPresets:[{id:'p1',snap:{}}],
  options:{ratingParts:true,statsScope:'all'},trash:[]});
eq('schemaVersion 升到 3',db0.schemaVersion,3);
ok('R01 密钥不进主数据',!('settings' in db0) && !JSON.stringify(db0).includes('SECRETKEY'));
eq('筛选预设保留',db0.filterPresets.length,1);
ok('选项归一化',db0.options.ratingParts===true && db0.options.statsScope==='all');
eq('空回收站',db0.trash.length,0);
ok('normalizeDb 拒绝非对象',normalizeDb('oops').schemaVersion===3);

/* ---------- 3. 导入校验（R02 + R03 + R01） ---------- */
state.db=db0;
const v1=validateImport(JSON.stringify({schemaVersion:3,movieList:[{
  name:'导入片',recommend:99,releaseDate:'3000-01-01',cover:'javascript:bad',
  scores:{script:5},epRatings:{2:7},rewatch:'3'}],dramaList:[],varietyList:[]}));
ok('合法文件通过',v1.ok);
eq('条数正确',v1.total,1);
ok('越界评分被规整',v1.warns.some(w=>w.includes('越界')));
ok('非法年份被规整',v1.warns.some(w=>w.includes('年份')));
ok('恶意封面被清空',v1.db.movieList[0].cover==='');
eq('分项评分对象未被字符串化',typeof v1.db.movieList[0].scores,'object');
eq('单集评分对象未被字符串化',typeof v1.db.movieList[0].epRatings,'object');
eq('数值字段保持数字',typeof v1.db.movieList[0].rewatch,'number');
const vf=validateImport(JSON.stringify({schemaVersion:99,movieList:[]}));
ok('未来版本被拒绝',!vf.ok && vf.errors.some(e=>e.includes('高于本程序')));
const vb=validateImport('{bad');
ok('坏 JSON 被拒绝',!vb.ok && vb.errors.some(e=>e.includes('不是合法 JSON')));
const vs=validateImport(JSON.stringify({schemaVersion:3,movieList:[],settings:{tmdb:'abc'}}));
ok('导入里的密钥被忽略',!vs.ok || vs.warns.some(w=>w.includes('已忽略')));
const vbig=validateImport('x'.repeat(20*1024*1024+10));
ok('20MB 上限生效',!vbig.ok && vbig.errors.some(e=>e.includes('上限')));

/* ---------- 4. 导入导出 round-trip（字段不丢） ---------- */
const original=normalizeDb({
  schemaVersion:3,movieList:[normalizeItem({id:'m1',name:'流浪地球2',recommend:9.3,
    releaseDate:'2023-01-22',watchDate:'2024-02-10',tags:['科幻'],cover:'cover/m1-1.jpg',
    scores:{script:9,acting:8.5},episodeCur:5,channel:'影院'})],
  dramaList:[normalizeItem({id:'d1',name:'漫长的季节',recommend:9.8,tags:['悬疑'],duration:'12'})],
  varietyList:[],presetTags:['科幻','悬疑'],filterPresets:[{id:'p1',name:'A',snap:{}}],
  options:{ratingParts:true,statsScope:'filtered',statsScopeExplicit:true},
  trash:[{item:normalizeItem({id:'t1',name:'删掉的'}),key:'movieList',cat:'movie',idx:0,deletedAt:'2026-01-01',reason:'删除'}]
});
const wire=JSON.stringify(original,null,2);
const parsed=normalizeDb(JSON.parse(wire));
eq('round-trip 片名',parsed.movieList[0].name,'流浪地球2');
eq('round-trip 小数评分',parsed.movieList[0].recommend,9.3);
eq('round-trip 分项评分',parsed.movieList[0].scores.acting,8.5);
eq('round-trip 集数进度',parsed.movieList[0].episodeCur,5);
eq('round-trip 渠道',parsed.movieList[0].channel,'影院');
ok('round-trip 已删字段不复活',!('spoiler' in parsed.movieList[0])&&!('season' in parsed.movieList[0]));
eq('round-trip 封面引用',parsed.movieList[0].cover,'cover/m1-1.jpg');
eq('round-trip 集数纯数字',parsed.dramaList[0].duration,'12');
eq('round-trip 回收站',parsed.trash[0].item.name,'删掉的');
eq('round-trip 词库',parsed.presetTags.length,2);
eq('round-trip 预设',parsed.filterPresets[0].name,'A');
eq('round-trip 选项',parsed.options.statsScope,'filtered');
eq('统计口径默认全卷',normalizeDb({}).options.statsScope,'all');
eq('旧数据无显式标记迁移为全卷',normalizeDb({options:{statsScope:'filtered'}}).options.statsScope,'all');
eq('显式切换后保留当前筛选',normalizeDb({options:{statsScope:'filtered',statsScopeExplicit:true}}).options.statsScope,'filtered');
eq('round-trip 版本号',parsed.schemaVersion,3);
ok('round-trip 字节级一致',JSON.stringify(parsed)===JSON.stringify(original));

/* ---------- 5. CSV / 日历年历 / Excel 辅助 ---------- */
const T=window.__WL_TEST__;
const csv='片名,年份,我的评分,观看日期,标签,评论\n测试片A,2023,4.5,2024/03/02,科幻;悬疑,好看\n"含,逗号片",2022,3,2024-01-05,剧情,';
const rows=T.parseCsv(csv);
eq('CSV 解析行数',rows.length,3);
eq('CSV 引号内逗号',rows[2][0],'含,逗号片');
const cdb=T.csvToDb(csv,'movie');
eq('CSV 识别为豆瓣',cdb.source,'豆瓣');
eq('CSV 条目数',cdb.total,2);
eq('CSV 五星换算十分制',cdb.db.movieList[0].recommend,9);
eq('CSV 日期规整',cdb.db.movieList[0].watchDate,'2024-03-02');
eq('CSV 标签拆分',cdb.db.movieList[0].tags.length,2);
ok('CSV 缺片名列会报错',!!T.csvToDb('年份,评分\n2023,5','movie').error);
eq('Excel 日期序列号',xlDateVal('2023-01-22'),44948);
eq('Excel 非完整日期回落',xlDateVal('2023'),'');
ok('Excel 公式前缀被挡',xlCell(0,1,2,'=1+1',false).includes('&#39;=1+1'));
ok('Excel inlineStr 不执行公式',xlCell(0,1,2,'普通文本',false).includes('t="inlineStr"'));

/* ---------- 5b. HTML 属性转义：导入 id 不得突破 data-id ---------- */
const evilId='x" onmouseover="alert(1)';
const escId=T.esc(evilId);
ok('id 引号被转义',escId.includes('&quot;')&&!escId.includes('"'));
ok('id 拼进属性不闭合',('<button data-id="'+escId+'">').indexOf('onmouseover="alert(1)"')<0);
ok('正常 id 转义后不变',T.esc('abc-123')==='abc-123');

/* ---------- 6. 重复检测 / 日志脱敏 ---------- */
state.db=normalizeDb({movieList:[
  normalizeItem({id:'a',name:'同名片',releaseDate:'2020-01-01',review:'短'}),
  normalizeItem({id:'b',name:'同名片',releaseDate:'2020-05-05',director:'某导演',synopsis:'较长的简介'})
],dramaList:[],varietyList:[]});
eq('片名+年份找出一组重复',T.findDuplicates().length,1);
const red=T.redact('已加入「秘密片名」到电影卷，密钥 0123456789abcdef0123456789abcdef，路径 C:\\Users\\Near\\x');
ok('脱敏片名',red.includes('[条目]')&&!red.includes('秘密片名'));
ok('脱敏密钥',red.includes('[密钥]')&&!red.includes('0123456789abcdef'));
ok('脱敏路径',red.includes('[路径]'));
ok('诊断文本声明不含影片数据',T.diagText().includes('不含任何影片数据'));

/* ---------- 7. 粘贴识别：分层解析 + 原名决策树 + 置信度 ---------- */
const S1=T.splitTitleLine('名侦探柯南：30号杀人事件 名探偵コナン 30号殺人事件 (2026)');
eq('标题切分·汉字开头原名 片名',S1.name,'名侦探柯南：30号杀人事件');
eq('标题切分·汉字开头原名 原名',S1.original,'名探偵コナン 30号殺人事件');
const S2=T.splitTitleLine('到了30岁还是处男，似乎会变成魔法师 30歳まで童貞だと魔法使いになれるらしい (2020)');
eq('标题切分·全角逗号片名',S2.name,'到了30岁还是处男，似乎会变成魔法师');
eq('标题切分·数字开头原名',S2.original,'30歳まで童貞だと魔法使いになれるらしい');
const S3=T.splitTitleLine('蜘蛛侠：崭新之日 Spider-Man: Brand New Day (2026)');
eq('标题切分·英文冒号原名 片名',S3.name,'蜘蛛侠：崭新之日');
eq('标题切分·原名含空格冒号',S3.original,'Spider-Man: Brand New Day');
const S4=T.splitTitleLine('心灵奇旅 Soul (2020)');
eq('标题切分·纯短原名',S4.original,'Soul');
const S5=T.splitTitleLine('我不是药神');
eq('标题切分·纯中文无原名',S5.original,'');

const P1=T.parsePasted('名侦探柯南：30号杀人事件 名探偵コナン 30号殺人事件 (2026)\n导演: 山本泰一郎\n主演: 高山南,山崎和佳奈\n类型: 动画 / 悬疑\n片长: 110分钟\n上映日期: 2026-04-10');
eq('粘贴·全角冒号片名不丢',P1.name,'名侦探柯南：30号杀人事件');
eq('粘贴·原名来自标题行',P1.originalName,'名探偵コナン 30号殺人事件');
eq('粘贴·原名置信度high',P1._conf.originalName,'high');
eq('粘贴·导演抽取',P1.director,'山本泰一郎');
ok('粘贴·主演抽取',P1.cast.includes('高山南'));
ok('粘贴·题材抽取',P1.tags.indexOf('动画')>=0&&P1.tags.indexOf('悬疑')>=0);
eq('粘贴·片长清洗',P1.duration,'110分钟');
eq('粘贴·上映日期归一',P1.releaseDate,'2026-04-10');

const P2=T.parsePasted('蜘蛛侠：崭新之日 Spider-Man: Brand New Day (2026)\n又名: 蜘蛛人：新宇宙\n剧情简介\n彼得·帕克面对新的敌人，故事围绕多元宇宙展开，充满冒险与抉择。');
eq('粘贴·标题行原名优先于又名',P2.originalName,'Spider-Man: Brand New Day');
ok('粘贴·剧情简介抽取',P2.synopsis.includes('多元宇宙'));
eq('粘贴·简介置信度high',P2._conf.synopsis,'high');

const P3=T.parsePasted('冷门文艺片 A Quiet Place (2018)\n又名: 寂静之地 / 静地');
eq('粘贴·标题行外文直接命中',P3.originalName,'A Quiet Place');

const P4=T.parsePasted('某国产片\n剧情简介\n这是一段足够长的正文，里面带一个冒号：讲述少年如何成长并遇上改变一生的朋友，情节温馨而有力。');
ok('粘贴·正文含冒号不截断',P4.synopsis.includes('讲述少年'));
ok('粘贴·正文完整未被当字段',P4.synopsis.includes('情节温馨'));

const P5=T.parsePasted('只有片名一部电影');
ok('粘贴·只有片名仍返回',!!P5&&P5.name==='只有片名一部电影');
ok('粘贴·无其他字段不误造',!P5.originalName&&!P5.director&&!(P5.tags||[]).length);
eq('粘贴·归一化NBSP',T.pasteNorm('a\u00a0b\r\nc'),'a b\nc');

/* ---------- 6. 长文本 1000 字上限 / 片名查重 ---------- */
eq('长文本上限常量为 1000',LONG_TEXT_MAX,1000);
const long='字'.repeat(1500);
const normLong=normalizeItem({name:'长文测试',review:long,comment:long,synopsis:long});
eq('观后感截到 1000',normLong.review.length,1000);
eq('备注截到 1000',normLong.comment.length,1000);
eq('简介截到 1000',normLong.synopsis.length,1000);
ok('上限内文本不丢',normalizeItem({name:'x',review:'短评'}).review==='短评');
eq('片名归一化忽略大小写与空格',nameKey(' 肖 申克 的 救赎 '),nameKey('肖申克的救赎'));
eq('片名归一化忽略英文大小写',nameKey('Inception'),nameKey('inception'));
const dupBak=state.db;
state.db={movieList:[normalizeItem({id:'a',name:'肖申克的救赎',releaseDate:'1994'}),
                     normalizeItem({id:'b',name:'盗梦空间',releaseDate:'2010'})],
          dramaList:[normalizeItem({id:'c',name:'肖 申克的救赎 ',releaseDate:'2020',status:'watching'})],
          varietyList:[]};
eq('查重命中含空格异写的同名',findNameDups('肖申克的救赎','a').length,1);
eq('查重跨卷命中并带卷名',findNameDups('肖申克的救赎','a')[0].cat,'剧集');
eq('查重排除自身',findNameDups('肖申克的救赎','a').some(x=>x.name==='肖申克的救赎'&&x.year==='1994'),false);
eq('查重不命中不同片名',findNameDups('黑客帝国','a').length,0);
eq('查重空片名返回空',findNameDups('   ','a').length,0);
const dupHit=findNameDups('肖申克的救赎','a')[0];
ok('查重结果带条目 id 可打开',dupHit.id==='c');
eq('查重结果带卷键',dupHit.catKey,'drama');
ok('查重结果带观看日期/评分/观后感标记',
  typeof dupHit.watchDate==='string'&&dupHit.recommend!==undefined&&dupHit.hasReview===false);
ok('查重列表渲染出可点开的条目',dupRowsHtml(findNameDups('肖申克的救赎','a')).indexOf('data-action="dupOpen"')>=0);
state.db=dupBak;

/* ---------- 首次启动空清单 ---------- */
const emptyBak=state.db;
const edb=normalizeDb(emptyDb());
eq('空库电影卷为空',edb.movieList.length,0);
eq('空库剧集卷为空',edb.dramaList.length,0);
eq('空库综艺卷为空',edb.varietyList.length,0);
ok('空库无演示片残留',!/流浪地球|奥本海默|漫长的季节|十三邀/.test(JSON.stringify(edb)));
eq('空库带 schema v3',edb.schemaVersion,3);
state.db=emptyBak;

globalThis.__RESULT__=R;
`;

vm.runInNewContext(main + '\n' + TEST, sandbox, { timeout: 20000 });
const R = sandbox.__RESULT__ || [];
let pass = 0, fail = 0;
for (const r of R) {
  if (r.pass) pass++;
  else { fail++; console.log('FAIL  ' + r.name + (r.extra ? '  → ' + r.extra : '')); }
}
console.log(`\n纯函数 / round-trip 自检：${pass}/${R.length} 通过`);
process.exit(fail ? 1 : 0);
