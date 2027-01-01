/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// 手前のスレッドのタスク一覧。会話の中の計画は流れて見えなくなるので、会話の横にいつも出しておく。
//   - 広い画面: 右の列 (TaskListPanel)。タスクがまだ無くても場所は変えない
//   - 狭い画面: 会話の上の帯 (TaskListBar)。押すと開く。タスクが無ければ出さない
// 中身の読み取りは common/taskList.ts (クラウドはイベント、ローカルはチャットのメッセージから)。

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronRight, Circle, CircleSlash, ListChecks, XCircle } from 'lucide-react';

import { isCloudSessionActive } from '../../../../common/cloudAgentTypes.js';
import type { CloudSession } from '../../../../common/cloudAgentTypes.js';
import { cloudTaskGroups, localTaskGroups, localTaskSource, taskProgress } from '../../../../common/taskList.js';
import type { TaskGroup, TaskItem, TaskState } from '../../../../common/taskList.js';
import { flowRoleLabel } from '../sidebar-tsx/SidebarChat.js';
import { AiLoading } from '../util/AiLoading.js';
import { useChatThreadsState, useChatThreadsStreamState, useCloudAgentState } from '../util/services.js';
import { TranslationKey, useTranslation } from '../util/i18n.js';
import { C, HEADER_HEIGHT, ellipsis } from './shared.js';

/** 右の列の幅 (変更パネルが閉じているとき) */
export const TASK_LIST_WIDTH = 264;

export const useCloudTaskGroups = (session: CloudSession | null): TaskGroup[] => {
	const { eventsById } = useCloudAgentState();
	const events = session ? eventsById[session.id] : undefined;
	const active = !!session && isCloudSessionActive(session.status);
	return useMemo(() => cloudTaskGroups(events, active), [events, active]);
};

export const useLocalTaskGroups = (threadId: string): TaskGroup[] => {
	const messages = useChatThreadsState().allThreads[threadId]?.messages;
	const stream = useChatThreadsStreamState(threadId);
	const finished = useMemo(() => localTaskSource(messages ?? []), [messages]);
	const streaming = stream?.llmInfo?.displayContentSoFar ?? '';
	const active = !!stream?.isRunning;
	return useMemo(() => localTaskGroups(finished, streaming, active), [finished, streaming, active]);
};

const STATE_KEY: Record<TaskState, TranslationKey> = {
	pending: 'cloudAgents.task.pending',
	running: 'cloudAgents.task.running',
	done: 'cloudAgents.task.done',
	failed: 'cloudAgents.task.failed',
	interrupted: 'taskList.interrupted',
};

const StateIcon = ({ state }: { state: TaskState }) => {
	const { t } = useTranslation();
	const label = t(STATE_KEY[state]);
	return (
		<span role='img' aria-label={label} title={label} style={{ width: '14px', height: '20px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
			{state === 'done' ? <CheckCircle2 size={13} style={{ color: C.success }} />
				: state === 'failed' ? <XCircle size={13} style={{ color: C.error }} />
					: state === 'running' ? <AiLoading size={14} />
						: state === 'interrupted' ? <CircleSlash size={12} style={{ color: C.fgMuted }} />
							: <Circle size={12} style={{ color: C.fgFaint }} />}
		</span>
	);
};

const TaskRow = ({ item }: { item: TaskItem }) => {
	const ref = useRef<HTMLLIElement | null>(null);
	const running = item.state === 'running';
	// 長い一覧でも、いまのタスクが見えるようにする (一覧の中だけを動かす)
	useEffect(() => { if (running) ref.current?.scrollIntoView({ block: 'nearest' }); }, [running]);
	const role = item.roleName || (item.role ? flowRoleLabel[item.role.toLowerCase()] ?? item.role : '');
	return (
		<li ref={ref} aria-current={running ? 'step' : undefined} style={{ display: 'flex', gap: '8px', padding: '3px 0', minWidth: 0 }}>
			<StateIcon state={item.state} />
			<div style={{ minWidth: 0, flex: 1 }}>
				<div style={{
					fontSize: '12.5px', lineHeight: '20px', overflowWrap: 'anywhere',
					color: item.state === 'done' || item.state === 'interrupted' ? C.fgMuted : C.fg,
					fontWeight: running ? 600 : 400,
				}}>{item.title}</div>
				{role && <div title={item.model} style={{ fontSize: '11px', lineHeight: '16px', color: C.fgMuted, ...ellipsis }}>{item.model ? `${role} · ${item.model}` : role}</div>}
			</div>
		</li>
	);
};

const Groups = ({ groups }: { groups: TaskGroup[] }) => {
	const { t } = useTranslation();
	return <>
		{groups.map((group, i) => (
			<section key={group.kind} style={{ paddingTop: i ? '12px' : 0 }}>
				{i > 0 && <div style={{ fontSize: '11px', fontWeight: 600, color: C.fgMuted, paddingBottom: '2px' }}>{t('taskList.currentSteps')}</div>}
				<ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
					{group.items.map((item, n) => <TaskRow key={n} item={item} />)}
				</ol>
			</section>
		))}
	</>;
};

const Progress = ({ items }: { items: TaskItem[] }) => {
	const { t } = useTranslation();
	const { done, total } = taskProgress(items);
	return (
		<span style={{ fontSize: '11px', color: C.fgMuted, flexShrink: 0, whiteSpace: 'nowrap' }}>
			{t('cloudAgents.plan.progress').replace('{done}', String(done)).replace('{total}', String(total))}
		</span>
	);
};

/** 右の列。shared = 下に変更パネルが並ぶとき (高さは中身の分だけ、最大で 4 割) */
export const TaskListPanel = ({ groups, shared }: { groups: TaskGroup[]; shared: boolean }) => {
	const { t } = useTranslation();
	return (
		<section
			aria-label={t('taskList.title')}
			style={{
				display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, background: C.bgSide, borderLeft: `1px solid ${C.border}`,
				...(shared ? { flex: '0 0 auto', maxHeight: '40%', borderBottom: `1px solid ${C.border}` } : { flex: 1 }),
			}}
		>
			<div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '0 16px', height: `${HEADER_HEIGHT}px`, flexShrink: 0, borderBottom: `1px solid ${C.border}` }}>
				<span style={{ fontSize: '13px', fontWeight: 600, color: C.fg, flex: 1 }}>{t('taskList.title')}</span>
				{groups.length > 0 && <Progress items={groups[0].items} />}
			</div>
			<div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 16px 14px' }}>
				{groups.length > 0
					? <Groups groups={groups} />
					: <div style={{ fontSize: '12px', lineHeight: '19px', color: C.fgMuted }}>{t('taskList.empty')}</div>}
			</div>
		</section>
	);
};

/** 狭い画面で、会話の上に出す帯 */
export const TaskListBar = ({ groups }: { groups: TaskGroup[] }) => {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	if (!groups.length) return null;
	const { current } = taskProgress(groups[0].items);
	return (
		<section aria-label={t('taskList.title')} style={{ flexShrink: 0, minWidth: 0, background: C.bgSide, borderBottom: `1px solid ${C.border}` }}>
			<button
				type='button'
				aria-expanded={open}
				onClick={() => setOpen(v => !v)}
				style={{ display: 'flex', alignItems: 'center', gap: '8px', width: '100%', minHeight: '32px', padding: '0 16px', border: 'none', background: 'transparent', color: C.fg, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}
			>
				{current ? <AiLoading size={14} /> : <ListChecks size={14} style={{ color: C.fgMuted, flexShrink: 0 }} />}
				<span style={{ flex: 1, minWidth: 0, fontSize: '12.5px', ...ellipsis }}>{current?.title ?? t('taskList.title')}</span>
				<Progress items={groups[0].items} />
				{open ? <ChevronDown size={13} style={{ flexShrink: 0, color: C.fgMuted }} /> : <ChevronRight size={13} style={{ flexShrink: 0, color: C.fgMuted }} />}
			</button>
			{open && <div style={{ maxHeight: '40vh', overflowY: 'auto', padding: '2px 16px 10px' }}><Groups groups={groups} /></div>}
		</section>
	);
};
