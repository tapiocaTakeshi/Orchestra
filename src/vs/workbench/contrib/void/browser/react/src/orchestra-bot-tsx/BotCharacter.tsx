/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// オーケストラボットのキャラクター。指揮棒を持った丸いロボットで、目がマウスを追い、答えを考えているあいだは指揮棒を振る。
// 動きを減らす設定では止まったまま。

import React, { useEffect, useRef } from 'react';

import { BOT_CHARACTER_SIZE } from '../../../../common/orchestraBotPlacement.js';

const STYLE_ID = 'orchestra-bot-character-style';
if (typeof document !== 'undefined' && !document.getElementById(STYLE_ID)) {
	const style = document.createElement('style');
	style.id = STYLE_ID;
	style.textContent = `
@keyframes orchestraBotFloat { 50% { transform: translateY(-2px); } }
@keyframes orchestraBotBlink { 0%, 94%, 100% { transform: scaleY(1); } 97% { transform: scaleY(0.1); } }
@keyframes orchestraBotBaton { from { transform: rotate(-16deg); } to { transform: rotate(22deg); } }
[data-orchestra-bot] .bot-body { animation: orchestraBotFloat 3.2s ease-in-out infinite; }
[data-orchestra-bot] .bot-eyes { animation: orchestraBotBlink 5s linear infinite; transform-origin: 32px 31px; }
[data-orchestra-bot] .bot-baton { transform-origin: 51px 44px; }
[data-orchestra-bot="busy"] .bot-baton { animation: orchestraBotBaton 0.45s ease-in-out infinite alternate; }
[data-orchestra-bot="dragging"] .bot-body { animation: none; transform: scale(1.06); transform-origin: center; }
@media (prefers-reduced-motion: reduce) { [data-orchestra-bot] * { animation: none !important; } }
`;
	document.head.appendChild(style);
}

/** 目をマウスの方へ動かす最大の距離 (viewBox の単位) */
const LOOK = 2.4;

export const BotCharacter = ({ state }: { state: 'idle' | 'busy' | 'dragging' }) => {
	const svgRef = useRef<SVGSVGElement | null>(null);
	const pupilsRef = useRef<SVGGElement | null>(null);

	useEffect(() => {
		const win = svgRef.current?.ownerDocument.defaultView;
		if (!win || win.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		let frame = 0;
		const onMove = (e: PointerEvent) => {
			if (frame) return;
			frame = win.requestAnimationFrame(() => {
				frame = 0;
				const box = svgRef.current?.getBoundingClientRect();
				if (!box) return;
				const dx = e.clientX - (box.left + box.width / 2);
				const dy = e.clientY - (box.top + box.height / 2);
				const far = Math.max(Math.hypot(dx, dy), 40);
				pupilsRef.current?.setAttribute('transform', `translate(${(dx / far * LOOK).toFixed(2)} ${(dy / far * LOOK).toFixed(2)})`);
			});
		};
		win.addEventListener('pointermove', onMove, { passive: true });
		return () => { win.removeEventListener('pointermove', onMove); win.cancelAnimationFrame(frame); };
	}, []);

	return (
		<svg ref={svgRef} data-orchestra-bot={state} width={BOT_CHARACTER_SIZE} height={BOT_CHARACTER_SIZE} viewBox='0 0 64 64' aria-hidden='true' style={{ display: 'block', overflow: 'visible', filter: 'drop-shadow(0 3px 6px rgba(0,0,0,.35))' }}>
			<g className='bot-body'>
				<line x1='32' y1='12' x2='32' y2='6' stroke='#8f1d2c' strokeWidth='2.5' strokeLinecap='round' />
				<circle cx='32' cy='5' r='3' fill='#ffd166' />
				<rect x='10' y='11' width='44' height='42' rx='19' fill='#c8263a' />
				<path d='M14 24 C17 16 24 13.5 32 13.5' fill='none' stroke='#fff' strokeOpacity='.35' strokeWidth='2.5' strokeLinecap='round' />
				<rect x='16' y='21' width='32' height='21' rx='10.5' fill='#1b1416' />
				<g className='bot-eyes'>
					<g ref={pupilsRef}>
						<circle cx='25.5' cy='31' r='3.6' fill='#fff' />
						<circle cx='38.5' cy='31' r='3.6' fill='#fff' />
					</g>
				</g>
				{/* 蝶ネクタイ */}
				<path d='M32 48 L25.5 44.5 V51.5 Z M32 48 L38.5 44.5 V51.5 Z' fill='#fff' />
				<g className='bot-baton'>
					<line x1='51' y1='44' x2='61' y2='27' stroke='#fff' strokeWidth='2.4' strokeLinecap='round' />
					<circle cx='51' cy='44' r='4' fill='#a81c2e' />
				</g>
			</g>
		</svg>
	);
};
