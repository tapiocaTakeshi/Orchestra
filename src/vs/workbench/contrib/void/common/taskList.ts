/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// The task list shown beside a conversation: the current plan and how far it is. Three things write one:
//   - a Division project's plan (the leader's steps, one per role)
//   - the agent's own checklist (the update_plan tool)
//   - a "To Do" section in an answer
// In the cloud these are events; in a local chat the Division run is text in the chat message
// (sendLLMMessage.impl.ts writes the "📋 FLOW" list, then one "### N. role — title" heading per step).
// Also sent to the phone for the PC's chat (remoteControlTypes.ts).

import type { ChatMessage } from './chatThreadServiceTypes.js';
import type { CloudSessionEvent } from './cloudAgentTypes.js';
import { decodeParallelLog, PARALLEL_LOG_LANG } from './parallelLog.js';

/** interrupted: it had started when the run stopped. */
export type TaskState = 'pending' | 'running' | 'done' | 'failed' | 'interrupted';
export type TaskItem = { title: string; state: TaskState; /** Role slug */ role?: string; /** Role name to show */ roleName?: string; model?: string };
/** division: the team's plan. agent: the checklist of the agent that is working. */
export type TaskGroup = { kind: 'division' | 'agent'; items: TaskItem[] };

export const taskProgress = (items: readonly TaskItem[]) => ({
	done: items.filter(i => i.state === 'done').length,
	failed: items.filter(i => i.state === 'failed').length,
	total: items.length,
	current: items.find(i => i.state === 'running') ?? null,
});

const str = (v: unknown): string => typeof v === 'string' ? v.trim() : '';

/** update_plan's steps. A step still in progress after the run has stopped is not running any more. */
const agentItems = (plan: unknown, active: boolean): TaskItem[] => (Array.isArray(plan) ? plan : []).flatMap((s): TaskItem[] => {
	const title = str(s?.step);
	if (!title) { return []; }
	const state: TaskState = s.status === 'completed' ? 'done' : s.status !== 'in_progress' ? 'pending' : active ? 'running' : 'interrupted';
	return [{ title, state }];
});

// ---------------------------------------------------------------- cloud

/** The latest plan of a cloud agent. While a Division step is being worked on, that agent's checklist comes second. */
export const cloudTaskGroups = (events: readonly CloudSessionEvent[] | undefined, active: boolean): TaskGroup[] => {
	let division: { tasks: any[]; states: Map<number, TaskState> } | null = null;
	let agent: unknown = null;
	for (const ev of events ?? []) {
		const d = ev.data;
		if (ev.type === 'plan') {
			division = { tasks: Array.isArray(d?.tasks) ? d.tasks.filter((t: unknown) => t && typeof t === 'object') : [], states: new Map() };
			agent = null;
		}
		else if (ev.type === 'task' && division && typeof d?.index === 'number') {
			division.states.set(d.index, d.status === 'done' ? 'done' : d.status === 'failed' ? 'failed' : active ? 'running' : 'interrupted');
			// The checklist belonged to the step before
			agent = null;
		}
		else if (ev.type === 'tool' && d?.name === 'update_plan' && d.ok !== false && Array.isArray(d.plan)) {
			agent = d.plan;
		}
	}
	const groups: TaskGroup[] = [];
	if (division?.tasks.length) {
		const { tasks, states } = division;
		groups.push({
			kind: 'division',
			items: tasks.map((t): TaskItem => ({
				title: str(t.title) || str(t.roleName) || str(t.role),
				state: states.get(t.index) ?? 'pending',
				role: str(t.role),
				roleName: str(t.roleName) || str(t.role),
				...(str(t.model) ? { model: str(t.model) } : {}),
			})),
		});
	}
	const items = agentItems(agent, active);
	if (items.length) { groups.push({ kind: 'agent', items }); }
	return groups;
};

// ---------------------------------------------------------------- local

type FlowStep = { step: number; role: string; title: string; state: TaskState };
/** What has been read of a local Division run so far. */
type FlowScan = { steps: FlowStep[]; /** Inside the step list under the FLOW heading */ listing: boolean; current: number | null };

const FLOW_HEADING = /^##\s+📋\s+FLOW\s*$/u;
const FLOW_ITEM = /^(\d+)\.\s+\*\*([A-Za-z][\w-]*)\*\*\s+—\s*(.*)$/;
const STEP_HEADING = /^###\s+(\d+)\.\s+([A-Za-z][\w-]*)\s+—\s*(.*)$/;
/** What the run adds after a title: dependencies, loop round, parallel, approval */
const TITLE_NOTES = /\s*(?:_\([^)]*\)_|🔒\s*_承認_)\s*$/u;
const STEP_ERROR = /^⚠️\s+(?:[A-Za-z][\w-]*\s+実行エラー|画像生成エラー|file-search エラー|Reviewer エラー)/u;
const LANE_STATES: Record<string, TaskState> = { waiting: 'pending', running: 'running', done: 'done', error: 'failed', stopped: 'interrupted' };

const cleanTitle = (raw: string): string => {
	let title = raw.trim();
	while (TITLE_NOTES.test(title)) { title = title.replace(TITLE_NOTES, ''); }
	return title;
};

const settle = (scan: FlowScan, state: TaskState) => {
	const open = scan.steps.find(s => s.step === scan.current);
	if (open?.state === 'running') { open.state = state; }
	scan.current = null;
};

/** Read one more chat message of a run. */
const scanFlow = (scan: FlowScan, text: string): void => {
	let fence: { marker: string; lang: string } | null = null;
	for (const line of text.split('\n')) {
		const heading = STEP_HEADING.exec(line);
		const headed = heading && scan.steps.find(s => s.step === Number(heading[1]) && s.role === heading[2]);
		// An answer with unbalanced ``` would swallow the headings after it; one that is exactly a step's ends the block
		if (fence && headed && headed.title === cleanTitle(heading[3])) { fence = null; }
		const mark = /^\s*(`{3,})\s*([\w-]*)/.exec(line);
		if (fence) {
			if (mark && !mark[2] && mark[1].length >= fence.marker.length) { fence = null; }
			else if (fence.lang === PARALLEL_LOG_LANG) {
				for (const lane of decodeParallelLog(line)?.lanes ?? []) {
					const step = scan.steps.find(s => s.step === lane.step);
					if (step) { step.state = LANE_STATES[lane.status]; }
				}
			}
			continue;
		}
		if (mark) {
			fence = { marker: mark[1], lang: mark[2] };
			if (fence.lang === PARALLEL_LOG_LANG) { settle(scan, 'done'); }
			continue;
		}
		if (FLOW_HEADING.test(line)) {
			scan.steps = [];
			scan.current = null;
			scan.listing = true;
			continue;
		}
		const item = scan.listing ? FLOW_ITEM.exec(line) : null;
		if (item) {
			scan.steps.push({ step: Number(item[1]), role: item[2], title: cleanTitle(item[3]), state: 'pending' });
			continue;
		}
		if (heading) {
			settle(scan, 'done');
			scan.listing = false;
			if (headed) { headed.state = 'running'; scan.current = headed.step; }
			continue;
		}
		if (scan.current !== null) {
			if (STEP_ERROR.test(line)) { settle(scan, 'failed'); }
			else if (line.startsWith('<!-- DIVISION_REVIEWER_END -->') || line.startsWith('## ✅')) { settle(scan, 'done'); }
		}
	}
};

export type TodoItem = { text: string; done: boolean };

/** The checklist an answer contains: checkboxes, or the list under a "To Do" heading. */
export const extractAssistantTodos = (content: string): TodoItem[] => {
	const todos: TodoItem[] = [];
	let inTodoSection = false;

	for (const rawLine of content.split('\n')) {
		const line = rawLine.trim();
		if (!line) { continue; }

		const headingText = line.replace(/^#{1,6}\s*/, '').replace(/[:：]\s*$/, '').trim();
		if (/^(to[\s-]?do|todos|todo list|やること|タスク|実行項目|作業項目|次にやること)$/i.test(headingText)) {
			inTodoSection = true;
			continue;
		}

		if (inTodoSection && /^#{1,6}\s+/.test(line) && !/todo|to do|やること|タスク|実行項目|作業項目/i.test(line)) {
			inTodoSection = false;
		}

		const checkboxMatch = line.match(/^[-*]\s+\[([ xX])\]\s+(.+)$/);
		const numberedMatch = line.match(/^\d+[.)]\s+(.+)$/);
		const bulletMatch = line.match(/^[-*]\s+(.+)$/);

		if (checkboxMatch) { todos.push({ done: checkboxMatch[1].toLowerCase() === 'x', text: checkboxMatch[2].trim() }); }
		else if (inTodoSection && numberedMatch) { todos.push({ done: false, text: numberedMatch[1].trim() }); }
		else if (inTodoSection && bulletMatch) { todos.push({ done: false, text: bulletMatch[1].trim() }); }

		if (todos.length >= 12) { break; }
	}

	return todos.filter(todo => todo.text && !/^判定[:：]/.test(todo.text));
};

/** Where a local chat's list comes from, up to some message. */
export type LocalTaskSource =
	| { type: 'flow'; scan: FlowScan }
	| { type: 'plan'; plan: unknown }
	| { type: 'todos'; todos: TodoItem[] }
	| null;

const addText = (source: LocalTaskSource, text: string): LocalTaskSource => {
	const startsFlow = text.includes('📋 FLOW') && text.split('\n').some(l => FLOW_HEADING.test(l));
	if (startsFlow || source?.type === 'flow') {
		const scan: FlowScan = source?.type === 'flow'
			? { ...source.scan, steps: source.scan.steps.map(s => ({ ...s })) }
			: { steps: [], listing: false, current: null };
		scanFlow(scan, text);
		if (scan.steps.length) { return { type: 'flow', scan }; }
	}
	const todos = extractAssistantTodos(text);
	return todos.length ? { type: 'todos', todos } : source;
};

/** Read a thread's finished messages. Keep the result while an answer streams in; only the new text is read then. */
export const localTaskSource = (messages: readonly ChatMessage[]): LocalTaskSource => {
	let source: LocalTaskSource = null;
	for (const m of messages) {
		if (m.role === 'assistant') { source = addText(source, m.displayContent); }
		else if (m.role === 'tool' && m.name === 'update_plan' && (m.type === 'success' || m.type === 'running_now')) {
			source = { type: 'plan', plan: (m.params as { plan?: unknown } | null)?.plan };
		}
		// The step is finished; the run waits for the user
		else if (m.role === 'flow_review' && source?.type === 'flow') { settle(source.scan, 'done'); }
	}
	return source;
};

export const localTaskGroups = (finished: LocalTaskSource, streaming: string, active: boolean): TaskGroup[] => {
	const source = streaming ? addText(finished, streaming) : finished;
	if (!source) { return []; }
	if (source.type === 'flow') {
		return [{
			kind: 'division',
			items: source.scan.steps.map((s): TaskItem => ({
				title: s.title || s.role,
				role: s.role,
				state: s.state === 'running' && !active ? 'interrupted' : s.state,
			})),
		}];
	}
	const items = source.type === 'plan'
		? agentItems(source.plan, active)
		: source.todos.map((t): TaskItem => ({ title: t.text, state: t.done ? 'done' : 'pending' }));
	return items.length ? [{ kind: 'agent', items }] : [];
};
