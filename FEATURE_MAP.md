# SheetMahjong 機能の地図

ローカルの確認は `python -I -B scripts/drive.py run smoke`。Node.jsと `npm ci` で導入した依存関係が必要。観測結果は `.verify/runs/` に保存する。

| 機能 | 表示・出力 | 到達手順 | 操作対象 | コード |
| --- | --- | --- | --- | --- |
| ロビー | 人間の準備完了数 | 各自の卓で「準備完了」を確定 | `READY`、R2に準備数 | `src/core/game/`、`src/application/table-layout.ts` |
| 打牌 | 手牌・ツモ牌・河 | 配牌後に合法手から牌を選ぶ | `DISCARD` | `src/core/game/`、`src/application/` |
| 和了・リーチ | 役・翻・符、供託、本場 | ツモまたは打牌への応答で合法手を選ぶ | `TSUMO`、`RON`、`DISCARD` | `src/core/game/`、`src/core/scoring/` |
| 鳴き | 副露、嶺上牌、槓ドラ | 打牌への応答または自分のツモ後に合法手を選ぶ | `CHI`、`PON`、`MINKAN`、`ANKAN`、`KAKAN`、`PASS` | `src/core/game/` |
| 局・対局の結果 | 和了・流局、連荘、順位、最終スコア | `npm run simulate -- 2` | `HAND_RESULT`、`MATCH_RESULT` | `src/core/game/`、`src/transport/local/`、`scripts/simulate.ts` |
| GAS通信試験の準備 | Probe same・Probe cross | 試験用GASのエディタから管理者が実行 | `sheetMahjongInstallProbe` | `src/gas/`、`scripts/build.mjs` |
| GASでの受付 | 受付回数・共通連番 | 試験シートのB2で送信候補を選ぶ | `B2`、`sheetMahjongProbeOnEdit` | `src/gas/` |
| GASでの再同期 | 確定した受付回数 | 試験用GASのエディタから管理者が実行 | `sheetMahjongResyncProbe` | `src/gas/` |
| 対局の管理 | 管理シートの状態・エラー、操作記録 | シートBのメニュー「SheetMahjong」 | `sheetMahjongSetup`・`sheetMahjongNewMatch`・`sheetMahjongResync`・`sheetMahjongAbort` | `src/gas/match.ts`、`scripts/build.mjs` |
| シートでの対局 | 四方向の席、中央の局情報、本人の手牌、河・副露、局結果・最終結果 | 自分の専用ファイルの卓でR4を選び、R6で確定 | `sheetMahjongOnEdit`、R4・R6、R7に受付結果 | `src/gas/match.ts`、`src/application/action-labels.ts`、`src/application/table-layout.ts` |
| 4人対戦・混成対局 | 専用ファイルごとの合法手、鳴きの応答、再同期 | 管理者が人間1〜4人のファイルを登録し、「新規対局」を選ぶ | `sheetMahjongSetup`・`sheetMahjongNewMatch`・`R4`・`R6` | `src/gas/match.ts`、`src/gas/match-random.ts`、`src/application/player-view.ts` |

```mermaid
stateDiagram-v2
    [*] --> LOBBY
    LOBBY --> WAITING_DISCARD: 全員が準備完了し席順決定と配牌
    WAITING_DISCARD --> WAITING_REACTIONS: 打牌または加槓
    WAITING_DISCARD --> WAITING_DISCARD: 暗槓後の嶺上ツモ
    WAITING_REACTIONS --> WAITING_DISCARD: 次席のツモまたは副露成立
    WAITING_DISCARD --> HAND_RESULT: ツモ和了または九種九牌
    WAITING_REACTIONS --> HAND_RESULT: ロン和了または流局
    HAND_RESULT --> WAITING_DISCARD: 連荘または親交代で次局を配牌
    HAND_RESULT --> MATCH_RESULT: 終局条件を満たして最終精算
    MATCH_RESULT --> [*]
```

実シートでの試験手順は [GAS通信試験](docs/DEPLOYMENT.md)。自動smokeはローカルの局進行とGASモックを実行する。
