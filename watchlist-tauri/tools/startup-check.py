#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
WatchList 启动自检 · 防「exe 打不开」回归
=====================================================================
用法：python tools/startup-check.py [--keep]

背景：曾经出现过「双击 exe 毫无反应」——根因是上一个实例进程还在、
窗口却已消失（僵尸实例），而老的单实例逻辑只要发现互斥体被占就静默
退出，于是之后每次双击都被无声挡掉。

本脚本用真实 exe 跑三条回归：
  S1 正常启动          : 双击后必须在 15 秒内出现可见窗口
  S2 窗口被隐藏后再启动 : 第二个实例必须把隐藏窗口重新拉出来
  S3 僵尸接管           : 互斥体被占但窗口没了，新实例必须自己启动成功

跑完会打印 startup.log 尾部，失败时直接能看出卡在哪一步。
"""
import ctypes
import os
import subprocess
import sys
import time
from ctypes import wintypes
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parent.parent
DESKTOP = None
for d in sorted(ROOT.parent.iterdir()):
    if d.is_dir() and (d / "watchlist.exe").is_file() and (d / "WebView2Loader.dll").is_file():
        DESKTOP = d
        break
if DESKTOP is None:
    print("[FAIL] 未找到桌面版目录（需含 watchlist.exe 与 WebView2Loader.dll）")
    sys.exit(1)
EXE = DESKTOP / "watchlist.exe"
LOG = DESKTOP / "startup.log"

u = ctypes.windll.user32
k32 = ctypes.windll.kernel32

# 必须声明参数类型：64 位下窗口句柄是 8 字节，不声明会被按 c_int 截断，
# ShowWindow/GetWindowRect 之类就作用到了错误（甚至不存在）的窗口上，
# 表现为「隐藏没生效」「坐标读成 0」。
HWND, UINT, INT, BOOL = wintypes.HWND, wintypes.UINT, ctypes.c_int, wintypes.BOOL
for _fn, _args, _ret in [
    ("ShowWindow", [HWND, INT], BOOL),
    ("IsWindowVisible", [HWND], BOOL),
    ("IsWindow", [HWND], BOOL),
    ("IsZoomed", [HWND], BOOL),
    ("IsIconic", [HWND], BOOL),
    ("GetWindowRect", [HWND, ctypes.POINTER(wintypes.RECT)], BOOL),
    ("GetClientRect", [HWND, ctypes.POINTER(wintypes.RECT)], BOOL),
    ("ClientToScreen", [HWND, ctypes.POINTER(wintypes.POINT)], BOOL),
    ("GetClassNameW", [HWND, wintypes.LPWSTR, INT], INT),
    ("GetWindowTextW", [HWND, wintypes.LPWSTR, INT], INT),
    ("GetWindowTextLengthW", [HWND], INT),
    ("GetWindowThreadProcessId", [HWND, ctypes.POINTER(wintypes.DWORD)], wintypes.DWORD),
    ("PostMessageW", [HWND, UINT, wintypes.WPARAM, wintypes.LPARAM], BOOL),
    ("EnumWindows", [ctypes.c_void_p, wintypes.LPARAM], BOOL),
    ("SystemParametersInfoW", [UINT, UINT, ctypes.c_void_p, UINT], BOOL),
]:
    try:
        getattr(u, _fn).argtypes = _args
        getattr(u, _fn).restype = _ret
    except Exception:
        pass

k32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
k32.OpenProcess.restype = wintypes.HANDLE
k32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD,
                                           wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
k32.QueryFullProcessImageNameW.restype = wintypes.BOOL
k32.CloseHandle.argtypes = [wintypes.HANDLE]

SW_HIDE, SW_SHOW, SW_RESTORE, SW_MINIMIZE = 0, 5, 9, 6
WM_CLOSE = 0x0010
CB = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)

PASS, FAIL = [], []


def check(name, ok, detail=""):
    (PASS if ok else FAIL).append(name)
    print("  %s %s%s" % ("PASS" if ok else "FAIL", name, ("  — " + detail) if detail else ""))
    return ok


def exe_of(hwnd):
    pid = wintypes.DWORD()
    u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    if not pid.value:
        return None
    h = k32.OpenProcess(0x1000, False, pid.value)
    if not h:
        return None
    try:
        buf = ctypes.create_unicode_buffer(32768)
        size = wintypes.DWORD(32768)
        if not k32.QueryFullProcessImageNameW(h, 0, buf, ctypes.byref(size)):
            return None
        return buf.value.lower()
    finally:
        k32.CloseHandle(h)


def title_of(hwnd):
    n = u.GetWindowTextLengthW(hwnd)
    if n <= 0:
        return ""
    buf = ctypes.create_unicode_buffer(n + 1)
    u.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def class_of(hwnd):
    buf = ctypes.create_unicode_buffer(256)
    u.GetClassNameW(hwnd, buf, 256)
    return buf.value


def app_windows():
    """所有属于 watchlist.exe 的顶层窗口（含隐藏）"""
    hits = []

    def cb(hwnd, _):
        p = exe_of(hwnd)
        if p and p.endswith("watchlist.exe"):
            hits.append(hwnd)
        return True

    u.EnumWindows(CB(cb), 0)
    return hits


def main_windows():
    """只看真正承载界面的主窗口。

    同一个进程里还有几个「看起来像窗口」的东西：
      Tao Thread Event Target(6x6)、MSCTFIME UI、Default IME(IME 输入法)
    它们同样可见、部分还有标题，但都不是用户看到的那扇窗。
    唯一可靠的判据是窗口类名 Tauri 创建时用的 "Tauri Window"。
    """
    return [h for h in app_windows() if class_of(h) == "Tauri Window"]


def visible_windows():
    return [h for h in main_windows() if u.IsWindowVisible(h)]


def work_area():
    r = wintypes.RECT()
    u.SystemParametersInfoW(0x0030, 0, ctypes.byref(r), 0)
    return r


def client_on_screen(hwnd):
    """界面真正显示的区域（客户区换算到屏幕坐标）。

    注意不能用 GetWindowRect 判断：无边框窗口最大化时外框会被 DWM 撑到
    (-8,-8)-(1928,1040)，多出来的 8px 是阴影补偿，用户根本看不见。
    """
    cr = wintypes.RECT()
    u.GetClientRect(hwnd, ctypes.byref(cr))
    pt = wintypes.POINT(0, 0)
    u.ClientToScreen(hwnd, ctypes.byref(pt))
    return pt.x, pt.y, pt.x + cr.right, pt.y + cr.bottom


def proc_count():
    rr = subprocess.run(["tasklist", "/FI", "IMAGENAME eq watchlist.exe"], capture_output=True)
    return (rr.stdout or b"").lower().count(b"watchlist.exe")


def launch():
    return subprocess.Popen([str(EXE)], cwd=str(DESKTOP),
                            creationflags=0x00000008)  # DETACHED_PROCESS


def wait_visible(timeout):
    t0 = time.time()
    while time.time() - t0 < timeout:
        w = visible_windows()
        if w:
            return time.time() - t0, w[0]
        time.sleep(0.2)
    return None, None


def close_all():
    for h in main_windows():
        u.PostMessageW(h, WM_CLOSE, 0, 0)
    for _ in range(40):
        if proc_count() == 0:
            return True
        time.sleep(0.25)
    subprocess.run(["taskkill", "/F", "/IM", "watchlist.exe"], capture_output=True)
    time.sleep(0.5)
    return proc_count() == 0


def log_tail(n=14):
    if not LOG.exists():
        return "  (无 startup.log)"
    lines = LOG.read_text(encoding="utf-8", errors="replace").strip().splitlines()
    return "\n".join("  " + x for x in lines[-n:])


def main():
    print("=" * 58)
    print(" WatchList 启动自检")
    print(" exe : %s" % EXE)
    print("=" * 58)

    # 起始状态清理，保证从「没有任何实例」开跑
    if proc_count():
        print("\n[准备] 清理已存在的实例 ...")
        close_all()

    # ---- S1 正常启动 ----
    print("\n[S1] 正常启动：双击后应出现可见窗口")
    p1 = launch()
    dt, hwnd = wait_visible(15)
    check("S1 启动后窗口可见", hwnd is not None, "耗时 %.1fs" % dt if dt else "15 秒内没有可见窗口")
    check("S1 进程存活", p1.poll() is None, "exit=%s" % p1.poll())

    if hwnd:
        wa = work_area()
        cl, ct, cr_, cb_ = client_on_screen(hwnd)
        inside = (cl >= wa.left - 1 and ct >= wa.top - 1
                  and cr_ <= wa.right + 1 and cb_ <= wa.bottom + 1)
        check("S1 界面完整落在屏幕内", inside,
              "客户区 %d,%d -> %d,%d / 工作区 %d,%d -> %d,%d"
              % (cl, ct, cr_, cb_, wa.left, wa.top, wa.right, wa.bottom))
        fill_w = (cr_ - cl) / max(1, wa.right - wa.left)
        fill_h = (cb_ - ct) / max(1, wa.bottom - wa.top)
        check("S1 界面铺满屏幕（≥98%）", fill_w >= 0.98 and fill_h >= 0.98,
              "覆盖 %.0f%% x %.0f%%" % (fill_w * 100, fill_h * 100))

        # 等前端初始化与启动兜底都跑完，再做后续故障模拟，
        # 否则会撞上「前端刚开始调用显示」的时序，测出假阳性
        time.sleep(2.5)

        # ---- S4 最小化：用户按了最小化，巡检不许把窗口弹回来 ----
        print("\n[S4] 最小化后不得被自动弹回（用户操作必须被尊重）")
        wins = visible_windows()
        if wins:
            u.ShowWindow(wins[0], SW_MINIMIZE)
            time.sleep(0.6)
            minimized = bool(u.IsIconic(wins[0]))
            check("S4 窗口已最小化", minimized, "IsIconic=%s" % u.IsIconic(wins[0]))
            time.sleep(5.0)
            check("S4 5 秒内没有被自动恢复", bool(u.IsIconic(wins[0])),
                  "IsIconic=%s" % u.IsIconic(wins[0]))
            u.ShowWindow(wins[0], SW_RESTORE)
            time.sleep(0.6)

    if hwnd:
        # ---- S2 窗口被隐藏后再启动 ----
        print("\n[S2] 窗口被隐藏后再启动：第二个实例应把窗口拉回来")
        u.ShowWindow(hwnd, SW_HIDE)
        time.sleep(0.8)
        check("S2 窗口已隐藏（故障模拟生效）", len(visible_windows()) == 0,
              "仍有 %d 个可见窗口" % len(visible_windows()))
        p2 = launch()
        dt2, hwnd2 = wait_visible(12)
        check("S2 隐藏窗口被重新显示", hwnd2 is not None,
              "耗时 %.1fs" % dt2 if dt2 else "12 秒内没有恢复可见")
        time.sleep(1.5)
        check("S2 第二实例已自行退出（单实例生效）", p2.poll() is not None,
              "第二实例仍在运行")
        check("S2 只剩一个进程", proc_count() == 1, "当前 %d 个" % proc_count())
        try:
            p2.kill()
        except Exception:
            pass

        # ---- S3 僵尸接管：窗口隐藏 + 进程仍在 ----
        print("\n[S3] 僵尸接管：有进程但窗口不可见时，新实例必须能自己打开")
        wins = visible_windows()
        if wins:
            u.ShowWindow(wins[0], SW_HIDE)
        time.sleep(0.8)
        check("S3 制造僵尸态（进程在、窗口不可见）",
              proc_count() >= 1 and len(visible_windows()) == 0,
              "进程 %d / 可见窗口 %d" % (proc_count(), len(visible_windows())))
        p3 = launch()
        dt3, hwnd3 = wait_visible(15)
        check("S3 新实例成功打开窗口", hwnd3 is not None,
              "耗时 %.1fs" % dt3 if dt3 else "15 秒内仍打不开")
        check("S3 没有堆积多个窗口", len(visible_windows()) <= 1,
              "可见窗口 %d 个" % len(visible_windows()))
        try:
            p3.kill()
        except Exception:
            pass

    print("\nstartup.log 尾部：")
    print(log_tail())

    if "--keep" not in sys.argv:
        close_all()

    print("\n" + "=" * 58)
    print(" 通过 %d 项，失败 %d 项" % (len(PASS), len(FAIL)))
    if FAIL:
        print(" 失败项：" + "、".join(FAIL))
    print("=" * 58)
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
