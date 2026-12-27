/*--------------------------------------------------------------------------------------
 *  Copyright 2025 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// エージェントの画面 (CloudAgentsPanel.tsx) と、そのローカル用の部品 (LocalThreads.tsx) が共有する見た目の部品。
// 色のトークン・ボタン・くるくる・「3 分前」・差分の表示。
// CloudAgentsPanel.tsx から切り出してあるのは、ローカル用の部品がパネル本体を import して循環しないようにするため。
// oca- で始まるクラス (:hover などが要るもの) の CSS は CloudAgentsPanel.tsx の PANEL_CSS にあり、パネルの中ならどこでも使える。

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Cloud, Laptop, Loader2, SlidersHorizontal } from 'lucide-react';

import { AiLoading } from '../util/AiLoading.js';
import { useAccessor, useAgentEnv } from '../util/services.js';
import { type TranslationKey, useTranslation } from '../util/i18n.js';
import { CLASS_PREFIX, scopedCss } from '../util/scopedCss.js';
import type { AgentEnv } from '../../../orchestraUiModeTypes.js';


// 色はローカルの会話 (SidebarChat) や設定画面と同じトークン (styles.css) を使う。
// void-* は styles.css が VS Code のテーマ変数から作る色 (Orchestra Dark / Light / Sun Red のどれにも追従する)。
//   背景: 中央はエディタの背景、左右はサイドバー、入力欄とポップオーバーは void-bg-1
//   文字: void-fg-1 / 補足は void-fg-3 / さらに弱いものは void-fg-4
//   枠: void-border-2〜3 (チャットの区切り線と同じ 60% の混ぜ方)
//   ホバー・選択: 文字色を 6% / 10% 混ぜる (チャットのチップ・メニューと同じ)
//   主ボタン: テーマのボタン色 (Orchestra のテーマでは文字色と同じ白 / 黒)。送信 ↑ / 停止 ■ はチャットと同じく文字色の丸ボタン
//   強調 (実行中・フォーカス): テーマの focusBorder / 進捗バーの色 (Orchestra のテーマでは青)
export const C = {
	fg: 'var(--void-fg-1)',
	fgMuted: 'var(--void-fg-3)',
	fgFaint: 'var(--void-fg-4)',
	bg: 'var(--void-bg-3)',
	bgSide: 'var(--void-bg-2)',
	bgWidget: 'var(--void-bg-1)',
	bgInput: 'var(--void-bg-1)',
	fgInput: 'var(--void-fg-1)',
	border: 'color-mix(in srgb, var(--void-border-2) 60%, transparent)',
	borderInput: 'var(--void-border-3)',
	hover: 'color-mix(in srgb, var(--void-fg-1) 6%, transparent)',
	selected: 'color-mix(in srgb, var(--void-fg-1) 8%, transparent)',
	selectedFg: 'var(--void-fg-1)',
	link: 'var(--void-link-color)',
	accent: 'var(--vscode-progressBar-background, var(--void-link-color))',
	codeBg: 'color-mix(in srgb, var(--void-fg-1) 5%, var(--void-bg-1))',
	error: 'var(--vscode-errorForeground)',
	warning: 'var(--void-warning)',
	success: 'var(--vscode-charts-green)',
	focus: 'color-mix(in srgb, var(--vscode-focusBorder) 60%, var(--void-border-1) 40%)',
	buttonBg: 'var(--vscode-button-background)',
	buttonFg: 'var(--vscode-button-foreground)',
	buttonHoverBg: 'var(--vscode-button-hoverBackground)',
	button2Bg: 'var(--vscode-button-secondaryBackground, var(--void-bg-1))',
	button2Fg: 'var(--vscode-button-secondaryForeground, var(--void-fg-1))',
	/** チャットの送信 ↑ / 停止 ■ と同じ (文字色の丸ボタン) */
	sendBg: 'var(--void-fg-1)',
	sendFg: 'var(--void-bg-1)',
	sendDisabledBg: 'color-mix(in srgb, var(--void-fg-1) 12%, transparent)',
	shadow: 'rgba(0, 0, 0, 0.35)',
	added: 'var(--vscode-gitDecoration-addedResourceForeground)',
	deleted: 'var(--vscode-gitDecoration-deletedResourceForeground)',
	// 差分の行の地は、追加 / 削除の文字色を薄く混ぜる (エディタの差分の色そのままだと、細いパネルでは強すぎて読みにくい)
	addedBg: 'color-mix(in srgb, var(--vscode-gitDecoration-addedResourceForeground) 11%, transparent)',
	deletedBg: 'color-mix(in srgb, var(--vscode-gitDecoration-deletedResourceForeground) 11%, transparent)',
	addedGutterBg: 'color-mix(in srgb, var(--vscode-gitDecoration-addedResourceForeground) 20%, transparent)',
	deletedGutterBg: 'color-mix(in srgb, var(--vscode-gitDecoration-deletedResourceForeground) 20%, transparent)',
	monoFont: 'var(--vscode-editor-font-family, monospace)',
};

/** 色に透明度を付ける (テーマ変数でも使えるよう color-mix で) */
export const tint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;

export const buttonStyle = (variant: 'primary' | 'secondary' | 'ghost' | 'danger', disabled?: boolean): React.CSSProperties => ({
	display: 'inline-flex', alignItems: 'center', gap: '5px',
	padding: '4px 12px', borderRadius: '999px',
	cursor: disabled ? 'default' : 'pointer',
	opacity: disabled ? 0.5 : 1,
	fontSize: '12px', fontWeight: 500, fontFamily: 'inherit',
	whiteSpace: 'nowrap',
	...(variant === 'primary'
		? { background: C.buttonBg, color: C.buttonFg, border: '1px solid transparent' }
		: variant === 'secondary'
			? { background: C.button2Bg, color: C.button2Fg, border: `1px solid ${C.borderInput}` }
			: variant === 'danger'
				? { background: 'transparent', color: C.error, border: `1px solid ${C.borderInput}` }
				: { background: 'transparent', color: C.fgMuted, border: '1px solid transparent' }),
});

export const ellipsis: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

export const Spinner = ({ size = 12, color }: { size?: number; color?: string }) => (
	<Loader2 size={size} style={{ animation: 'orchestra-cloud-spin 1s linear infinite', color, flexShrink: 0 }} />
);

/** 「3 分前」などを定期的に更新するための現在時刻 */
export const useNow = (intervalMs: number) => {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const h = setInterval(() => setNow(Date.now()), intervalMs);
		return () => clearInterval(h);
	}, [intervalMs]);
	return now;
};

export const useRelativeTime = () => {
	const { t } = useTranslation();
	const now = useNow(30_000);
	return useCallback((iso: string | null | undefined) => {
		if (!iso) return '';
		const ms = Date.parse(iso);
		if (!Number.isFinite(ms)) return '';
		const diff = Math.max(0, now - ms);
		const min = Math.floor(diff / 60_000);
		if (min < 1) return t('cloudAgents.time.justNow');
		if (min < 60) return t('cloudAgents.time.minutes').replace('{n}', String(min));
		const h = Math.floor(min / 60);
		if (h < 24) return t('cloudAgents.time.hours').replace('{n}', String(h));
		return t('cloudAgents.time.days').replace('{n}', String(Math.floor(h / 24)));
	}, [now, t]);
};


/** 1 ファイルの差分で表示する行数の上限 (巨大な差分で固まらないように) */
export const MAX_DIFF_LINES = 4000;

export type DiffLine = { type: 'add' | 'del' | 'ctx' | 'hunk' | 'meta'; text: string; oldNo?: number; newNo?: number };

export const parseDiffLines = (lines: string[]): DiffLine[] => {
	const out: DiffLine[] = [];
	let oldNo = 0, newNo = 0, inHunk = false;
	for (const line of lines) {
		if (line.startsWith('@@')) {
			const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
			if (m) { oldNo = Number(m[1]); newNo = Number(m[2]); }
			inHunk = true;
			out.push({ type: 'hunk', text: line });
			continue;
		}
		if (!inHunk) {
			// ヘッダー (index / --- / +++ / new file mode …) は「Binary files … differ」だけ見せる
			if (/^Binary files /.test(line)) out.push({ type: 'meta', text: line });
			continue;
		}
		if (line.startsWith('+')) out.push({ type: 'add', text: line.slice(1), newNo: newNo++ });
		else if (line.startsWith('-')) out.push({ type: 'del', text: line.slice(1), oldNo: oldNo++ });
		else if (line.startsWith('\\')) out.push({ type: 'meta', text: line });
		else if (line === '') continue;
		else out.push({ type: 'ctx', text: line.slice(1), oldNo: oldNo++, newNo: newNo++ });
	}
	return out;
};

export const DiffView = ({ lines }: { lines: string[] | undefined }) => {
	const { t } = useTranslation();
	const parsed = useMemo(() => parseDiffLines(lines ?? []), [lines]);
	if (!parsed.length) {
		return <div style={{ padding: '14px', fontSize: '12px', color: C.fgMuted, lineHeight: 1.5 }}>{t('cloudAgents.review.noDiff')}</div>;
	}
	const shown = parsed.length > MAX_DIFF_LINES ? parsed.slice(0, MAX_DIFF_LINES) : parsed;
	const gutter: React.CSSProperties = { display: 'inline-block', width: '34px', textAlign: 'right', paddingRight: '6px', color: C.fgMuted, userSelect: 'none', flexShrink: 0, fontVariantNumeric: 'tabular-nums' };
	const gutterBg = (type: DiffLine['type']) => type === 'add' ? C.addedGutterBg : type === 'del' ? C.deletedGutterBg : undefined;
	return (
		<div style={{ fontFamily: C.monoFont, fontSize: '11.5px', lineHeight: '18px', minWidth: 'max-content', paddingBottom: '8px' }}>
			{shown.map((l, i) => (
				<div
					key={i}
					style={{
						display: 'flex', whiteSpace: 'pre', paddingRight: '12px',
						background: l.type === 'add' ? C.addedBg : l.type === 'del' ? C.deletedBg : l.type === 'hunk' ? C.codeBg : 'transparent',
						color: l.type === 'hunk' || l.type === 'meta' ? C.fgMuted : C.fg,
					}}
				>
					{l.type === 'hunk' || l.type === 'meta' ? (
						<span style={{ padding: '2px 0 2px 10px', fontSize: '11px' }}>{l.text}</span>
					) : (
						<>
							<span style={{ ...gutter, background: gutterBg(l.type), opacity: l.type === 'ctx' ? 0.6 : 0.9 }}>{l.oldNo ?? ''}</span>
							<span style={{ ...gutter, background: gutterBg(l.type), opacity: l.type === 'ctx' ? 0.6 : 0.9 }}>{l.newNo ?? ''}</span>
							<span style={{ width: '18px', flexShrink: 0, textAlign: 'center', color: l.type === 'add' ? C.added : l.type === 'del' ? C.deleted : C.fgMuted, userSelect: 'none' }}>{l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' '}</span>
							<span>{l.text}</span>
						</>
					)}
				</div>
			))}
			{parsed.length > MAX_DIFF_LINES && (
				<div style={{ padding: '6px 10px', color: C.warning, fontFamily: 'inherit' }}>{t('cloudAgents.review.diffTruncated').replace('{n}', String(MAX_DIFF_LINES))}</div>
			)}
		</div>
	);
};

// ---------------------------------------------------------------------------
// クラウドとローカルで見た目をそろえるための部品
//
// 画面は 1 つで、クラウドとローカルは「エージェントがどこで動くか」の違いだけ。
// 実行環境を切り替えても中央の会話が入れ替わるだけに見えるよう、次のものは必ずここから使う:
//   - 中央の列の幅 (COLUMN_MAX_WIDTH) とヘッダーの高さ (HEADER_HEIGHT)
//   - 新しいスレッドの画面の枠と見出し (newThreadPageStyle / NewThreadHero)
//   - 入力欄の外枠 (クラス oca-composer-shell) と、その中の実行環境スイッチ (EnvSwitch)
// ---------------------------------------------------------------------------

/** 中央の列 (会話・入力欄) の最大幅 */
export const COLUMN_MAX_WIDTH = 760;
/** 各列のヘッダーの高さ */
export const HEADER_HEIGHT = 44;

/**
 * エージェントの画面の CSS (oca- で始まるクラス) を <style> に入れる形にする。
 * - クラス名に接頭辞を付ける (scopedCss)
 * - 全体を .void-scope の中に入れる (CSS の入れ子)。Tailwind の初期化 CSS は `.void-scope button { padding: 0; color: inherit; font-size: 100% }`
 *   の形で出ているので、クラス 1 つだけのセレクタでは <button> に付けた余白・色・文字の大きさが負けてしまう。
 *   入れ子にすると `.void-scope .void-oca-chip` になり、Tailwind のユーティリティと同じ強さになる
 * - @keyframes は入れ子にできないので外に出す
 */
export const workspaceCss = (css: string): string => {
	const keyframes: string[] = [];
	const rules = css.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, m => { keyframes.push(m); return ''; });
	return `${keyframes.join('\n')}\n.${CLASS_PREFIX}scope {\n${scopedCss(rules)}\n}`;
};

/** SHARED_CSS のクラス (oca- で始まる)。CloudAgentsPanel.tsx が PANEL_CSS と一緒に workspaceCss に通して 1 回だけ出す */
export const SHARED_CSS = `
/* 文字の濃淡はエディタの配色に合わせる。警告・エラー・差分にはテーマ固有の色を残す。 */
&[data-oca-root] {
	--void-fg-3: color-mix(in srgb, var(--void-fg-1) 68%, var(--void-bg-3));
	--void-fg-4: color-mix(in srgb, var(--void-fg-1) 60%, var(--void-bg-3));
}
.oca-env { position: relative; display: inline-flex; align-items: center; flex-shrink: 0; color: ${C.fgMuted}; border-radius: 999px; }
.oca-env:hover { background: ${C.hover}; }
.oca-env > svg { position: absolute; pointer-events: none; }
.oca-env > svg:first-child { left: 7px; }
.oca-env > svg:last-child { right: 6px; opacity: 0.7; }
.oca-env select { appearance: none; field-sizing: content; background: transparent; border: none; padding: 0 21px 0 24px; height: 24px; color: inherit; font: inherit; font-size: 12px; font-weight: 400; cursor: pointer; }
.oca-env option { background: ${C.bgWidget}; color: ${C.fg}; }
.oca-env:focus-within { box-shadow: 0 0 0 1px var(--vscode-focusBorder); }
.oca-composer-shell {
	border: 1px solid var(--vscode-contrastBorder, ${tint(C.fg, 9)});
	border-radius: 22px;
	background: ${C.bgInput};
	transition: border-color 0.12s;
}
.oca-composer-shell:focus-within { border-color: var(--vscode-contrastActiveBorder, ${tint(C.fg, 26)}); }
.oca-composer-shell .oca-chip { min-width: 0; max-width: min(240px, 100%); }
.oca-composer-shell .oca-chip svg { flex-shrink: 0; }
.oca-examples { user-select: none; }
.oca-examples summary { display: flex; width: fit-content; align-items: center; gap: 5px; padding: 4px 8px; border-radius: 6px; list-style: none; cursor: pointer; color: ${C.fgMuted}; font-size: 12px; }
.oca-examples summary:hover { background: ${C.hover}; color: ${C.fg}; }
.oca-examples[open] summary svg { transform: rotate(180deg); }
.oca-example { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box; min-width: 0; padding: 6px 8px; border: none; border-radius: 8px; background: transparent; color: ${C.fgMuted}; font-size: 12.5px; font-family: inherit; text-align: left; cursor: pointer; }
.oca-example:hover { background: ${C.hover}; color: ${C.fg}; }
.oca-example:focus-visible { outline: none; box-shadow: inset 0 0 0 1px ${C.focus}; }
`;

export const EnvIcon = ({ env, size = 12, style }: { env: AgentEnv; size?: number; style?: React.CSSProperties }) =>
	env === 'cloud' ? <Cloud size={size} style={{ flexShrink: 0, ...style }} /> : <Laptop size={size} style={{ flexShrink: 0, ...style }} />;

// タイトルバーと同じ実行環境。入力欄では現在の選択だけを表示する。
export const EnvSwitch = () => {
	const agentWorkspaceService = useAccessor().get('IAgentWorkspaceService');
	const env = useAgentEnv();
	const { t } = useTranslation();
	return (
		<label className='oca-env' title={t(env === 'cloud' ? 'workspace.env.cloud.hint' : 'workspace.env.local.hint')} onClick={e => e.stopPropagation()}>
			<EnvIcon env={env} />
			<select
				aria-label={t('workspace.env.label')}
				value={env}
				onChange={e => {
					const next = e.currentTarget.value;
					if (next === 'cloud' || next === 'local') agentWorkspaceService.switchEnv(next);
				}}
			>
				<option value='cloud'>{t('workspace.env.cloud')}</option>
				<option value='local'>{t('workspace.env.local')}</option>
			</select>
			<ChevronDown size={11} />
		</label>
	);
};

/** 日常的に使う項目は入力欄に残し、細かい設定はこのボタンで開く。 */
export const ComposerOptionsButton = ({ open, onToggle }: { open: boolean; onToggle: () => void }) => {
	const { t } = useTranslation();
	return (
		<button
			type='button'
			className='oca-chip'
			data-active={open}
			aria-expanded={open}
			title={t('cloudAgents.new.moreOptions')}
			aria-label={t('cloudAgents.new.moreOptions')}
			onClick={e => { e.stopPropagation(); onToggle(); }}
		>
			<SlidersHorizontal size={14} />
		</button>
	);
};

// 実行中や PR の操作が増えたときは、見出しの幅を確保して操作をまとめて次の行へ送る。
export const ThreadHeader = ({ leftSlot, heading, children }: {
	leftSlot?: React.ReactNode;
	heading: React.ReactNode;
	children: React.ReactNode;
}) => (
	<div style={{
		position: 'relative', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '3px 8px',
		padding: leftSlot ? '3px 10px 3px 8px' : '3px 10px 3px 16px', minHeight: HEADER_HEIGHT,
		flexShrink: 0, minWidth: 0, borderBottom: '1px solid ' + C.border,
	}}>
		{leftSlot}
		<div style={{ flex: '1 1 176px', minWidth: 0 }}>{heading}</div>
		<div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: '4px 8px', marginLeft: 'auto', minWidth: 0 }}>
			{children}
		</div>
	</div>
);

// 状態は見出しの隣にテキストで示す。操作できるボタンとは区別する。
export const ThreadStatus = ({ label, color, running }: { label: string; color: string; running: boolean }) => (
	<span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', fontWeight: 500, color, whiteSpace: 'nowrap', flexShrink: 0 }}>
		{running && <AiLoading size={11} />}
		{label}
	</span>
);

/** スレッドがどちらで動いているかの小さな表示 (会話のヘッダー用。切り替えはできない) */
export const EnvBadge = ({ env }: { env: AgentEnv }) => {
	const { t } = useTranslation();
	return (
		<span
			title={t(env === 'cloud' ? 'workspace.env.cloud.hint' : 'workspace.env.local.hint')}
			style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: C.fgMuted, whiteSpace: 'nowrap', flexShrink: 0 }}
		>
			<EnvIcon env={env} size={11} />
			{t(env === 'cloud' ? 'workspace.env.cloud' : 'workspace.env.local')}
		</span>
	);
};

/**
 * 新しいスレッドの画面の枠。クラウドとローカルで入力欄の位置がずれないよう、上下中央ではなく上からの距離で置く
 * (見出しの下にすぐ入力欄。その下に置くもの (例・お知らせ) の量が違っても入力欄は動かない)。
 */
export const newThreadPageStyle: React.CSSProperties = {
	flex: '1 1 0', minHeight: 0, overflowY: 'auto',
	display: 'flex', flexDirection: 'column', alignItems: 'center',
	padding: 'clamp(12px, 40vh - 148px, 360px) clamp(12px, 3vw, 32px) 24px',
	boxSizing: 'border-box',
};

/** 新しいスレッドの画面で、見出し・入力欄・その下のものを入れる列 */
export const newThreadColumnStyle: React.CSSProperties = {
	width: '100%', maxWidth: `${COLUMN_MAX_WIDTH}px`, flexShrink: 0,
	display: 'flex', flexDirection: 'column',
};

// 新しいスレッドの見出し。大きな問いかけと、その下に短い一文を添える。
export const NewThreadHero = () => {
	const { t } = useTranslation();
	return (
		<div style={{ margin: '0 0 28px', textAlign: 'center', userSelect: 'none' }}>
			<h1 style={{ margin: 0, fontSize: '26px', fontWeight: 500, lineHeight: '34px', letterSpacing: '-0.02em', color: C.fg }}>
				{t('workspace.hero.title')}
			</h1>
			<p style={{ margin: '10px 0 0', fontSize: '14px', lineHeight: '20px', color: C.fgMuted }}>
				{t('workspace.hero.subtitle')}
			</p>
		</div>
	);
};

export type PromptExample = { icon: React.ReactNode; prompt: TranslationKey; label?: TranslationKey };

/** 依頼例は空の入力欄に挿入するだけ。送信はユーザーが行う。 */
export const PromptExamples = ({ examples, onPick }: { examples: PromptExample[]; onPick: (prompt: string) => void }) => {
	const { t } = useTranslation();
	return (
		<details className='oca-examples'>
			<summary>{t('workspace.examples')}<ChevronDown size={12} /></summary>
			{examples.map(({ icon, prompt, label }) => (
				<button key={prompt} type='button' className='oca-example' title={t(prompt)} onClick={() => onPick(t(prompt))}>
					<span style={{ display: 'inline-flex', flexShrink: 0, color: C.fgMuted }}>{icon}</span>
					<span style={ellipsis}>{t(label ?? prompt)}</span>
				</button>
			))}
		</details>
	);
};
