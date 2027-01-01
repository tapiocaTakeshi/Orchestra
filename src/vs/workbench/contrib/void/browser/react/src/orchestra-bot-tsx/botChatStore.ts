/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// オーケストラボットの会話。答えを待つあいだや起動の途中でページを閉じても失われないよう、画面の外に 1 つだけ持つ。
// この PC に保存し、別のアカウントに持ち越さないよう Division のユーザー ID も一緒に残す。モデルの選択は globalSettings にある。

import { useEffect, useSyncExternalStore } from 'react';

import type { ICloudAgentService } from '../../../cloudAgentServiceInterface.js';
import { CLOUD_DIVISION_PROJECT_MODEL } from '../../../../common/cloudAgentTypes.js';
import { BotAction, BotActionItem, BotChatRequest, BotMessage, botRequestMessages, isOpenAction, restoreBotMessages } from '../../../../common/orchestraBot.js';

const CHAT_KEY = 'orchestra.botChat.v1';
const MAX_SAVED_MESSAGES = 60;

export type BotChatState = { userId: string | null; messages: BotMessage[]; /** 答えを待っている */ busy: boolean };

let state: BotChatState = { userId: null, messages: [], busy: false };
/** 会話を消した・アカウントが替わったあとに届いた答えを捨てるための番号 */
let epoch = 0;
let nextId = 0;
const listeners = new Set<() => void>();

const newId = () => `${Date.now().toString(36)}-${nextId++}`;

const setState = (patch: Partial<BotChatState>) => {
	state = { ...state, ...patch };
	if (patch.messages && state.userId !== null) {
		try { localStorage.setItem(CHAT_KEY, JSON.stringify({ userId: state.userId, messages: state.messages.slice(-MAX_SAVED_MESSAGES) })); } catch { /* 保存できなくても会話は続けられる */ }
	}
	listeners.forEach(l => l());
};

const openChat = (userId: string) => {
	if (state.userId === userId) return;
	epoch++;
	let messages: BotMessage[] = [];
	try {
		const saved = JSON.parse(localStorage.getItem(CHAT_KEY) ?? 'null');
		if (saved?.userId === userId) messages = restoreBotMessages(saved.messages);
	} catch { /* 読めなければ空から始める */ }
	state = { userId, messages, busy: false };
	listeners.forEach(l => l());
};

export const clearBotChat = () => { epoch++; setState({ messages: [], busy: false }); };

export type BotRequestOptions = { model: string; context: Omit<BotChatRequest['context'], 'client'> };

const answer = async (service: ICloudAgentService, { model, context }: BotRequestOptions) => {
	const mine = epoch;
	const res = await service.askBot({
		messages: botRequestMessages(state.messages),
		...(model ? { model } : {}),
		context: { client: 'desktop', ...context },
	}).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
	if (mine !== epoch) return;
	const reply: BotMessage = res.ok
		? {
			id: newId(), role: 'assistant', content: res.answer.reply,
			...(res.answer.actions.length ? { actions: res.answer.actions.map(action => ({ action })) } : {}),
			...(res.answer.modelLabel ? { modelLabel: res.answer.modelLabel } : {}),
		}
		: { id: newId(), role: 'assistant', content: res.error, failed: true };
	setState({ messages: [...state.messages, reply], busy: false });
};

/** 送る。送れる状態でなければ false (入力欄の文章を消さない) */
export const sendToBot = (service: ICloudAgentService, text: string, options: BotRequestOptions): boolean => {
	const content = text.trim();
	if (!content || state.busy || state.userId === null) return false;
	setState({ messages: [...state.messages, { id: newId(), role: 'user', content }], busy: true });
	void answer(service, options);
	return true;
};

/** 最後の失敗を消して、同じ質問をもう一度送る */
export const retryBot = (service: ICloudAgentService, options: BotRequestOptions) => {
	if (state.busy || !state.messages[state.messages.length - 1]?.failed) return;
	setState({ messages: state.messages.slice(0, -1), busy: true });
	void answer(service, options);
};

const patchAction = (messageId: string, index: number, patch: Partial<BotActionItem>) => setState({
	messages: state.messages.map(m => m.id === messageId && m.actions
		? { ...m, actions: m.actions.map((item, i) => i === index ? { ...item, ...patch } : item) }
		: m),
});

type RunnableAction = Exclude<BotAction, { type: 'open_cloud_agent' | 'open_page' }>;

/** 失敗したら error を返す (投げない) */
const run = async (service: ICloudAgentService, action: RunnableAction): Promise<{ sessionId?: string; error?: string }> => {
	switch (action.type) {
		case 'start_cloud_agent': {
			const [session] = await service.createSession({
				prompt: action.prompt,
				title: action.title,
				source: action.repo ? 'github' : 'empty',
				...(action.repo ? { repos: [action.repo] } : {}),
				...(action.projectId ? { model: CLOUD_DIVISION_PROJECT_MODEL, projectId: action.projectId, approvalMode: true } : {}),
				count: 1,
				select: false,
			});
			// 作成はできても開始に失敗することがある。その理由は lastError に残る
			const error = service.state.lastError ?? (session ? undefined : '');
			return { ...(session ? { sessionId: session.id } : {}), ...(error !== undefined ? { error } : {}) };
		}
		case 'send_cloud_message': return await service.sendMessage(action.sessionId, action.text) ? {} : { error: service.state.lastError ?? '' };
		case 'stop_cloud_agent': return await service.stop(action.sessionId) ? {} : { error: service.state.lastError ?? '' };
	}
};

/** 提案のボタンを押したとき。1 つの提案は 1 回だけ実行し、失敗したときだけ押し直せる */
export const pressBotAction = async (service: ICloudAgentService, messageId: string, index: number, text: { failed: string; busy: string }) => {
	const item = state.messages.find(m => m.id === messageId)?.actions?.[index];
	if (!item || isOpenAction(item.action) || item.status === 'running' || item.status === 'done') return;
	// 起動は 1 つずつしか進められない (createSession は起動中なら何もせずに返る)
	if (item.action.type === 'start_cloud_agent' && service.state.creating) {
		patchAction(messageId, index, { status: 'failed', error: text.busy });
		return;
	}
	patchAction(messageId, index, { status: 'running', error: undefined, sessionId: undefined });
	const result = await run(service, item.action).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) }));
	patchAction(messageId, index, result.error === undefined ? { ...result, status: 'done' } : { ...result, status: 'failed', error: result.error || text.failed });
};

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getState = () => state;

export const useBotChat = (userId: string | null): BotChatState => {
	useEffect(() => { if (userId !== null) openChat(userId); }, [userId]);
	return useSyncExternalStore(subscribe, getState);
};
