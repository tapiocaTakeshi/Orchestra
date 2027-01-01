/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import type { ChatMessage } from '../../common/chatThreadServiceTypes.js';
import type { CloudSessionEvent } from '../../common/cloudAgentTypes.js';
import { encodeParallelLog } from '../../common/parallelLog.js';
import { cloudTaskGroups, localTaskGroups, localTaskSource, taskProgress } from '../../common/taskList.js';

const ev = (seq: number, type: string, data: unknown) => ({ seq, type, data, createdAt: '' }) as unknown as CloudSessionEvent;
const assistant = (displayContent: string) => ({ role: 'assistant', displayContent, reasoning: '', anthropicReasoning: null }) as ChatMessage;
const plan = (...steps: [string, string][]) => steps.map(([step, status]) => ({ step, status }));
const states = (groups: ReturnType<typeof cloudTaskGroups>) => groups.map(g => g.items.map(i => i.state));

const FLOW = `## 📋 FLOW

📂 **準備:** 作業フォルダのファイルを読み込み、各 AI に渡します（AI は使いません）

Leader が以下の 4 ステップのフローを作成しました。

1. **researcher** — 市場調査
2. **designer** — 画面 _(依存: 1)_ 🔒 _承認_
3. **coder** — 実装 (API) _(依存: 1, 2)_
4. **reviewer** — 最終レビュー

`;

suite('Task list', () => {

	test('cloud: the Division plan with the checklist of the step being worked on', () => {
		const tasks = [{ index: 0, role: 'writer', roleName: '文書', title: '仕様', model: 'A · a' }, { index: 1, role: 'coder', roleName: '実装', title: '作る', model: '' }];
		const events = [
			ev(1, 'tool', { name: 'update_plan', ok: true, plan: plan(['古い', 'in_progress']) }),
			ev(2, 'plan', { tasks }),
			ev(3, 'task', { index: 0, status: 'start' }),
			ev(4, 'task', { index: 0, status: 'done' }),
			ev(5, 'task', { index: 1, status: 'start' }),
			ev(6, 'tool', { name: 'update_plan', ok: false, plan: plan(['だめ', 'pending']) }),
			ev(7, 'tool', { name: 'update_plan', ok: true, plan: plan(['読む', 'completed'], ['書く', 'in_progress']) }),
		];
		const groups = cloudTaskGroups(events, true);
		assert.deepStrictEqual(groups.map(g => g.kind), ['division', 'agent']);
		assert.deepStrictEqual(states(groups), [['done', 'running'], ['done', 'running']]);
		assert.strictEqual(groups[0].items[0].roleName, '文書');
		assert.deepStrictEqual(states(cloudTaskGroups(events, false)), [['done', 'interrupted'], ['done', 'interrupted']]);
		assert.deepStrictEqual(states(cloudTaskGroups([...events, ev(8, 'task', { index: 1, status: 'failed' })], false)), [['done', 'failed']]);
		assert.deepStrictEqual(cloudTaskGroups(undefined, true), []);
	});

	test('local: a Division run is read from the chat text as it streams', () => {
		const at = (text: string, active = true) => localTaskGroups(null, text, active);
		const start = at(FLOW);
		assert.deepStrictEqual(start[0].items.map(i => i.title), ['市場調査', '画面', '実装 (API)', '最終レビュー']);
		assert.deepStrictEqual(states(start), [['pending', 'pending', 'pending', 'pending']]);

		const second = `${FLOW}\n---\n\n### 1. researcher — 市場調査\n\n本文\n1. **coder** — これは一覧ではない\n\`\`\`md\n### 3. coder — 例\n\`\`\`\n\n---\n\n### 2. designer — 画面\n\n`;
		assert.deepStrictEqual(states(at(second)), [['done', 'running', 'pending', 'pending']]);
		assert.strictEqual(taskProgress(at(second)[0].items).current?.title, '画面');
		assert.deepStrictEqual(states(at(second, false)), [['done', 'interrupted', 'pending', 'pending']]);

		const end = `${second}\n---\n\n### 3. coder — 実装 (API)\n\n⚠️ coder 実行エラー: 502\n\n---\n\n### 0. terminal — コマンドの実行（1 件）\n\n---\n\n### 4. reviewer — 最終レビュー\n\n<!-- DIVISION_REVIEWER_BEGIN -->\nOK\n<!-- DIVISION_REVIEWER_END -->\n`;
		assert.deepStrictEqual(states(at(end, false)), [['done', 'done', 'failed', 'done']]);

		// The next round has its own plan
		assert.deepStrictEqual(states(at(end + FLOW)), [['pending', 'pending', 'pending', 'pending']]);
	});

	test('local: unbalanced code fences in an answer do not hide the next steps', () => {
		const text = `${FLOW}### 1. researcher — 市場調査\n\n\`\`\`md\n\`\`\`js\nx\n\`\`\`\n\`\`\`\n\n---\n\n### 2. designer — 画面\n\n`;
		assert.deepStrictEqual(states(localTaskGroups(null, text, true)), [['done', 'running', 'pending', 'pending']]);
	});

	test('local: parallel branches and approvals', () => {
		const lanes = encodeParallelLog({ v: 1, lanes: [
			{ key: 0, step: 1, role: 'researcher', title: '', status: 'done', text: '### 4. reviewer — x' },
			{ key: 1, step: 2, role: 'designer', title: '', status: 'running', text: '' },
		] });
		assert.deepStrictEqual(states(localTaskGroups(null, FLOW + lanes, true)), [['done', 'running', 'pending', 'pending']]);

		// The run paused for approval after step 1 and resumed in the next message
		const finished = localTaskSource([
			assistant(`${FLOW}### 1. researcher — 市場調査\n\n本文`),
			{ role: 'flow_review', status: 'approved' } as unknown as ChatMessage,
		]);
		assert.deepStrictEqual(states(localTaskGroups(finished, '', false)), [['done', 'pending', 'pending', 'pending']]);
		const resumed = '## 📋 FLOW（承認により再開）\n\n続き\n\n### 2. designer — 画面\n\n';
		assert.deepStrictEqual(states(localTaskGroups(finished, resumed, true)), [['done', 'running', 'pending', 'pending']]);
		// Reading the stream leaves the finished part alone
		assert.deepStrictEqual(states(localTaskGroups(finished, '', false)), [['done', 'pending', 'pending', 'pending']]);
	});

	test('local: the newest list wins', () => {
		const tool = { role: 'tool', name: 'update_plan', type: 'success', params: { plan: plan(['読む', 'completed'], ['直す', 'in_progress']), explanation: null } } as unknown as ChatMessage;
		const groups = localTaskGroups(localTaskSource([assistant(FLOW), tool, assistant('直しました。')]), '', true);
		assert.deepStrictEqual(groups.map(g => g.kind), ['agent']);
		assert.deepStrictEqual(states(groups), [['done', 'running']]);

		const todos = localTaskGroups(localTaskSource([tool, assistant('- [x] 済\n- [ ] 残り')]), '', false);
		assert.deepStrictEqual(todos[0].items, [{ title: '済', state: 'done' }, { title: '残り', state: 'pending' }]);
		assert.deepStrictEqual(localTaskGroups(localTaskSource([assistant('こんにちは')]), '', true), []);
	});
});
