# 量表格各列真实像素宽，以及封面图片宽
import json,io,os,re,subprocess,urllib.parse,sys
ROOT=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA="C:/Users/Near/Desktop/观影清单-桌面版"
src=os.environ.get("SRC") or os.path.join(ROOT,"index.html")
html=io.open(src,encoding="utf-8").read()
db=json.load(io.open(DATA+"/观影清单.json",encoding="utf-8"))
for k in ("movieList","dramaList","varietyList"):
    for it in db[k]:
        c=it.get("cover") or ""
        if c:
            n=c.replace("\\","/").split("/")[-1]
            it["cover"]="file:///"+urllib.parse.quote(DATA+"/covers/"+n)
DB=json.dumps(db,ensure_ascii=False).replace("</","<\\/")
JS=r"""
<script>
const DB=__DB__;
window.addEventListener('load',()=>setTimeout(()=>{
  const st=document.createElement('style');st.textContent='*{animation:none!important;transition:none!important}';document.head.appendChild(st);
  state.db=normalizeDb(DB);state.view='sheet';renderAll();
  const ths=[...document.querySelectorAll('.sheet-table thead th')];
  const out=ths.map(t=>({h:t.textContent.trim(),w:Math.round(t.getBoundingClientRect().width)}));
  const img=document.querySelector('td.c-cover img');
  const pad=img?getComputedStyle(img.parentElement):null;
  const first=document.querySelector('.sheet-table tbody tr');
  const over=[];
  if(first){first.querySelectorAll('td').forEach(td=>{
    const f=td.getAttribute('data-field');
    const cs=getComputedStyle(td);
    const inner=td.clientWidth-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight);
    if(td.scrollWidth>inner+1)over.push({f,fw:td.scrollWidth,iw:Math.round(inner)});
  });}
  out.push({imgW:img?Math.round(img.getBoundingClientRect().width):null,
            cellPadL:pad?pad.paddingLeft:null,cellPadR:pad?pad.paddingRight:null,
tableW:Math.round(document.querySelector('.sheet-table').getBoundingClientRect().width),over:over});
  document.title='RES:'+JSON.stringify(out);
},400));
</script>"""
html=html.replace("</body>",JS.replace("__DB__",DB)+"</body>")
tmp=os.path.join(ROOT,"dist","_m.html");io.open(tmp,"w",encoding="utf-8").write(html)
EDGE=r"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
if not os.path.exists(EDGE):EDGE=r"C:/Program Files/Microsoft/Edge/Application/msedge.exe"
prof=os.path.join(ROOT,"dist","_mprof")
url="file:///"+urllib.parse.quote(tmp.replace("\\","/"))
r=subprocess.run([EDGE,"--headless=new","--disable-gpu","--hide-scrollbars","--no-first-run",
  "--allow-file-access-from-files","--user-data-dir="+prof,"--window-size=1360,880",
  "--virtual-time-budget=5000","--dump-dom",url],capture_output=True,text=True,encoding="utf-8",errors="replace")
m=re.search(r"<title>([^<]*)</title>",r.stdout or "")
print("SRC",src)
if m:
    d=json.loads(m.group(1)[4:])
    for x in d:print(x)
else:
    print("no title")
