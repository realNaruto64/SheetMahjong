#!/usr/bin/env python3
"""check.py - the one local command a worker runs while editing and before reporting.

  python -I -B scripts/check.py              # every step
  python -I -B scripts/check.py --only quality
  python -I -B scripts/check.py --list

Each step writes straight to this console, so its messages stay readable
(check_quality.py prints what to use instead on stderr). The parent registers
the same commands in the task_gate.py contract, which keeps only exit codes.
Exit codes: 0 every step passed, 1 a step failed, 2 configuration error.
Python 3.9+ standard library only.
"""

from __future__ import annotations

import argparse
import os
import shutil
import signal
import subprocess
import sys
import time

# ================================================================= config ===
# Owned by the parent. Placeholders: {python} this interpreter, {root} the
# project root, {scripts} this folder. Add the stack's type checker and tests
# in the order a worker should fix them, for example:
#   {"name": "types", "argv": ["npx", "tsc", "--noEmit"]},
#   {"name": "tests", "argv": ["{python}", "-m", "pytest", "-q"]},
#   {"name": "invariants", "argv": ["npx", "vitest", "run", "tests/invariants"]},
#   {"name": "unity-tests", "argv": ["<Unity.exe>", "-batchmode", "-projectPath", "{root}",
#                                     "-runTests", "-testPlatform", "EditMode"]},
STEPS = [
    {"name": "quality", "argv": ["{python}", "-I", "-B", "{scripts}/check_quality.py"]},
    {"name": "types", "argv": ["node", "{root}/node_modules/typescript/bin/tsc", "--noEmit"]},
    {"name": "tests", "argv": ["node", "{root}/node_modules/vitest/vitest.mjs", "run"]},
    {"name": "build", "argv": ["node", "{scripts}/build.mjs"]},
    {"name": "invariants", "argv": ["node", "--experimental-strip-types", "{scripts}/simulate.ts", "1000"]},
]
STEP_TIMEOUT_SECONDS = 900
# Each step's environment gets these merged in on top of os.environ.
ENV = {}

# ================================================================= runner ===

EXIT_PASS, EXIT_FAIL, EXIT_CONFIG = 0, 1, 2
SCRIPTS = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(SCRIPTS)


class ConfigError(Exception):
    """STEPS problem: exit 2. The parent fixes this file."""


def _utf8_stdio():
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="backslashreplace")


def steps_by_name():
    if not isinstance(STEPS, list) or not STEPS:
        raise ConfigError("STEPS に1つ以上の手順を書く")
    out = {}
    for n, step in enumerate(STEPS):
        if not isinstance(step, dict) or set(step) != {"name", "argv"}:
            raise ConfigError(f"STEPS[{n}] は name と argv だけを持つdict")
        name, argv = step["name"], step["argv"]
        if not isinstance(name, str) or not name.strip() or name in out:
            raise ConfigError(f"STEPS[{n}] の name が空か重複している")
        if not isinstance(argv, list) or not argv or not all(isinstance(a, str) and a for a in argv):
            raise ConfigError(f"STEPS[{n}] の argv は空でない文字列の配列")
        out[name] = argv
    return out


def merged_env():
    env = dict(os.environ)
    env.update(ENV)
    return env


def resolve(argv):
    values = {"{python}": sys.executable, "{root}": ROOT, "{scripts}": SCRIPTS}
    args = []
    for a in argv:
        for key, value in values.items():
            a = a.replace(key, value)
        args.append(a)
    exe = args[0]
    if not os.path.isabs(exe):
        found = shutil.which(exe, path=merged_env().get("PATH"))
        if found is None:
            return None, args
        args[0] = found
    return (args if os.path.isfile(args[0]) else None), args


def _kill_tree(proc):
    if os.name == "nt":
        taskkill = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "taskkill.exe")
        if os.path.isfile(taskkill):
            try:
                subprocess.run([taskkill, "/PID", str(proc.pid), "/T", "/F"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
            except (OSError, subprocess.TimeoutExpired):
                # 15秒以内に止まらなくても、この後の直接停止 proc.kill() で回収を続ける
                print("check: taskkill が失敗した。この後の直接停止で回収する", file=sys.stderr, flush=True)
    elif hasattr(os, "killpg"):
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            return
    if proc.poll() is None:
        proc.kill()


def run_step(name, argv):
    args, shown = resolve(argv)
    print(f"== check: {name}: {' '.join(shown)}", file=sys.stderr, flush=True)
    if args is None:
        print(f"== check: {name}: コマンドが見つからない: {shown[0]}。環境の問題として親へ報告する"
              "（別の方法で代用しない）", file=sys.stderr, flush=True)
        return "FAIL", "not-found", 0.0
    spawn_kwargs = {"start_new_session": True} if os.name != "nt" else {}
    t0 = time.monotonic()
    try:
        proc = subprocess.Popen(args, cwd=ROOT, stdin=subprocess.DEVNULL, env=merged_env(), **spawn_kwargs)
    except OSError as exc:
        return "FAIL", f"spawn-error:{type(exc).__name__}", 0.0
    try:
        code = proc.wait(timeout=STEP_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        _kill_tree(proc)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        code = "timeout"
    except KeyboardInterrupt:
        # start_new_session で切り離していると、端末の Ctrl+C はこのプロセスにだけ届く。
        # 手順の子孫も止めて回収してから、割り込みを呼び出し元へ送り返す。
        _kill_tree(proc)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        raise
    seconds = round(time.monotonic() - t0, 1)
    sys.stdout.flush()
    return ("PASS" if code == 0 else "FAIL"), code, seconds


def main(argv=None):
    _utf8_stdio()
    ap = argparse.ArgumentParser(prog="check", description=__doc__.splitlines()[0])
    ap.add_argument("--only", action="append", default=[], metavar="NAME", help="run only this step (repeatable)")
    ap.add_argument("--list", action="store_true", help="print the steps and exit")
    args = ap.parse_args(argv)
    try:
        steps = steps_by_name()
        unknown = [n for n in args.only if n not in steps]
        if unknown:
            raise ConfigError(f"未定義の手順: {', '.join(unknown)}（定義済み: {', '.join(steps)}）")
    except ConfigError as exc:
        print(f"check: 設定エラー: {exc}", file=sys.stderr)
        return EXIT_CONFIG
    if args.list:
        for name, step_argv in steps.items():
            print(f"{name}: {' '.join(step_argv)}")
        return EXIT_PASS
    selected = [n for n in steps if not args.only or n in args.only]
    results = [(name, *run_step(name, steps[name])) for name in selected]
    print("== check: 結果", file=sys.stderr)
    for name, status, code, seconds in results:
        print(f"  {name}: {status} (exit={code}, {seconds}s)", file=sys.stderr)
    failed = [r for r in results if r[1] != "PASS"]
    if failed:
        # 手順の数値の終了コード2は設定エラーとは限らない（pytestの収集エラー等も2を返す）。
        # not-found / spawn-error だけを環境エラーとして分類する。
        if all(r[2] == "not-found" or str(r[2]).startswith("spawn-error:") for r in failed):
            print("check: 設定・環境エラー（コードではなく Unity/環境設定を確認）", file=sys.stderr)
            return EXIT_CONFIG
        print("check: FAIL - 上の各手順の出力に従って直し、もう一度このコマンドを実行する", file=sys.stderr)
        return EXIT_FAIL
    print(f"check: PASS ({len(results)} steps)")
    return EXIT_PASS


if __name__ == "__main__":
    sys.exit(main())
