/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { applyTaskStreamEvent, finishTaskStream, missingDeliverablesMarkdown, newTaskStreamState } from '../../common/divisionTaskStream.js';

/** Reads events as [event name, data]; an empty name is an event without an `event:` line. */
const read = (events: [string, any][]) => {
	const state = newTaskStreamState();
	const shown = events.map(([name, data]) => applyTaskStreamEvent(state, name, data)).join('');
	return { shown, ...finishTaskStream(state) };
};

suite('Division task stream', () => {

	test('a provider error is an error, with or without an event: line', () => {
		const data = { type: 'error', message: 'API error 400: max_tokens' };
		assert.strictEqual(read([['', data], ['', { type: 'done', status: 'error', errorMsg: 'x' }]]).error, 'API error 400: max_tokens');
		assert.strictEqual(read([['error', data]]).error, 'API error 400: max_tokens');
		assert.strictEqual(read([['', { type: 'done', status: 'error', errorMsg: 'failed' }]]).error, 'failed');
	});

	test('thinking is neither shown nor saved', () => {
		const r = read([['', { type: 'thinking', text: 'hmm' }], ['thinking', { type: 'thinking', text: 'hmm' }], ['', { type: 'chunk', text: '# 仕様書' }], ['', { type: 'done', status: 'success' }]]);
		assert.deepStrictEqual([r.shown, r.output, r.error], ['# 仕様書', '# 仕様書', undefined]);
	});

	test('the final answer of the done event replaces the chunks', () => {
		const r = read([['chunk', { text: 'draft' }], ['done', { type: 'done', output: 'final', provider: 'P', durationMs: 5 }]]);
		assert.deepStrictEqual([r.output, r.provider, r.durationMs], ['final', 'P', 5]);
	});

	test('an answer cut off before the closing event is an error', () => {
		const r = read([['chunk', { type: 'chunk', text: '# 仕様書\n途中' }]]);
		assert.ok(r.error);
	});

	test('missing documents are listed with their reason; nothing is said when none is missing', () => {
		assert.strictEqual(missingDeliverablesMarkdown([]), '');
		const md = missingDeliverablesMarkdown([{ role: 'designer', title: '画面', file: 'design/', reason: 'API error\n400' }]);
		assert.ok(md.includes('保存できなかった成果物（1 件）'));
		assert.ok(md.includes('- **designer — 画面**（`.division/design/`）: API error 400'));
	});
});
