#!/usr/bin/env python3
"""check_quality.py - project linter whose messages say how to fix the code.

One file, two callers:
  * the worker runs it while editing and reads stderr: what is forbidden,
    what to use instead, and which root cause to fix;
  * the parent lists the same file in the task_gate.py contract "checks"
    (task_gate keeps only the exit code).

  python -I -B scripts/check_quality.py [--root DIR] [--max-per-rule N]
  python -I -B scripts/check_quality.py --list-rules
  python -I -B scripts/check_quality.py --self-test

Exit codes: 0 PASS, 1 violations, 2 configuration error (the parent fixes this file).
Python 3.9+ standard library only.
"""

from __future__ import annotations

import argparse
import fnmatch
import functools
import os
import posixpath
import re
import stat
import sys
from collections import namedtuple

# ================================================================= config ===
# The parent owns everything in this section. Workers never edit this file
# (task_gate reports it as out of scope). Exceptions go into a rule's
# "allow_in" or into KNOWN_VIOLATIONS; there are no inline suppressions.
#
# Every rule needs three messages and two examples:
#   forbidden   what is not allowed (one line)
#   instead     which API / directory / structure to use
#   root_cause  which cause to fix instead of patching the symptom
#   bad / good  {path: text} mini repositories; the bad one must be reported,
#               the good one must not. Each run checks them first.
# Kinds: "pattern" (regex), "path" (where a file may live), "import"
# (forbidden dependencies; a module also covers its submodules), "feature-map"
# (identifiers listed in FEATURE_MAP.md must exist in the code).
# Pattern scopes: "code" (default; string bodies and comments blanked, quotes
# kept), "code+strings", "comment" (comments, Python docstrings, all of .md),
# "any" (raw text).
# Globs use task_gate syntax: "*" stays in one segment, a whole "**" segment
# spans directories.

# Directory names that are never scanned, at any depth.
SKIP_DIRS = {
    ".git", ".hg", ".svn", ".venv", "venv", "node_modules", "__pycache__",
    ".verify", "dist", "build", "coverage", ".next", ".nuxt", ".idea", ".vs",
    ".vscode", "Library", "Temp", "Logs", "obj", "UserSettings",
}
# Paths never scanned. This file itself is always skipped.
EXCLUDE = ["scripts/quality_samples/**", "scripts/check.py", "scripts/drive.py",
           ".clasp*.json", ".clasprc*", ".env*", "GEMINI.md",
           ".agents/skills/**", ".claude/skills/**"]  # installed tool skills, not project code
# Text files larger than this or not decodable stop the run (exit 2).
MAX_FILE_BYTES = 2_000_000
ENCODINGS = ("utf-8-sig",)
# Where absolute Python imports live, and JS/TS path aliases (tsconfig "paths").
IMPORT_ROOTS = ["", "src"]
IMPORT_ALIASES = {"@/": "src/"}

CODE_FILES = ["**/*.py", "**/*.js", "**/*.jsx", "**/*.ts", "**/*.tsx", "**/*.mjs",
              "**/*.cjs", "**/*.cs", "**/*.java", "**/*.kt", "**/*.go", "**/*.rs",
              "**/*.c", "**/*.cc", "**/*.cpp", "**/*.h", "**/*.hpp", "**/*.swift"]

JUSTIFICATION = (
    r"\bwork[- ]?arounds?\b|\bhack(?:s|ed|y|ish)?\b|\bkludge|\bband[- ]?aid|\bquick[- ]?fix"
    r"|\btemp(?:orary)?[- ]fix|\bfor now\b|\bas requested\b|\bper (?:the )?review"
    r"|\breview(?:er)? (?:asked|requested|said|feedback|comment)|\bchanged from\b"
    r"|\bold (?:code|implementation)\b|\bbug ?fix|\bfixed (?:a |the )?bug"
    r"|\bjust in case\b|\bto be safe\b|\bnot sure why\b|\bdon'?t know why\b|\bfor some reason\b"
    r"|(?-i:\bFIXME\b)"
    r"|応急|暫定(?:対応|対処|修正|処置|措置|的)|一時的な(?:対応|対処|修正|回避)|一時的に(?:回避|対処|対応)"
    r"|一時しのぎ|とりあえず|ひとまず|念のため|回避策|ワークアラウンド|場当たり"
    r"|レビュー(?:で|の)?指摘|指摘(?:により|を受け|に従|どおり|通り)|以前は|旧実装"
    r"|バグ修正|なぜか|理由は不明|よくわからない|動いたので"
)

RULES = [
    {
        "id": "core-runtime-import",
        "kind": "import",
        "paths": ["src/core/**"],
        "forbid_paths": ["src/gas/**", "src/transport/**", "src/application/**",
                         "src/ai/**", "src/ui/**", "src/storage/**", "scripts/**"],
        "forbid_modules": [
            prefix + module
            for prefix in ("", "node:")
            for module in ("fs", "path", "crypto", "process", "buffer", "os", "timers",
                           "worker_threads", "child_process", "module", "url")
        ],
        "forbidden": "コアから実行環境や上位層を参照する",
        "instead": "GASやローカル実行側からコアを呼び、必要な値を渡す",
        "root_cause": "環境依存の処理とゲームの状態遷移を分ける",
        "bad": [
            {"src/core/game/game.ts": "import { installProbe } from '../../gas/probe.ts';\n"},
            {"src/core/wall/wall.ts": "import { readFile } from 'node:fs/promises';\n"},
        ],
        "good": {"src/core/game/game.ts": "import { deal } from '../wall/wall.ts';\n"},
    },
    {
        "id": "core-runtime-global",
        "kind": "pattern",
        "paths": ["src/core/**"],
        "regex": r"\b(?:SpreadsheetApp|ScriptApp|LockService|PropertiesService|Utilities|UrlFetchApp|DriveApp|process|Buffer)\s*\.",
        "forbidden": "コアでGAS・Node固有のグローバルAPIを呼ぶ",
        "instead": "アダプターで値を取得し、コアには引数として渡す",
        "root_cause": "環境に依存する副作用をコアの外に置く",
        "bad": {"src/core/game/game.ts": "const sheet = SpreadsheetApp.openById(id);\n"},
        "good": {"src/core/game/game.ts": "const seed = config.seed;\n"},
    },
    {
        "id": "core-reproducible",
        "kind": "pattern",
        "paths": ["src/core/**"],
        "regex": r"\b(?:Math\s*\.\s*random|Date\s*\.\s*now)\b|\bnew\s+Date\s*\(\s*\)",
        "forbidden": "コアで非決定的な乱数・現在時刻を取得する",
        "instead": "既存のシード付き乱数を使い、必要な時刻は入力に含める",
        "root_cause": "初期状態と操作履歴から同じ進行を再現できるようにする",
        "bad": [
            {"src/core/wall/wall.ts": "const index = Math.random();\n"},
            {"src/core/game/game.ts": "const startedAt = new Date();\n"},
        ],
        "good": {"src/core/wall/wall.ts": "const draw = chooseIndex(seed, size);\n"},
    },
    {
        "id": "no-runtime-sleep",
        "kind": "pattern",
        "paths": ["src/**"],
        "regex": r"\b(?:(?:setTimeout|setInterval)\s*\(|Utilities\s*\.\s*sleep\s*\()",
        "forbidden": "時間待ちによって対局処理の順番を合わせる",
        "instead": "待ち状態を保存し、次のイベントで再開する",
        "root_cause": "人の操作待ちをGASの1回の実行から分離する",
        "bad": {"src/gas/probe.ts": "Utilities.sleep(1000);\n"},
        "good": {"src/gas/probe.ts": "save(probe);\nrender(probe, mode);\n"},
    },
    {
        "id": "feature-map-ids-exist",
        "kind": "feature-map",
        "map": "FEATURE_MAP.md",
        "column": "操作対象",
        "paths": ["src/**", "scripts/*.ts", "scripts/*.mjs"],
        "forbidden": "機能の地図に実装に存在しない操作対象を書く",
        "instead": "実装にある操作名・セル・公開関数に合わせて地図を更新する",
        "root_cause": "機能と地図を同じ変更で更新する",
        "bad": {"FEATURE_MAP.md": "| 操作対象 |\n| --- |\n| `THROW` |\n",
                "src/core/actions/actions.ts": "export type Action = { type: 'DISCARD' };\n"},
        "good": {"FEATURE_MAP.md": "| 操作対象 |\n| --- |\n| `DISCARD` |\n",
                 "src/core/actions/actions.ts": "export type Action = { type: 'DISCARD' };\n"},
    },
    {
        "id": "no-justification-comment",
        "kind": "pattern",
        "scope": "comment",
        "paths": ["**"],
        "allow_in": ["CHANGELOG.md", "docs/adr/**", "docs/decisions/**"],
        "regex": JUSTIFICATION,
        "ignorecase": True,
        "forbidden": "応急処置を正当化するコメント、レビュー指摘や変更履歴を書き残したコメント・文書",
        "instead": "コメントには、コードから読めない不変条件・外部仕様の制約・単位・参照先（仕様ID・URL）だけを書く。経緯はcommitメッセージ、設計判断は docs/adr/ へ",
        "root_cause": "説明が必要な応急処置をやめ、原因（入力・状態・呼び出し順・境界）を直す。指摘は直す対象であり、コードへ書き写す対象ではない",
        "bad": [{"src/sync.py": "retry(5)  # workaround: the server is flaky, retry for now\n"},
                {"src/view.ts": "// レビュー指摘により以前はここでキャッシュしていた\nrender();\n"},
                {"src/job.py": "def run():\n    \"\"\"Retry twice just in case.\"\"\"\n"}],
        "good": {"src/sync.py": "retry(5)  # seconds; the API rejects values above 30\n"
                                "msg = 'workaround'  # a string, not a comment\n"
                                "sample = 'user-xxx-01'  # see https://example.com/xxx/api\n"},
    },
    {
        "id": "no-swallowed-error",
        "kind": "pattern",
        "scope": "code",
        "paths": CODE_FILES,
        "regex": (r"^[ \t]*except\b[^\n]*:[ \t]*(?:\n[ \t]*)*(?:pass|\.\.\.)[ \t]*$"
                  r"|\bcatch\b[ \t]*(?:\([^)\n]*\))?[ \t]*\{\s*\}"
                  r"|\.catch\(\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*(?:\{\s*\}|undefined|null|void\s+0)\s*\)"),
        "forbidden": "例外を捕まえて何もしない（except: pass、空のcatch、.catch(() => {})）",
        "instead": "回復できない例外は捕まえずに呼び出し元へ伝える。回復できる例外だけを型で絞って捕まえ、回復処理・利用者への通知・ログのどれかを書く",
        "root_cause": "例外が出る原因（不正な入力・未初期化の状態・呼び出し順）を直す。握りつぶしでテストやデモを通さない",
        "bad": [{"src/a.py": "try:\n    run()\nexcept Exception:\n    # ignore\n    pass\n"},
                {"src/a.ts": "try { run(); } catch (e) { }\n"},
                {"src/b.ts": "load().catch((e: unknown) => {});\n"},
                {"src/c.ts": "load().catch(async () => {});\n"}],
        "good": {"src/a.py": "try:\n    run()\nexcept FileNotFoundError:\n    create_default()\n",
                 "src/a.ts": "const tip = \"try { run() } catch (e) {}\";\n"},
    },
    {
        "id": "no-disabled-test",
        "kind": "pattern",
        "scope": "code",
        "paths": CODE_FILES,
        "regex": (r"@pytest\.mark\.(?:skip|skipif|xfail)\b|\bpytest\.(?:skip|xfail)\("
                  r"|@unittest\.(?:skip\w*|expectedFailure)\b"
                  r"|\b(?:it|test|describe|context|suite)(?:\.\w+)*\.(?:skip|only|todo|fixme)\b"
                  r"|\bx(?:it|test|describe)\(|\bfdescribe\(|(?<![\w.$])fit\(\s*['\"`]"
                  r'|\[Ignore\b|\bSkip\s*=\s*"|\[Explicit\b|#\[ignore\b'),
        "forbidden": "テストの無効化・選択実行（skip / xfail / only / fixme / Ignore）",
        "instead": "失敗するテストは実装を直して通す。仕様が変わったと考えるなら、テストを変えずに該当テストと根拠を親へ報告する",
        "root_cause": "テストが失敗する理由（実装の誤り・仕様の読み違い・環境）を特定して直す",
        "bad": [{"tests/test_a.py": "import pytest\n\n@pytest.mark.skip\ndef test_a():\n    assert run() == 1\n"},
                {"src/a.test.ts": "it.only('saves', () => {});\n"},
                {"e2e/cart.spec.ts": "test.describe.fixme('cart', () => {});\n"},
                {"src/b.test.js": "fit('saves', () => {});\n"},
                {"src/lib.rs": "#[test]\n#[ignore]\nfn slow() {}\n"}],
        "good": {"tests/test_a.py": "def test_a():\n    assert run() == 1\n",
                 "src/model.py": "def fit(self, x):\n    return self.model.fit(x)\n",
                 "src/tip.ts": "const tip = \"it.skip is not used here\";\n"},
    },
    {
        "id": "no-check-suppression",
        "kind": "pattern",
        "scope": "any",
        "paths": CODE_FILES,
        "regex": (r"#\s*type:\s*ignore|#\s*(?i:noqa)\b|\bpylint:\s*disable|\bpyright:\s*ignore"
                  r"|@ts-(?:ignore|nocheck|expect-error)\b|\beslint-disable|\bbiome-ignore"
                  r"|#\s*pragma\s+warning\s+disable|\bNOLINT|@SuppressWarnings\b"
                  r"|\[\s*(?:[\w.]+\.)?SuppressMessage\b|#!?\[allow\(|//\s*nolint\b"),
        "forbidden": "型検査・Lint・警告を抑止するコメントや属性",
        "instead": "型を正しく付ける（型ガード・判別可能なUnion・境界での明示的な変換）。検査が誤っていると考えるなら抑止せず、該当行と理由を親へ報告する（例外は親がこのLintの allow_in で管理する）",
        "root_cause": "検査が指摘している型・null・未使用・到達不能の不整合そのものを直す",
        "bad": [{"src/a.ts": "// @ts-ignore\nconst n: number = load();\n"},
                {"src/a.py": "value = load()  # type: ignore\n"},
                {"src/A.cs": "[SuppressMessage(\"Style\", \"IDE0060\")]\nvoid F(int x) {}\n"}],
        "good": {"src/a.ts": "const n: number = parseCount(load());\n"
                             "export function close(suppressMessage: boolean) {}\n"},
    },
    {
        "id": "no-ts-any",
        "kind": "pattern",
        "scope": "code",
        "paths": ["**/*.ts", "**/*.tsx"],
        "regex": r"(?:[:<,|&=]|\bas)\s*any\b(?![\w$])(?!\s+(?!as\b)[A-Za-z])",
        "forbidden": "TypeScriptの any（: any、as any、<any>）",
        "instead": "unknown で受けて型ガードで絞る。外部入力は境界（API・ストレージの読み込み口）で一度だけ検証して型を付ける",
        "root_cause": "型が合わない原因（データの形の取り違え・境界での未検証）を直す",
        "bad": [{"src/a.ts": "const data = JSON.parse(text) as any;\n"},
                {"src/b.ts": "function f(x: any): Record<string, any> { return x; }\n"},
                {"src/c.ts": "const user = raw as any as User;\n"}],
        "good": {"src/a.ts": "const data: unknown = JSON.parse(text);\nconst anyValue = pick(data);\n"
                             "const msg = \"Treat this as any other item, any day\";\n",
                 "src/Note.tsx": "export const Note = () => <p>Note: any changes are saved, as any user expects.</p>;\n"},
    },
]

# Stack-specific starting points. Copy an entry into RULES, adjust paths and
# messages to the project's real directories and APIs, and keep its examples
# true. "--self-test" also checks these.
EXAMPLE_RULES = [
    {
        "id": "ui-no-data-access",
        "kind": "import",
        "paths": ["src/features/*/ui/**", "src/ui/**"],
        "forbid_paths": ["src/db/**", "src/server/**"],
        "forbid_modules": ["pg", "mysql2", "better-sqlite3", "fs", "node:fs"],
        "forbidden": "画面（ui）からDB・サーバー・ファイルを直接参照する",
        "instead": "その機能の api.ts（src/features/<機能>/api.ts）の関数を呼ぶ。データの取得と保存は api.ts だけに置く",
        "root_cause": "画面がデータの取り方を知らずに済むよう、取得・保存の入口を機能ごとに1つにする",
        "bad": [{"src/features/cart/ui/List.tsx": "import { query } from '../../../db/client';\n"},
                {"src/features/cart/ui/Save.tsx": "import fs from 'node:fs/promises';\n"}],
        "good": {"src/features/cart/ui/List.tsx": "import { listItems } from '../api';\n"
                                                  "const hint = \"Please import 'pg' on the server\";\n"},
    },
    {
        "id": "domain-no-infrastructure",
        "kind": "import",
        "paths": ["src/*/domain/**"],
        "forbid_paths": ["src/*/infrastructure/**"],
        "forbid_modules": ["sqlite3", "requests", "httpx", "boto3"],
        "forbidden": "domain層から外部I/O（DB・HTTP・クラウドSDK）や infrastructure層をimportする",
        "instead": "domain/ports.py にProtocolを定義して infrastructure/ で実装し、組み立ては main（composition root）で行う",
        "root_cause": "業務ルールをI/Oから切り離し、偽の実装で単体テストできる形にする",
        "bad": [{"src/shop/domain/order.py": "import sqlite3\n"},
                {"src/shop/domain/order.py": "from ..infrastructure import db\n"},
                {"src/shop/domain/order.py": "from .. import (\n    infrastructure,\n)\n"},
                {"src/shop/domain/order.py": "from shop import infrastructure\n"},
                {"src/shop/domain/order.py": "from boto3.session import Session\n"}],
        "good": {"src/shop/domain/order.py": "from .ports import OrderRepository\n"},
    },
    {
        "id": "no-editor-api-in-runtime",
        "kind": "import",
        "paths": ["Assets/Scripts/Runtime/**"],
        "forbid_modules": ["UnityEditor", "UnityEditor.*"],
        "forbidden": "実行時コード（Runtime）から UnityEditor 名前空間を使う（プレイヤービルドで失敗する）",
        "instead": "エディタ専用の処理は Assets/Scripts/Editor/ のEditor専用asmdefへ移し、Runtime からはインターフェースかイベントで呼ぶ",
        "root_cause": "実行時とエディタ時の責務をアセンブリで分け、ビルドに入るコードがエディタAPIを参照できない構造にする",
        "bad": {"Assets/Scripts/Runtime/Player.cs": "using UnityEditor;\n"},
        "good": {"Assets/Scripts/Runtime/Player.cs": "using UnityEngine;\n"},
    },
    {
        "id": "unity-no-runtime-find",
        "kind": "pattern",
        "scope": "code",
        "paths": ["Assets/Scripts/**/*.cs"],
        "regex": (r"\bGameObject\.Find\w*\s*\(|\bFind(?:Objects?OfType|FirstObjectByType|AnyObjectByType)\w*\s*[<(]"),
        "forbidden": "GameObject.Find / FindObjectOfType で実行時に名前や型から探す",
        "instead": "[SerializeField] の参照をインスペクターで結ぶ。動的に増えるものは生成側が登録するレジストリから引く",
        "root_cause": "名前・階層・生成順に依存した参照をやめ、依存関係を宣言的に結ぶ",
        "bad": {"Assets/Scripts/Runtime/Hud.cs": "var p = GameObject.Find(\"Player\");\n"},
        "good": {"Assets/Scripts/Runtime/Hud.cs": "[SerializeField] Player player;\n"},
    },
    {
        "id": "colocate-feature-files",
        "kind": "path",
        "paths": ["src/**"],
        "allow_in": ["src/features/*/**", "src/shared/**", "src/app/**", "src/main.*"],
        "forbidden": "機能のファイルを src/features/<機能名>/ の外に置く",
        "instead": "1機能＝1ディレクトリ：画面・状態・API・テストを src/features/<機能名>/ にまとめる。複数機能で使うものだけ役割名を付けて src/shared/ へ置く",
        "root_cause": "機能の変更が1ディレクトリで完結する構造にし、置き場所を探す・散らばる原因をなくす",
        "bad": {"src/components/CartList.tsx": "export {};\n"},
        "good": {"src/features/cart/CartList.tsx": "export {};\n"},
    },
    {
        "id": "no-dumping-ground",
        "kind": "path",
        "paths": ["src/**"],
        "regex": r"(?:^|/)(?:utils?|helpers?|misc|common)(?:/|\.|$)",
        "ignorecase": True,
        "forbidden": "utils / helpers / misc / common のような役割のない置き場",
        "instead": "使う機能のディレクトリに置く。2機能以上で使うときだけ、役割の名前（例: src/shared/money/）を付けて置く",
        "root_cause": "名前のない置き場は重複実装と依存の絡まりを生む。役割で名前を付けられる単位に分ける",
        "bad": {"src/utils/format.ts": "export {};\n"},
        "good": {"src/shared/money/format.ts": "export {};\n"},
    },
    {
        "id": "no-raw-timer",
        "kind": "pattern",
        "scope": "code",
        "paths": ["src/**"],
        "allow_in": ["src/shared/clock/**"],
        "regex": (r"\b(?:setTimeout|setInterval)\s*\(|\btime\.sleep\s*\(|\basyncio\.sleep\s*\("
                  r"|\bThread\.Sleep\s*\(|\bTask\.Delay\s*\("),
        "forbidden": "時間待ち（sleep・タイマー）で処理の順序やタイミングを合わせる",
        "instead": "src/shared/clock/ の関数を使う（キャンセルとテスト用の偽時計をここだけで扱う）。完了を待つときは、その処理のPromise・イベント・状態遷移を待つ",
        "root_cause": "何の完了を待っているのかを特定し、その完了通知で待つ。待ち時間を延ばして直さない",
        "bad": {"src/features/cart/sync.ts": "setTimeout(() => refresh(), 500);\n"},
        "good": {"src/features/cart/sync.ts": "await saved;\nrefresh();\n"},
    },
    {
        "id": "react-no-effect-for-derived-state",
        "kind": "pattern",
        "scope": "code",
        "paths": ["src/**/*.tsx", "src/**/*.jsx"],
        "regex": r"useEffect\(\s*\(\s*\)\s*=>\s*\{?\s*set[A-Z]\w*\(",
        "forbidden": "useEffect の中で props や state から計算した値を setState する",
        "instead": "描画中に計算する（重い場合は useMemo）。操作で変わる値はイベントハンドラーで更新する",
        "root_cause": "同じ情報を2つの state に持たない。元の値から導ける値は state にしない",
        "bad": {"src/features/cart/Total.tsx": "useEffect(() => {\n  setTotal(items.length * price);\n}, [items]);\n"},
        "good": {"src/features/cart/Total.tsx": "const total = items.length * price;\n"},
    },
    {
        "id": "react-no-fetch-in-effect",
        "kind": "pattern",
        "scope": "code",
        "paths": ["src/**/*.tsx", "src/**/*.jsx"],
        "regex": r"useEffect\(\s*(?:async\s*)?\(\s*\)\s*=>\s*\{[^}]*?\b(?:fetch|axios)\b",
        "forbidden": "useEffect の中でデータを取得する",
        "instead": "その機能の api.ts と、プロジェクトで決めた1つのデータ取得の仕組み（ルーターのloader、TanStack Query等）を使う",
        "root_cause": "取得・キャッシュ・競合・エラー表示を1か所で扱い、画面ごとの取得コードをなくす",
        "bad": {"src/features/cart/List.tsx": "useEffect(() => {\n  fetch('/api/items').then(r => r.json()).then(setItems);\n}, []);\n"},
        "good": {"src/features/cart/List.tsx": "const items = useItems();\n"},
    },
    {
        "id": "feature-map-ids-exist",
        "kind": "feature-map",
        "map": "FEATURE_MAP.md",
        "column": "操作対象",
        "paths": ["src/**", "Assets/**"],
        "forbidden": "FEATURE_MAP.md の操作対象がコードに見つからない（地図と実装のずれ）",
        "instead": "地図を実装に合わせて直すか、要素に識別子（data-testid・GameObject名・コマンド名）を付ける。機能の変更と同じ変更で両方を直す",
        "root_cause": "地図を機能の変更と同時に更新する。古い地図は到達手順を誤らせる",
        "bad": {"FEATURE_MAP.md": "| 機能 | 操作対象 |\n| --- | --- |\n| 保存 | `data-testid=\"settings-save\"` |\n",
                "src/settings.tsx": "<button data-testid=\"settings-cancel\" />\n"},
        "good": {"FEATURE_MAP.md": "| 機能 | 操作対象 |\n| --- | --- |\n| 保存 | `data-testid=\"settings-save\"` |\n",
                 "src/settings.tsx": "<button data-testid=\"settings-save\" />\n"},
    },
]

# Existing violations accepted while a project migrates: {(rule id, path): count}.
# More hits than the count fail; fewer hits print a note to lower the count.
KNOWN_VIOLATIONS: dict = {}

# ================================================================= engine ===

EXIT_PASS, EXIT_FAIL, EXIT_CONFIG = 0, 1, 2
SELF = os.path.abspath(__file__)
ID_RE = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
COMMON_REQUIRED = {"id", "kind", "paths", "forbidden", "instead", "root_cause", "bad", "good"}
KIND_KEYS = {  # kind: (required extra keys, optional extra keys)
    "pattern": ({"regex"}, {"scope", "ignorecase", "allow_in"}),
    "path": (set(), {"regex", "ignorecase", "allow_in"}),
    "import": (set(), {"forbid_paths", "forbid_modules", "allow_in"}),
    "feature-map": ({"map", "column"}, {"allow_in"}),
}
SCOPES = ("code", "code+strings", "comment", "any")

_C = {"line": ("//",), "block": (("/*", "*/"),), "quotes": ("`", '"', "'"), "multiline": ("`",), "regex": True}
_CS = {"line": ("//",), "block": (("/*", "*/"),), "quotes": ('"', "'"), "multiline": (), "verbatim": True}
_KT = {"line": ("//",), "block": (("/*", "*/"),), "quotes": ('"""', '"', "'"), "multiline": ('"""',), "raw_multiline": True}
_RS = {"line": ("//",), "block": (("/*", "*/"),), "quotes": ('"',), "multiline": ()}
_PY = {"line": ("#",), "block": (), "quotes": ('"""', "'''", '"', "'"), "multiline": ('"""', "'''"),
       "docstring": True}
_HASH = {"line": ("#",), "block": (), "quotes": ('"', "'"), "multiline": ()}
_PS = {"line": ("#",), "block": (("<#", "#>"),), "quotes": ('"', "'"), "multiline": ()}
_DASH = {"line": ("--",), "block": (), "quotes": ('"', "'"), "multiline": ()}
_CSS = {"line": (), "block": (("/*", "*/"),), "quotes": ('"', "'"), "multiline": ()}
_ML = {"line": (), "block": (("<!--", "-->"),), "quotes": (), "multiline": ()}
_BAT = {"line": ("::",), "iline": ("rem",), "line_anchored": True, "block": (), "quotes": ('"',), "multiline": ()}
PROSE = "prose"
COMMENT_SYNTAX = {
    ".py": _PY, ".pyi": _PY,
    ".js": _C, ".jsx": _C, ".ts": _C, ".tsx": _C, ".mjs": _C, ".cjs": _C, ".vue": _C,
    ".svelte": _C, ".go": _C, ".dart": _C,
    ".cs": _CS, ".java": _CS, ".kt": _KT, ".kts": _KT, ".swift": _CS, ".c": _CS, ".cc": _CS,
    ".cpp": _CS, ".h": _CS, ".hpp": _CS, ".shader": _CS, ".hlsl": _CS, ".gdshader": _CS,
    ".rs": _RS,
    ".sh": _HASH, ".bash": _HASH, ".rb": _HASH, ".gd": _HASH, ".r": _HASH,
    ".yaml": _HASH, ".yml": _HASH, ".toml": _HASH,
    ".ps1": _PS, ".psm1": _PS,
    ".lua": _DASH, ".sql": _DASH,
    ".css": _CSS, ".scss": _CSS, ".uss": _CSS,
    ".html": _ML, ".xml": _ML, ".uxml": _ML,
    ".cmd": _BAT, ".bat": _BAT,
    ".md": PROSE,
}
TEXT_SUFFIXES = set(COMMENT_SYNTAX) | {".json", ".inputactions"}
JS_SUFFIXES = {".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".vue", ".svelte"}

PY_IMPORT = re.compile(r"^[ \t]*import[ \t]+([^\n#;]+)", re.M)
PY_FROM = re.compile(r"^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import\b[ \t]*(\([^)]*\)|[^\n#;]*)", re.M)
JS_IMPORT = re.compile(r"(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['\"])")
REGEX_PRECEDERS = set("(,=:[!&|?{};+-*%~^")
REGEX_KEYWORDS = {"return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void",
                  "throw", "yield", "await"}
CS_USING = re.compile(
    r"^[ \t]*(?:global[ \t]+)?using[ \t]+(?:static[ \t]+)?(?:\w+[ \t]*=[ \t]*)?([\w.]+)[ \t]*;", re.M)

Violation = namedtuple("Violation", "rule path line excerpt")


class ConfigError(Exception):
    """Rule or environment problem: exit 2. The parent fixes this file."""


# ------------------------------------------------------------------ globs ---

def check_glob(pattern, what):
    p = pattern.replace("\\", "/") if isinstance(pattern, str) else ""
    if not p.strip():
        raise ConfigError(f"{what}: 空のglob")
    if p.startswith("/") or ":" in p or "\x00" in p:
        raise ConfigError(f"{what}: 絶対パスは使えない: {pattern!r}")
    if any(seg in ("", ".", "..") for seg in p.split("/")) or any(c in p for c in "[]"):
        raise ConfigError(f"{what}: 空・'.'・'..' の区切りと文字クラスは使えない: {pattern!r}")
    return p


@functools.lru_cache(maxsize=None)
def _glob_re(pattern):
    segs = os.path.normcase(pattern).replace("\\", "/").split("/")
    out = ""
    for idx, seg in enumerate(segs):
        last = idx == len(segs) - 1
        if seg == "**":
            out += ".+" if last else "(?:.*/)?"
            continue
        for ch in re.sub(r"\*+", "*", seg):
            out += "[^/]*" if ch == "*" else "[^/]" if ch == "?" else re.escape(ch)
        out += "" if last else "/"
    return re.compile(out)


def match(rel, patterns):
    target = os.path.normcase(rel).replace("\\", "/")
    return any(_glob_re(p).fullmatch(target) for p in patterns)


def applies(rule, rel):
    return match(rel, rule["paths"]) and not match(rel, rule.get("allow_in", ()))


# --------------------------------------------------------------- comments ---

def _blank(text):
    return re.sub(r"[^\n]", " ", text)


def split_text(text, syntax):
    """Return (code with strings, comments, code with string bodies blanked).

    All three keep every newline and have the same length as text, so a regex
    position in one is the same position in the others. Python docstrings
    (a triple-quoted string that starts its line) count as comments.
    """
    if syntax is None:
        return text, _blank(text), text
    if syntax == PROSE:
        return _blank(text), text, _blank(text)
    code, comm, bare = [], [], []
    n = len(text)

    def put(chunk, kind):  # kind: code | comm | str
        for ch in chunk:
            if ch == "\n":
                code.append(ch), comm.append(ch), bare.append(ch)
                continue
            code.append(ch if kind != "comm" else " ")
            comm.append(ch if kind == "comm" else " ")
            bare.append(ch if kind == "code" else " ")

    def starts(i, tokens):
        return next((t for t in tokens if text.startswith(t, i)), None)

    def regex_allowed():
        k = len(bare) - 1
        while k >= 0 and bare[k] in " \t\n":
            k -= 1
        if k < 0 or bare[k] in REGEX_PRECEDERS:
            return True
        j = k
        while j >= 0 and (bare[j].isalnum() or bare[j] in "_$"):
            j -= 1
        return "".join(bare[j + 1:k + 1]) in REGEX_KEYWORDS

    def regex_close(i):
        j, in_class = i + 1, False
        while j < n and text[j] != "\n":
            c = text[j]
            if c == "\\":
                j += 2
                continue
            if c == "[":
                in_class = True
            elif c == "]":
                in_class = False
            elif c == "/" and not in_class:
                return j if j > i + 1 else None
            j += 1
        return None

    i, state, end, verbatim = 0, None, "", False
    while i < n:
        ch = text[i]
        if state is None:
            if ch == "\n":
                put(ch, "code")
                i += 1
                continue
            tok = starts(i, syntax["line"])
            if syntax.get("iline"):
                head = text[i:i + max(map(len, syntax["iline"]))].lower()
                tok = tok or next((t for t in syntax["iline"]
                                   if head.startswith(t)
                                   and (len(head) == len(t) or not head[len(t)].isalnum())), None)
            if tok is not None and syntax.get("line_anchored"):
                # バッチの :: と REM は、行頭（字下げを除く）でコマンドを始めるときだけ検出する。
                # echo http://[::1] のような行中の :: はコードのまま扱う。
                j = text.rfind("\n", 0, i) + 1
                if text[j:i].strip():
                    tok = None
            if tok:
                state = "line"
                put(tok, "comm")
                i += len(tok)
                continue
            pair = next((p for p in syntax["block"] if text.startswith(p[0], i)), None)
            if pair:
                state, end = "block", pair[1]
                put(pair[0], "comm")
                i += len(pair[0])
                continue
            if ch == "/" and syntax.get("regex") and regex_allowed():
                close = regex_close(i)
                if close is not None:
                    put("/", "code")
                    put(text[i + 1:close], "str")
                    put("/", "code")
                    i = close + 1
                    continue
            quote = starts(i, syntax["quotes"])
            if quote == "'" and 0 < i < n - 1 and text[i - 1].isdigit() and text[i + 1].isdigit():
                quote = None  # digit separator such as 1'000
            if quote:
                line_start = text.rfind("\n", 0, i) + 1
                prefix_start = i
                while prefix_start > line_start and text[prefix_start - 1] in "rRbBfFuU":
                    prefix_start -= 1
                if syntax.get("docstring") and len(quote) == 3 and not text[line_start:prefix_start].strip():
                    state, end = "block", quote
                    put(quote, "comm")
                    i += 3
                    continue
                verbatim = bool(syntax.get("verbatim")) and quote == '"' and "@" in text[max(0, i - 2):i]
                state, end = "str", quote
                put(quote, "code")
                i += len(quote)
                continue
            put(ch, "code")
            i += 1
        elif state == "line":
            if ch == "\n":
                state = None
            put(ch, "comm" if ch != "\n" else "code")
            i += 1
        elif state == "block":
            if text.startswith(end, i):
                put(end, "comm")
                i += len(end)
                state = None
            else:
                put(ch, "comm")
                i += 1
        elif verbatim:  # C# @"...": backslash is literal, "" is a quote
            if text.startswith('""', i):
                put('""', "str")
                i += 2
            elif ch == '"':
                put(ch, "code")
                i += 1
                state = None
            else:
                put(ch, "str")
                i += 1
        else:
            if ch == "\\" and not (syntax.get("raw_multiline") and end in syntax["multiline"]) and i + 1 < n and text[i + 1] != "\n":
                put(text[i:i + 2], "str")
                i += 2
            elif text.startswith(end, i):
                put(end, "code")
                i += len(end)
                state = None
            elif ch == "\n" and end not in syntax["multiline"]:
                put(ch, "code")
                i += 1
                state = None
            else:
                put(ch, "str")
                i += 1
    return "".join(code), "".join(comm), "".join(bare)


class Source:
    def __init__(self, rel, text):
        self.rel, self.text = rel, text
        self.suffix = posixpath.splitext(rel)[1].lower()
        self._split = None
        self._imports = None
        self._lines = None

    def part(self, scope):
        """any: raw text; code: code with string bodies blanked; code+strings; comment."""
        if scope == "any":
            return self.text
        if self._split is None:
            self._split = split_text(self.text, COMMENT_SYNTAX.get(self.suffix))
        return {"code+strings": self._split[0], "comment": self._split[1], "code": self._split[2]}[scope]

    def line(self, number):
        if self._lines is None:
            self._lines = self.text.split("\n")
        if 1 <= number <= len(self._lines):
            text = self._lines[number - 1].strip()
            return text if len(text) <= 120 else text[:117] + "..."
        return ""

    def imports(self):
        """[(line, [target paths], [module names])] for the file's language."""
        if self._imports is None:
            self._imports = list(_extract_imports(self))
        return self._imports


# ---------------------------------------------------------------- imports ---

def _join(base, rest):
    return posixpath.normpath(posixpath.join(base, rest)) if base else posixpath.normpath(rest)


def _strip_js(path):
    for ext in sorted(JS_SUFFIXES, key=len, reverse=True):
        if path.endswith(ext):
            path = path[: -len(ext)]
            break
    return path[: -len("/index")] if path.endswith("/index") else path


def _names(clause):
    out = []
    for item in clause.replace("(", " ").replace(")", " ").split(","):
        words = item.split()
        if words:
            out.append(words[0])
    return out


def _extract_imports(src):
    if src.suffix in (".py", ".pyi"):
        bare = src.part("code")
        for m in PY_IMPORT.finditer(bare):
            line = bare.count("\n", 0, m.start()) + 1
            for module in _names(m.group(1)):
                yield line, [_join(r, module.replace(".", "/")) for r in IMPORT_ROOTS], [module]
        for m in PY_FROM.finditer(bare):
            line = bare.count("\n", 0, m.start()) + 1
            dots, module, names = m.group(1), m.group(2), [n for n in _names(m.group(3)) if n != "*"]
            if dots:
                base = posixpath.dirname(src.rel)
                for _ in range(len(dots) - 1):
                    base = posixpath.dirname(base)
                if module:
                    base = _join(base, module.replace(".", "/"))
                yield line, [base] + [_join(base, name) for name in names], []
            elif module:
                path = module.replace(".", "/")
                targets = [_join(r, p) for r in IMPORT_ROOTS for p in [path] + [f"{path}/{n}" for n in names]]
                yield line, targets, [module] + [f"{module}.{n}" for n in names]
    elif src.suffix in JS_SUFFIXES:
        bare, code = src.part("code"), src.part("code+strings")
        for m in JS_IMPORT.finditer(bare):
            close = bare.find(m.group(1), m.end())
            if close < 0 or "\n" in bare[m.end():close]:
                continue
            line = bare.count("\n", 0, m.start()) + 1
            spec = code[m.end():close]
            if not spec:
                continue
            alias = next((p for p in IMPORT_ALIASES if spec.startswith(p)), None)
            if alias is not None:
                yield line, [_strip_js(_join("", IMPORT_ALIASES[alias] + spec[len(alias):]))], []
            elif spec.startswith("."):
                yield line, [_strip_js(_join(posixpath.dirname(src.rel), spec))], []
            else:
                yield line, [], [spec]
    elif src.suffix == ".cs":
        bare = src.part("code")
        for m in CS_USING.finditer(bare):
            yield bare.count("\n", 0, m.start()) + 1, [], [m.group(1)]


def _target_hit(target, globs):
    for g in globs:
        if match(target, [g]) or (g.endswith("/**") and match(target, [g[:-3]])):
            return True
    return False


# --------------------------------------------------------------- evaluate ---

def _eval_pattern(rule, src):
    hay = src.part(rule["scope"])
    out, seen, pos, line = [], set(), 0, 1
    for m in rule["_re"].finditer(hay):
        line += hay.count("\n", pos, m.start())
        pos = m.start()
        if line not in seen:
            seen.add(line)
            out.append(Violation(rule, src.rel, line, src.line(line)))
    return out


def _module_hit(module, pattern):
    """A module pattern also covers its submodules (a.b, a/b)."""
    return fnmatch.fnmatchcase(module, pattern) or any(
        module.startswith(pattern + sep) for sep in (".", "/"))


def _eval_import(rule, src):
    out = []
    for line, targets, modules in src.imports():
        hit = any(_target_hit(t, rule.get("forbid_paths", ())) for t in targets) or any(
            _module_hit(mod, pat) for mod in modules for pat in rule.get("forbid_modules", ()))
        if hit:
            out.append(Violation(rule, src.rel, line, src.line(line)))
    return out


def _table_row(line):
    """Cells of a Markdown table row; "\\|" and "|" inside `code` stay in the cell."""
    s = line.strip()
    if not s.startswith("|"):
        return None
    s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]
    cells, cur, in_code, i = [], [], False, 0
    while i < len(s):
        c = s[i]
        if c == "\\" and s.startswith("\\|", i):
            cur.append("|")
            i += 2
            continue
        if c == "`":
            in_code = not in_code
        if c == "|" and not in_code:
            cells.append("".join(cur).strip())
            cur = []
        else:
            cur.append(c)
        i += 1
    cells.append("".join(cur).strip())
    return cells


def _eval_feature_map(rule, texts, cache):
    by_norm = {os.path.normcase(k): k for k in texts}
    key = by_norm.get(os.path.normcase(rule["map"]))
    if key is None:
        return [Violation(rule, rule["map"], 0, "ファイルがない（FEATURE_MAP.template.md から作る）")]

    def _token_exists(token, src):
        # 探索範囲: コード構文のファイルは code+strings（コメントは除外、文字列本体は残す。
        # UI識別子・シーン名などは文字列の中に書かれることがある）。
        # .md（PROSE）と .json などその他テキストは生テキスト全体。
        # 引用符・"="・パス文字（./）を含むトークンはコード断片・パスとして部分一致、
        # それ以外は識別子として単語境界一致。先頭側は \w と $ を区切りにする
        # （$ident の内部に短い識別子が一致しないように）。末尾側は \w のみ:
        # Kotlin の "ラベル：${var}" のように直後に $ が来るテンプレートを遮らないため。
        syntax = COMMENT_SYNTAX.get(src.suffix)
        hay = src.part("code+strings") if syntax is not None and syntax is not PROSE else src.text
        if any(c in token for c in "=\"'./"):
            return token in hay
        return bool(re.search(r"(?<![\w$])" + re.escape(token) + r"(?!\w)", hay))

    search = []
    for rel, t in texts.items():
        if rel == key or not applies(rule, rel):
            continue
        src = cache.get(rel)
        if src is None:
            src = cache[rel] = Source(rel, t)
        search.append(src)
    lines = texts[key].split("\n")
    out, found_table, i = [], False, 0
    while i < len(lines):
        head = _table_row(lines[i])
        sep = _table_row(lines[i + 1]) if i + 1 < len(lines) else None
        if head and rule["column"] in head and sep and all(re.fullmatch(r":?-{3,}:?", c) for c in sep if c):
            found_table, col, j = True, head.index(rule["column"]), i + 2
            while j < len(lines) and _table_row(lines[j]) is not None:
                row = _table_row(lines[j])
                cell = row[col] if col < len(row) else ""
                tokens = re.findall(r"`([^`]+)`", cell)
                if not tokens and cell not in ("", "-", "—", "なし"):
                    out.append(Violation(rule, key, j + 1, f"識別子を `...` で囲んでいない: {cell}"))
                for token in tokens:
                    if not any(_token_exists(token, src) for src in search):
                        out.append(Violation(rule, key, j + 1, f"`{token}`"))
                j += 1
            i = j
            continue
        i += 1
    if not found_table:
        out.append(Violation(rule, key, 1, f"列「{rule['column']}」の表がない"))
    return out


def evaluate(paths, texts, rules):
    """paths: every scanned relative path; texts: {relative path: text} of read files."""
    found, cache = [], {}
    for rule in rules:
        if rule["kind"] == "feature-map":
            found.extend(_eval_feature_map(rule, texts, cache))
            continue
        for rel in paths:
            if not applies(rule, rel):
                continue
            if rule["kind"] == "path":
                if rule["_re"] is None or rule["_re"].search(rel):
                    found.append(Violation(rule, rel, 0, ""))
                continue
            if rel not in texts:
                continue
            src = cache.get(rel)
            if src is None:
                src = cache[rel] = Source(rel, texts[rel])
            found.extend(_eval_pattern(rule, src) if rule["kind"] == "pattern" else _eval_import(rule, src))
    return found


# ------------------------------------------------------------- validation ---

def _repos(value, what):
    repos = [value] if isinstance(value, dict) else value
    if not isinstance(repos, list) or not repos:
        raise ConfigError(f"{what}: {{パス: 本文}} か、その空でない配列にする")
    for repo in repos:
        if not isinstance(repo, dict) or not repo:
            raise ConfigError(f"{what}: {{パス: 本文}} を1つ以上書く")
        for path, text in repo.items():
            check_glob(path, what)
            if not isinstance(text, str):
                raise ConfigError(f"{what}: {path} の本文は文字列にする")
    return [{p: _normalize(t) for p, t in repo.items()} for repo in repos]


def _str_list(value, what, globs=True, allow_empty=False):
    if not isinstance(value, list) or (not value and not allow_empty) or \
            not all(isinstance(x, str) and x.strip() for x in value):
        raise ConfigError(f"{what}: 空でない文字列の配列にする")
    return [check_glob(x, what) for x in value] if globs else list(value)


def prepare(rules, label="RULES"):
    if not isinstance(rules, list):
        raise ConfigError(f"{label} は配列にする")
    out, ids = [], set()
    for n, raw in enumerate(rules):
        where = f"{label}[{n}]"
        if not isinstance(raw, dict):
            raise ConfigError(f"{where}: dictにする")
        rid = raw.get("id")
        if not isinstance(rid, str) or not ID_RE.fullmatch(rid):
            raise ConfigError(f"{where}: id は小文字英数字とハイフン（例: no-raw-timer）")
        where = f"{label} '{rid}'"
        if rid in ids:
            raise ConfigError(f"{where}: id が重複している")
        ids.add(rid)
        kind = raw.get("kind")
        if kind not in KIND_KEYS:
            raise ConfigError(f"{where}: kind は {sorted(KIND_KEYS)} のどれか")
        required, optional = KIND_KEYS[kind]
        missing = (COMMON_REQUIRED | required) - set(raw)
        if missing:
            raise ConfigError(f"{where}: {sorted(missing)} がない（直し方の3項目と良例・悪例は必須）")
        unknown = set(raw) - COMMON_REQUIRED - required - optional
        if unknown:
            raise ConfigError(f"{where}: 未知のキー {sorted(unknown)}")
        rule = dict(raw)
        for key in ("forbidden", "instead", "root_cause"):
            if not isinstance(raw[key], str) or not raw[key].strip():
                raise ConfigError(f"{where}: {key} に具体的な文を書く")
        rule["paths"] = _str_list(raw["paths"], f"{where}.paths")
        rule["allow_in"] = _str_list(raw.get("allow_in", []), f"{where}.allow_in", allow_empty=True)
        if not isinstance(raw.get("ignorecase", False), bool):
            raise ConfigError(f"{where}: ignorecase は true / false")
        flags = re.M | (re.I if raw.get("ignorecase") else 0)
        rule["_re"] = None
        if "regex" in raw:
            if not isinstance(raw["regex"], str) or not raw["regex"]:
                raise ConfigError(f"{where}: regex は空でない文字列")
            try:
                rule["_re"] = re.compile(raw["regex"], flags)
            except re.error as exc:
                raise ConfigError(f"{where}: regex を解釈できない: {exc}") from None
            if rule["_re"].search(""):
                raise ConfigError(f"{where}: regex が空文字に一致する")
        if kind == "pattern":
            rule["scope"] = raw.get("scope", "code")
            if rule["scope"] not in SCOPES:
                raise ConfigError(f"{where}: scope は {SCOPES} のどれか")
        if kind == "import":
            rule["forbid_paths"] = _str_list(raw.get("forbid_paths", []), f"{where}.forbid_paths", allow_empty=True)
            rule["forbid_modules"] = _str_list(raw.get("forbid_modules", []), f"{where}.forbid_modules",
                                               globs=False, allow_empty=True)
            if not rule["forbid_paths"] and not rule["forbid_modules"]:
                raise ConfigError(f"{where}: forbid_paths か forbid_modules を書く")
        if kind == "feature-map":
            if not isinstance(raw["map"], str) or any(c in raw["map"] for c in "*?"):
                raise ConfigError(f"{where}: map はワイルドカードのない相対パス")
            check_glob(raw["map"], f"{where}.map")
            if not isinstance(raw["column"], str) or not raw["column"].strip():
                raise ConfigError(f"{where}: column に表の列名を書く")
        rule["bad"] = _repos(raw["bad"], f"{where}.bad")
        rule["good"] = _repos(raw["good"], f"{where}.good")
        out.append(rule)
    return out


def prepare_known(known, rules):
    if not isinstance(known, dict):
        raise ConfigError("KNOWN_VIOLATIONS は {(ルールid, パス): 件数} にする")
    ids = {r["id"] for r in rules}
    out = {}
    for key, count in known.items():
        if not (isinstance(key, tuple) and len(key) == 2 and all(isinstance(k, str) for k in key)):
            raise ConfigError(f"KNOWN_VIOLATIONS: キーは (ルールid, パス): {key!r}")
        if key[0] not in ids:
            raise ConfigError(f"KNOWN_VIOLATIONS: 有効なルールにない id: {key[0]}")
        path = check_glob(key[1], "KNOWN_VIOLATIONS")
        if any(c in path for c in "*?"):
            raise ConfigError(f"KNOWN_VIOLATIONS: パスにワイルドカードは使えない: {key[1]!r}")
        if isinstance(count, bool) or not isinstance(count, int) or count < 1:
            raise ConfigError(f"KNOWN_VIOLATIONS: 件数は1以上の整数: {key!r}")
        norm = (key[0], os.path.normcase(path))
        if norm in out:
            raise ConfigError(f"KNOWN_VIOLATIONS: 同じ (ルールid, パス) が重複している: {key!r}")
        out[norm] = (path, count)
    return out


def self_test(rules):
    failures = []
    for rule in rules:
        for repo in rule["bad"]:
            if not evaluate(list(repo), repo, [rule]):
                failures.append(f"{rule['id']}: 悪例 {sorted(repo)} を検出できない")
        for repo in rule["good"]:
            hits = evaluate(list(repo), repo, [rule])
            if hits:
                failures.append(f"{rule['id']}: 良例を誤検出 {hits[0].path}:{hits[0].line}")
    return failures


# -------------------------------------------------------------- collect -----

def _normalize(text):
    return text.replace("\r\n", "\n").replace("\r", "\n")


def _is_link(st):
    return stat.S_ISLNK(st.st_mode) or bool(
        getattr(st, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0))


def collect(root, rules):
    """Return (all relative paths, {path: text} needed by rules, problems). Links are not followed."""
    maps = {os.path.normcase(r["map"]) for r in rules if r["kind"] == "feature-map"}
    readers = [r for r in rules if r["kind"] != "path"]
    self_real = os.path.normcase(os.path.realpath(SELF))
    prune = EXCLUDE + [p[:-3] for p in EXCLUDE if p.endswith("/**")]
    paths, texts, problems = [], {}, []

    def walk_error(exc):
        raise ConfigError(f"フォルダを読めない: {exc}")

    for dirpath, dirnames, filenames in os.walk(root, topdown=True, followlinks=False, onerror=walk_error):
        rel_dir = os.path.relpath(dirpath, root).replace(os.sep, "/")
        rel_dir = "" if rel_dir == "." else rel_dir
        keep = []
        for d in sorted(dirnames):
            rel = f"{rel_dir}/{d}" if rel_dir else d
            if d in SKIP_DIRS or match(rel, prune):
                continue
            try:
                if _is_link(os.lstat(os.path.join(dirpath, d))):
                    continue
            except OSError as exc:
                problems.append(f"{rel}: 読めない（{type(exc).__name__}）")
                continue
            keep.append(d)
        dirnames[:] = keep
        for f in sorted(filenames):
            rel = f"{rel_dir}/{f}" if rel_dir else f
            full = os.path.join(dirpath, f)
            if match(rel, EXCLUDE):
                continue
            try:
                st = os.lstat(full)
                if _is_link(st) or not stat.S_ISREG(st.st_mode) or \
                        os.path.normcase(os.path.realpath(full)) == self_real:
                    continue
                paths.append(rel)
                wanted = os.path.normcase(rel) in maps or (
                    posixpath.splitext(rel)[1].lower() in TEXT_SUFFIXES and any(applies(r, rel) for r in readers))
                if not wanted:
                    continue
                if st.st_size > MAX_FILE_BYTES:
                    problems.append(f"{rel}: {MAX_FILE_BYTES} bytes を超える")
                    continue
                with open(full, "rb") as fh:
                    data = fh.read()
            except OSError as exc:
                problems.append(f"{rel}: 読めない（{type(exc).__name__}）")
                continue
            for enc in ENCODINGS:
                try:
                    texts[rel] = _normalize(data.decode(enc))
                    break
                except UnicodeDecodeError:
                    continue
            else:
                problems.append(f"{rel}: {', '.join(ENCODINGS)} で読めない")
    return paths, texts, problems


# --------------------------------------------------------------- report -----

def apply_known(found, known):
    groups = {}
    for v in found:
        groups.setdefault((v.rule["id"], os.path.normcase(v.path)), []).append(v)
    remaining, notes, accepted = [], [], 0
    for key, items in groups.items():
        entry = known.get(key)
        if entry is None:
            remaining.extend(items)
        elif len(items) > entry[1]:
            remaining.extend(items)
            notes.append(f"{entry[0]}: [{key[0]}] 既知の上限 {entry[1]} 件を超えた（{len(items)} 件）。増えた箇所を直す")
        else:
            accepted += len(items)
            if len(items) < entry[1]:
                notes.append(f"{entry[0]}: [{key[0]}] {len(items)} 件に減った。KNOWN_VIOLATIONS を {len(items)} に下げられる（親）")
    for key, (path, _) in known.items():
        if key not in groups:
            notes.append(f"{path}: [{key[0]}] 0 件になった。KNOWN_VIOLATIONS から消せる（親）")
    if accepted:
        notes.append(f"既知の違反 {accepted} 件が残っている。減らすほど次の作業者が真似る箇所が減る")
    return remaining, notes


def print_violations(found, max_per_rule, stream):
    by_rule = {}
    for v in found:
        by_rule.setdefault(v.rule["id"], []).append(v)
    for rid, items in by_rule.items():
        rule = items[0].rule
        print(f"[{rid}] 禁止: {rule['forbidden']}", file=stream)
        print(f"  代わりに: {rule['instead']}", file=stream)
        print(f"  根本原因: {rule['root_cause']}", file=stream)
        items.sort(key=lambda v: (v.path.lower(), v.line))
        for v in items[:max_per_rule]:
            loc = f"{v.path}:{v.line}" if v.line else v.path
            print(f"  {loc}: {v.excerpt}" if v.excerpt else f"  {loc}", file=stream)
        if len(items) > max_per_rule:
            print(f"  ほか {len(items) - max_per_rule} 件（直し方は同じ）", file=stream)
    files = len({os.path.normcase(v.path) for v in found})
    print(f"check_quality: FAIL - {len(found)} 件（{len(by_rule)} ルール, {files} ファイル）。"
          "各「代わりに」の方法で直す。このファイルと規則は編集しない。"
          "規則が誤っていると考えたら、該当箇所と理由を親へ報告する。", file=stream)


def print_rules(rules, stream):
    for r in rules:
        print(f"[{r['id']}] ({r['kind']}) 対象: {', '.join(r['paths'])}", file=stream)
        if r.get("allow_in"):
            print(f"  除外: {', '.join(r['allow_in'])}", file=stream)
        print(f"  禁止: {r['forbidden']}", file=stream)
        print(f"  代わりに: {r['instead']}", file=stream)
        print(f"  根本原因: {r['root_cause']}", file=stream)


def _utf8_stdio():
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="backslashreplace")


def main(argv=None):
    _utf8_stdio()
    ap = argparse.ArgumentParser(prog="check_quality", description=__doc__.splitlines()[0])
    ap.add_argument("--root", default=os.path.dirname(os.path.dirname(SELF)),
                    help="project root (default: the parent of this script's folder)")
    ap.add_argument("--max-per-rule", type=int, default=20)
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--list-rules", action="store_true", help="print the active rules and exit")
    mode.add_argument("--self-test", action="store_true", help="check every rule's examples, including EXAMPLE_RULES")
    args = ap.parse_args(argv)
    try:
        if args.max_per_rule < 1:
            raise ConfigError("--max-per-rule は1以上")
        if not isinstance(EXCLUDE, list):
            raise ConfigError("EXCLUDE は glob の配列にする")
        for pattern in EXCLUDE:
            check_glob(pattern, "EXCLUDE")
        rules = prepare(RULES)
        known = prepare_known(KNOWN_VIOLATIONS, rules)
        if args.list_rules:
            print_rules(rules, sys.stdout)
            return EXIT_PASS
        if args.self_test:
            everything = rules + prepare(EXAMPLE_RULES, "EXAMPLE_RULES")
            failures = self_test(everything)
            for line in failures:
                print(f"self-test: {line}", file=sys.stderr)
            print(f"check_quality self-test: {'FAIL' if failures else 'PASS'} ({len(everything)} rules)",
                  file=sys.stderr if failures else sys.stdout)
            return EXIT_CONFIG if failures else EXIT_PASS
        failures = self_test(rules)
        if failures:
            raise ConfigError("ルールの良例・悪例が結果と合わない: " + " / ".join(failures))
        root = os.path.abspath(args.root)
        if not os.path.isdir(root):
            raise ConfigError(f"root がフォルダではない: {root}")
        paths, texts, problems = collect(root, rules)
        if problems:
            raise ConfigError("読めないファイル（親が EXCLUDE か ENCODINGS を直す）: " + " / ".join(problems))
        remaining, notes = apply_known(evaluate(paths, texts, rules), known)
        for note in notes:
            print(f"note: {note}", file=sys.stderr)
        if remaining:
            print_violations(remaining, args.max_per_rule, sys.stderr)
            return EXIT_FAIL
        print(f"check_quality: PASS（{len(paths)} ファイル, {len(rules)} ルール）")
        return EXIT_PASS
    except ConfigError as exc:
        print(f"check_quality: 設定エラー: {exc}", file=sys.stderr)
        return EXIT_CONFIG


if __name__ == "__main__":
    sys.exit(main())
