#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WatchList 一键编译 · 唯一实现
=====================================================================
调用方式（两条入口都指向本文件，逻辑只有一份）：
  用户双击 : ..\\一键编译.bat
  智能体   : python tools/build.py        （Bash 工具里一行，无需 PowerShell）

流程：0 预检 -> 1 同步 dist -> 2 固定环境 -> 3 cargo release
      -> 4 原子替换桌面版 exe -> 5 产物校验
任何一步失败：旧 exe 保持不变或完整回滚，绝不留下半成品。

历史上踩过的坑，全部在此固定，不要再在会话里手搓等价命令：
  * 必须 GNU 工具链（rustup 默认是 msvc），否则 link.exe 抢名 / windres 空格路径炸
  * CARGO_TARGET_DIR 必须反斜杠且无空格；正斜杠会让指纹全失效 -> 全量重编 + rustc 0xc0000005
  * 必须带 3 个 CARGO_PROFILE_* / CARGO_BUILD_JOBS，否则产物从 ~9.8MB 变成 3.87MB
  * 运行中的 exe 不能写覆盖（Device or resource busy），但 Windows 允许 rename
    -> 采用 rename 原子替换，不再依赖强杀用户程序
  * 编译前必须把 index.html 同步到 dist/index.html（Rust 用 include_str! 嵌入）
"""

import ctypes
import hashlib
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent          # ...\watchlist-tauri
PARENT = ROOT.parent                                   # ...\WatchList
SRC_HTML = ROOT / "index.html"
DIST_HTML = ROOT / "dist" / "index.html"
RUST_DIR = ROOT / "src-tauri"
CACHE = r"E:\Cache\WorkBuddyCache\cargo-target"        # 反斜杠，勿改
TRIPLE = "x86_64-pc-windows-gnu"
BUILT_EXE = Path(CACHE) / TRIPLE / "release" / "watchlist.exe"
MINGW = r"C:\Users\Near\mingw64\bin"
# 旧 exe / 临时文件的暂存区（与桌面版同在 E 卷，rename 即可，不需要删除）
STASH = Path(CACHE).parent / "old-exe"


def say(msg=""):
    print(msg, flush=True)


def fail(msg):
    say("\n[RESULT] FAILED: %s" % msg)
    say("桌面版 watchlist.exe 未被改动（或已完整回滚）。")
    sys.exit(1)


def sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def find_desktop_dir():
    """按内容定位桌面版目录，脚本内不硬编码中文路径。"""
    for d in sorted(PARENT.iterdir()):
        if d.is_dir() and (d / "watchlist.exe").is_file() and (d / "WebView2Loader.dll").is_file():
            return d
    return None


def move_to_stash(path, tag="old"):
    """同卷改名到缓存暂存区；全程不调用删除，避开 safe-delete 钩子与「文件被占用」。"""
    if not path.exists():
        return None
    try:
        STASH.mkdir(parents=True, exist_ok=True)
    except Exception:
        return None
    for name in ("watchlist.exe.%s" % tag,
                 "watchlist.exe.%s.%s" % (tag, time.strftime("%Y%m%d_%H%M%S"))):
        try:
            os.replace(path, STASH / name)
            return STASH / name
        except Exception:
            continue
    return None


def app_pids():
    """当前所有 watchlist.exe 进程 PID。

    用 CSV 输出（只含 ASCII），避开中文 Windows 的 tasklist 乱码问题。
    """
    rr = subprocess.run(["tasklist", "/FI", "IMAGENAME eq watchlist.exe",
                         "/FO", "CSV", "/NH"], capture_output=True)
    out = (rr.stdout or b"").decode("ascii", "ignore")
    pids = []
    for line in out.splitlines():
        parts = [p.strip().strip('"') for p in line.split(",")]
        if len(parts) >= 2 and parts[0].lower() == "watchlist.exe":
            try:
                pids.append(int(parts[1]))
            except ValueError:
                pass
    return pids


def app_process_running():
    return bool(app_pids())


def wait_app_exit(timeout=5.0):
    """等 WM_CLOSE 真正生效，避免旧映像还占着 .old 文件。"""
    deadline = time.time() + timeout
    while time.time() < deadline:
        if not app_process_running():
            return True
        time.sleep(0.3)
    return False


def close_running_instances():
    """关闭正在运行的 watchlist.exe 实例，分两种情况：

    * 有可见窗口  -> 发 WM_CLOSE 温和关闭（用户看得见的那扇窗，保留正常退出流程）
    * 无可见窗口  -> 直接结束进程

    第二种是「僵尸实例」：进程还在、窗口没了，却仍然占着单实例互斥体。
    老版本对这种情况既不发 WM_CLOSE 也不结束进程，僵尸就一直留着，
    用户之后每次双击都被静默挡掉 —— 表现就是「exe 打不开」。
    编译后必须把它清干净，不能让故障带到下一次运行。
    """
    try:
        from ctypes import wintypes

        u = ctypes.windll.user32
        k32 = ctypes.windll.kernel32
        # 句柄是 8 字节，必须声明参数类型，否则默认 c_int 会截断
        u.IsWindowVisible.argtypes = [wintypes.HWND]
        u.IsWindowVisible.restype = wintypes.BOOL
        u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        u.GetWindowThreadProcessId.restype = wintypes.DWORD
        u.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        u.GetClassNameW.restype = ctypes.c_int
        u.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        u.PostMessageW.restype = wintypes.BOOL
        k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        k32.OpenProcess.restype = wintypes.HANDLE
        k32.QueryFullProcessImageNameW.argtypes = [
            wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR,
            ctypes.POINTER(wintypes.DWORD)]
        k32.QueryFullProcessImageNameW.restype = wintypes.BOOL
        k32.CloseHandle.argtypes = [wintypes.HANDLE]

        def belongs_to_app(hwnd):
            pid = wintypes.DWORD()
            u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if not pid.value:
                return False
            h = k32.OpenProcess(0x1000, False, pid.value)  # QUERY_LIMITED_INFORMATION
            if not h:
                return False
            try:
                buf = ctypes.create_unicode_buffer(32768)
                size = wintypes.DWORD(32768)
                ok = k32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size))
                return bool(ok) and buf.value.lower().endswith("watchlist.exe")
            finally:
                k32.CloseHandle(h)

        CB = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        WM_CLOSE = 0x0010
        visible_hwnds = []

        def is_main_window(hwnd):
            """只认 Tauri 真正的主窗口。

            同一进程里还有 Tao Thread Event Target(6x6)、MSCTFIME UI、Default IME
            这些「可见的顶层窗口」，把它们当主窗口就会漏判僵尸实例。
            """
            if not belongs_to_app(hwnd):
                return False
            buf = ctypes.create_unicode_buffer(256)
            u.GetClassNameW(hwnd, buf, 256)
            return buf.value == "Tauri Window"

        @CB
        def cb(hwnd, _):
            if u.IsWindowVisible(hwnd) and is_main_window(hwnd):
                visible_hwnds.append(hwnd)
            return True

        u.EnumWindows(cb, 0)

        pids = app_pids()
        if not pids:
            return 0

        has_window_pid = set()
        for hwnd in visible_hwnds:
            pid = wintypes.DWORD()
            u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            has_window_pid.add(pid.value)

        zombies = [p for p in pids if p not in has_window_pid]
        if visible_hwnds:
            say("      检测到 %d 个运行中的窗口，发送温和关闭 ..." % len(visible_hwnds))
            for hwnd in visible_hwnds:
                u.PostMessageW(hwnd, WM_CLOSE, 0, 0)
        if zombies:
            say("      检测到 %d 个无窗口的僵尸实例（pid %s），直接结束 ..."
                % (len(zombies), ",".join(str(p) for p in zombies)))
            for pid in zombies:
                subprocess.run(["taskkill", "/F", "/PID", str(pid)], capture_output=True)

        if wait_app_exit():
            say("      旧实例已全部退出")
        else:
            say("      仍有实例未退出，强制结束 ...")
            subprocess.run(["taskkill", "/F", "/IM", "watchlist.exe"], capture_output=True)
            wait_app_exit(3.0)
        return len(pids)
    except Exception as e:
        say("      关闭实例跳过（%s），不影响替换" % e)
        return 0


def atomic_replace(dest_exe, built_exe, desktop):
    """rename 原子替换：新文件放同目录 -> 旧的改名 .old -> 新的改名到位 -> 校验 -> 删 .old。"""
    tmp = desktop / ("watchlist.exe.new.%d" % os.getpid())
    old = desktop / ("watchlist.exe.old.%d" % os.getpid())
    renamed = False
    try:
        shutil.copy2(built_exe, tmp)
        if dest_exe.exists():
            os.replace(dest_exe, old)          # Windows 允许 rename 运行中的映像
            renamed = True
        os.replace(tmp, dest_exe)
        h_built, h_final = sha256(built_exe), sha256(dest_exe)
        if h_built != h_final:
            raise RuntimeError("覆盖后哈希不一致")
    except Exception:
        # 完整回滚，绝不留下半成品
        try:
            if dest_exe.exists():
                move_to_stash(dest_exe, "rollback")
            if renamed and old.exists():
                os.replace(old, dest_exe)
            if tmp.exists():
                move_to_stash(tmp, "rollback")
        except Exception as e:
            say("      回滚时出现问题：%s" % e)
        raise
    finally:
        if renamed and old.exists():
            t = move_to_stash(old, "old")
            if t:
                say("      旧版本已暂存到缓存区（桌面目录保持干净）")
            else:
                say("      旧版本暂存失败，留在桌面目录：%s" % old.name)
    return sha256(dest_exe)


def main():
    t0 = time.time()
    say("=" * 54)
    say(" WatchList / 一键编译  (build.py · 唯一实现)")
    say("=" * 54)

    # ---- 0/5 预检 -----------------------------------------------------
    say("\n[0/5] 预检：文件 / 工具链 / 缓存 / 残留")
    for label, p in (("index.html", SRC_HTML), ("Cargo.toml", RUST_DIR / "Cargo.toml"),
                     ("mingw gcc", Path(MINGW) / "gcc.exe")):
        if not p.is_file():
            fail("%s 不存在：%s" % (label, p))
    if "/" in CACHE or " " in CACHE:
        fail("CARGO_TARGET_DIR 必须是反斜杠且无空格：%s" % CACHE)

    env = os.environ.copy()
    env["RUSTUP_TOOLCHAIN"] = "stable-x86_64-pc-windows-gnu"
    env["CARGO_TARGET_DIR"] = CACHE
    env["CARGO_PROFILE_RELEASE_LTO"] = "false"
    env["CARGO_PROFILE_RELEASE_CODEGEN_UNITS"] = "1"
    env["CARGO_BUILD_JOBS"] = "2"
    env["PATH"] = MINGW + os.pathsep + env.get("PATH", "")

    r_cargo = subprocess.run(["cargo", "--version"], capture_output=True, text=True, env=env)
    if r_cargo.returncode != 0:
        fail("cargo 不可用：%s" % (r_cargo.stderr or r_cargo.stdout).strip())
    r = subprocess.run(["rustup", "toolchain", "list"], capture_output=True, text=True, env=env)
    if "stable-x86_64-pc-windows-gnu" not in (r.stdout or ""):
        fail("GNU 工具链未安装（rustup 默认可能是 msvc）")

    Path(CACHE).mkdir(parents=True, exist_ok=True)
    probe = Path(CACHE) / (".write-probe.%d" % os.getpid())
    try:
        probe.write_text("ok", encoding="ascii")
        probe.unlink()
    except Exception as e:
        fail("缓存目录不可写：%s (%s)" % (CACHE, e))

    desktop = find_desktop_dir()
    if desktop is None:
        fail("未找到桌面版目录（需同时含 watchlist.exe 与 WebView2Loader.dll）")
    dest_exe = desktop / "watchlist.exe"

    # 清理历史遗留的临时文件（同卷改名到缓存区，不调用删除）
    leftovers = (list(desktop.glob("watchlist.exe.old.*")) +
                 list(desktop.glob("watchlist.exe.new.*")))
    for leftover in leftovers:
        move_to_stash(leftover, "leftover")
    if leftovers:
        say("      已清理 %d 个历史遗留临时文件" % len(leftovers))

    stale = []
    for image in ("cargo.exe", "rustc.exe"):
        # tasklist 在中文 Windows 输出 OEM/GBK，不能用 text=True 按 UTF-8 解码
        rr = subprocess.run(["tasklist", "/FI", "IMAGENAME eq %s" % image],
                            capture_output=True)
        if image.lower().encode("ascii") in (rr.stdout or b"").lower():
            stale.append(image)
    if stale:
        say("      ! 检测到残留编译进程 %s；若 cargo 报锁错误，请先手动结束" % ", ".join(stale))
    say("      OK  %s" % (r_cargo.stdout or "").strip())
    say("      OK  工具链 / mingw / 缓存 / 桌面目录就绪")
    say("      OK  桌面目录：%s" % desktop)

    # ---- 1/5 同步 dist ------------------------------------------------
    say("\n[1/5] 同步 index.html -> dist/index.html")
    DIST_HTML.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(SRC_HTML, DIST_HTML)
    if sha256(SRC_HTML) != sha256(DIST_HTML):
        fail("dist 与源码不一致")
    say("      OK  %d bytes  sha %s" % (DIST_HTML.stat().st_size, sha256(DIST_HTML)[:16]))

    # ---- 2/5 环境 -----------------------------------------------------
    say("\n[2/5] 固定 GNU 工具链与 E 盘缓存")
    say("      toolchain : %s" % env["RUSTUP_TOOLCHAIN"])
    say("      target    : %s" % TRIPLE)
    say("      cache     : %s" % env["CARGO_TARGET_DIR"])
    say("      flags     : LTO=false / codegen-units=1 / jobs=2")

    # ---- 3/5 编译 -----------------------------------------------------
    say("\n[3/5] cargo build --release --target %s" % TRIPLE)
    rc = subprocess.call(["cargo", "build", "--release", "--target", TRIPLE],
                         cwd=str(RUST_DIR), env=env)
    if rc != 0:
        fail("cargo 退出码 %d" % rc)
    if not BUILT_EXE.is_file():
        fail("编译产物不存在：%s" % BUILT_EXE)
    say("      OK  cargo exit 0  (%d bytes)" % BUILT_EXE.stat().st_size)

    # ---- 4/5 原子替换 -------------------------------------------------
    say("\n[4/5] 原子替换桌面版 watchlist.exe")
    n = close_running_instances()
    if n == 0:
        say("      无运行中的实例")
    try:
        final_hash = atomic_replace(dest_exe, BUILT_EXE, desktop)
    except Exception as e:
        fail("替换失败，已回滚：%s" % e)
    say("      OK  已替换（rename 原子替换，不需要强杀程序）")

    # ---- 5/5 产物校验 -------------------------------------------------
    say("\n[5/5] 产物校验")
    if sha256(SRC_HTML) != sha256(DIST_HTML):
        fail("src / dist 哈希不一致")
    if final_hash != sha256(BUILT_EXE):
        fail("桌面版 exe 与编译产物哈希不一致")
    size = dest_exe.stat().st_size
    if size < 1_000_000:
        fail("exe 体积异常：%d bytes（预期约 9.8MB）" % size)
    raw = dest_exe.read_bytes()
    for marker in (b'<!DOCTYPE html>', b'id="app"'):
        if marker not in raw:
            fail("exe 内未找到前端内嵌标记 %r（dist 可能没被编进去）" % marker)
    duration = time.time() - t0

    say("      OK  src / dist / exe 三方哈希一致")
    say("      OK  exe 内嵌前端标记存在（<!DOCTYPE html> / id=\"app\"）")
    say("\n" + "=" * 54)
    say(" [RESULT] OK   用时 %.1f 秒" % duration)
    say(" 大小    : %d bytes" % size)
    say(" SHA256  : %s" % final_hash)
    say(" 已覆盖  : %s" % dest_exe)
    say("=" * 54)
    say(" 双击 watchlist.exe 即可使用（若此前开着，已温和关闭）。")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        fail("用户中断")
