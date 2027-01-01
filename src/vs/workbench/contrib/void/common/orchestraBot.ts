/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// オーケストラボット (アプリ内アシスタント) の型と変換。Division API の POST /api/bot/chat に合わせる。
// 会話はサーバーに残らないので、毎回ここまでのやり取りを送る。ボットは調べて答えるだけで、エージェントの起動など
// 費用や影響のある操作は「提案」(actions) として返す。実行するのは、ユーザーがボタンを押したときのこのアプリ。
// Orchestra Mobile の src/lib/orchestraBot.ts と同じ内容。

import type { KanbanBoard, KanbanPriority } from './kanbanServiceTypes.js';

/** サーバーは 1 回の答えに最大 150 秒かける。それより少し長く待つ */
export const BOT_TIMEOUT_MS = 175_000;
export const MAX_BOT_INPUT = 8_000;
const MAX_KANBAN_CHARS = 12_000;
const MAX_SENT_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 40_000;

export const BOT_PAGES = ['projects', 'kanban', 'cloud', 'social', 'mcp', 'cost'] as const;
export type BotPage = typeof BOT_PAGES[number];

export type BotAction =
	| { type: 'start_cloud_agent'; prompt: string; title?: string; projectId?: string; projectName?: string; repo?: { fullName: string; branch?: string } }
	| { type: 'send_cloud_message'; sessionId: string; sessionTitle: string; text: string }
	| { type: 'stop_cloud_agent'; sessionId: string; sessionTitle: string }
	| { type: 'open_cloud_agent'; sessionId: string; sessionTitle: string }
	| { type: 'open_page'; page: BotPage };

export type BotActionStatus = 'running' | 'done' | 'failed';

/** 提案のボタンと、押したあとの状態 */
export type BotActionItem = { action: BotAction; status?: BotActionStatus; error?: string; /** 起動したセッション */ sessionId?: string };

export type BotMessage = {
	id: string;
	role: 'user' | 'assistant';
	content: string;
	actions?: BotActionItem[];
	modelLabel?: string;
	/** 答えを受け取れなかったときの案内。会話の続きとしては送らない */
	failed?: boolean;
};

export type BotChatRequest = {
	messages: { role: 'user' | 'assistant'; content: string }[];
	/** "providerId/modelId"。省略するとサーバーの既定 */
	model?: string;
	context: { client: 'desktop'; workspaceName?: string; kanban?: string };
};
export type BotAnswer = { reply: string; actions: BotAction[]; modelLabel: string };
export type BotChatResult = { ok: true; answer: BotAnswer } | { ok: false; error: string };

const str = (v: unknown): string => typeof v === 'string' ? v.trim() : '';
const record = (v: unknown): Record<string, unknown> | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;

/** 知らない種類や、必要な値の欠けた提案は null (ボタンを出さない) */
export const toBotAction = (raw: unknown): BotAction | null => {
	const a = record(raw);
	if (!a) { return null; }
	const sessionId = str(a.sessionId);
	const sessionTitle = str(a.sessionTitle) || 'クラウドエージェント';
	switch (a.type) {
		case 'start_cloud_agent': {
			const prompt = str(a.prompt);
			if (!prompt) { return null; }
			const repo = record(a.repo);
			const fullName = str(repo?.fullName);
			const branch = str(repo?.branch);
			return {
				type: 'start_cloud_agent',
				prompt,
				...(str(a.title) ? { title: str(a.title) } : {}),
				...(str(a.projectId) ? { projectId: str(a.projectId), projectName: str(a.projectName) || 'Division のプロジェクト' } : {}),
				...(fullName ? { repo: { fullName, ...(branch ? { branch } : {}) } } : {}),
			};
		}
		case 'send_cloud_message':
			return sessionId && str(a.text) ? { type: 'send_cloud_message', sessionId, sessionTitle, text: str(a.text) } : null;
		case 'stop_cloud_agent':
		case 'open_cloud_agent':
			return sessionId ? { type: a.type, sessionId, sessionTitle } : null;
		case 'open_page':
			return (BOT_PAGES as readonly unknown[]).includes(a.page) ? { type: 'open_page', page: a.page as BotPage } : null;
		default:
			return null;
	}
};

/** 答えの無い応答は null */
export const toBotAnswer = (raw: unknown): BotAnswer | null => {
	const r = record(raw);
	const reply = str(r?.reply);
	if (!r || !reply) { return null; }
	return {
		reply,
		actions: (Array.isArray(r.actions) ? r.actions : []).map(toBotAction).filter((a): a is BotAction => !!a),
		modelLabel: str(r.modelLabel),
	};
};

/** 画面を移るだけの提案 (実行の状態を持たない) */
export const isOpenAction = (action: BotAction): action is Extract<BotAction, { type: 'open_cloud_agent' | 'open_page' }> =>
	action.type === 'open_cloud_agent' || action.type === 'open_page';

const ACTION_NAMES: Record<BotAction['type'], string> = {
	start_cloud_agent: 'クラウドエージェントを起動',
	send_cloud_message: 'クラウドエージェントに送信',
	stop_cloud_agent: 'クラウドエージェントを停止',
	open_cloud_agent: 'クラウドエージェントを開く',
	open_page: '画面を開く',
};
const ACTION_RESULTS: Record<BotActionStatus, string> = { running: '実行中', done: '実行済み', failed: '失敗' };

/**
 * サーバーに送る会話。失敗の案内は除き、user と assistant が交互になるようまとめる。
 * ボタンを押したかどうかはボットからは見えないので、次のユーザーの発言の頭に添える。
 */
export const botRequestMessages = (messages: readonly BotMessage[]): BotChatRequest['messages'] => {
	const out: BotChatRequest['messages'] = [];
	let note = '';
	for (const m of messages) {
		if (m.failed) { continue; }
		if (m.role === 'assistant') {
			if (out[out.length - 1]?.role !== 'user') { continue; }
			out.push({ role: 'assistant', content: m.content.slice(0, MAX_MESSAGE_CHARS) });
			note = (m.actions ?? []).map(({ action, status }) => {
				const target = 'sessionTitle' in action ? ` (${action.sessionTitle})` : '';
				return `- ${ACTION_NAMES[action.type]}${target}: ${status ? ACTION_RESULTS[status] : '押していない'}`;
			}).join('\n');
			continue;
		}
		const content = `${note ? `[アプリからの情報: 前の返答のボタンの状態]\n${note}\n\n` : ''}${m.content}`;
		note = '';
		const last = out[out.length - 1];
		if (last?.role === 'user') { last.content = `${last.content}\n\n${content}`.slice(-MAX_MESSAGE_CHARS); }
		else { out.push({ role: 'user', content: content.slice(0, MAX_MESSAGE_CHARS) }); }
	}
	const recent = out.slice(-MAX_SENT_MESSAGES);
	return recent[0]?.role === 'assistant' ? recent.slice(1) : recent;
};

const PRIORITY_NOTES: Partial<Record<KanbanPriority, string>> = { urgent: '最優先', high: '高', low: '低' };

/** カンバンの要約。ボードはこの PC のファイルで、サーバーからは読めないので一緒に送る */
export const kanbanOutline = (board: KanbanBoard, runningTaskIds: readonly string[] = []): string => {
	const lines = [`ボード: ${board.title || '(無題)'}`];
	for (const column of board.columns) {
		const tasks = board.tasks.filter(t => t.columnId === column.id);
		lines.push(`## ${column.title} (${tasks.length})`);
		for (const task of tasks) {
			const notes = [
				PRIORITY_NOTES[task.priority] ? `優先度: ${PRIORITY_NOTES[task.priority]}` : '',
				task.dueDate ? `期限: ${task.dueDate}` : '',
				task.assignee ? `担当: ${task.assignee}` : '',
				task.checklist.length ? `チェック ${task.checklist.filter(c => c.done).length}/${task.checklist.length}` : '',
				runningTaskIds.includes(task.id) ? 'エージェントが実行中' : '',
			].filter(Boolean);
			lines.push(`- ${task.title}${notes.length ? ` (${notes.join('、')})` : ''}`);
		}
	}
	const text = lines.join('\n');
	return text.length > MAX_KANBAN_CHARS ? `${text.slice(0, MAX_KANBAN_CHARS - 20)}\n…(以下省略)` : text;
};

const UNCONFIRMED = '結果を確認できませんでした。クラウドの一覧を確認してください。';

/** 保存した会話を読む。壊れたものは読み飛ばす。実行の途中で終わったものは、二重に起動しないよう未確認にする */
export const restoreBotMessages = (raw: unknown): BotMessage[] => (Array.isArray(raw) ? raw : []).flatMap((m): BotMessage[] => {
	if (!m || typeof m !== 'object' || typeof m.id !== 'string' || typeof m.content !== 'string' || (m.role !== 'user' && m.role !== 'assistant')) { return []; }
	const actions = (Array.isArray(m.actions) ? m.actions : []).flatMap((item: Partial<BotActionItem> | null): BotActionItem[] => {
		const action = toBotAction(item?.action);
		if (!action) { return []; }
		if (item?.status === 'running') { return [{ action, status: 'failed', error: UNCONFIRMED }]; }
		return [{
			action,
			...(item?.status === 'done' || item?.status === 'failed' ? { status: item.status } : {}),
			...(typeof item?.error === 'string' ? { error: item.error } : {}),
			...(typeof item?.sessionId === 'string' ? { sessionId: item.sessionId } : {}),
		}];
	});
	return [{
		id: m.id, role: m.role, content: m.content,
		...(actions.length ? { actions } : {}),
		...(typeof m.modelLabel === 'string' ? { modelLabel: m.modelLabel } : {}),
		...(m.failed === true ? { failed: true } : {}),
	}];
});
