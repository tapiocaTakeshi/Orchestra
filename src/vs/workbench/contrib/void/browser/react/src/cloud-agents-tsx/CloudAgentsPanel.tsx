/*--------------------------------------------------------------------------------------
 *  Copyright 2025 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// エージェントの画面。タイトルバーの下を覆い、cloudAgentsPane.ts (AgentWorkspaceHost) が 1 回だけマウントする。
// クラウドで動かすスレッドも、手元 (ローカル) で動かすスレッドも、この 1 つの画面で扱う。
// 違うのは「エージェントがどこで動くか (実行環境)」だけで、切り替えても列の形は変わらない:
//
//   左   (260px): 「新しいスレッド」・検索欄・スレッドの一覧 (クラウドとローカルを混ぜて、実行中 / 完了 / 停止・失敗)・
//                アカウントと、コードの画面・設定へのボタン
//   中央        : 手前のスレッドの会話と入力欄。まだ何も送っていなければ「新しいスレッド」の画面 (見出しのすぐ下に入力欄)
//   右   (360px): 手前のスレッドの変更。クラウドは ReviewPanel (取り込む)、ローカルは LocalChangesPanel (採用 / 元に戻す)
//
// 何が手前に出るかは、別に持たずに毎回導く:
//   実行環境がクラウド → ICloudAgentService の selectedId があればその会話、なければ新しいスレッドの画面
//   実行環境がローカル → IChatThreadService の今のスレッドにメッセージがあればその会話、なければ新しいスレッドの画面
// ローカルの会話と入力欄 (SidebarChat) は、実行環境がクラウドのあいだも隠したままマウントし続ける
// (スレッドごとの送信待ちがその中の state にあり、chatThreadService の mountedInfo もそこが解決するため)。
//
// 幅が狭いとき (1000px 未満) は右の変更パネルを最初は閉じ、開いたときは上に重ねる。
// 一覧は左上のボタンで畳める。700px 未満は重ねて出し、広い画面での開閉状態はそのまま残す。
//
// クラウドの状態は ICloudAgentService、ローカルのスレッドは IChatThreadService、実行環境は IAgentWorkspaceService にある。
// このコンポーネントが持つのは、クラウドの入力中の下書きと、どのパネルを開いているかだけ。
// スタイルは inline style + テーマの色 (shared.tsx の C。ダーク / ライトどちらにも追従する)。
// :hover / :focus-within が要るものだけ、PANEL_CSS (と shared.tsx の SHARED_CSS) の oca- で始まるクラスで書く。
//
// Division プロジェクト・コスト管理・カンバンなどの画面へは、タイトルバーの「⋯」メニューから開く (この画面には並べない)。

import '../styles.css'
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
	AlertTriangle,
	Archive,
	ArrowDown,
	ArrowUp,
	Book,
	CheckCircle2,
	ChevronDown,
	ClipboardCheck,
	CodeXml,
	CornerUpLeft,
	Circle,
	Coins,
	ChevronRight,
	Cpu,
	Download,
	FilePen,
	FileText,
	BookOpen,
	LayoutTemplate,
	FileJson,
	ExternalLink,
	Folder,
	FolderOpen,
	FolderPlus,
	GitBranch,
	GitPullRequest,
	Github,
	Inbox,
	Layers,
	ListChecks,
	Link,
	Lock,
	LogIn,
	PanelLeft,
	PanelRight,
	Plus,
	RefreshCw,
	Repeat,
	Search,
	Settings,
	Square,
	SquareTerminal,
	Target,
	Trash2,
	Undo2,
	Workflow,
	Wrench,
	X,
	XCircle,
	ShieldAlert,
	ShieldCheck,
	ShieldX,
	Sparkles,
	Users,
	Plug,
} from 'lucide-react';

import { CommandsRegistry } from '../../../../../../../platform/commands/common/commands.js';
import { isRecentFolder, isRecentWorkspace } from '../../../../../../../platform/workspaces/common/workspaces.js';
import type { URI } from '../../../../../../../base/common/uri.js';
import { useAccessor, useAgentEnv, useAgentWorkspaceState, useCloudAgentState, useDivisionProjectConfig, useDivisionProjects, useIsDark, useRefreshModelState, useSettingsState } from '../util/services.js';
import { TranslationKey, useTranslation } from '../util/i18n.js';
import type { VoidSettingsTab } from '../../../voidSettingsTabRequest.js';
import { ButtonVoiceInput } from '../util/VoiceInput.js';
import { appendVoiceTranscript } from '../../../../common/voiceInput.js';
import ErrorBoundary from '../sidebar-tsx/ErrorBoundary.js';
import { ChatMarkdownRender } from '../markdown/ChatMarkdownRender.js';
import { AiLoading } from '../util/AiLoading.js';
import {
	CLOUD_AGENTS_MAX_PARALLEL,
	CLOUD_MAX_SESSION_REPOS,
	CLOUD_DIVISION_PROJECT_MODEL,
	CLOUD_PR_TITLE_MAX,
	CloudApprovalEventData,
	CloudCommandApprovalEventData,
	CloudPendingCommandApproval,
	CloudDocumentAiEditProposal,
	CloudDocumentAiEditRequest,
	applyCloudDocumentAiEdit,
	CloudChange,
	CloudDecision,
	CloudDecisionOption,
	CloudGoalEventData,
	CloudGoalLoopMode,
	CloudPlanEventData,
	CloudPlanTask,
	CloudPullRequest,
	CloudPullRequestEventData,
	CloudPullRequestStatus,
	CloudReviewEventData,
	CloudSession,
	CloudSessionEvent,
	CloudSessionStatus,
	CloudTaskEventData,
	GITHUB_NOT_CONNECTED,
	GitHubRepo,
	cloudMultiRepos,
	cloudRepoLabel,
	pausedGoalReview,
	primaryDecisionOption,
	formatCloudCostUsd,
	isCloudSessionActive,
	isGitHubRepoSession,
	sumCloudCostUsd,
	updatablePullRequest,
	validateCloudPullRequestBranch,
	validateCloudPullRequestFields,
	validateCloudRepoBranch,
	validateCloudRepoUrl,
} from '../../../../common/cloudAgentTypes.js';
import type { CloudGitHubPick, CloudModelPick, CloudPullRequestState, CloudSessionSource } from '../../../cloudAgentServiceInterface.js';
import type { DivisionProjectConfig } from '../../../divisionProjectService.js';
import type { CloudDocument, CloudDocumentKind } from '../../../cloudDocumentFileSystem.js';
import { ORCHESTRA_CHAT_SHOW_LOGIN_COMMAND_ID, ORCHESTRA_OPEN_DIVISION_PROJECTS_ACTION_ID } from '../../../actionIDs.js';
import { ORCHESTRA_AGENT_STOP_ACTION_ID, ORCHESTRA_UI_TOGGLE_CODE_VIEW_ACTION_ID } from '../../../orchestraUiModeTypes.js';
import type { AgentEnv } from '../../../orchestraUiModeTypes.js';
import { WorkflowDiagram, WorkflowReview } from '../workflow-tsx/WorkflowReview.js';
import { normalizeWorkflow } from '../../../../common/divisionWorkflow.js';
import { SidebarChat, OrchestraUpdateBanner } from '../sidebar-tsx/SidebarChat.js';
import { LoginScreen } from '../void-login-tsx/LoginScreen.js';
import { C, COLUMN_MAX_WIDTH, ComposerOptionsButton, DiffView, EnvBadge, EnvIcon, EnvSwitch, HEADER_HEIGHT, NewThreadHero, type PromptExample, PromptExamples, SHARED_CSS, Spinner, ThreadHeader, ThreadStatus, buttonStyle, ellipsis, newThreadColumnStyle, newThreadPageStyle, tint, useRelativeTime, workspaceCss } from './shared.js';
import { LocalChangesPanel, LocalThreadHeader, useCurrentLocalThread, useLocalChangedFileCount, useLocalThreadRows } from './LocalThreads.js';
import type { LocalThreadRow } from './LocalThreads.js';

/** Orchestra の設定画面。voidSettingsPane.ts の VOID_OPEN_SETTINGS_ACTION_ID と同じ (あちらは React の出力を読み込む側なので、ここからは読み込まず文字列で持つ) */
const VOID_OPEN_SETTINGS_COMMAND_ID = 'workbench.action.openVoidSettings';
/** ログインを始める。sidebarActions.ts の 'orchestra.chat.logIn' と同じ (この画面を前に出して、下の LoginScreen を開く) */
const ORCHESTRA_CHAT_LOG_IN_COMMAND_ID = 'orchestra.chat.logIn';
/** アカウントのメニュー (ログアウトなど)。sidebarActions.ts が登録している */
const ORCHESTRA_CHAT_ACCOUNT_COMMAND_ID = 'orchestra.chat.account';
/** 1 つの機能のページ (Division プロジェクト・ソーシャルなど) を開く。voidSettingsPane.ts の ORCHESTRA_OPEN_FEATURE_PAGE_ACTION_ID と同じ */
const ORCHESTRA_OPEN_FEATURE_PAGE_COMMAND_ID = 'orchestra.featurePage.open';
/** カンバンのボード。actionIDs.ts の VOID_OPEN_KANBAN_ACTION_ID と同じ */
const VOID_OPEN_KANBAN_COMMAND_ID = 'void.kanban.openBoard';
/** ロールの出力。roleOutputPane.ts の VOID_OPEN_ROLE_OUTPUT_ACTION_ID と同じ */
const VOID_OPEN_ROLE_OUTPUT_COMMAND_ID = 'workbench.action.openVoidRoleOutput';

// ---------------------------------------------------------------------------
// 見た目の共通部品
// ---------------------------------------------------------------------------

/** :hover / :focus-within / ::placeholder が要るものだけ CSS で書く (クラス名は oca- で始める) */
const PANEL_CSS = `
@keyframes orchestra-cloud-spin { from { transform: rotate(0deg) } to { transform: rotate(360deg) } }
.oca-row { cursor: pointer; outline: none; }
.oca-row:hover { background: ${C.hover}; }
.oca-row:focus-visible { box-shadow: inset 0 0 0 1px ${C.focus}; }
.oca-row[data-selected="true"] { background: ${C.selected}; color: ${C.selectedFg}; }
.oca-row .oca-row-actions { display: none; }
.oca-row:hover .oca-row-actions, .oca-row:focus-visible .oca-row-actions, .oca-row .oca-row-actions:focus-within { display: inline-flex; }
.oca-row:hover .oca-row-hide-on-hover, .oca-row:focus-visible .oca-row-hide-on-hover, .oca-row:has(.oca-row-actions:focus-within) .oca-row-hide-on-hover { display: none; }
.oca-iconbtn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; border: none; background: transparent; color: ${C.fgMuted}; border-radius: 5px; cursor: pointer; font-family: inherit; }
.oca-iconbtn:hover:not(:disabled) { background: ${C.hover}; color: ${C.fg}; }
.oca-iconbtn:disabled { opacity: 0.45; cursor: default; }
.oca-iconbtn[data-active="true"] { background: ${C.selected}; color: ${C.fg}; }
.oca-chip { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 7px; border-radius: 6px; border: 1px solid transparent; background: transparent; color: ${C.fgMuted}; font-size: 11.5px; font-family: inherit; cursor: pointer; max-width: 240px; white-space: nowrap; }
.oca-chip:hover:not(:disabled), .oca-chip[data-active="true"] { background: ${C.hover}; color: ${C.fg}; }
.oca-chip[data-warn="true"] { color: ${C.warning}; }
.oca-chip:disabled { cursor: default; }
.oca-input:focus { box-shadow: 0 0 0 1px var(--vscode-focusBorder); }
.oca-textarea::placeholder, .oca-input::placeholder { color: ${C.fgMuted}; }
.oca-tool { border-radius: 6px; }
.oca-tool:hover { background: ${C.hover}; }
.oca-option { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box; padding: 6px 8px; border: none; border-radius: 5px; background: transparent; color: ${C.fg}; font-size: 12px; font-family: inherit; cursor: pointer; text-align: left; }
.oca-option:hover:not(:disabled) { background: ${C.hover}; }
.oca-option:disabled { opacity: 0.5; cursor: default; }
.oca-option[data-selected="true"] { background: ${C.selected}; color: ${C.selectedFg}; }
.oca-option[data-focused="true"] { box-shadow: inset 0 0 0 1px ${C.focus}; }
.oca-link { border: none; background: transparent; padding: 0; color: ${C.link}; font-size: inherit; font-family: inherit; cursor: pointer; }
.oca-link:hover { text-decoration: underline; }
.oca-md p:first-child { margin-top: 0; }
.oca-md p:last-child { margin-bottom: 0; }
.oca-md p, .oca-md ul, .oca-md ol, .oca-md pre, .oca-md blockquote { margin-top: 0.4em; margin-bottom: 0.4em; }
.oca-md h1, .oca-md h2, .oca-md h3, .oca-md h4 { margin-top: 0.7em; margin-bottom: 0.3em; line-height: 1.3; }
.oca-md li { margin: 0.1em 0; }
.oca-md ul, .oca-md ol { padding-left: 1.3em; }
`;

const statusColor: Record<CloudSessionStatus, string> = {
	// 動いているものはチャットの強調色 (テーマのリンク色)、終わったものは緑、失敗はエラー色、止めたものは弱い文字色
	provisioning: C.accent,
	uploading: C.accent,
	running: C.accent,
	awaiting_approval: C.warning,
	idle: C.success,
	failed: C.error,
	cancelled: C.fgFaint,
};

const statusKey = (s: CloudSessionStatus): TranslationKey => `cloudAgents.status.${s}` as TranslationKey;
const changeStatusKey = (s: CloudChange['status']): TranslationKey => `cloudAgents.changes.status.${s}` as TranslationKey;

const changeStatusColor: Record<CloudChange['status'], string> = {
	added: 'var(--vscode-gitDecoration-addedResourceForeground)',
	modified: 'var(--vscode-gitDecoration-modifiedResourceForeground)',
	deleted: 'var(--vscode-gitDecoration-deletedResourceForeground)',
	renamed: 'var(--vscode-gitDecoration-renamedResourceForeground)',
};
const changeStatusLetter: Record<CloudChange['status'], string> = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };

const inputStyle: React.CSSProperties = {
	width: '100%',
	boxSizing: 'border-box',
	background: C.bgInput,
	color: C.fgInput,
	border: `1px solid ${C.borderInput}`,
	borderRadius: '4px',
	padding: '6px 8px',
	fontSize: '12px',
	fontFamily: 'inherit',
	outline: 'none',
};

/** リポジトリから始めたセッションなら「owner/name @ branch」、そうでなければ null */
const sessionRepoLabel = (s: CloudSession): string | null => {
	const info = s.workspaceInfo;
	const many = cloudMultiRepos(info);
	if (many.length) return many.map(r => `${r.fullName ?? cloudRepoLabel(r.url)}${r.branch ? ` @ ${r.branch}` : ''}`).join(', ');
	const branch = info?.gitBranch ? ` @ ${info.gitBranch}` : '';
	if (info?.repoFullName) return `${info.repoFullName}${branch}`;
	if (info?.repoUrl) return `${cloudRepoLabel(info.repoUrl)}${branch}`;
	return null;
};

/** 会話のヘッダーに出す「どこで作業しているか」: リポジトリ / フォルダ名 / 空のフォルダ */
const SessionSource = ({ session, size = 11 }: { session: CloudSession; size?: number }) => {
	const { t } = useTranslation();
	const repo = sessionRepoLabel(session);
	const info = session.workspaceInfo;
	const icon = info?.repoFullName || cloudMultiRepos(info).some(r => r.fullName) ? <Github size={size} style={{ flexShrink: 0 }} />
		: info?.repoUrl ? <GitBranch size={size} style={{ flexShrink: 0 }} />
			: session.workspaceName ? <Folder size={size} style={{ flexShrink: 0 }} />
				: <FolderPlus size={size} style={{ flexShrink: 0 }} />;
	const label = repo ?? session.workspaceName ?? t('cloudAgents.source.empty');
	const detail = !repo && session.workspaceName && info
		? `${session.workspaceName} · ${t('cloudAgents.detail.workspaceFiles').replace('{count}', String(info.fileCount))} · ${formatBytes(info.bytes)}${info.gitBranch ? ` · ${info.gitBranch}${info.gitCommit ? `@${info.gitCommit.slice(0, 7)}` : ''}` : ''}${info.skipped > 0 ? `\n${t('cloudAgents.detail.skipped').replace('{count}', String(info.skipped))}` : ''}`
		: label;
	return (
		<span title={detail} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
			{icon}
			<span style={ellipsis}>{label}</span>
		</span>
	);
};

const sessionTitle = (s: CloudSession) => s.title || (s.prompt.split('\n').find(l => l.trim()) ?? '').slice(0, 80) || s.id;

/** Division と同期済み (projectId がある) のプロジェクト。サーバーに送れるのはこれだけ */
const useSyncedProjects = (): DivisionProjectConfig[] => {
	const projects = useDivisionProjects();
	return useMemo(() => (projects ?? []).filter(p => !!p.projectId?.trim()), [projects]);
};

/** projectId → プロジェクト名 (.division/projects.json に無ければ ID の先頭) */
const useProjectLabel = () => {
	const projects = useSyncedProjects();
	return useCallback((projectId: string | null | undefined): string | null => {
		const id = projectId?.trim();
		if (!id) return null;
		return projects.find(p => p.projectId === id)?.name || `#${id.slice(0, 8)}`;
	}, [projects]);
};

// --- モデル (IDE のチャットのモデル選択と同じ一覧) と Division Project ---

/**
 * Division API のモデル名は `<providerId>/<modelId>` 形式 (ModelDropdown.tsx と同じ分け方)。
 * "/" を含まないもの (division-orchestrator など) は providerId を null にする
 */
const splitDivisionModelName = (modelName: string): { providerId: string | null; modelId: string } => {
	const idx = modelName.indexOf('/');
	if (idx > 0 && idx < modelName.length - 1) return { providerId: modelName.slice(0, idx), modelId: modelName.slice(idx + 1) };
	return { providerId: null, modelId: modelName };
};

type DivisionModelGroup = { providerId: string; title: string; models: { name: string; modelId: string }[] };

/**
 * IDE のモデル選択 (ModelDropdown) が divisionAPI について出しているのと同じモデル一覧を、プロバイダごとにまとめたもの。
 * 元は refreshModelService が Division の /api/models から取ってきて settingsOfProvider.divisionAPI.models に入れたもの
 * (`providerId/modelId`。サーバーは model にこの形をそのまま受け付ける)。プロバイダの表示名は globalSettings.divisionProviders
 */
const useDivisionModelGroups = (): DivisionModelGroup[] => {
	const settings = useSettingsState();
	const models = settings.settingsOfProvider?.divisionAPI?.models;
	const providers = settings.globalSettings?.divisionProviders;
	return useMemo(() => {
		const groups: DivisionModelGroup[] = [];
		const seen = new Set<string>();
		for (const m of models ?? []) {
			if (!m || m.isHidden || typeof m.modelName !== 'string' || seen.has(m.modelName)) continue;
			const { providerId, modelId } = splitDivisionModelName(m.modelName);
			// division-orchestrator (Division Project) は上の専用の行で出す。単体のモデルは provider/model のものだけ
			if (!providerId) continue;
			seen.add(m.modelName);
			let group = groups.find(g => g.providerId === providerId);
			if (!group) {
				const title = (providers ?? []).find(p => p.id === providerId)?.displayName || providerId;
				group = { providerId, title, models: [] };
				groups.push(group);
			}
			group.models.push({ name: m.modelName, modelId });
		}
		return groups;
	}, [models, providers]);
};

const isDivisionProjectSession = (s: CloudSession) => s.model === CLOUD_DIVISION_PROJECT_MODEL;

/** ヘッダー・入力欄に出すモデル名。サーバーが modelLabel を付ける前は、頼んだものから作る */
const sessionModelLabel = (s: CloudSession, projectLabel: string | null, fallback: string): string => {
	if (s.modelLabel) return s.modelLabel;
	if (isDivisionProjectSession(s)) return projectLabel ? `Division Project · ${projectLabel}` : 'Division Project';
	return s.model || fallback;
};

/** モデルのアイコン (Division Project は複数のエージェントなので別のアイコン) */
const ModelIcon = ({ division, size = 12 }: { division: boolean; size?: number }) =>
	division ? <Workflow size={size} style={{ flexShrink: 0 }} /> : <Cpu size={size} style={{ flexShrink: 0 }} />;

/** ロールごとの色 (slug から決める。同じロールはいつも同じ色) */
const ROLE_COLORS = [
	'var(--vscode-charts-blue)',
	'var(--vscode-charts-purple)',
	'var(--vscode-charts-orange)',
	'var(--vscode-charts-green)',
	'var(--vscode-charts-yellow)',
	'var(--vscode-charts-red)',
];
const roleColor = (role: string): string => {
	let h = 0;
	for (let i = 0; i < role.length; i++) h = (h * 31 + role.charCodeAt(i)) | 0;
	return ROLE_COLORS[Math.abs(h) % ROLE_COLORS.length];
};

/** Division Project のロール (計画の行・タスクの見出し・発言の横) */
const RoleChip = ({ role, name }: { role: string; name: string }) => {
	const color = roleColor(role || name);
	return (
		<span
			title={role && role !== name ? `${name} (${role})` : name}
			style={{
				display: 'inline-flex', alignItems: 'center', height: '17px', padding: '0 6px', borderRadius: '4px', flexShrink: 0,
				fontSize: '10.5px', fontWeight: 600, lineHeight: 1, whiteSpace: 'nowrap', maxWidth: '140px', overflow: 'hidden', textOverflow: 'ellipsis',
				color: C.fg, background: tint(color, 16), border: `1px solid ${tint(color, 40)}`,
			}}
		>
			{name || role}
		</span>
	);
};

/** ここまでの料金 ($0.12)。サーバーが付けていなければ出さない */
const CostTag = ({ costUsd, withIcon }: { costUsd: number | undefined; withIcon?: boolean }) => {
	const { t } = useTranslation();
	if (typeof costUsd !== 'number' || !Number.isFinite(costUsd)) return null;
	return (
		<span title={`${t('cloudAgents.cost.label')}: ${formatCloudCostUsd(costUsd)}`} style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', fontFamily: C.monoFont, fontSize: '10.5px', flexShrink: 0, whiteSpace: 'nowrap' }}>
			{withIcon && <Coins size={10} style={{ flexShrink: 0 }} />}
			{formatCloudCostUsd(costUsd)}
		</span>
	);
};

const formatBytes = (n: number) => n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : n >= 1024 ? `${Math.round(n / 1024)} KB` : `${n} B`;

const isMac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
const isModKey = (e: React.KeyboardEvent) => isMac ? e.metaKey : e.ctrlKey;

/** 変更ファイルの +行 / −行 の合計 (バイナリは数えない) */
const sumChanges = (list: CloudChange[]) => {
	let additions = 0, deletions = 0;
	for (const c of list) {
		if (c.additions > 0) additions += c.additions;
		if (c.deletions > 0) deletions += c.deletions;
	}
	return { additions, deletions };
};

const basename = (p: string) => {
	const parts = p.replace(/\\/g, '/').replace(/\/+$/, '').split('/');
	return parts[parts.length - 1] || p;
};
const dirname = (p: string) => {
	const norm = p.replace(/\\/g, '/');
	const i = norm.lastIndexOf('/');
	return i > 0 ? norm.slice(0, i) : '';
};

/**
 * 要素の幅 (レスポンシブの切り替えに使う)。別ウィンドウに移しても動くよう、要素のウィンドウの ResizeObserver を使う。
 * まだ測れていない間は 0。コードの画面が前面のあいだ (この画面は display:none) も幅は 0 になるが、そのときは前の幅を持ち続ける
 * (戻ってきたときに、狭い幅用のたたみ方が既定に戻ってしまわないように)。
 */
const useElementWidth = (ref: React.RefObject<HTMLElement | null>) => {
	const [width, setWidth] = useState(0);
	useEffect(() => {
		const el = ref.current;
		if (!el) return;
		const update = (w: number) => { if (w > 0) setWidth(Math.round(w)); };
		const RO = (el.ownerDocument.defaultView as (Window & typeof globalThis) | null)?.ResizeObserver ?? ResizeObserver;
		const ro = new RO(entries => {
			const w = entries[0]?.contentRect.width;
			if (typeof w === 'number') update(w);
		});
		ro.observe(el);
		update(el.getBoundingClientRect().width);
		return () => ro.disconnect();
	}, [ref]);
	return width;
};

/** ポップオーバーの外側をクリックしたら閉じる */
const useDismiss = (open: boolean, refs: React.RefObject<HTMLElement | null>[], onDismiss: () => void) => {
	useEffect(() => {
		if (!open) return;
		const doc = refs[0]?.current?.ownerDocument ?? document;
		const handler = (e: MouseEvent) => {
			const target = e.target as Node | null;
			if (target && refs.some(r => r.current?.contains(target))) return;
			onDismiss();
		};
		doc.addEventListener('mousedown', handler, true);
		return () => doc.removeEventListener('mousedown', handler, true);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open]);
};


// ---------------------------------------------------------------------------
// 新しいスレッド (クラウド): GitHub のリポジトリを選ぶ部品 (入力欄の「作業する場所」のポップオーバーの中に出す)
//
//   GitHubConnectBox    … 未連携のときの「GitHub と連携」と、ブラウザで許可してもらうあいだの待ち表示
//   GitHubAccountChip   … 連携中のアカウント (アバター + @login) と「解除」
//   GitHubRepoList      … 検索 (サーバー側の q、300 ms 待ってから) とリポジトリ一覧、「もっと見る」
//   GitHubSelectedRepo  … 選んだリポジトリのカード (「変更」) とブランチの選択
//
// 連携の状態・一覧・選んだリポジトリはすべて ICloudAgentService 側にある (パネルを閉じても残る)。
// ---------------------------------------------------------------------------

/** 検索欄の入力が止まってからサーバーに問い合わせるまで */
const REPO_SEARCH_DEBOUNCE_MS = 300;

const boxStyle: React.CSSProperties = {
	border: `1px solid ${C.border}`,
	borderRadius: '6px',
	padding: '8px 10px',
	display: 'flex', flexDirection: 'column', gap: '6px',
};

const GitHubConnectBox = () => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const gh = useCloudAgentState().github;

	if (gh.waitingForAuth) {
		return (
			<div style={boxStyle} aria-live='polite'>
				<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: C.fg }}>
					<Spinner size={12} color={statusColor.running} />
					{t('cloudAgents.github.waiting')}
				</div>
				<div style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.4 }}>{t('cloudAgents.github.waitingHint')}</div>
				<div>
					<button type='button' onClick={() => cloudAgentService.cancelGitHubConnect()} style={buttonStyle('secondary')}>
						{t('cloudAgents.github.cancel')}
					</button>
				</div>
			</div>
		);
	}
	return (
		<div style={boxStyle}>
			<div style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.4 }}>{t('cloudAgents.github.connectHint')}</div>
			<div>
				<button type='button' disabled={gh.starting} onClick={() => { void cloudAgentService.connectGitHub(); }} style={buttonStyle('primary', gh.starting)}>
					{gh.starting ? <Spinner size={12} /> : <Github size={12} />}
					{t('cloudAgents.github.connect')}
				</button>
			</div>
		</div>
	);
};

const GitHubAccountChip = () => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const gh = useCloudAgentState().github;
	const [avatarFailed, setAvatarFailed] = useState(false);
	useEffect(() => { setAvatarFailed(false); }, [gh.avatarUrl]);

	return (
		<div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
			{gh.avatarUrl && !avatarFailed ? (
				<img
					src={gh.avatarUrl}
					alt=''
					width={20}
					height={20}
					onError={() => setAvatarFailed(true)}
					style={{ width: '20px', height: '20px', borderRadius: '50%', flexShrink: 0, background: C.hover }}
				/>
			) : (
				<span style={{ width: '20px', height: '20px', borderRadius: '50%', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: C.hover, color: C.fgMuted }}>
					<Github size={12} />
				</span>
			)}
			<span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
				<span style={{ fontSize: '12px', fontWeight: 600, color: C.fg, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
					{gh.login ? `@${gh.login}` : 'GitHub'}
				</span>
				<span style={{ fontSize: '10px', color: C.fgMuted }}>{t('cloudAgents.github.connected')}</span>
			</span>
			<button
				type='button'
				disabled={gh.disconnecting}
				onClick={() => { void cloudAgentService.disconnectGitHub(); }}
				style={{ ...buttonStyle('ghost', gh.disconnecting), padding: '2px 6px', fontWeight: 400 }}
			>
				{gh.disconnecting && <Spinner size={11} />}
				{t('cloudAgents.github.disconnect')}
			</button>
		</div>
	);
};

const GitHubRepoRow = ({ repo, pushed, selected = false, onSelect }: { repo: GitHubRepo; pushed: string; selected?: boolean; onSelect: () => void }) => {
	const { t } = useTranslation();
	const [hover, setHover] = useState(false);
	return (
		<button
			type='button'
			onClick={onSelect}
			aria-pressed={selected}
			onMouseEnter={() => setHover(true)}
			onMouseLeave={() => setHover(false)}
			title={repo.fullName}
			style={{
				display: 'flex', alignItems: 'flex-start', gap: '6px',
				width: '100%', boxSizing: 'border-box', textAlign: 'left',
				padding: '6px 8px', border: 'none', borderBottom: `1px solid ${C.border}`,
				background: hover ? C.hover : 'transparent', color: C.fg,
				cursor: 'pointer', fontFamily: 'inherit',
			}}
		>
			<span style={{ marginTop: '2px', flexShrink: 0, display: 'inline-flex', color: repo.private ? C.warning : C.fgMuted }} title={repo.private ? t('cloudAgents.github.private') : undefined}>
				{repo.private ? <Lock size={12} /> : <Book size={12} />}
			</span>
			<span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '1px' }}>
				<span style={{ display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0 }}>
					<span style={{ fontSize: '12px', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{repo.name}</span>
					<span style={{ fontSize: '10px', color: C.fgMuted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flexShrink: 1 }}>{repo.owner}</span>
				</span>
				{repo.description && (
					<span style={{ fontSize: '11px', color: C.fgMuted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{repo.description}</span>
				)}
			</span>
			{pushed && <span style={{ fontSize: '10px', color: C.fgMuted, flexShrink: 0, marginTop: '2px' }}>{pushed}</span>}
			{selected && <CheckCircle2 size={12} style={{ flexShrink: 0, marginTop: '2px', color: C.accent }} />}
		</button>
	);
};

const GitHubRepoList = ({ onSelect, onCancel, selected = [] }: { onSelect: (repo: GitHubRepo) => void; onCancel?: () => void; selected?: string[] }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const repos = useCloudAgentState().githubRepos;
	// 行ごとにタイマーを持たせないよう、「◯分前」はここで 1 つだけ
	const relTime = useRelativeTime();
	const [query, setQuery] = useState(repos.q);
	const isFirstRun = useRef(true);

	// まだ読んでいない (初めて開いた / 連携し直した) ときは、すぐ 1 ページ目を読む
	useEffect(() => {
		if (!repos.loaded && !repos.loading && !repos.error) void cloudAgentService.searchGitHubRepos(query.trim(), 1);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [repos.loaded, repos.loading, repos.error]);

	// 検索語は入力が 300 ms 止まってからサーバーに問い合わせる
	useEffect(() => {
		if (isFirstRun.current) { isFirstRun.current = false; return; }
		const handle = setTimeout(() => { void cloudAgentService.searchGitHubRepos(query.trim(), 1); }, REPO_SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(handle);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [query]);

	const firstPageLoading = repos.loading && repos.page <= 1;

	return (
		<div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
				<div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
					<Search size={12} style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', color: C.fgMuted, pointerEvents: 'none' }} />
					<input
						value={query}
						onChange={e => setQuery(e.target.value)}
						placeholder={t('cloudAgents.github.search')}
						aria-label={t('cloudAgents.github.search')}
						spellCheck={false}
						style={{ ...inputStyle, paddingLeft: '26px' }}
					/>
				</div>
				{/* 検索し直している間は、前の結果を出したまま横にくるくるを出す */}
				{firstPageLoading && repos.repos.length > 0 && <Spinner size={11} color={C.fgMuted} />}
				{onCancel && (
					<button type='button' onClick={onCancel} style={{ ...buttonStyle('ghost'), padding: '2px 6px', fontWeight: 400 }}>
						{t('cloudAgents.github.cancel')}
					</button>
				)}
			</div>
			{repos.error && (
				<div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', fontSize: '11px', color: C.error }}>
					<AlertTriangle size={12} style={{ marginTop: '1px', flexShrink: 0 }} />
					<span style={{ flex: 1, minWidth: 0, whiteSpace: 'pre-wrap' }}>{repos.error}</span>
					<button type='button' onClick={() => { void cloudAgentService.searchGitHubRepos(query.trim(), 1); }} style={{ ...buttonStyle('ghost'), padding: '0 4px', fontWeight: 400 }}>
						{t('cloudAgents.github.retry')}
					</button>
				</div>
			)}
			<div style={{ maxHeight: '240px', overflowY: 'auto', border: `1px solid ${C.border}`, borderRadius: '6px', background: C.bg }}>
				{repos.repos.map(repo => <GitHubRepoRow key={repo.fullName} repo={repo} pushed={relTime(repo.pushedAt)} selected={selected.includes(repo.fullName)} onSelect={() => onSelect(repo)} />)}
				{firstPageLoading && repos.repos.length === 0 && (
					<div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '10px', fontSize: '11px', color: C.fgMuted }}><Spinner size={11} /> {t('cloudAgents.list.loading')}</div>
				)}
				{!repos.loading && !repos.error && repos.loaded && repos.repos.length === 0 && (
					<div style={{ padding: '10px', fontSize: '11px', color: C.fgMuted }}>
						{repos.q ? t('cloudAgents.github.noMatch').replace('{q}', repos.q) : t('cloudAgents.github.noRepos')}
					</div>
				)}
				{repos.hasMore && (
					<div style={{ display: 'flex', justifyContent: 'center', padding: '4px' }}>
						<button
							type='button'
							disabled={repos.loading}
							onClick={() => { void cloudAgentService.searchGitHubRepos(repos.q, repos.page + 1); }}
							style={{ ...buttonStyle('ghost', repos.loading), fontWeight: 400 }}
						>
							{repos.loading && !firstPageLoading && <Spinner size={11} />}
							{t('cloudAgents.github.more')}
						</button>
					</div>
				)}
			</div>
		</div>
	);
};

const GitHubSelectedRepo = ({ pick, onRemove }: { pick: CloudGitHubPick; onRemove: () => void }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	const repo = pick.repo;
	const branchesState = state.githubBranchesByRepo[repo.fullName];
	const defaultBranch = branchesState?.defaultBranch || repo.defaultBranch;
	const branch = pick.branch || defaultBranch;

	useEffect(() => {
		void cloudAgentService.loadGitHubBranches(repo.fullName);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [repo.fullName]);

	// ブランチ一覧が来たら、未選択 / 前回のブランチが無くなっていれば既定のブランチにする
	useEffect(() => {
		const list = branchesState?.branches;
		if (!list) return;
		const fallback = branchesState?.defaultBranch || repo.defaultBranch;
		if ((!pick.branch || (list.length > 0 && !list.includes(pick.branch))) && fallback && fallback !== pick.branch) {
			cloudAgentService.setGitHubPickBranch(repo.fullName, fallback);
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [branchesState?.branches]);

	const options = branchesState?.branches?.length ? branchesState.branches : (branch ? [branch] : []);

	return (
		<div style={{ ...boxStyle, background: C.bg }}>
			<div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', minWidth: 0 }}>
				<span style={{ marginTop: '2px', flexShrink: 0, display: 'inline-flex', color: repo.private ? C.warning : C.fgMuted }} title={repo.private ? t('cloudAgents.github.private') : undefined}>
					{repo.private ? <Lock size={13} /> : <Book size={13} />}
				</span>
				<span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '1px' }}>
					<span title={repo.fullName} style={{ fontSize: '12px', fontWeight: 600, color: C.fg, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{repo.fullName}</span>
					{repo.description && <span style={{ fontSize: '11px', color: C.fgMuted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{repo.description}</span>}
				</span>
				<button type='button' onClick={onRemove} title={t('cloudAgents.github.remove')} aria-label={`${t('cloudAgents.github.remove')}: ${repo.fullName}`} style={{ ...buttonStyle('ghost'), padding: '2px 6px', fontWeight: 400 }}>
					<X size={12} />
				</button>
			</div>
			<label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: C.fg, minWidth: 0 }}>
				<GitBranch size={12} style={{ flexShrink: 0, color: C.fgMuted }} />
				<span style={{ flexShrink: 0 }}>{t('cloudAgents.github.branch')}</span>
				<select
					value={branch}
					disabled={!options.length}
					onChange={e => cloudAgentService.setGitHubPickBranch(repo.fullName, e.target.value)}
					style={{ ...inputStyle, flex: 1, minWidth: 0, width: 'auto', padding: '3px 6px', fontFamily: C.monoFont }}
				>
					{options.map(name => (
						<option key={name} value={name}>{name === defaultBranch ? `${name} (${t('cloudAgents.github.defaultBranch')})` : name}</option>
					))}
				</select>
				{branchesState?.loading && <Spinner size={11} color={C.fgMuted} />}
			</label>
			{branchesState?.error && (
				<div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', fontSize: '11px', color: C.warning }}>
					<AlertTriangle size={12} style={{ marginTop: '1px', flexShrink: 0 }} />
					<span style={{ flex: 1, minWidth: 0, whiteSpace: 'pre-wrap' }}>{t('cloudAgents.github.branchesError').replace('{error}', branchesState.error)}</span>
					<button type='button' onClick={() => { void cloudAgentService.loadGitHubBranches(repo.fullName, true); }} style={{ ...buttonStyle('ghost'), padding: '0 4px', fontWeight: 400 }}>
						{t('cloudAgents.github.retry')}
					</button>
				</div>
			)}
		</div>
	);
};

/** 「GitHub のリポジトリ」を選んだときの中身 (連携していなければ連携から、連携中ならアカウント + リポジトリ) */
const GitHubSourceFields = ({ choosing, setChoosing }: { choosing: boolean; setChoosing: (v: boolean) => void }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	const gh = state.github;
	const picks = state.githubPicks;

	let body: React.ReactNode;
	if (!gh.loaded) {
		body = gh.loading || !gh.error
			? <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: C.fgMuted }}><Spinner size={11} /> {t('cloudAgents.github.checking')}</div>
			: null;
	} else if (!gh.connected) {
		body = <GitHubConnectBox />;
	} else {
		body = (
			<>
				<GitHubAccountChip />
				{/* Claude Code のように複数選べる: 選んだリポジトリごとにブランチを選び、× で外す */}
				{picks.map(pick => (
					<GitHubSelectedRepo key={pick.repo.fullName} pick={pick} onRemove={() => cloudAgentService.toggleGitHubPick(pick.repo)} />
				))}
				{!picks.length || choosing
					? (
						<GitHubRepoList
							selected={picks.map(p => p.repo.fullName)}
							onSelect={repo => {
								const adding = !picks.some(p => p.repo.fullName === repo.fullName);
								cloudAgentService.toggleGitHubPick(repo);
								if (adding) setChoosing(false);
							}}
							onCancel={picks.length ? () => setChoosing(false) : undefined}
						/>
					)
					: picks.length < CLOUD_MAX_SESSION_REPOS && (
						<button type='button' onClick={() => setChoosing(true)} style={{ ...buttonStyle('ghost'), alignSelf: 'flex-start', padding: '2px 6px', fontWeight: 400 }}>
							<Plus size={12} />
							{t('cloudAgents.github.addRepo')}
						</button>
					)}
				{picks.length > 1 && (
					<div style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.4 }}>
						{t('cloudAgents.github.multiHint').replace('{names}', picks.map(p => p.repo.name).join(', '))}
					</div>
				)}
			</>
		);
	}

	return (
		<div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
			{body}
			{gh.error && (
				<div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', fontSize: '11px', color: C.error }}>
					<AlertTriangle size={12} style={{ marginTop: '1px', flexShrink: 0 }} />
					<span style={{ flex: 1, minWidth: 0, whiteSpace: 'pre-wrap' }}>{gh.error}</span>
					{!gh.loaded && (
						<button type='button' onClick={() => { void cloudAgentService.refreshGitHubStatus(); }} style={{ ...buttonStyle('ghost'), padding: '0 4px', fontWeight: 400 }}>
							{t('cloudAgents.github.retry')}
						</button>
					)}
				</div>
			)}
		</div>
	);
};

/** 「URL を指定」のときの入力欄 (公開リポジトリの https URL + 任意のブランチ) */
const UrlSourceFields = ({ url, setUrl, branch, setBranch }: { url: string; setUrl: (v: string) => void; branch: string; setBranch: (v: string) => void }) => {
	const { t } = useTranslation();
	const urlInvalid = !!url.trim() && !!validateCloudRepoUrl(url);
	const branchInvalid = !!validateCloudRepoBranch(branch);
	return (
		<div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
			<input
				value={url}
				onChange={e => setUrl(e.target.value)}
				placeholder={t('cloudAgents.url.placeholder')}
				aria-label={t('cloudAgents.source.url')}
				spellCheck={false}
				style={{ ...inputStyle, fontFamily: C.monoFont, ...(urlInvalid ? { borderColor: C.error } : {}) }}
			/>
			{urlInvalid && <div style={{ fontSize: '11px', color: C.error }}>{t('cloudAgents.url.invalid')}</div>}
			<div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
				<GitBranch size={12} style={{ flexShrink: 0, color: C.fgMuted }} />
				<input
					value={branch}
					onChange={e => setBranch(e.target.value)}
					placeholder={t('cloudAgents.url.branchPlaceholder')}
					aria-label={t('cloudAgents.github.branch')}
					spellCheck={false}
					style={{ ...inputStyle, fontFamily: C.monoFont, ...(branchInvalid ? { borderColor: C.error } : {}) }}
				/>
			</div>
			{branchInvalid && <div style={{ fontSize: '11px', color: C.error }}>{t('cloudAgents.url.branchInvalid')}</div>}
		</div>
	);
};


// ---------------------------------------------------------------------------
// クラウドの入力欄。新しいスレッドの画面と、会話の下 (追加の指示) の両方で使う
//
// 外枠 (oca-composer-shell)・文字の大きさ・下段の並び・丸ボタンの大きさは、ローカルの入力欄
// (SidebarChat の VoidChatArea shell='workspace') と同じにしてある。実行環境を切り替えても入力欄の位置と形が変わらないようにするため。
// Enter で送信、Shift+Enter で改行 (Ctrl / Cmd+Enter でも送信)。
// 日本語入力の変換確定の Enter (isComposing / keyCode 229) では送信しない。
// ---------------------------------------------------------------------------

const COMPOSER_MAX_HEIGHT = 240;
/** テキスト欄の最小の高さ: 新しいスレッドの画面では広め、会話の下では低め (ローカルの入力欄と同じ) */
const COMPOSER_MIN_HEIGHT_NEW = 72;
const COMPOSER_MIN_HEIGHT_FOLLOW_UP = 44;

/** 会話の下に置く入力欄の外側の余白と、会話の列と同じ幅の箱 (ローカルの会話と同じ寸法) */
const composerWrapperStyle: React.CSSProperties = { padding: '6px 20px 14px', flexShrink: 0 };
const conversationColumnStyle: React.CSSProperties = { width: '100%', maxWidth: `${COLUMN_MAX_WIDTH}px`, margin: '0 auto' };

/** 送信・停止・マイクの丸ボタン (28px) */
const roundButtonStyle: React.CSSProperties = {
	width: '28px', height: '28px', borderRadius: '50%', border: 'none', flexShrink: 0,
	display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
};

/** 音声入力の結果を入力欄の最新の値の末尾に足し、フォーカスしてカーソルを末尾へ (送信はしない) */
const appendVoiceToComposer = (textareaRef: React.MutableRefObject<HTMLTextAreaElement | null>, fallback: string, setValue: (v: string) => void, text: string) => {
	const current = textareaRef.current?.value ?? fallback;
	setValue(appendVoiceTranscript(current, text));
	// 再描画で値が入ってからカーソルを動かす
	requestAnimationFrame(() => {
		const ta = textareaRef.current;
		if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
	});
};

/** クラウドの入力欄に並べるマイクボタン (ローカルの入力欄と同じ共通コンポーネント) */
const ComposerVoiceButton = ({ onTranscript, disabled, ownerKey }: { onTranscript: (text: string) => void; disabled?: boolean; ownerKey: string }) => (
	<ButtonVoiceInput
		onTranscript={onTranscript}
		disabled={disabled}
		ownerKey={ownerKey}
		className='oca-iconbtn'
		style={{ width: '28px', height: '28px', borderRadius: '50%', flexShrink: 0 }}
	/>
);

const ComposerBox = ({ value, onChange, onSubmit, placeholder, disabled, textareaRef, toolbar, actions, hint, popover, minHeight = COMPOSER_MIN_HEIGHT_FOLLOW_UP }: {
	value: string;
	onChange: (v: string) => void;
	onSubmit: () => void;
	placeholder: string;
	disabled?: boolean;
	textareaRef?: React.MutableRefObject<HTMLTextAreaElement | null>;
	toolbar?: React.ReactNode;
	actions?: React.ReactNode;
	/** 箱の下に出す 1 行。出すと下のものが動くので、本当に知らせる必要があるもの (進み具合・足りない設定) だけにする */
	hint?: React.ReactNode;
	/** 入力欄に重ねて出すもの (ポップオーバー) */
	popover?: React.ReactNode;
	/** テキスト欄の最小の高さ (px) */
	minHeight?: number;
}) => {
	const localRef = useRef<HTMLTextAreaElement | null>(null);
	const setRef = (el: HTMLTextAreaElement | null) => {
		localRef.current = el;
		if (textareaRef) textareaRef.current = el;
	};

	// 中身に合わせて高さを伸ばす (上限を超えたらスクロール)。
	// 1px 足すのは、ローカルの入力欄 (inputs.tsx の VoidInputBox2) がそうしているため
	// (足さないと、実行環境を切り替えたときに入力欄の高さが 1px 変わり、下のものが動く)。
	// 画面が隠れている間は測れない (scrollHeight が 0) ので最小の高さに任せ、エージェントの画面が前面に戻ったときに測り直す
	const { agentViewVisible } = useAgentWorkspaceState();
	useLayoutEffect(() => {
		const el = localRef.current;
		if (!el) return;
		el.style.height = 'auto';
		if (el.scrollHeight > 0) el.style.height = `${Math.min(el.scrollHeight + 1, COMPOSER_MAX_HEIGHT)}px`;
	}, [value, minHeight, agentViewVisible]);

	return (
		<div style={{ minWidth: 0 }}>
			<div style={{ position: 'relative' }}>
				{popover}
				<div
					className='oca-composer-shell'
					// 箱の余白を押しても書き始められるように (ボタンやチップを押したときは何もしない)
					onClick={e => { if (!(e.target as Element).closest('button, input, select, textarea, a')) localRef.current?.focus(); }}
					style={{ display: 'flex', flexDirection: 'column', padding: '10px 10px 8px' }}
				>
					<textarea
						ref={setRef}
						className='oca-textarea'
						aria-label={placeholder}
						value={value}
						disabled={disabled}
						rows={1}
						onChange={e => onChange(e.target.value)}
						onKeyDown={e => {
							if (e.key !== 'Enter') return;
							if (e.nativeEvent.isComposing || e.keyCode === 229) return;
							if (e.shiftKey) return;
							e.preventDefault();
							onSubmit();
						}}
						placeholder={placeholder}
						spellCheck={false}
						style={{
							resize: 'none', border: 'none', outline: 'none', background: 'transparent',
							color: C.fgInput, fontFamily: 'inherit', fontSize: '13.5px', lineHeight: 1.55,
							padding: '2px 4px', minHeight: `${minHeight}px`, maxHeight: `${COMPOSER_MAX_HEIGHT}px`, boxSizing: 'border-box', width: '100%',
						}}
					/>
					{/* 下段: 左に実行環境・場所・モデルなど、右に送信。上に区切り線は引かない */}
					<div style={{ display: 'flex', alignItems: 'flex-end', gap: '8px', paddingTop: '4px', minWidth: 0 }}>
						<div style={{ display: 'flex', alignItems: 'center', gap: '4px', flex: 1, minWidth: 0, flexWrap: 'wrap' }}>{toolbar}</div>
						<div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>{actions}</div>
					</div>
				</div>
			</div>
			{hint ? (
				<div style={{ marginTop: '6px', padding: '0 4px', fontSize: '11px', lineHeight: '16px', color: C.fgMuted, minWidth: 0, ...ellipsis }}>{hint}</div>
			) : null}
		</div>
	);
};

/** 送信 ↑ (丸ボタン) */
const SendButton = ({ disabled, busy, title, onClick }: { disabled: boolean; busy?: boolean; title: string; onClick: () => void }) => (
	<button
		type='button'
		title={title}
		aria-label={title}
		disabled={disabled}
		onClick={onClick}
		style={{
			...roundButtonStyle,
			background: disabled ? C.sendDisabledBg : C.sendBg, color: disabled ? C.fgMuted : C.sendFg,
			cursor: disabled ? 'default' : 'pointer', opacity: disabled && !busy ? 0.6 : 1,
		}}
	>
		{busy ? <Spinner size={14} /> : <ArrowUp size={16} strokeWidth={2.25} />}
	</button>
);

/** 止める ■ (丸ボタン。実行中だけ) */
const StopButton = ({ title, onClick }: { title: string; onClick: () => void }) => (
	<button
		type='button'
		title={title}
		aria-label={title}
		onClick={onClick}
		style={{ ...roundButtonStyle, background: C.sendBg, color: C.sendFg, cursor: 'pointer' }}
	>
		<Square size={10} fill='currentColor' strokeWidth={0} />
	</button>
);

/**
 * 入力欄に重ねて出すポップオーバーの枠。使うのは新しいスレッドの画面の入力欄だけで、そこでは入力欄が画面の上のほうにあるので、
 * 下へ開く (上へ開くと、スクロールする枠の外にはみ出して見えなくなる)。出しても入力欄の位置は動かない。
 */
const Popover = React.forwardRef<HTMLDivElement, { children: React.ReactNode; width?: string; onClose: () => void }>(({ children, width = '420px', onClose }, ref) => (
	<div
		ref={ref}
		role='dialog'
		onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
		style={{
			position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 30,
			width: `min(${width}, 100%)`, maxHeight: 'min(50vh, 440px)', overflowY: 'auto', boxSizing: 'border-box',
			background: C.bgWidget, color: C.fg, border: `1px solid ${C.border}`, borderRadius: '10px',
			boxShadow: `0 6px 24px ${C.shadow}`, padding: '8px', display: 'flex', flexDirection: 'column', gap: '8px',
		}}
	>
		{children}
	</div>
));
Popover.displayName = 'Popover';

const PopoverTitle = ({ children }: { children: React.ReactNode }) => (
	<div style={{ fontSize: '11px', fontWeight: 600, color: C.fgMuted, padding: '0 2px' }}>{children}</div>
);


// ---------------------------------------------------------------------------
// 新しいスレッド (クラウド): 入力欄 (実行環境のスイッチと、作業する場所・並列数・プロジェクト・モデルのチップ付き)
// ---------------------------------------------------------------------------

export type NewAgentDraft = {
	prompt: string;
	count: number;
	source: CloudSessionSource;
	repoUrl: string;
	urlBranch: string;
	title: string;
	/**
	 * Division プロジェクトの ID。null は「使用中のプロジェクト (divisionProjectService の active) に従う」(既定)、
	 * '' は「指定しない」(サーバーの既定)。モデルに Division Project を選んでいるあいだは使わない (モデルのプロジェクトになる)。
	 * モデルの選択は下書きではなく ICloudAgentService の modelPick (覚えておいて次回の初期値にする)
	 */
	projectId: string | null;
};

const modelPicksEqual = (a: CloudModelPick, b: CloudModelPick) =>
	a.kind === b.kind
	&& (a.kind !== 'divisionProject' || a.projectId === (b as typeof a).projectId)
	&& (a.kind !== 'model' || a.model === (b as typeof a).model);

/**
 * 覚えているモデルの選択を、今の Division プロジェクトに合わせて解決する (覚えている値自体は書き換えない):
 *  - まだ選んだことがない → 使用中の Division プロジェクト (Division と同期済み) があれば「Division Project · 使用中」、無ければ既定
 *  - Division Project で、そのプロジェクトがもう無い → 使用中のプロジェクト (それも無ければ projectId 空 = 起動できない)
 */
const resolveModelPick = (stored: CloudModelPick | null, projects: DivisionProjectConfig[], activeProjectId: string): CloudModelPick => {
	const activeSynced = !!activeProjectId && projects.some(p => p.projectId === activeProjectId);
	if (!stored) return activeSynced ? { kind: 'divisionProject', projectId: activeProjectId } : { kind: 'default' };
	if (stored.kind === 'divisionProject' && !projects.some(p => p.projectId === stored.projectId)) {
		return { kind: 'divisionProject', projectId: activeSynced ? activeProjectId : '' };
	}
	return stored;
};

type ModelOptionRow = {
	key: string;
	/** グループの見出し (変わるところで出す) */
	group: string;
	pick: CloudModelPick;
	label: React.ReactNode;
	/** 検索の対象 */
	text: string;
	icon?: React.ReactNode;
	detail?: string;
	badge?: string;
	title?: string;
};

/** 一覧が長いときだけ検索欄を出す */
const MODEL_SEARCH_MIN_OPTIONS = 10;

/**
 * モデルの選択 (IDE のチャットのモデル選択と同じ並び):
 *   Division Project · <プロジェクト> (Division と同期済みのプロジェクトごと。使用中が先頭)
 *   既定 (プロジェクトの coder ロール)
 *   Division のモデル (プロバイダごと)
 * 下にタイトル (任意) の入力欄
 */
const ModelPickerPopover = React.forwardRef<HTMLDivElement, {
	pick: CloudModelPick;
	onPick: (pick: CloudModelPick) => void;
	projects: DivisionProjectConfig[];
	activeProjectId: string;
	title: string;
	setTitle: (v: string) => void;
	onClose: () => void;
}>(({ pick, onPick, projects, activeProjectId, title, setTitle, onClose }, ref) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const commandService = accessor.get('ICommandService');
	const refreshModelService = accessor.get('IRefreshModelService');
	const refreshState = useRefreshModelState();
	const groups = useDivisionModelGroups();
	const [query, setQuery] = useState('');
	const [focusIdx, setFocusIdx] = useState(-1);
	const listRef = useRef<HTMLDivElement | null>(null);

	const divisionGroup = t('cloudAgents.model.divisionProjectGroup');
	const allRows = useMemo((): ModelOptionRow[] => {
		const rows: ModelOptionRow[] = [];
		const ordered = [...projects].sort((a, b) => Number(b.projectId === activeProjectId) - Number(a.projectId === activeProjectId));
		for (const p of ordered) {
			const name = p.name || p.projectId;
			rows.push({
				key: `dp:${p.projectId}`,
				group: divisionGroup,
				pick: { kind: 'divisionProject', projectId: p.projectId },
				icon: <Workflow size={13} style={{ flexShrink: 0, color: C.fgMuted }} />,
				label: <><span style={{ fontWeight: 600 }}>Division Project</span><span style={{ color: C.fgMuted }}> · </span>{name}</>,
				text: `Division Project ${name}`,
				badge: p.projectId === activeProjectId ? t('cloudAgents.project.active') : undefined,
				title: `Division Project · ${name}`,
			});
		}
		rows.push({
			key: 'default',
			group: '',
			pick: { kind: 'default' },
			icon: <Cpu size={13} style={{ flexShrink: 0, color: C.fgMuted }} />,
			label: t('cloudAgents.model.default'),
			text: `${t('cloudAgents.model.default')} default coder`,
		});
		for (const g of groups) {
			for (const m of g.models) {
				rows.push({
					key: `m:${m.name}`,
					group: g.title,
					pick: { kind: 'model', model: m.name },
					label: <span style={{ fontFamily: C.monoFont, fontSize: '11.5px' }}>{m.modelId}</span>,
					text: `${m.name} ${g.title}`,
					title: m.name,
				});
			}
		}
		return rows;
	}, [projects, activeProjectId, groups, divisionGroup, t]);

	const q = query.trim().toLowerCase();
	const rows = useMemo(() => q ? allRows.filter(r => r.text.toLowerCase().includes(q)) : allRows, [allRows, q]);
	const modelCount = groups.reduce((n, g) => n + g.models.length, 0);
	const showSearch = allRows.length > MODEL_SEARCH_MIN_OPTIONS;
	const modelsLoading = refreshState?.divisionAPI?.state === 'refreshing' || refreshState?.divisionAPI?.state === 'init';

	useEffect(() => { setFocusIdx(q ? 0 : -1); }, [q]);
	useEffect(() => {
		if (focusIdx < 0) return;
		listRef.current?.querySelector<HTMLElement>(`[data-idx="${focusIdx}"]`)?.scrollIntoView({ block: 'nearest' });
	}, [focusIdx]);

	const onSearchKey = (e: React.KeyboardEvent) => {
		if (e.key === 'ArrowDown') { e.preventDefault(); setFocusIdx(i => Math.min(rows.length - 1, i + 1)); }
		else if (e.key === 'ArrowUp') { e.preventDefault(); setFocusIdx(i => Math.max(0, i - 1)); }
		else if (e.key === 'Enter') {
			e.preventDefault();
			const row = rows[focusIdx >= 0 ? focusIdx : 0];
			if (row) onPick(row.pick);
		}
	};

	const lastDivisionKey = [...allRows].reverse().find(r => r.pick.kind === 'divisionProject')?.key;
	let lastGroup: string | null = null;
	return (
		<Popover ref={ref} onClose={onClose} width='420px'>
			<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
				<PopoverTitle>{t('cloudAgents.model.label')}</PopoverTitle>
				<button type='button' className='oca-link' style={{ fontSize: '11px' }} onClick={() => { onClose(); void commandService.executeCommand(ORCHESTRA_OPEN_DIVISION_PROJECTS_ACTION_ID); }}>
					{t('cloudAgents.project.manage')}
				</button>
			</div>
			{showSearch && (
				<div style={{ position: 'relative' }}>
					<Search size={12} style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', color: C.fgMuted, pointerEvents: 'none' }} />
					<input
						className='oca-input'
						autoFocus
						value={query}
						onChange={e => setQuery(e.target.value)}
						onKeyDown={onSearchKey}
						placeholder={t('cloudAgents.model.search')}
						spellCheck={false}
						style={{ ...inputStyle, paddingLeft: '26px' }}
					/>
				</div>
			)}
			<div ref={listRef} role='listbox' style={{ display: 'flex', flexDirection: 'column', gap: '1px', maxHeight: '300px', overflowY: 'auto', margin: '0 -2px', padding: '0 2px' }}>
				{rows.map((row, idx) => {
					const header = row.group !== lastGroup && (row.group || lastGroup !== null) ? row.group : null;
					// 区切り線は「Division Project / 既定 / モデル」の大きな区切りだけ (プロバイダの間は見出しだけ)
					const showDivider = lastGroup !== null && row.group !== lastGroup && (lastGroup === divisionGroup || lastGroup === '');
					lastGroup = row.group;
					const selected = modelPicksEqual(row.pick, pick);
					return (
						<React.Fragment key={row.key}>
							{showDivider && <div style={{ height: '1px', flexShrink: 0, background: C.border, margin: '4px 2px' }} />}
							{header && <div style={{ fontSize: '10.5px', fontWeight: 600, color: C.fgMuted, padding: '4px 8px 2px', flexShrink: 0, ...ellipsis }}>{header}</div>}
							<button
								type='button'
								role='option'
								aria-selected={selected}
								data-idx={idx}
								className='oca-option'
								data-selected={selected}
								data-focused={idx === focusIdx}
								title={row.title}
								onClick={() => onPick(row.pick)}
								style={{ padding: '5px 8px', flexShrink: 0 }}
							>
								{row.icon ?? <span style={{ width: '13px', flexShrink: 0 }} />}
								<span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{row.label}</span>
								{row.badge && <span style={{ fontSize: '10px', color: C.fgMuted, flexShrink: 0 }}>{row.badge}</span>}
								{selected && <CheckCircle2 size={12} style={{ flexShrink: 0 }} />}
							</button>
							{row.key === lastDivisionKey && !q && (
								<div style={{ fontSize: '10.5px', color: C.fgMuted, lineHeight: 1.45, padding: '2px 8px 2px 29px', flexShrink: 0 }}>{t('cloudAgents.model.divisionProjectHint')}</div>
							)}
						</React.Fragment>
					);
				})}
				{rows.length === 0 && <div style={{ fontSize: '11.5px', color: C.fgMuted, padding: '6px 8px' }}>{t('cloudAgents.model.noMatch')}</div>}
				{!q && projects.length === 0 && (
					<div style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.45, padding: '2px 8px 4px' }}>{t('cloudAgents.model.noProjects')}</div>
				)}
				{!q && modelCount === 0 && (
					<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: C.fgMuted, padding: '6px 8px' }}>
						{modelsLoading ? <><Spinner size={10} /> {t('cloudAgents.model.loading')}</> : (
							<>
								<span>{t('cloudAgents.model.noModels')}</span>
								<button type='button' className='oca-link' style={{ fontSize: '11px' }} onClick={() => refreshModelService.startRefreshingModels('divisionAPI', { enableProviderOnSuccess: false, doNotFire: true })}>
									{t('cloudAgents.model.reload')}
								</button>
							</>
						)}
					</div>
				)}
			</div>
			<div style={{ height: '1px', background: C.border, margin: '0 -8px' }} />
			<label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '11px', color: C.fgMuted }}>
				{t('cloudAgents.new.titleLabel')}
				<input className='oca-input' value={title} onChange={e => setTitle(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); onClose(); } }} placeholder={t('cloudAgents.new.titlePlaceholder')} style={inputStyle} />
			</label>
		</Popover>
	);
});
ModelPickerPopover.displayName = 'ModelPickerPopover';

/** パネルが閉じている間に来た「入力欄にフォーカス」の要求も拾えるよう、最後に処理した番号を覚えておく */
let lastHandledFocusRequest = 0;

type ComposerMenu = 'source' | 'parallel' | 'project' | 'model' | null;

const goalLoopLabelKey = (mode: CloudGoalLoopMode): TranslationKey => `cloudAgents.goal.mode.${mode}` as TranslationKey;

const NewAgentComposer = ({ draft, setDraft, textareaRef }: {
	draft: NewAgentDraft;
	setDraft: (patch: Partial<NewAgentDraft>) => void;
	textareaRef: React.MutableRefObject<HTMLTextAreaElement | null>;
}) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const commandService = accessor.get('ICommandService');
	const state = useCloudAgentState();
	/** GitHub: 選んだリポジトリがあっても一覧から選び直している (「変更」) */
	const [choosingRepo, setChoosingRepo] = useState(false);
	const [menu, setMenu] = useState<ComposerMenu>(null);
	/** 並列数とプロジェクトのチップも出しているか (普段は「場所」と「モデル」だけ) */
	const [moreOpen, setMoreOpen] = useState(false);
	const popoverRef = useRef<HTMLDivElement | null>(null);
	const toolbarRef = useRef<HTMLDivElement | null>(null);
	useDismiss(menu !== null, [popoverRef, toolbarRef], () => setMenu(null));

	const { prompt, count, source, repoUrl, urlBranch, title } = draft;

	// プロジェクト: 選んでいなければ使用中のプロジェクト (チャットと同じもの)。サーバーの既定に任せることもできる
	const projects = useSyncedProjects();
	const activeProjectId = useDivisionProjectConfig()?.projectId?.trim() || '';
	const getProjectLabel = useProjectLabel();

	// モデル: 覚えている選択 (無ければ使用中の Division プロジェクトの Division Project)。
	// Division Project を選んでいるあいだは、プロジェクトはそのプロジェクトに固定する (チップを 2 つで食い違わせない)
	const modelPick = resolveModelPick(state.modelPick, projects, activeProjectId);
	const divisionMode = modelPick.kind === 'divisionProject';
	const projectId = divisionMode ? modelPick.projectId : (draft.projectId === null ? activeProjectId : draft.projectId);
	const projectLabel = getProjectLabel(projectId);
	const modelReady = !divisionMode || !!projectId;

	useEffect(() => {
		if (state.focusFormRequest > lastHandledFocusRequest) {
			lastHandledFocusRequest = state.focusFormRequest;
			textareaRef.current?.focus();
		}
	}, [state.focusFormRequest, textareaRef]);

	const gh = state.github;
	// GitHub の連携状態は GitHub を選んだときに初めて取りに行く (失敗したら再試行ボタンから)
	useEffect(() => {
		if (source === 'github' && state.isLoggedIn && !gh.loaded && !gh.loading && !gh.error) void cloudAgentService.refreshGitHubStatus();
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [source, state.isLoggedIn, gh.loaded, gh.loading, gh.error]);

	// 実際に使う出どころ: フォルダが閉じられていたら空のフォルダ、サーバーに GitHub 連携が無ければ URL
	const githubUnavailable = source === 'github' && gh.loaded && !gh.configured;
	const effectiveSource: CloudSessionSource =
		source === 'workspace' && !state.workspaceName ? 'empty'
			: githubUnavailable ? 'url'
				: source;

	const sourceReady =
		effectiveSource === 'github' ? (gh.connected && state.githubPicks.length > 0)
			: effectiveSource === 'url' ? (!validateCloudRepoUrl(repoUrl) && !validateCloudRepoBranch(urlBranch))
				: true;
	const canLaunch = !!prompt.trim() && !state.creating && state.isLoggedIn && sourceReady && modelReady;

	const launch = useCallback(async () => {
		if (!canLaunch) {
			// 場所・モデルが決まっていなければ、どこが足りないか見せる
			if (prompt.trim() && !sourceReady) setMenu('source');
			else if (prompt.trim() && !modelReady) setMenu('model');
			return;
		}
		setMenu(null);
		const picks = state.githubPicks;
		const model = modelPick.kind === 'divisionProject' ? CLOUD_DIVISION_PROJECT_MODEL
			: modelPick.kind === 'model' ? modelPick.model
				: undefined;
		const created = await cloudAgentService.createSession({
			prompt,
			title: title.trim() || undefined,
			model,
			approvalMode: state.approvalModePick,
			...(projectId ? { projectId } : {}),
			source: effectiveSource,
			includeWorkspace: effectiveSource === 'workspace',
			...(effectiveSource === 'github' && picks.length ? { repos: picks.map(p => ({ fullName: p.repo.fullName, ...(p.branch ? { branch: p.branch } : {}) })) } : {}),
			...(effectiveSource === 'url' ? { repo: { url: repoUrl.trim(), ...(urlBranch.trim() ? { branch: urlBranch.trim() } : {}) } } : {}),
			count,
		});
		if (created.length) {
			setDraft({ prompt: '', title: '' });
			// 並列で起動したときは 1 本目を開く
			cloudAgentService.select(created[0].id);
		}
	}, [canLaunch, sourceReady, modelReady, cloudAgentService, prompt, title, modelPick, projectId, effectiveSource, state.githubPicks, state.approvalModePick, repoUrl, urlBranch, count, setDraft]);

	const sourceHint =
		effectiveSource === 'workspace' && state.workspaceName ? t('cloudAgents.new.includeWorkspaceHint').replace('{name}', state.workspaceName)
			: effectiveSource === 'github' ? t('cloudAgents.source.githubHint')
				: effectiveSource === 'url' ? (githubUnavailable ? '' : t('cloudAgents.source.urlHint'))
					: source === 'workspace' ? t('cloudAgents.new.noWorkspace')
						: t('cloudAgents.new.emptyFolder');

	// 作業する場所のチップ
	const picks = state.githubPicks;
	const pickLabel = picks.length > 1
		? t('cloudAgents.github.andMore').replace('{name}', picks[0].repo.name).replace('{n}', String(picks.length - 1))
		: picks[0] ? `${picks[0].repo.fullName}${picks[0].branch ? `@${picks[0].branch}` : ''}` : '';
	const sourceChip: { icon: React.ReactNode; label: string } =
		effectiveSource === 'workspace' ? { icon: <Folder size={12} />, label: state.workspaceName ?? t('cloudAgents.source.workspace') }
			: effectiveSource === 'github' ? { icon: <Github size={12} />, label: pickLabel || t('cloudAgents.source.github') }
				: effectiveSource === 'url' ? { icon: <Link size={12} />, label: repoUrl.trim() ? cloudRepoLabel(repoUrl) : t('cloudAgents.source.url') }
					: { icon: <FolderPlus size={12} />, label: t('cloudAgents.source.empty') };

	const toggleMenu = (m: Exclude<ComposerMenu, null>) => setMenu(prev => prev === m ? null : m);

	const sourceOptions: { id: CloudSessionSource; icon: React.ReactNode; label: string; disabled?: boolean }[] = [
		{ id: 'workspace', icon: <Folder size={13} />, label: state.workspaceName ? `${t('cloudAgents.source.workspace')} (${state.workspaceName})` : `${t('cloudAgents.source.workspace')} ${t('cloudAgents.source.noFolderOption')}`, disabled: !state.workspaceName },
		{ id: 'github', icon: <Github size={13} />, label: t('cloudAgents.source.github') },
		{ id: 'url', icon: <Link size={13} />, label: t('cloudAgents.source.url') },
		{ id: 'empty', icon: <FolderPlus size={13} />, label: t('cloudAgents.source.empty') },
	];

	let popover: React.ReactNode = null;
	if (menu === 'source') {
		popover = (
			<Popover ref={popoverRef} onClose={() => setMenu(null)} width='440px'>
				<PopoverTitle>{t('cloudAgents.source.label')}</PopoverTitle>
				<div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
					{sourceOptions.map(o => (
						<button
							key={o.id}
							type='button'
							className='oca-option'
							data-selected={source === o.id}
							disabled={o.disabled}
							onClick={() => { setDraft({ source: o.id }); setChoosingRepo(false); }}
						>
							<span style={{ display: 'inline-flex', color: C.fgMuted }}>{o.icon}</span>
							<span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{o.label}</span>
							{source === o.id && <CheckCircle2 size={12} style={{ flexShrink: 0 }} />}
						</button>
					))}
				</div>
				{source === 'github' && !githubUnavailable && <GitHubSourceFields choosing={choosingRepo} setChoosing={setChoosingRepo} />}
				{githubUnavailable && <div style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.4 }}>{t('cloudAgents.github.notConfigured')}</div>}
				{effectiveSource === 'url' && <UrlSourceFields url={repoUrl} setUrl={v => setDraft({ repoUrl: v })} branch={urlBranch} setBranch={v => setDraft({ urlBranch: v })} />}
				{sourceHint && <div style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.4 }}>{sourceHint}</div>}
				<div style={{ display: 'flex', justifyContent: 'flex-end' }}>
					<button type='button' onClick={() => { setMenu(null); textareaRef.current?.focus(); }} style={buttonStyle('secondary')}>{t('cloudAgents.composer.done')}</button>
				</div>
			</Popover>
		);
	} else if (menu === 'parallel') {
		popover = (
			<Popover ref={popoverRef} onClose={() => setMenu(null)} width='280px'>
				<PopoverTitle>{t('cloudAgents.new.parallel')}</PopoverTitle>
				<div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '4px' }}>
					{Array.from({ length: CLOUD_AGENTS_MAX_PARALLEL }, (_, i) => i + 1).map(n => (
						<button
							key={n}
							type='button'
							className='oca-option'
							data-selected={count === n}
							onClick={() => { setDraft({ count: n }); setMenu(null); textareaRef.current?.focus(); }}
							style={{ justifyContent: 'center', fontFamily: C.monoFont }}
						>
							×{n}
						</button>
					))}
				</div>
				<div style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.4 }}>{t('cloudAgents.new.parallelHint')}</div>
			</Popover>
		);
	} else if (menu === 'project') {
		const chooseProject = (id: string) => { setDraft({ projectId: id }); setMenu(null); textareaRef.current?.focus(); };
		popover = (
			<Popover ref={popoverRef} onClose={() => setMenu(null)} width='360px'>
				<PopoverTitle>{t('cloudAgents.project.label')}</PopoverTitle>
				<div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
					{projects.map(p => (
						<button key={p.projectId} type='button' className='oca-option' data-selected={projectId === p.projectId} onClick={() => chooseProject(p.projectId)}>
							<Layers size={13} style={{ color: C.fgMuted, flexShrink: 0 }} />
							<span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{p.name || p.projectId}</span>
							{p.projectId === activeProjectId && <span style={{ fontSize: '10px', color: C.fgMuted, flexShrink: 0 }}>{t('cloudAgents.project.active')}</span>}
							{projectId === p.projectId && <CheckCircle2 size={12} style={{ flexShrink: 0 }} />}
						</button>
					))}
					<button type='button' className='oca-option' data-selected={!projectId} onClick={() => chooseProject('')}>
						<span style={{ width: '13px', flexShrink: 0 }} />
						<span style={{ flex: 1, minWidth: 0, ...ellipsis, color: C.fgMuted }}>{t('cloudAgents.project.noneOption')}</span>
						{!projectId && <CheckCircle2 size={12} style={{ flexShrink: 0 }} />}
					</button>
				</div>
				<div style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.4 }}>{projects.length ? t('cloudAgents.project.hint') : t('cloudAgents.project.empty')}</div>
				<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
					<button type='button' className='oca-link' style={{ fontSize: '11.5px' }} onClick={() => { setMenu(null); void commandService.executeCommand(ORCHESTRA_OPEN_DIVISION_PROJECTS_ACTION_ID); }}>
						{t('cloudAgents.project.manage')}
					</button>
					<button type='button' onClick={() => { setMenu(null); textareaRef.current?.focus(); }} style={buttonStyle('secondary')}>{t('cloudAgents.composer.done')}</button>
				</div>
			</Popover>
		);
	} else if (menu === 'model') {
		popover = (
			<ModelPickerPopover
				ref={popoverRef}
				pick={modelPick}
				onPick={p => { cloudAgentService.setModelPick(p); setMenu(null); textareaRef.current?.focus(); }}
				projects={projects}
				activeProjectId={activeProjectId}
				title={title}
				setTitle={v => setDraft({ title: v })}
				onClose={() => { setMenu(null); textareaRef.current?.focus(); }}
			/>
		);
	}

	// モデルのチップ
	const modelChip: { label: string; mono: boolean; title: string } =
		modelPick.kind === 'divisionProject'
			? { label: projectLabel ? `Division Project · ${projectLabel}` : 'Division Project', mono: false, title: t('cloudAgents.model.divisionProjectHint') }
			: modelPick.kind === 'model'
				? { label: splitDivisionModelName(modelPick.model).modelId, mono: true, title: modelPick.model }
				: { label: t('cloudAgents.composer.modelDefault'), mono: false, title: t('cloudAgents.model.default') };

	const needsRepo = effectiveSource === 'github' && gh.connected && !state.githubPicks.length;
	const sourceWarn = !sourceReady && (effectiveSource === 'github' || (effectiveSource === 'url' && !!repoUrl.trim()));

	const launchLabel = state.creating ? t('cloudAgents.new.launching') : count > 1 ? t('cloudAgents.new.launchN').replace('{count}', String(count)) : t('cloudAgents.new.launch');

	return (
		<ComposerBox
			value={prompt}
			onChange={v => setDraft({ prompt: v })}
			onSubmit={() => { void launch(); }}
			placeholder={t('workspace.prompt')}
			textareaRef={textareaRef}
			minHeight={COMPOSER_MIN_HEIGHT_NEW}
			popover={popover}
			toolbar={
				<div ref={toolbarRef} style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', minWidth: 0, maxWidth: '100%' }}>
					{/* 実行環境のスイッチは、ローカルの入力欄と同じく下段の先頭 */}
					<EnvSwitch />
					<button type='button' className='oca-chip' data-active={menu === 'source'} data-warn={sourceWarn} title={`${t('cloudAgents.source.label')}: ${sourceChip.label}`} onClick={() => toggleMenu('source')}>
						{sourceChip.icon}
						<span style={ellipsis}>{sourceChip.label}</span>
						<ChevronDown size={11} style={{ flexShrink: 0, opacity: 0.7 }} />
					</button>
					{(moreOpen || count > 1) && (
						<button type='button' className='oca-chip' data-active={menu === 'parallel'} title={t('cloudAgents.new.parallelHint')} onClick={() => toggleMenu('parallel')}>
							<span style={{ fontFamily: C.monoFont }}>×{count}</span>
							<ChevronDown size={11} style={{ flexShrink: 0, opacity: 0.7 }} />
						</button>
					)}
					<button type='button' className='oca-chip' data-active={menu === 'model'} data-warn={!modelReady} title={`${t('cloudAgents.model.label')}: ${modelChip.title}`} onClick={() => toggleMenu('model')}>
						<ModelIcon division={divisionMode} />
						<span style={{ ...ellipsis, fontFamily: modelChip.mono ? C.monoFont : 'inherit' }}>{modelChip.label}</span>
						<ChevronDown size={11} style={{ flexShrink: 0, opacity: 0.7 }} />
					</button>
					{/* Division Project のときはプロジェクトもモデルで選んだものに決まるので出さない */}
					{(moreOpen || draft.projectId !== null) && !divisionMode && (
						<button
							type='button'
							className='oca-chip'
							data-active={menu === 'project'}
							disabled={divisionMode}
							title={divisionMode ? t('cloudAgents.project.lockedByModel') : `${t('cloudAgents.project.label')}: ${projectLabel ?? t('cloudAgents.project.none')}`}
							onClick={() => toggleMenu('project')}
						>
							<Layers size={12} />
							<span style={ellipsis}>{projectLabel ?? t('cloudAgents.project.none')}</span>
							{divisionMode ? <Lock size={10} style={{ flexShrink: 0, opacity: 0.7 }} /> : <ChevronDown size={11} style={{ flexShrink: 0, opacity: 0.7 }} />}
						</button>
					)}
					{/* 承認モードは Division Project のときだけ (coder 以外のロールの .division ファイルを承認する)。文書を確かめるタイミングなので常に見せる */}
					{divisionMode && (
						<button
							type='button'
							className='oca-chip'
							data-active={state.approvalModePick}
							aria-pressed={state.approvalModePick}
							title={t('cloudAgents.approval.toggleHint')}
							onClick={() => { cloudAgentService.setApprovalModePick(!state.approvalModePick); textareaRef.current?.focus(); }}
						>
							<ClipboardCheck size={12} />
							<span style={ellipsis}>{t('cloudAgents.approval.chip')} · {t(state.approvalModePick ? 'cloudAgents.approval.on' : 'cloudAgents.approval.off')}</span>
						</button>
					)}
					<ComposerOptionsButton open={moreOpen} onToggle={() => { setMoreOpen(v => !v); setMenu(null); }} />
				</div>
			}
			actions={
				<>
					<ComposerVoiceButton ownerKey='new-agent' onTranscript={text => appendVoiceToComposer(textareaRef, prompt, v => setDraft({ prompt: v }), text)} />
					<SendButton
						disabled={!canLaunch}
						busy={state.creating}
						// クレジットを使うことは、押す前に分かるようボタンのツールチップに出す (箱の下に常に出しておくほどのことではない)
						title={`${launchLabel}\n${t('cloudAgents.billing')}`}
						onClick={() => { void launch(); }}
					/>
				</>
			}
			hint={state.creatingProgress
				? <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}><Spinner size={10} /> {state.creatingProgress}</span>
				: needsRepo ? <span style={{ color: C.warning }}>{t('cloudAgents.github.pickRepo')}</span>
					: !modelReady ? <span style={{ color: C.warning }}>{t('cloudAgents.model.needsProject')}</span>
						: null}
		/>
	);
};


// ---------------------------------------------------------------------------
// Decision Inbox: 人間の判断が要るものだけを、セッションを横断して 1 か所に
// ---------------------------------------------------------------------------
//
// 承認待ち・変更の確認待ち (PR 前)・失敗したセッションと、監視中のリポジトリで検出された CI 失敗・修正依頼。
// カードは「何が起きたか / 根拠 / まだ不確かなこと / 推奨」と、その場で取れる操作だけを出す。
// 「AI に調査・修正させる」はサーバーが用意した調査用の指示でエージェントを起動する (PR は人がセッションから作る)。

const INBOX_COLLAPSED = 4;

const decisionTone = (d: CloudDecision): string =>
	d.status === 'in_progress' ? C.accent : d.priority === 'high' ? C.error : d.priority === 'medium' ? C.warning : C.fgMuted;

const DecisionCard = ({ decision, busy, onOption }: { decision: CloudDecision; busy: boolean; onOption: (o: CloudDecisionOption) => void }) => {
	const { t } = useTranslation();
	const tone = decisionTone(decision);
	const working = decision.status === 'in_progress';
	const primary = primaryDecisionOption(decision);
	const secondary = working ? [] : decision.options.filter(o => o.id !== primary?.id);
	const btn: React.CSSProperties = { padding: '4px 10px', borderRadius: '6px', fontSize: '12px', fontFamily: 'inherit', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 };
	return (
		// 重要度は左端の太い線ではなく、種類のラベルの前の点と文字色で示す (カードが並んでも騒がしくならないように)
		<div style={{ textAlign: 'left', border: `1px solid ${C.border}`, borderRadius: '12px', padding: '12px 14px', background: C.bgWidget, display: 'flex', flexDirection: 'column', gap: '6px', boxShadow: '0 1px 2px rgba(0, 0, 0, 0.06)' }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', fontWeight: 600, color: tone }}>
				{working ? <Spinner size={10} color={tone} /> : <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: tone, flexShrink: 0 }} />}
				<span>{working ? t('cloudAgents.inbox.working') : t(`cloudAgents.inbox.kind.${decision.kind}` as TranslationKey)}</span>
			</div>
			<div style={{ fontSize: '13px', lineHeight: 1.45, fontWeight: 600, color: C.fg, ...ellipsis }} title={decision.title}>{decision.title}</div>
			{decision.summary ? <div style={{ fontSize: '12px', lineHeight: 1.6, color: C.fgMuted }}>{decision.summary}</div> : null}
			{decision.evidence.length ? (
				<div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', fontSize: '11.5px' }}>
					{decision.evidence.slice(0, 4).map((e, i) => e.url ? (
						<a key={i} href='#' onClick={ev => { ev.preventDefault(); onOption({ id: 'open_url', label: e.label, url: e.url }); }} style={{ color: C.link, display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
							<ExternalLink size={11} />{e.label}{e.detail ? `: ${e.detail}` : ''}
						</a>
					) : (
						<span key={i} style={{ color: C.fgMuted }}>{e.label}{e.detail ? `: ${e.detail}` : ''}</span>
					))}
				</div>
			) : null}
			{decision.risks.map(r => (
				<div key={r} style={{ display: 'flex', gap: '5px', alignItems: 'flex-start', fontSize: '11.5px', color: C.warning }}>
					<AlertTriangle size={12} style={{ flexShrink: 0, marginTop: '2px' }} />{r}
				</div>
			))}
			{!working && decision.recommendation ? (
				<div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', fontSize: '12px', lineHeight: 1.5, color: C.fg }}>
					<Sparkles size={12} style={{ flexShrink: 0, marginTop: '3px', color: C.accent }} />
					<span><span style={{ color: C.fgMuted }}>{t('cloudAgents.inbox.recommendation')}</span> {decision.recommendation}</span>
				</div>
			) : null}
			{primary || secondary.length ? (
				<div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px' }}>
					{primary ? (
						<button type='button' disabled={busy} onClick={() => onOption(primary)} style={{ ...btn, background: C.buttonBg, color: C.buttonFg, border: '1px solid transparent', display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
							{busy ? <Spinner size={11} /> : null}{primary.label}
						</button>
					) : null}
					{secondary.map(o => (
						<button key={`${o.id}-${o.label}`} type='button' disabled={busy} onClick={() => onOption(o)} style={{ ...btn, background: C.button2Bg, color: C.button2Fg, border: `1px solid ${C.borderInput}` }}>
							{o.label}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
};

/** 判断が必要な項目のカード一覧。項目が無いとき・サーバーが未対応のときは何も描かない */
const DecisionInboxSection = () => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	const [expanded, setExpanded] = useState(false);
	const { items, headline, busyId, unsupported } = state.decisions;
	if (unsupported || items.length === 0) return null;
	const visible = expanded ? items : items.slice(0, INBOX_COLLAPSED);
	const onOption = (d: CloudDecision, o: CloudDecisionOption) => {
		switch (o.id) {
			case 'open_url': if (o.url) void cloudAgentService.openPullRequest(o.url); return;
			case 'open_session':
			case 'create_pr': if (d.sessionId) cloudAgentService.select(d.sessionId); return;
			case 'dismiss': void cloudAgentService.dismissDecision(d.id); return;
			case 'investigate': void cloudAgentService.investigateDecision(d.id); return;
		}
	};
	return (
		<div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: '8px', margin: '10px 0 6px' }}>
			{/* 見出しと 1 行のまとめは同じ行に (まとめは件数の言い直しのことが多いので、弱い色で添えるだけ) */}
			<div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, padding: '0 2px' }}>
				<Inbox size={13} style={{ flexShrink: 0, color: C.fgMuted }} />
				<span style={{ fontSize: '12px', fontWeight: 600, color: C.fg, flexShrink: 0 }}>{t('cloudAgents.inbox.title')}</span>
				<span style={{ fontSize: '10.5px', fontWeight: 600, padding: '0 6px', borderRadius: '8px', background: tint(C.error, 18), color: C.error, flexShrink: 0 }}>{items.filter(d => d.status === 'open').length}</span>
				{headline ? <span title={headline} style={{ flex: 1, minWidth: 0, fontSize: '11.5px', color: C.fgMuted, textAlign: 'right', ...ellipsis }}>{headline}</span> : null}
			</div>
			{visible.map(d => <DecisionCard key={d.id} decision={d} busy={busyId === d.id} onOption={o => onOption(d, o)} />)}
			{items.length > INBOX_COLLAPSED ? (
				<button type='button' onClick={() => setExpanded(v => !v)} style={{ alignSelf: 'flex-start', border: 'none', background: 'transparent', color: C.link, cursor: 'pointer', fontSize: '12px', padding: 0, fontFamily: 'inherit' }}>
					{expanded ? t('cloudAgents.inbox.less') : t('cloudAgents.inbox.more').replace('{count}', String(items.length - INBOX_COLLAPSED))}
				</button>
			) : null}
		</div>
	);
};


// ---------------------------------------------------------------------------
// 中央: 新しいスレッド (クラウド)
// ---------------------------------------------------------------------------

/**
 * 会話のヘッダーが無い画面の上に、一覧を開くボタンと「新しいスレッド」を置く。
 * 高さと余白は会話のヘッダーと同じにして、実行環境を切り替えても下のものが動かないようにする。
 */
const ListToggleBar = ({ children }: { children: React.ReactNode }) => (
	<div style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '0 10px 0 8px', height: `${HEADER_HEIGHT}px`, flexShrink: 0 }}>
		{children}
	</div>
);

/** 新しいスレッドの画面で、入力欄の下に並べる依頼の例 (ローカルの画面の例と同じ形の行) */
const CLOUD_EXAMPLES: PromptExample[] = [
	{ icon: <ListChecks size={13} />, label: 'cloudAgents.hero.example1.label', prompt: 'cloudAgents.hero.example1.prompt' },
	{ icon: <BookOpen size={13} />, label: 'cloudAgents.hero.example2.label', prompt: 'cloudAgents.hero.example2.prompt' },
	{ icon: <FilePen size={13} />, label: 'cloudAgents.hero.example3.label', prompt: 'cloudAgents.hero.example3.prompt' },
];

/**
 * クラウドの「新しいスレッド」の画面。枠・見出し・入力欄の位置はローカル (SidebarChat) と同じ (shared.tsx)。
 * 場所を取るもの (判断が必要な項目・例) は入力欄より下に置くので、量が違っても入力欄は動かない。
 */
const NewAgentView = ({ leftSlot, draft, setDraft }: {
	leftSlot?: React.ReactNode;
	draft: NewAgentDraft;
	setDraft: (patch: Partial<NewAgentDraft>) => void;
}) => {
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	return (
		<div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
			<ListToggleBar>{leftSlot}</ListToggleBar>
			<div style={newThreadPageStyle}>
				<div style={newThreadColumnStyle}>
					<NewThreadHero />
					<NewAgentComposer draft={draft} setDraft={setDraft} textareaRef={textareaRef} />
					<div style={{ display: 'flex', flexDirection: 'column', gap: '12px', paddingTop: '12px' }}>
						<DecisionInboxSection />
						{!draft.prompt && (
							<PromptExamples examples={CLOUD_EXAMPLES} onPick={prompt => { setDraft({ prompt }); textareaRef.current?.focus(); }} />
						)}
					</div>
				</div>
			</div>
		</div>
	);
};


// ---------------------------------------------------------------------------
// 左: スレッドの一覧 (クラウドとローカルを 1 つの一覧に混ぜる)
// ---------------------------------------------------------------------------

type SectionId = 'running' | 'done' | 'stopped';
const SECTIONS: { id: SectionId; label: TranslationKey }[] = [
	{ id: 'running', label: 'cloudAgents.section.running' },
	{ id: 'done', label: 'cloudAgents.section.done' },
	{ id: 'stopped', label: 'cloudAgents.section.stopped' },
];

/** 行の先頭の印。クラウドとローカルで同じ 4 つにそろえる (ローカルのスレッドの状態と同じ) */
type ThreadMark = LocalThreadRow['status'];

// 承認待ちは手を動かす必要があるので、実行中と一緒に上に出す
const cloudSectionOf = (s: CloudSessionStatus): SectionId => isCloudSessionActive(s) || s === 'awaiting_approval' ? 'running' : s === 'idle' ? 'done' : 'stopped';
const localSectionOf = (s: ThreadMark): SectionId => s === 'running' || s === 'awaiting' ? 'running' : s === 'error' ? 'stopped' : 'done';
const cloudMarkOf = (s: CloudSessionStatus): ThreadMark => isCloudSessionActive(s) ? 'running' : s === 'awaiting_approval' ? 'awaiting' : s === 'failed' ? 'error' : 'idle';

const LOCAL_MARK_KEY: Record<ThreadMark, TranslationKey> = {
	running: 'workspace.status.running',
	awaiting: 'workspace.status.awaiting',
	error: 'workspace.status.error',
	idle: 'workspace.status.done',
};

const ThreadStatusMark = ({ mark, title }: { mark: Exclude<ThreadMark, 'idle'>; title: string }) => (
	<span title={title} style={{ width: '12px', height: '12px', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
		{mark === 'running'
			? <Spinner size={11} color={C.accent} />
			: <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: mark === 'awaiting' ? C.warning : C.error }} />}
	</span>
);

/** クラウドの行の変更量 (+N −M)。変更の一覧を読み込んであるときだけ出す */
const ChangesChip = ({ changes }: { changes: CloudChange[] }) => {
	const { t } = useTranslation();
	const { additions, deletions } = sumChanges(changes);
	return (
		<span title={t('cloudAgents.filesChanged').replace('{count}', String(changes.length))} style={{ display: 'inline-flex', gap: '4px', fontFamily: C.monoFont, fontSize: '10.5px', flexShrink: 0, whiteSpace: 'nowrap' }}>
			<span style={{ color: C.added }}>+{additions}</span>
			<span style={{ color: C.deleted }}>−{deletions}</span>
		</span>
	);
};

/**
 * 一覧の列の、押せる 1 行 (「新しいスレッド」・スレッド・「あと N 件」)。
 * 背景は oca-row の :hover と data-selected に任せる (inline で付けると CSS より強く、ホバーしても色が変わらなくなる)。
 */
/**
 * サイドバーの「機能」: Division プロジェクト・カンバン・ソーシャルなどを、設定画面を通らずに開く。
 * page はエージェントの画面の上に、その機能のページだけを出す。command はそのコマンドを実行する (ボードなど)。
 */
type FeatureItem = { key: TranslationKey; icon: React.ReactNode } & ({ page: VoidSettingsTab } | { command: string });
const FEATURE_ITEMS: FeatureItem[] = [
	{ key: 'workspace.feature.division', icon: <Layers size={14} />, page: 'division' },
	{ key: 'workspace.feature.kanban', icon: <ListChecks size={14} />, command: VOID_OPEN_KANBAN_COMMAND_ID },
	{ key: 'workspace.feature.social', icon: <Users size={14} />, page: 'social' },
	{ key: 'workspace.feature.skills', icon: <Sparkles size={14} />, page: 'skills' },
	{ key: 'workspace.feature.mcp', icon: <Plug size={14} />, page: 'mcp' },
	{ key: 'workspace.feature.obsidian', icon: <BookOpen size={14} />, page: 'obsidian' },
	{ key: 'workspace.feature.roleOutput', icon: <FileText size={14} />, command: VOID_OPEN_ROLE_OUTPUT_COMMAND_ID },
	{ key: 'workspace.feature.cost', icon: <Coins size={14} />, page: 'cost' },
	{ key: 'workspace.feature.kanbanSettings', icon: <Wrench size={14} />, page: 'kanban' },
];
const FEATURES_COLLAPSED_KEY = 'orchestra.sidebar.featuresCollapsed';

const FeatureNav = () => {
	const { t } = useTranslation();
	const commandService = useAccessor().get('ICommandService');
	const { settingsVisible, settingsPage } = useAgentWorkspaceState();
	const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem(FEATURES_COLLAPSED_KEY) === '1'; } catch { return false; } });
	const toggle = () => setCollapsed(v => {
		try { localStorage.setItem(FEATURES_COLLAPSED_KEY, v ? '0' : '1'); } catch { /* 保存できなくても開閉はできる */ }
		return !v;
	});
	return (
		<div style={{ borderTop: `1px solid ${C.border}`, flexShrink: 0, padding: '2px 0 4px', maxHeight: '45%', overflowY: 'auto' }}>
			<button
				type='button'
				aria-expanded={!collapsed}
				onClick={toggle}
				style={{
					display: 'flex', alignItems: 'center', gap: '4px', width: '100%', boxSizing: 'border-box',
					padding: '6px 14px 4px', border: 'none', background: 'transparent', cursor: 'pointer', fontFamily: 'inherit',
					fontSize: '11px', fontWeight: 600, color: C.fgMuted, textAlign: 'left',
				}}
			>
				{collapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
				<span>{t('workspace.features')}</span>
			</button>
			{!collapsed && FEATURE_ITEMS.map(item => {
				const selected = 'page' in item && settingsVisible && settingsPage === item.page;
				return (
					<SidebarRow
						key={item.key}
						selected={selected}
						onClick={() => {
							if ('page' in item) void commandService.executeCommand(ORCHESTRA_OPEN_FEATURE_PAGE_COMMAND_ID, { tab: item.page });
							else void commandService.executeCommand(item.command);
						}}
					>
						<span style={{ display: 'inline-flex', flexShrink: 0, color: C.fgMuted }}>{item.icon}</span>
						<span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{t(item.key)}</span>
					</SidebarRow>
				);
			})}
		</div>
	);
};

const SidebarRow = ({ selected, title, onClick, children, style }: {
	selected?: boolean;
	title?: string;
	onClick: () => void;
	children: React.ReactNode;
	style?: React.CSSProperties;
}) => (
	<div
		role='button'
		tabIndex={0}
		className='oca-row'
		data-selected={selected}
		aria-current={selected ? true : undefined}
		title={title}
		onClick={onClick}
		onKeyDown={e => {
			// 行の中のボタン (止める・削除) で押した Enter は、そのボタンのもの
			if (e.target !== e.currentTarget) return;
			if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onClick(); }
		}}
		style={{ display: 'flex', alignItems: 'center', gap: '8px', height: '30px', boxSizing: 'border-box', padding: '0 8px 0 10px', margin: '0 6px', borderRadius: '6px', minWidth: 0, fontSize: '12.5px', color: C.fg, ...style }}
	>
		{children}
	</div>
);

/**
 * スレッドの見出しの横に実行環境を置き、実行中・承認待ち・エラーでは状態に置き換える。
 * 作業場所・変更量や、状態表示で隠れた実行環境だけを 2 行目に置く。
 * ホバーしている間は、時刻の場所に操作 (止める・アーカイブ / 削除) を出す。
 * 一覧はクラウドの状態が変わるたびに描き直されるので、行は memo にする
 * (受け取るのは、行が変わらなければ同じままの値だけ: 文字列・変更の配列・作り直さない関数)。
 */
const ThreadRow = React.memo(({ kind, id, title, tooltip, meta, mark, markTitle, selected, time, changes, onSelect, onStop, onRemove }: {
	kind: AgentEnv;
	id: string;
	title: string;
	tooltip: string;
	/** 2 行目に出す、作業している場所 (リポジトリ・フォルダ) */
	meta: string;
	mark: ThreadMark;
	markTitle: string;
	selected: boolean;
	time: string;
	/** クラウドの変更の一覧 (読み込んであるときだけ) */
	changes: CloudChange[] | undefined;
	onSelect: (kind: AgentEnv, id: string) => void;
	onStop: (kind: AgentEnv, id: string) => void;
	onRemove: (kind: AgentEnv, id: string, title: string) => void;
}) => {
	const { t } = useTranslation();
	const removeLabel = t(kind === 'cloud' ? 'cloudAgents.detail.archive' : 'workspace.deleteThread');
	const environment = t(kind === 'cloud' ? 'workspace.env.cloud' : 'workspace.env.local');
	return (
		<SidebarRow selected={selected} title={tooltip} onClick={() => onSelect(kind, id)} style={{ height: 'auto', alignItems: 'flex-start', padding: '7px 8px 7px 10px', marginBottom: '1px' }}>
			<span role='img' aria-label={[environment, markTitle].join(' · ')} title={environment} style={{ display: 'inline-flex', height: '18px', alignItems: 'center', flexShrink: 0, color: C.fgMuted }}>
				{mark === 'idle' ? <EnvIcon env={kind} size={13} /> : <ThreadStatusMark mark={mark} title={markTitle} />}
			</span>
			<span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '1px' }}>
				<span style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, height: '18px' }}>
					<span style={{ flex: 1, minWidth: 0, lineHeight: '18px', fontWeight: selected ? 600 : 500, color: selected || mark === 'running' ? C.fg : tint(C.fg, 88), ...ellipsis }}>{title}</span>
					<span className='oca-row-hide-on-hover' style={{ fontSize: '10.5px', color: C.fgFaint, flexShrink: 0, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{time}</span>
					<span className='oca-row-actions' style={{ alignItems: 'center', gap: '1px', flexShrink: 0, margin: '-1px -4px -1px 0' }}>
						{mark === 'running' && (
							<button type='button' className='oca-iconbtn' title={t('workspace.stop')} aria-label={t('workspace.stop')} onClick={e => { e.stopPropagation(); onStop(kind, id); }} style={{ width: '20px', height: '20px' }}>
								<Square size={11} />
							</button>
						)}
						<button type='button' className='oca-iconbtn' title={removeLabel} aria-label={removeLabel} onClick={e => { e.stopPropagation(); onRemove(kind, id, title); }} style={{ width: '20px', height: '20px' }}>
							{kind === 'cloud' ? <Archive size={11} /> : <Trash2 size={11} />}
						</button>
					</span>
				</span>
				{(kind === 'cloud' || mark !== 'idle') && (
					<span style={{ display: 'flex', alignItems: 'center', gap: '5px', minWidth: 0, fontSize: '11px', lineHeight: '15px', color: C.fgFaint }}>
						{mark !== 'idle' && <EnvIcon env={kind} size={11} />}
						<span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{meta}</span>
						{changes && changes.length > 0 ? <ChangesChip changes={changes} /> : null}
					</span>
				)}
			</span>
		</SidebarRow>
	);
});
ThreadRow.displayName = 'ThreadRow';

type ThreadItem =
	| { kind: 'cloud'; id: string; time: number; session: CloudSession }
	| { kind: 'local'; id: string; time: number; row: LocalThreadRow };

const timeOf = (iso: string | null | undefined): number => {
	const ms = iso ? Date.parse(iso) : NaN;
	return Number.isFinite(ms) ? ms : 0;
};

/** これ以上スレッドがあるときだけ、一覧の上に検索欄を出す */
const SEARCH_MIN_THREADS = 8;
/** 「完了」は増え続けるので、最初はここまで出す (残りは「あと N 件を表示」で) */
const DONE_PAGE_SIZE = 30;
/** 行のツールチップに出す指示の長さ */
const TOOLTIP_PROMPT_CHARS = 300;

const ThreadSidebar = ({ width, toggle, onNew, onSelectCloud, onSelectLocal, onOpenInbox, style }: {
	toggle: React.ReactNode;
	width: number | string;
	onNew: () => void;
	onSelectCloud: (id: string) => void;
	onSelectLocal: (id: string) => void;
	/** 判断が必要な項目 (クラウドの「新しいスレッド」の画面にある) を開く */
	onOpenInbox: () => void;
	style?: React.CSSProperties;
}) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const chatThreadService = accessor.get('IChatThreadService');
	const commandService = accessor.get('ICommandService');
	const dialogService = accessor.get('IDialogService');
	const state = useCloudAgentState();
	const settings = useSettingsState();
	const env = useAgentEnv();
	const localRows = useLocalThreadRows();
	const currentLocal = useCurrentLocalThread();
	// 行ごとにタイマーを持たせないよう、「◯分前」はここで 1 つだけ
	const relTime = useRelativeTime();
	const projectLabel = useProjectLabel();
	const [query, setQuery] = useState('');
	const [collapsed, setCollapsed] = useState<Record<SectionId, boolean>>({ running: false, done: false, stopped: false });
	const [showAllDone, setShowAllDone] = useState(false);

	const untitled = t('workspace.untitled');
	const q = query.trim().toLowerCase();

	// クラウドとローカルを混ぜて、新しい順に 3 つの区分へ分ける
	const sections = useMemo(() => {
		const items: ThreadItem[] = [];
		for (const s of state.sessions) {
			if (q && ![sessionTitle(s), s.prompt, sessionRepoLabel(s) ?? '', s.workspaceName ?? '', projectLabel(s.projectId) ?? ''].some(v => v.toLowerCase().includes(q))) continue;
			items.push({ kind: 'cloud', id: s.id, time: timeOf(s.updatedAt || s.createdAt), session: s });
		}
		for (const r of localRows) {
			if (q && !(r.title || untitled).toLowerCase().includes(q)) continue;
			items.push({ kind: 'local', id: r.id, time: timeOf(r.updatedAt), row: r });
		}
		items.sort((a, b) => b.time - a.time);
		const bySection: Record<SectionId, ThreadItem[]> = { running: [], done: [], stopped: [] };
		for (const it of items) bySection[it.kind === 'cloud' ? cloudSectionOf(it.session.status) : localSectionOf(it.row.status)].push(it);
		return SECTIONS.map(sec => ({ ...sec, items: bySection[sec.id] })).filter(sec => sec.items.length > 0);
	}, [state.sessions, localRows, q, projectLabel, untitled]);

	const totalThreads = state.sessions.length + localRows.length;
	const runningCloud = state.sessions.filter(s => isCloudSessionActive(s.status)).length;
	const running = runningCloud + localRows.filter(r => r.status === 'running').length;
	// クラウドの料金の合計。サーバーが料金を付けていなければ出さない
	const totalCost = sumCloudCostUsd(state.sessions);
	const loggedIn = settings.globalSettings.isLoggedIn;
	const email = loggedIn ? settings.globalSettings.divisionUserEmail : '';
	// 「新しいスレッド」の画面が手前にあるか (実行環境ごとに、選んでいるスレッドが無いとき)
	const newSelected = env === 'cloud' ? state.selectedId === null : !currentLocal.hasMessages;
	const selectedKey = newSelected ? null : env === 'cloud' ? `cloud:${state.selectedId}` : `local:${currentLocal.id}`;
	// 検索欄はスレッドが多いときだけ出す (少ないうちは一覧を見れば足りる)
	const showSearch = totalThreads >= SEARCH_MIN_THREADS || !!query;
	// 判断が必要な項目 (押すとクラウドの「新しいスレッド」の画面で一覧を見られる)
	const inboxOpen = state.decisions.unsupported ? 0 : state.decisions.items.filter(d => d.status === 'open').length;

	const selectThread = useCallback((kind: AgentEnv, id: string) => {
		if (kind === 'cloud') onSelectCloud(id); else onSelectLocal(id);
	}, [onSelectCloud, onSelectLocal]);

	const stopThread = useCallback((kind: AgentEnv, id: string) => {
		if (kind === 'cloud') void cloudAgentService.stop(id); else void chatThreadService.abortRunning(id);
	}, [cloudAgentService, chatThreadService]);

	const removeThread = useCallback(async (kind: AgentEnv, id: string, title: string) => {
		// クラウドのアーカイブは、サービスが確認してから行う
		if (kind === 'cloud') { void cloudAgentService.archive(id); return; }
		// window.confirm はメインウィンドウに出てしまうので IDialogService を使う (ヘッダーの削除と同じ文面)
		const { confirmed } = await dialogService.confirm({
			type: 'warning',
			// 見出しに $& などが入っていても置き換えの記号として読まれないよう、関数で渡す
			message: t('workspace.deleteThread.confirm').replace('{title}', () => title),
			detail: t('workspace.deleteThread.detail'),
			primaryButton: t('workspace.deleteThread.confirmButton'),
			cancelButton: t('workspace.deleteThread.cancel'),
		});
		if (confirmed) chatThreadService.deleteThread(id);
	}, [cloudAgentService, chatThreadService, dialogService, t]);

	const stopAll = () => {
		// クラウドとローカルは止め方が別 (ローカルはワークベンチのコマンドが、動いているスレッドをすべて止める)
		if (runningCloud > 0) void cloudAgentService.stopAll();
		if (running > runningCloud) void commandService.executeCommand(ORCHESTRA_AGENT_STOP_ACTION_ID);
	};

	const renderItem = (it: ThreadItem) => {
		if (it.kind === 'local') {
			const title = it.row.title || untitled;
			return (
				<ThreadRow
					key={`local:${it.id}`}
					kind='local'
					id={it.id}
					title={title}
					tooltip={title}
					meta={t('workspace.env.local')}
					mark={it.row.status}
					markTitle={t(LOCAL_MARK_KEY[it.row.status])}
					selected={selectedKey === `local:${it.id}`}
					time={relTime(it.row.updatedAt)}
					changes={undefined}
					onSelect={selectThread}
					onStop={stopThread}
					onRemove={removeThread}
				/>
			);
		}
		const s = it.session;
		const title = sessionTitle(s);
		const project = projectLabel(s.projectId);
		// 作業している場所は 2 行目に出す。プロジェクト・料金は行に並べず、ツールチップで見られるようにする
		const tooltip = [
			s.prompt.length > TOOLTIP_PROMPT_CHARS ? `${s.prompt.slice(0, TOOLTIP_PROMPT_CHARS)}…` : s.prompt,
			sessionRepoLabel(s) ?? s.workspaceName ?? t('cloudAgents.source.empty'),
			project ? `${t('cloudAgents.project.label')}: ${project}` : '',
			typeof s.costUsd === 'number' ? `${t('cloudAgents.cost.label')}: ${formatCloudCostUsd(s.costUsd)}` : '',
		].filter(Boolean).join('\n');
		return (
			<ThreadRow
				key={`cloud:${it.id}`}
				kind='cloud'
				id={it.id}
				title={title}
				tooltip={tooltip}
				meta={sessionRepoLabel(s) ?? s.workspaceName ?? t('cloudAgents.source.empty')}
				mark={cloudMarkOf(s.status)}
				markTitle={t(statusKey(s.status))}
				selected={selectedKey === `cloud:${it.id}`}
				time={relTime(s.updatedAt || s.createdAt)}
				changes={state.changesById[it.id]?.changes}
				onSelect={selectThread}
				onStop={stopThread}
				onRemove={removeThread}
			/>
		);
	};

	return (
		<div style={{ width, flexShrink: 0, display: 'flex', flexDirection: 'column', borderRight: `1px solid ${C.border}`, background: C.bgSide, minHeight: 0, ...style }}>
			{/* 上の余白 7px + 行 30px + 7px で、「新しいスレッド」が中央のヘッダー (44px) と同じ高さに並ぶ */}
			<div style={{ padding: '7px 0', display: 'flex', flexDirection: 'column', gap: '2px', flexShrink: 0 }}>
				<div style={{ display: 'flex', alignItems: 'center', paddingLeft: '8px' }}>
					{toggle}
					<SidebarRow selected={newSelected} onClick={onNew} style={{ flex: 1 }}>
						<Plus size={15} style={{ flexShrink: 0 }} />
						<span style={{ flex: 1, minWidth: 0, fontWeight: 500, ...ellipsis }}>{t('workspace.newThread')}</span>
						<span style={{ fontSize: '11px', color: C.fgMuted, flexShrink: 0 }}>{isMac ? '⌘N' : 'Ctrl+N'}</span>
					</SidebarRow>
				</div>
				{inboxOpen > 0 ? (
					<SidebarRow title={state.decisions.headline || undefined} onClick={onOpenInbox}>
						<Inbox size={14} style={{ flexShrink: 0, color: C.error }} />
						<span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{t('cloudAgents.inbox.open')}</span>
						<span style={{ fontSize: '10.5px', fontWeight: 600, padding: '0 6px', borderRadius: '8px', background: tint(C.error, 18), color: C.error, flexShrink: 0 }}>{inboxOpen}</span>
					</SidebarRow>
				) : null}
				{showSearch ? (
					<div style={{ position: 'relative', margin: '5px 10px 0' }}>
						<Search size={12} style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)', color: C.fgMuted, pointerEvents: 'none' }} />
						<input
							className='oca-input'
							value={query}
							onChange={e => setQuery(e.target.value)}
							onKeyDown={e => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); } }}
							placeholder={t('workspace.search')}
							aria-label={t('workspace.search')}
							spellCheck={false}
							style={{ ...inputStyle, paddingLeft: '26px', borderRadius: '6px', background: 'transparent', borderColor: C.border }}
						/>
					</div>
				) : null}
			</div>
			<div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: '8px' }}>
				{totalThreads === 0 ? (
					<div style={{ padding: '10px 16px', fontSize: '12px', color: C.fgMuted, display: 'flex', alignItems: 'center', gap: '6px' }}>
						{state.loading ? <><Spinner size={11} /> {t('cloudAgents.list.loading')}</> : t('workspace.empty')}
					</div>
				) : sections.length === 0 ? (
					<div style={{ padding: '10px 16px', fontSize: '12px', color: C.fgMuted }}>{t('workspace.noMatch').replace('{q}', () => query.trim())}</div>
				) : sections.map(sec => {
					// 「完了」だけは最初の DONE_PAGE_SIZE 件まで (検索中は全部)。手前のスレッドがその先にあれば、そこまでは出す
					let visible = sec.items;
					if (sec.id === 'done' && !showAllDone && !q && sec.items.length > DONE_PAGE_SIZE) {
						const selectedIndex = selectedKey === null ? -1 : sec.items.findIndex(it => `${it.kind}:${it.id}` === selectedKey);
						visible = sec.items.slice(0, Math.max(DONE_PAGE_SIZE, selectedIndex + 1));
					}
					const hidden = sec.items.length - visible.length;
					return (
						<div key={sec.id} style={{ marginBottom: '4px' }}>
							<button
								type='button'
								aria-expanded={!collapsed[sec.id]}
								onClick={() => setCollapsed(prev => ({ ...prev, [sec.id]: !prev[sec.id] }))}
								style={{
									display: 'flex', alignItems: 'center', gap: '4px', width: '100%', boxSizing: 'border-box',
									padding: '6px 14px 4px', border: 'none', background: 'transparent', cursor: 'pointer', fontFamily: 'inherit',
									fontSize: '11px', fontWeight: 600, color: C.fgMuted, textAlign: 'left',
								}}
							>
								{collapsed[sec.id] ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
								<span>{t(sec.label)}</span>
								<span style={{ fontWeight: 400, opacity: 0.8 }}>{sec.items.length}</span>
							</button>
							{!collapsed[sec.id] && visible.map(renderItem)}
							{!collapsed[sec.id] && hidden > 0 ? (
								<SidebarRow onClick={() => setShowAllDone(true)}>
									<span style={{ width: '12px', flexShrink: 0 }} />
									<span style={{ flex: 1, minWidth: 0, fontSize: '11.5px', color: C.fgMuted, ...ellipsis }}>{t('workspace.showMore').replace('{n}', String(hidden))}</span>
								</SidebarRow>
							) : null}
						</div>
					);
				})}
			</div>
			<FeatureNav />
			<div style={{ borderTop: `1px solid ${C.border}`, flexShrink: 0, minWidth: 0 }}>
				{/* 動いているものがあるあいだだけ: いくつ動いているかと、まとめて止めるボタン */}
				{running > 0 ? (
					<div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '6px 8px 0 16px', fontSize: '11px', color: C.fgMuted, minWidth: 0 }}>
						<Spinner size={11} color={C.accent} />
						<span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{t('cloudAgents.list.running').replace('{count}', String(running))}</span>
						<button type='button' className='oca-iconbtn' onClick={stopAll} style={{ padding: '3px 6px', fontSize: '11px', color: C.error, flexShrink: 0 }}>
							<Square size={10} />
							{t('workspace.stopAll')}
						</button>
					</div>
				) : null}
				<div style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '6px 8px 6px 8px', minWidth: 0 }}>
					{/* アカウント: ログイン中は押すとアカウントのメニュー (ログアウトなど)、ログイン前はログイン画面 */}
					<button
						type='button'
						className='oca-row'
						title={loggedIn ? `${email || 'Orchestra'} — ${t('workspace.account')}` : t('workspace.logIn')}
						onClick={() => { void commandService.executeCommand(loggedIn ? ORCHESTRA_CHAT_ACCOUNT_COMMAND_ID : ORCHESTRA_CHAT_LOG_IN_COMMAND_ID); }}
						style={{
							flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: '8px', padding: '4px 6px', borderRadius: '6px',
							border: 'none', color: 'inherit', fontFamily: 'inherit', textAlign: 'left', cursor: 'pointer',
						}}
					>
						{loggedIn ? (
							<span aria-hidden='true' style={{ width: '22px', height: '22px', borderRadius: '50%', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: C.selected, color: C.fg, fontSize: '11px', fontWeight: 600 }}>
								{(email || 'O').slice(0, 1).toUpperCase()}
							</span>
						) : <LogIn size={15} />}
						<span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
							<span style={{ maxWidth: '100%', fontSize: '12px', color: C.fg, ...ellipsis }}>{loggedIn ? (email || 'Orchestra') : t('workspace.logIn')}</span>
							{loggedIn && totalCost !== null && (
								<span style={{ maxWidth: '100%', fontSize: '11px', color: C.fgMuted, ...ellipsis }}>
									{t('cloudAgents.cost.total').replace('{cost}', formatCloudCostUsd(totalCost))}
								</span>
							)}
						</span>
					</button>
					<button type='button' className='oca-iconbtn' title={t('workspace.codeView.hint')} aria-label={t('workspace.codeView')} onClick={() => { void commandService.executeCommand(ORCHESTRA_UI_TOGGLE_CODE_VIEW_ACTION_ID); }} style={{ width: '24px', height: '24px', flexShrink: 0 }}>
						<CodeXml size={14} />
					</button>
					<button type='button' className='oca-iconbtn' title={t('workspace.settings')} aria-label={t('workspace.settings')} onClick={() => { void commandService.executeCommand(VOID_OPEN_SETTINGS_COMMAND_ID); }} style={{ width: '24px', height: '24px', flexShrink: 0 }}>
						<Settings size={14} />
					</button>
				</div>
			</div>
		</div>
	);
};


// ---------------------------------------------------------------------------
// 中央: 会話 (指示・発言・ツールの実行・状態・完了カード)
// ---------------------------------------------------------------------------

type ToolKind = 'read' | 'edit' | 'command' | 'search' | 'list' | 'other';

/** ツール名から種類を決める (サーバー側のツール名は read_file / edit_file / write_file / run_command / search_* / list_dir など) */
const toolKindOf = (name: string): ToolKind => {
	const n = name.toLowerCase();
	if (/command|shell|exec|bash|terminal|run_/.test(n)) return 'command';
	if (/edit|write|create_file|replace|patch|insert|delete_file|rename|move_file|rewrite/.test(n)) return 'edit';
	if (/search|grep|find|glob/.test(n)) return 'search';
	if (/list|ls_|^ls$|dir|tree/.test(n)) return 'list';
	if (/read|view|cat|get_file|open_file/.test(n)) return 'read';
	return 'other';
};
/** まとめて 1 行にする「調べもの」の種類 */
const isExploreKind = (k: ToolKind) => k === 'read' || k === 'search' || k === 'list';

const toolIcon = (k: ToolKind, size = 12) => {
	const style = { flexShrink: 0, color: C.fgMuted } as const;
	switch (k) {
		case 'read': return <FileText size={size} style={style} />;
		case 'edit': return <FilePen size={size} style={style} />;
		case 'command': return <SquareTerminal size={size} style={style} />;
		case 'search': return <Search size={size} style={style} />;
		case 'list': return <FolderOpen size={size} style={style} />;
		default: return <Wrench size={size} style={style} />;
	}
};

/** ツール呼び出しの「何に対して」を 1 つだけ拾う (コマンド・パス・検索語など) */
const keyArgOf = (args: any): string => {
	if (!args || typeof args !== 'object') return typeof args === 'string' ? args : '';
	for (const k of ['command', 'cmd', 'path', 'file', 'filePath', 'file_path', 'uri', 'query', 'pattern', 'url', 'dir', 'directory']) {
		if (typeof args[k] === 'string' && args[k]) return args[k];
	}
	const firstString = Object.values(args).find(v => typeof v === 'string' && v);
	return typeof firstString === 'string' ? firstString : '';
};

const safeJson = (v: unknown) => {
	try { return JSON.stringify(v, null, 2); } catch { return String(v); }
};

const preStyle: React.CSSProperties = {
	margin: 0, padding: '8px 10px',
	background: C.codeBg, color: C.fg,
	borderRadius: '6px', border: `1px solid ${C.border}`,
	fontFamily: C.monoFont, fontSize: '11px', lineHeight: 1.5,
	whiteSpace: 'pre-wrap', wordBreak: 'break-word',
	maxHeight: '320px', overflow: 'auto',
};

type PatchFile = { kind: 'add' | 'update' | 'delete'; path: string; fromPath: string | null; added: number; removed: number };

/** apply_patch の tool イベントなら、変えたファイルの一覧 (サーバーが data.files に載せる) */
const patchFilesOf = (data: any): PatchFile[] | null => {
	if (data?.name !== 'apply_patch' || !Array.isArray(data?.files)) return null;
	return (data.files as any[]).filter(f => f && typeof f.path === 'string').map(f => ({
		kind: f.kind === 'add' || f.kind === 'delete' ? f.kind : 'update',
		path: f.path,
		fromPath: typeof f.fromPath === 'string' ? f.fromPath : null,
		added: typeof f.added === 'number' ? f.added : 0,
		removed: typeof f.removed === 'number' ? f.removed : 0,
	}));
};

/** apply_patch で変えたファイル (A / M / D と +/- 行数) */
const PatchFileRows = ({ files }: { files: PatchFile[] }) => {
	const { t } = useTranslation();
	const kindColor = { add: C.success, update: C.fgMuted, delete: C.error } as const;
	const kindLabel = { add: t('cloudAgents.patch.added'), update: t('cloudAgents.patch.modified'), delete: t('cloudAgents.patch.deleted') } as const;
	return (
		<div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
			{files.map((f, i) => (
				<div key={i} title={f.fromPath ? `${f.fromPath} → ${f.path}` : f.path} style={{ display: 'flex', alignItems: 'baseline', gap: '8px', minWidth: 0, fontSize: '11.5px', lineHeight: 1.6 }}>
					<span style={{ color: kindColor[f.kind], flexShrink: 0, width: '34px' }}>{kindLabel[f.kind]}</span>
					<span style={{ color: f.kind === 'delete' ? C.fgMuted : C.fg, textDecoration: f.kind === 'delete' ? 'line-through' : 'none', fontFamily: C.monoFont, minWidth: 0, ...ellipsis }}>{f.path}</span>
					{f.fromPath && <span style={{ color: C.fgMuted, flexShrink: 0, fontFamily: C.monoFont, ...ellipsis }}>← {f.fromPath}</span>}
					<span style={{ flex: 1 }} />
					{f.added > 0 && <span style={{ color: C.success, flexShrink: 0, fontFamily: C.monoFont }}>+{f.added}</span>}
					{f.removed > 0 && <span style={{ color: C.error, flexShrink: 0, fontFamily: C.monoFont }}>-{f.removed}</span>}
				</div>
			))}
		</div>
	);
};

/**
 * ツールの行 (と要約の行) の押せるところ。幅は中身に合わせる
 * (列の右端まで伸ばすと、開閉の ▸ や所要時間が文字から離れて、どの行のものか分かりにくい)
 */
const toolRowButtonStyle: React.CSSProperties = {
	display: 'flex', alignItems: 'center', gap: '7px', width: 'fit-content', maxWidth: '100%', boxSizing: 'border-box',
	padding: '3px 8px 3px 6px', border: 'none', background: 'transparent', color: C.fgMuted,
	cursor: 'pointer', fontFamily: 'inherit', fontSize: '12px', textAlign: 'left', minHeight: '24px',
};

/**
 * ツールの実行 1 件 (1 行。押すと出力が開く)。
 * 会話の主役は発言なので、行の文字は弱い色・細い字にする。
 */
const ToolRow = ({ data }: { data: any }) => {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const name = typeof data?.name === 'string' ? data.name : 'tool';
	const kind = toolKindOf(name);
	const keyArg = keyArgOf(data?.args);
	const ok = data?.ok !== false;
	const output = typeof data?.output === 'string' && data.output ? data.output : '';

	const patchFiles = patchFilesOf(data);
	const patchText = name === 'apply_patch' && typeof data?.args?.patch === 'string' ? data.args.patch : '';

	let label: React.ReactNode;
	switch (patchFiles ? 'patch' : kind) {
		case 'patch': {
			const files = patchFiles!;
			const added = files.reduce((n, f) => n + f.added, 0);
			const removed = files.reduce((n, f) => n + f.removed, 0);
			label = (
				<span style={{ display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0 }}>
					<span style={{ color: C.fgMuted, flexShrink: 0 }}>{t('cloudAgents.tool.edit')}</span>
					<span title={files.map(f => f.path).join('\n')} style={{ color: C.fgMuted, fontWeight: 500, ...ellipsis }}>
						{files.length === 1 ? basename(files[0].path) : t('cloudAgents.patch.files').replace('{n}', String(files.length))}
					</span>
					{added > 0 && <span style={{ color: C.success, fontSize: '11px', flexShrink: 0, fontFamily: C.monoFont }}>+{added}</span>}
					{removed > 0 && <span style={{ color: C.error, fontSize: '11px', flexShrink: 0, fontFamily: C.monoFont }}>-{removed}</span>}
				</span>
			);
			break;
		}
		case 'command':
			label = <span style={{ fontFamily: C.monoFont, fontSize: '11.5px', color: C.fgMuted, ...ellipsis }}>{keyArg || name}</span>;
			break;
		case 'read':
		case 'edit':
			label = (
				<span style={{ display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0 }}>
					<span style={{ color: C.fgMuted, flexShrink: 0 }}>{t(kind === 'read' ? 'cloudAgents.tool.read' : 'cloudAgents.tool.edit')}</span>
					<span title={keyArg} style={{ color: C.fgMuted, fontWeight: kind === 'edit' ? 500 : 400, ...ellipsis }}>{keyArg ? basename(keyArg) : name}</span>
					{keyArg && dirname(keyArg) && <span style={{ color: C.fgFaint, fontSize: '11px', ...ellipsis }}>{dirname(keyArg)}</span>}
				</span>
			);
			break;
		case 'search':
		case 'list':
			label = (
				<span style={{ display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0 }}>
					<span style={{ color: C.fgMuted, flexShrink: 0 }}>{t(kind === 'search' ? 'cloudAgents.tool.search' : 'cloudAgents.tool.list')}</span>
					<span title={keyArg} style={{ color: C.fgMuted, fontFamily: C.monoFont, fontSize: '11.5px', ...ellipsis }}>{keyArg || (kind === 'list' ? '.' : '')}</span>
				</span>
			);
			break;
		default:
			label = (
				<span style={{ display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0 }}>
					<span style={{ color: C.fgMuted, fontWeight: 500, flexShrink: 0 }}>{name}</span>
					<span title={keyArg} style={{ color: C.fgFaint, fontFamily: C.monoFont, fontSize: '11px', ...ellipsis }}>{keyArg}</span>
				</span>
			);
	}

	return (
		<div>
			<button
				type='button'
				className='oca-tool'
				onClick={() => setOpen(v => !v)}
				aria-expanded={open}
				style={toolRowButtonStyle}
			>
				{toolIcon(kind)}
				<span style={{ flex: '0 1 auto', minWidth: 0, display: 'flex' }}>{label}</span>
				{typeof data?.durationMs === 'number' && <span style={{ color: C.fgFaint, fontSize: '10.5px', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>{(data.durationMs / 1000).toFixed(1)}s</span>}
				{!ok && <span title={t('cloudAgents.tool.failed')} style={{ display: 'inline-flex' }}><XCircle size={12} style={{ color: C.error, flexShrink: 0 }} /></span>}
				{open ? <ChevronDown size={12} style={{ flexShrink: 0, color: C.fgMuted }} /> : <ChevronRight size={12} style={{ flexShrink: 0, color: C.fgMuted, opacity: 0.6 }} />}
			</button>
			{open && (
				<div style={{ padding: '4px 6px 8px 25px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
					{patchFiles ? (
						<>
							<PatchFileRows files={patchFiles} />
							{patchText && <pre style={preStyle}>{patchText}</pre>}
						</>
					) : name === 'apply_patch' && !ok ? (
						<>
							{patchText && <pre style={preStyle}>{patchText}</pre>}
							<pre style={{ ...preStyle, color: C.error }}>{output || t('cloudAgents.transcript.noOutput')}</pre>
						</>
					) : kind === 'command' ? (
						<pre style={{ ...preStyle, color: ok ? C.fg : C.error }}>
							<span style={{ color: C.fgMuted }}>$ </span>{keyArg}{'\n'}{output || t('cloudAgents.transcript.noOutput')}
						</pre>
					) : (
						<>
							{(kind === 'other' || kind === 'edit') && (
								<>
									<div style={{ fontSize: '10px', color: C.fgMuted }}>{t('cloudAgents.transcript.args')}</div>
									<pre style={preStyle}>{safeJson(data?.args ?? {})}</pre>
								</>
							)}
							<div style={{ fontSize: '10px', color: C.fgMuted }}>{t('cloudAgents.transcript.output')}</div>
							<pre style={{ ...preStyle, color: ok ? C.fg : C.error }}>{output || t('cloudAgents.transcript.noOutput')}</pre>
						</>
					)}
				</div>
			)}
		</div>
	);
};

/** 続けて実行された「読み込み・一覧・検索」をまとめた 1 行 (「3 ファイルを読み込みました」) */
const ToolGroupRow = ({ events }: { events: CloudSessionEvent[] }) => {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const counts = { read: 0, search: 0, list: 0 };
	let failed = 0;
	for (const ev of events) {
		const k = toolKindOf(String(ev.data?.name ?? ''));
		if (k === 'read' || k === 'search' || k === 'list') counts[k]++;
		if (ev.data?.ok === false) failed++;
	}
	const parts: string[] = [];
	if (counts.read) parts.push(t('cloudAgents.tool.readN').replace('{n}', String(counts.read)));
	if (counts.list) parts.push(t('cloudAgents.tool.listN').replace('{n}', String(counts.list)));
	if (counts.search) parts.push(t('cloudAgents.tool.searchN').replace('{n}', String(counts.search)));
	const mainKind: ToolKind = counts.read >= counts.search && counts.read >= counts.list ? 'read' : counts.search >= counts.list ? 'search' : 'list';

	return (
		<div>
			<button
				type='button'
				className='oca-tool'
				onClick={() => setOpen(v => !v)}
				aria-expanded={open}
				style={toolRowButtonStyle}
			>
				{toolIcon(mainKind)}
				<span style={{ flex: '0 1 auto', minWidth: 0, ...ellipsis }}>{parts.join(' · ')}</span>
				{failed > 0 && <XCircle size={12} style={{ color: C.error, flexShrink: 0 }} />}
				{open ? <ChevronDown size={12} style={{ flexShrink: 0 }} /> : <ChevronRight size={12} style={{ flexShrink: 0, opacity: 0.6 }} />}
			</button>
			{open && (
				<div style={{ marginLeft: '12px', paddingLeft: '6px', borderLeft: `1px solid ${C.border}` }}>
					{events.map(ev => <ToolRow key={ev.seq} data={ev.data} />)}
				</div>
			)}
		</div>
	);
};

/**
 * 作業が終わったときの区切り。まとめは発言と同じ地の文で出し、その下に静かな 1 行を置く
 * (完了・ラウンド・変更したファイルの数と、変更があるときだけ「変更をレビュー」)。
 */
const CompletionCard = ({ data, onReview }: { data: any; onReview: () => void }) => {
	const { t } = useTranslation();
	const changed = typeof data?.changedFiles === 'number' ? data.changedFiles : 0;
	const summary = typeof data?.summary === 'string' && data.summary.trim() ? data.summary : '';
	const facts = [
		t('cloudAgents.done.title'),
		typeof data?.round === 'number' ? t('cloudAgents.goal.round').replace('{round}', String(data.round)) : '',
		changed > 0 ? t('cloudAgents.filesChanged').replace('{count}', String(changed)) : t('cloudAgents.done.noChanges'),
	].filter(Boolean).join(' · ');
	return (
		<div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
			{summary && (
				<div className='oca-md' style={{ fontSize: '13.5px', lineHeight: 1.6, color: C.fg, padding: '0 2px', wordBreak: 'break-word' }}>
					<ChatMarkdownRender string={summary} chatMessageLocation={undefined} isApplyEnabled={false} isLinkDetectionEnabled={false} />
				</div>
			)}
			<div style={{ display: 'flex', alignItems: 'center', gap: '7px', padding: '6px 10px', border: `1px solid ${C.border}`, borderRadius: '8px', fontSize: '12px', color: C.fgMuted, minWidth: 0 }}>
				<CheckCircle2 size={13} style={{ flexShrink: 0 }} />
				<span title={facts} style={{ flex: 1, minWidth: 0, ...ellipsis }}>{facts}</span>
				{changed > 0 && (
					<button type='button' className='oca-link' onClick={onReview} style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
						{t('cloudAgents.done.review')}
					</button>
				)}
			</div>
		</div>
	);
};

// --- Pull requests (GitHub-repo sessions only) ---

/** The PR to show: the newer of the session's (from the list poll) and the last GET / POST result */
const currentPullRequest = (session: CloudSession, pr: CloudPullRequestState | undefined): CloudPullRequest | null => {
	const candidates = [session.pullRequest, pr?.lastResult?.pullRequest, pr?.info?.pullRequest].filter((p): p is CloudPullRequest => !!p);
	let best: CloudPullRequest | null = null;
	for (const p of candidates) {
		if (!best || (Date.parse(p.updatedAt) || 0) > (Date.parse(best.updatedAt) || 0)) best = p;
	}
	return best;
};

/** Sessions that get PR actions: started from a GitHub repo and not working right now */
const isPullRequestEligible = (session: CloudSession) => isGitHubRepoSession(session) && !isCloudSessionActive(session.status);

/** Everything the PR buttons need for one session */
const usePullRequestView = (session: CloudSession) => {
	const state = useCloudAgentState();
	const pr = state.pullRequestById[session.id];
	const pullRequest = currentPullRequest(session, pr);
	const info = pr?.info;
	// GitHub state of the shown PR (only when the last GET described that same PR)
	const status: CloudPullRequestStatus | null = pullRequest && info?.pullRequest?.number === pullRequest.number ? info.pullRequestState : null;
	// The PR "PR を更新" pushes to; null when there is none or it was merged / closed (then the next submit opens a new PR)
	const updatable = updatablePullRequest(pullRequest, info);
	const infoError = pr?.errorFrom === 'info' ? pr.error : undefined;
	// Until the first GET answers we do not know canCreate: keep the button disabled (not hidden) meanwhile
	const checking = !info && !infoError && (!pr || pr.loading);
	const canCreate = !!info?.canCreate && !pr?.submitting;
	const reason = info && !info.canCreate ? (info.reason || null) : null;
	const reasonCode = info && !info.canCreate ? info.code : undefined;
	// Offer "GitHub と連携" when the server says so, or when our own status check says the account is not connected
	const githubDisconnected = reasonCode === GITHUB_NOT_CONNECTED || (state.github.loaded && state.github.configured && !state.github.connected);
	return { pr, pullRequest, status, updatable, info, infoError, checking, canCreate, reason, githubDisconnected, submitting: !!pr?.submitting };
};

const prTemplate = (key: TranslationKey, n: number, t: (k: TranslationKey) => string) => t(key).replace('{n}', String(n));

/** Inline "Connect GitHub" (the same flow as the repo picker), used when a PR call says GitHub is not connected */
const GitHubConnectInline = () => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const gh = useCloudAgentState().github;
	if (gh.waitingForAuth) {
		return (
			<span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: C.fgMuted, flexWrap: 'wrap' }} aria-live='polite'>
				<Spinner size={11} color={statusColor.running} />
				{t('cloudAgents.github.waiting')}
				<button type='button' className='oca-link' onClick={() => cloudAgentService.cancelGitHubConnect()}>{t('cloudAgents.github.cancel')}</button>
			</span>
		);
	}
	return (
		<button type='button' disabled={gh.starting} onClick={() => { void cloudAgentService.connectGitHub(); }} style={{ ...buttonStyle('secondary', gh.starting), padding: '3px 9px' }}>
			{gh.starting ? <Spinner size={11} /> : <Github size={11} />}
			{t('cloudAgents.github.connect')}
		</button>
	);
};

const prStatusColor: Record<CloudPullRequestStatus, string> = { open: C.success, merged: 'var(--vscode-charts-purple, #a371f7)', closed: C.error };

/** open / merged / closed next to the "PR #n" link */
const PullRequestStatusBadge = ({ status }: { status: CloudPullRequestStatus | null }) => {
	const { t } = useTranslation();
	if (!status) return null;
	const color = prStatusColor[status];
	return (
		<span style={{ fontSize: '10px', fontWeight: 600, lineHeight: 1.5, padding: '0 6px', borderRadius: '8px', background: tint(color, 13), color, border: `1px solid ${tint(color, 33)}`, whiteSpace: 'nowrap', flexShrink: 0 }}>
			{t(`cloudAgents.pr.state.${status}` as TranslationKey)}
		</span>
	);
};

/** "PR #12 を開く" — opens the PR in the system browser */
const OpenPullRequestButton = ({ pullRequest, compact }: { pullRequest: CloudPullRequest; compact?: boolean }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const label = prTemplate('cloudAgents.pr.open', pullRequest.number, t);
	return (
		<button
			type='button'
			className={compact ? 'oca-iconbtn' : undefined}
			title={`${label}\n${pullRequest.url}`}
			onClick={() => { void cloudAgentService.openPullRequest(pullRequest.url); }}
			style={compact ? { height: '28px', padding: '0 8px', fontSize: '11.5px', flexShrink: 0 } : { ...buttonStyle('secondary'), padding: '3px 9px' }}
		>
			<GitPullRequest size={compact ? 13 : 12} />
			{label}
			<ExternalLink size={compact ? 10 : 11} style={{ opacity: 0.7 }} />
		</button>
	);
};

/** "PR を作成" / "PR を更新". Disabled with the server's reason as tooltip while a PR cannot be created */
const PullRequestActionButton = ({ session, onOpenForm, compact }: { session: CloudSession; onOpenForm: () => void; compact?: boolean }) => {
	const { t } = useTranslation();
	const v = usePullRequestView(session);
	const label = v.updatable ? t('cloudAgents.pr.update') : v.pullRequest ? t('cloudAgents.pr.createNew') : t('cloudAgents.pr.create');
	const disabled = !v.canCreate;
	const title = v.submitting
		? t(v.updatable ? 'cloudAgents.pr.submittingUpdate' : 'cloudAgents.pr.submittingCreate')
		: v.checking ? t('cloudAgents.pr.loading')
			: v.reason ?? (v.infoError ? t('cloudAgents.pr.loadError').replace('{error}', v.infoError) : disabled ? t('cloudAgents.pr.unavailable') : label);
	const busy = v.submitting || (v.checking && !!v.pr?.loading);
	return (
		<button
			type='button'
			className={compact ? 'oca-iconbtn' : undefined}
			disabled={disabled}
			aria-disabled={disabled}
			title={title}
			onClick={onOpenForm}
			style={compact
				? { height: '28px', padding: '0 8px', fontSize: '11.5px', flexShrink: 0, color: disabled ? C.fgMuted : C.fg }
				: { ...buttonStyle(v.updatable ? 'secondary' : 'primary', disabled), padding: '3px 9px' }}
		>
			{busy ? <Spinner size={compact ? 12 : 11} /> : v.updatable ? <RefreshCw size={compact ? 12 : 11} /> : <GitPullRequest size={compact ? 13 : 12} />}
			{label}
		</button>
	);
};

/** PR buttons in the conversation header */
const PullRequestHeaderActions = ({ session, onOpenForm }: { session: CloudSession; onOpenForm: () => void }) => {
	const { pullRequest, status } = usePullRequestView(session);
	if (!isPullRequestEligible(session)) return null;
	return (
		<>
			{pullRequest && <OpenPullRequestButton pullRequest={pullRequest} compact />}
			{pullRequest && <PullRequestStatusBadge status={status} />}
			<PullRequestActionButton session={session} onOpenForm={onOpenForm} compact />
		</>
	);
};

const prFieldLabel: React.CSSProperties = { fontSize: '11px', fontWeight: 600, color: C.fgMuted };
const prReadOnlyInput: React.CSSProperties = { ...inputStyle, color: C.fgMuted, background: 'transparent', cursor: 'default' };

/** The inline create / update form, prefilled from GET .../pull-request */
const PullRequestForm = ({ session, onClose }: { session: CloudSession; onClose: () => void }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const v = usePullRequestView(session);
	// Only an open PR is updated; after a merge / close the form creates a new one from the fresh suggestion
	const existing = v.updatable;
	const suggestion = v.info?.suggestion;

	const [title, setTitle] = useState('');
	const [body, setBody] = useState('');
	const [branch, setBranch] = useState('');
	const [draft, setDraft] = useState(false);
	const [localError, setLocalError] = useState<string | null>(null);
	const titleRef = useRef<HTMLInputElement | null>(null);
	// Fill the fields once, when the suggestion first arrives (the form may open before the GET answers)
	const filled = useRef(false);
	useEffect(() => {
		if (filled.current || !suggestion) return;
		filled.current = true;
		// While the PR is open the suggestion holds its current title / body on GitHub
		setTitle(suggestion.title || existing?.title || '');
		setBody(suggestion.body);
		setBranch(existing?.branch || suggestion.branch);
		setDraft(existing?.draft ?? false);
		setTimeout(() => titleRef.current?.focus(), 0);
	}, [suggestion, existing]);

	const base = existing?.base || suggestion?.base || session.workspaceInfo?.gitBranch || '';
	// Only show submit errors from this opening of the form (or a submit still running from before), not stale ones
	const attempted = useRef(false);
	if (v.submitting) attempted.current = true;
	const submitError = attempted.current && v.pr?.errorFrom === 'submit' ? v.pr.error : undefined;
	const submitCode = v.pr?.errorFrom === 'submit' ? v.pr.errorCode : undefined;
	const error = localError ?? submitError;
	const ready = !!suggestion && !v.submitting;

	const submit = async () => {
		if (!ready) return;
		const invalid = validateCloudPullRequestFields(title, body) ?? (!existing ? validateCloudPullRequestBranch(branch) : null);
		setLocalError(invalid);
		if (invalid) return;
		attempted.current = true;
		const res = await cloudAgentService.createPullRequest(session.id, {
			title: title.trim(),
			body,
			...(!existing ? { branch: branch.trim(), draft } : {}),
			...(base ? { base } : {}),
		});
		if (res.ok) onClose();
	};

	const onKeyDown = (e: React.KeyboardEvent) => {
		if (e.key === 'Enter' && isModKey(e)) { e.preventDefault(); void submit(); }
		else if (e.key === 'Escape' && !v.submitting) { e.preventDefault(); onClose(); }
	};

	return (
		<div onKeyDown={onKeyDown} style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600, color: C.fg }}>
				<GitPullRequest size={14} />
				{existing ? prTemplate('cloudAgents.pr.formUpdate', existing.number, t) : t('cloudAgents.pr.formCreate')}
				{session.workspaceInfo?.repoFullName && <span style={{ fontWeight: 400, color: C.fgMuted, fontSize: '11.5px', minWidth: 0, ...ellipsis }}>· {session.workspaceInfo.repoFullName}</span>}
			</div>
			<div style={{ fontSize: '11px', lineHeight: 1.45, color: C.fgMuted }}>{t(existing ? 'cloudAgents.pr.updateHint' : 'cloudAgents.pr.createHint')}</div>

			{!suggestion ? (
				v.infoError ? (
					<div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: C.error, flexWrap: 'wrap' }}>
						<span>{t('cloudAgents.pr.loadError').replace('{error}', v.infoError)}</span>
						<button type='button' className='oca-link' onClick={() => { void cloudAgentService.getPullRequestInfo(session.id); }}>{t('cloudAgents.pr.reload')}</button>
					</div>
				) : (
					<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: C.fgMuted }}><Spinner /> {t('cloudAgents.pr.loading')}</div>
				)
			) : (
				<>
					<label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
						<span style={prFieldLabel}>{t('cloudAgents.pr.title')}</span>
						<input ref={titleRef} className='oca-input' value={title} maxLength={CLOUD_PR_TITLE_MAX} disabled={v.submitting} onChange={e => setTitle(e.target.value)} style={inputStyle} />
					</label>
					<label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
						<span style={prFieldLabel}>{t('cloudAgents.pr.body')}</span>
						<textarea
							className='oca-textarea'
							value={body}
							disabled={v.submitting}
							onChange={e => setBody(e.target.value)}
							rows={8}
							style={{ ...inputStyle, resize: 'vertical', minHeight: '96px', maxHeight: '360px', lineHeight: 1.5, fontFamily: C.monoFont, fontSize: '11.5px' }}
						/>
					</label>
					<div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
						<label style={{ flex: '2 1 220px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
							<span style={prFieldLabel}>{t('cloudAgents.pr.branch')}</span>
							<input
								className='oca-input'
								value={branch}
								readOnly={!!existing}
								disabled={v.submitting}
								title={existing ? t('cloudAgents.pr.branchLocked') : undefined}
								onChange={e => setBranch(e.target.value)}
								style={{ ...(existing ? prReadOnlyInput : inputStyle), fontFamily: C.monoFont }}
							/>
						</label>
						<label style={{ flex: '1 1 120px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '4px' }}>
							<span style={prFieldLabel}>{t('cloudAgents.pr.base')}</span>
							<input className='oca-input' value={base} readOnly tabIndex={-1} style={{ ...prReadOnlyInput, fontFamily: C.monoFont }} />
						</label>
					</div>
					<label title={existing ? t('cloudAgents.pr.draftLocked') : undefined} style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: existing ? C.fgMuted : C.fg, cursor: existing ? 'default' : 'pointer', alignSelf: 'flex-start' }}>
						<input type='checkbox' checked={draft} disabled={!!existing || v.submitting} onChange={e => setDraft(e.target.checked)} style={{ margin: 0 }} />
						<span style={{ fontWeight: 600 }}>{t('cloudAgents.pr.draft')}</span>
						<span style={{ color: C.fgMuted, fontSize: '11px' }}>{existing ? t('cloudAgents.pr.draftLocked') : t('cloudAgents.pr.draftHint')}</span>
					</label>
				</>
			)}

			{error && (
				<div role='alert' style={{
					display: 'flex', gap: '6px', alignItems: 'flex-start', fontSize: '12px', padding: '6px 10px', borderRadius: '6px',
					background: tint(C.error, 8), border: `1px solid ${tint(C.error, 30)}`, flexWrap: 'wrap',
				}}>
					<AlertTriangle size={13} style={{ marginTop: '2px', flexShrink: 0, color: C.error }} />
					<span style={{ flex: '1 1 200px', color: C.fg, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{error}</span>
					{!localError && submitCode === GITHUB_NOT_CONNECTED && <GitHubConnectInline />}
				</div>
			)}

			<div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
				<button type='button' disabled={!ready} onClick={() => { void submit(); }} style={buttonStyle('primary', !ready)}>
					{v.submitting ? <Spinner size={12} /> : existing ? <RefreshCw size={12} /> : <GitPullRequest size={12} />}
					{existing ? t('cloudAgents.pr.submitUpdate') : t('cloudAgents.pr.submitCreate')}
				</button>
				<button type='button' disabled={v.submitting} onClick={onClose} style={buttonStyle('secondary', v.submitting)}>{t('cloudAgents.pr.cancel')}</button>
				{v.submitting
					? <span style={{ fontSize: '11px', color: C.fgMuted }} aria-live='polite'>{t(existing ? 'cloudAgents.pr.submittingUpdate' : 'cloudAgents.pr.submittingCreate')}</span>
					: <span style={{ fontSize: '10.5px', color: C.fgFaint }}>{t(isMac ? 'cloudAgents.pr.shortcutMac' : 'cloudAgents.pr.shortcut')}</span>}
			</div>
		</div>
	);
};

/** "PR #12 を作成しました — GitHub で開く" after a successful submit */
const PullRequestSuccessLine = ({ session }: { session: CloudSession }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const pr = useCloudAgentState().pullRequestById[session.id];
	const result = pr?.lastResult;
	if (!result || !pr?.lastAction) return null;
	const key: TranslationKey = pr.lastAction === 'created' ? 'cloudAgents.pr.created' : pr.lastAction === 'updated' ? 'cloudAgents.pr.updated' : 'cloudAgents.pr.unchanged';
	return (
		<div aria-live='polite' style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: pr.lastAction === 'unchanged' ? C.fgMuted : C.success, flexWrap: 'wrap' }}>
			<CheckCircle2 size={13} style={{ flexShrink: 0 }} />
			<span>{prTemplate(key, result.pullRequest.number, t)}</span>
			<button type='button' className='oca-link' title={result.pullRequest.url} onClick={() => { void cloudAgentService.openPullRequest(result.pullRequest.url); }} style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
				{t('cloudAgents.pr.openOnGitHub')}
				<ExternalLink size={11} />
			</button>
		</div>
	);
};

/**
 * PR card at the end of the transcript (right under the completion card): the actions, the reason when a PR cannot be
 * created, the inline form, and the result of the last submit.
 */
const PullRequestSection = ({ session, formOpen, onOpenForm, onCloseForm }: {
	session: CloudSession;
	formOpen: boolean;
	onOpenForm: () => void;
	onCloseForm: () => void;
}) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const v = usePullRequestView(session);
	const ref = useRef<HTMLDivElement | null>(null);
	// Bring the form into view when it is opened from the header
	useEffect(() => {
		if (formOpen) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	}, [formOpen]);

	if (!isPullRequestEligible(session)) return null;
	const pullRequest = v.pullRequest;

	return (
		<div ref={ref} style={{ border: `1px solid ${formOpen ? C.focus : C.border}`, borderRadius: '8px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px', background: C.bgSide }}>
			{formOpen ? (
				<PullRequestForm session={session} onClose={onCloseForm} />
			) : (
				<>
					<div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minWidth: 0 }}>
						<span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', flex: '1 1 200px', minWidth: 0, fontSize: '12px', color: C.fg }}>
							<GitPullRequest size={14} style={{ flexShrink: 0, color: pullRequest ? C.success : C.fgMuted }} />
							{pullRequest ? (
								<>
									<span style={{ fontWeight: 600, flexShrink: 0 }}>#{pullRequest.number}</span>
									<span title={pullRequest.title} style={{ minWidth: 0, ...ellipsis }}>{pullRequest.title}</span>
									<PullRequestStatusBadge status={v.status} />
									{pullRequest.draft && <span style={{ fontSize: '10px', padding: '0 6px', borderRadius: '8px', border: `1px solid ${C.border}`, color: C.fgMuted, flexShrink: 0 }}>{t('cloudAgents.pr.draftBadge')}</span>}
								</>
							) : v.checking ? (
								<span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: C.fgMuted }}><Spinner size={11} /> {t('cloudAgents.pr.loading')}</span>
							) : (
								<span style={{ color: C.fgMuted }}>{v.canCreate ? t('cloudAgents.pr.ready') : t('cloudAgents.pr.unavailable')}</span>
							)}
						</span>
						{pullRequest && <OpenPullRequestButton pullRequest={pullRequest} />}
						<PullRequestActionButton session={session} onOpenForm={onOpenForm} />
					</div>
					{pullRequest && (
						<div style={{ fontSize: '11px', color: C.fgMuted, fontFamily: C.monoFont, ...ellipsis }} title={`${pullRequest.branch} → ${pullRequest.base}`}>
							{pullRequest.branch} → {pullRequest.base}
						</div>
					)}
					{pullRequest && !v.updatable && v.status && (
						<div style={{ fontSize: '11.5px', color: C.fgMuted }}>
							{prTemplate('cloudAgents.pr.closedHint', pullRequest.number, t).replace('{state}', t(`cloudAgents.pr.state.${v.status}` as TranslationKey))}
						</div>
					)}
					{/* Why the button is disabled (the server's Japanese reason), with the GitHub connect flow when that is the cause */}
					{v.reason && (
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11.5px', color: C.warning, flexWrap: 'wrap' }}>
							<AlertTriangle size={12} style={{ flexShrink: 0 }} />
							<span style={{ flex: '1 1 200px', minWidth: 0 }}>{v.reason}</span>
							{v.githubDisconnected && <GitHubConnectInline />}
						</div>
					)}
					{!v.reason && !v.info && v.githubDisconnected && (
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11.5px', color: C.fgMuted, flexWrap: 'wrap' }}>
							<span style={{ flex: '1 1 200px', minWidth: 0 }}>{t('cloudAgents.pr.connectHint')}</span>
							<GitHubConnectInline />
						</div>
					)}
					{v.infoError && (
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11.5px', color: C.error, flexWrap: 'wrap' }}>
							<span style={{ flex: '1 1 200px', minWidth: 0 }}>{t('cloudAgents.pr.loadError').replace('{error}', v.infoError)}</span>
							{v.pr?.errorCode === GITHUB_NOT_CONNECTED
								? <GitHubConnectInline />
								: <button type='button' className='oca-link' onClick={() => { void cloudAgentService.getPullRequestInfo(session.id); }}>{t('cloudAgents.pr.reload')}</button>}
						</div>
					)}
					<PullRequestSuccessLine session={session} />
				</>
			)}
		</div>
	);
};

/** Transcript card for a pull_request event: "PR #12 を作成しました — <title>" with an open link */
const PullRequestEventCard = ({ data }: { data: CloudPullRequestEventData }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const number = typeof data?.number === 'number' ? data.number : 0;
	const url = typeof data?.url === 'string' ? data.url : '';
	const updated = data?.action === 'updated';
	const color = updated ? C.accent : C.success;
	return (
		<div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, padding: '7px 10px', borderRadius: '6px', border: `1px solid ${tint(color, 35)}`, background: tint(color, 7), fontSize: '12px' }}>
			<GitPullRequest size={14} style={{ color, flexShrink: 0 }} />
			<span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '1px' }}>
				<span style={{ display: 'flex', alignItems: 'baseline', gap: '6px', minWidth: 0 }}>
					<span style={{ fontWeight: 600, color: C.fg, flexShrink: 0 }}>{prTemplate(updated ? 'cloudAgents.pr.updated' : 'cloudAgents.pr.created', number, t)}</span>
					{data?.title && <span style={{ color: C.fgFaint, flexShrink: 0 }}>—</span>}
					{data?.title && <span title={data.title} style={{ color: C.fg, minWidth: 0, ...ellipsis }}>{data.title}</span>}
				</span>
				{data?.branch && <span style={{ fontSize: '10.5px', color: C.fgMuted, fontFamily: C.monoFont, ...ellipsis }}>{data.branch}{data.base ? ` → ${data.base}` : ''}</span>}
			</span>
			{/^https:\/\//i.test(url) && (
				<button type='button' className='oca-link' title={url} onClick={() => { void cloudAgentService.openPullRequest(url); }} style={{ display: 'inline-flex', alignItems: 'center', gap: '3px', flexShrink: 0, fontSize: '11.5px' }}>
					{t('cloudAgents.pr.openOnGitHub')}
					<ExternalLink size={11} />
				</button>
			)}
		</div>
	);
};

// --- Division Project モード (リーダーの計画 → ロールごとのタスク → まとめ) ---

type DivisionTaskState = CloudTaskEventData['status'];

type DivisionInfo = {
	/** plan イベントの seq → タスクの index → 最新の状態 (その計画のあとに来た task イベントから) */
	progressByPlan: Map<number, Map<number, DivisionTaskState>>;
	/** task イベントの seq → 計画の中で何番目か (1 始まり) と、計画のタスク数 */
	positionByTask: Map<number, { pos: number; total: number }>;
	/** ロールの slug → 表示名 (計画・タスクから) */
	roleNames: Map<string, string>;
};

/** イベント列から計画ごとの進み具合を作る。追加の指示のあとは新しい計画になるので、task は直前の plan に属する */
const buildDivisionInfo = (events: CloudSessionEvent[]): DivisionInfo => {
	const info: DivisionInfo = { progressByPlan: new Map(), positionByTask: new Map(), roleNames: new Map() };
	let plan: { seq: number; tasks: CloudPlanTask[] } | null = null;
	for (const ev of events) {
		if (ev.type === 'plan') {
			const tasks = Array.isArray(ev.data?.tasks) ? ev.data.tasks as CloudPlanTask[] : [];
			plan = { seq: ev.seq, tasks };
			info.progressByPlan.set(ev.seq, new Map());
			for (const task of tasks) if (task?.role && task.roleName) info.roleNames.set(task.role, task.roleName);
		} else if (ev.type === 'task') {
			const d = ev.data as CloudTaskEventData | undefined;
			if (!d || typeof d.index !== 'number') continue;
			if (d.role && d.roleName) info.roleNames.set(d.role, d.roleName);
			if (!plan) continue;
			info.progressByPlan.get(plan.seq)?.set(d.index, d.status);
			const pos = plan.tasks.findIndex(task => task?.index === d.index);
			if (pos >= 0) info.positionByTask.set(ev.seq, { pos: pos + 1, total: plan.tasks.length });
		}
	}
	return info;
};

/** 計画の 1 行の状態: ✓ 完了 / ✕ 失敗 / くるくる 作業中 / ○ まだ */
const PlanTaskStatusIcon = ({ state, active }: { state: DivisionTaskState | undefined; active: boolean }) => {
	const { t } = useTranslation();
	const box = (node: React.ReactNode, label: string) => <span title={label} style={{ width: '14px', height: '14px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{node}</span>;
	if (state === 'done') return box(<CheckCircle2 size={13} style={{ color: C.success }} />, t('cloudAgents.task.done'));
	if (state === 'failed') return box(<XCircle size={13} style={{ color: C.error }} />, t('cloudAgents.task.failed'));
	if (state === 'start' && active) return box(<AiLoading size={13} />, t('cloudAgents.task.running'));
	return box(<Circle size={12} style={{ color: C.fgFaint }} />, t('cloudAgents.task.pending'));
};

/** plan イベント: リーダーが立てた計画のチェックリスト */
const PlanCard = ({ data, progress, active }: { data: CloudPlanEventData; progress: Map<number, DivisionTaskState> | undefined; active: boolean }) => {
	const { t } = useTranslation();
	const tasks = (Array.isArray(data?.tasks) ? data.tasks : []).filter(task => task && typeof task === 'object');
	const doneCount = tasks.filter(task => progress?.get(task.index) === 'done').length;
	const leader = typeof data?.leaderModel === 'string' ? data.leaderModel : '';
	return (
		<div style={{ border: `1px solid ${C.border}`, borderRadius: '8px', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: '2px', background: C.bgSide }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, paddingBottom: '4px' }}>
				<Workflow size={13} style={{ color: C.fgMuted, flexShrink: 0 }} />
				<span style={{ fontSize: '12.5px', fontWeight: 600, color: C.fg, flexShrink: 0 }}>{t('cloudAgents.plan.title')}</span>
				{leader && <span title={leader} style={{ fontSize: '11px', color: C.fgMuted, minWidth: 0, ...ellipsis }}>{t('cloudAgents.plan.leader').replace('{model}', leader)}</span>}
				<span style={{ flex: 1 }} />
				{tasks.length > 0 && (
					<span style={{ fontSize: '11px', color: C.fgMuted, flexShrink: 0, whiteSpace: 'nowrap' }}>
						{t('cloudAgents.plan.progress').replace('{done}', String(doneCount)).replace('{total}', String(tasks.length))}
					</span>
				)}
			</div>
			{tasks.map((task, i) => {
				const state = progress?.get(task.index);
				return (
					<div key={`${task.index}-${i}`} title={task.instruction || task.title} style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, minHeight: '24px', padding: '1px 2px' }}>
						<PlanTaskStatusIcon state={state} active={active} />
						<RoleChip role={task.role} name={task.roleName || task.role} />
						<span style={{
							flex: 1, minWidth: 0, fontSize: '12.5px', ...ellipsis,
							color: state === 'done' ? C.fgMuted : C.fg,
							fontWeight: state === 'start' && active ? 600 : 400,
						}}>
							{task.title}
						</span>
						{task.model && <span title={task.model} style={{ fontSize: '11px', color: C.fgMuted, flex: '0 1 auto', maxWidth: '40%', ...ellipsis }}>{task.model}</span>}
					</div>
				);
			})}
		</div>
	);
};

type AgentPlanStep = { step: string; status: 'pending' | 'in_progress' | 'completed' };

/** update_plan の tool イベントなら、エージェントが立てた計画 (チェックリスト) を返す */
const agentPlanOf = (data: any): { plan: AgentPlanStep[]; explanation: string } | null => {
	if (data?.name !== 'update_plan' || data?.ok === false || !Array.isArray(data?.plan)) return null;
	const plan = (data.plan as any[]).filter(s => s && typeof s.step === 'string').map(s => ({
		step: s.step as string,
		status: s.status === 'completed' || s.status === 'in_progress' ? s.status : 'pending',
	}) as AgentPlanStep);
	return plan.length ? { plan, explanation: typeof data.explanation === 'string' ? data.explanation : '' } : null;
};

/**
 * update_plan イベント: エージェント自身の計画のチェックリスト (Codex の update_plan と同じ)。
 * 最新の計画は開いたまま、それより前の更新は 1 行に畳む (押すと開く)。
 */
const AgentPlanCard = ({ plan, explanation, latest, active }: { plan: AgentPlanStep[]; explanation: string; latest: boolean; active: boolean }) => {
	const { t } = useTranslation();
	const [open, setOpen] = useState(latest);
	useEffect(() => { setOpen(latest); }, [latest]);
	const done = plan.filter(s => s.status === 'completed').length;
	const current = plan.find(s => s.status === 'in_progress');
	const icon = (s: AgentPlanStep) => {
		const box = (node: React.ReactNode, label: string) => <span title={label} style={{ width: '14px', height: '14px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>{node}</span>;
		if (s.status === 'completed') return box(<CheckCircle2 size={13} style={{ color: C.success }} />, t('cloudAgents.task.done'));
		if (s.status === 'in_progress') return box(latest && active ? <AiLoading size={13} /> : <Circle size={12} style={{ color: C.accent }} />, t('cloudAgents.task.running'));
		return box(<Circle size={12} style={{ color: C.fgFaint }} />, t('cloudAgents.task.pending'));
	};
	return (
		<div style={{ border: `1px solid ${latest ? C.border : 'transparent'}`, borderRadius: '8px', padding: latest ? '8px 10px' : '0 6px', display: 'flex', flexDirection: 'column', gap: '2px', background: latest ? C.bgSide : 'transparent' }}>
			<button
				type='button'
				onClick={() => setOpen(v => !v)}
				aria-expanded={open}
				style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, padding: latest ? '0 0 4px' : '3px 0', border: 'none', background: 'transparent', color: C.fg, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', minHeight: '24px' }}
			>
				<ListChecks size={13} style={{ color: C.fgMuted, flexShrink: 0 }} />
				<span style={{ fontSize: latest ? '12.5px' : '12px', fontWeight: latest ? 600 : 400, color: latest ? C.fg : C.fgMuted, flexShrink: 0 }}>{t(latest ? 'cloudAgents.agentPlan.title' : 'cloudAgents.agentPlan.updated')}</span>
				{!open && current && <span title={current.step} style={{ fontSize: '11.5px', color: C.fgMuted, minWidth: 0, ...ellipsis }}>{current.step}</span>}
				<span style={{ flex: 1 }} />
				<span style={{ fontSize: '11px', color: C.fgMuted, flexShrink: 0, whiteSpace: 'nowrap' }}>
					{t('cloudAgents.plan.progress').replace('{done}', String(done)).replace('{total}', String(plan.length))}
				</span>
				{open ? <ChevronDown size={12} style={{ flexShrink: 0, color: C.fgMuted }} /> : <ChevronRight size={12} style={{ flexShrink: 0, color: C.fgMuted, opacity: 0.6 }} />}
			</button>
			{open && explanation && <div style={{ fontSize: '11.5px', color: C.fgMuted, padding: '0 2px 4px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{explanation}</div>}
			{open && plan.map((s, i) => (
				<div key={i} title={s.step} style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, minHeight: '22px', padding: '1px 2px' }}>
					{icon(s)}
					<span style={{
						flex: 1, minWidth: 0, fontSize: '12.5px', ...ellipsis,
						color: s.status === 'completed' ? C.fgMuted : C.fg,
						textDecoration: s.status === 'completed' ? 'line-through' : 'none',
						fontWeight: s.status === 'in_progress' ? 600 : 400,
					}}>
						{s.step}
					</span>
				</div>
			))}
		</div>
	);
};

/** compaction イベント: 会話が長くなったので、それまでの経緯をエージェントが要約した (押すと要約が開く) */
const CompactionRow = ({ data, roleName }: { data: any; roleName?: string }) => {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const summary = typeof data?.summary === 'string' ? data.summary : '';
	if (data?.requested === true || data?.failed === true) {
		// /compact の依頼と、要約できなかったときの答え
		const text = data.failed ? `${t('cloudAgents.compaction.failed')}${data.reason ? ` — ${data.reason}` : ''}` : t('cloudAgents.compaction.requested');
		return (
			<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: data.failed ? C.error : C.fgMuted, padding: '2px 6px' }}>
				<Layers size={12} style={{ flexShrink: 0 }} />
				<span style={{ minWidth: 0, ...ellipsis }} title={text}>{text}</span>
			</div>
		);
	}
	if (!summary) return null;
	const chars = typeof data?.beforeChars === 'number' ? data.beforeChars : 0;
	return (
		<div>
			<button
				type='button'
				className='oca-tool'
				onClick={() => setOpen(v => !v)}
				aria-expanded={open}
				title={t('cloudAgents.compaction.hint')}
				style={toolRowButtonStyle}
			>
				<Layers size={12} style={{ flexShrink: 0 }} />
				{roleName && <RoleChip role={String(data?.role ?? '')} name={roleName} />}
				<span style={{ flex: '0 1 auto', minWidth: 0, ...ellipsis }}>{t(data?.auto === false ? 'cloudAgents.compaction.manualTitle' : 'cloudAgents.compaction.title')}</span>
				{chars > 0 && <span style={{ fontSize: '10px', flexShrink: 0 }}>{t('cloudAgents.compaction.size').replace('{k}', String(Math.round(chars / 1000)))}</span>}
				{open ? <ChevronDown size={12} style={{ flexShrink: 0 }} /> : <ChevronRight size={12} style={{ flexShrink: 0, opacity: 0.6 }} />}
			</button>
			{open && (
				<div className='oca-md' style={{ margin: '2px 6px 6px 25px', padding: '8px 10px', borderRadius: '6px', border: `1px solid ${C.border}`, background: C.bgSide, fontSize: '12px', lineHeight: 1.6, color: C.fg }}>
					<ChatMarkdownRender string={summary} chatMessageLocation={undefined} isApplyEnabled={false} isLinkDetectionEnabled={false} />
				</div>
			)}
		</div>
	);
};

/** task イベント: start は区切りの見出し (「2/4 · 実装 (Claude Opus) — タイトル」)、done / failed は結果の短い行 */
const TaskEventRow = ({ data, position, onOpenDesign }: {
	data: CloudTaskEventData;
	position: { pos: number; total: number } | undefined;
	/** デザインを Design モードで開く (designer のタスクが終わったときだけ出す) */
	onOpenDesign?: () => void;
}) => {
	const { t } = useTranslation();
	const roleName = data?.roleName || data?.role || '';
	if (data?.status === 'start') {
		return (
			<div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, marginTop: '10px', padding: '0 2px', fontSize: '12px' }}>
				{position && <span style={{ color: C.fgMuted, fontFamily: C.monoFont, fontSize: '11px', flexShrink: 0 }}>{position.pos}/{position.total}</span>}
				{position && <span style={{ color: C.fgFaint, flexShrink: 0 }}>·</span>}
				<RoleChip role={data.role} name={roleName} />
				{data.model && <span title={data.model} style={{ color: C.fgMuted, fontSize: '11px', flex: '0 2 auto', minWidth: '30px', ...ellipsis }}>({data.model})</span>}
				{data.title && <span style={{ color: C.fgFaint, flexShrink: 0 }}>—</span>}
				{data.title && <span title={data.title} style={{ color: C.fg, fontWeight: 600, flex: '0 1 auto', minWidth: '40px', ...ellipsis }}>{data.title}</span>}
				<span style={{ flex: 1, minWidth: '16px', height: '1px', background: C.border }} />
			</div>
		);
	}
	const failed = data?.status === 'failed';
	const summary = typeof data?.summary === 'string' ? data.summary.trim() : '';
	return (
		<div style={{ display: 'flex', alignItems: 'flex-start', gap: '7px', minWidth: 0, padding: '2px 6px', fontSize: '12px' }}>
			<span style={{ display: 'inline-flex', marginTop: '2px', flexShrink: 0 }}>
				{failed ? <XCircle size={13} style={{ color: C.error }} /> : <CheckCircle2 size={13} style={{ color: C.success }} />}
			</span>
			<div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
				<span style={{ color: failed ? C.error : C.fgMuted, fontSize: '11.5px' }}>
					{(failed ? t('cloudAgents.task.failedLine') : t('cloudAgents.task.doneLine')).replace('{role}', roleName)}
				</span>
				{summary ? (
					<div className='oca-md' style={{ fontSize: '12px', lineHeight: 1.55, color: C.fg }}>
						<ChatMarkdownRender string={summary} chatMessageLocation={undefined} isApplyEnabled={false} isLinkDetectionEnabled={false} />
					</div>
				) : failed ? (
					<span style={{ color: C.fgMuted, fontSize: '11.5px' }}>{t('cloudAgents.task.failedNoSummary')}</span>
				) : null}
				{!failed && data?.role === 'designer' && onOpenDesign && (
					<button type='button' className='oca-chip' onClick={onOpenDesign} style={{ alignSelf: 'flex-start', marginTop: '2px' }} title={t('cloudAgents.design.openHint')}>
						<LayoutTemplate size={12} />{t('cloudAgents.design.open')}
					</button>
				)}
			</div>
		</div>
	);
};

// --- 目標ループ (目標 → ラウンドごとの作業 → レビュー → 未達なら次のラウンド) ---

/** goal イベント: リーダーが立てた目標と達成条件 */
const GoalCard = ({ data }: { data: CloudGoalEventData }) => {
	const { t } = useTranslation();
	const criteria = (Array.isArray(data?.criteria) ? data.criteria : []).filter(c => typeof c === 'string' && c.trim());
	return (
		<div style={{ border: `1px solid ${tint(C.accent, 40)}`, borderRadius: '8px', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: '4px', background: tint(C.accent, 6) }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0 }}>
				<Target size={13} style={{ color: C.accent, flexShrink: 0 }} />
				<span style={{ fontSize: '12.5px', fontWeight: 600, color: C.fg, flexShrink: 0 }}>{t('cloudAgents.goal.title')}</span>
				{data?.model && <span title={data.model} style={{ fontSize: '11px', color: C.fgMuted, minWidth: 0, ...ellipsis }}>{t('cloudAgents.plan.leader').replace('{model}', data.model)}</span>}
				<span style={{ flex: 1 }} />
				{typeof data?.maxRounds === 'number' && (
					<span style={{ fontSize: '11px', color: C.fgMuted, flexShrink: 0, whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
						<Repeat size={10} />
						{t(goalLoopLabelKey(data.mode === 'confirm' ? 'confirm' : 'auto'))} · {t('cloudAgents.goal.maxRounds').replace('{n}', String(data.maxRounds))}
					</span>
				)}
			</div>
			<div style={{ fontSize: '13px', lineHeight: 1.55, color: C.fg, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{String(data?.goal ?? '')}</div>
			{criteria.length > 0 && (
				<>
					<div style={{ fontSize: '11px', fontWeight: 600, color: C.fgMuted, marginTop: '2px' }}>{t('cloudAgents.goal.criteria')}</div>
					{criteria.map((c, i) => (
						<div key={i} style={{ display: 'flex', gap: '6px', fontSize: '12.5px', lineHeight: 1.5, color: C.fg }}>
							<span style={{ color: C.fgMuted, fontFamily: C.monoFont, fontSize: '11px', marginTop: '2px', flexShrink: 0 }}>{i + 1}.</span>
							<span style={{ minWidth: 0, wordBreak: 'break-word' }}>{c}</span>
						</div>
					))}
				</>
			)}
		</div>
	);
};

/** review (start): ラウンドのレビューの区切り */
const ReviewStartRow = ({ data, roleName }: { data: Extract<CloudReviewEventData, { status: 'start' }>; roleName: string }) => {
	const { t } = useTranslation();
	return (
		<div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, marginTop: '10px', padding: '0 2px', fontSize: '12px' }}>
			<Target size={12} style={{ color: C.accent, flexShrink: 0 }} />
			<span style={{ color: C.fg, fontWeight: 600, flexShrink: 0 }}>{t('cloudAgents.goal.reviewing').replace('{round}', String(data.round))}</span>
			<RoleChip role={data.role || 'reviewer'} name={roleName} />
			{data.model && <span title={data.model} style={{ color: C.fgMuted, fontSize: '11px', flex: '0 2 auto', minWidth: '30px', ...ellipsis }}>({data.model})</span>}
			<span style={{ flex: 1, minWidth: '16px', height: '1px', background: C.border }} />
		</div>
	);
};

/** review (done): 条件ごとの ✅ / ❌ と、次にどうなるか。止まっているときは「次のラウンドへ進む」 */
const ReviewCard = ({ data, onContinue, continueBusy }: {
	data: Extract<CloudReviewEventData, { status: 'done' }>;
	/** 確認待ちのまま最新のレビューなら、次のラウンドへ進めるボタンを出す */
	onContinue?: () => void;
	continueBusy?: boolean;
}) => {
	const { t } = useTranslation();
	const criteria = Array.isArray(data?.criteria) ? data.criteria : [];
	const max = typeof data?.maxRounds === 'number' ? data.maxRounds : undefined;
	const round = Number(data?.round) || 1;
	const outcome =
		data.next === 'achieved' ? t('cloudAgents.goal.next.achieved').replace('{round}', String(round))
			: data.next === 'continue' ? t('cloudAgents.goal.next.continue').replace('{next}', String(round + 1)).replace('{max}', String(max ?? '?'))
				: data.next === 'paused' ? t('cloudAgents.goal.next.paused').replace('{round}', String(round)).replace('{max}', String(max ?? '?'))
					: t('cloudAgents.goal.next.limit').replace('{round}', String(round));
	const color = data.next === 'achieved' ? C.success : data.next === 'limit' ? C.error : C.warning;
	return (
		<div style={{ border: `1px solid ${tint(color, 45)}`, borderRadius: '8px', padding: '8px 10px', display: 'flex', flexDirection: 'column', gap: '5px', background: C.bgSide }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 600, color: C.fgMuted }}>
				<Target size={12} />
				{t('cloudAgents.goal.check')}
				<span style={{ fontWeight: 400 }}>· {t('cloudAgents.goal.round').replace('{round}', String(round))}</span>
			</div>
			{criteria.map(c => (
				<div key={c.index} style={{ display: 'flex', alignItems: 'flex-start', gap: '7px', fontSize: '12.5px', lineHeight: 1.5 }}>
					<span style={{ display: 'inline-flex', marginTop: '3px', flexShrink: 0 }}>
						{c.met ? <CheckCircle2 size={13} style={{ color: C.success }} /> : <XCircle size={13} style={{ color: C.error }} />}
					</span>
					<span style={{ minWidth: 0, wordBreak: 'break-word', color: C.fg }}>
						{c.index}. {c.text}
						{c.reason && <span style={{ color: C.fgMuted }}> — {c.reason}</span>}
					</span>
				</div>
			))}
			{typeof data.summary === 'string' && data.summary.trim() && (
				<div className='oca-md' style={{ fontSize: '12.5px', lineHeight: 1.55, color: C.fg }}>
					<ChatMarkdownRender string={data.summary} chatMessageLocation={undefined} isApplyEnabled={false} isLinkDetectionEnabled={false} />
				</div>
			)}
			<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 600, color }}>
				{data.next === 'achieved' ? <CheckCircle2 size={13} /> : data.next === 'limit' ? <XCircle size={13} /> : <Repeat size={13} />}
				{outcome}
			</div>
			{onContinue && (
				<div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
					<button type='button' disabled={continueBusy} onClick={onContinue} style={buttonStyle('primary', continueBusy)}>
						{continueBusy ? <Spinner size={11} /> : <Repeat size={12} />}
						{t('cloudAgents.goal.continue')}
					</button>
					<span style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.4 }}>{t('cloudAgents.goal.continueHint')}</span>
				</div>
			)}
		</div>
	);
};

// --- 承認モード (coder 以外のロールの .division ファイルを、編集してから承認 / 差し戻す) ---

/** approval イベント: 「REVIEW.md を承認 (編集あり)」/「差し戻し: フィードバック」 */
const ApprovalEventRow = ({ data }: { data: CloudApprovalEventData }) => {
	const { t } = useTranslation();
	const file = String(data?.file ?? '').split('/').pop() || String(data?.file ?? '');
	const revised = data?.status === 'revised';
	return (
		<div style={{ display: 'flex', alignItems: 'flex-start', gap: '7px', minWidth: 0, padding: '2px 6px', fontSize: '12px' }}>
			<span style={{ display: 'inline-flex', marginTop: '2px', flexShrink: 0 }}>
				{revised ? <CornerUpLeft size={13} style={{ color: C.warning }} /> : <ClipboardCheck size={13} style={{ color: C.success }} />}
			</span>
			<div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
				<span style={{ color: C.fgMuted, fontSize: '11.5px' }}>
					{t(revised ? 'cloudAgents.approval.revisedLine' : 'cloudAgents.approval.approvedLine').replace('{file}', file)}
					{data?.edited && <span style={{ marginLeft: '6px', color: C.accent }}>({t('cloudAgents.approval.editedTag')})</span>}
				</span>
				{revised && data?.feedback && (
					<span style={{ color: C.fg, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{data.feedback}</span>
				)}
			</div>
		</div>
	);
};

// --- 文書の一部を、その文書を書くロールの AI で直す (提案を見比べて適用したときだけ変わる) ---

const AI_EDIT_PREVIEW_CHARS = 2000;
const clipForPreview = (s: string) => (s.length > AI_EDIT_PREVIEW_CHARS ? `${s.slice(0, AI_EDIT_PREVIEW_CHARS)}… (${s.length})` : s);

const AiEditBox = ({ value, selection, busy: outerBusy, aiEdit, onApply }: {
	value: string;
	selection: { start: number; end: number } | null;
	busy?: boolean;
	aiEdit: (req: Omit<CloudDocumentAiEditRequest, 'path'>) => Promise<{ proposal: CloudDocumentAiEditProposal } | { error: string }>;
	onApply: (next: string) => void;
}) => {
	const { t } = useTranslation();
	const [instruction, setInstruction] = useState('');
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [proposal, setProposal] = useState<CloudDocumentAiEditProposal | null>(null);
	const range = selection && selection.end > selection.start && selection.end <= value.length ? selection : null;

	const ask = async () => {
		if (!range || !instruction.trim() || busy) return;
		setBusy(true);
		setError(null);
		setProposal(null);
		const res = await aiEdit({ start: range.start, end: range.end, selected: value.slice(range.start, range.end), instruction: instruction.trim(), content: value });
		setBusy(false);
		if ('error' in res) setError(res.error);
		else setProposal(res.proposal);
	};
	const apply = () => {
		if (!proposal) return;
		const next = applyCloudDocumentAiEdit(value, proposal);
		if (next === null) {
			setError(t('cloudAgents.aiEdit.stale'));
			setProposal(null);
			return;
		}
		onApply(next);
		setProposal(null);
		setInstruction('');
	};
	const block = (text: string, tone: 'removed' | 'added'): React.ReactNode => (
		<pre style={{
			margin: 0, padding: '6px 8px', borderRadius: '5px', maxHeight: '200px', overflowY: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word',
			fontFamily: C.monoFont, fontSize: '11.5px', lineHeight: 1.5, color: C.fg,
			background: tint(tone === 'removed' ? C.error : C.success, 10), textDecoration: tone === 'removed' ? 'line-through' : undefined,
		}}>{clipForPreview(text) || (tone === 'removed' ? '(—)' : t('cloudAgents.aiEdit.deleted'))}</pre>
	);

	return (
		<div style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: '8px', borderRadius: '6px', border: `1px solid ${tint(C.accent, 35)}`, background: tint(C.accent, 4) }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 600, color: C.fg }}>
				<Sparkles size={13} style={{ color: C.accent }} />
				{proposal ? t('cloudAgents.aiEdit.proposalTitle').replace('{role}', proposal.roleName) : t('cloudAgents.aiEdit.title')}
				{proposal?.model && <span style={{ fontWeight: 400, color: C.fgMuted, fontSize: '11px' }}>{proposal.model}</span>}
			</div>
			{proposal ? (
				<>
					<span style={{ fontSize: '11px', color: C.fgMuted }}>{t('cloudAgents.aiEdit.before')}</span>
					{block(proposal.original, 'removed')}
					<span style={{ fontSize: '11px', color: C.fgMuted }}>{t('cloudAgents.aiEdit.after')}</span>
					{block(proposal.replacement, 'added')}
					<span style={{ fontSize: '11px', color: C.fgMuted }}>{t('cloudAgents.aiEdit.applyHint')}</span>
				</>
			) : (
				<>
					<span style={{ fontSize: '11.5px', color: C.fgMuted }}>
						{range ? t('cloudAgents.aiEdit.selected').replace('{n}', String(range.end - range.start)) : t('cloudAgents.aiEdit.selectHint')}
					</span>
					<textarea
						value={instruction}
						onChange={e => setInstruction(e.target.value)}
						onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void ask(); } }}
						placeholder={t('cloudAgents.aiEdit.placeholder')}
						rows={2}
						disabled={busy}
						style={{ ...inputStyle, resize: 'vertical' }}
					/>
				</>
			)}
			{error && <div style={{ fontSize: '12px', color: C.error, whiteSpace: 'pre-wrap' }}>{error}</div>}
			<div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px', flexWrap: 'wrap' }}>
				{proposal ? (
					<>
						<button type='button' disabled={busy} onClick={() => setProposal(null)} style={buttonStyle('secondary', busy)}>{t('cloudAgents.aiEdit.discard')}</button>
						<button type='button' disabled={busy || !range} onClick={() => { void ask(); }} style={buttonStyle('secondary', busy || !range)}>
							{busy ? <Spinner size={11} /> : <RefreshCw size={12} />}{t('cloudAgents.aiEdit.retry')}
						</button>
						<button type='button' disabled={busy || !!outerBusy} onClick={apply} style={buttonStyle('primary', busy || !!outerBusy)}>
							<CheckCircle2 size={12} />{t('cloudAgents.aiEdit.apply')}
						</button>
					</>
				) : (
					<button type='button' disabled={busy || !!outerBusy || !range || !instruction.trim()} onClick={() => { void ask(); }} style={buttonStyle('primary', busy || !!outerBusy || !range || !instruction.trim())}>
						{busy ? <Spinner size={11} /> : <Sparkles size={12} />}{t('cloudAgents.aiEdit.ask')}
					</button>
				)}
			</div>
		</div>
	);
};

// --- 危険なコマンドの承認 (IDE と同じ規則。どのセッションでも、実行する前に止まる) ---

/** command_approval イベント: 「承認待ち: 理由」+ コマンド / 「実行を許可」/「拒否: メモ」 */
const CommandApprovalEventRow = ({ data, roleName }: { data: CloudCommandApprovalEventData; roleName?: string }) => {
	const { t } = useTranslation();
	const pending = data?.status === 'pending';
	const denied = data?.status === 'denied';
	const icon = pending
		? <ShieldAlert size={13} style={{ color: C.warning }} />
		: denied ? <ShieldX size={13} style={{ color: C.error }} /> : <ShieldCheck size={13} style={{ color: C.success }} />;
	const line = pending
		? t('cloudAgents.command.requestedLine').replace('{reason}', String((data as { reason?: string }).reason ?? ''))
		: t(denied ? 'cloudAgents.command.deniedLine' : 'cloudAgents.command.approvedLine');
	const feedback = !pending ? (data as { feedback?: string }).feedback : undefined;
	return (
		<div style={{ display: 'flex', alignItems: 'flex-start', gap: '7px', minWidth: 0, padding: '2px 6px', fontSize: '12px' }}>
			<span style={{ display: 'inline-flex', marginTop: '2px', flexShrink: 0 }}>{icon}</span>
			<div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
				<span style={{ color: C.fgMuted, fontSize: '11.5px' }}>
					{roleName && <span style={{ marginRight: '6px' }}>{roleName}:</span>}
					{line}
				</span>
				{pending && data.command && (
					<code style={{ fontFamily: C.monoFont, fontSize: '11.5px', color: C.fg, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>{data.command}</code>
				)}
				{feedback && <span style={{ color: C.fg, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{feedback}</span>}
			</div>
		</div>
	);
};

/** 承認待ちのコマンドのカード: 内容と理由を見せて、実行を許可 / 拒否 (メモは任意。エージェントに伝わる) */
const CommandApprovalCard = ({ session, command }: { session: CloudSession; command: CloudPendingCommandApproval }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	const approvalState = state.approvalById[session.id];
	const submitting = !!approvalState?.submitting;
	const [feedback, setFeedback] = useState('');
	useEffect(() => { setFeedback(''); }, [command.requestSeq]);
	const busy = submitting || !state.isLoggedIn;
	const resolve = async (action: 'approve' | 'deny') => {
		const ok = await cloudAgentService.resolveCommandApproval(session.id, { requestSeq: command.requestSeq, action, ...(action === 'deny' ? { feedback } : {}) });
		if (ok) setFeedback('');
	};
	return (
		<div style={{ border: `1px solid ${tint(C.warning, 45)}`, borderRadius: '8px', padding: '10px', display: 'flex', flexDirection: 'column', gap: '8px', background: tint(C.warning, 5) }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0 }}>
				<ShieldAlert size={14} style={{ color: C.warning, flexShrink: 0 }} />
				<span style={{ fontSize: '12.5px', fontWeight: 600, color: C.fg, minWidth: 0, ...ellipsis }}>{t('cloudAgents.command.title')}</span>
				<span style={{ flex: 1 }} />
				{command.role && <RoleChip role={command.role} name={command.role} />}
			</div>
			<div style={{ fontSize: '11.5px', color: C.warning }}>{t('cloudAgents.command.reason').replace('{reason}', command.reason)}</div>
			<pre style={{ margin: 0, fontFamily: C.monoFont, fontSize: '12px', lineHeight: 1.5, color: C.fg, whiteSpace: 'pre-wrap', wordBreak: 'break-all', maxHeight: '260px', overflowY: 'auto', padding: '8px 10px', borderRadius: '6px', border: `1px solid ${C.border}`, background: C.bgInput }}>
				{command.command}
			</pre>
			<textarea
				value={feedback}
				onChange={e => setFeedback(e.target.value)}
				placeholder={t('cloudAgents.command.feedbackPlaceholder')}
				rows={2}
				style={{ ...inputStyle, resize: 'vertical' }}
			/>
			{approvalState?.error && (
				<div style={{ display: 'flex', gap: '6px', fontSize: '12px', color: C.error }}>
					<AlertTriangle size={13} style={{ marginTop: '2px', flexShrink: 0 }} />
					<span style={{ whiteSpace: 'pre-wrap' }}>{approvalState.error}</span>
				</div>
			)}
			<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', flexWrap: 'wrap' }}>
				<button type='button' disabled={busy} title={t('cloudAgents.command.denyHint')} onClick={() => { void resolve('deny'); }} style={buttonStyle('secondary', busy)}>
					<ShieldX size={12} />
					{t('cloudAgents.command.deny')}
				</button>
				<button type='button' disabled={busy} onClick={() => { void resolve('approve'); }} style={buttonStyle('primary', busy)}>
					{submitting ? <Spinner size={11} /> : <ShieldCheck size={12} />}
					{t('cloudAgents.command.approve')}
				</button>
			</div>
		</div>
	);
};

/** The sandbox's workflow file: the leader's proposal is shown (and edited) as this file, like the local run */
const WORKFLOW_DOCUMENT = '.division/workflow.json';

/** 承認待ちのカード: 成果物を読み込み、その場で編集して承認 / フィードバックを付けて差し戻す */
const ApprovalCard = ({ session }: { session: CloudSession }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	const approvalState = state.approvalById[session.id];
	const approval = approvalState?.approval;
	const submitting = !!approvalState?.submitting;
	// The workflow proposal's diagram follows this file (a new URI each render would reload it every time)
	const workflowUri = useMemo(() => cloudAgentService.documentUri(session.id, WORKFLOW_DOCUMENT), [cloudAgentService, session.id]);

	// 承認待ちになるたび (lastSeq が進むたび) に取り直す
	useEffect(() => {
		if (session.status === 'awaiting_approval') void cloudAgentService.loadApproval(session.id);
	}, [cloudAgentService, session.id, session.status, session.lastSeq]);

	// 編集中の内容は承認待ちの成果物 (taskSeq) ごと。別の成果物に変わったら読み込んだ内容から始める
	const [draft, setDraft] = useState<{ taskSeq: number; content: string } | null>(null);
	const [feedback, setFeedback] = useState('');
	const [mode, setMode] = useState<'edit' | 'preview'>('preview');
	/** The part of the result selected in the code view (for an AI edit) */
	const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
	const original = approval?.content ?? null;
	const editable = !!approval && original !== null;
	const content = draft && approval && draft.taskSeq === approval.taskSeq ? draft.content : (original ?? '');
	const edited = editable && content !== original;
	const isHtml = !!approval?.file.toLowerCase().endsWith('.html');
	// The workbench cannot draw a page itself (no frames under its Trusted Types policy): a design page is
	// shown in Design mode (the Orchestra Design editor), where it can also be edited visually.
	const openDesign = () => { if (approval) void cloudAgentService.openDocument(session.id, approval.file); };
	useEffect(() => { setFeedback(''); setMode('preview'); }, [approval?.taskSeq]);

	if (session.status !== 'awaiting_approval') return null;
	if (approvalState?.command) return <CommandApprovalCard session={session} command={approvalState.command} />;
	const proposal = approvalState?.workflowProposal;
	if (!approval && proposal) {
		// Leader が計画をワークフロー図にした: 図で確認・編集して承認 / 差し戻す
		return (
			<div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
				<WorkflowReview
					key={proposal.proposalSeq}
					workflow={proposal.workflow}
					// Like the local run: the diagram is the sandbox's .division/workflow.json (edits are written to it,
					// and the file edited in the editor shows here); approving runs what it shows.
					fileUri={workflowUri}
					status='pending'
					roleOptions={[...new Set(proposal.workflow.nodes.map(n => n.data.role).filter((r): r is string => !!r))]}
					busy={!!approvalState?.submitting || !state.isLoggedIn}
					onApprove={(workflow) => { void cloudAgentService.resolveWorkflowProposal(session.id, { proposalSeq: proposal.proposalSeq, action: 'approve', ...(workflow ? { workflow } : {}) }); }}
					onRevise={(feedback) => { void cloudAgentService.resolveWorkflowProposal(session.id, { proposalSeq: proposal.proposalSeq, action: 'revise', feedback }); }}
				/>
				{approvalState?.error && <div style={{ fontSize: '12px', color: C.error }}>{approvalState.error}</div>}
			</div>
		);
	}
	if (!approval) {
		return (
			<div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12px', color: approvalState?.error ? C.error : C.fgMuted, padding: '2px 6px' }}>
				{approvalState?.error ? <AlertTriangle size={13} /> : <Spinner />}
				<span style={{ minWidth: 0 }}>{approvalState?.error ?? t('cloudAgents.approval.loading')}</span>
			</div>
		);
	}

	const resolve = async (action: 'approve' | 'revise') => {
		const ok = await cloudAgentService.resolveApproval(session.id, {
			taskSeq: approval.taskSeq,
			action,
			...(edited ? { content } : {}),
			...(action === 'revise' ? { feedback } : {}),
		});
		if (ok) { setDraft(null); setFeedback(''); }
	};
	const busy = submitting || !state.isLoggedIn;

	return (
		<div style={{ border: `1px solid ${tint(C.warning, 45)}`, borderRadius: '8px', padding: '10px', display: 'flex', flexDirection: 'column', gap: '8px', background: tint(C.warning, 5) }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0 }}>
				<ClipboardCheck size={14} style={{ color: C.warning, flexShrink: 0 }} />
				<span style={{ fontSize: '12.5px', fontWeight: 600, color: C.fg, minWidth: 0, ...ellipsis }}>
					{t('cloudAgents.approval.title').replace('{role}', approval.roleName || approval.role)}
				</span>
				<span style={{ flex: 1 }} />
				{editable && (
					<div style={{ display: 'inline-flex', gap: '2px', flexShrink: 0 }}>
						<button type='button' className='oca-chip' data-active={mode === 'preview'} onClick={() => setMode('preview')}>
							{isHtml ? <LayoutTemplate size={12} /> : <FileText size={12} />}{t(isHtml ? 'cloudAgents.design.chip' : 'cloudAgents.approval.preview')}
						</button>
						<button type='button' className='oca-chip' data-active={mode === 'edit'} onClick={() => setMode('edit')}>
							<FilePen size={12} />{t('cloudAgents.approval.edit')}
						</button>
					</div>
				)}
			</div>
			<div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, fontSize: '11.5px', color: C.fgMuted }}>
				<RoleChip role={approval.role} name={approval.roleName || approval.role} />
				{approval.title && <span title={approval.title} style={{ color: C.fg, minWidth: 0, ...ellipsis }}>{approval.title}</span>}
				<span style={{ color: C.fgFaint, flexShrink: 0 }}>·</span>
				<span title={approval.file} style={{ fontFamily: C.monoFont, minWidth: 0, ...ellipsis }}>{approval.file}</span>
				{edited && <span style={{ color: C.accent, flexShrink: 0 }}>{t('cloudAgents.approval.edited')}</span>}
				{edited && (
					<button type='button' className='oca-link' style={{ fontSize: '11px', flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: '3px' }} onClick={() => setDraft(null)}>
						<Undo2 size={11} />{t('cloudAgents.approval.reset')}
					</button>
				)}
			</div>
			{!editable ? (
				<div style={{ fontSize: '12px', color: C.warning }}>{t(approval.tooLarge ? 'cloudAgents.approval.tooLarge' : 'cloudAgents.approval.missing')}</div>
			) : mode === 'preview' && isHtml ? (
				<div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', padding: '10px', borderRadius: '6px', border: `1px solid ${C.border}`, background: C.bgInput }}>
					<LayoutTemplate size={16} style={{ color: C.success, flexShrink: 0 }} />
					<span style={{ flex: '1 1 200px', fontSize: '12px', color: C.fgMuted, lineHeight: 1.5 }}>{t('cloudAgents.design.approvalHint')}</span>
					<button type='button' onClick={openDesign} style={buttonStyle('primary', false)}>
						<LayoutTemplate size={12} />{t('cloudAgents.design.open')}
					</button>
				</div>
			) : mode === 'preview' ? (
				<div className='oca-md' style={{ fontSize: '12.5px', lineHeight: 1.6, color: C.fg, maxHeight: '420px', overflowY: 'auto', padding: '8px 10px', borderRadius: '6px', border: `1px solid ${C.border}`, background: C.bgInput }}>
					<ChatMarkdownRender string={content} chatMessageLocation={undefined} isApplyEnabled={false} isLinkDetectionEnabled={false} />
				</div>
			) : (
				<>
					<textarea
						value={content}
						onChange={e => setDraft({ taskSeq: approval.taskSeq, content: e.target.value })}
						onSelect={e => setSelection({ start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd })}
						spellCheck={false}
						style={{ ...inputStyle, minHeight: '260px', maxHeight: '520px', resize: 'vertical', fontFamily: C.monoFont, fontSize: '12px', lineHeight: 1.5 }}
					/>
					<AiEditBox
						value={content}
						selection={selection}
						busy={busy}
						aiEdit={req => cloudAgentService.aiEditDocument(session.id, { ...req, path: approval.file })}
						onApply={next => { setSelection(null); setDraft({ taskSeq: approval.taskSeq, content: next }); }}
					/>
				</>
			)}
			<textarea
				value={feedback}
				onChange={e => setFeedback(e.target.value)}
				placeholder={t('cloudAgents.approval.feedbackPlaceholder')}
				rows={2}
				style={{ ...inputStyle, resize: 'vertical' }}
			/>
			{approvalState?.error && (
				<div style={{ display: 'flex', gap: '6px', fontSize: '12px', color: C.error }}>
					<AlertTriangle size={13} style={{ marginTop: '2px', flexShrink: 0 }} />
					<span style={{ whiteSpace: 'pre-wrap' }}>{approvalState.error}</span>
				</div>
			)}
			<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '6px', flexWrap: 'wrap' }}>
				<button
					type='button'
					disabled={busy || !feedback.trim()}
					title={t('cloudAgents.approval.reviseHint')}
					onClick={() => { void resolve('revise'); }}
					style={buttonStyle('secondary', busy || !feedback.trim())}
				>
					<CornerUpLeft size={12} />
					{t('cloudAgents.approval.revise')}
				</button>
				<button type='button' disabled={busy} onClick={() => { void resolve('approve'); }} style={buttonStyle('primary', busy)}>
					{submitting ? <Spinner size={11} /> : <CheckCircle2 size={12} />}
					{t(edited ? 'cloudAgents.approval.approveEdited' : 'cloudAgents.approval.approve')}
				</button>
			</div>
		</div>
	);
};

/** ユーザーメッセージの吹き出しの背景 (文字色を 7% 混ぜる。ローカルの会話と同じ) */
const USER_BUBBLE_BG = 'color-mix(in srgb, var(--void-fg-1) 7%, transparent)';

const EventView = ({ event, onReview, division, active, onContinueGoal, continueBusy, latestAgentPlan, onOpenDesign }: {
	event: CloudSessionEvent;
	/** デザインを Design モードで開く */
	onOpenDesign?: () => void;
	/** このイベントがエージェントの最新の計画 (update_plan) */
	latestAgentPlan?: boolean;
	onReview: () => void;
	/** Division Project モードの計画とタスクの進み具合 (plan / task / role 付きの発言の表示に使う) */
	division?: DivisionInfo;
	/** セッションが動いている (計画の「作業中」をくるくるにする) */
	active?: boolean;
	/** このイベントが確認待ちのレビューなら、次のラウンドへ進める */
	onContinueGoal?: () => void;
	continueBusy?: boolean;
}) => {
	const { t } = useTranslation();
	const data = event.data ?? {};
	switch (event.type) {
		case 'user':
			return (
				<div style={{
					// 右寄せの、枠のない吹き出し (ローカルの会話のユーザーメッセージと同じ寸法と色)
					// 前の発言・ツールとは間を空けて、ターンの区切りが一目で分かるようにする
					alignSelf: 'flex-end', maxWidth: '85%', margin: '14px 0 6px',
					padding: '8px 14px', borderRadius: '16px',
					background: USER_BUBBLE_BG, color: C.fg,
					fontSize: '13.5px', lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
				}}>
					{String(data.text ?? '')}
				</div>
			);
		case 'assistant': {
			const text = typeof data.text === 'string' ? data.text.trim() : '';
			if (!text) return null;
			// Division Project モードでは、どのロールの発言かを小さなチップで横に出す (目標ループのレビュアーも)
			const role = typeof data.role === 'string' && data.role ? data.role : data.phase === 'review' ? 'reviewer' : '';
			return (
				<div className='oca-md' style={{ fontSize: '13.5px', lineHeight: 1.65, color: C.fg, padding: '0 2px', margin: '4px 0' }}>
					{role && (
						<span style={{ float: 'left', margin: '2px 7px 0 0', display: 'inline-flex' }}>
							<RoleChip role={role} name={division?.roleNames.get(role) || (data.phase === 'review' ? t('cloudAgents.goal.reviewer') : role)} />
						</span>
					)}
					<ChatMarkdownRender string={text} chatMessageLocation={undefined} isApplyEnabled={false} isLinkDetectionEnabled={false} />
					{role && <div style={{ clear: 'both' }} />}
				</div>
			);
		}
		case 'plan':
			return <PlanCard data={data as CloudPlanEventData} progress={division?.progressByPlan.get(event.seq)} active={!!active} />;
		case 'task':
			return <TaskEventRow data={data as CloudTaskEventData} position={division?.positionByTask.get(event.seq)} onOpenDesign={onOpenDesign} />;
		case 'approval':
			return <ApprovalEventRow data={data as CloudApprovalEventData} />;
		case 'command_approval': {
			const role = typeof data.role === 'string' && data.role ? data.role : '';
			return <CommandApprovalEventRow data={data as CloudCommandApprovalEventData} roleName={role ? division?.roleNames.get(role) || role : undefined} />;
		}
		case 'workflow': {
			// Leader が計画をワークフロー図にした (承認モード)
			const workflow = normalizeWorkflow(data.workflow);
			if (!workflow) return null;
			return (
				<div style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: '0 6px' }}>
					<div style={{ fontSize: '12px', color: C.fgMuted }}>Leader のワークフロー案{data.leaderModel ? ` (${String(data.leaderModel)})` : ''}</div>
					<WorkflowDiagram workflow={workflow} roleNames={division ? Object.fromEntries(division.roleNames) : undefined} />
				</div>
			);
		}
		case 'workflow_review':
			return (
				<div style={{ fontSize: '11.5px', color: C.fgMuted, padding: '0 6px', whiteSpace: 'pre-wrap' }}>
					{data.status === 'approved'
						? `ワークフローを承認しました${data.edited ? ' (図で編集)' : ''}`
						: `ワークフローを差し戻しました: ${String(data.feedback ?? '')}`}
				</div>
			);
		case 'tool': {
			const agentPlan = agentPlanOf(data);
			if (agentPlan) return <AgentPlanCard plan={agentPlan.plan} explanation={agentPlan.explanation} latest={!!latestAgentPlan} active={!!active} />;
			return <ToolRow data={data} />;
		}
		case 'status': {
			const status = data.status as CloudSessionStatus | undefined;
			const text = `${status ? t('cloudAgents.transcript.status').replace('{status}', t(statusKey(status))) : ''}${data.message ? `${status ? ' — ' : ''}${data.message}` : ''}`;
			if (!text) return null;
			return (
				<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: C.fgMuted, padding: '0 6px' }}>
					<span style={{ width: '5px', height: '5px', borderRadius: '50%', background: status ? statusColor[status] : C.fgMuted, flexShrink: 0 }} />
					<span style={{ minWidth: 0, ...ellipsis }} title={text}>{text}</span>
				</div>
			);
		}
		case 'error':
			return (
				<div style={{
					display: 'flex', gap: '6px', alignItems: 'flex-start', fontSize: '12px', color: C.error,
					whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: '6px 10px', borderRadius: '6px',
					background: tint(C.error, 8), border: `1px solid ${tint(C.error, 30)}`,
				}}>
					<AlertTriangle size={13} style={{ marginTop: '2px', flexShrink: 0 }} />
					<span style={{ color: C.fg }}>{String(data.message ?? '')}</span>
				</div>
			);
		case 'done':
			return <CompletionCard data={data} onReview={onReview} />;
		case 'pull_request':
			return <PullRequestEventCard data={data as CloudPullRequestEventData} />;
		case 'goal':
			return <GoalCard data={data as CloudGoalEventData} />;
		case 'compaction': {
			const role = typeof data.role === 'string' && data.role ? data.role : data.phase === 'review' ? 'reviewer' : '';
			return <CompactionRow data={data} roleName={role ? division?.roleNames.get(role) || (data.phase === 'review' ? t('cloudAgents.goal.reviewer') : role) : undefined} />;
		}
		case 'review':
			return data.status === 'start'
				? <ReviewStartRow data={data} roleName={division?.roleNames.get(data.role || 'reviewer') || t('cloudAgents.goal.reviewer')} />
				: data.status === 'done' ? <ReviewCard data={data} onContinue={onContinueGoal} continueBusy={continueBusy} /> : null;
		default:
			return null;
	}
};

type StreamItem =
	| { kind: 'event'; key: string; event: CloudSessionEvent }
	| { kind: 'tools'; key: string; events: CloudSessionEvent[] };

/**
 * done イベント自体には変更ファイル数が無い (サーバーは直後の status: idle イベントとセッションに載せる)。
 * 直後の status イベントから補い、まだ届いていない最新のものはセッションの値を使う。
 */
const withChangedFiles = (events: CloudSessionEvent[], sessionChangedFiles: number): CloudSessionEvent[] => {
	const lastDoneIdx = events.map(e => e.type).lastIndexOf('done');
	return events.map((ev, i) => {
		if (ev.type !== 'done' || typeof ev.data?.changedFiles === 'number') return ev;
		let changedFiles: number | undefined;
		for (let j = i + 1; j < events.length; j++) {
			if (events[j].type === 'user') break;
			if (events[j].type === 'status' && typeof events[j].data?.changedFiles === 'number') { changedFiles = events[j].data.changedFiles; break; }
		}
		if (changedFiles === undefined && i === lastDoneIdx) changedFiles = sessionChangedFiles;
		return changedFiles === undefined ? ev : { ...ev, data: { ...ev.data, changedFiles } };
	});
};

/** イベント列 → 表示する行。続けて実行された調べもの (読み込み・一覧・検索) は 1 行にまとめる */
const buildStreamItems = (events: CloudSessionEvent[]): StreamItem[] => {
	const items: StreamItem[] = [];
	let group: CloudSessionEvent[] = [];
	const flush = () => {
		if (group.length === 1) items.push({ kind: 'event', key: `e${group[0].seq}`, event: group[0] });
		else if (group.length > 1) items.push({ kind: 'tools', key: `g${group[0].seq}`, events: group });
		group = [];
	};
	for (const ev of events) {
		// 本文のない発言 (ツール呼び出しだけ) は表示しない。直後の tool イベントが同じ内容を出す
		if (ev.type === 'assistant' && !(typeof ev.data?.text === 'string' && ev.data.text.trim())) continue;
		if (ev.type === 'tool' && isExploreKind(toolKindOf(String(ev.data?.name ?? '')))) {
			group.push(ev);
			continue;
		}
		flush();
		items.push({ kind: 'event', key: `e${ev.seq}`, event: ev });
	}
	flush();
	return items;
};

const Stream = ({ session, events, onReview, footer }: {
	session: CloudSession;
	events: CloudSessionEvent[] | undefined;
	onReview: () => void;
	/** Shown after the last event (the pull request card) */
	footer?: React.ReactNode;
}) => {
	const { t } = useTranslation();
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const stickToBottom = useRef(true);
	const [atBottom, setAtBottom] = useState(true);
	const items = useMemo(() => buildStreamItems(withChangedFiles(events ?? [], session.changedFiles)), [events, session.changedFiles]);
	const division = useMemo(() => buildDivisionInfo(events ?? []), [events]);
	// エージェントの最新の計画 (update_plan)。これだけ開いて出し、前の更新は畳む
	const latestAgentPlanSeq = useMemo(() => {
		const list = events ?? [];
		for (let i = list.length - 1; i >= 0; i--) if (list[i].type === 'tool' && agentPlanOf(list[i].data)) return list[i].seq;
		return null;
	}, [events]);
	const lastSeq = events?.length ? events[events.length - 1].seq : -1;
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	// 目標ループが「毎回確認」で止まっている: 最後のレビューに「次のラウンドへ進む」を出す
	const pausedReviewSeq = useMemo(() => {
		if (!events || !pausedGoalReview(events)) return null;
		for (let i = events.length - 1; i >= 0; i--) if (events[i].type === 'review' && events[i].data?.status === 'done') return events[i].seq;
		return null;
	}, [events]);
	const canContinueGoal = pausedReviewSeq !== null && !isCloudSessionActive(session.status) && state.isLoggedIn;
	const continueGoal = useCallback(() => { void cloudAgentService.sendMessage(session.id, '', { continueGoal: true }); }, [cloudAgentService, session.id]);

	const contentRef = useRef<HTMLDivElement | null>(null);
	const lastScrollTop = useRef(0);
	const scrollToBottom = useCallback(() => {
		const el = scrollRef.current;
		if (el) el.scrollTop = el.scrollHeight;
		stickToBottom.current = true;
		setAtBottom(true);
	}, []);
	const stick = useCallback(() => {
		const el = scrollRef.current;
		if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
	}, []);

	// セッションを切り替えた / 指示を送った (ユーザーのイベントが増えた) / 再開した: 一番下 (最新) から追いかける
	const userCount = useMemo(() => (events ?? []).filter(e => e.type === 'user').length, [events]);
	useLayoutEffect(() => { scrollToBottom(); }, [session.id, userCount, scrollToBottom]);
	useLayoutEffect(() => { if (session.status === 'running') scrollToBottom(); }, [session.status, scrollToBottom]);
	// 既定で常に最新を表示する。描画のたびと、高さが変わったとき (コードブロック・図・カードの開閉・パネルの大きさ) に一番下へ。
	// 止まるのは利用者が自分で上へスクロールしたときだけ
	useLayoutEffect(() => { stick(); });
	useEffect(() => {
		const observer = new ResizeObserver(() => stick());
		if (contentRef.current) observer.observe(contentRef.current);
		if (scrollRef.current) observer.observe(scrollRef.current);
		return () => observer.disconnect();
	}, [stick]);
	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const onWheel = (e: WheelEvent) => { if (e.deltaY < 0) { stickToBottom.current = false; setAtBottom(false); } };
		const onKey = (e: KeyboardEvent) => { if (['ArrowUp', 'PageUp', 'Home'].includes(e.key)) stickToBottom.current = false; };
		el.addEventListener('wheel', onWheel, { passive: true });
		el.addEventListener('keydown', onKey);
		return () => { el.removeEventListener('wheel', onWheel); el.removeEventListener('keydown', onKey); };
	}, []);

	const active = isCloudSessionActive(session.status);
	// エラーで止まった: 「続ける」で、止まったところから (失敗したタスクの途中から) 再開する
	const canResume = session.status === 'failed' && state.isLoggedIn && !!events?.length;
	const resuming = !!state.sendingById[session.id];

	return (
		<div style={{ flex: 1, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}>
			<div
				ref={scrollRef}
				onScroll={e => {
					// 一番下の近くに戻ったら、また追いかける (離れるのはホイール・キー・スクロールバーで上へ動かしたとき)
					const el = e.currentTarget;
					const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
					if (bottom) stickToBottom.current = true;
					else if (!stickToBottom.current || el.scrollTop < lastScrollTop.current) stickToBottom.current = false;
					lastScrollTop.current = el.scrollTop;
					const shown = stickToBottom.current || bottom;
					if (shown !== atBottom) setAtBottom(shown);
				}}
				// 余白と列の幅はローカルの会話と同じ (実行環境を切り替えても、文字の左右の端が動かない)
				style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 20px 12px', boxSizing: 'border-box' }}
			>
				<div ref={contentRef} style={{ ...conversationColumnStyle, display: 'flex', flexDirection: 'column', gap: '5px' }}>
					{events === undefined ? (
						<div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: C.fgMuted }}><Spinner /> {t('cloudAgents.transcript.loading')}</div>
					) : events.length === 0 ? (
						<>
							{/* イベントが来る前でも、最初の指示は見せておく */}
							<EventView event={{ seq: -1, type: 'user', data: { text: session.prompt }, createdAt: session.createdAt }} onReview={onReview} />
							{!active && <div style={{ fontSize: '12px', color: C.fgMuted }}>{t('cloudAgents.transcript.empty')}</div>}
						</>
					) : items.map(item => item.kind === 'tools'
						? <ToolGroupRow key={item.key} events={item.events} />
						: <EventView
							key={item.key}
							event={item.event}
							onReview={onReview}
							division={division}
							active={active}
							latestAgentPlan={item.event.seq === latestAgentPlanSeq}
							onContinueGoal={canContinueGoal && item.event.seq === pausedReviewSeq ? continueGoal : undefined}
							continueBusy={!!state.sendingById[session.id]}
							onOpenDesign={() => { void cloudAgentService.openDesign(session.id); }}
						/>)}
					{events !== undefined && <ApprovalCard session={session} />}
					{events !== undefined && footer}
					{active && (
						<div style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12px', color: C.fgMuted, padding: '2px 6px' }}>
							<AiLoading size={15} label={t('cloudAgents.transcript.working')} />
							{session.status === 'running' ? t('cloudAgents.transcript.working') : t('cloudAgents.conversation.preparing')}
						</div>
					)}
					{session.status === 'failed' && session.errorMsg && !events?.some(e => e.type === 'error') && (
						<div style={{ display: 'flex', gap: '6px', fontSize: '12px', color: C.error, padding: '0 6px' }}>
							<AlertTriangle size={13} style={{ marginTop: '2px', flexShrink: 0 }} />
							<span style={{ whiteSpace: 'pre-wrap' }}>{session.errorMsg}</span>
						</div>
					)}
					{canResume && (
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '0 6px', flexWrap: 'wrap' }}>
							<button
								type='button'
								disabled={resuming}
								onClick={() => { void cloudAgentService.resume(session.id); }}
								style={{ ...buttonStyle('primary', resuming), padding: '3px 10px' }}
							>
								{resuming ? <Spinner size={11} /> : <RefreshCw size={12} />}
								{t('cloudAgents.resume.button')}
							</button>
							<span style={{ fontSize: '11px', color: C.fgMuted }}>{t('cloudAgents.resume.hint')}</span>
						</div>
					)}
				</div>
			</div>
			{!atBottom && (
				<button
					type='button'
					onClick={scrollToBottom}
					style={{
						position: 'absolute', bottom: '8px', left: '50%', transform: 'translateX(-50%)',
						display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '3px 10px', borderRadius: '12px',
						border: `1px solid ${C.border}`, background: C.bgWidget, color: C.fg, fontSize: '11px', fontFamily: 'inherit',
						cursor: 'pointer', boxShadow: `0 2px 8px ${C.shadow}`,
					}}
				>
					<ArrowDown size={11} />
					{t('cloudAgents.conversation.jumpToLatest')}
				</button>
			)}
		</div>
	);
};

/** 会話の下の入力欄 (追加の指示)。実行中は ■ で止められる */
const FollowUpComposer = ({ session, value, setValue }: { session: CloudSession; value: string; setValue: (v: string) => void }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	const sending = !!state.sendingById[session.id];
	const active = isCloudSessionActive(session.status);
	// 承認待ちの間はサーバーが追加の指示を受け付けない (上のカードで承認 / 差し戻す)
	const awaitingApproval = session.status === 'awaiting_approval';
	const canSend = state.isLoggedIn && !sending && !awaitingApproval && !!value.trim();
	const projectLabelOf = useProjectLabel();
	const modelLabel = sessionModelLabel(session, projectLabelOf(session.projectId), t('cloudAgents.detail.modelDefault'));
	const textareaRef = useRef<HTMLTextAreaElement | null>(null);
	const composerDisabled = !state.isLoggedIn || awaitingApproval;

	// 「入力欄にフォーカスして」(実行環境のスイッチ・Ctrl+L など) には、会話の下の入力欄も応える。番号は「新しいスレッド」の入力欄と共有する
	useEffect(() => {
		if (state.focusFormRequest > lastHandledFocusRequest) {
			lastHandledFocusRequest = state.focusFormRequest;
			textareaRef.current?.focus();
		}
	}, [state.focusFormRequest]);

	const send = async () => {
		if (!canSend) return;
		// /compact はエージェントへの指示ではなく、ここまでの会話の要約の依頼 (Codex と同じ)
		const ok = /^\/compact\s*$/i.test(value.trim())
			? await cloudAgentService.compact(session.id)
			: await cloudAgentService.sendMessage(session.id, value);
		if (ok) setValue('');
	};
	// 目標ループが確認待ち: 書いた内容を追加の指示として次のラウンドへ進める
	const events = state.eventsById[session.id];
	const goalPaused = !active && !!events && !!pausedGoalReview(events);
	const continueGoal = async () => {
		if (!state.isLoggedIn || sending) return;
		const ok = await cloudAgentService.sendMessage(session.id, value, { continueGoal: true });
		if (ok) setValue('');
	};

	// 止まっているセッションに送ると作業が再開する。箱の下に常に出しておくほどではないので、送信ボタンのツールチップで伝える
	const sendTitle = !active && !awaitingApproval && state.isLoggedIn
		? `${t('cloudAgents.followup.send')}\n${t('cloudAgents.followup.restartHint')}`
		: t('cloudAgents.followup.send');

	return (
		<div style={composerWrapperStyle}>
			<div style={conversationColumnStyle}>
				<ComposerBox
					value={value}
					onChange={setValue}
					onSubmit={() => { void send(); }}
					disabled={composerDisabled}
					textareaRef={textareaRef}
					placeholder={!state.isLoggedIn ? t('cloudAgents.followup.loginRequired') : awaitingApproval ? t('cloudAgents.approval.composerHint') : t('cloudAgents.followup.placeholder')}
					toolbar={
						<span title={modelLabel} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', color: C.fgMuted, padding: '0 6px', minWidth: 0 }}>
							<ModelIcon division={isDivisionProjectSession(session)} size={11} />
							<span style={ellipsis}>{modelLabel}</span>
						</span>
					}
					actions={
						<>
							{(active || awaitingApproval) && <StopButton title={t('cloudAgents.composer.stop')} onClick={() => { void cloudAgentService.stop(session.id); }} />}
							<ComposerVoiceButton ownerKey={`followup:${session.id}`} disabled={composerDisabled} onTranscript={text => appendVoiceToComposer(textareaRef, value, setValue, text)} />
							{goalPaused && (
								<button type='button' disabled={!state.isLoggedIn || sending} title={t('cloudAgents.goal.continueHint')} onClick={() => { void continueGoal(); }} style={buttonStyle('secondary', !state.isLoggedIn || sending)}>
									<Repeat size={12} />
									{t('cloudAgents.goal.continue')}
								</button>
							)}
							{(!active || value.trim()) && <SendButton disabled={!canSend} busy={sending} title={sendTitle} onClick={() => { void send(); }} />}
						</>
					}
				/>
			</div>
		</div>
	);
};

// ---------------------------------------------------------------------------
// 文書: サンドボックスの .division (ワークフロー・マーケットリサーチ・仕様書・デザイン・成果物)。ローカルの Division Project と同じく
// エディタで開いて直せる (orchestra-cloud://<id>/.division/…、保存するとサンドボックスに書く)
// ---------------------------------------------------------------------------

const DOCUMENT_KIND_LABEL: Record<CloudDocumentKind, string> = { workflow: 'ワークフロー', 'market-research': 'マーケットリサーチ', specification: '仕様書', design: 'デザイン', output: '成果物' };
const DOCUMENT_KIND_ORDER: CloudDocumentKind[] = ['workflow', 'market-research', 'specification', 'design', 'output'];
const documentIcon = (kind: CloudDocumentKind) => {
	const props = { size: 13, style: { flexShrink: 0 } as React.CSSProperties };
	switch (kind) {
		case 'workflow': return <FileJson {...props} color='var(--vscode-charts-purple, #a371f7)' />;
		case 'market-research': return <BookOpen {...props} color='var(--vscode-charts-blue, #3b82f6)' />;
		case 'specification': return <FileText {...props} color='var(--vscode-charts-purple, #a371f7)' />;
		case 'design': return <LayoutTemplate {...props} color={C.success} />;
		default: return <FileText {...props} color={C.fgMuted} />;
	}
};

const DocumentsMenu = ({ session }: { session: CloudSession }) => {
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const [open, setOpen] = useState(false);
	const [docs, setDocs] = useState<CloudDocument[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const buttonRef = useRef<HTMLButtonElement | null>(null);
	const menuRef = useRef<HTMLDivElement | null>(null);
	useDismiss(open, [menuRef, buttonRef], () => setOpen(false));

	const load = useCallback(async () => {
		setLoading(true);
		const res = await cloudAgentService.listDocuments(session.id);
		setLoading(false);
		if ('error' in res) { setError(res.error); return; }
		setDocs(res.documents);
		setError(null);
	}, [cloudAgentService, session.id]);

	// Opened: read the list, and again whenever the agent moves on (new events) while it is open.
	useEffect(() => { if (open) void load(); }, [open, load, session.lastSeq]);
	useEffect(() => { setOpen(false); setDocs(null); setError(null); }, [session.id]);

	const groups = DOCUMENT_KIND_ORDER.map(kind => ({ kind, docs: (docs ?? []).filter(d => d.kind === kind) })).filter(g => g.docs.length);
	const title = (d: CloudDocument) => {
		const base = (d.kind === 'workflow' || d.kind === 'market-research' || d.kind === 'specification') ? DOCUMENT_KIND_LABEL[d.kind] : d.name.replace(/^design\//, '');
		// A multi-repo session also lists each repository's own .division (<repo>/.division/…)
		const repo = d.path.startsWith('.division/') ? '' : d.path.split('/')[0];
		return repo ? `${repo} · ${base}` : base;
	};
	// The sandbox has no workspace yet while it is being prepared
	const unavailable = session.status === 'provisioning' || session.status === 'uploading';

	return (
		<div style={{ flexShrink: 0 }}>
			<button
				ref={buttonRef}
				type='button'
				className='oca-iconbtn'
				data-active={open}
				disabled={unavailable}
				title='文書 (ワークフロー・マーケットリサーチ・仕様書・デザイン) をエディタで開く'
				aria-label='文書'
				aria-expanded={open}
				onClick={() => setOpen(v => !v)}
				style={{ height: '28px', padding: '0 7px', fontSize: '11px' }}
			>
				<BookOpen size={14} />
				文書
			</button>
			{open && (
				<div
					ref={menuRef}
					role='menu'
					onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } }}
					style={{
						position: 'absolute', top: 'calc(100% + 4px)', right: '10px', zIndex: 30, width: 'min(300px, 100% - 20px)', maxHeight: '60vh', overflowY: 'auto',
						background: C.bgWidget, color: C.fg, border: `1px solid ${C.border}`, borderRadius: '8px', boxShadow: `0 6px 24px ${C.shadow}`,
						padding: '6px', display: 'flex', flexDirection: 'column', gap: '6px',
					}}
				>
					<div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '0 2px' }}>
						<span style={{ flex: 1, fontSize: '11px', fontWeight: 600, color: C.fgMuted }}>サンドボックスの .division</span>
						<button type='button' className='oca-iconbtn' title='読み直す' aria-label='読み直す' disabled={loading} onClick={() => void load()} style={{ width: '22px', height: '22px' }}>
							{loading ? <Spinner size={11} /> : <RefreshCw size={11} />}
						</button>
					</div>
					{error && <div style={{ fontSize: '11px', color: C.error, padding: '0 2px', whiteSpace: 'pre-wrap' }}>{error}</div>}
					{docs && !groups.length && (
						<div style={{ fontSize: '11px', color: C.fgMuted, padding: '2px 2px 4px', lineHeight: 1.5 }}>
							まだ文書がありません。Division Project で作業すると、ワークフロー (.division/workflow.json)・マーケットリサーチ (market-research.md)・仕様書 (specification.md)・デザイン (design/) ができ、ここから開いて直せます。
						</div>
					)}
					{!docs && !error && <div style={{ display: 'flex', justifyContent: 'center', padding: '8px' }}><Spinner /></div>}
					{groups.map(g => (
						<div key={g.kind} style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
							<div style={{ fontSize: '10px', fontWeight: 600, color: C.fgMuted, padding: '2px 4px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{DOCUMENT_KIND_LABEL[g.kind]}</div>
							{g.docs.map(d => (
								<button
									key={d.path}
									type='button'
									role='menuitem'
									className='oca-iconbtn'
									title={`${d.path} をエディタで開く`}
									onClick={() => { setOpen(false); void cloudAgentService.openDocument(session.id, d.path); }}
									style={{ justifyContent: 'flex-start', gap: '8px', padding: '5px 6px', fontSize: '12px', color: C.fg, textAlign: 'left', width: '100%' }}
								>
									{documentIcon(d.kind)}
									<span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{title(d)}</span>
									<span style={{ fontSize: '10px', color: C.fgMuted, fontFamily: C.monoFont, flexShrink: 0 }}>{formatBytes(d.size)}</span>
								</button>
							))}
						</div>
					))}
				</div>
			)}
		</div>
	);
};

const Conversation = ({ session, leftSlot, reviewOpen, onToggleReview, onReview, draft, setDraft }: {
	session: CloudSession;
	leftSlot?: React.ReactNode;
	reviewOpen: boolean;
	onToggleReview: () => void;
	onReview: () => void;
	draft: string;
	setDraft: (v: string) => void;
}) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	const active = isCloudSessionActive(session.status);
	const changes = state.changesById[session.id];
	const changedCount = changes?.changes?.length ?? session.changedFiles;
	const projectLabel = useProjectLabel();

	// Pull request form: open for at most one session at a time (kept while switching away and back)
	const [prFormFor, setPrFormFor] = useState<string | null>(null);
	const prFormOpen = prFormFor === session.id;
	const openPrForm = useCallback(() => setPrFormFor(session.id), [session.id]);
	const closePrForm = useCallback(() => setPrFormFor(null), []);
	const prEligible = isPullRequestEligible(session);
	// Ask the server whether a PR can be created whenever the session becomes eligible / is opened, and again
	// after GitHub gets connected (canCreate depends on it)
	const githubConnected = state.github.connected;
	useEffect(() => {
		if (!prEligible) return;
		// The GitHub status decides whether the card offers "GitHub と連携" next to the server's reason
		if (!cloudAgentService.state.github.loaded) void cloudAgentService.refreshGitHubStatus();
		if (cloudAgentService.state.pullRequestById[session.id]?.loading) return;
		void cloudAgentService.getPullRequestInfo(session.id);
	}, [prEligible, session.id, githubConnected, cloudAgentService]);
	useEffect(() => {
		if (!prEligible && prFormOpen) setPrFormFor(null);
	}, [prEligible, prFormOpen]);

	return (
		<div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
			<ThreadHeader leftSlot={leftSlot} heading={
				<div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '1px' }}>
					<div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
						<span
							// モデル・プロジェクトは普段は見なくてよいので、見出しにマウスを載せたときだけ出す
							title={[session.prompt, `${t('cloudAgents.detail.model')}: ${sessionModelLabel(session, projectLabel(session.projectId), t('cloudAgents.detail.modelDefault'))}`, !isDivisionProjectSession(session) && projectLabel(session.projectId) ? `${t('cloudAgents.project.label')}: ${projectLabel(session.projectId)}` : ''].filter(Boolean).join('\n')}
							style={{ fontSize: '13px', fontWeight: 600, color: C.fg, minWidth: 0, ...ellipsis }}
						>{sessionTitle(session)}</span>
						<ThreadStatus label={t(statusKey(session.status))} color={statusColor[session.status] ?? C.fgFaint} running={active} />
					</div>
					<div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '11px', color: C.fgMuted, minWidth: 0 }}>
						<EnvBadge env='cloud' />
						<span style={{ display: 'flex', minWidth: 0, flexShrink: 1 }}><SessionSource session={session} size={10} /></span>
						<CostTag costUsd={session.costUsd} withIcon />
						{session.workspaceInfo && session.workspaceInfo.skipped > 0 && !sessionRepoLabel(session) && (
							<span title={t('cloudAgents.detail.skipped').replace('{count}', String(session.workspaceInfo.skipped))} style={{ display: 'inline-flex', color: C.warning, flexShrink: 0 }}>
								<AlertTriangle size={10} />
							</span>
						)}
					</div>
				</div>
			}>
				{active && (
					<button type='button' className='oca-iconbtn' title={t('workspace.stop')} onClick={() => { void cloudAgentService.stop(session.id); }} style={{ padding: '4px 8px', fontSize: '11.5px', color: C.error, flexShrink: 0 }}>
						<Square size={11} />
						{t('workspace.stop')}
					</button>
				)}
				<DocumentsMenu session={session} />
				<PullRequestHeaderActions session={session} onOpenForm={openPrForm} />
				<button type='button' className='oca-iconbtn' title={t('cloudAgents.detail.archive')} aria-label={t('cloudAgents.detail.archive')} onClick={() => { void cloudAgentService.archive(session.id); }} style={{ width: '28px', height: '28px', flexShrink: 0 }}>
					<Archive size={14} />
				</button>
				<button
					type='button'
					className='oca-iconbtn'
					data-active={reviewOpen}
					title={t('workspace.changes.toggle')}
					aria-label={t('workspace.changes.toggle')}
					aria-pressed={reviewOpen}
					onClick={onToggleReview}
					style={{ height: '28px', padding: '0 7px', flexShrink: 0, fontSize: '11px' }}
				>
					<PanelRight size={14} />
					{changedCount > 0 && <span style={{ fontFamily: C.monoFont }}>{changedCount}</span>}
				</button>
			</ThreadHeader>
			<Stream
				session={session}
				events={state.eventsById[session.id]}
				onReview={onReview}
				footer={prEligible ? <PullRequestSection session={session} formOpen={prFormOpen} onOpenForm={openPrForm} onCloseForm={closePrForm} /> : undefined}
			/>
			<FollowUpComposer session={session} value={draft} setValue={setDraft} />
		</div>
	);
};


// ---------------------------------------------------------------------------
// 右: 変更 (ファイル一覧と差分)
// ---------------------------------------------------------------------------

/** git diff の出力をファイルごとに分ける (キーは新しいほうのパス) */
const splitPatch = (patch: string): Map<string, string[]> => {
	const map = new Map<string, string[]>();
	let current: string[] | null = null;
	for (const line of patch.split('\n')) {
		if (line.startsWith('diff --git ')) {
			current = [];
			const i = line.lastIndexOf(' b/');
			const path = i >= 0 ? line.slice(i + 3).replace(/^"|"$/g, '') : '';
			if (path) map.set(path, current);
			continue;
		}
		current?.push(line);
	}
	return map;
};

const ReviewPanel = ({ session, onClose, style }: { session: CloudSession; onClose: () => void; style?: React.CSSProperties }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	const changes = state.changesById[session.id];
	const [selectedPath, setSelectedPath] = useState<string | null>(null);

	useEffect(() => {
		if (!changes || (!changes.changes && !changes.loading && !changes.error)) void cloudAgentService.loadChanges(session.id);
		setSelectedPath(null);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [session.id]);

	const list = changes?.changes ?? [];
	const fileDiffs = useMemo(() => splitPatch(changes?.patch ?? ''), [changes?.patch]);
	// 選んでいるファイルが一覧から消えたら (または未選択なら) 先頭を選ぶ
	const currentPath = selectedPath && list.some(c => c.path === selectedPath) ? selectedPath : (list[0]?.path ?? null);
	const current = list.find(c => c.path === currentPath);
	const { additions, deletions } = sumChanges(list);
	const conflicts = new Set(changes?.lastApply?.conflicts ?? []);
	const failed = new Map((changes?.lastApply?.failed ?? []).map(f => [f.path, f.error] as const));
	const noFolder = !state.workspaceName;
	const applying = !!changes?.applying;
	const applyDisabled = applying || noFolder || list.length === 0;

	return (
		<div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0, background: C.bgSide, borderLeft: `1px solid ${C.border}`, ...style }}>
			<div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '0 10px 0 16px', height: `${HEADER_HEIGHT}px`, flexShrink: 0, borderBottom: `1px solid ${C.border}` }}>
				<span style={{ fontSize: '13px', fontWeight: 600, color: C.fg }}>{t('cloudAgents.review.title')}</span>
				{list.length > 0 && (
					<span style={{ fontSize: '11px', color: C.fgMuted, display: 'inline-flex', gap: '6px', fontFamily: C.monoFont }}>
						<span>{list.length}</span>
						<span style={{ color: C.added }}>+{additions}</span>
						<span style={{ color: C.deleted }}>−{deletions}</span>
					</span>
				)}
				<span style={{ flex: 1 }} />
				<button type='button' className='oca-iconbtn' title={changes?.changes ? t('cloudAgents.changes.reload') : t('cloudAgents.changes.load')} aria-label={t('cloudAgents.changes.reload')} onClick={() => { void cloudAgentService.loadChanges(session.id); }} style={{ width: '26px', height: '26px' }}>
					{changes?.loading ? <Spinner size={12} /> : <RefreshCw size={12} />}
				</button>
				{/* 主な操作はヘッダーの右に小さく置く (パネルの幅いっぱいのボタンにすると、作業中もいちばん目立ってしまう)。説明はツールチップ */}
				<button
					type='button'
					disabled={applyDisabled}
					title={noFolder ? t('cloudAgents.changes.noFolder') : t('cloudAgents.changes.applyHint')}
					onClick={() => { void cloudAgentService.applyChanges(session.id); }}
					style={{ ...buttonStyle('primary', applyDisabled), padding: '4px 10px' }}
				>
					{applying ? <Spinner /> : <Download size={12} />}
					{applying ? t('cloudAgents.changes.applying') : t('cloudAgents.review.applyAll')}
				</button>
				<button type='button' className='oca-iconbtn' title={t('cloudAgents.review.close')} aria-label={t('cloudAgents.review.close')} onClick={onClose} style={{ width: '26px', height: '26px' }}>
					<X size={14} />
				</button>
			</div>

			{/* 取り込みの結果・注意は、あるときだけ */}
			{(noFolder || changes?.lastApply || conflicts.size > 0 || changes?.changesTruncated || changes?.patchTruncated || changes?.error) && (
			<div style={{ padding: '8px 14px', display: 'flex', flexDirection: 'column', gap: '5px', borderBottom: `1px solid ${C.border}`, flexShrink: 0 }}>
				{noFolder && (
					<div style={{ display: 'flex', gap: '6px', fontSize: '11px', lineHeight: 1.45, color: C.warning }}>
						<AlertTriangle size={12} style={{ marginTop: '1px', flexShrink: 0 }} />
						<span>{t('cloudAgents.changes.noFolder')}</span>
					</div>
				)}
				{changes?.lastApply && (
					<div style={{ fontSize: '11px', color: C.fgMuted }}>
						{t('cloudAgents.changes.lastApply')
							.replace('{applied}', String(changes.lastApply.applied.length))
							.replace('{deleted}', String(changes.lastApply.deleted.length))
							.replace('{unchanged}', String(changes.lastApply.unchanged.length))
							.replace('{failed}', String(changes.lastApply.failed.length))}
					</div>
				)}
				{conflicts.size > 0 && (
					<div style={{ display: 'flex', gap: '6px', fontSize: '11px', color: C.warning }}>
						<AlertTriangle size={12} style={{ marginTop: '1px', flexShrink: 0 }} />
						<span>{t('cloudAgents.changes.conflict')}: {[...conflicts].join(', ')}</span>
					</div>
				)}
				{changes?.changesTruncated && <div style={{ fontSize: '11px', color: C.warning }}>{t('cloudAgents.review.changesTruncated')}</div>}
				{changes?.patchTruncated && <div style={{ fontSize: '11px', color: C.warning }}>{t('cloudAgents.changes.patchTruncated')}</div>}
				{changes?.error && <div style={{ fontSize: '11.5px', color: C.error, whiteSpace: 'pre-wrap' }}>{changes.error}</div>}
			</div>
			)}

			{changes?.loading && !changes.changes ? (
				<div style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '14px', fontSize: '12px', color: C.fgMuted }}><Spinner /> {t('cloudAgents.changes.loading')}</div>
			) : list.length === 0 ? (
				changes?.changes ? (
					<div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '8px', padding: '24px', color: C.fgMuted, textAlign: 'center' }}>
						<FileText size={24} style={{ opacity: 0.6 }} />
						<span style={{ fontSize: '12px' }}>{t('cloudAgents.changes.none')}</span>
					</div>
				) : null
			) : (
				<>
					<div style={{ maxHeight: '40%', overflowY: 'auto', borderBottom: `1px solid ${C.border}`, padding: '4px 0', flexShrink: 0 }}>
						{list.map(c => {
							const color = changeStatusColor[c.status] ?? C.fgFaint;
							const conflict = conflicts.has(c.path);
							const error = failed.get(c.path);
							const dir = dirname(c.path);
							return (
								<div
									key={c.path}
									role='button'
									tabIndex={0}
									className='oca-row'
									data-selected={c.path === currentPath}
									onClick={() => setSelectedPath(c.path)}
									onKeyDown={e => {
										// 行の中のボタン (取り込む) で押した Enter は、そのボタンのもの
										if (e.target !== e.currentTarget) return;
										if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedPath(c.path); }
									}}
									title={c.oldPath ? `${c.oldPath} → ${c.path}` : c.path}
									style={{ display: 'flex', alignItems: 'center', gap: '8px', minHeight: '26px', padding: '2px 10px 2px 14px', fontSize: '12px', minWidth: 0 }}
								>
									<span title={t(changeStatusKey(c.status))} style={{ width: '12px', flexShrink: 0, fontFamily: C.monoFont, fontWeight: 700, fontSize: '11px', color }}>{changeStatusLetter[c.status]}</span>
									<span style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'baseline', gap: '6px' }}>
										<span style={{ ...ellipsis, textDecoration: c.status === 'deleted' ? 'line-through' : undefined }}>{basename(c.path)}</span>
										{dir && <span style={{ fontSize: '10.5px', color: C.fgMuted, ...ellipsis }}>{dir}</span>}
									</span>
									{conflict && <span title={t('cloudAgents.changes.conflict')} style={{ display: 'inline-flex', color: C.warning, flexShrink: 0 }}><AlertTriangle size={12} /></span>}
									{error && <span title={error} style={{ display: 'inline-flex', color: C.error, flexShrink: 0 }}><XCircle size={12} /></span>}
									<span className='oca-row-hide-on-hover' style={{ fontSize: '10.5px', fontFamily: C.monoFont, flexShrink: 0 }}>
										{c.binary || c.additions < 0
											? <span style={{ color: C.fgMuted }}>{t('cloudAgents.changes.binary')}</span>
											: <><span style={{ color: C.added }}>+{c.additions}</span> <span style={{ color: C.deleted }}>−{c.deletions}</span></>}
									</span>
									<span className='oca-row-actions' style={{ flexShrink: 0 }}>
										<button
											type='button'
											className='oca-iconbtn'
											disabled={applying || noFolder}
											title={t('cloudAgents.review.applyOne')}
											onClick={e => { e.stopPropagation(); void cloudAgentService.applyChanges(session.id, [c.path]); }}
											style={{ padding: '1px 6px', fontSize: '11px' }}
										>
											<Download size={11} />
											{t('cloudAgents.review.applyOne')}
										</button>
									</span>
								</div>
							);
						})}
					</div>
					{current && (
						<div style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 10px 6px 12px', borderBottom: `1px solid ${C.border}`, flexShrink: 0, minWidth: 0 }}>
							<span title={current.path} style={{ flex: 1, minWidth: 0, fontFamily: C.monoFont, fontSize: '11.5px', color: C.fg, ...ellipsis }}>
								{current.oldPath ? `${current.oldPath} → ${current.path}` : current.path}
							</span>
							<button
								type='button'
								disabled={applying || noFolder}
								onClick={() => { void cloudAgentService.applyChanges(session.id, [current.path]); }}
								style={{ ...buttonStyle('secondary', applying || noFolder), padding: '2px 8px', fontWeight: 500 }}
							>
								<Download size={11} />
								{t('cloudAgents.review.applyOne')}
							</button>
						</div>
					)}
					<div style={{ flex: 1, minHeight: 0, overflow: 'auto', background: C.bg }}>
						{current
							? (current.binary ? <div style={{ padding: '14px', fontSize: '12px', color: C.fgMuted }}>{t('cloudAgents.changes.binary')}</div> : <DiffView lines={fileDiffs.get(current.path)} />)
							: <div style={{ padding: '14px', fontSize: '12px', color: C.fgMuted }}>{t('cloudAgents.review.selectFile')}</div>}
					</div>
				</>
			)}
		</div>
	);
};


// ---------------------------------------------------------------------------
// ログイン前・エラー
// ---------------------------------------------------------------------------

/**
 * ログインしていないときに、クラウドの中央に出す案内。ローカルはログインしなくても使えるので、隠すのはクラウドの中央だけ。
 * 「新しいスレッド」の画面と同じ枠・同じ見出しで、入力欄の場所に同じ大きさの箱を置く
 * (実行環境のスイッチも入力欄のときと同じ位置にあるので、そのままローカルへ戻れる)。
 */
const LoginPrompt = ({ leftSlot }: { leftSlot?: React.ReactNode }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const commandService = accessor.get('ICommandService');
	// 「入力欄にフォーカスして」(起動した直後・実行環境のスイッチなど) には、入力欄の代わりにログインのボタンが応える (Enter でログインへ進める)
	const { focusFormRequest } = useCloudAgentState();
	const loginButtonRef = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		if (focusFormRequest > lastHandledFocusRequest) {
			lastHandledFocusRequest = focusFormRequest;
			loginButtonRef.current?.focus();
		}
	}, [focusFormRequest]);
	return (
		<div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
			<ListToggleBar>{leftSlot}</ListToggleBar>
			<div style={newThreadPageStyle}>
				<div style={newThreadColumnStyle}>
					<NewThreadHero />
					<div className='oca-composer-shell' style={{ display: 'flex', flexDirection: 'column', padding: '10px 10px 8px' }}>
						{/* 箱の大きさは入力欄と同じ (+1 は ComposerBox が高さに足している 1px) */}
						<div style={{ minHeight: `${COMPOSER_MIN_HEIGHT_NEW + 1}px`, boxSizing: 'border-box', padding: '2px 4px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
							<div style={{ fontSize: '13.5px', lineHeight: 1.55, fontWeight: 600, color: C.fg }}>{t('cloudAgents.login.title')}</div>
							<div style={{ fontSize: '12.5px', lineHeight: 1.55, color: C.fgMuted }}>{t('cloudAgents.login.hint')}</div>
						</div>
						<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', paddingTop: '4px', minWidth: 0 }}>
							<EnvSwitch />
							<button ref={loginButtonRef} type='button' onClick={() => { void commandService.executeCommand(ORCHESTRA_CHAT_LOG_IN_COMMAND_ID); }} style={{ ...buttonStyle('secondary'), height: '28px', boxSizing: 'border-box' }}>
								<LogIn size={12} />
								{t('workspace.logIn')}
							</button>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
};

const ErrorBanner = () => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const state = useCloudAgentState();
	if (!state.lastError) return null;
	return (
		<div style={{
			display: 'flex', alignItems: 'flex-start', gap: '8px', flexShrink: 0,
			padding: '8px 14px', fontSize: '12px', color: C.error,
			background: tint(C.error, 8),
			borderBottom: `1px solid ${tint(C.error, 30)}`,
		}}>
			<AlertTriangle size={13} style={{ marginTop: '2px', flexShrink: 0 }} />
			<span style={{ flex: 1, minWidth: 0, whiteSpace: 'pre-wrap', color: C.fg }}>{state.lastError}</span>
			<button type='button' className='oca-iconbtn' title={t('cloudAgents.error.dismiss')} aria-label={t('cloudAgents.error.dismiss')} onClick={() => cloudAgentService.dismissError()} style={{ width: '20px', height: '20px' }}>
				<X size={12} />
			</button>
		</div>
	);
};


// ---------------------------------------------------------------------------
// ルート
// ---------------------------------------------------------------------------

/** これより狭いと、右の変更パネルを最初は閉じ、開いたときは重ねて出す */
const NARROW_WIDTH = 1000;
/** これより狭いと、左の一覧も畳む */
const COMPACT_WIDTH = 700;
const SIDEBAR_WIDTH = 260;
const REVIEW_WIDTH = 360;

// ---------------------------------------------------------------------------
// ローカル: エージェントが作業するフォルダのチップ (クラウドの「作業する場所」と同じ形)
// ---------------------------------------------------------------------------
//
// ローカルのエージェントは、このウィンドウで開いているフォルダの中で動く。1 つのウィンドウが開けるのは
// 1 つのワークスペースだけなので、別のフォルダを選ぶとウィンドウがそのフォルダで開き直す
// (スレッドはアプリ全体に保存されているので、会話はそのまま残る)。

type LocalFolderOption = { key: string; name: string; detail: string; title: string; open: () => void };

const uriName = (uri: URI): string => {
	const parts = uri.path.split('/').filter(Boolean);
	return parts[parts.length - 1] || uri.authority || uri.path;
};
const uriParent = (uri: URI): string => {
	const parts = uri.path.split('/').filter(Boolean);
	parts.pop();
	return `${uri.scheme === 'file' ? '' : `${uri.scheme}://${uri.authority}`}/${parts.join('/')}`;
};

const LOCAL_FOLDER_RECENT_MAX = 12;

const LocalFolderChip = () => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const contextService = accessor.get('IWorkspaceContextService');
	const workspacesService = accessor.get('IWorkspacesService');
	const hostService = accessor.get('IHostService');
	const fileDialogService = accessor.get('IFileDialogService');

	const [folders, setFolders] = useState(() => contextService.getWorkspace().folders);
	useEffect(() => {
		const d = contextService.onDidChangeWorkspaceFolders(() => setFolders(contextService.getWorkspace().folders));
		return () => d.dispose();
	}, [contextService]);

	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState('');
	const [recent, setRecent] = useState<LocalFolderOption[] | null>(null);
	const wrapRef = useRef<HTMLSpanElement>(null);
	const menuRef = useRef<HTMLDivElement>(null);
	const inputRef = useRef<HTMLInputElement>(null);
	// 入力欄の箱ははみ出しを隠すので、メニューはパネルの根元に出し、チップの位置に合わせて置く (下に入らなければ上へ)
	const [anchor, setAnchor] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
	useLayoutEffect(() => {
		if (!open) { setAnchor(null); return; }
		const place = () => {
			const chip = wrapRef.current?.getBoundingClientRect();
			const win = wrapRef.current?.ownerDocument.defaultView;
			if (!chip || !win) return;
			const below = win.innerHeight - chip.bottom - 12;
			const above = chip.top - 12;
			const left = Math.max(8, Math.min(chip.left, win.innerWidth - 388));
			setAnchor(below >= 260 || below >= above
				? { left, top: chip.bottom + 6, maxHeight: Math.min(440, below) }
				: { left, bottom: win.innerHeight - chip.top + 6, maxHeight: Math.min(440, above) });
		};
		place();
		const win = wrapRef.current?.ownerDocument.defaultView;
		win?.addEventListener('resize', place);
		return () => win?.removeEventListener('resize', place);
	}, [open]);

	const current = new Set(folders.map(f => f.uri.toString()));
	useEffect(() => {
		if (!open) return;
		let disposed = false;
		void workspacesService.getRecentlyOpened().then(r => {
			if (disposed) return;
			const options: LocalFolderOption[] = [];
			for (const item of r.workspaces) {
				if (isRecentFolder(item)) {
					if (current.has(item.folderUri.toString())) continue;
					const uri = item.folderUri;
					options.push({ key: uri.toString(), name: uriName(uri), detail: uriParent(uri), title: uri.fsPath || uri.toString(), open: () => { void hostService.openWindow([{ folderUri: uri }], { forceReuseWindow: true }); } });
				} else if (isRecentWorkspace(item)) {
					const uri = item.workspace.configPath;
					options.push({ key: uri.toString(), name: uriName(uri).replace(/\.code-workspace$/, ''), detail: uriParent(uri), title: uri.fsPath || uri.toString(), open: () => { void hostService.openWindow([{ workspaceUri: uri }], { forceReuseWindow: true }); } });
				}
			}
			setRecent(options);
		}).catch(() => { if (!disposed) setRecent([]); });
		return () => { disposed = true; };
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [open, workspacesService, hostService]);

	// 外をクリックしたら閉じる
	useEffect(() => {
		if (!open) return;
		const onDown = (e: MouseEvent) => {
			const target = e.target as Node;
			if (wrapRef.current?.contains(target) || menuRef.current?.contains(target)) return;
			setOpen(false);
		};
		const doc = wrapRef.current?.ownerDocument ?? document;
		doc.addEventListener('mousedown', onDown, true);
		requestAnimationFrame(() => inputRef.current?.focus());
		return () => doc.removeEventListener('mousedown', onDown, true);
	}, [open]);

	const label = folders.length === 0 ? t('localAgents.folder.none')
		: folders.length === 1 ? folders[0].name
			: `${folders[0].name} +${folders.length - 1}`;
	const q = query.trim().toLowerCase();
	const shown = (recent ?? []).filter(o => !q || o.name.toLowerCase().includes(q) || o.detail.toLowerCase().includes(q)).slice(0, LOCAL_FOLDER_RECENT_MAX);
	const browse = () => { setOpen(false); void fileDialogService.pickFolderAndOpen({ forceNewWindow: false }); };
	const portalRoot = open ? wrapRef.current?.closest<HTMLElement>('[data-oca-root]') ?? null : null;

	return (
		<span ref={wrapRef} style={{ position: 'relative', display: 'inline-flex', minWidth: 0 }}>
			<button
				type='button'
				className='oca-chip'
				data-active={open}
				data-warn={folders.length === 0}
				title={`${t('localAgents.folder.label')}: ${folders.map(f => f.uri.fsPath || f.name).join(', ') || label}`}
				onClick={() => { setOpen(v => !v); setQuery(''); }}
			>
				{folders.length === 0 ? <FolderPlus size={12} /> : <Folder size={12} />}
				<span style={ellipsis}>{label}</span>
				<ChevronDown size={11} style={{ flexShrink: 0, opacity: 0.7 }} />
			</button>
			{open && anchor && portalRoot && createPortal(
				<div
					ref={menuRef}
					role='dialog'
					onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } }}
					style={{
						position: 'fixed', left: `${anchor.left}px`, ...(anchor.top !== undefined ? { top: `${anchor.top}px` } : { bottom: `${anchor.bottom}px` }),
						zIndex: 50, width: '380px', maxWidth: '70vw', maxHeight: `${anchor.maxHeight}px`, overflowY: 'auto', boxSizing: 'border-box',
						background: C.bgWidget, color: C.fg, border: `1px solid ${C.border}`, borderRadius: '10px',
						boxShadow: `0 6px 24px ${C.shadow}`, padding: '8px', display: 'flex', flexDirection: 'column', gap: '8px', textAlign: 'left', whiteSpace: 'normal',
					}}
				>
					<PopoverTitle>{t('localAgents.folder.label')}</PopoverTitle>
					{folders.length > 0 && (
						<div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
							{folders.map(f => (
								<div key={f.uri.toString()} className='oca-option' data-selected={true} title={f.uri.fsPath || f.uri.toString()} style={{ cursor: 'default' }}>
									<span style={{ display: 'inline-flex', color: C.fgMuted }}><Folder size={13} /></span>
									<span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
										<span style={ellipsis}>{f.name}</span>
										<span style={{ ...ellipsis, fontSize: '11px', color: C.fgMuted }}>{uriParent(f.uri)}</span>
									</span>
									<span style={{ fontSize: '10.5px', color: C.fgMuted, flexShrink: 0 }}>{t('localAgents.folder.current')}</span>
									<CheckCircle2 size={12} style={{ flexShrink: 0 }} />
								</div>
							))}
						</div>
					)}
					<div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
						<PopoverTitle>{t('localAgents.folder.recent')}</PopoverTitle>
					</div>
					{(recent?.length ?? 0) > 5 && (
						<input
							ref={inputRef}
							value={query}
							onChange={e => setQuery(e.target.value)}
							onKeyDown={e => { if (e.key === 'Enter' && shown[0]) { setOpen(false); shown[0].open(); } }}
							placeholder={t('localAgents.folder.filter')}
							style={{ width: '100%', boxSizing: 'border-box', padding: '5px 8px', fontSize: '12px', fontFamily: 'inherit', color: C.fg, background: 'transparent', border: `1px solid ${C.border}`, borderRadius: '6px', outline: 'none' }}
						/>
					)}
					<div style={{ display: 'flex', flexDirection: 'column', gap: '1px' }}>
						{recent === null && <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: C.fgMuted, padding: '4px 2px' }}><Spinner size={10} /></div>}
						{recent !== null && shown.length === 0 && <div style={{ fontSize: '11.5px', color: C.fgMuted, padding: '2px' }}>{t('localAgents.folder.noRecent')}</div>}
						{shown.map(o => (
							<button key={o.key} type='button' className='oca-option' title={o.title} onClick={() => { setOpen(false); o.open(); }}>
								<span style={{ display: 'inline-flex', color: C.fgMuted }}><Folder size={13} /></span>
								<span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
									<span style={{ ...ellipsis, maxWidth: '100%' }}>{o.name}</span>
									<span style={{ ...ellipsis, maxWidth: '100%', fontSize: '11px', color: C.fgMuted }}>{o.detail}</span>
								</span>
							</button>
						))}
					</div>
					<button type='button' className='oca-option' onClick={browse}>
						<span style={{ display: 'inline-flex', color: C.fgMuted }}><FolderOpen size={13} /></span>
						<span style={{ flex: 1, minWidth: 0, ...ellipsis }}>{t('localAgents.folder.browse')}</span>
					</button>
					<div style={{ fontSize: '11px', color: C.fgMuted, lineHeight: 1.4 }}>{t('localAgents.folder.switchHint')}</div>
				</div>,
				portalRoot,
			)}
		</span>
	);
};

/** ローカルの入力欄の下段の先頭に置くもの: 実行環境のスイッチと作業フォルダ (描き直しのたびに作り直さないよう、1 つを使い回す) */
const LOCAL_COMPOSER_LEAD = <><EnvSwitch /><LocalFolderChip /></>;

const CloudAgentsPanelInner = ({ width }: { width: number }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const cloudAgentService = accessor.get('ICloudAgentService');
	const chatThreadService = accessor.get('IChatThreadService');
	const agentWorkspaceService = accessor.get('IAgentWorkspaceService');
	const state = useCloudAgentState();
	const { env, focusRequest } = useAgentWorkspaceState();
	const currentLocal = useCurrentLocalThread();
	const selected = useMemo(() => state.sessions.find(s => s.id === state.selectedId) ?? null, [state.sessions, state.selectedId]);

	const narrow = width > 0 && width < NARROW_WIDTH;
	const compact = width > 0 && width < COMPACT_WIDTH;

	// 右の変更パネル。クラウドとローカルで 1 つだけ持つ:
	// - null: おまかせ。広い画面で、手前のスレッドに変更があるときだけ開く (変更が無いのに空のパネルを出さない)
	// - { open: true, forKey }: そのスレッドで自分で開いた。ほかのスレッドへ移ると、おまかせに戻る
	// - { open: false }: 自分で閉じた。開き直すまで、どのスレッドでも閉じたまま (件数はヘッダーのボタンに出る)
	const [reviewChoice, setReviewChoice] = useState<{ open: true; forKey: string } | { open: false } | null>(null);
	const localChangedCount = useLocalChangedFileCount();
	const frontKey = env === 'cloud' ? `cloud:${state.selectedId ?? ''}` : `local:${currentLocal.id}`;
	const frontHasChanges = env === 'cloud'
		? !!selected && (selected.changedFiles > 0 || !!state.changesById[selected.id]?.changes?.length)
		: currentLocal.hasMessages && localChangedCount > 0;
	const autoReviewOpen = !narrow && frontHasChanges;
	const reviewOpen = reviewChoice === null ? autoReviewOpen
		: reviewChoice.open ? (reviewChoice.forKey === frontKey || autoReviewOpen)
			: false;
	const reviewOpenRef = useRef(reviewOpen);
	reviewOpenRef.current = reviewOpen;
	const frontKeyRef = useRef(frontKey);
	frontKeyRef.current = frontKey;
	const narrowRef = useRef(narrow);
	narrowRef.current = narrow;

	// 小さなウィンドウでは一時的に重ね、広いウィンドウでは明示的に閉じるまで表示。
	const [listOpen, setListOpen] = useState(false);
	const [listCollapsed, setListCollapsed] = useState(false);
	const listVisible = compact ? listOpen : !listCollapsed;
	const listButton = useRef<HTMLButtonElement>(null);
	const toggleList = () => {
		if (compact) setListOpen(open => !open);
		else setListCollapsed(collapsed => !collapsed);
		// 一覧と会話の間でボタンが移るため、キーボードのフォーカスも移す。
		requestAnimationFrame(() => listButton.current?.focus());
	};
	// 幅のしきい値をまたいだら、右パネルはおまかせに戻す (狭くなったら閉じ、広くなったら変更があれば開く)
	const prevNarrow = useRef(narrow);
	useEffect(() => {
		if (prevNarrow.current !== narrow) {
			prevNarrow.current = narrow;
			setReviewChoice(null);
		}
	}, [narrow]);
	useEffect(() => { if (!compact) setListOpen(false); }, [compact]);

	// ログイン画面はこの画面の上に重ねて出す (クラウドでもローカルでも同じもの)。
	// ワークベンチの「ログイン」(orchestra.chat.logIn) は、このコマンドが登録されていればそれを呼び、無ければ設定画面を開く
	const [loginOpen, setLoginOpen] = useState(false);
	useEffect(() => {
		const registration = CommandsRegistry.registerCommand(ORCHESTRA_CHAT_SHOW_LOGIN_COMMAND_ID, () => setLoginOpen(true));
		return () => registration.dispose();
	}, []);
	// LoginScreen は onClose が変わるたびに監視を張り直すので、同じ関数を渡し続ける
	const closeLogin = useCallback(() => setLoginOpen(false), []);

	// 下書き: クラウドの新しいスレッドの入力欄と、クラウドのスレッドごとの追加の指示 (切り替えても消えないように)。
	// ローカルの入力欄の中身は SidebarChat が持つ
	const [draft, setDraftState] = useState<NewAgentDraft>(() => ({
		prompt: '',
		count: 1,
		// フォルダを開いていればそれを送るのが既定。開いていなければ、前回 GitHub のリポジトリを選んでいたらそれ
		source: state.workspaceName ? 'workspace' : state.githubPicks.length ? 'github' : 'empty',
		repoUrl: '',
		urlBranch: '',
		title: '',
		projectId: null,
	}));
	const setDraft = useCallback((patch: Partial<NewAgentDraft>) => setDraftState(prev => ({ ...prev, ...patch })), []);
	const [followDrafts, setFollowDrafts] = useState<Record<string, string>>({});

	// 実行中 → 終わった を見て、変更を読み直す。手前のクラウドのスレッドが変更付きで終わったら右パネルを開く
	const prevStatuses = useRef<Record<string, CloudSessionStatus>>({});
	useEffect(() => {
		const next: Record<string, CloudSessionStatus> = {};
		for (const s of state.sessions) {
			const prev = prevStatuses.current[s.id];
			next[s.id] = s.status;
			if (!prev || !isCloudSessionActive(prev) || isCloudSessionActive(s.status)) continue;
			if (s.id === state.selectedId && s.status === 'idle' && s.changedFiles > 0) {
				// 自分で閉じていても、開き直す (新しい変更が届いたので)。狭い画面ではおまかせだと開かないので、このスレッドに限って開く。
				// パネルの開閉はローカルと共有しているので、ローカルの会話を見ている間は触らない
				if (agentWorkspaceService.state.env === 'cloud') setReviewChoice(narrowRef.current ? { open: true, forKey: `cloud:${s.id}` } : null);
				void cloudAgentService.loadChanges(s.id);
			} else if (state.changesById[s.id]?.changes) {
				void cloudAgentService.loadChanges(s.id);
			}
		}
		prevStatuses.current = next;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [state.sessions]);

	// 手前に出ている入力欄 (新しいスレッドの画面でも、会話の下でも) にフォーカスする。クラウドとローカルで同じ動き。
	// ローカルは SidebarChat 自身も入力欄にフォーカスする。ここからは、スレッドが替わった直後でもマウントを待てるサービス経由で重ねて頼む
	const focusComposer = useCallback(() => {
		const workspace = agentWorkspaceService.state;
		if (!workspace.agentViewVisible) return;
		if (workspace.env === 'local') void chatThreadService.focusCurrentChat();
		// クラウドがログイン前なら入力欄は無いので、ログインのボタンが受ける (LoginPrompt)
		else cloudAgentService.requestFocusForm();
	}, [agentWorkspaceService, chatThreadService, cloudAgentService]);

	// 「入力欄にフォーカスして」(実行環境のスイッチ・新しいスレッド・ワークベンチのコマンド) に応える
	const handledFocusRequest = useRef(focusRequest);
	useEffect(() => {
		if (handledFocusRequest.current === focusRequest) return;
		handledFocusRequest.current = focusRequest;
		focusComposer();
	}, [focusRequest, focusComposer]);

	// 起動した直後: どこにもフォーカスが無ければ、入力欄にフォーカスする (開いてすぐ書き始められるように)。
	// 初回の設定 (オンボーディング) が上に重なっているあいだは、その下の入力欄へは移さない (終わったときに移す)
	const onboardingDone = useSettingsState().globalSettings.isOnboardingComplete;
	const rootRef = useRef<HTMLDivElement | null>(null);
	const didInitialFocus = useRef(false);
	useEffect(() => {
		if (didInitialFocus.current || !onboardingDone) return;
		didInitialFocus.current = true;
		const doc = rootRef.current?.ownerDocument;
		if (!doc) return;
		// 「どこにもフォーカスが無い」とみなすのは、body と、この画面に覆われているもの
		// (操作不可 = inert にした部品の中、隠した Webview・ノートブックの中) にあるとき。
		// 起動直後はエディタにフォーカスが残っていることがあり、放っておくと少し後で外れて body になる
		const active = doc.activeElement;
		const covered = !active || active === doc.body || !!active.closest('[inert]')
			|| doc.defaultView?.getComputedStyle(active).visibility === 'hidden';
		if (!covered) return;
		focusComposer();
	}, [onboardingDone, focusComposer]);

	// 実行環境のスイッチ (タイトルバー・入力欄・ショートカット) で切り替えるとき:
	// 「新しいスレッド」の画面から切り替えたら、切り替え先でも「新しいスレッド」の画面を出す
	// (「これをクラウドで / ローカルで」と選び直しているので、前に開いていた別の会話へは飛ばさない。書きかけの文は下の処理が運ぶ)。
	// 会話を開いているときは、切り替え先で最後に見ていたものをそのまま出す。一覧の行やコマンドで特定のスレッドを出すときは、ここを通らない
	useEffect(() => {
		const listener = agentWorkspaceService.onWillSwitchEnv(({ from, to }) => {
			const cloud = cloudAgentService.state;
			const localIsNew = chatThreadService.getCurrentThread().messages.length === 0;
			const fromIsNew = from === 'cloud' ? cloud.isLoggedIn && cloud.selectedId === null : localIsNew;
			if (!fromIsNew) return;
			if (to === 'cloud') cloudAgentService.select(null);
			else if (!localIsNew) chatThreadService.openNewThread();
		});
		return () => listener.dispose();
	}, [agentWorkspaceService, cloudAgentService, chatThreadService]);

	// 実行環境を切り替えたとき、どちらも「新しいスレッド」の画面なら、書きかけの文を持っていく
	// (書いてから「やはりクラウドで」と切り替えても、書き直さずに済むように)。移す先に何か書いてあれば、どちらも触らない
	const draftRef = useRef(draft);
	draftRef.current = draft;
	const prevEnv = useRef(env);
	useEffect(() => {
		if (prevEnv.current === env) return;
		const from = prevEnv.current;
		prevEnv.current = env;
		// クラウドがログイン前 (入力欄が無い) か、どちらかで会話を開いているなら、移さない
		if (!cloudAgentService.state.isLoggedIn || cloudAgentService.state.selectedId !== null) return;
		const thread = chatThreadService.getCurrentThread();
		if (thread.messages.length > 0) return;
		let cancelled = false;
		void (async () => {
			const ui = await thread.state.mountedInfo?.whenMounted;
			if (cancelled || !ui?.setInputText) return;
			const localText = ui.textAreaRef.current?.value ?? '';
			const cloudText = draftRef.current.prompt;
			if (from === 'cloud' && cloudText.trim() && !localText.trim()) {
				ui.setInputText(cloudText);
				setDraft({ prompt: '' });
			} else if (from === 'local' && localText.trim() && !cloudText.trim()) {
				setDraft({ prompt: localText });
				ui.setInputText('');
			}
		})();
		return () => { cancelled = true; };
	}, [env, cloudAgentService, chatThreadService, setDraft]);

	// 新しいスレッド: 今の実行環境で始める
	const newThread = useCallback(() => {
		setListOpen(false);
		if (agentWorkspaceService.state.env === 'cloud') {
			cloudAgentService.select(null);
			cloudAgentService.requestFocusForm();
		} else {
			chatThreadService.openNewThread();
			// 画面を前に出し、入力欄にフォーカスする (上の focusRequest の処理が受ける)
			agentWorkspaceService.reveal();
		}
	}, [agentWorkspaceService, cloudAgentService, chatThreadService]);

	// 一覧の行を押した: そのスレッドを手前に出す。先にスレッドを選んでから実行環境を切り替える
	// (実行環境が替わった時点でもう会話が開いているので、「新しいスレッド」の画面どうしのときだけ働く上の下書きの受け渡しは、決して働かない)
	const selectCloud = useCallback((id: string) => {
		cloudAgentService.select(id);
		agentWorkspaceService.setEnv('cloud');
		setListOpen(false);
	}, [agentWorkspaceService, cloudAgentService]);

	const selectLocal = useCallback((id: string) => {
		// ファイルは巻き戻さない (revertFiles は付けない)。会話を切り替えるだけ
		chatThreadService.switchToThread(id);
		agentWorkspaceService.setEnv('local');
		setListOpen(false);
	}, [agentWorkspaceService, chatThreadService]);

	// 判断が必要な項目は、クラウドの「新しいスレッド」の画面にある
	const openInbox = useCallback(() => {
		cloudAgentService.select(null);
		agentWorkspaceService.setEnv('cloud');
		setListOpen(false);
	}, [agentWorkspaceService, cloudAgentService]);

	const toggleReview = useCallback(() => setReviewChoice(reviewOpenRef.current ? { open: false } : { open: true, forKey: frontKeyRef.current }), []);
	const closeReview = useCallback(() => setReviewChoice({ open: false }), []);
	const openReview = useCallback(() => {
		setReviewChoice({ open: true, forKey: frontKeyRef.current });
		if (selected) void cloudAgentService.loadChanges(selected.id);
	}, [cloudAgentService, selected]);

	const listLabel = t(listVisible ? 'workspace.hideList' : 'workspace.showList');
	const listControl = (
		<button ref={listButton} type='button' className='oca-iconbtn' title={listLabel} aria-label={listLabel} aria-expanded={listVisible} onClick={toggleList} style={{ width: '28px', height: '28px', flexShrink: 0 }}>
			<PanelLeft size={16} />
		</button>
	);
	const listToggle = !listVisible && (
		<>
			{listControl}
			<button type='button' className='oca-iconbtn' title={t('workspace.newThread')} aria-label={t('workspace.newThread')} onClick={newThread} style={{ width: '28px', height: '28px', flexShrink: 0 }}>
				<Plus size={16} />
			</button>
		</>
	);

	const overlayStyle: React.CSSProperties = { position: 'absolute', top: 0, bottom: 0, zIndex: 25, boxShadow: `0 0 24px ${C.shadow}` };
	// 右の変更パネルの置き方は、クラウドでもローカルでも同じ (狭ければ重ねる)
	const sidePanelStyle: React.CSSProperties = narrow
		? { ...overlayStyle, right: 0, width: `min(${REVIEW_WIDTH}px, 92%)` }
		: { width: `${REVIEW_WIDTH}px`, flexShrink: 0 };
	const sidebarProps = { onNew: newThread, onSelectCloud: selectCloud, onSelectLocal: selectLocal, onOpenInbox: openInbox };

	return (
		<div
			ref={rootRef}
			style={{ height: '100%', display: 'flex', flexDirection: 'column' }}
			onKeyDown={e => {
				if (compact && listOpen && e.key === 'Escape') {
					e.preventDefault();
					e.stopPropagation();
					toggleList();
					return;
				}
				// Ctrl / Cmd+N: 新しいスレッド (この画面にフォーカスがあるときだけ。VS Code の「新しいファイル」より先に拾う)
				if (isModKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
					e.preventDefault();
					e.stopPropagation();
					newThread();
				}
			}}
		>
			<ErrorBanner />
			<div style={{ flex: 1, minHeight: 0, display: 'flex', position: 'relative' }}>
				{compact && listOpen && (
					<div onClick={toggleList} style={{ position: 'absolute', inset: 0, zIndex: 24, background: tint('var(--void-bg-3)', 60) }} />
				)}
				{/* 検索語・区分の開閉・スクロール位置を維持するため、畳んでも一覧は作り直さない。 */}
				<ThreadSidebar
					{...sidebarProps}
					toggle={listVisible && listControl}
					width={compact ? `min(${SIDEBAR_WIDTH}px, 85%)` : SIDEBAR_WIDTH}
					style={!listVisible ? { display: 'none' } : compact ? { ...overlayStyle, left: 0 } : undefined}
				/>

				<div inert={compact && listOpen} style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
					<OrchestraUpdateBanner />
					<div style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex' }}>
						{/*
							ローカルの会話と入力欄。実行環境がクラウドのあいだも、隠したままマウントし続ける:
							スレッドごとの送信待ちが SidebarChat の中の state にあり、chatThreadService の mountedInfo もここが解決する。
							key を付けたり条件で出し入れしたりすると、それらが消える。
						*/}
						<div style={{ display: env === 'local' ? 'flex' : 'none', flex: 1, minWidth: 0, minHeight: 0, flexDirection: 'column' }}>
							{currentLocal.hasMessages
								? <LocalThreadHeader leftSlot={env === 'local' && listToggle} changesOpen={reviewOpen} onToggleChanges={toggleReview} />
								: <ListToggleBar>{env === 'local' && listToggle}</ListToggleBar>}
							<div style={{ flex: 1, minHeight: 0 }}>
								<ErrorBoundary>
									<SidebarChat composerLead={LOCAL_COMPOSER_LEAD} />
								</ErrorBoundary>
							</div>
						</div>

						{/* クラウドの中央。ログインしていなければ、ここだけが案内に替わる */}
						{env === 'cloud' && (!state.isLoggedIn ? (
							<LoginPrompt leftSlot={listToggle} />
						) : selected ? (
							<Conversation
								session={selected}
								leftSlot={listToggle}
								reviewOpen={reviewOpen}
								onToggleReview={toggleReview}
								onReview={openReview}
								draft={followDrafts[selected.id] ?? ''}
								setDraft={v => setFollowDrafts(prev => ({ ...prev, [selected.id]: v }))}
							/>
						) : (
							<NewAgentView leftSlot={listToggle} draft={draft} setDraft={setDraft} />
						))}
					</div>
				</div>

				{env === 'cloud' && state.isLoggedIn && selected && reviewOpen && <ReviewPanel session={selected} onClose={closeReview} style={sidePanelStyle} />}
				{env === 'local' && currentLocal.hasMessages && reviewOpen && <LocalChangesPanel onClose={closeReview} style={sidePanelStyle} />}
			</div>
			{loginOpen && <LoginScreen onClose={closeLogin} />}
		</div>
	);
};

export const CloudAgentsPanel = () => {
	const isDark = useIsDark();
	const rootRef = useRef<HTMLDivElement | null>(null);
	const width = useElementWidth(rootRef);
	return (
		<div
			ref={rootRef}
			data-oca-root=''
			className={`@@void-scope ${isDark ? 'dark' : ''}`}
			style={{ height: '100%', width: '100%', overflow: 'hidden', background: C.bg, color: C.fg, fontSize: '13px' }}
		>
			<style>{workspaceCss(PANEL_CSS + SHARED_CSS)}</style>
			<ErrorBoundary>
				<CloudAgentsPanelInner width={width} />
			</ErrorBoundary>
		</div>
	);
};
