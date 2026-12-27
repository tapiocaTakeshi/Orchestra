/*--------------------------------------------------------------------------------------
 *  Copyright 2025 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// 初回起動のウェルカム画面のアニメーション。赤い粒が渦を巻いて集まってロゴになり、
// 続いて見出しが 1 文字ずつ、最後にボタンが浮かび上がる。
// 再生は 1 回きりで、終わったら描画ループも止める。動きを減らす設定では最初から完成形を出す。

import React, { useEffect, useRef, useState } from 'react';
import logoUrl from '../assets/orchestra_logo.png';

const LOGO_SIZE = 168;
const CANVAS_SIZE = 640;
/** ロゴの絵から粒を拾う間隔 (px)。小さいほど粒が増える */
const SAMPLE_STEP = 3;
const FLIGHT_MS = 1300;
const MAX_DELAY_MS = 500;
const CROSSFADE_MS = 350;
const GATHERED_MS = FLIGHT_MS + MAX_DELAY_MS;

/** 見出し・ボタンを出し始める時刻 (ms) */
export const WELCOME_TITLE_DELAY_MS = 1100;
export const WELCOME_ACTIONS_DELAY_MS = 1900;

const STYLE_ID = 'orchestra-welcome-animation-style';
if (typeof document !== 'undefined' && !document.getElementById(STYLE_ID)) {
	const style = document.createElement('style');
	style.id = STYLE_ID;
	style.textContent = `
@keyframes orchestraWelcomeRise { from { opacity: 0; transform: translateY(14px); filter: blur(8px); } to { opacity: 1; transform: none; filter: none; } }
[data-orchestra-welcome-rise] { animation: orchestraWelcomeRise 700ms cubic-bezier(0.2, 0.7, 0.2, 1) both; }
@media (prefers-reduced-motion: reduce) { [data-orchestra-welcome-rise] { animation: none; } }
`;
	document.head.appendChild(style);
}

/** 子を下から浮かび上がらせる。 */
export const WelcomeRise = ({ children, delayMs, className }: { children: React.ReactNode, delayMs: number, className?: string }) => (
	<div data-orchestra-welcome-rise='' className={className} style={{ animationDelay: `${delayMs}ms` }}>{children}</div>
);

/** 見出しを 1 文字ずつ浮かび上がらせる。読み上げには元の文をそのまま渡す。 */
export const WelcomeTitle = ({ text }: { text: string }) => (
	<span role='img' aria-label={text}>
		{Array.from(text).map((ch, i) => (
			<span key={i} aria-hidden data-orchestra-welcome-rise='' style={{ display: 'inline-block', whiteSpace: 'pre', animationDelay: `${WELCOME_TITLE_DELAY_MS + i * 35}ms` }}>{ch}</span>
		))}
	</span>
);

type Particle = { radius: number, angle: number, fromRadius: number, fromAngle: number, delay: number, size: number, color: string };

/** ロゴの絵の塗られている所から粒を作る。行き先はロゴの上、出発点はその外側の渦。 */
const particlesOf = (img: HTMLImageElement, doc: Document): Particle[] => {
	const canvas = doc.createElement('canvas');
	canvas.width = canvas.height = LOGO_SIZE;
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	if (!ctx) return [];
	ctx.drawImage(img, 0, 0, LOGO_SIZE, LOGO_SIZE);
	const { data } = ctx.getImageData(0, 0, LOGO_SIZE, LOGO_SIZE);

	const particles: Particle[] = [];
	for (let y = 0; y < LOGO_SIZE; y += SAMPLE_STEP) {
		for (let x = 0; x < LOGO_SIZE; x += SAMPLE_STEP) {
			const i = (y * LOGO_SIZE + x) * 4;
			if (data[i + 3] < 128) continue;
			const dx = x - LOGO_SIZE / 2, dy = y - LOGO_SIZE / 2;
			const angle = Math.atan2(dy, dx);
			particles.push({
				radius: Math.hypot(dx, dy),
				angle,
				fromRadius: 170 + Math.random() * 140,
				fromAngle: angle - 1.8 - Math.random() * 1.6,
				delay: Math.random() * MAX_DELAY_MS,
				size: 1.2 + Math.random() * 1.4,
				color: `rgb(${data[i]}, ${data[i + 1]}, ${data[i + 2]})`,
			});
		}
	}
	return particles;
};

const easeInOut = (t: number) => t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

/** 粒が集まってできるロゴ。 */
export const WelcomeLogo = () => {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const imgRef = useRef<HTMLImageElement>(null);
	const [isFormed, setIsFormed] = useState(false);

	useEffect(() => {
		const canvas = canvasRef.current, img = imgRef.current;
		const win = canvas?.ownerDocument.defaultView;
		const ctx = canvas?.getContext('2d');
		if (!canvas || !img || !win || !ctx || win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			setIsFormed(true);
			return;
		}

		let frame = 0;
		let isDisposed = false;

		const play = () => {
			if (isDisposed) return;
			const particles = particlesOf(img, canvas.ownerDocument);
			const scale = win.devicePixelRatio || 1;
			canvas.width = canvas.height = CANVAS_SIZE * scale;
			ctx.scale(scale, scale);
			const center = CANVAS_SIZE / 2;
			let start: number | undefined;

			const draw = (now: number) => {
				start ??= now;
				const elapsed = now - start;
				ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
				if (elapsed >= GATHERED_MS) setIsFormed(true);
				if (elapsed >= GATHERED_MS + CROSSFADE_MS) return;

				for (const p of particles) {
					const t = Math.min(1, Math.max(0, (elapsed - p.delay) / FLIGHT_MS));
					if (t === 0) continue;
					const e = easeInOut(t);
					const r = p.fromRadius + (p.radius - p.fromRadius) * e;
					const a = p.fromAngle + (p.angle - p.fromAngle) * e;
					ctx.globalAlpha = Math.min(1, t * 2.5);
					ctx.fillStyle = p.color;
					ctx.beginPath();
					ctx.arc(center + r * Math.cos(a), center + r * Math.sin(a), p.size, 0, Math.PI * 2);
					ctx.fill();
				}
				frame = win.requestAnimationFrame(draw);
			};
			frame = win.requestAnimationFrame(draw);
		};

		// 絵が読めなくても、ロゴの枠は出しておく
		img.decode().then(play, () => { if (!isDisposed) setIsFormed(true); });
		return () => { isDisposed = true; win.cancelAnimationFrame(frame); };
	}, []);

	return (
		<div style={{ position: 'relative', width: LOGO_SIZE, height: LOGO_SIZE }}>
			<canvas
				ref={canvasRef}
				aria-hidden
				style={{
					position: 'absolute', left: '50%', top: '50%', width: CANVAS_SIZE, height: CANVAS_SIZE, maxWidth: 'none',
					transform: 'translate(-50%, -50%)', pointerEvents: 'none',
					opacity: isFormed ? 0 : 1, transition: `opacity ${CROSSFADE_MS}ms ease-out`,
				}}
			/>
			<img
				ref={imgRef}
				src={logoUrl}
				alt='Orchestra'
				style={{ width: LOGO_SIZE, height: LOGO_SIZE, opacity: isFormed ? 1 : 0, transition: `opacity ${CROSSFADE_MS}ms ease-out` }}
			/>
		</div>
	);
};
