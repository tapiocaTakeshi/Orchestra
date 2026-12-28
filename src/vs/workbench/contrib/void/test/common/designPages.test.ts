/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { splitDesignPages } from '../../common/designPages.js';

const page = (title: string) => `<!DOCTYPE html>\n<html><head><title>${title}</title></head><body><h1>${title}</h1></body></html>`;

suite('Design pages', () => {

	test('one page per fenced block, named by its info string, a comment or the line above', () => {
		const pages = splitDesignPages([
			'```html index.html', page('A'), '```',
			'### login.html', '```html', page('B'), '```',
			'```html', page('C'), '```',
		].join('\n'));
		assert.deepStrictEqual(pages.map(p => p.name), ['index.html', 'login.html', 'page-3.html']);
	});

	test('a page cut off by the output limit is kept, after the complete ones', () => {
		const cut = page('B').slice(0, 60);
		const pages = splitDesignPages(['```html index.html', page('A'), '```', '```html login.html', cut].join('\n'));
		assert.deepStrictEqual(pages.map(p => p.name), ['index.html', 'login.html']);
		assert.strictEqual(pages[1].html, cut.trim() + '\n');
		assert.deepStrictEqual(splitDesignPages('```html\n' + cut).map(p => p.name), ['index.html']);
	});

	test('plain HTML documents without fences, the last one cut off', () => {
		assert.strictEqual(splitDesignPages(`${page('A')}\n${page('B')}`).length, 2);
		assert.strictEqual(splitDesignPages(page('A').slice(0, 60)).length, 1);
	});

	test('an answer without HTML is no design', () => {
		assert.deepStrictEqual(splitDesignPages('仕様書を読み、デザインを作成します。'), []);
		assert.deepStrictEqual(splitDesignPages('```json\n{"tool":"list_directory","args":{"path":"."}}\n```'), []);
		assert.deepStrictEqual(splitDesignPages(''), []);
	});
});
