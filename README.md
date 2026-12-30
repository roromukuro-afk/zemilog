# ゼミログ

自主ゼミ専用の録音・文字起こし・知識整理アプリです。スマホのブラウザーで開いて使います（ホーム画面に追加できるPWA）。
録音・文献・メモはすべて端末のブラウザー内に保存され、サーバーはありません。

## できること

| やりたいこと | 場所 |
|---|---|
| 研究テーマを親子ページで管理（段数の制限なし、移動・並べ替え・状態） | テーマ |
| 長時間録音。数秒ごとに保存し、落ちても次回起動時に復旧 | 録音 |
| 録音中のしおり・メモ・板書の写真・見ている文献の記録（時刻つき） | 録音 |
| 全文文字起こしと話者分離。名前を付けた人の声を覚え、次回から自動で名前を付ける | 録音の詳細 |
| 不自然な箇所の指摘と修正。直した語を覚え、同じ誤りと次回以降に反映 | 録音の詳細 / 設定 > 学習 |
| 論文・PDF・Word・画像・リンクの管理。DOI/arXiv/ISBNから書誌情報を取得、BibTeX入出力 | 文献 |
| 論点・主張・根拠・反論・決定・宿題の木に整理 | 論点 |
| 回やテーマをまたいだ用語のネットワーク | つながり |
| 議事録・レジュメ・研究ノート・スライド・次回の進行案（Word / PowerPoint / PDF / Markdown） | 資料 |
| 発言・メモ・PDF本文などの横断検索 | 検索 |

## スマホで使うには

マイクは `https://` で開いたページでしか使えません。静的ファイルを置ける場所ならどこでも動きます。

```bash
npm install
npm run build      # dist/ ができる
```

- **GitHub Pages**: このリポジトリをGitHubに置き、Settings > Pages > Source を「GitHub Actions」にすると、push のたびに公開されます（`.github/workflows/pages.yml`）。
- **Cloudflare Pages / Vercel / Netlify**: ビルドコマンド `npm run build`、出力先 `dist`。

開いたら、ブラウザーのメニューから「ホーム画面に追加」してください。ブラウザーによるデータの自動削除を受けにくくなります。

## 文字起こしの方法

| | 端末内で処理（初期設定） | Gemini |
|---|---|---|
| 費用 | 無料 | Googleの料金（無料枠あり） |
| 音声の送信 | しない | Googleへ送信 |
| 準備 | 音声モデル約257MBを一度ダウンロード | APIキー |
| 精度 | 日常語は良好、専門用語は誤りやすい | より高い |

論点整理・校正・資料作成は、Claude か Gemini のAPIキーを登録するとAIが行います。未登録でも、手がかり語にもとづく下書きが使えます。
APIキーは端末のブラウザーに保存され、バックアップには含まれません。**共用の端末では登録しないでください。**

## 知っておいてほしい制約

- **iPhone / iPad では、画面を消す・別のアプリに切り替えると録音が止まります。** iOSがWebページのマイクを止めるためで、Webアプリからは回避できません。
  - 録音中は「ポケットモード」で画面を点けたまま黒くしてください。
  - 画面を消して録りたいときは、標準の「ボイスメモ」で録音し、あとから取り込んでください。
  - 止まった区間は時刻つきで記録し、画面に戻ると自動で再開します。
- **Android の Chrome** は、画面を消しても録音が続く設計です。機種の省電力設定によっては止まるため、長時間使う前に試してください。
- データは端末ごとに独立しています。別の端末へは、設定 > データ の書き出し・読み込みで移します。
- 旧形式の Word（.doc）は保存のみで、表示と検索には .docx が必要です。

## 開発

```bash
npm run dev         # 開発サーバー
npm test            # 単体テスト
npm run build && npm run e2e   # 画面テスト（Chromium）
```

端末内エンジンを Node で確かめるには、モデルを置いたフォルダーと16kHzのWAVを渡します。

```bash
npx tsx scripts/engine-check.mts <モデルのフォルダー> <音声.wav>
```

| 場所 | 役割 |
|---|---|
| `src/rec/` | 録音（分割保存・中断検出・復旧）と再生 |
| `src/engine/` | 端末内の音声認識と話者分離（Web Worker） |
| `src/ai/` | 文字起こしの進行管理、Gemini / Claude 連携、論点・用語・資料 |
| `src/lib/` | 修正の学習、文献、ファイル、書き出し |
| `src/db/` | IndexedDB の定義、バックアップ |
| `src/ui/` | 画面 |

## 使用しているモデル

- 音声認識: [SenseVoiceSmall](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)（FunASR Model License、出典の明記が必要）
- 話者区間の検出: [pyannote/segmentation-3.0](https://huggingface.co/pyannote/segmentation-3.0)（MIT）
- 声の特徴: [3D-Speaker CAM++](https://github.com/modelscope/3D-Speaker)（Apache-2.0）

ONNX版は [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) の配布物を、利用者の端末が Hugging Face から直接取得します。
