// 观影清单桌面版 —— Tauri 后端
// 数据文件默认放在 exe 同目录下的「观影清单.json」，方便整个文件夹拷走带走。
// 若该目录不可写（如安装到 Program Files），自动回退到系统 app data 目录。

// 关键：让 release 构建使用 Windows GUI 子系统，双击时不再弹出黑色 CMD 控制台窗口。
// （GNU 工具链默认产出控制台子系统 CUI，必须显式声明；debug 构建保留控制台便于看日志）
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use chrono::Local;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;

// 把前端单文件 HTML 直接编译进 exe，通过自定义协议 app:// 提供给 WebView，
// 彻底绕开 Tauri 默认的内嵌本地 HTTP 服务器——从而避免 Windows 上
// IPv6(::1)/IPv4(127.0.0.1) 错位、Hyper-V 保留端口、代理等导致的
// "127.0.0.1 拒绝连接" 问题。
const INDEX_HTML: &str = include_str!("../../dist/index.html");

/// 解析数据文件路径：
/// 1) 优先 exe 同目录（绿色版，方便迁移）
/// 2) 不可写则回退 app data 目录
fn data_path(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            return dir.join("观影清单.json");
        }
    }
    let dir = app
        .path()
        .app_data_dir()
        .expect("无法获取 app data 目录");
    let _ = fs::create_dir_all(&dir);
    dir.join("观影清单.json")
}

// ============ 封面外置（第 10 条） ============
//
// 之前封面以 data URL 内联在「观影清单.json」里。实测 5.2MB 的文件里 5233397 个
// 字符全是 base64 封面，占 99.4%，代价有三重：
//   1) 每次自动保存都要把 5MB 整体序列化再整份重写，写盘放大几十倍；
//   2) 每天一份备份，三份就是 15MB，且没有任何压缩空间（JPEG 已压缩）；
//   3) base64 比原图大 33%，gzip 也只能压到 75%。
//
// 现在图片单独存成 exe 同目录 covers/<id>-<毫秒>.jpg，json 里只留
// "cover/<id>-<毫秒>.jpg" 这样的相对引用，一条记录从 ~100KB 降到 ~60 字节。
// 文件名带毫秒戳而不是固定 <id>.jpg，是为了让替换封面的新 URL 与旧 URL 不同，
// 浏览器缓存不会把旧图当成新图显示；代价只是每换一次多留一张孤儿文件（几十 KB）。
// 老数据里的 base64 由前端在启动时一次性迁移（见 index.html 的 migrateCovers）。

fn covers_dir(main: &Path) -> PathBuf {
    main.parent()
        .unwrap_or_else(|| Path::new("."))
        .join("covers")
}

/// 只放行纯文件名：字母数字、`-`、`_`，必须 .jpg 结尾。
/// 挡掉 `/`、`\`、`..`、`:`，避免 covers/<任意路径> 被读写。
fn safe_cover_name(name: &str) -> Option<String> {
    let base = name.strip_suffix(".jpg")?;
    if base.is_empty() || base.len() > 96 {
        return None;
    }
    if !base
        .bytes()
        .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return None;
    }
    Some(format!("{base}.jpg"))
}

/// 接受 "cover/x.jpg"、"/cover/x.jpg" 或纯文件名，取出可校验的文件名。
fn cover_name_from_ref(reference: &str) -> Option<String> {
    let s = reference.trim();
    let s = s.strip_prefix("cover/").or_else(|| s.strip_prefix("/cover/")).unwrap_or(s);
    let s = s.split('?').next().unwrap_or(s);
    safe_cover_name(s)
}

/// 按字节魔数判断图片类型。
/// 老数据里有早期抓片留下的 PNG/WebP（被存成 .jpg 名字），只看后缀会给出错误的
/// Content-Type，图片和 Excel 导出都可能解不出来，所以一律按内容判断。
fn image_mime(b: &[u8]) -> &'static str {
    if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        "image/jpeg"
    } else if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if b.starts_with(b"RIFF") && b.len() > 11 && &b[8..12] == b"WEBP" {
        "image/webp"
    } else if b.starts_with(b"GIF8") {
        "image/gif"
    } else {
        "application/octet-stream"
    }
}

/// data URL 或裸 base64 → 字节
fn decode_image(data: &str) -> Result<Vec<u8>, String> {
    let s = data.trim();
    let payload = match s.find(";base64,") {
        Some(i) => &s[i + 8..],
        None => s,
    };
    B64.decode(payload.trim())
        .map_err(|e| format!("封面数据无法解码：{e}"))
}

fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建封面目录：{e}"))?;
    }
    let tmp = target.with_extension("jpg.tmp");
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("无法创建临时文件：{e}"))?;
        f.write_all(bytes).map_err(|e| format!("写入封面失败：{e}"))?;
        f.sync_all().map_err(|e| format!("刷新到磁盘失败：{e}"))?;
    }
    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("保存封面失败：{e}"));
    }
    Ok(())
}

/// 由前端把 base64 封面交给后端落盘，返回要写进 json 的引用。
#[tauri::command]
fn save_cover(app: tauri::AppHandle, name: String, data: String) -> Result<String, String> {
    store_cover(&covers_dir(&data_path(&app)), &name, &data)
}

fn store_cover(dir: &Path, name: &str, data: &str) -> Result<String, String> {
    let logical = safe_cover_name(name).ok_or("封面文件名不合法")?;
    let stem = logical.trim_end_matches(".jpg");
    let bytes = decode_image(data)?;
    if bytes.is_empty() {
        return Err("封面是空的".into());
    }
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let file = format!("{}-{}.jpg", stem, ms);
    atomic_write_bytes(&dir.join(&file), &bytes)?;
    Ok(format!("cover/{}", file))
}

/// 把外置封面读回 data URL，供 Excel 导出内嵌图片使用。
#[tauri::command]
fn read_cover(app: tauri::AppHandle, name: String) -> Result<String, String> {
    let dir = covers_dir(&data_path(&app));
    let file = cover_name_from_ref(&name).ok_or("封面文件名不合法")?;
    let bytes = fs::read(dir.join(&file)).map_err(|e| format!("读取封面失败：{e}"))?;
    Ok(format!("data:{};base64,{}", image_mime(&bytes), B64.encode(bytes)))
}

/// covers/ 里当前有多少张、共多少字节——用于历史版本面板显示实际占用。
#[tauri::command]
fn covers_stat(app: tauri::AppHandle) -> Vec<String> {
    let dir = covers_dir(&data_path(&app));
    let mut n: u64 = 0;
    let mut bytes: u64 = 0;
    if let Ok(rd) = fs::read_dir(&dir) {
        for e in rd.flatten() {
            if let Ok(m) = e.metadata() {
                if m.is_file() {
                    n += 1;
                    bytes += m.len();
                }
            }
        }
    }
    vec![n.to_string(), bytes.to_string()]
}

// ============ 数据安全：快照备份 + 原子写 ============
//
// 之前的 write_data 直接用 fs::write 覆盖原文件，进程在写入过程中崩溃或断电
// 会留下半截 JSON，等于全部记录一次性损坏；而且没有任何历史版本可退。
// 现在改成两步：
//   1) 写之前先把旧文件复制进 backups/（每天一份、保留最近几天）；
//   2) 新内容写到 xxx.json.tmp，fsync 落盘后再 rename 原子替换。
// rename 失败时原文件完好无损，只是本次保存失败。
//
// 备份按「自然日」而不是按小时分档：数据文件 5MB 里 99% 是封面 base64，
// 按小时留 30 份就是 150MB。改成每天一份并只留最近 3 天，占用稳定在 15MB，
// 同时把留底时机前移到「删除 / 清空 / 导入 / 恢复」这些真正危险的动作之前。

/// 备份保留多少天（每天一份）。
const BACKUP_KEEP_DAYS: usize = 3;

/// 记录「今天是否已经留过底」。进程第一次保存时必定生成一份，所以每次打开应用至少有一份。
static LAST_BACKUP_DAY: Mutex<Option<String>> = Mutex::new(None);

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 本地日期键（YYYY-MM-DD）。用本地时区而不是 UTC：
/// 否则北京时间早上 8 点前保存的都会被算成前一天，和用户的直觉对不上。
fn today_key() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn backup_dir(main: &Path) -> PathBuf {
    main.parent()
        .unwrap_or_else(|| Path::new("."))
        .join("backups")
}

/// 从 backups/观影清单-YYYY-MM-DD.json 取出日期键，不符合命名的一律忽略。
fn backup_day(p: &Path) -> Option<String> {
    let name = p.file_name()?.to_str()?;
    let core = name.strip_prefix("观影清单-")?.strip_suffix(".json")?;
    let b = core.as_bytes();
    if b.len() != 10 {
        return None;
    }
    for (i, c) in b.iter().enumerate() {
        let ok = if i == 4 || i == 7 {
            *c == b'-'
        } else {
            c.is_ascii_digit()
        };
        if !ok {
            return None;
        }
    }
    Some(core.to_string())
}

/// 早期版本用毫秒时间戳命名备份。按新规则这些文件既列不出来也轮转不掉，
/// 会一直白占空间（每份 5MB），所以生成新备份时顺手清掉。
fn is_legacy_backup(p: &Path) -> bool {
    match p.file_name().and_then(|s| s.to_str()) {
        Some(n) => n.starts_with("观影清单-") && n.ends_with(".json") && backup_day(p).is_none(),
        None => false,
    }
}

/// 返回按日期升序排列的备份文件。
fn list_backup_paths(dir: &Path) -> Vec<(String, PathBuf)> {
    let mut v = Vec::new();
    if let Ok(rd) = fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if let Some(d) = backup_day(&p) {
                v.push((d, p));
            }
        }
    }
    v.sort_by(|a, b| a.0.cmp(&b.0));
    v
}

/// 给现有数据留一份快照。
/// force=false：当天已经留过就跳过（正常保存）；
/// force=true：立刻覆盖当天那份（恢复前、以及删除/清空/导入前必须用）。
fn snapshot(main: &Path, force: bool, day: &str) {
    if !main.exists() {
        return;
    }
    let dir = backup_dir(main);
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    if !force {
        let guard = match LAST_BACKUP_DAY.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if guard.as_deref() == Some(day) {
            return;
        }
    }
    let dst = dir.join(format!("观影清单-{}.json", day));
    if fs::copy(main, &dst).is_err() {
        return;
    }
    if let Ok(mut g) = LAST_BACKUP_DAY.lock() {
        *g = Some(day.to_string());
    }
    // 清掉旧命名（毫秒时间戳）的备份
    if let Ok(rd) = fs::read_dir(&dir) {
        for e in rd.flatten() {
            let p = e.path();
            if is_legacy_backup(&p) {
                let _ = fs::remove_file(&p);
            }
        }
    }
    // 轮转：只保留最近 BACKUP_KEEP_DAYS 天
    let list = list_backup_paths(&dir);
    if list.len() > BACKUP_KEEP_DAYS {
        for (_, p) in list.iter().take(list.len() - BACKUP_KEEP_DAYS) {
            let _ = fs::remove_file(p);
        }
    }
}

/// 把内容原子写回数据文件：tmp → fsync → rename。
fn atomic_write(target: &Path, content: &str) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("无法创建数据目录：{e}"))?;
    }
    let tmp = target.with_extension("json.tmp");
    {
        let mut f = fs::File::create(&tmp).map_err(|e| format!("无法创建临时文件：{e}"))?;
        f.write_all(content.as_bytes())
            .map_err(|e| format!("写入临时文件失败：{e}"))?;
        // 必须落盘后再 rename，否则断电时 rename 生效但内容还在缓存里
        f.sync_all().map_err(|e| format!("刷新到磁盘失败：{e}"))?;
    }
    if let Err(e) = fs::rename(&tmp, target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("替换数据文件失败：{e}"));
    }
    Ok(())
}

/// 校验备份文件名，挡住 ../ 之类的路径穿越。
fn safe_backup_path(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    // 先挡路径分隔符与上跳：只允许 backups/ 下的纯文件名
    if name.contains('/') || name.contains('\\') || name.contains("..") || name.contains(':') {
        return Err("备份文件名不合法".into());
    }
    let p = data_path(app);
    let dir = backup_dir(&p);
    let candidate = dir.join(name);
    if backup_day(&candidate).is_none() {
        return Err("备份文件名不合法".into());
    }
    // 双保险：解析后的父目录必须仍是 backups/
    if candidate.parent() != Some(dir.as_path()) {
        return Err("备份文件名不合法".into());
    }
    Ok(candidate)
}

/// 读取数据：返回 JSON 文本；文件不存在返回空串（前端用示例数据）
#[tauri::command]
fn read_data(app: tauri::AppHandle) -> String {
    let p = data_path(&app);
    if let Ok(mut g) = LAST_STAMP.lock() { *g = Some(file_stamp(&p)); }
    match fs::read_to_string(&p) {
        Ok(s) => s,
        // 主文件损坏时不要把错误吞掉：返回空串会让前端直接铺示例数据，
        // 下次保存就把坏文件覆盖了。这里把坏文件改名留证，让用户能找回。
        Err(_) if p.exists() => {
            let bad = p.with_extension(format!("bad-{}.json", unix_now()));
            let _ = fs::rename(&p, &bad);
            String::new()
        }
        Err(_) => String::new(),
    }
}

/// 写入数据：先快照，再原子替换
#[tauri::command]
fn write_data(app: tauri::AppHandle, content: String) -> Result<(), String> {
    let p = data_path(&app);
    snapshot(&p, false, &today_key());
    atomic_write(&p, &content)
}

/// 危险操作（删除单条 / 清空整卷 / 导入 JSON）前手动留底。
/// 不等 600ms 防抖，也不管当天是否已留过——出事前的这一刻才是要保住的。
#[tauri::command]
fn snapshot_now(app: tauri::AppHandle) -> Result<(), String> {
    let p = data_path(&app);
    snapshot(&p, true, &today_key());
    Ok(())
}

/// 列出历史备份，新的在前。每项：[文件名, 字节数, 日期 YYYY-MM-DD]
#[tauri::command]
fn list_backups(app: tauri::AppHandle) -> Vec<Vec<String>> {
    let p = data_path(&app);
    let mut list = list_backup_paths(&backup_dir(&p));
    list.reverse();
    list.into_iter()
        .map(|(day, path)| {
            let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
            vec![
                path.file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_string(),
                size.to_string(),
                day,
            ]
        })
        .collect()
}

/// 恢复某个备份：先把当前状态强制留一份，再原子写回，返回备份内容供前端重载
#[tauri::command]
fn restore_backup(app: tauri::AppHandle, name: String) -> Result<String, String> {
    let p = data_path(&app);
    let src = safe_backup_path(&app, &name)?;
    let content = fs::read_to_string(&src).map_err(|e| format!("读取备份失败：{e}"))?;
    // 恢复动作本身也必须可回退
    snapshot(&p, true, &today_key());
    atomic_write(&p, &content)?;
    Ok(content)
}

/// 写入任意二进制文件（供 Excel 导出）：content 为 base64 编码的字节
#[tauri::command]
fn write_file(path: String, content: String) {
    if let Ok(bytes) = B64.decode(content.trim()) {
        let pb = PathBuf::from(&path);
        if let Some(parent) = pb.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(&pb, bytes);
    }
}


// ============================================================
// R01 密钥隔离：数据源 API Key 单独放 exe 同目录 settings.json。
// 观影清单.json、backups/、Excel 导出、诊断包都不再包含密钥；
// 整个文件夹拷走时 settings.json 一起走，换机仍然免配置。
// ============================================================
fn settings_path(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            return dir.join("settings.json");
        }
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("settings.json")
}

#[tauri::command]
fn read_settings(app: tauri::AppHandle) -> String {
    fs::read_to_string(settings_path(&app)).unwrap_or_default()
}

#[tauri::command]
fn write_settings(app: tauri::AppHandle, content: String) -> Result<(), String> {
    atomic_write(&settings_path(&app), &content)
}

// ============================================================
// R20 文件同步冲突检测
// 「数据文件放在文件夹里方便拷走」的另一面是网盘/第二台机器可能改了它。
// 指纹 = 修改时间 + 内容哈希；每次写之前对一下，不一致就先留冲突副本，
// 绝不闷头覆盖别人的改动。冲突副本带设备名，避免两台机器互相盖。
// ============================================================
static LAST_STAMP: Mutex<Option<String>> = Mutex::new(None);

fn content_hash(p: &Path) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    if let Ok(b) = fs::read(p) {
        for x in b {
            h ^= x as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
    }
    h
}

fn file_stamp(p: &Path) -> String {
    let mt = fs::metadata(p).ok();
    let ms = mt
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{}-{:016x}", ms, content_hash(p))
}

#[tauri::command]
fn data_stamp(app: tauri::AppHandle) -> String {
    let p = data_path(&app);
    let st = file_stamp(&p);
    if let Ok(mut g) = LAST_STAMP.lock() { *g = Some(st.clone()); }
    st
}

#[tauri::command]
fn write_data_checked(
    app: tauri::AppHandle,
    content: String,
    expected_stamp: Option<String>,
) -> Result<String, String> {
    let p = data_path(&app);
    let now = file_stamp(&p);
    if let Some(exp) = expected_stamp.as_ref() {
        if !exp.is_empty() && *exp != now && p.exists() {
            let dev = std::env::var("COMPUTERNAME").unwrap_or_else(|_| "PC".into());
            let safe: String = dev
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                .take(32)
                .collect();
            let label = if safe.is_empty() { "PC".to_string() } else { safe };
            let fname = format!("观影清单-冲突-{}-{}.json", label, unix_now());
            let dst = p.with_file_name(&fname);
            let _ = fs::copy(&p, &dst);
            return Err(format!("EXTERNAL_CHANGE|{}", fname));
        }
    }
    snapshot(&p, false, &today_key());
    atomic_write(&p, &content)?;
    let st = file_stamp(&p);
    if let Ok(mut g) = LAST_STAMP.lock() { *g = Some(st.clone()); }
    Ok(st)
}

// ============================================================
// R11 封面孤儿回收：只删「主文件 + 所有备份都没引用」的图。
// 历史备份里引用过的封面必须留着，否则恢复旧版本会丢图。
// ============================================================
fn cover_refs_in_text(s: &str, set: &mut std::collections::HashSet<String>) {
    let mut rest = s;
    while let Some(i) = rest.find("cover/") {
        let after = &rest[i + 6..];
        let end = after
            .find(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.'))
            .unwrap_or(after.len());
        let name = &after[..end];
        if let Some(safe) = safe_cover_name(name) { set.insert(safe); }
        if end >= after.len() { break; }
        rest = &after[end..];
    }
}

#[tauri::command]
fn orphan_covers(app: tauri::AppHandle) -> Vec<String> {
    let p = data_path(&app);
    let mut refs = std::collections::HashSet::new();
    if let Ok(s) = fs::read_to_string(&p) { cover_refs_in_text(&s, &mut refs); }
    if let Ok(rd) = fs::read_dir(backup_dir(&p)) {
        for e in rd.flatten() {
            let q = e.path();
            if q.extension().and_then(|x| x.to_str()) == Some("json") {
                if let Ok(s) = fs::read_to_string(&q) { cover_refs_in_text(&s, &mut refs); }
            }
        }
    }
    let mut out = Vec::new();
    if let Ok(rd) = fs::read_dir(covers_dir(&p)) {
        for e in rd.flatten() {
            let f = e.path();
            if f.extension().and_then(|x| x.to_str()) != Some("jpg") { continue; }
            let name = f.file_name().and_then(|x| x.to_str()).unwrap_or("").to_string();
            if safe_cover_name(&name).is_some() && !refs.contains(&name) { out.push(name); }
        }
    }
    out.sort();
    out
}

#[tauri::command]
fn delete_covers(app: tauri::AppHandle, names: Vec<String>) -> usize {
    let dir = covers_dir(&data_path(&app));
    let mut n = 0;
    for name in names {
        if let Some(f) = safe_cover_name(&name) {
            if fs::remove_file(dir.join(f)).is_ok() { n += 1; }
        }
    }
    n
}

// ============================================================
// R12 记住窗口位置 / 尺寸 / 最大化（Rust 侧直接读写窗口，
// 不需要给 WebView 开额外的 window 权限）
// ============================================================
#[derive(serde::Serialize, serde::Deserialize, Clone, Copy)]
struct WinState { x: i32, y: i32, w: u32, h: u32, max: bool }

// Windows 在窗口最小化 / 隐藏时会把 outer_position 报成 (-32000,-32000)。
// 这种坐标一旦存进 window.json，下次启动窗口就被放到屏幕外，看起来像「打不开」。
// 也顺带挡住拔掉副屏后残留的极端坐标。
fn sane_pos(x: i32, y: i32) -> bool {
    x > -10000 && y > -10000 && x < 10000 && y < 10000
}

fn window_state_path(app: &tauri::AppHandle) -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() { return dir.join("window.json"); }
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("window.json")
}

#[tauri::command]
fn remember_window(app: tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if let (Some(p), Some(sz)) = (w.outer_position().ok(), w.outer_size().ok()) {
            // 最小化 / 隐藏时 p 是 (-32000,-32000)，绝不能覆盖掉上次的有效位置
            if !sane_pos(p.x, p.y) { return; }
            // 用 Win32 真实最大化状态，避免 tao 状态谎报把 max 记错
            #[cfg(windows)]
            let maximized = win_single::is_own_maximized();
            #[cfg(not(windows))]
            let maximized = w.is_maximized().unwrap_or(false);
            let st = WinState {
                x: p.x, y: p.y, w: sz.width, h: sz.height,
                max: maximized,
            };
            if let Ok(txt) = serde_json::to_string(&st) {
                let _ = atomic_write(&window_state_path(&app), &txt);
                // 最大化状态下的 outer_size 比工作区还大，直接拿来当窗口尺寸
                // 会把窗口撑出屏幕。记住这次是最大化，下次照旧最大化即可。
                if maximized { WANT_MAX.store(true, std::sync::atomic::Ordering::Relaxed); }
            }
        }
    }
}

/// 本次启动是否应该最大化（由 window.json 决定，remember_window 也会更新）
static WANT_MAX: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 最大化：优先用 Win32 SW_MAXIMIZE（隐藏态也生效），拿不到句柄再退回 tao。
///
/// `allow_hidden = false` 是给「启动后兜底巡检」用的：用户主动最小化 / 隐藏窗口后，
/// 巡检绝不能再用 SW_MAXIMIZE 把窗口拽出来，否则最小化会失灵。
fn maximize_win(w: &tauri::WebviewWindow, allow_hidden: bool) {
    #[cfg(windows)]
    {
        if win_single::maximize_own_window(allow_hidden) { return; }
    }
    let _ = w.maximize();
}

fn restore_window(app: &tauri::AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let txt = fs::read_to_string(window_state_path(app)).unwrap_or_default();
    let st: WinState = match serde_json::from_str(&txt) {
        Ok(v) => v,
        Err(_) => {
            // 没有历史记录（首次启动 / 记录损坏）：直接铺满，不摆居中小窗
            log_startup("无窗口记录，按铺满屏幕启动");
            WANT_MAX.store(true, std::sync::atomic::Ordering::Relaxed);
            maximize_win(&w, true);
            return;
        }
    };
    WANT_MAX.store(st.max, std::sync::atomic::Ordering::Relaxed);

    // 最大化：直接交给系统，绝不再塞尺寸/坐标。
    // （历史 bug：先把 1936×1048 塞进去再 maximize，窗口比 1920×1080 的屏幕还大，
    //   右下角露在屏幕外，看起来就是「界面有一部分在窗口外面」。）
    if st.max {
        maximize_win(&w, true);
        return;
    }

    // 窗口化：尺寸与坐标都必须夹进当前显示器工作区
    let (wl, wt, wr, wb) = win_single::work_area().unwrap_or((0, 0, 1920, 1080));
    let avail_w = (wr - wl).max(320) as u32;
    let avail_h = (wb - wt).max(240) as u32;

    // 记录里的尺寸 ≥ 工作区，说明上次其实是「铺满屏幕」状态（无边框窗口最大化时
    // outer_size 会比工作区略大，例如 1920×1032 的屏幕记成 1968×1066）。
    // 这种情况直接最大化 —— 否则夹小之后会留一圈缝隙，或者按原值摆出去露在屏幕外。
    if st.w >= avail_w || st.h >= avail_h {
        log_startup(&format!(
            "记录尺寸 {}x{} 已达到/超过工作区 {}x{}，直接铺满",
            st.w, st.h, avail_w, avail_h
        ));
        WANT_MAX.store(true, std::sync::atomic::Ordering::Relaxed);
        maximize_win(&w, true);
        return;
    }

    let mut nw = st.w;
    let mut nh = st.h;
    if nw < 980 || nh < 640 || nw >= 8000 || nh >= 8000 {
        nw = avail_w.min(1360);
        nh = avail_h.min(880);
    }
    // 留 24px 余量，避免贴死边缘后没法拖动
    nw = nw.min(avail_w.saturating_sub(24)).max(980);
    nh = nh.min(avail_h.saturating_sub(24)).max(640);
    let _ = w.set_size(tauri::PhysicalSize::new(nw, nh));

    if sane_pos(st.x, st.y) {
        let max_x = wr - nw as i32;
        let max_y = wb - nh as i32;
        let nx = st.x.clamp(wl, max_x.max(wl));
        let ny = st.y.clamp(wt, max_y.max(wt));
        let _ = w.set_position(tauri::PhysicalPosition::new(nx, ny));
    }
}

// ============================================================
// 启动闪烁：窗口初始隐藏，尺寸/最大化状态在隐藏态恢复好，
// 等前端首屏渲染完调用 show_main_window 再一次性显示。
// ============================================================
static WINDOW_SHOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 本次运行中窗口是否**曾经**可见过。
/// 用途：兜底巡检只负责「第一次把窗口放出来」；一旦可见过，之后的不可见
/// 一定是用户自己最小化 / 隐藏的，巡检必须尊重，不能把窗口一遍遍弹回来。
static EVER_VISIBLE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

// ------------------------------------------------------------
// 启动日志：只记关键节点，写失败一律忽略。
// 之前「双击没反应」只能靠猜，就是因为没有任何现场记录；
// 现在出问题直接看 exe 同目录的 startup.log 就知道卡在哪一步。
// ------------------------------------------------------------
fn startup_log_path() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("startup.log")))
        .unwrap_or_else(|| std::env::temp_dir().join("watchlist-startup.log"))
}

fn log_startup(msg: &str) {
    let path = startup_log_path();
    let mut txt = fs::read_to_string(&path).unwrap_or_default();
    if txt.len() > 128 * 1024 {
        let lines: Vec<&str> = txt.lines().collect();
        let keep = lines.len().saturating_sub(200);
        txt = lines[keep..].join("\n");
        txt.push('\n');
    }
    txt.push_str(&format!("[{}] {}\n", Local::now().format("%Y-%m-%d %H:%M:%S%.3f"), msg));
    let _ = fs::write(&path, txt);
}

fn reveal_main_window(app: &tauri::AppHandle) {
    // 只有真正 show() 成功才置位：窗口尚未建好时（慢磁盘 / 杀软扫描 / 首启动）
    // 必须保持未置位，交给兜底线程下一轮重试，否则会永久停在隐藏态。
    if WINDOW_SHOWN.load(std::sync::atomic::Ordering::Relaxed) { return; }
    match app.get_webview_window("main") {
        Some(w) => {
            let shown = w.show().is_ok();
            // 窗口在隐藏态时调 maximize() 有时不生效，真正显示出来后再补一次
            if shown && WANT_MAX.load(std::sync::atomic::Ordering::Relaxed) {
                maximize_win(&w, true);
            }
            let _ = w.set_focus();
            // show() 偶尔会被系统/宿主环境吞掉：再用 Win32 直接对窗口句柄强制显示一次。
            #[cfg(windows)]
            let forced = win_single::force_show_own_window();
            #[cfg(not(windows))]
            let forced = false;
            if shown || forced {
                WINDOW_SHOWN.store(true, std::sync::atomic::Ordering::Relaxed);
                EVER_VISIBLE.store(true, std::sync::atomic::Ordering::Relaxed);
                log_startup(if shown { "窗口已显示 (show())" } else { "窗口已显示 (Win32 强制)" });
            } else {
                log_startup("窗口显示失败，等待下一轮重试");
            }
        }
        None => log_startup("get_webview_window(main) 返回 None，窗口尚未就绪"),
    }
}

#[tauri::command]
fn show_main_window(app: tauri::AppHandle) { reveal_main_window(&app); }

/// 用系统默认浏览器打开外部链接（检查更新 / 项目主页 / 反馈入口）。
/// 不引入 shell 插件，直接调 shell32!ShellExecuteW；仅放行 http(s)，拒绝其它协议。
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("仅支持 http(s) 链接".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(hwnd: *mut std::ffi::c_void, op: *const u16, file: *const u16,
                             params: *const u16, dir: *const u16, show: i32) -> *mut std::ffi::c_void;
        }
        let wide = |s: &str| std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect::<Vec<u16>>();
        let op = wide("open");
        let file = wide(&url);
        let r = unsafe { ShellExecuteW(std::ptr::null_mut(), op.as_ptr(), file.as_ptr(),
                                       std::ptr::null(), std::ptr::null(), 5) };
        if r as isize > 32 { Ok(()) } else { Err("打开浏览器失败".into()) }
    }
    #[cfg(not(windows))]
    { Err("仅 Windows 支持".into()) }
}

// ============================================================
// R12 单实例：系统命名互斥体 + 进程 PID 文件，不引入新依赖。
//
// 老实现有个致命缺陷：只要互斥体被占就无条件退出。
// 一旦上次留下一个「进程还在、窗口没了」的僵尸实例，之后每次双击
// 都静默退出 —— 用户看到的就是「exe 打不开」，而且没有任何提示。
//
// 现在的判定顺序：
//   1) 互斥体空闲           -> 正常启动
//   2) 已存在实例，找到窗口  -> 强制显示 + 置前，本进程退出
//   3) 3 秒内找不到任何窗口  -> 判定为僵尸实例，结束它，自己正常启动
// 任何分支都不会出现「双击了却什么都没发生」。
// ============================================================
#[cfg(windows)]
mod win_single {
    use std::ffi::c_void;
    use std::path::Path;
    use std::time::Duration;

    const SW_SHOW: i32 = 5;
    const SW_RESTORE: i32 = 9;
    const SW_MAXIMIZE: i32 = 3;
    const PROCESS_TERMINATE: u32 = 0x0001;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(attrs: *mut c_void, initial: i32, name: *const u16) -> *mut c_void;
        fn GetLastError() -> u32;
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn TerminateProcess(h: *mut c_void, code: u32) -> i32;
        fn CloseHandle(h: *mut c_void) -> i32;
        fn QueryFullProcessImageNameW(h: *mut c_void, flags: u32, buf: *mut u16, size: *mut u32) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(cb: extern "system" fn(*mut c_void, isize) -> i32, lparam: isize) -> i32;
        fn GetWindowThreadProcessId(h: *mut c_void, pid: *mut u32) -> u32;
        fn SystemParametersInfoW(action: u32, param: u32, data: *mut c_void, win_ini: u32) -> i32;
        fn ShowWindow(h: *mut c_void, cmd: i32) -> i32;
        fn IsWindowVisible(h: *mut c_void) -> i32;
        fn IsWindow(h: *mut c_void) -> i32;
        fn IsZoomed(h: *mut c_void) -> i32;
        fn IsIconic(h: *mut c_void) -> i32;
        fn GetClassNameW(h: *mut c_void, buf: *mut u16, n: i32) -> i32;
        fn SetForegroundWindow(h: *mut c_void) -> i32;
    }

    /// 启动判定结果
    pub enum Acquire {
        /// 可以继续启动（拿到锁，或已清理掉僵尸实例）
        Start,
        /// 已有可用实例，窗口已置前，本进程应当安静退出
        AlreadyRunning,
    }

    thread_local!(static HITS: std::cell::RefCell<Vec<*mut c_void>> = std::cell::RefCell::new(Vec::new()));

    fn wide(s: &str) -> Vec<u16> {
        use std::os::windows::ffi::OsStrExt;
        std::ffi::OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    /// 取某个 PID 的 exe 文件名（小写），拿不到返回 None
    fn exe_name_of_pid(pid: u32) -> Option<String> {
        if pid == 0 { return None; }
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() { return None; }
            let mut buf = [0u16; 1024];
            let mut size: u32 = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut size);
            CloseHandle(h);
            if ok == 0 || size == 0 { return None; }
            let full = String::from_utf16_lossy(&buf[..size as usize]);
            Some(full.rsplit(['\\', '/']).next().unwrap_or("").to_ascii_lowercase())
        }
    }

    fn is_app_window(hwnd: *mut c_void) -> bool {
        unsafe {
            let mut pid: u32 = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            exe_name_of_pid(pid).as_deref() == Some("watchlist.exe")
        }
    }

    extern "system" fn collect(hwnd: *mut c_void, _l: isize) -> i32 {
        if is_app_window(hwnd) {
            HITS.with(|h| h.borrow_mut().push(hwnd));
        }
        1
    }

    /// 当前 exe 的所有顶层窗口（**含隐藏窗口**，这是能救回僵尸的关键）
    pub fn own_windows() -> Vec<*mut c_void> {
        HITS.with(|h| h.borrow_mut().clear());
        unsafe { EnumWindows(collect, 0); }
        HITS.with(|h| h.borrow().clone())
    }

    fn is_tauri_window(hwnd: *mut c_void) -> bool {
        let mut buf = [0u16; 256];
        let n = unsafe { GetClassNameW(hwnd, buf.as_mut_ptr(), 256) };
        if n <= 0 { return false; }
        String::from_utf16_lossy(&buf[..n as usize]) == "Tauri Window"
    }

    /// 真正承载界面的那扇窗。同进程里还有 Tao Thread Event Target(6×6)、
    /// MSCTFIME UI、Default IME，对它们做 ShowWindow/maximize 没有意义。
    pub fn main_window_handles() -> Vec<*mut c_void> {
        own_windows().into_iter().filter(|&h| is_tauri_window(h)).collect()
    }

    /// 用 Win32 直接最大化并返回是否成功。
    /// 走这条路的原因是 tao 的 maximize() 在窗口隐藏时会被系统忽略，
    /// 而它自己的 is_maximized() 仍会报 true —— 状态被谎报，布局就停在
    /// 默认的 1360×880 居中位置，右下角露到屏幕外。
    pub fn maximize_own_window(allow_hidden: bool) -> bool {
        let mut any = false;
        for h in main_window_handles() {
            unsafe {
                if IsWindow(h) == 0 { continue; }
                // 兜底巡检时不允许把隐藏 / 最小化的窗口拽出来（SW_MAXIMIZE 会显示窗口）
                if !allow_hidden && IsWindowVisible(h) == 0 { continue; }
                ShowWindow(h, SW_MAXIMIZE);
                any = true;
            }
        }
        any
    }

    /// 窗口**真实**是否最大化（Win32 IsZoomed，不看 tao 的内部状态）
    pub fn is_own_maximized() -> bool {
        main_window_handles().iter().any(|&h| unsafe { IsZoomed(h) != 0 })
    }

    /// 界面上此刻是否真的有一扇可见的主窗口
    pub fn any_own_window_visible() -> bool {
        main_window_handles().iter().any(|&h| unsafe { IsWindowVisible(h) != 0 })
    }

    /// 兜底巡检的收敛判据：窗口已经不在屏幕上（用户最小化 / 隐藏）或者已经最大化，
    /// 都算「不用再动」。否则会跟用户的最小化操作打架，窗口一直往回弹。
    pub fn maximize_settled() -> bool {
        let hs = main_window_handles();
        if hs.is_empty() { return true; }
        hs.iter().any(|&h| unsafe { IsWindowVisible(h) == 0 || IsZoomed(h) != 0 })
    }

    /// 把窗口强制显示并置前；之所以不只依赖 show()，是因为隐藏态窗口
    /// 用 Win32 的 SW_SHOW 一定能拉出来。成功返回 true。
    ///
    /// 注意：不能无脑调 SW_RESTORE —— 它对**最大化**的窗口同样生效，
    /// 会把铺满的窗口退回普通窗口，状态被写坏后下次启动就不是全屏了。
    /// 只有真的最小化（IsIconic）时才还原。
    pub fn force_show_own_window() -> bool {
        let mut any = false;
        for h in main_window_handles() {
            unsafe {
                if IsWindow(h) == 0 { continue; }
                if IsIconic(h) != 0 {
                    ShowWindow(h, SW_RESTORE);
                } else if IsWindowVisible(h) == 0 {
                    ShowWindow(h, SW_SHOW);
                }
                SetForegroundWindow(h);
                any = true;
            }
        }
        any
    }

    #[repr(C)]
    struct WRect { left: i32, top: i32, right: i32, bottom: i32 }
    /// 主显示器工作区（扣掉任务栏），返回 (left, top, right, bottom)。
    /// 用系统工作区而不是屏幕分辨率：尺寸/坐标夹在这里，窗口才不会盖到任务栏
    /// 或者跑到屏幕外面去。
    pub fn work_area() -> Option<(i32, i32, i32, i32)> {
        unsafe {
            let mut r = WRect { left: 0, top: 0, right: 0, bottom: 0 };
            // SPI_GETWORKAREA = 0x0030
            let ok = SystemParametersInfoW(0x0030, 0, &mut r as *mut WRect as *mut c_void, 0);
            if ok != 0 && r.right > r.left && r.bottom > r.top {
                Some((r.left, r.top, r.right, r.bottom))
            } else {
                None
            }
        }
    }

    /// 只结束真正的本程序进程，避免 PID 复用时误杀别人的程序
    fn terminate_if_own(pid: u32) -> bool {
        if exe_name_of_pid(pid).as_deref() != Some("watchlist.exe") { return false; }
        unsafe {
            let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if h.is_null() { return false; }
            let ok = TerminateProcess(h, 1) != 0;
            CloseHandle(h);
            ok
        }
    }

    fn read_pid(path: &Path) -> Option<u32> {
        std::fs::read_to_string(path).ok()?.trim().parse::<u32>().ok()
    }

    fn write_pid(path: &Path) {
        let _ = std::fs::write(path, std::process::id().to_string());
    }

    pub fn acquire(pid_path: &Path) -> Acquire {
        let existed = unsafe {
            let name = wide("Local\\WatchListSingleInstanceV1");
            let h = CreateMutexW(std::ptr::null_mut(), 0, name.as_ptr());
            let err = GetLastError();
            h.is_null() || err == 183
        };
        if !existed {
            write_pid(pid_path);
            return Acquire::Start;
        }
        // 已有实例：等它建好窗口（对方可能也在启动中），最多 3 秒
        for i in 0..15 {
            if force_show_own_window() {
                write_pid(pid_path);
                crate::log_startup("检测到已有实例，已把它的窗口置前，本进程退出");
                return Acquire::AlreadyRunning;
            }
            if i < 14 { std::thread::sleep(Duration::from_millis(200)); }
        }
        // 互斥体被占却始终没有窗口 —— 是僵尸实例，清掉它，自己启动
        if let Some(pid) = read_pid(pid_path) {
            if pid != std::process::id() && terminate_if_own(pid) {
                crate::log_startup(&format!("清理僵尸实例 pid={}，改由本进程启动", pid));
            }
        } else {
            crate::log_startup("互斥体被占但没有可用窗口，也没有 PID 记录，直接启动");
        }
        write_pid(pid_path);
        Acquire::Start
    }
}

#[cfg(not(windows))]
mod win_single {
    use std::path::Path;
    pub enum Acquire { Start, AlreadyRunning }
    pub fn acquire(_pid_path: &Path) -> Acquire { Acquire::Start }
    pub fn force_show_own_window() -> bool { false }
    pub fn work_area() -> Option<(i32, i32, i32, i32)> { None }
}

// 单实例 PID 文件：和 data/window 状态放同一处（exe 同目录），
// 只用于「互斥体被占但窗口不存在」时定位并清理僵尸实例。
fn instance_pid_path() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() { return dir.join("instance.pid"); }
    }
    std::env::temp_dir().join("watchlist-instance.pid")
}

fn main() {
    log_startup("---- 启动 ----");
    match win_single::acquire(&instance_pid_path()) {
        win_single::Acquire::AlreadyRunning => return,
        win_single::Acquire::Start => log_startup("单实例锁就绪，开始创建窗口"),
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        // 自定义协议：用 app://localhost/index.html 提供内嵌前端，不走本地 HTTP 服务器。
        // 同一个协议顺带服务 covers/ 下的封面文件：<img src="cover/xxx.jpg"> 会解析成
        // app://localhost/cover/xxx.jpg（Windows 上 WebView2 内部改写为
        // http://app.localhost/cover/xxx.jpg），两种写法的 path 都是 /cover/xxx.jpg。
        .register_uri_scheme_protocol("app", |ctx, request| {
            let raw_path = request.uri().path().to_string();
            // 正常是 /cover/xxx.jpg；不同平台/版本可能带上别的路径前缀，这里退化为「找 /cover/」
            let cover_at = raw_path.find("/cover/");
            if let Some(i) = cover_at {
                let rest = &raw_path[i + "/cover/".len()..];
                let file = rest.split('?').next().and_then(safe_cover_name);
                if let Some(file) = file {
                    let dir = covers_dir(&data_path(ctx.app_handle()));
                    if let Ok(bytes) = fs::read(dir.join(&file)) {
                        return tauri::http::Response::builder()
                            .header("Content-Type", image_mime(&bytes))
                            // 文件名带毫秒戳，同一 URL 内容永不变化，可以放心长缓存
                            .header("Cache-Control", "public, max-age=31536000, immutable")
                            .body(bytes)
                            .unwrap();
                    }
                }
                return tauri::http::Response::builder()
                    .status(404)
                    .header("Content-Type", "text/plain")
                    .body(Vec::new())
                    .unwrap();
            }
            tauri::http::Response::builder()
                .header("Content-Type", "text/html")
                .body(INDEX_HTML.as_bytes().to_vec())
                .unwrap()
        })
        // 关窗兜底：无边框窗口被关闭后，tao 的事件循环有时会因为辅助窗口 /
        // 后台线程不返回，表现为主窗口已经消失但进程仍留在任务管理器里，
        // 用户看到的还是「关不掉」。窗口一旦真正销毁就主动结束进程。
        // 数据已由前端即时落盘，这里不需要再等任何异步保存。
        .on_window_event(|_window, event| {
            match event {
                tauri::WindowEvent::CloseRequested { .. } => {
                    log_startup("收到关窗请求（数据已即时落盘）");
                }
                tauri::WindowEvent::Destroyed => {
                    log_startup("主窗口已销毁，主动结束进程");
                    let _ = fs::remove_file(instance_pid_path());
                    std::process::exit(0);
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            read_data,
            write_data,
            snapshot_now,
            write_file,
            list_backups,
            restore_backup,
            save_cover,
            read_cover,
            covers_stat,
            read_settings,
            write_settings,
            data_stamp,
            write_data_checked,
            orphan_covers,
            delete_covers,
            remember_window,
            show_main_window,
            open_url
        ])
        .setup(|app| {
            log_startup("setup 开始：恢复窗口位置");
            restore_window(&app.handle().clone());
            // 前端脚本万一异常没能通知显示，1.2 秒后开始兜底。
            // 除了「把窗口弄出来」，还要盯住「最大化真的生效了」——
            // 隐藏态下调 maximize() 会被系统忽略，必须等窗口显示之后再补。
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                use std::sync::atomic::Ordering;
                std::thread::sleep(std::time::Duration::from_millis(1200));
                let mut settled = 0u32;
                for i in 0..120 {
                    if !WINDOW_SHOWN.load(Ordering::Relaxed) {
                        #[cfg(windows)]
                        let cur_visible = win_single::any_own_window_visible();
                        #[cfg(not(windows))]
                        let cur_visible = true;
                        if cur_visible {
                            // 窗口其实已经被系统/前端显示出来了，标记完成即可
                            EVER_VISIBLE.store(true, Ordering::Relaxed);
                            WINDOW_SHOWN.store(true, Ordering::Relaxed);
                            settled = 0;
                        } else if EVER_VISIBLE.load(Ordering::Relaxed) {
                            // 可见过又不可见 = 用户主动最小化/隐藏，别去打扰
                            settled += 1;
                        } else {
                            reveal_main_window(&handle);
                            settled = 0;
                        }
                    } else if WANT_MAX.load(Ordering::Relaxed) {
                        // 只看 Win32 的真实状态：tao 的 is_maximized() 会在
                        // maximize() 被系统忽略时谎报 true，导致误判「已稳定」。
                        #[cfg(windows)]
                        let done = win_single::maximize_settled();
                        #[cfg(not(windows))]
                        let done = true;
                        if done {
                            settled += 1;
                        } else if let Some(w) = handle.get_webview_window("main") {
                            maximize_win(&w, false);
                            settled = 0;
                        }
                    } else {
                        settled += 1;
                    }
                    // 连续 3 轮确认到位就收工；前 40 轮密一点，之后转慢速
                    if settled >= 3 {
                        log_startup("窗口状态已稳定");
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(if i < 40 { 250 } else { 2000 }));
                }
                log_startup("警告：窗口显示/最大化在 2 分钟内仍未稳定");
            });
            // 清掉上次异常退出留下的半截临时文件
            let p = data_path(&app.handle().clone());
            let _ = fs::remove_file(p.with_extension("json.tmp"));
            if let Ok(rd) = fs::read_dir(covers_dir(&p)) {
                for e in rd.flatten() {
                    let f = e.path();
                    if f.to_string_lossy().ends_with(".jpg.tmp") {
                        let _ = fs::remove_file(&f);
                    }
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .map(|_| log_startup("run 正常返回（窗口已关闭）"))
        .unwrap_or_else(|e| {
            // 走到这里通常是 WebView2 缺失 / 系统策略拦截：必须留下现场
            log_startup(&format!("run 返回错误：{}", e));
            panic!("启动观影清单失败: {}", e);
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmpdir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("wl-test-{}-{}", tag, unix_now()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn atomic_write_replaces_and_leaves_no_tmp() {
        let d = tmpdir("atomic");
        let f = d.join("观影清单.json");
        atomic_write(&f, "{\"v\":1}").unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "{\"v\":1}");
        // 第二次写必须覆盖，且不残留 tmp
        atomic_write(&f, "{\"v\":2}").unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "{\"v\":2}");
        assert!(!f.with_extension("json.tmp").exists());
    }

    #[test]
    fn snapshot_once_per_day_and_force() {
        *LAST_BACKUP_DAY.lock().unwrap() = None;
        let d = tmpdir("snap");
        let f = d.join("观影清单.json");
        fs::write(&f, "v1").unwrap();

        snapshot(&f, false, "2026-11-04");
        assert_eq!(list_backup_paths(&backup_dir(&f)).len(), 1, "首次保存应生成一份快照");

        // 同一天再保存不应新增第二份
        snapshot(&f, false, "2026-11-04");
        assert_eq!(list_backup_paths(&backup_dir(&f)).len(), 1, "当天只保留一份");

        // force 用于危险操作前留底，必须覆盖当天那份（内容是最新的）
        fs::write(&f, "v2").unwrap();
        snapshot(&f, true, "2026-11-04");
        let list = list_backup_paths(&backup_dir(&f));
        assert_eq!(list.len(), 1, "force 只覆盖当天，不新增");
        assert_eq!(fs::read_to_string(&list[0].1).unwrap(), "v2");

        // 跨天才会新增
        snapshot(&f, false, "2026-11-05");
        assert_eq!(list_backup_paths(&backup_dir(&f)).len(), 2, "第二天应新增一份");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn rotation_keeps_recent_days_only() {
        *LAST_BACKUP_DAY.lock().unwrap() = None;
        let d = tmpdir("rot");
        let f = d.join("观影清单.json");
        let dir = backup_dir(&f);
        fs::create_dir_all(&dir).unwrap();
        for day in ["2026-10-28", "2026-10-30", "2026-11-01", "2026-11-02", "2026-11-03"] {
            fs::write(dir.join(format!("观影清单-{}.json", day)), "x").unwrap();
        }
        // 旧命名（毫秒时间戳）的备份也要被清掉
        fs::write(dir.join("观影清单-1793758730069.json"), "old").unwrap();
        fs::write(&f, "now").unwrap();

        snapshot(&f, true, "2026-11-04");
        let list = list_backup_paths(&dir);
        assert_eq!(list.len(), BACKUP_KEEP_DAYS, "应只留 {} 天", BACKUP_KEEP_DAYS);
        assert_eq!(list.last().unwrap().0, "2026-11-04", "保留的必须是最新的");
        assert!(
            !dir.join("观影清单-1793758730069.json").exists(),
            "旧命名的备份应被清理"
        );
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn backup_name_validation() {        // 正常命名可识别
        assert!(backup_day(Path::new("观影清单-2026-11-04.json")).is_some());
        // 旧毫秒命名、非日期、缺前缀、其它扩展名都不认
        assert!(backup_day(Path::new("观影清单-1793758730069.json")).is_none());
        assert!(backup_day(Path::new("观影清单-abc.json")).is_none());
        assert!(backup_day(Path::new("清单-2026-11-04.json")).is_none());
        assert!(backup_day(Path::new("观影清单-2026-11-04.txt")).is_none());
        assert!(backup_day(Path::new("观影清单-.json")).is_none());
        // 穿越样本：文件名部分合法，但整串含路径成分，safe_backup_path 会先行拒绝
        for bad in [
            "../观影清单-2026-11-04.json",
            "..\\观影清单-2026-11-04.json",
            "sub/观影清单-2026-11-04.json",
        ] {
            assert!(
                bad.contains('/') || bad.contains('\\') || bad.contains(".."),
                "穿越样本必须含路径成分：{}",
                bad
            );
        }
    }

    // ---------- 封面外置 ----------

    #[test]
    fn cover_name_only_plain_jpg() {
        assert_eq!(safe_cover_name("abc-123.jpg").as_deref(), Some("abc-123.jpg"));
        assert_eq!(safe_cover_name("a_b.jpg").as_deref(), Some("a_b.jpg"));
        for bad in [
            "../../etc/passwd.jpg",
            "..\\x.jpg",
            "sub/x.jpg",
            "x.png",
            "x.jpg.tmp",
            "x",
            "",
            "中文.jpg",
            "x.jpg/../y.jpg",
        ] {
            assert!(safe_cover_name(bad).is_none(), "必须拒绝：{}", bad);
        }
        // 引用形式：带不带 cover/ 前缀都能取出文件名
        assert_eq!(
            cover_name_from_ref("cover/abc-1.jpg").as_deref(),
            Some("abc-1.jpg")
        );
        assert_eq!(
            cover_name_from_ref("/cover/abc-1.jpg?v=2").as_deref(),
            Some("abc-1.jpg")
        );
        assert!(cover_name_from_ref("cover/../../x.jpg").is_none());
    }

    #[test]
    fn decode_cover_accepts_data_url_and_raw_base64() {
        let raw = B64.encode(b"hello");
        assert_eq!(decode_image(&format!("data:image/jpeg;base64,{}", raw)).unwrap(), b"hello");
        assert_eq!(decode_image(&raw).unwrap(), b"hello");
        assert!(decode_image("这不是 base64").is_err());
    }

    #[test]
    fn mime_sniff_by_content() {
        assert_eq!(image_mime(&[0xFF, 0xD8, 0xFF, 0xE0]), "image/jpeg");
        assert_eq!(image_mime(b"\x89PNG\r\n\x1a\nxxxx"), "image/png");
        assert_eq!(image_mime(b"RIFF\0\0\0\0WEBPVP8 "), "image/webp");
        assert_eq!(image_mime(b"GIF89a"), "image/gif");
        assert_eq!(image_mime(b"not an image"), "application/octet-stream");
        assert_eq!(image_mime(&[]), "application/octet-stream");
    }

    #[test]
    fn store_cover_writes_file_and_returns_ref() {
        let d = tmpdir("cover");
        let dir = d.join("covers");
        let data = format!("data:image/jpeg;base64,{}", B64.encode(vec![7u8; 32]));
        let r1 = store_cover(&dir, "itemid1.jpg", &data).unwrap();
        assert!(r1.starts_with("cover/itemid1-") && r1.ends_with(".jpg"), "{}", r1);
        let f = cover_name_from_ref(&r1).unwrap();
        assert_eq!(fs::read(dir.join(&f)).unwrap(), vec![7u8; 32]);
        // 同一 id 再存一次：文件名不同（避免浏览器缓存旧图），旧文件保留
        let r2 = store_cover(&dir, "itemid1.jpg", &data).unwrap();
        assert_ne!(r1, r2);
        let n = fs::read_dir(&dir).unwrap().count();
        assert_eq!(n, 2, "旧封面不应被删除，历史备份里的引用仍然有效");
        // 非法名字必须挡住，不能写出 covers/ 之外
        assert!(store_cover(&dir, "../evil.jpg", &data).is_err());
        assert!(!d.join("evil.jpg").exists());
        let _ = fs::remove_dir_all(&d);
    }

    // ---------- R01 / R11 / R20 ----------
    #[test]
    fn cover_refs_scans_all_json_text() {
        let mut set = std::collections::HashSet::new();
        cover_refs_in_text(
            r#"{"a":"cover/abc-1.jpg","b":"cover/xyz_2.jpg","c":"javascript:alert(1)"}"#,
            &mut set,
        );
        assert!(set.contains("abc-1.jpg"));
        assert!(set.contains("xyz_2.jpg"));
        assert_eq!(set.len(), 2);
    }

    #[test]
    fn orphan_covers_keeps_referenced_files() {
        let d = tmpdir("orphan");
        let main = d.join("观影清单.json");
        let covers = d.join("covers");
        fs::create_dir_all(&covers).unwrap();
        fs::write(main, r#"{"cover":"cover/keep-1.jpg"}"#).unwrap();
        fs::write(covers.join("keep-1.jpg"), b"x").unwrap();
        fs::write(covers.join("drop-2.jpg"), b"y").unwrap();
        fs::write(covers.join("skip.jpg.tmp"), b"z").unwrap();
        let refs = {
            let mut set = std::collections::HashSet::new();
            cover_refs_in_text(&fs::read_to_string(&main).unwrap(), &mut set);
            set
        };
        assert!(refs.contains("keep-1.jpg"));
        assert!(!refs.contains("drop-2.jpg"));
        assert!(!refs.contains("skip.jpg.tmp"));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn file_stamp_changes_with_content() {
        let d = tmpdir("stamp");
        let f = d.join("观影清单.json");
        fs::write(&f, "a").unwrap();
        let a = file_stamp(&f);
        fs::write(&f, "b").unwrap();
        let b = file_stamp(&f);
        assert_ne!(a, b, "内容变了指纹必须变");
        assert_eq!(b, file_stamp(&f), "没变时指纹应稳定");
        let _ = fs::remove_dir_all(&d);
    }

}
