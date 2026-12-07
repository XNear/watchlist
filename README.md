<p align="center">
  <img src="logo-light.png" alt="观影清单 WatchList" width="96">
</p>

# 观影清单 · WatchList

一款**本地优先**的 Windows 桌面观影记录工具：把看过的电影、电视剧、综艺好好记下来——评分、观后感、封面、时间线，全都存在你自己的电脑里，不上传、不联网账号。

> 当前版本：**V2.0.6** · 数据格式 v3 · Windows 10/11 · 单文件绿色版，解压即用

---

## 为什么做这个

主流打分平台把你的观影记录锁在云端；而一个 Excel 又装不下观后感和封面。**观影清单**想做的是中间那块：数据文件就在程序旁边，你能随时拷走、备份、用别的工具打开；同时又有正经软件的体验——快捷录入、统计看板、随机选片。

- **数据主权**：所有条目、评分、观后感存在 `观影清单.json`，明文可读，随手备份
- **零账号、零后端**：不需要注册，断网可用（联网仅用于按片名抓取简介/封面）
- **开箱即用**：ZIP 解压，双击 `watchlist.exe`

---

## 功能一览

**三卷清单**：电影 / 电视剧 / 综艺分开记，标题栏切换。表格支持列宽拖动与双击复位、中文搜索、批量粘贴录入（自动解析片名/评分/标签，写入前查重）。

**放映卡**：点开一部片，集中编辑评分、观后感、短评、剧情简介、作品信息与集数评分；支持撤销 / 重做（Ctrl+Z / Ctrl+Shift+Z，50 步）。

**数据统计**：独立的看板页，五段式呈现——01 观影画像、02 评分偏好（8 个维度 Tab）、03 时间轨迹（年度折线 + 月度热力日历）、04 名录。点图表条目可钻取回对应放映卡。

**随机选片**：从「想看」或全库随机挑一部，简介可展开，看不顺眼可以再换一张。

**工具箱**：设置（TMDB / OMDb 数据源密钥与测试连接）、数据自检、诊断信息导出、回收站、快捷键帮助、关于。首次打开有一步导览提示四个核心入口。

**双主题**：浅色 / 深色一键切换，朱红橙红的统一配色，五星恒黄。

---

## 界面截图

| 清单表格 | 放映卡 |
|:---:|:---:|
| ![清单表格](产品截图/table.png) | ![放映卡](产品截图/detail.png) |

| 统计看板 | 随机选片 |
|:---:|:---:|
| ![统计看板](产品截图/stats.png) | ![随机选片](产品截图/random.png) |

---

## 下载与安装

> 项目主页：[https://xnear.github.io/watchlist/](https://xnear.github.io/watchlist/)

1. 从 [Releases 页面](https://github.com/XNear/watchlist/releases) 下载 `WatchList-vX.X.X-win-x64.zip`
2. 解压到任意目录（**不要**直接解压到 `C:\Program Files` 等无写入权限的位置）
3. 双击 `watchlist.exe` 即可。首次运行会生成 `观影清单.json`

压缩包内文件：

| 文件 | 作用 |
|---|---|
| `watchlist.exe` | 程序本体 |
| `WebView2Loader.dll` | WebView2 加载库，**缺失会导致双击无反应**，请与 exe 保持同目录 |
| `使用说明.txt` | 面向使用者的完整说明与常见问题 |

系统要求：Windows 10 / 11，需已安装 [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)（Win11 与较新的 Win10 通常已自带）。

**卸载**：绿色软件，直接删掉整个文件夹即可；想保留记录就先拷走 `观影清单.json`。

---

## 数据存在哪里

所有数据都在 exe 所在文件夹：

```
观影清单-桌面版/            ← 你解压后的目录
├── watchlist.exe
├── WebView2Loader.dll
├── 观影清单.json           ← 全部条目、评分、观后感（明文 JSON）
├── covers/                 ← 封面图
├── backups/                ← 自动备份（按天，保留最近 3 天）
├── settings.json           ← 可选：数据源密钥（明文，外传前请删除）
└── window.json             ← 可选：窗口位置
```

- 改动约 0.6 秒后自动保存；每次保存前自动留一份历史版本
- 若程序放在无写入权限的目录，数据会自动改存到系统应用数据目录
- **外传整个文件夹前，请删掉 `settings.json`**（里面有明文 API 密钥）

仓库本身**不包含任何真实数据**：运行数据、密钥、日志、构建产物都由 `.gitignore` 排除。

---

## 从源码构建

技术栈：Tauri 2 + Rust（后端） + 单个 `index.html`（前端，零框架、零组件库、零 Web Font，CSS/JS/SVG 全内联）。

前置条件：

- Windows 10/11 + [Rust](https://rustup.rs/)（工具链见 `watchlist-tauri/rust-toolchain.toml`：`stable-x86_64-pc-windows-gnu`）
- MinGW-w64（需把 `mingw64\bin` 加入 PATH）
- Python 3（用于构建脚本）
- [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)

构建入口在 `watchlist-tauri/` 目录：

```bat
cd watchlist-tauri
python tools/build.py
```

`build.py` 是**唯一编译入口**，会依次完成：校验源码与 `dist/index.html` 一致性 → 同步前端 → 固定编译环境 → `cargo build --release` → 三方哈希校验（src / dist / exe）→ 原子替换产物。构建产物落在 `watchlist-tauri/target/release/`。

开发用前端直接打开 `watchlist-tauri/index.html` 即可（内置模拟数据）。测试脚本：

```bat
node tools/selftest.mjs       :: 自检
node tools/e2e-smoke.mjs      :: 端到端冒烟
```

> 注意：改图标后需要先 `touch src-tauri/build.rs` 再执行 `build.py`，否则图标不会重新嵌入 exe。

---

## 项目结构

```
.
├── 主页.html                     # 单文件项目主页（独立、零依赖）
├── og-preview.png                # 社交分享预览图 1200×630
├── logo-light.png / logo-dark.png
├── 产品截图/                     # 4 张真实界面截图
├── 观影清单-桌面版/               # 分发目录（数据文件不入库）
└── watchlist-tauri/
    ├── index.html                # 前端源码（单文件）
    ├── dist/index.html           # 供 Rust include_str! 嵌入
    ├── src-tauri/                # Rust 后端、配置、图标
    └── tools/                    # 构建与测试脚本
```

---

## 隐私与许可

- **无遥测、无账号、无云同步**；唯一的联网行为是你主动配置密钥后，按片名向 TMDB / OMDb 请求元数据。
- 密钥明文保存在本机 `settings.json`，请勿把整个文件夹外传。
- 代码以 [MIT License](LICENSE) 开源；使用说明见 `观影清单-桌面版/使用说明.txt`。

<!-- 站点链接：主页 index.html（由 主页.html 同步）中的 data-download-placeholder /
     data-github-placeholder / data-footer-placeholder / data-share-placeholder
     已指向 https://github.com/XNear/watchlist 与 https://xnear.github.io/watchlist/ ，
     改主页源码后需同步到 index.html。 -->
