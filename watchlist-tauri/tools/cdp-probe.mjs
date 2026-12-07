// 封面外置后的真机验证：连 WebView2 的 CDP 端口，在页面里查封面图是否真的加载出来了。
// 用法：node tools/cdp-probe.mjs 9333
const ports = process.argv.slice(2).map(Number).filter(Boolean);
if (!ports.length) ports.push(9333, 9334, 9222, 9400, 9401);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(1500),
  });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

async function evaluate(port, wsUrl, expression) {
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = (e) => rej(new Error('ws 连接失败'));
    setTimeout(() => rej(new Error('ws 超时')), 5000);
  });
  const out = await new Promise((res, rej) => {
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === 1) res(m);
    };
    ws.send(
      JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: true },
      })
    );
    setTimeout(() => rej(new Error('求值超时')), 15000);
  });
  ws.close();
  return out;
}

const PROBE = `(async()=>{
  const t=(sel)=>[...document.querySelectorAll(sel)];
  const tbl=t('img.cover'), big=t('img.big-cover'), tl=t('img.tl-cov');
  const ok=(a)=>a.filter(i=>i.naturalWidth>0).length;
  // 直接按相对路径再取一次，验证自定义协议能不能服务 covers/
  let fetchProbe='未测';
  try{
    const src=(tbl[0]&&tbl[0].getAttribute('src'))||'';
    if(src){
      const r=await fetch(src);
      const b=await r.blob();
      fetchProbe=r.status+' / '+b.type+' / '+b.size+'B';
    }
  }catch(e){fetchProbe='失败: '+e.message;}
  return JSON.stringify({
    url:location.href, origin:location.origin,
    表格封面:[tbl.length,ok(tbl)],
    详情大图:[big.length,ok(big)],
    时间线封面:[tl.length,ok(tl)],
    首张src:(tbl[0]&&tbl[0].getAttribute('src'))||'',
    协议读取:fetchProbe,
    状态栏:(document.getElementById('statusMsg')||{}).textContent||''
  });
})()`;

for (const port of ports) {
  let list;
  try {
    list = await targets(port);
  } catch (e) {
    console.log(`端口 ${port}: 不可用 (${e.message})`);
    continue;
  }
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) {
    console.log(`端口 ${port}: 没有 page 目标`);
    continue;
  }
  console.log(`端口 ${port}: 命中 ${page.url}`);
  try {
    const r = await evaluate(port, page.webSocketDebuggerUrl, PROBE);
    const v = r.result && r.result.result && r.result.result.value;
    if (v) {
      const o = JSON.parse(v);
      console.log(JSON.stringify(o, null, 2));
    } else {
      console.log('原始返回:', JSON.stringify(r).slice(0, 600));
    }
  } catch (e) {
    console.log(`端口 ${port}: 求值失败 ${e.message}`);
  }
  process.exit(0);
}
console.log('所有端口都连不上');
process.exit(1);
