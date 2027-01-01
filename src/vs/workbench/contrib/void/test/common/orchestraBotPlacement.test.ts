/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BOT_CHARACTER_SIZE, botPopupRect, clampBotPosition, DEFAULT_BOT_POSITION, toBotPosition } from '../../common/orchestraBotPlacement.js';

suite('Orchestra - bot placement', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const view = { width: 1200, height: 800 };

	test('a broken saved position falls back to the default', () => {
		assert.deepStrictEqual([toBotPosition(null), toBotPosition({ right: 'x', bottom: 1 }), toBotPosition({ right: NaN, bottom: 1 })], [DEFAULT_BOT_POSITION, DEFAULT_BOT_POSITION, DEFAULT_BOT_POSITION]);
		assert.deepStrictEqual(toBotPosition({ right: 5, bottom: 6 }), { right: 5, bottom: 6 });
	});

	test('the character stays inside the window, also when the window shrinks', () => {
		assert.deepStrictEqual(clampBotPosition({ right: -50, bottom: 5000 }, view), { right: 8, bottom: 800 - BOT_CHARACTER_SIZE - 8 });
		assert.deepStrictEqual(clampBotPosition({ right: 900, bottom: 20 }, { width: 400, height: 300 }), { right: 400 - BOT_CHARACTER_SIZE - 8, bottom: 20 });
	});

	test('the chat never covers the character or leaves the window, wherever it is', () => {
		for (const size of [view, { width: 360, height: 420 }, { width: 800, height: 600 }]) {
			for (let right = 0; right <= size.width; right += 40) {
				for (let bottom = 0; bottom <= size.height; bottom += 40) {
					const p = clampBotPosition({ right, bottom }, size);
					const r = botPopupRect({ right, bottom }, size);
					const charTop = size.height - p.bottom - BOT_CHARACTER_SIZE;
					const where = JSON.stringify({ size, right, bottom, r });
					assert.ok(r.left >= 0 && r.left + r.width <= size.width, where);
					assert.ok(r.top >= 0 && r.top + r.height <= size.height, where);
					assert.ok(r.top + r.height <= charTop || r.top >= charTop + BOT_CHARACTER_SIZE, where);
					assert.ok(r.height >= 150, where);
				}
			}
		}
	});
});
