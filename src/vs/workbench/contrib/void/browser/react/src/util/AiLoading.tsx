/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// AI のローディング (返答の生成中・エージェントの作業中) に出す、赤い粒が渦を巻いて集まり、ロゴになってまたほどけるアニメーション。
// ウェルカム画面 (void-onboarding/WelcomeAnimation.tsx) と同じ動きを、切れ目なく繰り返せるようにしたもの。
// 1 枚のスプライト (assets/ai-loading-sprite.png, 72px × 48 コマ, 50ms/コマ) を
// CSS の steps() でコマ送りする。タイマーも再描画も無い。動きを減らす設定では 1 コマ目 (ロゴの完成形) で止める。

import React from 'react';
import spriteUrl from '../assets/ai-loading-sprite.png';

const FRAMES = 48;
const FRAME_MS = 50;
const STYLE_ID = 'orchestra-ai-loading-style';

if (typeof document !== 'undefined' && !document.getElementById(STYLE_ID)) {
	const style = document.createElement('style');
	style.id = STYLE_ID;
	style.textContent = `
@keyframes orchestraAiLoading { to { background-position-x: calc(var(--orchestra-ai-size) * -${FRAMES}); } }
[data-orchestra-ai-loading] {
	display: inline-block;
	flex-shrink: 0;
	width: var(--orchestra-ai-size);
	height: var(--orchestra-ai-size);
	background-repeat: no-repeat;
	background-position: 0 0;
	background-size: calc(var(--orchestra-ai-size) * ${FRAMES}) var(--orchestra-ai-size);
	animation: orchestraAiLoading ${FRAMES * FRAME_MS}ms steps(${FRAMES}) infinite;
}
@keyframes orchestraBusy { to { mask-position: calc(var(--orchestra-ai-size) * -${FRAMES}) 0; } }
[data-orchestra-busy] {
	display: inline-block;
	flex-shrink: 0;
	width: var(--orchestra-ai-size);
	height: var(--orchestra-ai-size);
	background-color: currentColor;
	mask: url("${spriteUrl}") 0 0 / calc(var(--orchestra-ai-size) * ${FRAMES}) var(--orchestra-ai-size) no-repeat;
	animation: orchestraBusy ${FRAMES * FRAME_MS}ms steps(${FRAMES}) infinite;
}
@media (prefers-reduced-motion: reduce) { [data-orchestra-ai-loading], [data-orchestra-busy] { animation: none; } }
`;
	document.head.appendChild(style);
}

/** AI のローディング。size は px (正方形)。 */
export const AiLoading = ({ size = 14, className = '', label }: { size?: number, className?: string, label?: string }) => (
	<span
		data-orchestra-ai-loading=''
		className={className}
		role={label ? 'status' : undefined}
		aria-label={label}
		aria-hidden={label ? undefined : true}
		style={{ ['--orchestra-ai-size' as string]: `${size}px`, backgroundImage: `url("${spriteUrl}")`, verticalAlign: 'middle' } as React.CSSProperties}
	/>
);

/**
 * ボタンの中などに置く、文字と同じ色のローディング。動きは AiLoading と同じ。
 * 小さくても粒が見えるように size より一回り大きく描き、はみ出した分は負の余白で打ち消す (並びは size のアイコンと同じになる)。
 */
export const BusyIcon = ({ size = 12, className, color, style }: { size?: number, className?: string, color?: string, style?: React.CSSProperties }) => {
	const bleed = Math.round(size * 0.15);
	return (
		<span
			data-orchestra-busy=''
			className={className}
			aria-hidden
			style={{ ['--orchestra-ai-size' as string]: `${size + bleed * 2}px`, margin: -bleed, color, ...style } as React.CSSProperties}
		/>
	);
};
