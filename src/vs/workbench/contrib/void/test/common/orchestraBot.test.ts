/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import type { KanbanBoard } from '../../common/kanbanServiceTypes.js';
import { BotMessage, botRequestMessages, kanbanOutline, restoreBotMessages, toBotAction, toBotAnswer } from '../../common/orchestraBot.js';

suite('Orchestra Bot', () => {

	test('only complete, known proposals become buttons', () => {
		assert.deepStrictEqual(toBotAction({ type: 'start_cloud_agent', prompt: ' 直す ', repo: { fullName: 'a/b', branch: '' } }), { type: 'start_cloud_agent', prompt: '直す', repo: { fullName: 'a/b' } });
		assert.strictEqual(toBotAction({ type: 'start_cloud_agent', prompt: '' }), null);
		assert.strictEqual(toBotAction({ type: 'stop_cloud_agent' }), null);
		assert.strictEqual(toBotAction({ type: 'open_page', page: 'constructor' }), null);
		assert.strictEqual(toBotAction({ type: 'delete_everything' }), null);
		assert.strictEqual(toBotAnswer({ reply: ' ' }), null);
		assert.deepStrictEqual(toBotAnswer({ reply: 'はい', actions: [{ type: 'open_page', page: 'kanban' }, null], modelLabel: 'A · b' }), { reply: 'はい', actions: [{ type: 'open_page', page: 'kanban' }], modelLabel: 'A · b' });
	});

	test('the request alternates roles, drops failures and tells what was pressed', () => {
		const messages: BotMessage[] = [
			{ id: '1', role: 'user', content: '質問' },
			{ id: '2', role: 'assistant', content: '失敗', failed: true },
			{ id: '3', role: 'user', content: 'もう一度' },
			{ id: '4', role: 'assistant', content: 'どうぞ', actions: [{ action: { type: 'stop_cloud_agent', sessionId: 's', sessionTitle: '修正' }, status: 'done' }] },
			{ id: '5', role: 'user', content: '次' },
		];
		const sent = botRequestMessages(messages);
		assert.deepStrictEqual(sent.map(m => m.role), ['user', 'assistant', 'user']);
		assert.strictEqual(sent[0].content, '質問\n\nもう一度');
		assert.ok(sent[2].content.includes('(修正): 実行済み') && sent[2].content.endsWith('次'));
	});

	test('a saved chat never leaves a launch that could be pressed twice unnoticed', () => {
		const action = { type: 'start_cloud_agent', prompt: 'x' };
		const [m] = restoreBotMessages([{ id: '1', role: 'assistant', content: 'a', actions: [{ action, status: 'running' }, { action: { type: '?' } }] }, { id: 2 }]);
		assert.strictEqual(m.actions?.length, 1);
		assert.strictEqual(m.actions?.[0].status, 'failed');
		assert.ok(m.actions?.[0].error);
		assert.deepStrictEqual(restoreBotMessages('broken'), []);
	});

	test('the board is summarised within the limit', () => {
		const task = (id: string, title: string) => ({ id, columnId: 'c', title, priority: 'urgent', dueDate: '', assignee: '', checklist: [{ id: 'x', text: '', done: true }] });
		const board = { title: '', columns: [{ id: 'c', title: 'To Do' }], tasks: [task('1', 'A')] } as unknown as KanbanBoard;
		assert.strictEqual(kanbanOutline(board, ['1']), 'ボード: (無題)\n## To Do (1)\n- A (優先度: 最優先、チェック 1/1、エージェントが実行中)');
		const big = { ...board, tasks: Array.from({ length: 2000 }, (_, i) => task(String(i), 'タスク'.repeat(5))) } as unknown as KanbanBoard;
		assert.ok(kanbanOutline(big).length <= 12_000);
	});
});
