/**
 * 批量补「简介」：按片名去 TMDB 查中文剧情简介，写回观影清单.json
 *
 * 用法（先关闭 App，否则应用内存里的旧数据会覆盖脚本写入的结果）：
 *   node fetch-synopsis.mjs --key=你的TMDB密钥            # 正式写入
 *   node fetch-synopsis.mjs --key=你的TMDB密钥 --dry      # 只看命中，不写文件
 *   node fetch-synopsis.mjs --key=你的TMDB密钥 --force    # 连已有简介的也重新抓
 *
 * 设计原则：
 * - 只填空缺。默认不覆盖你已经手写过的简介，避免把自有文字冲掉。
 * - 名称必须对得上 + 年份不能差太远，宁可漏抓也不写错片。
 * - 中文简介为空就留空，不拿英文凑数（英文简介混在中文清单里更难看）。
 */
import fs from 'node:fs';

const API = 'https://api.tmdb.org/3';
const args = process.argv.slice(2);
const arg = (n, d) => {
  const hit = args.find(x => x.startsWith('--' + n + '='));
  return hit ? hit.slice(n.length + 3) : d;
};

const KEY   = arg('key', process.env.TMDB_KEY || '');
const FILE  = arg('file', 'C:/Users/Near/Desktop/观影清单-桌面版/观影清单.json');
const DRY   = args.includes('--dry');
const FORCE = args.includes('--force');
const GAP   = Number(arg('gap', '320'));   // 请求间隔，TMDB 限速约每秒 40 次，留足余量

if (!KEY) {
  console.error('缺少密钥。用法：node fetch-synopsis.mjs --key=你的TMDB密钥');
  process.exit(1);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path) {
  const url = API + path + (path.includes('?') ? '&' : '?') + 'api_key=' + encodeURIComponent(KEY);
  for (let attempt = 0; attempt < 3; attempt++) {
    let r;
    try {
      r = await fetch(url, { signal: AbortSignal.timeout(15000) });
    } catch (e) {
      if (attempt === 2) throw new Error('网络不通：' + (e.cause?.code || e.name));
      await sleep(1200 * (attempt + 1));
      continue;
    }
    if (r.status === 401) throw new Error('密钥无效（401）。请确认复制的是 API Key (v3 auth)');
    if (r.status === 429) { await sleep(3000 * (attempt + 1)); continue; }
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }
  throw new Error('重试后仍失败');
}

/* 名称 + 年份打分，够分才算命中。宁可漏掉，也不要把《沙丘》的简介写到《沙丘2》头上。 */
function score(c, item) {
  const target = String(item.name || '').trim().replace(/\s+/g, '');
  const names = [c.title, c.name, c.original_title, c.original_name]
    .filter(Boolean).map(s => String(s).trim().replace(/\s+/g, ''));
  let s = 0;
  for (const n of names) {
    if (n === target) s = Math.max(s, 5);
    else if (n.includes(target) || target.includes(n)) s = Math.max(s, 2);
  }
  const iy = String(item.releaseDate || '').match(/\d{4}/);
  const cy = String(c.release_date || c.first_air_date || '').match(/\d{4}/);
  if (iy && cy) {
    const d = Math.abs(+iy[0] - +cy[0]);
    if (d === 0) s += 3;
    else if (d === 1) s += 1;
    else if (d >= 3) s -= 3;
  }
  return s;
}

function tidy(t) {
  return String(t || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const buckets = [['电影', 'movieList'], ['电视剧', 'dramaList'], ['综艺', 'varietyList']];

const todo = [];
for (const [label, key] of buckets) {
  for (const it of db[key] || []) {
    if (!it.name || !it.name.trim()) continue;
    if (!FORCE && (it.synopsis || '').trim()) continue;
    todo.push({ label, key, it });
  }
}

console.log('待补条目', todo.length, '条 |', DRY ? '试跑，不写文件' : '正式写入', '\n');

const report = [];
let filled = 0, empty = 0, miss = 0;

for (let i = 0; i < todo.length; i++) {
  const { label, it } = todo[i];
  const tag = `[${String(i + 1).padStart(2)}/${todo.length}] ${label}`;
  try {
    const s = await api('/search/multi?language=zh-CN&include_adult=false&query=' + encodeURIComponent(it.name));
    await sleep(GAP);
    const cands = (s.results || []).filter(x => x.media_type === 'movie' || x.media_type === 'tv');
    if (!cands.length) { miss++; report.push([tag, it.name, '—', '搜不到']); console.log(tag, it.name, '→ 搜不到'); continue; }

    let best = null, bestScore = -99;
    for (const c of cands) {
      const sc = score(c, it);
      if (sc > bestScore) { bestScore = sc; best = c; }
    }
    if (bestScore < 5) { miss++; report.push([tag, it.name, '—', '名称对不上(分' + bestScore + ')']); console.log(tag, it.name, '→ 名称对不上，跳过（最高分', bestScore + '）'); continue; }

    const t = best.media_type === 'tv' ? 'tv' : 'movie';
    const d = await api(`/${t}/${best.id}?language=zh-CN`);
    await sleep(GAP);
    const ov = tidy(d.overview);
    const shown = d.title || d.name || best.title || best.name;

    if (!ov) {
      empty++; report.push([tag, it.name, `${shown}(${String(best.release_date || best.first_air_date || '').slice(0, 4)})`, 'TMDB 无中文简介']);
      console.log(tag, it.name, '→ 命中', shown, '但没有中文简介');
      continue;
    }
    if (!DRY) { it.synopsis = ov; }
    filled++;
    report.push([tag, it.name, shown, ov.length + ' 字']);
    console.log(tag, it.name, '→', shown, '|', ov.length, '字');
  } catch (e) {
    miss++; report.push([tag, it.name, '—', '出错:' + e.message]);
    console.log(tag, it.name, '→ 出错：', e.message);
    if (/密钥无效/.test(e.message)) { console.error('\n密钥无效，已中止。'); process.exit(2); }
  }
}

console.log('\n———— 汇总 ————');
console.log('写入', filled, '| 命中但无中文简介', empty, '| 未命中/出错', miss);
const holes = report.filter(r => !/^\d+ 字$/.test(r[3]));
if (holes.length) {
  console.log('\n没抓到的（这些可以在 App 的放映卡里点简介手填）：');
  for (const r of holes) console.log('  ' + r[1] + '  ← ' + r[3]);
}

if (DRY) {
  console.log('\n试跑结束，未改动任何文件。去掉 --dry 即正式写入。');
} else {
  if (filled) {
    fs.copyFileSync(FILE, FILE.replace(/\.json$/, '.bak.json'));
    fs.writeFileSync(FILE, JSON.stringify(db, null, 2), 'utf8');
    console.log('\n已写入', FILE, '（备份：.bak.json）');
  } else {
    console.log('\n没有任何改动，文件未写。');
  }
}
