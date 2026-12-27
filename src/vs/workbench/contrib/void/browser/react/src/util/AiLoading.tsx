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
@media (prefers-reduced-motion: reduce) { [data-orchestra-ai-loading] { animation: none; } }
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
