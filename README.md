# 🎵 Orchestra

<div align="center">
	<img
		src="void_icons/orchestra_icon_nonbackground.png"
	 	alt="Orchestra"
		width="300"
	 	height="300"
	/>
  <br />
  <p><strong>最強のマルチエージェントを搭載した次世代 AI IDE</strong></p>
</div>

---

**Orchestra** は、[Division API](https://api.division.he-ro.io) を搭載したAIエージェント統合型IDEです。
1つのプロンプトを送信するだけで、Orchestraのマルチエージェント・オーケストレーションが「検索」「プロンプト設計」「コーディング」「レビュー」といった各タスクに最適なAIモデル（Claude, GPT-4, Gemini, Perplexity等）を自動で割り当て、最高品質のコードを生成します。

## ✨ 主な機能 (Features)

- 🧠 **Division API 統合** — Anthropic, Google, OpenAI, Perplexity, xAI, DeepSeekなど、**6プロバイダー・38以上の最新LLM**をシームレスに利用可能。
- 🎭 **役割ベースのマルチエージェント** — ロールは **リーダー・サーチャー・リサーチャー・ライター・デザイナー・コーダー・レビュアー** の 7 つ。設定でロールごとにモデルを割り当てます。
  - `Leader`: タスク分解・統括 / `Searcher`: Web 検索・既存ファイルの調査 / `Researcher`: 深い調査・アイデア出し
  - `Writer`: 文章・仕様書 / `Designer`: UI デザイン (HTML) / `Coder`: 実装 / `Reviewer`: レビュー
- 🗺️ **ワークフロー** — Division Project では、Leader の計画を**ワークフロー図**にして `.division/workflow.json` に保存します (承認モードでなくても保存)。チャットの図で編集でき、ノードは「ロール」「承認」「for ループ」「while ループ」「ループ終了」「並列」。`.division/workflow.json` をエディタで開くと JSON ではなく Dify 風のキャンバス (GUI) で表示されます。ドット背景のボードをドラッグ / ホイールで移動、Ctrl+ホイールでズーム、ノードはドラッグで配置、右端の ● をドラッグして別のノードにつなぐ / クリックでブロック一覧から追加、接続の中央の + で間に挿入、Delete で削除。ノードを選ぶと右側のパネルで編集でき、ループはグループ枠で表示、左下にズーム・全体表示・整列、右下にミニマップがあります。保存は Ctrl+S。テキストで見たいときは「JSON で開く」(または「エディターを開き直す」) を使います。
  - **繰り返しと目標はワークフローの中で設定します。** while ループに目標を書くと、達成するまで (最大 1〜10 回) 中のステップを繰り返し、毎回の前に Leader が判定します。for ループは決まった回数繰り返します。以前の入力欄の「ループ」設定 (目標ループ) はなくなりました。
  - 並列ノードから出た分岐は同時に実行し、出力はステップの順に表示します。
- ✅ **承認モード** — 設定の Division タブ先頭のスイッチで切り替えます (チャットとクラウドエージェントで共通)。オンにすると、Leader のワークフロー案と、各ロールの成果物 (`.division/*.md`、デザインは `.division/design/`) で止まり、内容を編集してから承認するとその内容で次へ進みます。
- ☁️ **クラウドでもローカルと同じ文書** — クラウドエージェントの Division Project もワークフロー (`.division/workflow.json`)・マーケットリサーチ・仕様書・デザインをサンドボックスに書きます。セッションの見出しの「文書」から、ローカルのファイルと同じエディタ (workflow.json は図のエディタ、デザインは HTML) で開いて編集でき、保存するとサンドボックスに書き込まれます。ワークフロー案の図もサンドボックスの workflow.json そのもので、エディタで直した内容がそのまま承認・実行されます。
- 🎯 **目的を失わない (ドリフト防止)** — AI が修正を重ねても当初の目的から離れないように、Division Project は最初の依頼から目的 `.division/goal.md` を作り、最上位の基準として全ロールに渡します (AI は変更せず、変えるのはユーザーだけ)。マーケットリサーチ・仕様書・デザインを更新するたびに、何を・なぜ変えたかを `.division/changes.md` に記録し、coder が実装する前に Reviewer が各文書を目的と比べます (ドリフト検証)。目的から離れていれば実装を止め、`.division/drift.md` の指摘を見て承認する (そのまま実装) か、チャットで直し方を送る (計画からやり直す) かを選べます。仕様書どおりでも、仕様書そのものが目的からずれていれば正しくない、という考え方です。
- 🎬 **はじめて開いたときのチュートリアル** — 初回起動の「Orchestra へようこそ」の次のページ (「次へ」で進む「Orchestra の使い方」) に、依頼 → ワークフロー (`.division/workflow.json`) → マーケットリサーチ (`.division/market-research.md`。市場規模・競合・ターゲットユーザー・価格・トレンドを出典付きで) と仕様書 (`.division/specification.md`) → デザイン (`.division/design/`) → 承認・編集 の流れを見せるアニメーションがあります。前へ / 一時停止 / 次へ で操作できます。IDE のウェルカム画面とチャットの初期画面は元のままです。
- ⚡ **自律型エージェントモード** — AIエージェントがファイル編集、ターミナルコマンド実行、プロジェクト管理からコードの実行まで自律的に行います。
- � **インライン・コンテキスト追加** — チャットの文章中に `@` を入力するだけで、特定のファイルやフォルダ、シンボルを文脈（コンテキスト）として簡単にプロンプトへ追加できます。
- ✅ **計画チェックリスト (update_plan)** — [OpenAI Codex](https://github.com/openai/codex) の `update_plan` と同じく、複数ステップの作業ではエージェントが最初に計画を立て、「完了 / 作業中 / 未着手」を更新しながら進めます。ローカルでもクラウドでも会話の中にライブのチェックリストとして表示され、最新の計画は開いたまま、それ以前の更新は 1 行に畳まれます。
- 📌 **タスク一覧を常に表示** — 会話を開いているあいだ、いまの計画のタスクと進み具合を右の列にいつも出します (Division Project のロールごとのタスクと、作業中のエージェントの `update_plan`)。変更パネルを開くとその上に並び、ウィンドウが狭いときは会話の上の帯になります。スマホ (Orchestra Mobile) にも同じ一覧が届きます。
- 🩹 **apply_patch** — [OpenAI Codex](https://github.com/openai/codex) と同じパッチ形式 (`*** Begin Patch` 〜 `*** End Patch`) で、複数ファイルの追加・変更・削除・名前変更を 1 回でまとめて行えます。どこか 1 か所でも当てはまらなければ何も変更しない「全部か無しか」方式で、空白や全角記号の違いはある程度吸収します。IDE では通常の編集と同じく差分として表示され、承認・取り消しができます。
- 🌐 **ブラウザ操作 (browser_use)** — エージェントが Vercel の [agent-browser](https://agent-browser.dev) で実際のブラウザ (Chrome) を操作します。ページを開く・クリック・入力・選択・キー操作・スクロール・戻る/進む・ダイアログへの応答ができ、毎回「アクセシビリティツリー (操作できる要素に `ref=e3` のような参照付き) + ページ本文」を受け取って次の操作を決めます。チャットには操作ごとにスクリーンショットが表示されます。開発中のアプリ (`localhost:3000` など) の動作確認に使えます。ブラウザは普段のプロファイルとは別のログアウト状態で開き、開けるのは http(s) だけです。操作は承認制 (設定で「browser」を自動承認にもできます)。Chrome が見つからないときはコマンド「Orchestra: Install Browser for Agent」で Chrome for Testing をダウンロードできます。設定: `orchestra.browserUse.headless` (ウィンドウを出さない)、`orchestra.browserUse.executablePath`、`orchestra.browserUse.localhostOnly` (agent-browser のドメイン制限で localhost 以外を遮断)、`orchestra.browserUse.agentBrowserPath`。
- 🎥 **スクリーンショットと録画** — エージェントが、作った画面を画像や動画で会話の中に出します。クラウドではサンドボックスのブラウザで撮影し (`screenshot` / `record_video` / `share_media`)、ローカルでは `browser_use` の `record_start` / `record_stop` で操作の様子を録画します。画像は押すと拡大、動画はその場で再生でき、どちらも名前を付けて保存できます。ローカルの録画には [ffmpeg](https://ffmpeg.org) が必要です (macOS: `brew install ffmpeg`、Windows: `winget install ffmpeg`)。
- 🎼 **オーケストラボット** — アプリ内のアシスタントです。画面にいつもいるキャラクターをマウスでつかんで好きな場所へ動かせ、クリックするとその場で会話できます。会話の見出しのボタンで、右側に固定したパネルにも切り替えられます (コードの画面と幅の狭いウィンドウでは、エディタを隠さないようキャラクターで表示)。使い方や、プロジェクト・カンバン・クラウドエージェントの状況を聞けるほか、エージェントの起動・追加指示・停止も頼めますが、ボットは提案するだけで、ボタンを押すまで実行しません。使うモデルと表示のしかた (キャラクター / 右側のパネル / 表示しない) は、会話の ⚙ か設定の「オーケストラボット」で切り替えられます (モデルの「自動」は Division サーバーの既定)。サイドバーの「オーケストラボット」からも開けます。
- 🗜️ **自動コンパクション** — [OpenAI Codex](https://github.com/openai/codex) と同じく、ローカルでもクラウドでも会話が長くなると、エージェントがそれまでの経緯 (進み具合・決めたこと・変えたファイル・テスト結果・うまくいかなかった方法・次の一手) を要約し、古い手順の代わりにその要約を読んで作業を続けます。ユーザーの指示文と計画は原文のまま残ります。画面には「ここまでの経緯を要約しました」と表示され、押すと要約を読めます。チャット欄やクラウドエージェントの追加指示欄に `/compact` と送れば、いつでも手動で要約できます (Codex と同じ)。
- ⌨️ **Codex 風のチャット操作** — 入力欄に `/` と打つとコマンドの候補 (`/compact` 会話の要約・`/init` AGENTS.md の作成・`/remote-control`) が出ます (↑↓ で選択、Enter で実行、Tab で入力)。入力欄の下には残りコンテキストの目安 (「残り 82%」) を、作業中は経過時間と止め方 (「12秒 · Esc で中断」) を表示します。
- 📜 **AGENTS.md 対応** — [OpenAI Codex](https://github.com/openai/codex) などと同じ `AGENTS.md` 規約に対応。ワークスペース直下の `AGENTS.md`（ローカル用の `AGENTS.override.md` があればそちらを優先、合計 32 KiB まで）を ローカルのエージェントとクラウドエージェントの両方が自動で読み込み、ビルド・テスト手順やコーディング規約に従って作業します。サブフォルダの `AGENTS.md` はそのフォルダ以下に適用され、より深い階層の指示が優先されます。
- �🔄 **VS Code完全互換** — 拡張機能、デバッグ、Git連携など、使い慣れたVS Codeの機能をそのまま利用可能です。
- 🤖 **エージェントの画面 (クラウド / ローカル)** — Orchestra を開くと、IDE ではなくエージェントの画面が前面に出ます (T3 Code・Claude Code・Codex のデスクトップアプリのような形)。左にスレッドの一覧、中央に会話と入力欄、右に変更ファイルと差分。エージェントをクラウドのサンドボックスで動かすか手元の PC で動かすかは入力欄の **☁ クラウド / 🖥 ローカル** のスイッチ (`Ctrl+Alt+U`) で選ぶだけで、画面は同じまま中央の会話だけが入れ替わり、どちらのスレッドも同じ一覧に並びます。自分でコードを触りたいときは `</>` ボタン (`Ctrl+Alt+E`) で通常の VS Code と同じ「コードの画面」に切り替えられ、ファイルを開けば自動で切り替わります。詳しくは [docs/agent-mode.md](./docs/agent-mode.md)。

## 🚀 Division API について

Orchestraの頭脳である **Division API** (`https://api.division.he-ro.io`) は、Leader AI (Gemini 2.5 Flash等) がユーザーの指示を解析・タスク分解し、7 つのロールに並行・順次処理させるオーケストレーションシステムです。プロジェクトのワークフロー (ループ・並列・承認) どおりに実行することもできます。

利用可能なモデル一覧やMCP（Model Context Protocol）連携の詳細などについては、[DIVISION-API.md](./DIVISION-API.md) をご参照ください。

## 🛠 開発者向けガイド (For Developers)

Orchestraは [Void Editor](https://github.com/voideditor/void) (VS Codeのフォーク) をベースに開発されています。
コードベースの構造やアーキテクチャについては、[VOID_CODEBASE_GUIDE.md](./VOID_CODEBASE_GUIDE.md) をご確認ください。

### 開発の始め方 (Getting Started)

Orchestraの開発環境を構築・起動する手順は以下の通りです：

1. **依存関係のインストール**

   ```bash
   npm install
   ```

2. **コンパイルとビルド**
   コアモジュールやTypeScriptファイルのビルドを行います。（初回は数分かかります）

   ```bash
   npm run compile
   ```

3. **Orchestra の起動**
   コンパイル完了後、VS Codeの「実行とデバッグ (Run and Debug)」パネルから `VS Code (Debug Observables)` ターゲットを選択して実行するか、以下のスクリプトを使用して起動します。
   ```bash
   ./scripts/code.sh
   # Windows: .\scripts\code.bat
   ```

## 📜 ライセンス (License)

このプロジェクトは [MIT License](./LICENSE.txt) の下で公開されています。（コアとなるVS Codeの部分については [LICENSE-VS-Code.txt](./LICENSE-VS-Code.txt) および [ThirdPartyNotices.txt](./ThirdPartyNotices.txt) を併せてご参照ください）
