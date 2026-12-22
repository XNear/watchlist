/* R21 三条命脉之三：一条真实页面 E2E 冒烟
   用本机 Edge/Chromium headless 打开注入了真实清单数据的应用副本，
   模拟真实点击，检查各功能面板与主界面布局，不依赖任何 npm 包。
   用法：node tools/e2e-smoke.mjs */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const dataPath = path.resolve(root, '..', '观影清单-桌面版', '观影清单.json');
const data = fs.existsSync(dataPath) ? fs.readFileSync(dataPath, 'utf8') : '{}';

const edges = [
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'
];
const edge = edges.find(p => fs.existsSync(p));
if (!edge) { console.log('SKIP：未找到 Edge/Chrome，无法跑 E2E'); process.exit(0); }

const INJECT = String.raw`
window.__E2E_DATA__=${JSON.stringify(data)};
window.__E2E_WRITES__={settings:0,data:0};
window.__TAURI__={
  core:{invoke:async function(cmd,args){
    switch(cmd){
      case 'read_data': return window.__E2E_DATA__;
      case 'read_settings': return '{}';
      case 'data_stamp': return 'stamp-1';
      case 'write_data_checked': window.__E2E_WRITES__.data++; return 'stamp-2';
      case 'write_settings': window.__E2E_WRITES__.settings++; return;
      case 'list_backups': return [];
      case 'covers_stat': return ['0','0'];
      case 'orphan_covers': return [];
      case 'delete_covers': return 0;
      case 'save_cover': return 'cover/e2e-1.jpg';
      case 'read_cover': return '';
      default: return '';
    }
  }},
  dialog:{save:async()=>null,open:async()=>null},
  window:{getCurrentWindow:()=>null}
};
function __e2e_click(sel){
  const el=document.querySelector(sel);
  if(!el)return false;
  el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
  return true;
}
function __e2e_key(k,opt){
  document.dispatchEvent(new KeyboardEvent('keydown',Object.assign({key:k,bubbles:true,cancelable:true},opt||{})));
}
function __e2e_change(sel,v){
  const el=document.querySelector(sel);
  if(!el)return false;
  el.value=v;
  el.dispatchEvent(new Event('change',{bubbles:true}));
  return true;
}
setTimeout(async function(){
  const R=[];
  const ok=(n,c,e)=>R.push((c?'PASS':'FAIL')+'|'+n+(e?'|'+String(e).replace(/\|/g,'/'):''));
  const q=s=>document.querySelector(s);
  const qa=s=>Array.from(document.querySelectorAll(s));
  try{
    /* 默认是封面墙，切到表格视图才能验证行级交互 */
    state.view='table';renderTable();
    const total=state.db.movieList.length+state.db.dramaList.length+state.db.varietyList.length;
    ok('真实数据已载入 '+total+' 条',total>0);
    ok('数据版本升到 v3',state.db.schemaVersion===3);
    ok('R01 密钥不在主数据',!JSON.stringify(state.db).includes('"tmdb"'));
    const raw=JSON.parse(window.__E2E_DATA__);
    const fromV2=Number(raw.schemaVersion||1)<3;
    if(raw.settings){
      ok('R01 旧密钥迁到独立文件',state.secrets.tmdb===String(raw.settings.tmdb||'')&&
        window.__E2E_WRITES__.settings>0,'writes='+window.__E2E_WRITES__.settings);
    }else{
      ok('密钥已在独立文件（无需再迁）',state.db.settings===undefined&&typeof state.secrets==='object');
    }
    if(fromV2) ok('v2→v3 迁移自动写回',window.__E2E_WRITES__.data>0);
    else ok('真实数据已是 v3，无需迁移写回',state.db.schemaVersion===3&&raw.settings===undefined);
    const mig=normalizeDb({movieList:[{name:'合成旧片'}],settings:{tmdb:'k',omdb:'o'}});
    ok('旧格式仍可无损升到 v3',mig.schemaVersion===3&&mig.settings===undefined&&mig.movieList.length===1);
    ok('顶栏工具箱入口存在且名为「工具箱」',!!q('[data-action="tools"]')&&q('.chr-acts [data-action="tools"]').textContent.trim()==='工具箱');
    ok('主界面无整页滚动',document.scrollingElement.scrollHeight<=window.innerHeight+2,
      'scrollH='+document.scrollingElement.scrollHeight+' winH='+window.innerHeight);
    ok('表格区独立滚动',getComputedStyle(q('#tableWrap')).overflowY==='auto'||getComputedStyle(q('#tableWrap')).overflow==='auto');
    ok('统计口径控件已在标题行',!!q('#statsHdTools #statsRange'));
    ok('表格行可 Tab 聚焦',qa('#tableWrap tbody tr').length>0&&qa('#tableWrap tbody tr')[0].tabIndex===0);
    /* 统计独立成页：主界面全给影片展示 */
    ok('统计默认不占主界面',q('#statsPage').hidden===true&&q('#tableWrap').hidden===false);
    __e2e_click('[data-action="view"][data-value="stats"]');
    ok('「数据统计」独立页可打开',state.statsPage===true&&q('#statsPage').hidden===false&&q('#tableWrap').hidden===true);
    ok('统计页标题为「数据统计」',!!q('.stats-page-h h2')&&q('.stats-page-h h2').textContent==='数据统计');
    ok('统计页自身可滚',getComputedStyle(q('#statsPage')).overflowY==='auto');
    ok('统计页无整页滚动',document.scrollingElement.scrollHeight<=window.innerHeight+2);
    ok('统计页排序控件已禁用',q('#sortBy').disabled===true);
    __e2e_click('[data-action="view"][data-value="table"]');
    ok('可返回影片展示页',state.statsPage===false&&q('#tableWrap').hidden===false&&q('#statsPage').hidden===true);
    ok('返回后排序控件恢复',q('#sortBy').disabled===false);

    /* ===== 卡片栅格看板（设计稿完整移植） ===== */
    __e2e_click('[data-action="view"][data-value="stats"]');
    ok('看板内 STATISTICS 视觉页头已删',!q('#stats .sd-head'));
    ok('看板段数 4 段（参考稿结构）',qa('#stats section').length===4);
    /* 六套主题：统计页背景来自 --canvas，默认 t6 陶土暖纸白 */
    ok('浅色统计页背景为主题画布色(t6=#F6F4EF)',
      getComputedStyle(q('#statsPage')).backgroundColor==='rgb(246, 244, 239)',
      getComputedStyle(q('#statsPage')).backgroundColor);
    ok('看板卡片铺满整行(max-width 已解除)',
      Math.abs(q('#stats .highlights-row').getBoundingClientRect().width-q('#stats section').getBoundingClientRect().width)<=2,
      q('#stats .highlights-row').getBoundingClientRect().width+' vs '+q('#stats section').getBoundingClientRect().width);
    ok('五星评分为恒黄(浅色不随酒红强调色走)',
      getComputedStyle(document.documentElement).getPropertyValue('--star').trim().toLowerCase()==='#dda503',
      getComputedStyle(document.documentElement).getPropertyValue('--star').trim());
    ok('卷册构成卡已删',!q('#stats .vol-card')&&!q('#stats #dashDonut')&&!q('#stats #dashLegend'));
    const ledger=[...qa('#stats section:last-of-type > .card')];
    ok('名录仅留高分榜一卡(明细出口/明细表已删)',
      ledger.length===1&&ledger[0].querySelector('.card-head h2').textContent==='个人高分榜',
      ledger.map(c=>c.querySelector('.card-head h2')?c.querySelector('.card-head h2').textContent:'?').join('/'));
    ok('KPI 四张',qa('#stats .kpi').length===4);
    ok('KPI 第4张年度峰值真算+动效标记',
      !!q('#stats .kpi.peak')&&!!q('#stats .kpi.peak [data-year]')&&
      Number(q('#stats .kpi.peak [data-year]').getAttribute('data-count'))>0);
    ok('高频题材/最高分 badge 条已替换印章',!q('#stats .stamp')&&!!q('#stats .highlights-row')&&
      qa('#stats .highlights-row .badge').length>=4&&qa('#stats .highlights-row .badge .star').length>=4&&
      getComputedStyle(q('#stats .highlights-row .badge .star')).color!=='transparent');
    ok('评分分布已并入偏好维度Tab(右侧卡片已删)',!q('#stats .score-dist-card')&&
      !!q('#stats #dashTabs .tab[data-dim="scoreDist"]')&&!q('#stats #dashRatings'));
    ok('偏好 Tab 9 个且无占位 mute',qa('#stats #dashTabs .tab').length===9&&
      qa('#stats #dashTabs .tab.mute').length===0);
    ok('9 个维度均可点击',qa('#stats #dashTabs .tab').every(el=>getComputedStyle(el).opacity==='1'&&!el.disabled));
    ok('月度柱状/3周热力/高分榜齐全，洞察六格与明细表已删',
      qa('#stats #dashTrend .month-col').length===12&&qa('#stats #dashHeatmap .hm-cell').length===21&&
      qa('#stats #dashTop .top-row').length>0&&!q('#stats .insight')&&!q('#stats .tbl-wrap'));
    ok('观看节奏图尺寸收敛(高度≤220px)',
      q('#stats #dashTrend').getBoundingClientRect().height<=220,
      Math.round(q('#stats #dashTrend').getBoundingClientRect().height)+'px');
    const tr=q('#stats .trend-card').getBoundingClientRect(),hm=q('#stats .heat-card').getBoundingClientRect();
    ok('柱状与热力按参考稿 1.45:1 同行且顶底对齐',
      Math.abs(tr.top-hm.top)<=1&&Math.abs(tr.bottom-hm.bottom)<=1&&tr.width>hm.width&&hm.left>=tr.right-1,
      [tr.top,tr.bottom,tr.width,hm.top,hm.bottom,hm.width].map(Math.round).join('/'));
    ok('3 周迷你热力在半宽卡内完整显示(不需横向滚动)',
      q('#stats #dashHeatmap').getBoundingClientRect().width<=q('#stats .heatmap-scroll').clientWidth+2,
      Math.round(q('#stats #dashHeatmap').getBoundingClientRect().width)+' vs '+q('#stats .heatmap-scroll').clientWidth);
    ok('迷你热力格为方格且活跃日期明细已渲染',
      Math.abs(qa('#stats #dashHeatmap .hm-cell')[0].getBoundingClientRect().width-
        qa('#stats #dashHeatmap .hm-cell')[0].getBoundingClientRect().height)<=0.6&&
      qa('#stats .active-day-row').length>0);
    ok('热力图说明与双文案图例已删',!q('#stats .heat-card .note')&&!q('#stats .st-legend'));
    const bars=q('#stats #dashTrend'),br=bars.getBoundingClientRect();
    const outBar=[...bars.querySelectorAll('.month-bar')].filter(b=>{const r=b.getBoundingClientRect();
      return r.left<br.left-1||r.right>br.right+1||r.top<br.top-1||r.bottom>br.bottom+1;});
    ok('柱状图柱体全部在图框内(无溢出)',outBar.length===0);
    ok('节奏标签字号不放大(≤12px)',
      [...bars.querySelectorAll('.month-label')].every(t=>parseFloat(getComputedStyle(t).fontSize)<=12));
    const rk=q('#stats #dashTop .top-row .rank');
    ok('高分榜序号不被全局 .rank 榜单样式挤偏',
      !!rk&&['flex','inline-flex'].indexOf(getComputedStyle(rk).display)>=0&&rk.getBoundingClientRect().width<=26&&
      rk.textContent.trim()==='1',
      rk?getComputedStyle(rk).display+'/'+rk.getBoundingClientRect().width:'缺失');
    ok('统计滚动区不越出窗口(右侧滚动条/底部状态栏不被盖)',
      q('#statsPage').getBoundingClientRect().bottom<=q('#app').getBoundingClientRect().bottom+2,
      Math.round(q('#statsPage').getBoundingClientRect().bottom)+' vs '+Math.round(q('#app').getBoundingClientRect().bottom));
    ok('剧集进度已删除',!q('[data-action="statsDrill"][data-dim="episode"]'));
    /* 六套主题 + 暗房：切主题/暗房是纯 CSS 级联，统计页 innerHTML 不变、token 重算 */
    const statsHtmlLight=q('#stats').innerHTML;
    const lightMark=getComputedStyle(q('#statsPage')).getPropertyValue('--mark').trim();
    document.documentElement.classList.add('dark');state.isDark=true;
    const darkMark=getComputedStyle(q('#statsPage')).getPropertyValue('--mark').trim();
    ok('主题切换统计页零重绘(innerHTML不变)',q('#stats').innerHTML===statsHtmlLight);
    ok('暗房 --mark 跟随当前主题提亮档(t6=#E08A6E)',
      lightMark!==darkMark&&darkMark.toLowerCase()==='#e08a6e',
      lightMark+' -> '+darkMark);
    ok('暗房 badge 星=主题提亮强调色(非警示红)',
      getComputedStyle(q('#stats .highlights-row .badge .star')).color==='rgb(224, 138, 110)',
      getComputedStyle(q('#stats .highlights-row .badge .star')).color);
    ok('五星评分暗房仍为黄(不随玫瑰强调色走)',
      getComputedStyle(document.documentElement).getPropertyValue('--star').trim().toLowerCase()==='#f5c451'&&
      getComputedStyle(q('#statsPage')).getPropertyValue('--star').trim().toLowerCase()==='#f5c451',
      getComputedStyle(document.documentElement).getPropertyValue('--star').trim());
    ok('浅色 KPI 顶部登记线',getComputedStyle(document.documentElement).getPropertyValue('--mark').trim().length>0);
    document.documentElement.classList.remove('dark');state.isDark=false;

    /* 六套配色切换：切 data-theme 是纯 CSS 级联，统计页零重绘、强调/画布同步换 */
    const markAt=()=>getComputedStyle(document.documentElement).getPropertyValue('--mark').trim().toLowerCase();
    const bgAt=()=>getComputedStyle(q('#statsPage')).backgroundColor;
    const t6mark=markAt(),t6bg=bgAt();
    document.documentElement.setAttribute('data-theme','t1');
    ok('切 t1 强调色换静谧蓝(#2f6feb)',markAt()==='#2f6feb',markAt());
    ok('切 t1 统计页画布同步换冷白灰',bgAt()==='rgb(244, 246, 249)',bgAt());
    ok('六套切换统计页零重绘',q('#stats').innerHTML===statsHtmlLight);
    document.documentElement.setAttribute('data-theme','t4');
    ok('切 t4 强调色换灰紫(#5e54c9)',markAt()==='#5e54c9',markAt());
    document.documentElement.setAttribute('data-theme','t6');
    ok('切回 t6 完全复原',markAt()===t6mark&&bgAt()===t6bg,markAt()+' / '+bgAt());
    ok('配色按钮在顶栏存在',!!q('#paletteBtn')&&q('#paletteBtn').dataset.action==='paletteOpen');
    /* 真实点击路径（曾漏测）：浮层挂 body、不在 #app 内，事件委托收不到 → 点配色项没反应。
       这里走「点按钮弹浮层 → 点浮层配色项」完整链路，确保切换真的生效。 */
    __e2e_click('#paletteBtn');
    ok('点配色按钮弹出六项浮层',!!q('#palettePop')&&q('#palettePop').querySelectorAll('[data-action="setPalette"]').length===6);
    __e2e_click('#palettePop [data-action="setPalette"][data-theme="t3"]');
    ok('点浮层配色项真的切换主题',document.documentElement.getAttribute('data-theme')==='t3',
      document.documentElement.getAttribute('data-theme'));
    document.documentElement.setAttribute('data-theme','t6');
    state.paletteOpen=false;const popNow=q('#palettePop');if(popNow)popNow.remove();
    ok('六套 token 齐备(--dist-1..5/--danger 独立)',
      ['--dist-1','--dist-2','--dist-3','--dist-4','--dist-5','--danger'].every(v=>
        getComputedStyle(document.documentElement).getPropertyValue(v).trim().length>0));

    ok('口径控件靠标题行右侧',!!q('.stats-page-h #statsHdTools')&&
      q('.stats-page-h #statsHdTools').getBoundingClientRect().right<=
      q('.stats-page-h').getBoundingClientRect().right+2);
    /* 交互：Tab 切换 / 折线视图 / 票据 / 口径 / CSV */
    const pane0=q('#stats #dashTabBody').textContent;
    __e2e_click('#stats #dashTabs .tab[data-dim="region"]');
    ok('偏好维度可切换',q('#stats #dashTabTag').textContent.includes('地区')&&
      q('#stats #dashTabBody').textContent!==pane0);
    __e2e_click('#stats #dashTabs .tab[data-dim="scoreDist"]');
    ok('评分分布Tab切出后直方图渲染',!!q('#stats #scoreHist .hist-bar')&&
      q('#stats #dashTabTag').textContent.includes('评分分布'));
    __e2e_click('#stats #dashTabs .tab[data-dim="genre"]');
    ok('偏好维度可切回题材',q('#stats #dashTabTag').textContent.includes('题材'));
    const trendSvg0=q('#stats #dashTrend').innerHTML;
    __e2e_click('#stats [data-action="dashTrend"][data-view="year"]');
    ok('折线可切年度视图',q('#stats #dashViewYear').classList.contains('on')&&
      q('#stats #dashTrend').innerHTML!==trendSvg0);
    __e2e_click('#stats [data-action="dashTrend"][data-view="month"]');
    __e2e_click('#stats #dashHeatmap .hm-cell');
    ok('热力格点击弹统计详情弹窗(不再卡内就地展开)',
      !!state.dashModal&&!!q('.card--dash-ticket')&&!q('#stats .ticket'));
    __e2e_key('Escape');
    ok('统计详情弹窗 Esc 可关闭',!state.dashModal&&!q('.card--dash-ticket'));
    const gr=q('#stats #dashTabBody .genre-row');
    if(gr){
      __e2e_click('#stats #dashTabBody .genre-row');
      ok('偏好条目点击同样走弹窗',!!state.dashModal&&!!q('.card--dash-ticket'));
      __e2e_click('.card--dash-ticket .dash-tk-foot [data-action="dashCloseTicket"]');
      ok('统计详情弹窗关闭按钮可用',!state.dashModal&&!q('.card--dash-ticket'));
    }
    const topRow=q('#stats #dashTop .top-row');
    if(topRow){
      __e2e_click('#stats #dashTop .top-row');
      ok('高分榜点条目打开放映卡(不再展开条目票据)',
        !!state.detailItem&&!!q('.card--detail')&&!q('#stats .ticket'));
      __e2e_click('[data-action="closeModal"]');
      ok('放映卡可关闭',!state.detailItem);
    }
    const baseCount=Number(q('#statsHdTools .st-count b').textContent);
    const rs=q('#statsRange');
    let yOpt='';
    if(rs)for(const o of rs.options)if(/^y\d{4}$/.test(o.value)){yOpt=o.value;break;}
    if(yOpt){
      __e2e_change('#statsRange',yOpt);
      ok('时间范围可切到某年',state.statsOpts.range==='year'&&
        Number(q('#statsHdTools .st-count b').textContent)<=baseCount);
      __e2e_change('#statsRange','all');
    }else ok('时间范围可切到某年',false,'无年份选项');
    __e2e_change('#statsCat','all');
    ok('卷册可切到全部三卷',state.statsOpts.cat==='all'&&
      Number(q('#statsHdTools .st-count b').textContent)>=baseCount);
    __e2e_change('#statsCat','current');
    ok('CSV 导出按钮存在',!!q('#statsHdTools [data-action="statsExportCsv"]'));
    ok('看板内 CSV 导出随明细出口一并删除',!q('#stats [data-action="statsExportCsv"]'));
    __e2e_click('[data-action="view"][data-value="table"]');
    __e2e_click('[data-action="view"][data-value="table"]');

    /* 工具箱及各面板：真实点击 */
    __e2e_click('[data-action="tools"]');
    ok('工具箱打开',!!q('.tool-grid')&&qa('.tool-item').length>=11);
    const expBtn=q('.chr-acts [data-action="exportPick"]');
    ok('顶栏保留「导出」且改为打开版式选择',!!expBtn&&expBtn.textContent.trim()==='导出');
    ok('顶栏不再有历史版本/回收站',!q('.chr-acts [data-action="backups"]')&&!q('.chr-acts [data-action="trash"]'));
    ok('工具箱收进历史版本与回收站',!!q('.tool-grid [data-action="backups"]')&&!!q('.tool-grid [data-action="trash"]'));
    ok('工具箱不再重复导出 Excel',!q('.tool-grid [data-action="exportPick"]'));

    __e2e_click('[data-action="presets"]');
    ok('筛选预设面板',!!q('#presetName'));
    const before=state.db.filterPresets.length;
    if(q('#presetName'))q('#presetName').value='E2E 预设';
    __e2e_click('[data-action="presetSave"]');
    ok('保存筛选预设',state.db.filterPresets.length===before+1);
    const pid=state.db.filterPresets[0]&&state.db.filterPresets[0].id;
    doAction('presetApply',{dataset:{id:pid}});
    ok('套用筛选预设不报错',true);
    doAction('presetDel',{dataset:{id:pid}});
    ok('删除筛选预设',state.db.filterPresets.length===before);

    doAction('dups',{dataset:{}});
    ok('重复条目面板',!!q('.x-dup')||!!q('.none'));
    doAction('review',{dataset:{}});
    ok('年度报告面板',!!q('.x-year')&&!!q('.im-sum'));
    doAction('calendar',{dataset:{}});
    ok('观看日历热力图',qa('.cal-grid .cal-cell').length>=365);
    doAction('calDay',{dataset:{day:new Date().getFullYear()+'-01-01'}});
    ok('日历点格子有反馈',state.calendarDay!=='');
    doAction('maintain',{dataset:{}});
    ok('封面维护面板',document.body.textContent.includes('转存到本地'));
    doAction('diag',{dataset:{}});
    ok('诊断面板与启动日志',!!q('.x-log')&&state.logs.length>0);
    ok('日志脱敏生效',window.__WL_TEST__.redact('「片名」0123456789abcdef0123456789abcdef').includes('[密钥]'));
    __e2e_click('[data-action="tools"]');
    doAction('trash',{dataset:{}});
    ok('从工具箱进回收站会关掉工具箱',state.trashOpen===true&&state.toolsOpen===false);
    doAction('trashClose',{dataset:{}});
    doAction('exportPick',{dataset:{}});
    ok('导出两种版式',qa('[data-action="exportRun"]').length===2);

    /* 随机选片简介：三行截断 + 就地展开/收起，展开不动其它内容 */
    const longSyn='剧情简介测试内容'.repeat(60);
    state.randomPick={k:'movie',it:{id:'e2e-rnd',name:'随机测试片',region:'测试',releaseDate:'2020',cover:'',synopsis:longSyn}};
    renderModals();
    const synBox=q('.x-pick .x-pick-syn'),synTxt=synBox&&synBox.querySelector('.syn-txt');
    ok('随机选片简介全文入 DOM，不再硬截 160 字',!!synTxt&&synTxt.textContent===longSyn);
    ok('长简介才亮出「……更多」',!!synBox&&synBox.classList.contains('has-more')&&!!q('.x-pick-more'));
    const nameBefore=q('.x-pick-name')&&q('.x-pick-name').textContent;
    const moreBtn=q('.x-pick-more');
    doAction('randomSynToggle',moreBtn);
    ok('点「更多」就地展开成「收起」',synBox.classList.contains('expanded')&&moreBtn.textContent==='收起'&&moreBtn.getAttribute('aria-expanded')==='true');
    ok('展开时片名等其它内容不被重渲染',q('.x-pick-name')&&q('.x-pick-name').textContent===nameBefore&&synBox===q('.x-pick .x-pick-syn'));
    doAction('randomSynToggle',moreBtn);
    ok('再点收起还原三行',!synBox.classList.contains('expanded')&&moreBtn.textContent==='……更多');
    /* 再抽一次：必须换片，且弹窗 DOM 节点原样保留（只换内容→不闪屏） */
    const pickCard=document.querySelector('#modals .card[aria-label="随机选片"]');
    const nameBeforePick=q('.x-pick-name')&&q('.x-pick-name').textContent;
    const openBefore=q('[data-action="randomOpen"]');
    doAction('randomAgain',{dataset:{}});
    ok('再抽一次确实换了一部',!!q('.x-pick-name')&&q('.x-pick-name').textContent!==nameBeforePick);
    ok('再抽一次不重建弹窗节点',document.querySelector('#modals .card[aria-label="随机选片"]')===pickCard);
    ok('再抽一次同步放映卡按钮指向',!!q('[data-action="randomOpen"]')&&q('[data-action="randomOpen"]')!==openBefore&&
      q('[data-action="randomOpen"]').dataset.id===state.randomPick.it.id);
    /* 真数据池：从库里取两条，连抽 6 次每次都换、且弹窗节点始终同一个 */
    state.randomPick={k:'movieList',it:state.db.movieList[0]};
    const realCard=document.querySelector('#modals .card[aria-label="随机选片"]');
    const seen=[state.randomPick.it.id],nodeOk=[];
    for(let i=0;i<6;i++){
      doAction('randomAgain',{dataset:{}});
      seen.push(state.randomPick&&state.randomPick.it.id);
      nodeOk.push(document.querySelector('#modals .card[aria-label="随机选片"]')===realCard);
    }
    ok('真实库连抽 6 次每次换片',seen.every((id,i)=>id&&(i===0||id!==seen[i-1])));
    ok('真实库连抽弹窗节点不重建',nodeOk.every(Boolean));
    state.randomPick=null;renderModals();

    state.conflict={file:'观影清单-冲突-PC-1.json'};renderModals();
    ok('同步冲突面板',!!q('[data-action="conflictReload"]'));
    doAction('conflictClose',{dataset:{}});
    ok('冲突面板可关闭',!state.conflict);

    /* 放映卡扩展区 */
    const firstId=state.db.movieList[0]&&state.db.movieList[0].id;
    openDetail(firstId);renderModals();
    ok('放映卡更多记录区',!!q('.ex-fold'));
    ok('放映卡四态按钮',qa('.card-status .st-btn').length===4);
    ok('放映卡头部不随内容滚',!!q('.card--b2 .head')&&getComputedStyle(q('.card--detail')).overflow==='hidden');
    /* 简介 / 观后感 / 备注：空值提示灰色，写入正文黑色 */
    const noteIt=state.detailItem;
    const noteBak={review:noteIt.review,comment:noteIt.comment,synopsis:noteIt.synopsis};
    noteIt.review='';noteIt.comment='';noteIt.synopsis='';renderModals();
    const probe=document.createElement('span');document.body.appendChild(probe);
    probe.style.color='var(--ink-3)';const ink3=getComputedStyle(probe).color;
    probe.style.color='var(--ink)';const ink=getComputedStyle(probe).color;probe.remove();
    const emptyPs=qa('.card--detail .note .note-empty');
    ok('三段空值提示都在',emptyPs.length===3,'实际 '+emptyPs.length);
    ok('空值提示语为灰色',emptyPs.length===3&&emptyPs.every(p=>getComputedStyle(p).color===ink3),
      emptyPs.length?getComputedStyle(emptyPs[0]).color+' vs '+ink3:'no p');
    noteIt.review='观后感正文';noteIt.comment='备注正文';noteIt.synopsis='简介正文';renderModals();
    const bodyPs=qa('.card--detail .note p:not(.note-empty)');
    ok('写入正文为黑色',bodyPs.length===3&&bodyPs.every(p=>getComputedStyle(p).color===ink),
      bodyPs.length?getComputedStyle(bodyPs[0]).color+' vs '+ink:'no p');
    Object.assign(noteIt,noteBak);renderModals();
    ok('扩展表单含观看维度',!!q('[data-xf="channel"]'));
    /* 更多记录字段顺序：片名 → 原名 → 我的评分；画质 / 陪伴人已删 */
    const xfOrder=qa('.x-sub.x-main [data-xf]').map(el=>el.dataset.xf);
    ok('更多记录首三项 片名→原名→我的评分',xfOrder.slice(0,3).join(',')==='name,originalName,recommend',xfOrder.slice(0,4).join(','));
    ok('画质与陪伴人字段已删',xfOrder.indexOf('quality')<0&&xfOrder.indexOf('withWhom')<0);
    /* 片名框预填顶部标题；改片名保存后顶部标题同步（不重建弹窗） */
    const nameField=q('[data-xf="name"]');
    const origName=state.db.movieList[0].name;
    ok('片名框预填顶部片名',!!nameField&&nameField.value===origName);
    const titleNode=q('.card--detail .card-title');
    if(nameField)nameField.value='E2E 新片名';
    if(q('[data-xf="channel"]'))q('[data-xf="channel"]').value='E2E 影院';
    __e2e_click('[data-action="exSave"]');
    ok('保存更多记录',state.db.movieList[0].channel==='E2E 影院');
    ok('片名写回数据',state.db.movieList[0].name==='E2E 新片名');
    ok('顶部片名同步且未重建弹窗',q('.card--detail .card-title').textContent==='E2E 新片名'&&q('.card--detail .card-title')===titleNode);
    /* 片名清空：必填强提醒弹窗拦截（不再静默回退），数据保持不变 */
    const nameField2=q('[data-xf="name"]');
    if(nameField2)nameField2.value='  ';
    __e2e_click('[data-action="exSave"]');
    ok('片名清空触发必填弹窗',!!state.requireAlert&&state.requireAlert.field==='name'&&!!q('.alert-mask .alert-badge'));
    ok('片名清空未写入空值',state.db.movieList[0].name==='E2E 新片名');
    doAction('requireAlertClose',{dataset:{}});
    ok('必填弹窗可关闭且不再拦截',!state.requireAlert&&!q('.alert-mask'));
    /* 还原片名，避免影响后续用例 */
    const nameField3=q('[data-xf="name"]');
    if(nameField3)nameField3.value=origName;
    __e2e_click('[data-action="exSave"]');
    /* 必填强提醒：全卷新增缺类型时也要弹窗拦截 */
    const saBak=state.searchAll, draftBefore=state.db.movieList.length;
    state.searchAll=true;addRow();renderModals();
    ok('全卷新增默认无类型',state.draftCat==='');
    const dnField=q('[data-xf="name"]');if(dnField)dnField.value='E2E 必填测试';
    __e2e_click('[data-action="exSave"]');
    ok('空类型触发必填弹窗',!!state.requireAlert&&state.requireAlert.field==='cat'&&!!q('.alert-card'));
    ok('空类型拦截不落库',state.db.movieList.length===draftBefore);
    doAction('requireAlertClose',{dataset:{}});
    ok('空类型弹窗可关闭',!state.requireAlert);
    state.searchAll=saBak;
    closeModal();

    /* R08 键盘流（表格视图下才有行）；先收掉前面遗留的面板 */
    doAction('closeTools',{dataset:{}});
    state.view='table';renderTable();
    __e2e_key('j');
    ok('J 键走行',!!q('tr.kb-cursor'),
      'view='+state.view+' rows='+qa('#tableWrap tbody tr').length+' masks='+qa('#modals .mask').length);
    __e2e_key('Escape');

    /* 列表只读：粘贴不再写入单元格，点单元格改为进放映卡 */
    const td=q('#tableWrap tbody tr td[data-field="name"]');
    if(td){
      const ev=new Event('paste',{bubbles:true,cancelable:true});
      Object.defineProperty(ev,'clipboardData',{value:{getData:()=>'E2E 新片名'}});
      td.dispatchEvent(ev);
      ok('列表只读：粘贴不写入单元格',!state.db.movieList.some(x=>x.name==='E2E 新片名'));
      __e2e_click('#tableWrap tbody tr td[data-field="name"]');
      ok('列表只读：点单元格进放映卡',!!state.detailItem&&!!q('.card--detail'));
      __e2e_key('Escape');
    }else{ok('列表只读：粘贴不写入单元格',false,'没有表格单元格');ok('列表只读：点单元格进放映卡',false,'没有表格单元格');}

    /* R15 统计口径切换（在独立统计页里操作） */
    __e2e_click('[data-action="view"][data-value="stats"]');
    const s0=state.db.options.statsScope;
    __e2e_click('[data-action="statsScope"]');
    ok('统计口径可切换',state.db.options.statsScope!==s0);
    doAction('statsScope',{dataset:{}});
    __e2e_click('[data-action="view"][data-value="table"]');

    /* 弹窗结构：头/底固定、中段滚 */
    doAction('tools',{dataset:{}});
    const card=q('#modals .card--plain');
    ok('工具箱卡片自身不滚',card&&getComputedStyle(card).overflow==='hidden');
    ok('工具箱中段可滚',!!q('#modals .im-body'));
    ok('工具箱关闭按钮在头部',!!q('#modals .plain-h [data-action="closeTools"]'));
    doAction('closeTools',{dataset:{}});
    ok('工具箱可关闭',!q('.tool-grid'));

    /* 封面交互：列表点封面 → 放映卡；粘贴 / 拖入 / 移除都收在放映卡 */
    const covTd=q('#tableWrap tbody tr td[data-field="cover"]');
    ok('表格封面格存在',!!covTd);
    if(covTd){
      covTd.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
      ok('点列表封面打开放映卡',!!state.detailItem&&!!q('.card--detail'));
      ok('列表封面不再有选中态',!q('td.cover-focus')&&typeof state.coverTarget==='undefined');
    }
    const covIt=state.detailItem;
    if(covIt){
      ok('放映卡封面区有加/换封面按钮',!!q('.card-cover [data-action="pickCover"]'));
      ok('放映卡封面区有粘贴提示',!!q('.card-cover .cover-hint'));
      const origCover=covIt.cover;
      covIt.cover='cover/e2e-1.jpg';
      paintDetailCover();
      const delBtn=q('.card-cover [data-action="delCover"]');
      ok('有封面时才出现移除按钮',!!delBtn);
      __e2e_click('.card-cover [data-action="delCover"]');
      ok('移除封面第一次点不删',covIt.cover!==''&&delBtn.dataset.armed==='1');
      ok('第一次点后按钮变确认态',delBtn.classList.contains('armed')&&delBtn.textContent==='确认移除');
      const ttl=q('.card--detail .card-title');
      if(ttl)ttl.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
      ok('点别处取消移除确认',delBtn.dataset.armed!=='1'&&delBtn.textContent==='移除封面');
      __e2e_click('.card-cover [data-action="delCover"]');
      __e2e_click('.card-cover [data-action="delCover"]');
      ok('连点两次才真正移除封面',covIt.cover==='');
      ok('移除后封面区切成加封面',!!q('.card-cover .cover-none')&&!q('.card-cover [data-action="delCover"]'));

      /* 放映卡打开时 Ctrl+V 图片由封面流程接管 */
      const mkImgPaste=()=>{
        const ev=new Event('paste',{bubbles:true,cancelable:true});
        const blob=new Blob(['x'],{type:'image/png'});
        Object.defineProperty(ev,'clipboardData',{value:{
          items:[{kind:'file',type:'image/png',getAsFile:()=>blob}],getData:()=>''}});
        return ev;
      };
      const pev=mkImgPaste();
      document.body.dispatchEvent(pev);
      ok('放映卡打开时图片粘贴被接管',pev.defaultPrevented);

      /* 拖入落点是放映卡封面区，不再是列表封面格 */
      const mkDrag=type=>{
        const ev=new Event(type,{bubbles:true,cancelable:true});
        Object.defineProperty(ev,'dataTransfer',{value:{
          types:['Files'],files:[new Blob(['x'],{type:'image/png'})],dropEffect:'none'}});
        return ev;
      };
      const col=q('.card-cover');
      const dge=mkDrag('dragover');col.dispatchEvent(dge);
      ok('拖到封面区会高亮落点',col.classList.contains('drop-hover'));
      const dpe=mkDrag('drop');col.dispatchEvent(dpe);
      ok('拖到封面区进入封面处理',dpe.defaultPrevented&&!col.classList.contains('drop-hover'));
      const listTd=q('#tableWrap tbody tr td[data-field="cover"]');
      if(listTd){
        const lde=mkDrag('dragover');listTd.dispatchEvent(lde);
        ok('列表封面格不再接受拖入',!listTd.classList.contains('drop-hover'));
      }
      closeModal();
      const pev2=mkImgPaste();
      document.body.dispatchEvent(pev2);
      ok('关掉放映卡后不抢图片粘贴',!pev2.defaultPrevented);
      covIt.cover=origCover;
    }

    /* 数据自检（只读报告） */
    const WL=window.__WL_TEST__;
    __e2e_click('[data-action="tools"]');
    ok('工具箱有「数据自检」入口',!!q('[data-action="check"]'));
    __e2e_click('[data-action="check"]');
    ok('数据自检面板可打开',state.checkOpen===true&&!!q('[aria-label="数据自检"]'));
    const rep=WL.collectCheckIssues();
    ok('自检报告含条目统计',rep.items>0&&Array.isArray(rep.issues));
    const rt=WL.checkReportText(rep);
    ok('自检报告不含密钥',!/tmdb|omdb|apikey/i.test(rt));
    ok('自检报告首部声明不含密钥',rt.split('\n')[3].indexOf('不含密钥')>=0);
    ok('自检面板写明只读',(q('[aria-label="数据自检"]')||{textContent:''}).textContent.indexOf('只读')>=0);
    ok('自检面板有导出报告按钮',!!q('[data-action="checkExport"]'));
    __e2e_click('[data-action="closeTools"]');
    ok('自检面板可关闭回到工具箱',state.checkOpen===false&&state.toolsOpen===true);
    doAction('closeTools',{dataset:{}});   /* 收起工具箱，避免影响后续流程 */

    /* CSV 判重逐条预览 */
    const first=state.db.movieList[0];
    const csvText='片名,年份,我的评分,观看日期\n'+
      (first?first.name+','+String(first.releaseDate||'').slice(0,4)+',8,2026-01-01\n':'')+
      '自检专用新片,2020,4.5,不是日期\n';
    const cv=WL.csvToDb(csvText,'movie');
    ok('CSV 解析出条目与同长度提示数组',cv.total>=2&&cv.notes.length===cv.total);
    state.csvPreview=Object.assign({fileName:'e2e.csv',size:csvText.length},cv);
    WL.buildCsvRows();
    const dr=state.csvPreview.rows.filter(r=>r.dup);
    ok('CSV 预览识别疑似重复且默认跳过',dr.length>=1&&dr[0].include===false);
    ok('CSV 判重依据可显示',dr[0].why==='片名 + 上映年份'||dr[0].why==='外部 ID');
    ok('CSV 日期异常逐条提示',state.csvPreview.warnN>=1);
    renderModals();
    ok('CSV 预览列出逐条勾选框',!!q('[data-action="csvToggle"][data-i="'+dr[0].i+'"]'));
    ok('CSV 预览显示判重依据',(q('.x-row small')||{textContent:''}).textContent.indexOf('依据：')>=0);
    state.csvPreview.rows[dr[0].i].include=true;renderModals();
    ok('可勾选「仍然导入」并刷新将导入数',dr[0].include===true&&
      (q('[data-action="csvApply"]')||{textContent:''}).textContent.indexOf('确认导入')>=0);
    ok('勾选框点击可切回跳过',__e2e_click('[data-action="csvToggle"][data-i="'+dr[0].i+'"]')&&
      state.csvPreview.rows[dr[0].i].include===false);
    state.csvPreview=null;renderModals();

    /* ---- 全卷搜索 + 跨卷编辑写回原卷 ---- */
    state.view='table';
    const dramaIt=state.db.dramaList.find(x=>x.name);
    if(dramaIt){
      state.category='movie';                 // 人在电影卷
      const foreignName=dramaIt.name;
      const before=state.db.dramaList.indexOf(dramaIt);
      state.search=foreignName;state.searchAll=true;renderTable();
      const rows=qa('#tableWrap tbody tr');
      ok('全卷搜索能命中别卷条目',rows.some(r=>r.querySelector('[data-id="'+dramaIt.id+'"]')));
      ok('跨卷结果带卷号角标',qa('#tableWrap .cat-mark').length>0);
      const got=getItem(dramaIt.id);
      ok('getItem 回退找到跨卷条目',got===dramaIt);
      got.review='__E2E_ALLVOL__';             // 编辑
      ok('跨卷编辑写回原卷对象',state.db.dramaList[before].review==='__E2E_ALLVOL__'&&
        state.db.movieList.every(x=>x.id!==dramaIt.id));
      /* 跨卷删除确认能定位到真实卷（不能点了没反应） */
      __e2e_click('[data-action="delete"][data-id="'+dramaIt.id+'"]');
      ok('跨卷删除确认可打开',!!state.confirmDel&&state.confirmDel.key==='dramaList'&&state.confirmDel.id===dramaIt.id);
      state.confirmDel=null;renderModals();
      dramaIt.review='';                       // 还原
      state.search='';state.searchAll=false;state.category='movie';syncScopeBtn();renderTable();
      ok('关闭全卷后恢复只搜当前卷',filteredList().every(x=>state.db.movieList.indexOf(x)>=0));
    }
    /* ---- 侧栏地区/题材候选跟随卷册（综艺→全卷必须扩到三卷） ---- */
    {
      const railChips=t=>qa('#rail [data-filter-chip="'+t+'"]').map(b=>b.textContent);
      __e2e_click('#rail .cat[data-tab="variety"]');
      const vReg=railChips('region'),vTag=railChips('tags');
      ok('综艺卷地区候选只含综艺卷',vReg.length>0&&vReg.indexOf('中国大陆')>=0&&vReg.indexOf('美国')<0,vReg.join('/'));
      __e2e_click('#rail .cat[data-tab="all"]');
      const aReg=railChips('region'),aTag=railChips('tags');
      ok('切全卷后地区候选扩展到三卷',aReg.length>vReg.length&&aReg.indexOf('美国')>=0,aReg.join('/'));
      ok('切全卷后题材候选扩展到三卷',aTag.length>vTag.length&&aTag.indexOf('悬疑')>=0,aTag.join('/'));
      __e2e_click('#rail .cat[data-tab="movie"]');  // 复位当前卷
    }
    /* ---- 阶段一：内联搜索过滤 + 行光标快速评分 ---- */
    {
      const parse=parseSearch('y:2008 sc:>8 诺兰');
      ok('搜索语法解析出年份/评分 token',parse.tokens.length===2&&
        parse.tokens[0].field==='year'&&parse.tokens[0].val==='2008'&&
        parse.tokens[1].field==='score'&&parse.tokens[1].val==='>8');
      ok('搜索语法自由文本保留',parse.text==='诺兰');
      const nonWhite=parseSearch('演员:张三');
      ok('非白名单 key 整段留作文本',nonWhite.tokens.length===0&&nonWhite.text==='演员:张三');
      /* 用合成数据验证各 token 命中，不依赖真实片单内容 */
      const probe=normalizeItem({id:'__tok__',name:'语法探针片',director:'诺兰',cast:'墨菲',
        tags:['悬疑'],region:'美国',releaseDate:'2008-01-01',watchDate:'2020-05-05',recommend:9,
        status:'watched'});
      ok('token 年份按上映口径命中',matchToken(probe,{field:'year',val:'2008'})===true&&
        matchToken(probe,{field:'year',val:'2009'})===false);
      ok('token 评分比较与区间',matchToken(probe,{field:'score',val:'>8'})===true&&
        matchToken(probe,{field:'score',val:'8-9'})===true&&
        matchToken(probe,{field:'score',val:'<8'})===false);
      ok('token 状态支持中文与 key',matchToken(probe,{field:'status',val:'看过'})===true&&
        matchToken(probe,{field:'status',val:'watched'})===true&&
        matchToken(probe,{field:'status',val:'弃剧'})===false);
      ok('token 导演/主演/题材/地区',matchToken(probe,{field:'director',val:'诺兰'})===true&&
        matchToken(probe,{field:'cast',val:'墨菲'})===true&&
        matchToken(probe,{field:'tags',val:'悬疑'})===true&&
        matchToken(probe,{field:'region',val:'美国'})===true);
      /* 走真实 filteredList：组合条件应同时生效 */
      state.search='__不存在__';renderTable();
      ok('自由文本无命中时结果为空',filteredList().length===0);
      state.search='';renderTable();
      /* 行光标快速评分：J 走到首行，数字键打分，再撤销（全走真实按键） */
      if(q('#tableWrap tbody tr [data-action="detail"]')){
        state.rowCursor=-1;__e2e_key('j');
        ok('J 键把行光标移到首行',state.rowCursor===0,'rowCursor='+state.rowCursor);
        const tr=document.querySelectorAll('#tableWrap tbody tr')[state.rowCursor];
        const rid=tr.querySelector('[data-action="detail"]').dataset.id;
        const beforeScore=Number(getItem(rid).recommend)||0;
        __e2e_key('7');
        ok('数字键给行光标条目打 7 分',Number(getItem(rid).recommend)===7,
          'before='+beforeScore+' after='+getItem(rid).recommend);
        __e2e_key('z',{ctrlKey:true});
        ok('快速评分进撤销栈可撤回',Number(getItem(rid).recommend)===beforeScore,
          'after undo='+getItem(rid).recommend);
        __e2e_key('0');
        ok('数字键 0 设满分 10',Number(getItem(rid).recommend)===10);
        __e2e_key('z',{ctrlKey:true});
        state.rowCursor=-1;
      }
    }
    /* ---- 阶段二：热门发现（联网确认）+ 人物作品集 ---- */
    {
      const realFetch=window.fetch;
      let fetchHits=0;
      window.fetch=async function(){
        fetchHits++;
        return {status:200,ok:true,json:async()=>({results:[
          {id:1,title:'__发现探针片__',original_title:'Probe',release_date:'2024-01-02',vote_average:8.3,overview:'一段简介'},
          {id:2,title:'__发现探针片二__',release_date:'2023-05-06',vote_average:7.1,overview:''}
        ]})};
      };
      const oldKey=dbSettings().tmdb;
      try{
        dbSettings().tmdb='';
        __e2e_click('[data-action="tools"]');
        ok('工具箱含热门发现入口',!!q('.tool-item[data-action="discover"]'));
        __e2e_click('.tool-item[data-action="discover"]');
        ok('发现页未确认前零请求且无结果',state.discover.open&&!state.discover.confirmed&&
          fetchHits===0&&state.discover.items.length===0);
        ok('无密钥时引导去设置而非发请求',!!q('[data-action="discoverSettings"]')&&
          !q('[data-action="discoverConfirm"]')&&fetchHits===0);
        __e2e_click('[data-action="discoverCancel"]');
        dbSettings().tmdb='e2e-key';
        __e2e_click('.tool-item[data-action="discover"]');
        ok('有密钥显示联网确认按钮',!!q('[data-action="discoverConfirm"]'));
        ok('确认文案写明不上传本地清单',
          (q('.card--plain')?q('.card--plain').textContent:'').indexOf('不上传本地清单')>=0);
        __e2e_click('[data-action="discoverCancel"]');
        ok('取消后仍未发请求',!state.discover.open&&fetchHits===0);
        __e2e_click('.tool-item[data-action="discover"]');
        __e2e_click('[data-action="discoverConfirm"]');
        await new Promise(r=>setTimeout(r,100));
        ok('确认联网后才发请求并拿到结果',fetchHits===1&&state.discover.items.length===2,'hits='+fetchHits);
        ok('热门结果逐条渲染加入按钮',qa('[data-action="discoverAdd"]').length===2);
        const n0=state.db.movieList.length;
        __e2e_click('[data-action="discoverAdd"]');
        ok('加入清单写入电影卷',state.db.movieList.length===n0+1&&
          state.db.movieList[0].name==='__发现探针片__');
        ok('不写 TMDB 网络海报地址',!state.db.movieList[0].cover||
          String(state.db.movieList[0].cover).indexOf('http')<0);
        __e2e_key('z',{ctrlKey:true});
        ok('发现页加入可撤销',state.db.movieList.length===n0);
        __e2e_key('Escape');
        ok('Esc 关闭发现页回工具箱',!state.discover.open&&state.toolsOpen);
        __e2e_key('Escape');
        /* 人物作品集：放映卡作品信息入口 */
        const withDir=state.db.movieList.find(x=>String(x.director||'').trim());
        if(withDir){
          state.detailItem=withDir;renderModals();
          const dLink=q('.card--detail .person-link[data-action="dashOpenPerson"]');
          ok('放映卡导演名有作品集入口',!!dLink);
          if(dLink){
            const pname=dLink.dataset.person;
            dLink.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
            ok('放映卡点人名进作品集而非字段编辑',!!q('.card--dash-ticket[aria-label="人物作品集"]')&&
              !q('.card--detail .editing'));
            ok('作品集条数与全库姓名扫描一致',state.dashModal&&state.dashModal.items.length===allItems().filter(it=>
              String(it.director||'').split(/[、,，;；/]/).map(s=>s.trim()).indexOf(pname)>=0||
              String(it.cast||'').split(/[、,，;；/]/).map(s=>s.trim()).indexOf(pname)>=0).length);
            ok('作品集条目可点开放映卡',!!q('.dash-tk-list li[data-action="dashOpenDetail"]'));
            if(state.dashModal.items.length){
              const targetId=state.dashModal.items[0].id;
              __e2e_click('.dash-tk-list li[data-action="dashOpenDetail"]');
              ok('点作品集条目进入放映卡',!!q('.card--detail'));
              ok('点条目后作品集已关闭不遮挡放映卡',!state.dashModal&&!q('.card--dash-ticket'));
              ok('放映卡显示的是所点条目',!!state.detailItem&&state.detailItem.id===targetId);
              ok('同一时刻只有一个遮罩不闪现',qa('.mask').length===1,'mask='+qa('.mask').length);
              __e2e_key('Escape');
              ok('一次 Esc 关闭放映卡',!state.detailItem&&!q('.card--detail'));
            }else __e2e_key('Escape');
          }
          state.detailItem=null;renderModals();
        }
      }finally{
        window.fetch=realFetch;
        dbSettings().tmdb=oldKey;
        state.discover.open=false;state.dashModal=null;state.detailItem=null;
        ['toolsOpen','infoOpen','presetsOpen','dupsOpen','reviewOpen','calendarOpen','statsPage']
          .forEach(k=>{state[k]=false;});
        renderModals();
      }
    }
    /* ---- 关于面板：检查更新入口与真实链接 ---- */
    {
      state.toolsOpen=false;state.infoOpen=true;state.infoTab='about';renderModals();
      const cu=q('[data-action="checkUpdate"]');
      ok('关于面板有检查更新按钮',!!cu&&cu.textContent.trim()==='检查更新');
      const urls=qa('[data-action="openUrl"]').map(b=>b.dataset.url);
      ok('项目主页/反馈为真实链接',urls.indexOf('https://xnear.github.io/watchlist/')>=0&&
        urls.indexOf('https://github.com/XNear/watchlist/issues')>=0);
      ok('关于面板已无待配置占位',q('.mask .card--plain .im-body').textContent.indexOf('待配置')<0);
      state.infoOpen=false;renderModals();
    }
    /* ---- 文本字段长度上限 ---- */
    const longItem=normalizeItem({id:'len-1',name:'N'.repeat(500),director:'D'.repeat(500),
      cast:'C'.repeat(1000),review:'R'.repeat(30000),comment:'M'.repeat(20000),synopsis:'S'.repeat(30000)});
    ok('长字段按上限截断',longItem.name.length===200&&longItem.review.length===LONG_TEXT_MAX&&
      longItem.comment.length===LONG_TEXT_MAX&&longItem.synopsis.length===LONG_TEXT_MAX&&
      longItem.cast.length===600);
    /* ---- 写作面 1000 字上限 ---- */
    const wrIt=state.db.movieList[0];
    state.writer={open:true,id:wrIt.id,field:'review',draft:'短',orig:'短',dirty:false,warn:false,list:[]};
    renderModals();
    const wrArea=q('#wrArea');
    ok('写作面 textarea 带 1000 上限',!!wrArea&&wrArea.maxLength===LONG_TEXT_MAX);
    ok('写作面字数显示带 /1000',!!q('.wr-meta')&&q('.wr-meta').textContent.indexOf('/ '+LONG_TEXT_MAX)>=0);
    state.writer={open:false,id:null,field:'review',draft:'',orig:'',dirty:false,warn:false,list:[]};renderModals();

    /* ---- 重复片名确认 ---- */
    const dupSrc=state.db.movieList.find(x=>String(x.name||'').trim());
    const dupName=dupSrc.name, dupOther=state.db.movieList.find(x=>x.id!==dupSrc.id&&String(x.name||'').trim());
    const commitBefore=dupOther.name;
    /* 命中同名：commitEdit 应拦截并弹确认框，db 不变 */
    const fakeTd=document.createElement('td');fakeTd.className='editing';
    commitEdit(fakeTd,dupOther.id,'name',dupName);
    ok('重复片名弹出确认框',!!state.confirmName&&state.confirmName.name===dupName);
    ok('确认框列出同名条目',!!q('.dup-list')&&qa('.dup-item').length>=1);
    ok('同名条目整行可点开',!!q('.dup-item[data-action="dupOpen"]'));
    ok('同名信息含观看/评分分辨项',!!q('.dup-item .dup-meta'));
    ok('未确认前原名不变',dupOther.name===commitBefore);
    /* 点开已有条目 → 放映卡 → 返回，原来那次改名流程要接得上 */
    const detailBeforeId=state.detailItem?state.detailItem.id:null;
    const dupEntryId=q('.dup-item[data-action="dupOpen"]').dataset.id;
    __e2e_click('.dup-item[data-action="dupOpen"]');
    ok('点开后显示已有条目的放映卡',!!state.detailItem&&state.detailItem.id===dupEntryId&&!!q('.card--detail'));
    ok('打开详情时确认框暂收起',!state.confirmName&&!!state.dupReturn);
    ok('放映卡有返回条',!!q('.dup-return [data-action="dupBack"]'));
    __e2e_click('[data-action="dupBack"]');
    ok('返回后确认框恢复',!!state.confirmName&&state.confirmName.name===dupName&&!state.detailItem);
    ok('返回后同名列表仍在',qa('.dup-item[data-action="dupOpen"]').length>=1);
    ok('返回后原放映卡状态恢复',(state.detailItem?state.detailItem.id:null)===detailBeforeId);
    /* Esc 关掉详情也应回到确认，而不是丢掉待写值 */
    __e2e_click('.dup-item[data-action="dupOpen"]');
    __e2e_key('Escape');
    ok('Esc 关详情也回到确认',!!state.confirmName&&!state.detailItem&&!state.dupReturn);
    /* 取消：丢弃待写值 */
    __e2e_click('[data-action="nameCancel"]');
    ok('取消后片名保持原名',!state.confirmName&&dupOther.name===commitBefore);
    /* 再来一次并确认：写入生效 */
    commitEdit(fakeTd,dupOther.id,'name',dupName);
    __e2e_click('[data-action="nameConfirm"]');
    ok('确认后片名写入',dupOther.name===dupName&&!state.confirmName);
    /* 还原这条测试数据的片名 */
    dupOther.name=commitBefore;renderTable();

    /* ---- 查片录入 / 粘贴识别：新增与写入都要查重 ---- */
    /* 查片录入：pv 片名与库里已有条目同名 → 弹确认框，未确认前不新增 */
    const movieBefore=state.db.movieList.length;
    state.picker={open:true,tab:'search',q:dupName,busy:false,msg:'',results:[],sel:0,paste:'',setting:false,
      pv:{name:dupName,category:'movie',originalName:'',director:'',cast:'',region:'',tags:[],duration:'',releaseDate:'',douban:'',comment:'',synopsis:''},
      batch:{running:false,stop:false,targets:[],i:0,ok:0,fail:0,log:[]}};
    pkAdd();
    ok('查片录入命中同名弹确认框',!!state.confirmName&&state.confirmName.name===dupName);
    ok('查片确认框是专用文案',state.confirmName&&state.confirmName.kicker==='重复片名 · 查片录入'&&!!state.confirmName.onYes);
    ok('查片确认框有 onYes 回调可继续写入',typeof(state.confirmName&&state.confirmName.onYes)==='function');
    ok('查片未确认前不新增条目',state.db.movieList.length===movieBefore);
    /* 确认框要叠在 picker 浮层之上：dup-mask 是最后一个 mask 且 z-index 更高 */
    const masks=qa('#modals .mask');
    ok('重复确认框浮层在最上',masks.length>1&&masks[masks.length-1].classList.contains('dup-mask'));
    /* 查片场景点开已有卡再返回：浮层与识别结果都不能丢 */
    __e2e_click('.dup-item[data-action="dupOpen"]');
    ok('查片场景打开详情时收起 picker',!state.picker.open&&!!state.dupReturn);
    __e2e_click('[data-action="dupBack"]');
    ok('返回后查片浮层与识别结果都还在',state.picker.open&&!!state.picker.pv&&!!state.confirmName);
    /* 取消：不新增，picker 浮层仍在 */
    __e2e_click('[data-action="nameCancel"]');
    ok('查片取消后未新增',state.db.movieList.length===movieBefore&&!state.confirmName);
    /* 再来一次并确认：真正新增，片名重复但用户已确认 */
    pkAdd();
    __e2e_click('[data-action="nameConfirm"]');
    ok('查片确认后新增成功',state.db.movieList.length===movieBefore+1&&state.db.movieList[0].name===dupName);
    ok('查片保存有提示',String(state.statusMsg||'').indexOf('已加入')>=0,state.statusMsg);
    /* 还原：撤掉刚加的条目 */
    state.db.movieList.shift();state.statusMsg='';state.statusUndo=null;
    state.picker.open=false;renderAll();

    /* 粘贴识别：写入 name 字段且与别条同名 → 弹确认框，未确认前卡里片名不变 */
    const pasteTarget=state.db.movieList.find(x=>x.id!==dupSrc.id&&String(x.name||'').trim());
    const pasteBefore=pasteTarget.name;
    state.detailItem=pasteTarget;
    state.paste={open:true,id:pasteTarget.id,text:'',pv:{name:dupName,_conf:{name:'high'}},overwrite:true,adopt:{},busy:false};
    pasteWrite();
    ok('粘贴识别命中同名弹确认框',!!state.confirmName&&state.confirmName.kicker==='重复片名 · 粘贴识别'&&!!state.confirmName.onYes);
    ok('粘贴未确认前片名不变',pasteTarget.name===pasteBefore);
    __e2e_click('.dup-item[data-action="dupOpen"]');
    ok('粘贴场景打开详情时收起 paste',!state.paste.open&&!!state.dupReturn);
    __e2e_click('[data-action="dupBack"]');
    ok('返回后粘贴浮层与解析结果都还在',state.paste.open&&!!state.paste.pv&&!!state.confirmName);
    __e2e_click('[data-action="nameCancel"]');
    ok('粘贴取消后片名不变',pasteTarget.name===pasteBefore&&!state.confirmName);
    state.paste.open=false;state.detailItem=null;renderAll();

    /* 放映卡默认不覆盖片名：识别片名与别条同名，预览就要显示，写入前也要确认 */
    const plainTarget=state.db.movieList.find(x=>x.id!==dupSrc.id&&
      nameKey(x.name)!==nameKey(dupName)&&String(x.name||'').trim());
    const plainBefore=plainTarget.name, plainDirBefore=plainTarget.director;
    plainTarget.director='';
    state.detailItem=plainTarget;
    state.paste={open:true,id:plainTarget.id,text:'',pv:null,overwrite:false,adopt:{},busy:false};
    state.paste.pv={name:dupName,director:'识别导演',_conf:{name:'high',director:'high'}};
    renderModals();
    ok('默认不覆盖时预览也列同名条目',!!q('.paste-dup')&&qa('.paste-dup .dup-item').length>=1);
    __e2e_click('.paste-dup .dup-item[data-action="pasteDupOpen"]');
    ok('预览点开同名条目显示放映卡',!!state.detailItem&&!state.paste.open&&!!state.dupReturn);
    __e2e_click('[data-action="dupBack"]');
    ok('从同名卡返回粘贴浮层且解析结果还在',state.paste.open&&!!state.paste.pv&&!state.confirmName);
    pasteWrite();
    ok('默认不覆盖也会拦截同名',!!state.confirmName&&state.confirmName.name===dupName&&!!state.confirmName.onYes);
    ok('确认前这张卡字段不变',plainTarget.name===plainBefore&&plainTarget.director==='');
    __e2e_click('[data-action="nameConfirm"]');
    ok('确认后写入其它字段但片名保持',plainTarget.name===plainBefore&&plainTarget.director==='识别导演');
    ok('写入完成关闭粘贴浮层',!state.paste.open&&!state.confirmName);
    plainTarget.director=plainDirBefore;state.detailItem=null;renderAll();

    /* ---- 封面列配置：缩框贴图表（44 列 / 图 40 / left 78 衔接） ---- */
    state.view='table';renderTable();
    const covCell=q('#tableWrap td.c-cover');
    const covPic=covCell&&covCell.querySelector('img.cover,.cover-add');
    ok('封面列存在',!!covCell&&!!covPic);
    ok('封面图固定 40px 宽',!!covPic&&Math.round(covPic.getBoundingClientRect().width)===40,
      covPic?covPic.getBoundingClientRect().width:'no pic');
    if(covCell&&covPic){
      const tdInner=covCell.getBoundingClientRect().width-
        parseFloat(getComputedStyle(covCell).paddingLeft)-parseFloat(getComputedStyle(covCell).paddingRight);
      ok('封面图填满列内宽（无左右留白）',Math.abs(tdInner-covPic.getBoundingClientRect().width)<1.5,
        'tdInner='+tdInner.toFixed(1)+' img='+covPic.getBoundingClientRect().width.toFixed(1));
    }
    const nameTd=q('#tableWrap td.c-name');
    ok('冻结片名列 left 与封面列衔接（34+44=78）',
      !!nameTd&&getComputedStyle(nameTd).left==='78px',
      nameTd?getComputedStyle(nameTd).left:'no nameTd');

    /* ---- 列宽拖拽：手柄存在 / 拖动改宽 / 封面联动 / 持久化 / 双击复位 ---- */
    state.view='table';renderTable();
    const rzName=q('#tableWrap .col-rz[data-col="name"]');
    const rzCover=q('#tableWrap .col-rz[data-col="cover"]');
    const rzReview=q('#tableWrap .col-rz[data-col="review"]');
    ok('固定列有拖拽热区',!!rzName&&!!rzCover);
    ok('观后感 auto 列无手柄',!rzReview);
    /* 列分隔竖线：每列右缘内阴影，序号|封面|片名|导演之间都要有（曾漏画，只有片名有） */
    const sepTd=q('#tableWrap td.c-idx'), sepName=q('#tableWrap td.c-name');
    ok('列分隔竖线存在（内阴影）',!!sepTd&&getComputedStyle(sepTd).boxShadow.indexOf('inset')>=0,
      sepTd?getComputedStyle(sepTd).boxShadow:'no td');
    ok('片名列不再用外阴影重复画线',!!sepName&&getComputedStyle(sepName).boxShadow.indexOf('inset')>=0,
      sepName?getComputedStyle(sepName).boxShadow:'no name td');
    /* V1.9.5 字号统一：题材/片长/上映/观影/评分与导演/主演同为 13px，片名仍 16.5px、序号 12px */
    const fnt=s=>parseFloat(getComputedStyle(s).fontSize);
    const row0=q('#tableWrap tbody tr');
    const dirTxt=q('#tableWrap tbody tr td[data-field="director"] .clamp');
    const baseFs=dirTxt?fnt(dirTxt):13;
    ok('字号统一/导演基准13px',baseFs===13,'base='+baseFs);
    ['tags','duration','releaseDate','watchDate','recommend'].forEach(f=>{
      const el=q('#tableWrap tbody tr td[data-field="'+f+'"] .'+({tags:'clamp'}[f]||'num'));
      ok('字号统一/'+f+'与导演一致',!!el&&fnt(el)===baseFs,el?fnt(el)+'px':'no el');
    });
    ok('字号统一/片名仍16.5px',fnt(q('#tableWrap tbody tr td.c-name'))===16.5);
    /* 默认列宽要能放下 13px 文字，日期/题材不溢出（用户拖过的列不在此断言） */
    ['tags','duration','releaseDate','watchDate'].forEach(f=>{
      const td=q('#tableWrap tbody tr td[data-field="'+f+'"]');
      if(td)ok('字号统一/'+f+'列宽不溢出',td.scrollWidth<=td.clientWidth+1,
        f+' sw='+td.scrollWidth+' cw='+td.clientWidth);
    });
    const nameCol=q('#tableWrap colgroup col[data-col="name"]');
    const w0=parseFloat(nameCol.style.width);
    /* 模拟拖片名列右移 48px */
    const mk=(t,x)=>new MouseEvent(t,{bubbles:true,cancelable:true,button:0,clientX:x});
    rzName.dispatchEvent(mk('mousedown',200));
    document.dispatchEvent(mk('mousemove',248));
    document.dispatchEvent(mk('mouseup',248));
    const w1=parseFloat(q('#tableWrap colgroup col[data-col="name"]').style.width);
    ok('拖拽改变列宽',Math.round(w1)===Math.round(w0+48),'w0='+w0+' w1='+w1);
    ok('拖拽后列宽写入 state',state.colWidths.name===w1);
    ok('拖拽后列宽已持久化',JSON.parse(localStorage.getItem('watchlist-colwidths')||'{}').name===w1);
    /* 拖封面列：冻结片名 left 联动 34+新封面宽 */
    const coverW0=state.colWidths.cover;
    rzCover.dispatchEvent(mk('mousedown',200));
    document.dispatchEvent(mk('mousemove',216));
    document.dispatchEvent(mk('mouseup',216));
    const coverW1=state.colWidths.cover;
    ok('拖封面列改变其宽度',coverW1===coverW0+16,'cov '+coverW0+'→'+coverW1);
    ok('冻结片名 left 随封面联动',getComputedStyle(q('#tableWrap td.c-name')).left===(34+coverW1)+'px',
      getComputedStyle(q('#tableWrap td.c-name')).left+' expect '+(34+coverW1)+'px');
    /* 双击手柄恢复默认宽度 */
    const rzName2=q('#tableWrap .col-rz[data-col="name"]');
    rzName2.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
    ok('双击手柄恢复默认列宽',state.colWidths.name===COL_DEFAULT.name&&
      parseFloat(q('#tableWrap colgroup col[data-col="name"]').style.width)===COL_DEFAULT.name);
    /* 批量选择模式下冻结列 left 要各让出 34px */
    state.selMode=true;renderTable();
    ok('批量选择时序号列让出34px',getComputedStyle(q('#tableWrap td.c-idx')).left==='34px',
      getComputedStyle(q('#tableWrap td.c-idx')).left);
    ok('批量选择时封面列让出34px',getComputedStyle(q('#tableWrap td.c-cover')).left==='68px',
      getComputedStyle(q('#tableWrap td.c-cover')).left);
    state.selMode=false;renderTable();
    /* 还原封面列，避免影响后续断言 */
    state.colWidths.cover=COL_DEFAULT.cover;
    LS.set('watchlist-colwidths',JSON.stringify(state.colWidths));
    renderTable();

    /* ---- 序号列可调宽（序号|封面之间）+ 冻结联动 + 表头横线 ---- */
    const rzIdx=q('#tableWrap .col-rz[data-col="idx"]');
    ok('序号列有拖拽热区（序号|封面之间可调）',!!rzIdx);
    const idxCol=q('#tableWrap colgroup col[data-col="idx"]');
    const idxW0=parseFloat(idxCol.style.width);
    rzIdx.dispatchEvent(mk('mousedown',100));
    document.dispatchEvent(mk('mousemove',120));
    document.dispatchEvent(mk('mouseup',120));
    const idxW1=state.colWidths.idx;
    ok('拖拽改变序号列宽',idxW1===idxW0+20,'idx '+idxW0+'→'+idxW1);
    ok('序号列宽已持久化',JSON.parse(localStorage.getItem('watchlist-colwidths')||'{}').idx===idxW1);
    ok('序号列 col 渲染新宽',parseFloat(q('#tableWrap colgroup col[data-col="idx"]').style.width)===idxW1);
    /* 冻结封面/片名 left 随序号列联动（selMode=false，sel-w=0） */
    ok('冻结封面 left 随序号列联动',getComputedStyle(q('#tableWrap td.c-cover')).left===idxW1+'px',
      getComputedStyle(q('#tableWrap td.c-cover')).left+' expect '+idxW1+'px');
    ok('冻结片名 left 随序号列联动',
      getComputedStyle(q('#tableWrap td.c-name')).left===(idxW1+COL_DEFAULT.cover)+'px',
      getComputedStyle(q('#tableWrap td.c-name')).left+' expect '+(idxW1+COL_DEFAULT.cover)+'px');
    /* 双击序号手柄恢复默认宽度 */
    q('#tableWrap .col-rz[data-col="idx"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
    ok('双击序号手柄恢复默认列宽',state.colWidths.idx===COL_DEFAULT.idx);
    /* 表头底部横线：表头 th 有竖线+横线两条内阴影 */
    const headShadow=getComputedStyle(q('#tableWrap thead th.c-name')).boxShadow;
    ok('表头有底部横线',(headShadow.split('inset').length-1)>=2,headShadow);
    /* 还原，避免影响后续用例 */
    state.colWidths.idx=COL_DEFAULT.idx;
    LS.set('watchlist-colwidths',JSON.stringify(state.colWidths));
    renderTable();

    /* ---- 全卷报头标题 ---- */
    state.searchAll=true;syncScopeBtn();
    ok('全卷时报头标题显示「全卷」',q('#mastTitle')&&q('#mastTitle').textContent==='全卷',
      q('#mastTitle')?q('#mastTitle').textContent:'no mastTitle');
    state.searchAll=false;syncScopeBtn();
    ok('关闭全卷后报头恢复卷名',q('#mastTitle').textContent===catName(),q('#mastTitle').textContent);

    /* ---- 操作列可调宽（观后感|操作之间）+ 按钮不溢出 ---- */
    const rzOps=q('#tableWrap .col-rz[data-col="ops"]');
    ok('操作列有左缘拖拽热区',!!rzOps&&rzOps.classList.contains('col-rz-left'));
    const opsW0=state.colWidths.ops;
    /* 左缘手柄：向左拖 20px 应变宽 20px（方向与其他列相反） */
    rzOps.dispatchEvent(mk('mousedown',200));
    document.dispatchEvent(mk('mousemove',180));
    document.dispatchEvent(mk('mouseup',180));
    const opsW1=state.colWidths.ops;
    ok('左拖操作列手柄使其变宽',opsW1===opsW0+20,'ops '+opsW0+'→'+opsW1);
    ok('操作列宽已持久化',JSON.parse(localStorage.getItem('watchlist-colwidths')||'{}').ops===opsW1);
    /* 按钮不溢出：两个按钮右缘不超过单元格右缘 */
    const opsTd=q('#tableWrap td.c-ops');
    const opsBtns=opsTd?opsTd.querySelectorAll('.icon-btn'):[];
    ok('操作列按钮不溢出右边',opsBtns.length===2&&
      opsBtns[1].getBoundingClientRect().right<=opsTd.getBoundingClientRect().right+1,
      opsTd?('tdRight='+opsTd.getBoundingClientRect().right.toFixed(1)+' btnRight='+opsBtns[1].getBoundingClientRect().right.toFixed(1)):'no td');
    /* 双击复位 */
    q('#tableWrap .col-rz[data-col="ops"]').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true}));
    ok('双击操作列手柄恢复默认宽',state.colWidths.ops===COL_DEFAULT.ops);
    /* 还原 */
    renderTable();

    /* ---- 关窗链路：不拦截 close-requested，改动即时落盘 ---- */
    const wcalls=[];
    const fakeWin={
      destroy:async()=>{wcalls.push('destroy');},
      close:async()=>{wcalls.push('close');},
      minimize:async()=>{wcalls.push('min');},
      toggleMaximize:async()=>{wcalls.push('max');},
      isMaximized:async()=>false,onResized:()=>{}
    };
    closingWindow=false;
    await closeWindowNow(fakeWin);
    ok('关窗放行默认 close',wcalls.length===1&&wcalls[0]==='close',wcalls.join(','));
    ok('关窗不拦截 close-requested',!wcalls.includes('destroy'),wcalls.join(','));
    await closeWindowNow(fakeWin);
    ok('关窗防重入只触发一次',wcalls.length===1,wcalls.join(','));
    wcalls.length=0;closingWindow=false;
    window.__TAURI__.window.getCurrentWindow=()=>fakeWin;
    await winAction('close');
    ok('标题栏 X 走同一关闭链路',wcalls[0]==='close',wcalls.join(','));
    window.__TAURI__.window.getCurrentWindow=()=>null;
    /* 即时保存：改动后立刻写盘，不依赖 600ms 防抖或关窗回调 */
    const origInvoke=window.__TAURI__.core.invoke;
    let writeCount=0;
    window.__TAURI__.core.invoke=function(cmd,args){
      if(cmd==='write_data_checked')writeCount++;
      return origInvoke(cmd,args);
    };
    scheduleSave();
    await new Promise(r=>setTimeout(r,80));
    ok('改动即时落盘（无防抖等待）',writeCount===1,'写盘次数='+writeCount);
    window.__TAURI__.core.invoke=origInvoke;

  }catch(e){
    ok('E2E 执行无异常',false,(e&&e.stack)||e);
  }
  const pre=document.createElement('pre');pre.id='TESTOUT';
  pre.textContent=R.join('\n');
  document.body.appendChild(pre);
  document.title='E2E-'+(R.every(x=>x.startsWith('PASS'))?'PASS':'FAIL');
},1800);
`;

const patched = html.replace(/\n\s*init\(\);\s*<\/script>/, '\n' + INJECT + '\ninit();\n</script>');
if (patched === html) { console.log('FAIL：没找到 init() 锚点'); process.exit(1); }
const tmp = path.join(os.tmpdir(), 'wl-e2e-' + Date.now() + '.html');
fs.writeFileSync(tmp, patched, 'utf8');

let out = '';
try {
  out = execFileSync(edge, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--allow-file-access-from-files',
    '--virtual-time-budget=12000', '--window-size=1360,880', '--dump-dom',
    'file:///' + tmp.replace(/\\/g, '/')
  ], { encoding: 'utf8', maxBuffer: 40 * 1024 * 1024, timeout: 120000 });
} catch (e) {
  out = String(e.stdout || '');
  if (!out) { console.log('E2E 浏览器执行失败：' + (e.message || e)); process.exit(1); }
}
fs.unlinkSync(tmp);
const m = out.match(/<pre id="TESTOUT">([\s\S]*?)<\/pre>/);
if (!m) { console.log('FAIL：页面没有产出测试结果（可能被 CSP 或脚本错误挡住）'); process.exit(1); }
const lines = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').split('\n').filter(Boolean);
let pass = 0, fail = 0;
const verbose = !!process.env.WL_E2E_VERBOSE;
for (const l of lines) {
  if (verbose) console.log(l);
  if (l.startsWith('PASS')) pass++;
  else { fail++; if (!verbose) console.log('FAIL  ' + l.slice(5)); }
}
console.log(`\n页面 E2E 冒烟：${pass}/${lines.length} 通过`);
process.exit(fail ? 1 : 0);
