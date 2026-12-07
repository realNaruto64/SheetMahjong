#!/usr/bin/env python3
"""drive.py - start the app, operate it, and keep the evidence.

Workers reuse this driver instead of writing one-off verification scripts.

  python -I -B scripts/drive.py list
  python -I -B scripts/drive.py run SCENARIO [SCENARIO ...]
  python -I -B scripts/drive.py run --all

Scenarios live in verify/scenarios.json. Each run writes
.verify/runs/<UTC time>-<scenario>/ under the project root:
  log.txt       the app's stdout and stderr
  summary.json  status, steps, error lines found in the log, artifact paths
  report.md     state chart (Mermaid) of the run, step table, errors, artifacts
  shots/        screenshots taken by "screenshot" steps
Exit codes: 0 every scenario passed, 1 a scenario failed, 2 configuration error.
Python 3.9+ standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

# ================================================================= config ===
# Owned by the parent. Set APP for the stack and fill the adapters below.
# Placeholders in argv: {python} this interpreter, {root} the project root,
# {out} this run's artifact folder.
#   web dev server   ["npm", "run", "dev", "--", "--port", "5173", "--strictPort"]
#   Python service   ["{python}", "-u", "-m", "app"]
#   Unity batchmode  ["<Unity.exe>", "-batchmode", "-projectPath", "{root}",
#                     "-executeMethod", "Verify.Run", "-logFile", "-"]
#   Godot headless   ["godot", "--headless", "--path", "{root}"]
APP = {
    "argv": None,          # list of strings; None until the parent sets it
    "env": {},             # extra environment variables for the app
    "encoding": "utf-8",   # encoding of the app's console output
}
SCENARIO_FILE = "verify/scenarios.json"
ERROR_PATTERNS = [
    r"Traceback \(most recent call last\)",
    r"\bUnhandled\b",
    r"\bFATAL\b",
    r"^\s*\[?ERROR\]?\b",
    r"\b[A-Z]\w*(?:Exception|Error):",
]
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
# Scenario names starting with this prefix run only with --player ("" disables the gate).
PLAYER_PREFIX = ""
PLAYER_REFUSED = "このシナリオは --player を付けた実行（ユーザーがexe実行を指示したリクエスト）でのみ実行する"


class NotConfigured(Exception):
    """An adapter the scenario needs has not been written for this project."""


def capture_screenshot(run, path):
    """Save a PNG of the running app to path.

    Web: open the page with CDP or Playwright and call page.screenshot(path=path).
    Unity: call ScreenCapture.CaptureScreenshot from the -executeMethod entry.
    Simulator or emulator: use the environment's device tool.
    """
    raise NotConfigured("capture_screenshot がこのプロジェクト用に書かれていない（親が設定する）")


def before_start(run):
    """start の直前に呼ばれる。この環境で実行が無意味なら AssertionError を挙げる。"""
    return None


# Named operations for {"do": "act", "name": ..., "args": {...}} steps.
# Each function receives (run, **args) and returns a short detail string or
# raises AssertionError with what was observed, for example:
#   def click(run, selector): ...   ACTIONS = {"click": click}
ACTIONS = {}

# ================================================================= runner ===

EXIT_PASS, EXIT_FAIL, EXIT_CONFIG = 0, 1, 2
SCRIPTS = os.path.dirname(os.path.abspath(__file__))
NAME_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]*")
STEP_KEYS = {  # do: (required, optional)
    "start": (set(), {"args"}),
    "wait_log": ({"pattern"}, {"timeout"}),
    "send": ({"text"}, set()),
    "run": ({"argv"}, {"expect_exit", "contains", "timeout"}),
    "http": ({"url"}, {"expect_status", "contains", "timeout"}),
    "wait_http": ({"url"}, {"expect_status", "timeout"}),
    "screenshot": ({"name"}, set()),
    "act": ({"name"}, {"args"}),
    "stop": (set(), {"timeout"}),
}
NEEDS_APP = {"start", "wait_log", "send"}


class ConfigError(Exception):
    """Scenario or APP problem: exit 2."""


def _utf8_stdio():
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="backslashreplace")


def _fill(argv, root):
    out = []
    for a in argv:
        out.append(a.replace("{python}", sys.executable).replace("{root}", root))
    return out


def _argv(argv, root, path=None):
    """Fill placeholders and resolve the program (npm -> npm.cmd on Windows)."""
    args = _fill(argv, root)
    exe = args[0]
    if not os.path.isabs(exe) and ("/" in exe or "\\" in exe):
        exe = os.path.join(root, exe)
    found = exe if os.path.isabs(exe) and os.path.isfile(exe) else shutil.which(exe, path=path)
    if found is None:
        raise AssertionError(f"コマンドが見つからない: {args[0]}。環境の問題として親へ報告する（別の方法で代用しない）")
    return [found] + args[1:]


def _spawn_options():
    return {"start_new_session": True} if os.name != "nt" else {}


def _local_url(url):
    parsed = urllib.parse.urlsplit(str(url))
    return parsed.scheme in ("http", "https") and parsed.hostname in LOCAL_HOSTS


def _number(step, key, default, where):
    value = step.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        raise ConfigError(f"{where}: {key} は正の数")
    return float(value)


def load_scenarios(root):
    path = os.path.join(root, SCENARIO_FILE)
    try:
        with open(path, encoding="utf-8-sig") as fh:
            data = json.load(fh)
    except FileNotFoundError:
        raise ConfigError(f"{SCENARIO_FILE} がない") from None
    except (OSError, ValueError) as exc:
        raise ConfigError(f"{SCENARIO_FILE} を読めない: {exc}") from None
    if not isinstance(data, dict) or data.get("schemaVersion") != 1 or set(data) != {"schemaVersion", "scenarios"}:
        raise ConfigError(f"{SCENARIO_FILE}: schemaVersion 1 と scenarios だけを持つ")
    scenarios = data["scenarios"]
    if not isinstance(scenarios, dict) or not scenarios:
        raise ConfigError(f"{SCENARIO_FILE}: scenarios が空")
    for name, sc in scenarios.items():
        where = f"scenario '{name}'"
        if not NAME_RE.fullmatch(name):
            raise ConfigError(f"{where}: 名前は英数字・_・- だけ")
        if not isinstance(sc, dict) or set(sc) - {"description", "steps"} or "steps" not in sc:
            raise ConfigError(f"{where}: description と steps だけを持つ")
        if not isinstance(sc["steps"], list) or not sc["steps"]:
            raise ConfigError(f"{where}: steps が空")
        for n, step in enumerate(sc["steps"]):
            w = f"{where} step {n + 1}"
            if not isinstance(step, dict) or step.get("do") not in STEP_KEYS:
                raise ConfigError(f"{w}: do は {sorted(STEP_KEYS)} のどれか")
            required, optional = STEP_KEYS[step["do"]]
            keys = set(step) - {"do", "state"}
            if required - keys or keys - required - optional:
                raise ConfigError(f"{w}: 必須 {sorted(required)} / 任意 {sorted(optional)}")
            if "state" in step and (not isinstance(step["state"], str) or not step["state"].strip()):
                raise ConfigError(f"{w}: state は空でない文字列")
            if step["do"] in NEEDS_APP and not APP.get("argv"):
                raise ConfigError(f"{w}: APP['argv'] が未設定（親が drive.py に書く）")
            if step["do"] in ("http", "wait_http") and not _local_url(step["url"]):
                raise ConfigError(f"{w}: 接続先は http(s):// の {sorted(LOCAL_HOSTS)} だけ")
            if step["do"] == "wait_log":
                try:
                    re.compile(step["pattern"])
                except (re.error, TypeError) as exc:
                    raise ConfigError(f"{w}: pattern を解釈できない: {exc}") from None
            if step["do"] == "run" and (not isinstance(step["argv"], list) or not step["argv"]
                                        or not all(isinstance(a, str) and a and "\x00" not in a for a in step["argv"])):
                raise ConfigError(f"{w}: argv はNULを含まない空でない文字列の配列")
            if step["do"] == "start" and "args" in step and (
                    not isinstance(step["args"], list)
                    or not all(isinstance(a, str) and a and "\x00" not in a for a in step["args"])):
                raise ConfigError(f"{w}: start の args はNULを含まない空でない文字列の配列")
            if step["do"] == "act" and step["name"] not in ACTIONS:
                raise ConfigError(f"{w}: ACTIONS に '{step['name']}' がない（親が drive.py に書く）")
            if step["do"] == "screenshot" and not NAME_RE.fullmatch(str(step["name"])):
                raise ConfigError(f"{w}: name は英数字・_・- だけ")
            for key in ("expect_exit", "expect_status"):
                if key in step and (isinstance(step[key], bool) or not isinstance(step[key], int)):
                    raise ConfigError(f"{w}: {key} は整数")
            for key in ("contains", "text"):
                if key in step and not isinstance(step[key], str):
                    raise ConfigError(f"{w}: {key} は文字列")
            if step["do"] == "act" and "args" in step and not isinstance(step["args"], dict):
                raise ConfigError(f"{w}: args はdict")
            if "timeout" in step:
                _number(step, "timeout", 30, w)
    return scenarios


class Run:
    """One scenario run: the app process, its log, and the artifact folder."""

    def __init__(self, root, name, outdir):
        self.root, self.name, self.outdir = root, name, outdir
        self.proc, self.reader, self.cursor = None, None, 0
        self.lines, self.eof = [], False
        self.cond = threading.Condition()
        self.log = open(os.path.join(outdir, "log.txt"), "w", encoding="utf-8", newline="\n")
        self.artifacts = ["log.txt"]
        self.exit_code = None
        self.notes = []
        self.env, self.serial = {}, None
        self.started_wall = time.time()  # files the app writes after this belong to this run

    def artifact(self, rel):
        """Path for an artifact; it is listed in the summary only if the file exists at the end."""
        self.artifacts.append(rel)
        path = os.path.join(self.outdir, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        return path

    def _read(self, stream):
        encoding = APP.get("encoding") or "utf-8"
        for raw in iter(stream.readline, b""):
            text = raw.decode(encoding, "replace").rstrip("\r\n")
            with self.cond:
                self.lines.append(text)
                if not self.log.closed:
                    self.log.write(text + "\n")
                    self.log.flush()
                self.cond.notify_all()
        with self.cond:
            self.eof = True
            self.cond.notify_all()

    def start(self, extra_args=()):
        if self.proc is not None:
            raise AssertionError("アプリは起動済み")
        before_start(self)
        argv = (_argv([a.replace("{out}", self.outdir) for a in APP["argv"]], self.root)
                + _fill(list(extra_args), self.root))
        env = dict(os.environ)
        env.update({str(k): str(v) for k, v in (APP.get("env") or {}).items()})
        with self.cond:
            self.eof = False
            self.cursor = len(self.lines)
        self.exit_code = None
        self.proc = subprocess.Popen(argv, cwd=self.root, env=env, stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **_spawn_options())
        self.reader = threading.Thread(target=self._read, args=(self.proc.stdout,), daemon=True)
        self.reader.start()
        return f"pid {self.proc.pid}"

    def wait_log(self, pattern, timeout):
        rx, deadline = re.compile(pattern), time.monotonic() + timeout
        with self.cond:
            while True:
                for k in range(self.cursor, len(self.lines)):
                    if rx.search(self.lines[k]):
                        self.cursor = k + 1
                        return f"log line {k + 1}"
                self.cursor = len(self.lines)
                if self.eof:
                    raise AssertionError(f"'{pattern}' が出る前にアプリが終了した")
                left = deadline - time.monotonic()
                if left <= 0:
                    raise AssertionError(f"{timeout:g}秒以内に '{pattern}' がログに出なかった")
                self.cond.wait(left)

    def send(self, text):
        if self.proc is None or self.proc.poll() is not None:
            raise AssertionError("アプリが動いていない")
        self.proc.stdin.write((text + "\n").encode(APP.get("encoding") or "utf-8"))
        self.proc.stdin.flush()
        return f"sent {len(text)} chars"

    def stop(self, timeout):
        if self.proc is None:
            return "not started"
        proc, self.proc = self.proc, None
        early = proc.poll()
        if early is None:
            _kill_tree(proc)
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            try:
                proc.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                raise AssertionError(f"pid {proc.pid} を停止できなかった") from None
        try:
            proc.stdin.close()
        except OSError as exc:
            self.notes.append(f"stdinを閉じるときに {type(exc).__name__}")
        if self.reader is not None:
            self.reader.join(timeout)
            if self.reader.is_alive():
                self.notes.append("ログの読取りが終わらない（子孫プロセスが出力を持ち続けている可能性）")
        self.exit_code = proc.returncode
        if early is not None and early != 0:
            raise AssertionError(f"停止の前にアプリが終了コード {early} で終了していた")
        return "stopped" if early is None else f"already exited with {early}"

    def close(self):
        try:
            if self.proc is not None:
                self.stop(5)
        finally:
            with self.cond:
                self.log.close()


def _kill_tree(proc):
    if os.name == "nt":
        taskkill = os.path.join(os.environ.get("SystemRoot", r"C:\Windows"), "System32", "taskkill.exe")
        if os.path.isfile(taskkill):
            try:
                subprocess.run([taskkill, "/PID", str(proc.pid), "/T", "/F"],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15)
            except (OSError, subprocess.TimeoutExpired):
                # 15秒以内に止まらなくても、この後の直接停止 proc.kill() で回収を続ける
                print("drive: taskkill が失敗した。この後の直接停止で回収する", file=sys.stderr, flush=True)
    elif hasattr(os, "killpg"):
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            return
    if proc.poll() is None:
        proc.kill()


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Report 3xx as the status instead of following it (it may leave localhost)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _http_get(url, timeout):
    if not _local_url(url):
        raise AssertionError(f"localhost以外には接続しない: {url}")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
    try:
        with opener.open(urllib.request.Request(url, method="GET"), timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read()


def _step(run, step, index):
    do = step["do"]
    timeout = float(step.get("timeout", 30))
    if do == "start":
        return run.start(step.get("args", ()))
    if do == "wait_log":
        return run.wait_log(step["pattern"], timeout)
    if do == "send":
        return run.send(step["text"])
    if do == "stop":
        return run.stop(float(step.get("timeout", 5)))
    if do == "run":
        path = run.artifact(f"cmd-{index}.txt")
        limit = float(step.get("timeout", 120))
        env = dict(os.environ)
        env.update({str(k): str(v) for k, v in (APP.get("env") or {}).items()})
        env.update(run.env)
        proc = subprocess.Popen(_argv(step["argv"], run.root, env.get("PATH")), cwd=run.root, stdin=subprocess.DEVNULL, env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, **_spawn_options())
        timed_out = False
        try:
            out, _ = proc.communicate(timeout=limit)
        except subprocess.TimeoutExpired:
            timed_out = True
            _kill_tree(proc)
            try:
                out, _ = proc.communicate(timeout=5)
            except subprocess.TimeoutExpired:
                out = b""
                run.notes.append(f"step {index}: 子孫プロセスが出力を持ち続けたため出力を読み切れなかった")
        text = (out or b"").decode(APP.get("encoding") or "utf-8", "replace")
        with open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)
        if timed_out:
            raise AssertionError(f"{limit:g}秒以内に終わらなかった。出力は cmd-{index}.txt")
        expected = step.get("expect_exit", 0)
        if proc.returncode != expected:
            raise AssertionError(f"終了コード {proc.returncode}（期待 {expected}）。出力は cmd-{index}.txt")
        if "contains" in step and step["contains"] not in text:
            raise AssertionError(f"出力に '{step['contains']}' がない。出力は cmd-{index}.txt")
        return f"exit {proc.returncode}"
    if do in ("http", "wait_http"):
        expected = step.get("expect_status", 200)
        deadline, last = time.monotonic() + timeout, "no response"
        while True:
            try:
                status, body = _http_get(step["url"], min(timeout, 10.0))
            except (urllib.error.URLError, OSError) as exc:
                status, body, last = None, b"", f"{type(exc).__name__}: {exc}"
            if status == expected or do == "http" or time.monotonic() >= deadline:
                break
            threading.Event().wait(0.25)
        if status != expected:
            raise AssertionError(f"HTTP {status if status is not None else last}（期待 {expected}）")
        if do == "http":
            path = run.artifact(f"http-{index}.txt")
            with open(path, "wb") as fh:
                fh.write(body)
            if "contains" in step and step["contains"].encode("utf-8") not in body:
                raise AssertionError(f"応答に '{step['contains']}' がない。本文は http-{index}.txt")
        return f"HTTP {status}"
    if do == "screenshot":
        path = run.artifact(f"shots/{step['name']}.png")
        capture_screenshot(run, path)
        if not os.path.isfile(path):
            raise AssertionError("スクリーンショットのファイルができていない")
        return f"shots/{step['name']}.png"
    if do == "act":
        detail = ACTIONS[step["name"]](run, **(step.get("args") or {}))
        return str(detail or "done")
    raise ConfigError(f"未知の操作 {do}")


def _label(step):
    do = step["do"]
    arg = {"start": " ".join(step.get("args", ())) or None,
           "wait_log": step.get("pattern"), "send": step.get("text"), "http": step.get("url"),
           "wait_http": step.get("url"), "screenshot": step.get("name"), "act": step.get("name"),
           "run": os.path.basename(step["argv"][0]) if step.get("argv") else None}.get(do)
    text = f"{do} {arg}" if arg else do
    for old, new in (('"', "'"), (":", "："), ("\n", " "), ("{", ""), ("}", ""), (";", ",")):
        text = text.replace(old, new)
    return text[:60]


def state_chart(steps, results):
    out, ids, prev, pending = ["stateDiagram-v2"], {}, "[*]", []

    def sid(label):
        if label not in ids:
            ids[label] = f"s{len(ids) + 1}"
            out.append(f'    state "{label}" as {ids[label]}')
        return ids[label]

    for step, res in zip(steps, results):
        pending.append(_label(step))
        if res["status"] != "PASS":
            target = sid(f"失敗（{step['do']}）")
            out.append(f"    {prev} --> {target}: {' / '.join(pending)}")
            return "\n".join(out)
        if step.get("state"):
            target = sid(step["state"].replace('"', "'"))
            out.append(f"    {prev} --> {target}: {' / '.join(pending)}")
            prev, pending = target, []
    out.append(f"    {prev} --> [*]" + (f": {' / '.join(pending)}" if pending else ""))
    return "\n".join(out)


def _out_dir(root, name):
    base = os.path.join(root, ".verify", "runs")
    os.makedirs(base, exist_ok=True)
    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    for n in range(1, 1000):
        path = os.path.join(base, f"{stamp}-{name}" + (f"-{n}" if n > 1 else ""))
        try:
            os.mkdir(path)
            return path
        except FileExistsError:
            continue
    raise ConfigError("出力フォルダを作れない")


def run_scenario(root, name, scenario):
    outdir = _out_dir(root, name)
    run, results, t0 = Run(root, name, outdir), [], time.monotonic()
    started = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    try:
        for index, step in enumerate(scenario["steps"], 1):
            s0 = time.monotonic()
            try:
                detail, status = _step(run, step, index), "PASS"
            except (AssertionError, NotConfigured, subprocess.TimeoutExpired, OSError) as exc:
                detail, status = f"{type(exc).__name__}: {exc}", "FAIL"
            results.append({"index": index, "do": step["do"], "state": step.get("state"),
                            "status": status, "seconds": round(time.monotonic() - s0, 3), "detail": detail})
            if status != "PASS":
                break
    finally:
        try:
            run.close()
        except (AssertionError, subprocess.TimeoutExpired, OSError) as exc:
            results.append({"index": len(results) + 1, "do": "stop", "state": None, "status": "FAIL",
                            "seconds": 0.0, "detail": f"{type(exc).__name__}: {exc}"})
    errors = []
    patterns = [re.compile(p) for p in ERROR_PATTERNS]
    with run.cond:
        lines_seen = list(run.lines)
    for n, line in enumerate(lines_seen, 1):
        if any(p.search(line) for p in patterns):
            errors.append({"line": n, "text": line[:200]})
    ok = len(results) == len(scenario["steps"]) and all(r["status"] == "PASS" for r in results) and not errors
    artifacts = [a for a in dict.fromkeys(run.artifacts) if os.path.isfile(os.path.join(outdir, a))]
    summary = {"kind": "drive.run", "schemaVersion": 1, "scenario": name,
               "description": scenario.get("description", ""), "status": "PASS" if ok else "FAIL",
               "startedAt": started, "seconds": round(time.monotonic() - t0, 3), "steps": results,
               "errors": errors[:50], "appExitCode": run.exit_code, "notes": run.notes,
               "artifacts": artifacts + ["summary.json", "report.md"],
               "folder": os.path.relpath(outdir, root).replace(os.sep, "/")}
    with open(os.path.join(outdir, "summary.json"), "w", encoding="utf-8", newline="\n") as fh:
        json.dump(summary, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    lines = [f"# {name}: {summary['status']}", "", summary["description"], "", "```mermaid",
             state_chart(scenario["steps"], results), "```", "",
             "| # | 操作 | 状態 | 結果 | 秒 | 詳細 |", "| --- | --- | --- | --- | --- | --- |"]
    for r in results:
        detail = str(r["detail"]).replace("|", "\\|").replace("\n", " ")
        lines.append(f"| {r['index']} | {r['do']} | {r['state'] or ''} | {r['status']} | {r['seconds']} | {detail} |")
    lines += ["", "## ログ中のエラー", ""]
    lines += [f"- log.txt:{e['line']} {e['text']}" for e in errors[:50]] or ["- なし"]
    if run.notes:
        lines += ["", "## 注意", ""] + [f"- {note}" for note in run.notes]
    lines += ["", "## 証拠", ""] + [f"- {a}" for a in summary["artifacts"]]
    with open(os.path.join(outdir, "report.md"), "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")
    return summary


def main(argv=None):
    _utf8_stdio()
    ap = argparse.ArgumentParser(prog="drive", description=__doc__.splitlines()[0])
    ap.add_argument("--root", default=os.path.dirname(SCRIPTS))
    if PLAYER_PREFIX:
        ap.add_argument("--player", action="store_true",
                        help=f"allow {PLAYER_PREFIX}* scenarios (the user asked for the Windows exe in this request)")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list")
    run_p = sub.add_parser("run")
    run_p.add_argument("names", nargs="*")
    run_p.add_argument("--all", action="store_true",
                       help=("every scenario" if not PLAYER_PREFIX else
                             f"every scenario ({PLAYER_PREFIX}* only with --player)"))
    args = ap.parse_args(argv)
    player = bool(PLAYER_PREFIX) and getattr(args, "player", False)
    root = os.path.abspath(args.root)
    try:
        scenarios = load_scenarios(root)
        if args.cmd == "list":
            for name, sc in scenarios.items():
                print(f"{name}: {sc.get('description', '')}")
            return EXIT_PASS
        if args.all:
            names = [n for n in scenarios if player or not (PLAYER_PREFIX and n.startswith(PLAYER_PREFIX))]
        else:
            names = args.names
        if not names or [n for n in names if n not in scenarios]:
            raise ConfigError(f"シナリオ名を指定する（定義済み: {', '.join(scenarios)}）")
        refused = [n for n in names if PLAYER_PREFIX and n.startswith(PLAYER_PREFIX) and not player]
        if refused:
            raise ConfigError(f"{', '.join(refused)}: {PLAYER_REFUSED}")
        failed = 0
        for name in names:
            summary = run_scenario(root, name, scenarios[name])
            report = f"{summary['folder']}/report.md"
            print(f"drive: {name}: {summary['status']} ({len(summary['steps'])} steps, {summary['seconds']}s) -> {report}")
            if summary["status"] != "PASS":
                failed += 1
                for r in summary["steps"]:
                    if r["status"] != "PASS":
                        print(f"  step {r['index']} {r['do']}: {r['detail']}", file=sys.stderr)
                for e in summary["errors"][:5]:
                    print(f"  log.txt:{e['line']}: {e['text']}", file=sys.stderr)
        return EXIT_FAIL if failed else EXIT_PASS
    except ConfigError as exc:
        print(f"drive: 設定エラー: {exc}", file=sys.stderr)
        return EXIT_CONFIG


if __name__ == "__main__":
    sys.exit(main())
