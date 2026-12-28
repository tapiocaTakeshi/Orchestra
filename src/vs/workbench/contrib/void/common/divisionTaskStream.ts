/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// The events of Division's POST /api/tasks/execute, and the notice for documents a run could not write.
//
// An event names its type in the `event:` line, in the data's `type`, or in both (the server used to send only
// `type`). Reading the `event:` line alone took a provider error for an unknown event, so the role looked as if it
// had answered with nothing, and added the model's thinking to the document.

export type TaskStreamState = {
	output: string;
	error?: string;
	provider: string;
	durationMs: number;
	/** The closing event arrived; without it the answer was cut off. */
	closed: boolean;
};

export const newTaskStreamState = (): TaskStreamState => ({ output: '', provider: '', durationMs: 0, closed: false });

const str = (v: unknown): string => typeof v === 'string' ? v : '';

/** Adds one event to `state`; returns the text to show, if the event carried any. */
export const applyTaskStreamEvent = (state: TaskStreamState, eventName: string, data: any): string => {
	if (!data || typeof data !== 'object') { return ''; }
	switch (eventName || str(data.type)) {
		case 'thinking':
			return '';
		case 'error':
			state.closed = true;
			state.error = str(data.error) || str(data.message) || 'Stream error';
			return '';
		case 'done':
		case 'finish':
			state.closed = true;
			// The final answer replaces the chunks (the server may have dropped a tool call at its end).
			if (str(data.output)) { state.output = data.output; }
			if (str(data.provider)) { state.provider = data.provider; }
			if (typeof data.durationMs === 'number') { state.durationMs = data.durationMs; }
			if (data.status === 'error' && !state.error) { state.error = str(data.errorMsg) || 'Execution failed'; }
			return '';
		default: {
			const text = str(data.text);
			state.output += text;
			return text;
		}
	}
};

/** The result once the stream has ended. A cut-off answer is an error: half a document must not replace a whole one. */
export const finishTaskStream = (state: TaskStreamState): { output: string; error?: string; provider: string; durationMs: number } => {
	const { closed, ...result } = state;
	return closed || result.error ? result : { ...result, error: '回答の途中で接続が切れました' };
};

/** A document (.division/<file>) a role should have written in this run, and why it did not. */
export type MissingDeliverable = { role: string; title: string; file: string; reason: string };

/** Said once at the end of a run, so a missing document never goes unnoticed; '' when nothing is missing. */
export const missingDeliverablesMarkdown = (missing: MissingDeliverable[]): string => {
	if (missing.length === 0) { return ''; }
	return [
		'',
		'---',
		'',
		`### ⚠️ 保存できなかった成果物（${missing.length} 件）`,
		'',
		...missing.map(m => `- **${m.role}${m.title ? ` — ${m.title}` : ''}**（\`.division/${m.file}\`）: ${m.reason.replace(/\s+/g, ' ').slice(0, 300)}`),
		'',
		'以前の内容がある場合は、そのまま残しています。もう一度実行するか、そのロールのモデルを変えてお試しください。',
		'',
		'',
	].join('\n');
};
