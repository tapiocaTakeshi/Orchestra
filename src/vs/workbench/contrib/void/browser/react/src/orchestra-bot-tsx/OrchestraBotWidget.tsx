/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// 画面にいつもいるオーケストラボット。タイトルバーの下全体に重ねた透明な層 (orchestraBotWidget.ts) の中に、
//  - キャラクター: つかんで好きな場所へ動かせる。クリックすると会話が吹き出しで開く
//  - 右側のパネル: エージェントの画面の右に固定する。画面はその分だけ狭くなる (onSideWidth)
// のどちらかを出す。コードの画面ではエディタを隠さないよう、右に固定する設定でもキャラクターにする。

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PanelRight, PictureInPicture2, Settings, Trash2, X } from 'lucide-react';

import {
	BOT_CHARACTER_SIZE, BOT_SIDE_MIN_WINDOW, BOT_SIDE_WIDTH, BotDisplay, BotPosition, botPopupRect, clampBotPosition, DEFAULT_BOT_POSITION, toBotPosition,
} from '../../../../common/orchestraBotPlacement.js';
import { useTranslation } from '../util/i18n.js';
import { useAccessor, useAgentWorkspaceState, useCloudAgentState, useIsDark, useSettingsState } from '../util/services.js';
import { BotCharacter } from './BotCharacter.js';
import { OrchestraBotChat } from './OrchestraBotChat.js';
import { clearBotChat, useBotChat } from './botChatStore.js';

const POSITION_KEY = 'orchestra.bot.position';
const SIDE_OPEN_KEY = 'orchestra.bot.sideOpen';
const read = (key: string): unknown => { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } };
const write = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 保存できなくても使える */ } };

/** これより動いたらドラッグ。それまではクリック */
const DRAG_THRESHOLD = 4;
const KEY_STEP = 24;
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [KEY_STEP, 0], ArrowRight: [-KEY_STEP, 0], ArrowUp: [0, KEY_STEP], ArrowDown: [0, -KEY_STEP] };

const HeaderButton = ({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) => (
	<button type='button' title={label} aria-label={label} onClick={onClick} className='shrink-0 p-1.5 rounded text-void-fg-3 hover:text-void-fg-1 hover:bg-void-bg-3'>{children}</button>
);

export const OrchestraBotWidget = ({ openRequest = 0, onSideWidth }: {
	/** コマンドやサイドバーから「開いて」と頼まれるたびに増える */
	openRequest?: number;
	/** 右に固定して開いているときの幅 (それ以外は 0) */
	onSideWidth?: (width: number) => void;
}) => {
	const { t } = useTranslation();
	const isDark = useIsDark();
	const accessor = useAccessor();
	const settingsService = accessor.get('IVoidSettingsService');
	const agentWorkspaceService = accessor.get('IAgentWorkspaceService');
	const { agentViewVisible } = useAgentWorkspaceState();
	const { orchestraBotDisplay, divisionUserId } = useSettingsState().globalSettings;
	const display: BotDisplay = orchestraBotDisplay ?? 'character';
	const { isLoggedIn } = useCloudAgentState();
	const { messages, busy } = useBotChat(isLoggedIn ? divisionUserId || '' : null);

	const layerRef = useRef<HTMLDivElement | null>(null);
	const characterRef = useRef<HTMLButtonElement | null>(null);
	const [view, setView] = useState({ width: 0, height: 0 });
	const [position, setPosition] = useState<BotPosition>(() => toBotPosition(read(POSITION_KEY)));
	const [dragging, setDragging] = useState(false);
	const drag = useRef<{ x: number; y: number; from: BotPosition; to?: BotPosition } | null>(null);
	/** 右に固定しているときだけ、開いていたことを次の起動まで覚えておく */
	const [open, setOpen] = useState(() => display === 'side' && read(SIDE_OPEN_KEY) !== false);

	useLayoutEffect(() => {
		const el = layerRef.current;
		if (!el) return;
		const measure = () => setView({ width: el.clientWidth, height: el.clientHeight });
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	}, []);

	const docked = display === 'side' && agentViewVisible && view.width >= BOT_SIDE_MIN_WINDOW;
	const sideOpen = docked && open;
	useEffect(() => { onSideWidth?.(sideOpen ? BOT_SIDE_WIDTH : 0); }, [sideOpen, onSideWidth]);

	/** 起動時に開いていたパネルは、入力欄のフォーカスを奪わない */
	const openedByUser = useRef(false);
	const show = (next: boolean) => {
		openedByUser.current = true;
		setOpen(next);
		if (display === 'side') write(SIDE_OPEN_KEY, next);
		if (!next) characterRef.current?.focus();
	};
	const lastRequest = useRef(0);
	useEffect(() => {
		if (openRequest === lastRequest.current) return;
		lastRequest.current = openRequest;
		show(true);
	}, [openRequest]);

	// 閉じているあいだに届いた答えを知らせる (起動時に読み込んだ前回の会話は数えない)
	const last = messages[messages.length - 1];
	const [seenId, setSeenId] = useState<string | undefined>(undefined);
	const waited = useRef(false);
	useEffect(() => {
		if (busy) waited.current = true;
		else if (open || !waited.current) { setSeenId(last?.id); waited.current = false; }
	}, [busy, open, last?.id]);
	const unread = !open && !busy && waited.current && last?.role === 'assistant' && last.id !== seenId;

	const setDisplay = (next: BotDisplay) => {
		void settingsService.setGlobalSetting('orchestraBotDisplay', next);
		if (next === 'side') write(SIDE_OPEN_KEY, true);
	};

	const at = clampBotPosition(display === 'off' ? DEFAULT_BOT_POSITION : position, view);
	const ready = view.width > 0;
	const endDrag = () => {
		if (drag.current?.to) write(POSITION_KEY, drag.current.to);
		setDragging(false);
	};

	return (
		<div ref={layerRef} className={`@@void-scope ${isDark ? 'dark' : ''}`} style={{ position: 'absolute', inset: 0, pointerEvents: 'none', overflow: 'hidden' }}>
			{ready && open && (
				<section
					aria-label={t('tab.bot')}
					onKeyDown={e => {
						if (e.key !== 'Escape' || e.nativeEvent.isComposing || docked) return;
						e.stopPropagation();
						show(false);
					}}
					className={`flex flex-col bg-void-bg-2 text-void-fg-1 ${docked ? 'border-l' : 'border rounded-lg'} border-void-border-2 overflow-hidden`}
					style={{
						position: 'absolute', pointerEvents: 'auto',
						...(docked ? { right: 0, top: 0, bottom: 0, width: BOT_SIDE_WIDTH } : { ...botPopupRect(at, view), boxShadow: '0 8px 28px rgba(0,0,0,.35)' }),
					}}
				>
					<div className='flex items-center gap-0.5 pl-3 pr-1.5 h-10 shrink-0 border-b border-void-border-2'>
						<span className='flex-1 min-w-0 truncate text-[13px] font-semibold'>{t('tab.bot')}</span>
						{messages.length > 0 && <HeaderButton label={t('bot.clear')} onClick={clearBotChat}><Trash2 size={14} /></HeaderButton>}
						<HeaderButton label={t('bot.settings')} onClick={() => agentWorkspaceService.showSettings('bot', { single: true })}><Settings size={14} /></HeaderButton>
						{display === 'side'
							? <HeaderButton label={t('bot.undock')} onClick={() => setDisplay('character')}><PictureInPicture2 size={14} /></HeaderButton>
							: agentViewVisible && view.width >= BOT_SIDE_MIN_WINDOW && <HeaderButton label={t('bot.dock')} onClick={() => setDisplay('side')}><PanelRight size={14} /></HeaderButton>}
						<HeaderButton label={t('bot.close')} onClick={() => show(false)}><X size={14} /></HeaderButton>
					</div>
					<OrchestraBotChat autoFocus={openedByUser.current} />
				</section>
			)}
			{ready && display !== 'off' && !sideOpen && (
				<button
					ref={characterRef}
					type='button'
					title={t('bot.hint')}
					aria-label={`${t('tab.bot')}${unread ? `: ${t('bot.unread')}` : ''}`}
					aria-expanded={open}
					onPointerDown={e => {
						if (e.button !== 0) return;
						e.currentTarget.setPointerCapture(e.pointerId);
						drag.current = { x: e.clientX, y: e.clientY, from: at };
					}}
					onPointerMove={e => {
						const d = drag.current;
						if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
						const dx = e.clientX - d.x, dy = e.clientY - d.y;
						if (!d.to && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
						d.to = clampBotPosition({ right: d.from.right - dx, bottom: d.from.bottom - dy }, view);
						setDragging(true);
						setPosition(d.to);
					}}
					onPointerUp={endDrag}
					onPointerCancel={endDrag}
					onClick={() => {
						// 動かしたあとの click では開閉しない
						const moved = !!drag.current?.to;
						drag.current = null;
						if (!moved) show(!open);
					}}
					onKeyDown={e => {
						const step = ARROWS[e.key];
						if (!step) return;
						e.preventDefault();
						const next = clampBotPosition({ right: at.right + step[0], bottom: at.bottom + step[1] }, view);
						setPosition(next);
						write(POSITION_KEY, next);
					}}
					className='rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--vscode-focusBorder)]'
					style={{
						position: 'absolute', right: at.right, bottom: at.bottom, width: BOT_CHARACTER_SIZE, height: BOT_CHARACTER_SIZE, padding: 0,
						pointerEvents: 'auto', touchAction: 'none', background: 'transparent', border: 'none', cursor: dragging ? 'grabbing' : 'grab',
					}}
				>
					<BotCharacter state={dragging ? 'dragging' : busy ? 'busy' : 'idle'} />
					{unread && <span style={{ position: 'absolute', top: 2, right: 2, width: 12, height: 12, borderRadius: 999, background: 'var(--vscode-charts-blue, #3794ff)', border: '2px solid var(--vscode-editor-background)' }} />}
				</button>
			)}
		</div>
	);
};
