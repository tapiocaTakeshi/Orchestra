/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// Orchestra の画面は「エージェントの画面」1 つだけ (左: スレッド一覧 / 中央: 会話と入力欄 / 右: 変更)。
// クラウドで動かすときも手元 (ローカル) で動かすときも同じ画面を使い、違うのは
// 「エージェントがどこで動くか (実行環境)」だけ。このファイルは、その実行環境の型と ID 群。
// 状態は agentWorkspaceService.ts、コマンドとタイトルバーは orchestraUiMode.ts。
// React 側やウォーターマーク側から import の順序を気にせず参照できるよう、型と ID だけをここに切り出している
// (actionIDs.ts と同じ理由)。このファイルは実行時の依存を持たない。

// 'cloud': クラウドのサンドボックスで動くエージェント (並列に何個でも任せられる)。
// 'local': 手元のワークスペースで動くエージェント。
export type AgentEnv = 'cloud' | 'local';

/**
 * 保存されている値・設定値 → 実行環境。'local' (と、以前の「上級者モード」の値 'pro') 以外は、
 * 未設定・不正値・廃止した 'agent' / 'simple' を含めてすべて 'cloud'。
 */
export const parseAgentEnv = (raw: unknown): AgentEnv =>
	raw === 'local' || raw === 'pro' ? 'local' : 'cloud';

// 最初に手前に出す実行環境の既定値。切り替えた結果は設定ファイルではなくストレージに覚える (agentWorkspaceService.ts)。
export const ORCHESTRA_UI_MODE_SETTING = 'orchestra.ui.mode';
// 今手前に出ている実行環境 ('cloud' | 'local')
export const ORCHESTRA_UI_MODE_CONTEXT_KEY = 'orchestra.uiMode';
// エージェントの画面が前面にあるあいだ true (false = コードの画面が前面)
export const ORCHESTRA_AGENT_VIEW_VISIBLE_CONTEXT_KEY = 'orchestra.agentViewVisible';

// エージェントが動いている間 true (LLM の生成中・ツール実行中)。「止める」コマンドの出し分けに使う。
export const ORCHESTRA_AGENT_RUNNING_CONTEXT_KEY = 'orchestra.agentRunning';
// エージェントがユーザーの承認 (ツール実行の許可・フローのレビュー) を待っている間 true。
export const ORCHESTRA_AGENT_AWAITING_CONTEXT_KEY = 'orchestra.agentAwaitingUser';

// 実行環境をローカルにして、エージェントの画面を前面に出す
export const ORCHESTRA_UI_SET_LOCAL_MODE_ACTION_ID = 'orchestra.ui.setLocalMode';
// 以前の「上級者モードに切り替える」の ID。キーバインドやリモート操作が使っているかもしれないので、別名として残す
export const ORCHESTRA_UI_SET_PRO_MODE_LEGACY_ACTION_ID = 'orchestra.ui.setProMode';
// 実行環境をクラウドにして、エージェントの画面を前面に出す。
// 引数 { newAgent: true } なら新しいスレッドの入力欄を開き、{ sessionId } ならそのクラウドエージェントを選ぶ
export const ORCHESTRA_UI_SET_CLOUD_MODE_ACTION_ID = 'orchestra.ui.setCloudMode';
// クラウド ⇄ ローカルを入れ替える (タイトルバーのスイッチ)
export const ORCHESTRA_UI_TOGGLE_MODE_ACTION_ID = 'orchestra.ui.toggleMode';
// エージェントの画面 ⇄ コードの画面 (エディタ・ファイル一覧・ターミナル)
export const ORCHESTRA_UI_TOGGLE_CODE_VIEW_ACTION_ID = 'orchestra.ui.toggleCodeView';
// エージェントの画面を前面に出す (実行環境は今のまま)
export const ORCHESTRA_UI_SHOW_AGENT_VIEW_ACTION_ID = 'orchestra.ui.showAgentView';
// 今の実行環境で新しいスレッドを始める (エージェントの画面を前面に出し、入力欄にフォーカスする)
export const ORCHESTRA_UI_NEW_THREAD_ACTION_ID = 'orchestra.ui.newThread';

export const ORCHESTRA_UI_TOGGLE_FILES_ACTION_ID = 'orchestra.ui.toggleFiles';
export const ORCHESTRA_UI_TOGGLE_TERMINAL_ACTION_ID = 'orchestra.ui.toggleTerminal';
// 以前は「右のチャットを表示 / 隠す」。今はローカルのエージェントを前面に出す (もう一度押すとコードの画面)
export const ORCHESTRA_UI_TOGGLE_CHAT_ACTION_ID = 'orchestra.ui.toggleChat';

// 動いているエージェントを全部止める / 承認待ちのエージェントのところへ移動する
export const ORCHESTRA_AGENT_STOP_ACTION_ID = 'orchestra.agent.stopAll';
export const ORCHESTRA_AGENT_SHOW_PENDING_ACTION_ID = 'orchestra.agent.showPending';

// ホーム画面の「例」ボタン等から、文字列を 1 つ渡してローカルのエージェントに送る。引数: userMessage (string)
export const ORCHESTRA_CHAT_SEND_PROMPT_ACTION_ID = 'orchestra.chat.sendPrompt';
