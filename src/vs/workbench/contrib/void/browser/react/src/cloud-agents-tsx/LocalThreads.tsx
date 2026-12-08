/*--------------------------------------------------------------------------------------
 *  Copyright 2025 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// エージェントの画面 (CloudAgentsPanel.tsx) の、ローカルのスレッド用の部品。
//
//   - 左の一覧に混ぜる、ローカルのスレッドの行 (useLocalThreadRows)
//   - 手前のローカルのスレッド (useCurrentLocalThread) と、その会話の上のヘッダー (LocalThreadHeader)
//   - 右の列: そのスレッドが変更したファイルと差分 (useLocalChangedFiles / LocalChangesPanel)
//
// 会話と入力欄そのものは SidebarChat が描く。ここで用意するのは「一覧の行・ヘッダー・変更」だけで、
// クラウドの Conversation のヘッダー / ReviewPanel と同じ形・同じ寸法にしてある
// (実行環境を切り替えても、列の見た目が変わらないようにするため)。

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, CodeXml, FileText, PanelRight, Square, Trash2, Undo2, X } from 'lucide-react';

import { URI } from '../../../../../../../base/common/uri.js';
import { EndOfLinePreference } from '../../../../../../../editor/common/model.js';
import type { IModelService } from '../../../../../../../editor/common/services/model.js';
import type { ChatMessage } from '../../../../common/chatThreadServiceTypes.js';
import type { IEditCodeService } from '../../../editCodeServiceInterface.js';
import { useAccessor, useAgentWorkspaceState, useChatThreadsState, useCommandBarState, useLocalThreadStatuses } from '../util/services.js';
import type { LocalThreadStatus } from '../util/services.js';
import { TranslationKey, useTranslation } from '../util/i18n.js';
import { AiLoading } from '../util/AiLoading.js';
import { diffLines as jsDiffLines } from '../diff/index.js';
import type { Change } from '../diff/index.js';
import { C, DiffView, EnvBadge, HEADER_HEIGHT, MAX_DIFF_LINES, Spinner, buttonStyle, ellipsis, tint } from './shared.js';


/**
 * 中身が同じ要素は前の要素をそのまま使い、全部同じなら前の配列を返す。
 * サービスの状態はメッセージが 1 つ増えるたびに作り直されるが、一覧の見た目はほとんど変わらないので、
 * 受け取る側 (行のコンポーネントや useMemo) が無駄に描き直さずに済むようにする。
 */
const reuseItems = <T,>(prev: T[], next: T[], keyOf: (item: T) => string, same: (a: T, b: T) => boolean): T[] => {
	if (!prev.length) return next;
	const byKey = new Map<string, T>();
	for (const item of prev) byKey.set(keyOf(item), item);
	let identical = prev.length === next.length;
	const out = next.map((item, i) => {
		const old = byKey.get(keyOf(item));
		const kept = old !== undefined && same(old, item) ? old : item;
		if (kept !== prev[i]) identical = false;
		return kept;
	});
	return identical ? prev : out;
};


// ---------------------------------------------------------------------------
// スレッド (一覧の行と、手前のスレッド)
// ---------------------------------------------------------------------------

export type LocalThreadRow = { id: string; title: string; updatedAt: string; status: LocalThreadStatus };

const TITLE_MAX = 80;

type UserMessage = Extract<ChatMessage, { role: 'user' }>;

// 見出しは最初のユーザーメッセージだけで決まる。スレッドが何百あっても、状態が変わるたびに文字列を切り直さないよう覚えておく
// (メッセージのオブジェクトは編集されるまで同じものが使い回される)
const titleOfMessage = new WeakMap<UserMessage, string>();

const firstLine = (text: string | undefined): string => {
	if (!text) return '';
	const start = text.search(/\S/);
	if (start < 0) return '';
	// 要るのは先頭の 1 行だけ。長い貼り付けを丸ごと行に分けないよう、必要な分だけ取り出す
	const newline = text.indexOf('\n', start);
	const line = text.slice(start, newline < 0 ? start + 400 : Math.min(newline, start + 400)).trim();
	const chars = Array.from(line);
	return chars.length > TITLE_MAX ? `${chars.slice(0, TITLE_MAX - 1).join('').trimEnd()}…` : line;
};

/** スレッドの見出し: 最初のユーザーメッセージの 1 行目。なければ '' (呼ぶ側が「無題のスレッド」を出す) */
const threadTitle = (messages: ChatMessage[]): string => {
	const first = messages.find((m): m is UserMessage => m.role === 'user');
	if (!first) return '';
	let title = titleOfMessage.get(first);
	if (title === undefined) {
		title = firstLine(first.displayContent) || firstLine(first.content);
		titleOfMessage.set(first, title);
	}
	return title;
};

const sameThreadRow = (a: LocalThreadRow, b: LocalThreadRow) =>
	a.title === b.title && a.updatedAt === b.updatedAt && a.status === b.status;

/**
 * 一覧に出すローカルのスレッド。メッセージが 1 つ以上あるものだけを、新しい順に返す
 * (メッセージのないスレッドは「新しいスレッド」の画面そのものなので、行にはしない)。
 */
export const useLocalThreadRows = (): LocalThreadRow[] => {
	const { allThreads } = useChatThreadsState();
	const statuses = useLocalThreadStatuses();
	const previous = useRef<LocalThreadRow[]>([]);
	return useMemo(() => {
		const rows: LocalThreadRow[] = [];
		for (const id in allThreads) {
			const thread = allThreads[id];
			if (!thread || !thread.messages?.length) continue;
			rows.push({ id, title: threadTitle(thread.messages), updatedAt: thread.lastModified ?? '', status: statuses[id] ?? 'idle' });
		}
		// lastModified は ISO 形式 (UTC) なので、文字列のまま比べれば時刻順になる
		rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
		previous.current = reuseItems(previous.current, rows, row => row.id, sameThreadRow);
		return previous.current;
	}, [allThreads, statuses]);
};

/** 手前のローカルのスレッド。hasMessages が false なら「新しいスレッド」の画面を出す */
export const useCurrentLocalThread = (): { id: string; title: string; hasMessages: boolean; status: LocalThreadStatus } => {
	const { allThreads, currentThreadId } = useChatThreadsState();
	const statuses = useLocalThreadStatuses();
	const messages = allThreads[currentThreadId]?.messages;
	const hasMessages = !!messages?.length;
	const title = messages ? threadTitle(messages) : '';
	const status = statuses[currentThreadId] ?? 'idle';
	return useMemo(() => ({ id: currentThreadId, title, hasMessages, status }), [currentThreadId, title, hasMessages, status]);
};


// ---------------------------------------------------------------------------
// 変更されたファイル (手前のローカルのスレッドの分)
//
// どのファイルか:
//   (a) スレッドのチェックポイント (role: 'checkpoint') に中身が記録されているファイル。
//       エージェントは編集の直前にそのファイルを記録するので、最初の記録が「このスレッドが触る前の中身」になる
//   (b) まだ確認していないエージェントの編集が残っているファイル (IVoidCommandBarService)。
//       こちらはスレッドごとではなくウィンドウ全体の一覧
// いまの中身: テキストモデルが読み込まれていればその中身、なければ最後のチェックポイントが覚えている中身。
// ---------------------------------------------------------------------------

export type LocalChangedFile = {
	uri: URI;
	fsPath: string;
	/** 表示用のパス。ワークスペースのフォルダの中なら相対パス、外なら fsPath (区切りは /) */
	displayPath: string;
	/** まだ確認していないエージェントの編集がある (採用 / 元に戻す ができる) */
	pending: boolean;
	/** エージェントがいま書き込んでいる */
	streaming: boolean;
	/** 追加・削除された行数 (diffStatus が 'ready' のときだけ意味がある) */
	added: number;
	removed: number;
	/** DiffView に渡す unified diff。出せないときは undefined (理由は diffStatus) */
	diffLines: string[] | undefined;
	/**
	 * 'ready': 計算済み / 'computing': まだ (書き込み中、または順番待ち) /
	 * 'tooLarge': 大きすぎて計算しない / 'unavailable': 変更前の中身が分からない
	 */
	diffStatus: 'ready' | 'computing' | 'tooLarge' | 'unavailable';
};

type FileDiff = { added: number; removed: number; lines: string[] | undefined; status: LocalChangedFile['diffStatus'] };

/** これより大きいファイル (片側の文字数) は差分を計算しない */
const MAX_DIFF_CHARS = 400_000;
/** jsdiff に許す編集の行数。大きく違う 2 つの文章は計算時間が行数の 2 乗で伸びるので、ここで打ち切る (この値で最悪 0.2 秒ほど) */
const MAX_DIFF_EDITS = 2000;
/** 変更の前後に付ける、変わっていない行の数 */
const CONTEXT_LINES = 3;
/** 1 回の描画で差分の計算に使ってよい時間。超えた分は次の回に回す (ファイルが多いスレッドで固まらないように) */
const DIFF_BUDGET_MS = 24;
const NO_EOL_MARKER = '\\ No newline at end of file';

/** 変更前と同じ中身 (差分なし) */
const DIFF_NONE: FileDiff = { added: 0, removed: 0, lines: [], status: 'ready' };
const DIFF_COMPUTING: FileDiff = { added: 0, removed: 0, lines: undefined, status: 'computing' };
const DIFF_TOO_LARGE: FileDiff = { added: 0, removed: 0, lines: undefined, status: 'tooLarge' };
const DIFF_UNAVAILABLE: FileDiff = { added: 0, removed: 0, lines: undefined, status: 'unavailable' };

/**
 * jsdiff の結果を、shared.tsx の DiffView / parseDiffLines が読む unified diff の行にする
 * ('@@ -a,b +c,d @@' の見出しと、' ' / '+' / '-' で始まる行。前後 3 行の文脈つき)。
 */
const buildUnifiedDiff = (changes: Change[]): { lines: string[]; added: number; removed: number } => {
	const out: string[] = [];
	let added = 0, removed = 0;
	// 次に読む行の番号 (1 始まり)
	let oldNo = 1, newNo = 1;
	let hunkOpen = false;
	let headerIdx = -1;
	let hunkOldStart = 0, hunkNewStart = 0, hunkOldCount = 0, hunkNewCount = 0;

	// DiffView は MAX_DIFF_LINES 行までしか出さない。それより先は行数だけ数えて、文字列は作らない
	// (1 行だけ多く作っておくと、DiffView が「途中で切りました」を出す)
	const emit = (line: string) => { if (out.length <= MAX_DIFF_LINES) out.push(line); };
	const openHunk = (oldStart: number, newStart: number) => {
		hunkOpen = true;
		headerIdx = out.length <= MAX_DIFF_LINES ? out.push('') - 1 : -1;
		hunkOldStart = oldStart; hunkNewStart = newStart; hunkOldCount = 0; hunkNewCount = 0;
	};
	const closeHunk = () => {
		if (!hunkOpen) return;
		// 行数が 0 の側は「その位置の 1 つ前の行」を書くのが unified diff の決まり
		if (headerIdx >= 0) out[headerIdx] = `@@ -${hunkOldCount ? hunkOldStart : hunkOldStart - 1},${hunkOldCount} +${hunkNewCount ? hunkNewStart : hunkNewStart - 1},${hunkNewCount} @@`;
		hunkOpen = false;
		headerIdx = -1;
	};
	const emitContext = (lines: string[], from: number, to: number) => {
		for (let i = from; i < to; i++) emit(` ${lines[i]}`);
		hunkOldCount += to - from;
		hunkNewCount += to - from;
	};

	for (let i = 0; i < changes.length; i++) {
		const change = changes[i];
		const lines = change.value.split('\n');
		// 改行で終わっていれば最後に空の要素が付く。付かないのは、ファイルの最後の行が改行なしのとき
		const noEol = lines[lines.length - 1] !== '';
		if (!noEol) lines.pop();
		const n = lines.length;

		if (change.added || change.removed) {
			if (!hunkOpen) openHunk(oldNo, newNo);
			const sign = change.added ? '+' : '-';
			for (const line of lines) emit(sign + line);
			if (noEol) emit(NO_EOL_MARKER);
			if (change.added) { added += n; hunkNewCount += n; newNo += n; }
			else { removed += n; hunkOldCount += n; oldNo += n; }
			continue;
		}

		// 変わっていない行のかたまり
		const isLast = i === changes.length - 1;
		let from = 0;
		if (hunkOpen) {
			if (!isLast && n <= CONTEXT_LINES * 2) {
				// 次の変更がすぐ近くにあるので、同じハンクのままつなぐ
				emitContext(lines, 0, n);
				oldNo += n; newNo += n;
				continue;
			}
			from = Math.min(n, CONTEXT_LINES);
			emitContext(lines, 0, from);
			if (noEol && from === n) emit(NO_EOL_MARKER);
			closeHunk();
		}
		if (!isLast) {
			const start = Math.max(from, n - CONTEXT_LINES);
			openHunk(oldNo + start, newNo + start);
			emitContext(lines, start, n);
		}
		oldNo += n; newNo += n;
	}
	closeHunk();
	return { lines: out, added, removed };
};

/**
 * jsdiff が打ち切ったとき用の粗い差分: 先頭と末尾の同じ行を除いた残りを、まるごと「削除して追加」として扱う。
 * 最小の差分ではないが、正しい差分ではある (ほぼ全部を書き直したファイルなら、これで十分)。
 */
const coarseChanges = (oldText: string, newText: string): Change[] => {
	// 改行を行の側に付けたまま分ける (最後の行に改行があるかどうかの違いも、行の違いとして扱える)
	const a = oldText.split(/(?<=\n)/);
	const b = newText.split(/(?<=\n)/);
	const max = Math.min(a.length, b.length);
	let head = 0;
	while (head < max && a[head] === b[head]) head++;
	let tail = 0;
	while (tail < max - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
	const changes: Change[] = [];
	const push = (lines: string[], added: boolean, removed: boolean) => {
		if (lines.length) changes.push({ value: lines.join(''), count: lines.length, added, removed });
	};
	push(a.slice(0, head), false, false);
	push(a.slice(head, a.length - tail), false, true);
	push(b.slice(head, b.length - tail), true, false);
	push(a.slice(a.length - tail), false, false);
	return changes;
};

const computeFileDiff = (oldText: string, newText: string): FileDiff => {
	if (oldText === newText) return DIFF_NONE;
	if (oldText.length > MAX_DIFF_CHARS || newText.length > MAX_DIFF_CHARS) return DIFF_TOO_LARGE;
	let changes: Change[];
	if (!oldText) changes = [{ value: newText, added: true, removed: false }];
	else if (!newText) changes = [{ value: oldText, added: false, removed: true }];
	else {
		// 型では Change[] だが、maxEditLength を超えると undefined が返る
		const exact: Change[] | undefined = jsDiffLines(oldText, newText, { maxEditLength: MAX_DIFF_EDITS });
		changes = exact ?? coarseChanges(oldText, newText);
	}
	return { ...buildUnifiedDiff(changes), status: 'ready' };
};

/**
 * 確認待ちの編集 (差分ゾーン) から「変更前の中身」を作り直す。チェックポイントに記録のないファイル用。
 * 差分ゾーンは、いまの中身の startLine〜endLine が元は originalCode だった、という記録なので、その範囲を戻せばよい。
 */
const baselineFromDiffZones = (editCodeService: IEditCodeService, fsPath: string, currentText: string): string | null => {
	const ids = editCodeService.diffAreasOfURI[fsPath];
	if (!ids) return null;
	const zones: { startLine: number; endLine: number; originalCode: string }[] = [];
	for (const id of ids) {
		const area = editCodeService.diffAreaOfId[id];
		if (area?.type === 'DiffZone') zones.push(area);
	}
	if (!zones.length) return null;
	// 下のゾーンから戻す (上にあるゾーンの行番号がずれないように)
	zones.sort((a, b) => b.startLine - a.startLine);
	let lines = currentText.split('\n');
	for (const zone of zones) {
		const original = zone.originalCode.replace(/\r\n/g, '\n').split('\n');
		lines = [...lines.slice(0, zone.startLine - 1), ...original, ...lines.slice(zone.endLine)];
	}
	return lines.join('\n');
};


/** チェックポイントに記録のあるファイル。baseline = 最初の記録 (このスレッドが触る前)、last = 最後の記録 */
type CheckpointFile = { uri: URI; fsPath: string; displayPath: string; baseline: string; last: string };

const collectCheckpointFiles = (messages: ChatMessage[] | undefined, toDisplayPath: (uri: URI) => string): CheckpointFile[] => {
	if (!messages) return [];
	const byPath = new Map<string, CheckpointFile>();
	for (const message of messages) {
		if (message.role !== 'checkpoint') continue;
		const snapshots = message.voidFileSnapshotOfURI;
		for (const fsPath in snapshots) {
			const code = snapshots[fsPath]?.entireFileCode;
			if (typeof code !== 'string') continue;
			const known = byPath.get(fsPath);
			if (known) known.last = code;
			else {
				const uri = URI.file(fsPath);
				byPath.set(fsPath, { uri, fsPath, displayPath: toDisplayPath(uri), baseline: code, last: code });
			}
		}
	}
	return [...byPath.values()];
};

const useDisplayPath = () => {
	const workspaceContextService = useAccessor().get('IWorkspaceContextService');
	return useCallback((uri: URI): string => {
		const fsPath = uri.fsPath;
		const root = workspaceContextService.getWorkspaceFolder(uri)?.uri.fsPath;
		// ドライブ文字の大文字・小文字が違っても中だと判定されることがあるので、比べるときはそろえる
		const inside = !!root && fsPath.length > root.length && fsPath.slice(0, root.length).toLowerCase() === root.toLowerCase();
		const path = (inside ? fsPath.slice(root.length) : fsPath).replace(/\\/g, '/');
		return inside ? path.replace(/^\/+/, '') : path;
	}, [workspaceContextService]);
};

const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const dirname = (path: string) => {
	const i = path.lastIndexOf('/');
	return i < 0 ? '' : i === 0 ? '/' : path.slice(0, i);
};


/** ファイルの「いまの中身」。中身を取り出すのは高くつくので、まず鍵 (モデルの版) と長さだけで済ませる */
type CurrentText = { modelKey: string | null; snapshot: string | null; length: number; read: () => string };

const currentTextOf = (modelService: IModelService, uri: URI, lastSnapshot: string | null): CurrentText | null => {
	const model = modelService.getModel(uri);
	if (model && !model.isDisposed()) {
		// チェックポイントの中身は改行が LF なので、こちらも LF でそろえる
		return {
			modelKey: `${model.id}@${model.getVersionId()}`,
			snapshot: null,
			length: model.getValueLength(EndOfLinePreference.LF),
			read: () => model.getValue(EndOfLinePreference.LF),
		};
	}
	if (lastSnapshot === null) return null;
	return { modelKey: null, snapshot: lastSnapshot, length: lastSnapshot.length, read: () => lastSnapshot };
};

/**
 * ファイルごとの計算結果。「変更前の中身」と「いまの中身」(モデルの版) が同じ間は使い回す。
 * エージェントが動いている間は何度も描き直すが、ほとんどのファイルは変わっていないので、ここで計算を省く。
 * ヘッダーの件数と変更パネルで同じ結果を使えるよう、コンポーネントの外に置く。
 */
type FileCacheEntry = {
	baseline: string | null;
	modelKey: string | null;
	snapshot: string | null;
	zoneKey: string;
	unchanged?: boolean;
	diff?: FileDiff;
	/** 中身が変わる前の差分。書き込み中など、計算し直せない間はこれを見せておく */
	staleDiff?: FileDiff;
};
const fileCache = new Map<string, FileCacheEntry>();

const cacheEntryFor = (fsPath: string, baseline: string | null, current: CurrentText, zoneKey: string): FileCacheEntry => {
	const entry = fileCache.get(fsPath);
	if (entry && entry.baseline === baseline && entry.modelKey === current.modelKey && entry.snapshot === current.snapshot && entry.zoneKey === zoneKey) return entry;
	const fresh: FileCacheEntry = { baseline, modelKey: current.modelKey, snapshot: current.snapshot, zoneKey, staleDiff: entry?.diff ?? entry?.staleDiff };
	fileCache.set(fsPath, fresh);
	return fresh;
};

/** 触ったが結局変わっていないか (エージェントの編集を断った・元に戻した) */
const isUnchangedFile = (modelService: IModelService, file: CheckpointFile): boolean => {
	const current = currentTextOf(modelService, file.uri, file.last);
	if (!current) return false;
	const entry = cacheEntryFor(file.fsPath, file.baseline, current, '');
	// 長さが違えば中身を取り出すまでもない
	entry.unchanged ??= current.length === file.baseline.length && current.read() === file.baseline;
	// 同じなら差分も「なし」で決まり (あとでまた書き換えられたとき、古い差分を見せ続けないためにも入れておく)
	if (entry.unchanged) entry.diff ??= DIFF_NONE;
	return entry.unchanged;
};

type ChangedMember = {
	uri: URI;
	fsPath: string;
	displayPath: string;
	pending: boolean;
	streaming: boolean;
	/** このスレッドが触る前の中身 (チェックポイントに記録があるとき) */
	baseline: string | null;
	/** 最後のチェックポイントが覚えている中身 (モデルが読み込まれていないときの「いまの中身」) */
	lastSnapshot: string | null;
	/** baseline がないときに使う、差分ゾーンと差分の id。採用 / 元に戻す で変わるので、基準を作り直す合図になる */
	zoneKey: string;
};

/** 中身の変化をまとめて知らせる間隔 */
const MODEL_CHANGE_DELAY_MS = 250;

/**
 * 変更されたファイルの一覧 (差分は含まない)。ヘッダーの件数はこれだけで出せる。
 * ここまでは、キーを数えるのと、覚えてある「変わっていないか」を引くだけで済む。
 */
const useChangedMembers = (): ChangedMember[] => {
	const accessor = useAccessor();
	const modelService = accessor.get('IModelService');
	const { allThreads, currentThreadId } = useChatThreadsState();
	const commandBarState = useCommandBarState();
	const { agentViewVisible } = useAgentWorkspaceState();
	const toDisplayPath = useDisplayPath();
	const [modelTick, setModelTick] = useState(0);

	// messages はそのスレッドにメッセージが増えたときだけ作り直されるので、チェックポイントを数え直すのもそのときだけ
	const messages = allThreads[currentThreadId]?.messages;
	const checkpointFiles = useMemo(() => collectCheckpointFiles(messages, toDisplayPath), [messages, toDisplayPath]);

	const { members, watchKey } = useMemo(() => {
		const { stateOfURI, sortedURIs } = commandBarState;
		const inCommandBar = new Set<string>();
		for (const uri of sortedURIs) inCommandBar.add(uri.fsPath);
		const reviewStateOf = (fsPath: string) => {
			const state = inCommandBar.has(fsPath) ? stateOfURI[fsPath] : undefined;
			return { state, pending: !!state && state.sortedDiffIds.length > 0, streaming: !!state?.isStreaming };
		};

		const members: ChangedMember[] = [];
		const tracked = new Set<string>();
		const watch: string[] = [];
		for (const file of checkpointFiles) {
			tracked.add(file.fsPath);
			const { pending, streaming } = reviewStateOf(file.fsPath);
			if (!streaming) watch.push(file.fsPath);
			if (!pending && !streaming && isUnchangedFile(modelService, file)) continue;
			members.push({ uri: file.uri, fsPath: file.fsPath, displayPath: file.displayPath, pending, streaming, baseline: file.baseline, lastSnapshot: file.last, zoneKey: '' });
		}
		// チェックポイントに記録のない確認待ちのファイル (別のスレッドや Ctrl+K の編集など) も、見落とさないよう一覧に入れる
		for (const uri of sortedURIs) {
			const fsPath = uri.fsPath;
			if (tracked.has(fsPath)) continue;
			const { state, pending, streaming } = reviewStateOf(fsPath);
			if (!state || (!pending && !streaming)) continue;
			tracked.add(fsPath);
			if (!streaming) watch.push(fsPath);
			members.push({ uri, fsPath, displayPath: toDisplayPath(uri), pending, streaming, baseline: null, lastSnapshot: null, zoneKey: `${state.sortedDiffZoneIds.join(',')}|${state.sortedDiffIds.join(',')}` });
		}
		// もう一覧に関係のないファイルの計算結果は捨てる (中身の文字列を抱え続けないように)
		for (const fsPath of fileCache.keys()) {
			if (!tracked.has(fsPath)) fileCache.delete(fsPath);
		}
		return { members, watchKey: watch.join('\n') };
		// モデルの中身は React の外で変わる。変わったかもしれないとき (modelTick・画面が前面に戻ったとき) に引き直す
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [checkpointFiles, commandBarState, modelService, toDisplayPath, modelTick, agentViewVisible]);

	// エージェントの編集はスレッドや確認待ちの状態の変化として届くが、それ以外でモデルの中身が変わること
	// (保存時の整形・あとからファイルが読み込まれた など) もあるので、一覧のファイルのモデルも見ておく。
	// 書き込み中のファイルは見ない (1 文字ごとに変わる。書き終わったら確認待ちの状態の変化として届く)。
	// コードの画面が前面の間も見ない (ユーザーが打つたびに計算することになる。戻ってきたときに引き直す)。
	useEffect(() => {
		if (!agentViewVisible || !watchKey) return;
		const watched = new Set(watchKey.split('\n'));
		const disposables: { dispose(): void }[] = [];
		let timer: ReturnType<typeof setTimeout> | undefined;
		const schedule = () => {
			if (timer !== undefined) return;
			timer = setTimeout(() => { timer = undefined; setModelTick(n => n + 1); }, MODEL_CHANGE_DELAY_MS);
		};
		for (const fsPath of watched) {
			const model = modelService.getModel(URI.file(fsPath));
			if (model) disposables.push(model.onDidChangeContent(schedule));
		}
		disposables.push(modelService.onModelAdded(model => {
			if (!watched.has(model.uri.fsPath)) return;
			disposables.push(model.onDidChangeContent(schedule));
			schedule();
		}));
		disposables.push(modelService.onModelRemoved(model => { if (watched.has(model.uri.fsPath)) schedule(); }));
		return () => {
			for (const d of disposables) d.dispose();
			if (timer !== undefined) clearTimeout(timer);
		};
	}, [agentViewVisible, watchKey, modelService]);

	return members;
};

const computeMemberDiff = (editCodeService: IEditCodeService, member: ChangedMember, current: CurrentText): FileDiff => {
	if (current.length > MAX_DIFF_CHARS || (member.baseline !== null && member.baseline.length > MAX_DIFF_CHARS)) return DIFF_TOO_LARGE;
	const newText = current.read();
	const oldText = member.baseline ?? baselineFromDiffZones(editCodeService, member.fsPath, newText);
	return oldText === null ? DIFF_UNAVAILABLE : computeFileDiff(oldText, newText);
};

/** 手前のローカルのスレッドが変更したファイルの数。差分は計算しないので、パネルを閉じている間もこれなら軽い */
export const useLocalChangedFileCount = (): number => useChangedMembers().length;

const sameChangedFile = (a: LocalChangedFile, b: LocalChangedFile) =>
	a.displayPath === b.displayPath && a.pending === b.pending && a.streaming === b.streaming
	&& a.added === b.added && a.removed === b.removed && a.diffLines === b.diffLines && a.diffStatus === b.diffStatus;

/**
 * 手前のローカルのスレッドが変更したファイル (行数と差分つき)。変更パネルが開いている間だけ使うこと
 * (件数だけなら useLocalChangedFileCount を使う)。
 *
 * 差分の計算は重いので:
 *   - ファイルごとに結果を覚え、中身が変わったファイルだけ計算し直す
 *   - 書き込み中のファイルと、エージェントの画面が隠れている間は計算しない (前の結果があればそれを見せておく)
 *   - 1 回の描画で使う時間に上限を置き、残りは次の回に回す
 */
export const useLocalChangedFiles = (): LocalChangedFile[] => {
	const accessor = useAccessor();
	const modelService = accessor.get('IModelService');
	const editCodeService = accessor.get('IEditCodeService');
	const { agentViewVisible } = useAgentWorkspaceState();
	const members = useChangedMembers();
	const [resumeTick, setResumeTick] = useState(0);
	const previous = useRef<LocalChangedFile[]>([]);

	const { files, deferred } = useMemo(() => {
		const deadline = performance.now() + DIFF_BUDGET_MS;
		let computed = 0;
		let deferred = false;
		const files = members.map((member): LocalChangedFile => {
			const current = currentTextOf(modelService, member.uri, member.lastSnapshot);
			let diff: FileDiff;
			if (!current) diff = DIFF_UNAVAILABLE;
			else {
				const entry = cacheEntryFor(member.fsPath, member.baseline, current, member.zoneKey);
				if (entry.diff) diff = entry.diff;
				else if (!agentViewVisible || member.streaming) diff = entry.staleDiff ?? DIFF_COMPUTING;
				else if (computed > 0 && performance.now() > deadline) {
					deferred = true;
					diff = entry.staleDiff ?? DIFF_COMPUTING;
				}
				else {
					computed++;
					diff = entry.diff = computeMemberDiff(editCodeService, member, current);
				}
			}
			return {
				uri: member.uri, fsPath: member.fsPath, displayPath: member.displayPath,
				pending: member.pending, streaming: member.streaming,
				added: diff.added, removed: diff.removed, diffLines: diff.lines, diffStatus: diff.status,
			};
		});
		return { files, deferred };
		// members は中身が変わったかもしれないたびに作り直される (useChangedMembers)。resumeTick は回した残りの計算の合図
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [members, modelService, editCodeService, agentViewVisible, resumeTick]);

	useEffect(() => {
		if (!deferred) return;
		const handle = setTimeout(() => setResumeTick(n => n + 1), 0);
		return () => clearTimeout(handle);
	}, [deferred, files]);

	return useMemo(() => {
		previous.current = reuseItems(previous.current, files, file => file.fsPath, sameChangedFile);
		return previous.current;
	}, [files]);
};


// ---------------------------------------------------------------------------
// 中央: 手前のローカルのスレッドの会話の上に置くヘッダー
// ---------------------------------------------------------------------------

type ActiveStatus = Exclude<LocalThreadStatus, 'idle'>;

const STATUS_COLOR: Record<ActiveStatus, string> = { running: C.accent, awaiting: C.warning, error: C.error };
const STATUS_KEY: Record<ActiveStatus, TranslationKey> = {
	running: 'workspace.status.running',
	awaiting: 'workspace.status.awaiting',
	error: 'workspace.status.error',
};

/** クラウドの StatusPill (CloudAgentsPanel.tsx) と同じ見た目。何も起きていないスレッドには出さない */
const LocalStatusPill = ({ status }: { status: LocalThreadStatus }) => {
	const { t } = useTranslation();
	if (status === 'idle') return null;
	const color = STATUS_COLOR[status];
	return (
		<span style={{
			display: 'inline-flex', alignItems: 'center', gap: '4px',
			fontSize: '10.5px', fontWeight: 600, lineHeight: 1.4,
			padding: '1px 7px', borderRadius: '10px',
			background: tint(color, 13), color, border: `1px solid ${tint(color, 33)}`,
			whiteSpace: 'nowrap', flexShrink: 0,
		}}>
			{status === 'running' && <AiLoading size={11} />}
			{t(STATUS_KEY[status])}
		</span>
	);
};

/**
 * 手前のローカルのスレッドのヘッダー。クラウドの会話のヘッダー (CloudAgentsPanel.tsx の Conversation) と同じ並びにしてある:
 * 左に見出しと状態、その下に実行環境。右に「止める」・削除・変更パネルの開閉 (開閉のボタンはクラウドと同じく右端)。
 */
export const LocalThreadHeader = ({ leftSlot, changesOpen, onToggleChanges }: {
	leftSlot?: React.ReactNode;
	changesOpen: boolean;
	onToggleChanges: () => void;
}) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const chatThreadService = accessor.get('IChatThreadService');
	const dialogService = accessor.get('IDialogService');
	const thread = useCurrentLocalThread();
	const changedCount = useLocalChangedFileCount();
	const title = thread.title || t('workspace.untitled');

	const deleteThread = async () => {
		// 確認している間に手前のスレッドが変わっても、押したときのスレッドを消す
		const id = thread.id;
		// window.confirm はメインウィンドウに出てしまうので IDialogService を使う (カンバンと同じ)
		const { confirmed } = await dialogService.confirm({
			type: 'warning',
			// 見出しに $& などが入っていても置き換えの記号として読まれないよう、関数で渡す
			message: t('workspace.deleteThread.confirm').replace('{title}', () => title),
			detail: t('workspace.deleteThread.detail'),
			primaryButton: t('workspace.deleteThread.confirmButton'),
			cancelButton: t('workspace.deleteThread.cancel'),
		});
		if (!confirmed) return;
		chatThreadService.deleteThread(id);
	};

	return (
		<div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '0 10px 0 16px', height: `${HEADER_HEIGHT}px`, flexShrink: 0, borderBottom: `1px solid ${C.border}`, minWidth: 0 }}>
			{leftSlot}
			<div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '1px' }}>
				<div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
					<span title={title} style={{ fontSize: '13px', fontWeight: 600, color: C.fg, minWidth: 0, ...ellipsis }}>{title}</span>
					<LocalStatusPill status={thread.status} />
				</div>
				<div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '11px', color: C.fgMuted, minWidth: 0 }}>
					<EnvBadge env='local' />
				</div>
			</div>
			{thread.status === 'running' && (
				<button type='button' className='oca-iconbtn' title={t('workspace.stop')} onClick={() => { void chatThreadService.abortRunning(thread.id); }} style={{ padding: '4px 8px', fontSize: '11.5px', color: C.error, flexShrink: 0 }}>
					<Square size={11} />
					{t('workspace.stop')}
				</button>
			)}
			<button type='button' className='oca-iconbtn' title={t('workspace.deleteThread')} aria-label={t('workspace.deleteThread')} onClick={() => { void deleteThread(); }} style={{ width: '28px', height: '28px', flexShrink: 0 }}>
				<Trash2 size={14} />
			</button>
			<button
				type='button'
				className='oca-iconbtn'
				data-active={changesOpen}
				title={t('workspace.changes.toggle')}
				aria-label={t('workspace.changes.toggle')}
				aria-pressed={changesOpen}
				onClick={onToggleChanges}
				style={{ height: '28px', padding: '0 7px', flexShrink: 0, fontSize: '11px' }}
			>
				<PanelRight size={14} />
				{changedCount > 0 && <span style={{ fontFamily: C.monoFont }}>{changedCount}</span>}
			</button>
		</div>
	);
};


// ---------------------------------------------------------------------------
// 右: 手前のローカルのスレッドの変更 (ファイル一覧と差分)
// ---------------------------------------------------------------------------

const DIFF_MESSAGE_KEY: Record<LocalChangedFile['diffStatus'], TranslationKey | null> = {
	ready: 'workspace.changes.noDiff',
	// 順番待ちはすぐ終わるので何も出さない (書き込み中は、これとは別に「書き込み中」を出す)
	computing: null,
	tooLarge: 'workspace.changes.tooLarge',
	unavailable: 'workspace.changes.noBaseline',
};

/**
 * 変更パネル。クラウドの ReviewPanel (CloudAgentsPanel.tsx) と同じ組み立て:
 * ヘッダー → 操作 (確認待ちがあるときだけ) → ファイル一覧 → 選んだファイルのパス → 差分。
 * クラウドは「取り込む」、ローカルは編集がもうファイルに入っているので「採用 / 元に戻す」になる。
 */
export const LocalChangesPanel = ({ onClose, style }: { onClose: () => void; style?: React.CSSProperties }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const commandBarService = accessor.get('IVoidCommandBarService');
	const editCodeService = accessor.get('IEditCodeService');
	const commandService = accessor.get('ICommandService');
	const files = useLocalChangedFiles();
	const [selectedPath, setSelectedPath] = useState<string | null>(null);

	// 選んでいるファイルが一覧から消えたら (または未選択なら) 先頭を選ぶ
	const current = files.find(f => f.fsPath === selectedPath) ?? files[0];
	const anyPending = files.some(f => f.pending);
	// 書き込み中に採用 / 元に戻す をすると、書きかけの中身に対して働いてしまう
	const anyStreaming = files.some(f => f.streaming);
	let added = 0, removed = 0;
	for (const f of files) { added += f.added; removed += f.removed; }

	const resolveFile = (file: LocalChangedFile, behavior: 'accept' | 'reject') => {
		editCodeService.acceptOrRejectAllDiffAreas({ uri: file.uri, removeCtrlKs: true, behavior, _addToHistory: true });
	};
	// エディタで開くと、コードの画面に切り替わる (ファイルを見に行く操作なので、それでよい)
	const openFile = (file: LocalChangedFile) => { void commandService.executeCommand('vscode.open', file.uri); };

	// 差分を出せないときに、代わりに出す文言
	const hasDiff = !!current && current.diffStatus === 'ready' && !!current.diffLines?.length;
	const messageKey = !current || hasDiff ? null : current.streaming ? 'workspace.changes.writing' : DIFF_MESSAGE_KEY[current.diffStatus];

	return (
		<div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, background: C.bgSide, borderLeft: `1px solid ${C.border}`, ...style }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '0 10px 0 16px', height: `${HEADER_HEIGHT}px`, flexShrink: 0, borderBottom: `1px solid ${C.border}` }}>
				<span style={{ fontSize: '13px', fontWeight: 600, color: C.fg }}>{t('workspace.changes.title')}</span>
				{files.length > 0 && (
					<span style={{ fontSize: '11px', color: C.fgMuted, display: 'inline-flex', gap: '6px', fontFamily: C.monoFont }}>
						<span>{files.length}</span>
						<span style={{ color: C.added }}>+{added}</span>
						<span style={{ color: C.deleted }}>−{removed}</span>
					</span>
				)}
				<span style={{ flex: 1 }} />
				<button type='button' className='oca-iconbtn' title={t('workspace.changes.close')} aria-label={t('workspace.changes.close')} onClick={onClose} style={{ width: '26px', height: '26px' }}>
					<X size={14} />
				</button>
			</div>

			{anyPending && (
				<div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '8px 12px', borderBottom: `1px solid ${C.border}`, flexShrink: 0 }}>
					<button
						type='button'
						disabled={anyStreaming}
						onClick={() => commandBarService.acceptOrRejectAllFiles({ behavior: 'accept' })}
						style={{ ...buttonStyle('primary', anyStreaming), flex: 1, justifyContent: 'center', padding: '5px 10px' }}
					>
						<Check size={12} />
						{t('workspace.changes.keepAll')}
					</button>
					<button
						type='button'
						disabled={anyStreaming}
						onClick={() => commandBarService.acceptOrRejectAllFiles({ behavior: 'reject' })}
						style={{ ...buttonStyle('secondary', anyStreaming), flex: 1, justifyContent: 'center', padding: '5px 10px' }}
					>
						<Undo2 size={12} />
						{t('workspace.changes.undoAll')}
					</button>
				</div>
			)}

			{files.length === 0 || !current ? (
				<div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '24px', color: C.fgMuted, textAlign: 'center' }}>
					<FileText size={24} style={{ opacity: 0.6 }} />
					<span style={{ fontSize: '12px' }}>{t('workspace.changes.empty')}</span>
				</div>
			) : (
				<>
					<div style={{ maxHeight: '40%', overflowY: 'auto', borderBottom: `1px solid ${C.border}`, padding: '4px 0', flexShrink: 0 }}>
						{files.map(f => {
							const dir = dirname(f.displayPath);
							const canResolve = f.pending && !f.streaming;
							return (
								<div
									key={f.fsPath}
									role='button'
									tabIndex={0}
									className='oca-row'
									data-selected={f.fsPath === current.fsPath}
									onClick={() => setSelectedPath(f.fsPath)}
									onKeyDown={e => {
										// 行の中のボタンで Enter を押したときは、そのボタンに任せる
										if (e.target !== e.currentTarget) return;
										if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedPath(f.fsPath); }
									}}
									title={f.displayPath}
									style={{ display: 'flex', alignItems: 'center', gap: '7px', padding: '3px 10px 3px 12px', fontSize: '12px', minWidth: 0 }}
								>
									<span
										title={f.streaming ? t('workspace.changes.writing') : f.pending ? t('workspace.changes.pending') : undefined}
										style={{ width: '12px', height: '12px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
									>
										{f.streaming
											? <Spinner size={11} color={C.fgMuted} />
											: f.pending ? <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: C.warning }} /> : null}
									</span>
									<span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: '6px' }}>
										<span style={{ flex: '0 1 auto', minWidth: 0, ...ellipsis }}>{basename(f.displayPath)}</span>
										{dir && <span style={{ flex: '0 9999 auto', minWidth: 0, fontSize: '10.5px', color: C.fgMuted, ...ellipsis }}>{dir}</span>}
									</span>
									<span className='oca-row-hide-on-hover' style={{ fontSize: '10.5px', fontFamily: C.monoFont, flexShrink: 0 }}>
										{/* 書き込み中の行数は書き始める前のものなので出さない */}
										{f.diffStatus === 'ready' && !f.streaming && <><span style={{ color: C.added }}>+{f.added}</span> <span style={{ color: C.deleted }}>−{f.removed}</span></>}
									</span>
									<span className='oca-row-actions' style={{ alignItems: 'center', gap: '1px', flexShrink: 0 }}>
										{canResolve && (
											<>
												<button type='button' className='oca-iconbtn' title={t('workspace.changes.keep')} aria-label={t('workspace.changes.keep')} onClick={e => { e.stopPropagation(); resolveFile(f, 'accept'); }} style={{ width: '20px', height: '20px' }}>
													<Check size={12} />
												</button>
												<button type='button' className='oca-iconbtn' title={t('workspace.changes.undo')} aria-label={t('workspace.changes.undo')} onClick={e => { e.stopPropagation(); resolveFile(f, 'reject'); }} style={{ width: '20px', height: '20px' }}>
													<Undo2 size={12} />
												</button>
											</>
										)}
										<button type='button' className='oca-iconbtn' title={t('workspace.changes.openFile')} aria-label={t('workspace.changes.openFile')} onClick={e => { e.stopPropagation(); openFile(f); }} style={{ width: '20px', height: '20px' }}>
											<CodeXml size={12} />
										</button>
									</span>
								</div>
							);
						})}
					</div>
					<div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 10px 6px 12px', borderBottom: `1px solid ${C.border}`, flexShrink: 0, minWidth: 0 }}>
						<span title={current.fsPath} style={{ flex: 1, minWidth: 0, fontFamily: C.monoFont, fontSize: '11.5px', color: C.fg, ...ellipsis }}>{current.displayPath}</span>
						{current.pending && !current.streaming && (
							<>
								<button type='button' onClick={() => resolveFile(current, 'accept')} style={{ ...buttonStyle('secondary'), padding: '2px 8px', fontWeight: 500 }}>
									<Check size={11} />
									{t('workspace.changes.keep')}
								</button>
								<button type='button' onClick={() => resolveFile(current, 'reject')} style={{ ...buttonStyle('secondary'), padding: '2px 8px', fontWeight: 500 }}>
									<Undo2 size={11} />
									{t('workspace.changes.undo')}
								</button>
							</>
						)}
						<button type='button' className='oca-iconbtn' title={t('workspace.changes.openFile')} aria-label={t('workspace.changes.openFile')} onClick={() => openFile(current)} style={{ width: '22px', height: '22px', flexShrink: 0 }}>
							<CodeXml size={12} />
						</button>
					</div>
					{/* key: 別のファイルに切り替えたら、差分のスクロール位置を先頭に戻す */}
					<div key={current.fsPath} style={{ flex: 1, minHeight: 0, overflow: 'auto', background: C.bg }}>
						{hasDiff
							? <DiffView lines={current.diffLines} />
							: messageKey && <div style={{ padding: '14px', fontSize: '12px', color: C.fgMuted, lineHeight: 1.5 }}>{t(messageKey)}</div>}
					</div>
				</>
			)}
		</div>
	);
};
