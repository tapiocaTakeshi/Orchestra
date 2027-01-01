/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// オーケストラボット (アプリ内アシスタント) のページ。上にモデルの設定、下に会話。
// ボットは答えと提案だけを返す。提案は、ここでボタンを押したときに実行する (orchestraBotChat.ts)。

import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, Trash2 } from 'lucide-react';

import { BotAction, BotActionItem, BotMessage, BotPage, isOpenAction, kanbanOutline, MAX_BOT_INPUT } from '../../../../common/orchestraBot.js';
import { ChatMarkdownRender } from '../markdown/ChatMarkdownRender.js';
import { ProseWrapper } from '../sidebar-tsx/SidebarChat.js';
import { AiLoading } from '../util/AiLoading.js';
import { useDivisionModelGroups } from '../util/divisionModels.js';
import { TranslationKey, useTranslation } from '../util/i18n.js';
import { VoidButtonBgDarken } from '../util/inputs.js';
import { useAccessor, useCloudAgentState, useSettingsState } from '../util/services.js';
import { BotRequestOptions, clearBotChat, pressBotAction, retryBot, sendToBot, useBotChat } from './orchestraBotChat.js';

const PAGE_KEY: Record<BotPage, TranslationKey> = {
	projects: 'workspace.feature.division',
	kanban: 'workspace.feature.kanban',
	cloud: 'bot.page.cloud',
	social: 'workspace.feature.social',
	mcp: 'workspace.feature.mcp',
	cost: 'workspace.feature.cost',
};
const SUGGESTIONS: TranslationKey[] = ['bot.suggest.1', 'bot.suggest.2', 'bot.suggest.3'];

const ModelSelect = () => {
	const { t } = useTranslation();
	const settingsService = useAccessor().get('IVoidSettingsService');
	const model = useSettingsState().globalSettings.orchestraBotModel ?? '';
	const groups = useDivisionModelGroups();
	const listed = !model || groups.some(g => g.models.some(m => m.name === model));
	return (
		<label className='flex items-center gap-2 text-xs text-void-fg-2 min-w-0'>
			<span className='shrink-0 font-medium'>{t('bot.model')}</span>
			<select
				value={model}
				onChange={e => { void settingsService.setGlobalSetting('orchestraBotModel', e.target.value); }}
				className='min-w-0 max-w-[320px] bg-void-bg-1 border border-void-border-3 rounded-sm px-2 py-1 text-xs text-void-fg-1 focus:outline-none focus:border-[var(--vscode-focusBorder)]'
			>
				<option value=''>{t('bot.model.auto')}</option>
				{!listed && <option value={model}>{t('bot.model.unlisted').replace('{model}', model)}</option>}
				{groups.map(g => (
					<optgroup key={g.providerId} label={g.title}>
						{g.models.map(m => <option key={m.name} value={m.name}>{m.modelId}</option>)}
					</optgroup>
				))}
			</select>
		</label>
	);
};

const ActionCard = ({ item, onPress, onOpenSession }: { item: BotActionItem; onPress: () => void; onOpenSession: (id: string) => void }) => {
	const { t } = useTranslation();
	const { action, status } = item;
	const label = ((): string => {
		switch (action.type) {
			case 'start_cloud_agent': return t('bot.action.start');
			case 'send_cloud_message': return t('bot.action.send').replace('{title}', () => action.sessionTitle);
			case 'stop_cloud_agent': return t('bot.action.stop').replace('{title}', () => action.sessionTitle);
			case 'open_cloud_agent': return t('bot.action.open').replace('{title}', () => action.sessionTitle);
			case 'open_page': return t('bot.action.openPage').replace('{page}', t(PAGE_KEY[action.page]));
		}
	})();
	if (isOpenAction(action)) return <div><VoidButtonBgDarken className='px-3 py-1 text-xs' onClick={onPress}>{label}</VoidButtonBgDarken></div>;
	// 押す前に確かめられるよう、実際に送る内容を見せる
	const text = action.type === 'start_cloud_agent' ? action.prompt : action.type === 'send_cloud_message' ? action.text : '';
	const notes = action.type === 'start_cloud_agent' ? [
		action.repo ? `${action.repo.fullName}${action.repo.branch ? ` (${action.repo.branch})` : ''}` : t('bot.action.emptyFolder'),
		action.projectId ? `Division Project · ${action.projectName ?? ''}` : t('bot.action.defaultModel'),
	] : [];
	return (
		<div className='flex flex-col gap-2 border border-void-border-2 bg-void-bg-2 rounded-md px-3 py-2 max-w-[560px]'>
			{text && <div className='text-xs text-void-fg-2 whitespace-pre-wrap break-words max-h-40 overflow-y-auto'>{text}</div>}
			{notes.length > 0 && <div className='text-[11px] text-void-fg-3'>{notes.join(' / ')}</div>}
			{item.error && <div role='alert' className='text-xs text-[var(--vscode-errorForeground)] whitespace-pre-wrap break-words'>{item.error}</div>}
			<div className='flex items-center gap-2 flex-wrap'>
				{status === 'running' ? <span className='flex items-center gap-2 text-xs text-void-fg-3'><AiLoading size={14} />{t('bot.action.running')}</span>
					: status === 'done' ? <span className='text-xs text-void-fg-3'>{t('bot.action.done')}</span>
						: <VoidButtonBgDarken primary className='px-3 py-1 text-xs' onClick={onPress}>{label}</VoidButtonBgDarken>}
				{item.sessionId && <VoidButtonBgDarken className='px-3 py-1 text-xs' onClick={() => onOpenSession(item.sessionId!)}>{t('bot.action.openStarted')}</VoidButtonBgDarken>}
			</div>
		</div>
	);
};

const Message = ({ message, children }: { message: BotMessage; children?: React.ReactNode }) => message.role === 'user'
	? <div className='self-end max-w-[85%] rounded-md bg-void-bg-3 px-3 py-2 text-sm text-void-fg-1 whitespace-pre-wrap break-words'>{message.content}</div>
	: (
		<div className='flex flex-col gap-2 min-w-0 text-sm text-void-fg-1'>
			{message.failed
				? <div role='alert' className='text-[var(--vscode-errorForeground)] whitespace-pre-wrap break-words'>{message.content}</div>
				: <ProseWrapper><ChatMarkdownRender string={message.content} chatMessageLocation={undefined} /></ProseWrapper>}
			{children}
			{message.modelLabel && <div className='text-[11px] text-void-fg-4'>{message.modelLabel}</div>}
		</div>
	);

export const OrchestraBot = () => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const commandService = accessor.get('ICommandService');
	const agentWorkspaceService = accessor.get('IAgentWorkspaceService');
	const kanbanService = accessor.get('IKanbanService');
	const { isLoggedIn } = useCloudAgentState();
	const { orchestraBotModel, divisionUserId } = useSettingsState().globalSettings;
	const { messages, busy } = useBotChat(isLoggedIn ? divisionUserId || '' : null);
	const [draft, setDraft] = useState('');
	const listRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, [messages.length, busy]);

	const options = (): BotRequestOptions => {
		const { board, isLoaded, runningTaskId, cloudRunTaskIds } = kanbanService.state;
		const { workspaceName } = cloudAgentService.state;
		return {
			model: orchestraBotModel ?? '',
			context: {
				...(workspaceName ? { workspaceName: workspaceName.slice(0, 200) } : {}),
				...(isLoaded && board.tasks.length ? { kanban: kanbanOutline(board, [...(runningTaskId ? [runningTaskId] : []), ...cloudRunTaskIds]) } : {}),
			},
		};
	};
	const send = (text: string) => { if (sendToBot(cloudAgentService, text, options())) setDraft(''); };
	const openSession = (id: string) => { cloudAgentService.select(id); agentWorkspaceService.reveal({ env: 'cloud' }); };
	const press = (message: BotMessage, index: number, action: BotAction) => {
		if (action.type === 'open_cloud_agent') { openSession(action.sessionId); return; }
		if (action.type === 'open_page') {
			if (action.page === 'kanban') void commandService.executeCommand('void.kanban.openBoard');
			else if (action.page === 'cloud') agentWorkspaceService.reveal({ env: 'cloud' });
			else agentWorkspaceService.showSettings(action.page === 'projects' ? 'division' : action.page, { single: true });
			return;
		}
		void pressBotAction(cloudAgentService, message.id, index, { failed: t('bot.action.failed'), busy: t('bot.action.busy') });
	};

	const last = messages[messages.length - 1];
	return (
		<div className='flex flex-col gap-3 max-w-[860px]'>
			<div className='flex items-center justify-between gap-4'>
				<ModelSelect />
				{messages.length > 0 && (
					<button type='button' title={t('bot.clear')} aria-label={t('bot.clear')} onClick={clearBotChat} className='shrink-0 p-1 text-void-fg-3 hover:text-void-fg-1'><Trash2 size={15} /></button>
				)}
			</div>
			{!isLoggedIn ? <div className='text-sm text-void-fg-3'>{t('bot.signedOut')}</div> : (
				<div className='flex flex-col border border-void-border-2 rounded-md overflow-hidden' style={{ height: 'calc(100vh - 280px)', minHeight: '360px' }}>
					<div ref={listRef} className='flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 p-4' aria-live='polite'>
						{messages.length === 0 && (
							<div className='flex flex-col items-start gap-2 m-auto'>
								{SUGGESTIONS.map(key => <VoidButtonBgDarken key={key} className='px-3 py-1.5 text-xs' onClick={() => send(t(key))}>{t(key)}</VoidButtonBgDarken>)}
							</div>
						)}
						{messages.map(m => (
							<Message key={m.id} message={m}>
								{m.actions?.map((item, i) => <ActionCard key={i} item={item} onPress={() => press(m, i, item.action)} onOpenSession={openSession} />)}
							</Message>
						))}
						{busy && <div className='flex items-center gap-2 text-xs text-void-fg-3'><AiLoading size={14} />{t('bot.thinking')}</div>}
						{!busy && last?.failed && <div><VoidButtonBgDarken className='px-3 py-1 text-xs' onClick={() => retryBot(cloudAgentService, options())}>{t('bot.retry')}</VoidButtonBgDarken></div>}
					</div>
					<div className='flex items-end gap-2 border-t border-void-border-2 p-2'>
						<textarea
							value={draft}
							rows={2}
							maxLength={MAX_BOT_INPUT}
							aria-label={t('bot.placeholder')}
							placeholder={t('bot.placeholder')}
							onChange={e => setDraft(e.target.value)}
							onKeyDown={e => {
								// 変換の確定の Enter では送らない
								if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return;
								e.preventDefault();
								send(draft);
							}}
							className='flex-1 min-w-0 resize-none bg-transparent px-2 py-1 text-sm text-void-fg-1 placeholder:text-void-fg-4 focus:outline-none'
						/>
						<VoidButtonBgDarken primary className='p-1.5' disabled={busy || !draft.trim()} onClick={() => send(draft)}>
							<span className='inline-flex' title={t('bot.send')}><ArrowUp size={15} aria-label={t('bot.send')} /></span>
						</VoidButtonBgDarken>
					</div>
				</div>
			)}
		</div>
	);
};
