# SheetMahjong

Googleスプレッドシートで遊ぶ日本式四人リーチ麻雀です。人間1〜4人がそれぞれの専用ファイルから操作し、空席はCPUが埋めます。東風戦と半荘戦に対応します。

![自分の手牌が下、4人の河が中央、操作欄が右にある麻雀卓の表示例](docs/assets/table-preview.png)

画像はサンプル対局をローカルで描画した表示例です。

## すぐ試す

Node.js 24 以上と npm があれば、CPU4人の東風戦と半荘戦を各1回実行できます。結果は局数・打牌数・和了数などの集計として端末に表示されます。

```powershell
npm ci
npm run simulate -- 2
```

## Googleスプレッドシートで遊ぶ

非公開の管理用スプレッドシートに Apps Script を紐付け、参加者ごとに専用のスプレッドシートを1つ用意します。管理者が登録と対局開始を行い、各参加者は自分の「卓」で **R4** から操作を選び、**R6** にチェックを入れます。[初回セットアップと対局手順](docs/DEPLOYMENT.md#m3m4-スプレッドシート対局a方式)

従来版ではGoogle Sheets上での対CPU操作の報告があります。現在の4人対戦は、GASを模した自動テストで最終結果まで確認しています。最新の卓での4アカウント対戦とスマートフォン実機での操作確認は未実施です。

## 開発と検証

追加で Python 3.9 以上を用意すると、型検査、テスト、ビルド、シミュレーションをまとめて実行できます。

```powershell
python -I -B scripts/check.py
python -I -B scripts/drive.py run smoke
```

- [仕様書](docs/SPECIFICATION.md)
- [機能の地図](FEATURE_MAP.md)
- [開発状況](docs/PROGRESS.md)
- [構成と情報秘匿](docs/ARCHITECTURE.md)

## ライセンス

[MIT License](LICENSE)
