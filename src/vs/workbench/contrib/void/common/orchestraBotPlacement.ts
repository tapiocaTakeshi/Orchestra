/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// オーケストラボットのキャラクターと会話の吹き出しの置き場所 (画面に依存しない計算だけ)。

/** character: マウスで動かせるキャラクター。side: 右側に固定したパネル。off: 常には出さない */
export const BOT_DISPLAYS = ['character', 'side', 'off'] as const;
export type BotDisplay = typeof BOT_DISPLAYS[number];

export const BOT_CHARACTER_SIZE = 56;
export const BOT_SIDE_WIDTH = 360;
/** これより狭いウィンドウでは、右に固定せず吹き出しで出す (会話の画面がつぶれるため) */
export const BOT_SIDE_MIN_WINDOW = 1000;
const MARGIN = 8;
const GAP = 10;
const POPUP = { width: 380, height: 540 };

type Size = { width: number; height: number };
/** キャラクターの位置。ウィンドウの大きさが変わっても隅に居続けるよう、右下からの距離で持つ */
export type BotPosition = { right: number; bottom: number };
export const DEFAULT_BOT_POSITION: BotPosition = { right: 24, bottom: 32 };

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));

/** 保存した位置を読む。壊れていれば既定の位置 */
export const toBotPosition = (raw: unknown): BotPosition => {
	const p = raw as Partial<BotPosition> | null;
	return p && Number.isFinite(p.right) && Number.isFinite(p.bottom) ? { right: p.right!, bottom: p.bottom! } : DEFAULT_BOT_POSITION;
};

/** 画面の外に出ないようにする */
export const clampBotPosition = (p: BotPosition, view: Size): BotPosition => ({
	right: clamp(p.right, MARGIN, view.width - BOT_CHARACTER_SIZE - MARGIN),
	bottom: clamp(p.bottom, MARGIN, view.height - BOT_CHARACTER_SIZE - MARGIN),
});

/** 会話の吹き出し。キャラクターの上 (入らなければ広い方) に、画面の中に収まるように出す */
export const botPopupRect = (position: BotPosition, view: Size): { left: number; top: number; width: number; height: number } => {
	const p = clampBotPosition(position, view);
	const charLeft = view.width - p.right - BOT_CHARACTER_SIZE;
	const charTop = view.height - p.bottom - BOT_CHARACTER_SIZE;
	const width = Math.min(POPUP.width, view.width - MARGIN * 2);
	const above = charTop - GAP - MARGIN;
	const below = p.bottom - GAP - MARGIN;
	const wanted = Math.min(POPUP.height, view.height - MARGIN * 2);
	const onTop = above >= wanted || above >= below;
	const height = Math.min(wanted, Math.max(above, below));
	// 画面の左半分にいるときは左端を、右半分なら右端をキャラクターに揃える
	const left = charLeft + BOT_CHARACTER_SIZE / 2 < view.width / 2 ? charLeft : charLeft + BOT_CHARACTER_SIZE - width;
	return {
		left: clamp(left, MARGIN, view.width - width - MARGIN),
		top: onTop ? charTop - GAP - height : charTop + BOT_CHARACTER_SIZE + GAP,
		width, height,
	};
};
