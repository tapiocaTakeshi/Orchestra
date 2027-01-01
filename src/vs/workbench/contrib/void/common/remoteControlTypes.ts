/*--------------------------------------------------------------------------------------
 *  Copyright 2025 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// Orchestra Mobile リモートコントロールのプロトコル。
//
// LAN の HTTP サーバはメインプロセス (vs/code/electron-main/orchestraMobileRemoteControl.ts)
// が持ち、トークンとアカウントの確認を済ませたリクエストだけを IPC でワークベンチへ渡す。
// ワークベンチ側 (electron-sandbox/remoteControl.contribution.ts) がチャット・カンバン・
// Division などのサービスを実際に操作して応答を返す。
//
// モバイル側の `src/api/types.ts` はこのファイルに対応する。形を変えたら
// PROTOCOL_VERSION を上げ、モバイル側も合わせること。

export const REMOTE_CONTROL_PROTOCOL_VERSION = 1;

/** vs/code 側からはこのファイルを import できないので、同じ文字列を向こうにも書いてある */
export const REMOTE_CONTROL_IPC_READY = 'vscode:orchestraRemote:ready';
export const REMOTE_CONTROL_IPC_REQUEST = 'vscode:orchestraRemote:request';
export const REMOTE_CONTROL_IPC_RESPONSE = 'vscode:orchestraRemote:response';
/** invoke: RemoteSession をすぐ更新して RemoteGatewayStatus を返す (`/remote-control` 用) */
export const REMOTE_CONTROL_IPC_ANNOUNCE = 'vscode:orchestraRemote:announce';
/** invoke: ペアリングリンクをクリップボードへコピーする */
export const REMOTE_CONTROL_IPC_COPY_PAIRING_LINK = 'vscode:orchestraRemote:copyPairingLink';

export type RemoteControlHttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** メイン → ワークベンチ */
export type RemoteControlIpcRequest = {
	id: string;
	method: RemoteControlHttpMethod;
	path: string;
	query: Record<string, string>;
	body: unknown;
};

/** ワークベンチ → メイン */
export type RemoteControlIpcResponse = {
	id: string;
	status: number;
	body: unknown;
};

// ---------------------------------------------------------------------------
// 設定
// ---------------------------------------------------------------------------

export const REMOTE_CONTROL_SETTING_ALLOW_CHAT = 'orchestra.remoteControl.allowChat';
export const REMOTE_CONTROL_SETTING_ALLOW_KANBAN_EDIT = 'orchestra.remoteControl.allowKanbanEdit';
export const REMOTE_CONTROL_SETTING_ALLOW_PROJECT_EDIT = 'orchestra.remoteControl.allowProjectEdit';
export const REMOTE_CONTROL_SETTING_ALLOW_COMMANDS = 'orchestra.remoteControl.allowCommands';

// ---------------------------------------------------------------------------
// レスポンスの形 (モバイルの src/api/types.ts と同じ)
// ---------------------------------------------------------------------------

export type RemoteIdeInfo = {
	protocolVersion: number;
	appName: string;
	version: string;
	workspaceName: string;
	workspaceFolders: string[];
	uiLanguage: string;
};

export type RemoteChatMessage = {
	role: 'user' | 'assistant' | 'tool' | 'system' | 'checkpoint' | 'interrupted';
	text: string;
	toolName?: string;
	/** モデルの思考 (assistant のうち、思考があるものだけ)。長ければ途中で切る */
	reasoning?: string;
};

/** 目標ループの進め方。PC のチャット欄の「ループ」と同じ設定 (divisionGoalLoopMode) */
export type RemoteGoalLoopMode = 'auto' | 'confirm';

/**
 * ツール承認ではなく、フローのレビューで止まっているときの中身。
 * goal-loop は「毎回確認」で未達のラウンドが終わったとき。承認 = 次のラウンドへ、却下 = ここで止める。
 */
export type RemotePendingReview = {
	flowRole: string;
	title: string;
	content: string;
	/** 終わったラウンド (goal-loop) / タスク (それ以外) の数 */
	completed: number;
	total: number;
	/** レビューする成果物 (マーケットリサーチ・仕様書・デザインなど)。全文は GET /api/chat/review、編集は POST /api/chat/approve の editedOutputs */
	outputs?: { role: string; mdFileName: string }[];
	/** content が長くて途中で切ってある */
	contentTruncated?: boolean;
};

/** GET /api/chat/review: 承認待ちの成果物の全文 */
export type RemoteReviewOutputs = {
	flowRole: string;
	title: string;
	outputs: { role: string; mdFileName: string; mdFilePath: string; content: string }[];
};

/**
 * .division の下の文書 (GET /api/documents)。マーケットリサーチ (market-research.md、以前の paper.md も)・
 * 仕様書 (specification.md)・デザイン (design/*.html)・各ロールの成果物 (*.md)。path はワークスペースからの相対パス。
 */
export type RemoteDocumentKind = 'market-research' | 'specification' | 'design' | 'output';
export type RemoteDocument = { path: string; name: string; kind: RemoteDocumentKind; size: number; mtime: number };
export type RemoteDocumentContent = { path: string; content: string; size: number; mtime: number };

/** Division Project 承認モード: Leader のワークフロー案 (図にして承認・編集する) */
export type RemotePendingWorkflow = {
	/** DivisionWorkflow (common/divisionWorkflow.ts): nodes / edges */
	workflow: import('./divisionWorkflow.js').DivisionWorkflow;
	input: string;
	leader?: string;
};

export type RemoteChatState = {
	threadId: string;
	messages: RemoteChatMessage[];
	/** いまの計画のタスクと進み具合 (無ければ空)。古い IDE は返さない */
	tasks?: import('./taskList.js').TaskGroup[];
	isRunning: boolean;
	awaitingApproval: boolean;
	/** 止まっている理由がフローのレビューなら、その中身。ツール承認なら null */
	pendingReview: RemotePendingReview | null;
	/** 止まっている理由が Leader のワークフロー案なら、その案 (POST /api/chat/workflow で答える) */
	pendingWorkflow?: RemotePendingWorkflow | null;
	/** 目標ループの設定。チャットのモデルが Division API でない (ループが無い) ときは null */
	goalLoopMode: RemoteGoalLoopMode | null;
	error?: string;
};

export type RemoteThreadSummary = {
	threadId: string;
	title: string;
	lastModified: string;
	messageCount: number;
};

/** `/remote-control` で同期中のスレッド。GET /api/state の remoteSession */
export type RemoteSessionInfo = {
	threadId: string;
	title: string;
	/** 同期した時刻 (ms)。変わったらモバイルは「同期された」と知らせる */
	syncedAt: number;
};

export type RemoteDivisionProject = {
	projectId: string;
	name: string;
	agents: { role: string; provider: string; model: string }[];
	isActive: boolean;
};

export type RemoteDivisionState = {
	projects: RemoteDivisionProject[];
	activeProjectIds: string[];
	configPath: string | null;
	hasProject: boolean;
};

export type RemoteFileEntry = {
	name: string;
	isDirectory: boolean;
	/** ワークスペースルートからの相対パス ('/' 区切り) */
	path: string;
};
