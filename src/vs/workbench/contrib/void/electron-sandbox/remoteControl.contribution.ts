/*--------------------------------------------------------------------------------------
 *  Copyright 2025 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// Orchestra Mobile からの操作をワークベンチのサービスへつなぐ。
//
// LAN の HTTP サーバとトークン / アカウントの確認はメインプロセスが受け持ち、
// ここには確認済みのリクエストだけが IPC で届く。エンドポイントの一覧は
// docs/REMOTE-CONTROL.md、型は common/remoteControlTypes.ts を参照。

import { Disposable } from '../../../../base/common/lifecycle.js';
import { language } from '../../../../base/common/platform.js';
import { isEqualOrParent, joinPath, relativePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ipcRenderer } from '../../../../base/parts/sandbox/electron-sandbox/globals.js';
import { localize } from '../../../../nls.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IChatThreadService } from '../browser/chatThreadServiceInterface.js';
import { DivisionProjectConfig, DivisionSaveResult, IDivisionProjectService } from '../browser/divisionProjectService.js';
import { IKanbanService } from '../browser/kanbanService.js';
import { IRemoteSessionSyncService, RemoteGatewayStatus } from '../browser/remoteSessionSyncService.js';
import { ChatMessage } from '../common/chatThreadServiceTypes.js';
import { roleProviderOptions } from '../common/divisionModelCatalog.js';
import { defaultKanbanSettings, KanbanColumn, KanbanTask } from '../common/kanbanServiceTypes.js';
import {
	REMOTE_CONTROL_IPC_ANNOUNCE,
	REMOTE_CONTROL_IPC_COPY_PAIRING_LINK,
	REMOTE_CONTROL_IPC_READY,
	REMOTE_CONTROL_IPC_REQUEST,
	REMOTE_CONTROL_IPC_RESPONSE,
	REMOTE_CONTROL_PROTOCOL_VERSION,
	REMOTE_CONTROL_SETTING_ALLOW_CHAT,
	REMOTE_CONTROL_SETTING_ALLOW_COMMANDS,
	REMOTE_CONTROL_SETTING_ALLOW_KANBAN_EDIT,
	REMOTE_CONTROL_SETTING_ALLOW_PROJECT_EDIT,
	RemoteChatMessage,
	RemoteChatState,
	RemoteControlIpcRequest,
	RemoteControlIpcResponse,
	RemoteDivisionState,
	RemoteDocument,
	RemoteDocumentContent,
	RemoteDocumentKind,
	RemoteFileEntry,
	RemoteGoalLoopMode,
	RemoteIdeInfo,
	RemotePendingReview,
	RemotePendingWorkflow,
	RemoteReviewOutputs,
	RemoteSessionInfo,
	RemoteThreadSummary,
} from '../common/remoteControlTypes.js';
import { IVoidSettingsService } from '../common/voidSettingsService.js';
import { DivisionWorkflow, normalizeWorkflow, workflowErrors } from '../common/divisionWorkflow.js';
import { AgentRole, normalizeReasoningEffort, providerNames, RoleAssignment } from '../common/voidSettingsTypes.js';
import { DESIGN_DIR, LEGACY_DESIGN_FILE, sortDesignPageNames } from '../common/designPages.js';
import { truncateChatTextForRemote } from '../common/parallelLog.js';
import { localTaskGroups, localTaskSource } from '../common/taskList.js';
import { VSBuffer } from '../../../../base/common/buffer.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'orchestraRemoteControl',
	title: localize('orchestraRemoteControl', "リモートコントロール"),
	type: 'object',
	properties: {
		[REMOTE_CONTROL_SETTING_ALLOW_CHAT]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('orchestraRemoteControl.allowChat', "Orchestra Mobile からエージェントへの指示・中断・ツールの承認を許可します。"),
		},
		[REMOTE_CONTROL_SETTING_ALLOW_KANBAN_EDIT]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('orchestraRemoteControl.allowKanbanEdit', "Orchestra Mobile からカンバンの編集とタスクの実行を許可します。"),
		},
		[REMOTE_CONTROL_SETTING_ALLOW_PROJECT_EDIT]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('orchestraRemoteControl.allowProjectEdit', "Orchestra Mobile から Division プロジェクトの編集を許可します。"),
		},
		[REMOTE_CONTROL_SETTING_ALLOW_COMMANDS]: {
			type: 'boolean',
			default: true,
			scope: ConfigurationScope.APPLICATION,
			description: localize('orchestraRemoteControl.allowCommands', "Orchestra Mobile からのコマンド実行とファイルを開く操作を許可します。"),
		},
	},
});

/** 1 メッセージあたりの本文の上限。長いツール結果でポーリングが重くならないようにする */
const MAX_MESSAGE_CHARS = 4_000;
/** 思考は補足なので、本文より短く切る */
const MAX_REASONING_CHARS = 2_000;
/** 1 回のスナップショットに載せる直近メッセージ数 */
const MAX_MESSAGES = 200;
const MAX_THREADS = 50;
const MAX_COMMANDS = 300;
/** モバイルで開ける・保存できる文書の大きさの上限 */
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
/** 文書のフォルダ (ワークスペース直下) */
const DIVISION_DIR = '.division';
/** モバイルで読み書きできる文書の拡張子 (デザインのページが読む CSS も読める) */
const DOCUMENT_EXTENSIONS = /\.(md|markdown|txt|html?|css)$/i;
const MARKET_RESEARCH_DOCUMENT = 'market-research.md';
/** 以前のマーケットリサーチ (論文) のファイル名。マーケットリサーチとして扱う */
const LEGACY_PAPER_DOCUMENT = 'paper.md';
const SPEC_DOCUMENT = 'specification.md';

class HttpError extends Error {
	constructor(readonly status: number, message: string, readonly detail?: string) {
		super(message);
	}
}

type Handler = (params: string[], request: RemoteControlIpcRequest) => Promise<unknown> | unknown;
type Route = { method: RemoteControlIpcRequest['method']; pattern: RegExp; handler: Handler };

const truncate = (text: string, max = MAX_MESSAGE_CHARS): string =>
	text.length > max ? `${text.slice(0, max)}…` : text;

const remoteReasoning = (reasoning: string | undefined): { reasoning?: string } =>
	reasoning?.trim() ? { reasoning: truncate(reasoning.trim(), MAX_REASONING_CHARS) } : {};

const asObject = (body: unknown): Record<string, unknown> =>
	body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : {};

const requireString = (value: unknown, name: string): string => {
	if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'invalid_request', `${name} is required`);
	return value;
};

const optionalString = (value: unknown): string | undefined => typeof value === 'string' ? value : undefined;

class OrchestraRemoteControlContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orchestraRemoteControl';

	private _revision = Date.now();
	/** .division の文書が変わるたびに進める (スナップショットの documentsRevision) */
	private _documentsRevision = 1;
	private readonly _routes: Route[] = [];

	constructor(
		@IChatThreadService private readonly _chatThreadService: IChatThreadService,
		@IKanbanService private readonly _kanbanService: IKanbanService,
		@IDivisionProjectService private readonly _divisionProjectService: IDivisionProjectService,
		@IVoidSettingsService private readonly _settingsService: IVoidSettingsService,
		@ICommandService private readonly _commandService: ICommandService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IFileService private readonly _fileService: IFileService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IEditorService private readonly _editorService: IEditorService,
		@IProductService private readonly _productService: IProductService,
		@IRemoteSessionSyncService private readonly _remoteSessionSyncService: IRemoteSessionSyncService,
	) {
		super();

		this._register(this._remoteSessionSyncService.setGateway({
			announce: (syncedAt?: number) => ipcRenderer.invoke(REMOTE_CONTROL_IPC_ANNOUNCE, syncedAt) as Promise<RemoteGatewayStatus>,
			copyPairingLink: async () => { await ipcRenderer.invoke(REMOTE_CONTROL_IPC_COPY_PAIRING_LINK); },
		}));

		// スナップショットの revision。どれかが変わったら進め、モバイルはこれで再描画を判断する
		const bump = () => { this._revision++; };
		this._register(this._chatThreadService.onDidChangeCurrentThread(bump));
		this._register(this._chatThreadService.onDidChangeStreamState(bump));
		this._register(this._kanbanService.onDidChangeState(bump));
		this._register(this._divisionProjectService.onDidChangeProject(bump));
		this._register(this._settingsService.onDidChangeState(bump));
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(bump));
		this._register(this._remoteSessionSyncService.onDidChangeSync(bump));
		// .division の文書 (マーケットリサーチ・仕様書・デザイン) が PC で書き換わったら、モバイルが開いている文書を読み直せるように
		this._register(this._fileService.onDidFilesChange(e => {
			const root = this._workspaceContextService.getWorkspace().folders[0]?.uri;
			if (root && e.affects(joinPath(root, DIVISION_DIR))) { this._documentsRevision++; bump(); }
		}));

		this._registerRoutes();

		const onRequest = (_event: unknown, request: RemoteControlIpcRequest) => { void this._handle(request); };
		ipcRenderer.on(REMOTE_CONTROL_IPC_REQUEST, onRequest);
		this._register({ dispose: () => ipcRenderer.removeListener(REMOTE_CONTROL_IPC_REQUEST, onRequest) });
		ipcRenderer.send(REMOTE_CONTROL_IPC_READY);
	}

	// -----------------------------------------------------------------------
	// ルーティング
	// -----------------------------------------------------------------------

	private _route(method: Route['method'], path: string, handler: Handler): void {
		// ':id' を 1 セグメントのキャプチャにする
		const pattern = new RegExp(`^${path.replace(/:[a-zA-Z]+/g, '([^/]+)')}$`);
		this._routes.push({ method, pattern, handler });
	}

	private async _handle(request: RemoteControlIpcRequest): Promise<void> {
		let response: RemoteControlIpcResponse;
		try {
			const body = await this._dispatch(request);
			response = { id: request.id, status: 200, body: body ?? { ok: true } };
		} catch (error) {
			response = error instanceof HttpError
				? { id: request.id, status: error.status, body: { error: error.message, detail: error.detail } }
				: { id: request.id, status: 500, body: { error: 'internal_error', detail: error instanceof Error ? error.message : String(error) } };
		}
		ipcRenderer.send(REMOTE_CONTROL_IPC_RESPONSE, response);
	}

	private async _dispatch(request: RemoteControlIpcRequest): Promise<unknown> {
		let pathMatched = false;
		for (const route of this._routes) {
			const match = route.pattern.exec(request.path);
			if (!match) continue;
			pathMatched = true;
			if (route.method !== request.method) continue;
			return route.handler(match.slice(1).map(decodeURIComponent), request);
		}
		throw new HttpError(pathMatched ? 405 : 404, pathMatched ? 'method_not_allowed' : 'not_found');
	}

	private _requirePermission(setting: string, what: string): void {
		if (this._configurationService.getValue<boolean>(setting) === false) {
			throw new HttpError(403, 'forbidden', `${what}は IDE の設定 (リモートコントロール) で無効になっています。`);
		}
	}

	private _registerRoutes(): void {
		const chat = () => this._requirePermission(REMOTE_CONTROL_SETTING_ALLOW_CHAT, 'エージェントの操作');
		const kanban = () => this._requirePermission(REMOTE_CONTROL_SETTING_ALLOW_KANBAN_EDIT, 'カンバンの編集');
		const project = () => this._requirePermission(REMOTE_CONTROL_SETTING_ALLOW_PROJECT_EDIT, 'プロジェクトの編集');
		const commands = () => this._requirePermission(REMOTE_CONTROL_SETTING_ALLOW_COMMANDS, 'コマンドの実行');

		// --- 全体 ---
		this._route('GET', '/api/state', () => this._snapshot());

		// --- カンバン ---
		this._route('GET', '/api/kanban', () => this._kanbanState());
		this._route('POST', '/api/kanban/reload', () => this._kanbanService.reload());
		this._route('PATCH', '/api/kanban/board', (_, { body }) => {
			kanban();
			this._kanbanService.setBoardTitle(requireString(asObject(body).title, 'title'));
		});
		this._route('POST', '/api/kanban/tasks', (_, { body }) => {
			kanban();
			const input = asObject(body);
			const task = this._kanbanService.createTask({
				title: requireString(input.title, 'title'),
				columnId: optionalString(input.columnId),
				description: optionalString(input.description),
				labels: Array.isArray(input.labels) ? input.labels.filter((l): l is string => typeof l === 'string') : undefined,
				priority: optionalString(input.priority) as KanbanTask['priority'] | undefined,
				dueDate: optionalString(input.dueDate),
				assignee: optionalString(input.assignee),
			});
			return { task };
		});
		this._route('PATCH', '/api/kanban/tasks/:id', ([taskId], { body }) => {
			kanban();
			const { id: _id, createdAt: _createdAt, ...patch } = asObject(body) as Partial<KanbanTask>;
			this._kanbanService.updateTask(this._requireTask(taskId).id, patch);
			return { task: this._findTask(taskId) };
		});
		this._route('DELETE', '/api/kanban/tasks/:id', ([taskId]) => {
			kanban();
			this._kanbanService.deleteTask(this._requireTask(taskId).id);
		});
		this._route('POST', '/api/kanban/tasks/:id/move', ([taskId], { body }) => {
			kanban();
			const input = asObject(body);
			const columnId = requireString(input.columnId, 'columnId');
			if (!this._kanbanService.state.board.columns.some(c => c.id === columnId)) throw new HttpError(404, 'column_not_found');
			const index = typeof input.index === 'number' && Number.isFinite(input.index) ? Math.max(0, Math.floor(input.index)) : Number.MAX_SAFE_INTEGER;
			this._kanbanService.moveTask(this._requireTask(taskId).id, columnId, index);
		});
		this._route('POST', '/api/kanban/tasks/:id/run', ([taskId]) => {
			kanban();
			// 完了までは待たない。進捗はスナップショットで見る
			void this._kanbanService.runTask(this._requireTask(taskId).id);
		});
		this._route('POST', '/api/kanban/tasks/:id/comments', ([taskId], { body }) => {
			kanban();
			this._kanbanService.addComment(this._requireTask(taskId).id, requireString(asObject(body).body, 'body'));
			return { task: this._findTask(taskId) };
		});
		this._route('POST', '/api/kanban/tasks/:id/checklist', ([taskId], { body }) => {
			kanban();
			this._kanbanService.addChecklistItem(this._requireTask(taskId).id, requireString(asObject(body).text, 'text'));
			return { task: this._findTask(taskId) };
		});
		this._route('PATCH', '/api/kanban/tasks/:id/checklist/:itemId', ([taskId, itemId], { body }) => {
			kanban();
			const input = asObject(body);
			this._kanbanService.updateChecklistItem(this._requireTask(taskId).id, itemId, {
				text: optionalString(input.text),
				done: typeof input.done === 'boolean' ? input.done : undefined,
			});
			return { task: this._findTask(taskId) };
		});
		this._route('DELETE', '/api/kanban/tasks/:id/checklist/:itemId', ([taskId, itemId]) => {
			kanban();
			this._kanbanService.deleteChecklistItem(this._requireTask(taskId).id, itemId);
		});
		this._route('POST', '/api/kanban/columns', (_, { body }) => {
			kanban();
			const { title, id: _id, ...patch } = asObject(body) as Partial<KanbanColumn>;
			const column = this._kanbanService.addColumn(requireString(title, 'title'));
			if (Object.keys(patch).length) this._kanbanService.updateColumn(column.id, patch);
			return { column: this._kanbanService.state.board.columns.find(c => c.id === column.id) ?? column };
		});
		this._route('PATCH', '/api/kanban/columns/:id', ([columnId], { body }) => {
			kanban();
			this._requireColumn(columnId);
			const { id: _id, ...patch } = asObject(body) as Partial<KanbanColumn>;
			this._kanbanService.updateColumn(columnId, patch);
		});
		this._route('DELETE', '/api/kanban/columns/:id', ([columnId], { body }) => {
			kanban();
			this._requireColumn(columnId);
			this._kanbanService.deleteColumn(columnId, optionalString(asObject(body).moveTasksTo));
		});
		this._route('POST', '/api/kanban/auto-run', async (_, { body }) => {
			kanban();
			const enabled = asObject(body).enabled;
			if (typeof enabled !== 'boolean') throw new HttpError(400, 'invalid_request', 'enabled must be a boolean');
			await this._kanbanService.setAutoRunEnabled(enabled);
		});
		this._route('POST', '/api/kanban/run-now', () => {
			kanban();
			void this._kanbanService.runNow();
		});
		this._route('POST', '/api/kanban/cancel', () => {
			kanban();
			return this._kanbanService.cancelCurrent();
		});

		// --- Division ---
		this._route('GET', '/api/division/projects', () => this._divisionState());
		this._route('GET', '/api/division/models', () => ({ providers: this._providerModels() }));
		this._route('POST', '/api/division/projects', async (_, { body }) => {
			project();
			const input = asObject(body);
			const projectId = requireString(input.projectId, 'projectId');
			if (this._divisionProjectService.projects.some(p => p.projectId === projectId)) {
				throw new HttpError(409, 'project_exists', `プロジェクト ${projectId} は既にあります。`);
			}
			await this._divisionProjectService.addProject({
				projectId,
				name: optionalString(input.name) || projectId,
				agents: this._parseAgents(input.agents) ?? [],
			});
			return this._divisionState();
		});
		this._route('PATCH', '/api/division/projects/:id', async ([projectId], { body }) => {
			project();
			const current = this._requireProject(projectId);
			const input = asObject(body);
			const agents = this._parseAgents(input.agents, current.agents);
			const name = optionalString(input.name);
			if (agents) this._requireSaved(await this._divisionProjectService.saveAgents(projectId, agents));
			if (name && name !== current.name) this._requireSaved(await this._divisionProjectService.renameProject(projectId, name));
			return this._divisionState();
		});
		this._route('DELETE', '/api/division/projects/:id', async ([projectId]) => {
			project();
			this._requireProject(projectId);
			await this._divisionProjectService.removeProject(projectId);
			return this._divisionState();
		});
		this._route('POST', '/api/division/projects/:id/activate', async ([projectId], { body }) => {
			project();
			this._requireProject(projectId);
			if (asObject(body).exclusive === false) await this._divisionProjectService.toggleActiveProject(projectId);
			else await this._divisionProjectService.setActiveProject(projectId);
			return this._divisionState();
		});
		this._route('POST', '/api/division/sync/pull', (_, { body }) => {
			project();
			return this._divisionProjectService.fetchFromSupabase(optionalString(asObject(body).projectId));
		});
		this._route('POST', '/api/division/sync/push', () => {
			project();
			return this._divisionProjectService.pushToSupabase();
		});

		// --- チャット ---
		this._route('GET', '/api/chat', () => this._chatState());
		this._route('GET', '/api/chat/threads', () => ({ threads: this._threads() }));
		this._route('POST', '/api/chat/message', (_, { body }) => {
			chat();
			const input = asObject(body);
			const message = requireString(input.message, 'message');
			const requestedThreadId = optionalString(input.threadId);
			if (input.newThread === true) {
				this._openNewThread();
			} else if (requestedThreadId && requestedThreadId !== this._remoteThreadId()) {
				this._requireThread(requestedThreadId);
				this._switchThread(requestedThreadId);
			}
			const threadId = this._remoteThreadId();
			const running = this._chatThreadService.streamState[threadId]?.isRunning;
			if (running) {
				throw new HttpError(409, 'agent_busy', running === 'awaiting_user'
					? 'エージェントがツールの承認を待っています。承認か却下をしてから送ってください。'
					: 'エージェントが実行中です。終わるのを待つか中断してから送ってください。');
			}
			// 完了は待たない。進捗はスナップショットで見る
			void this._chatThreadService.addUserMessageAndStreamResponse({ userMessage: message, threadId });
			return { threadId };
		});
		this._route('POST', '/api/chat/abort', async (_, { body }) => {
			chat();
			await this._chatThreadService.abortRunning(this._threadIdFrom(body));
			return this._chatState();
		});
		// エラーで止まった返答を、止まったところから続ける (IDE の「続ける」と同じ)
		this._route('POST', '/api/chat/continue', async (_, { body }) => {
			chat();
			const threadId = this._threadIdFrom(body);
			void this._chatThreadService.continueAfterError(threadId);
			return this._chatState();
		});
		this._route('POST', '/api/chat/new', () => {
			chat();
			this._openNewThread();
			return this._chatState();
		});
		this._route('POST', '/api/chat/threads/:id', ([threadId]) => {
			chat();
			this._requireThread(threadId);
			this._switchThread(threadId);
			return this._chatState();
		});
		// 止まっている理由がフローのレビュー (目標ループの「毎回確認」など) なら、ツールではなくそちらを進める
		this._route('POST', '/api/chat/approve', async (_, { body }) => {
			chat();
			const threadId = this._threadIdFrom(body);
			this._requireAwaitingApproval(threadId);
			if (this._pendingWorkflowReview(threadId)) await this._chatThreadService.approveWorkflowReview(threadId);
			else if (this._pendingFlowReview(threadId)) await this._chatThreadService.approveFlowReview(threadId, this._editedOutputs(threadId, asObject(body).editedOutputs));
			else this._chatThreadService.approveLatestToolRequest(threadId);
			return this._chatState();
		});
		// 承認待ちの成果物の全文 (スナップショットの pendingReview.content は途中で切ってある)
		this._route('GET', '/api/chat/review', (_, { query }) => {
			const threadId = this._threadIdFrom({ threadId: query.threadId });
			const review = this._pendingFlowReview(threadId);
			if (!review) throw new HttpError(409, 'not_awaiting_review', '承認待ちの成果物はありません。');
			const result: RemoteReviewOutputs = {
				flowRole: review.flowRole,
				title: review.mdFileName,
				outputs: this._reviewOutputs(review).map(o => ({ role: o.role, mdFileName: o.mdFileName, mdFilePath: o.mdFilePath, content: o.mdContent })),
			};
			return result;
		});
		this._route('POST', '/api/chat/reject', (_, { body }) => {
			chat();
			const threadId = this._threadIdFrom(body);
			this._requireAwaitingApproval(threadId);
			if (this._pendingWorkflowReview(threadId)) this._chatThreadService.rejectWorkflowReview(threadId);
			else if (this._pendingFlowReview(threadId)) this._chatThreadService.rejectFlowReview(threadId);
			else this._chatThreadService.rejectLatestToolRequest(threadId);
			return this._chatState();
		});
		// Leader のワークフロー案に答える: approve (workflow があれば編集後の内容で) / revise (feedback) / reject
		this._route('POST', '/api/chat/workflow', async (_, { body }) => {
			chat();
			const threadId = this._threadIdFrom(body);
			this._requireAwaitingApproval(threadId);
			if (!this._pendingWorkflowReview(threadId)) throw new HttpError(409, 'not_awaiting_workflow', 'ワークフロー案は承認待ちではありません。');
			const b = asObject(body);
			if (b.action === 'approve') {
				let workflow: DivisionWorkflow | undefined;
				if (b.workflow !== undefined) {
					const parsed = normalizeWorkflow(b.workflow);
					const errors = parsed ? workflowErrors(parsed) : ['ワークフローの形式が正しくありません。'];
					if (!parsed || errors.length) throw new HttpError(400, 'invalid_workflow', errors.join(' '));
					workflow = parsed;
				}
				await this._chatThreadService.approveWorkflowReview(threadId, workflow);
			} else if (b.action === 'revise') {
				const feedback = typeof b.feedback === 'string' ? b.feedback.trim() : '';
				if (!feedback) throw new HttpError(400, 'invalid_request', '差し戻すときは feedback を書いてください。');
				await this._chatThreadService.reviseWorkflowReview(threadId, feedback);
			} else if (b.action === 'reject') {
				this._chatThreadService.rejectWorkflowReview(threadId);
			} else {
				throw new HttpError(400, 'invalid_request', 'action は approve / revise / reject のどれかです。');
			}
			return this._chatState();
		});
		this._route('POST', '/api/chat/goal-loop', async (_, { body }) => {
			chat();
			const mode = asObject(body).mode;
			if (mode !== 'auto' && mode !== 'confirm') throw new HttpError(400, 'invalid_request', 'mode は auto か confirm を指定してください。');
			await this._settingsService.setGlobalSetting('divisionGoalLoopMode', mode);
			return this._chatState();
		});

		// --- コマンド / ファイル ---
		this._route('GET', '/api/commands', (_, { query }) => {
			const q = (query.q ?? '').toLowerCase();
			const ids = [...CommandsRegistry.getCommands().keys()]
				.filter(id => !id.startsWith('_') && (!q || id.toLowerCase().includes(q)))
				.sort()
				.slice(0, MAX_COMMANDS);
			return { commands: ids };
		});
		this._route('POST', '/api/commands/run', async (_, { body }) => {
			commands();
			const input = asObject(body);
			const commandId = requireString(input.commandId, 'commandId');
			if (!CommandsRegistry.getCommand(commandId)) throw new HttpError(404, 'command_not_found', commandId);
			const result = await this._commandService.executeCommand(commandId, ...(Array.isArray(input.args) ? input.args : []));
			return { result: this._toJson(result) };
		});
		this._route('GET', '/api/files/list', async (_, { query }) => {
			const { root, uri, path } = this._resolveWorkspacePath(query.path ?? '');
			const stat = await this._fileService.resolve(uri).catch(() => undefined);
			if (!stat) throw new HttpError(404, 'file_not_found', path);
			if (!stat.isDirectory) throw new HttpError(400, 'not_a_directory', path);
			const children: RemoteFileEntry[] = (stat.children ?? [])
				.map(child => ({ name: child.name, isDirectory: child.isDirectory, path: relativePath(root, child.resource) ?? child.name }))
				.sort((a, b) => a.isDirectory === b.isDirectory ? a.name.localeCompare(b.name) : a.isDirectory ? -1 : 1);
			return { path, children };
		});
		this._route('POST', '/api/files/open', async (_, { body }) => {
			commands();
			const { uri, path } = this._resolveWorkspacePath(requireString(asObject(body).path, 'path'));
			const stat = await this._fileService.stat(uri).catch(() => undefined);
			if (!stat) throw new HttpError(404, 'file_not_found', path);
			if (stat.isDirectory) throw new HttpError(400, 'is_a_directory', path);
			await this._editorService.openEditor({ resource: uri, options: { pinned: true } });
		});

		// --- 文書 (.division のマーケットリサーチ・仕様書・デザイン・成果物) ---
		this._route('GET', '/api/documents', async () => ({ documents: await this._listDocuments(), revision: this._documentsRevision }));
		this._route('GET', '/api/documents/content', async (_, { query }) => {
			const { uri, path } = this._resolveDocumentPath(query.path ?? '');
			const stat = await this._fileService.stat(uri).catch(() => undefined);
			if (!stat || stat.isDirectory) throw new HttpError(404, 'file_not_found', path);
			if (stat.size > MAX_DOCUMENT_BYTES) throw new HttpError(413, 'document_too_large', `${path} は大きすぎて開けません。`);
			const content = (await this._fileService.readFile(uri)).value.toString();
			const result: RemoteDocumentContent = { path, content, size: stat.size, mtime: stat.mtime };
			return result;
		});
		// 保存。baseMtime (開いたときの mtime) が今のファイルと違えば 409 (PC やエージェントが先に書き換えた)
		this._route('POST', '/api/documents/content', async (_, { body }) => {
			project();
			const input = asObject(body);
			const { uri, path } = this._resolveDocumentPath(requireString(input.path, 'path'));
			if (typeof input.content !== 'string') throw new HttpError(400, 'invalid_request', 'content is required');
			const buffer = VSBuffer.fromString(input.content);
			if (buffer.byteLength > MAX_DOCUMENT_BYTES) throw new HttpError(413, 'document_too_large', `${path} は大きすぎて保存できません。`);
			const stat = await this._fileService.stat(uri).catch(() => undefined);
			if (stat?.isDirectory) throw new HttpError(400, 'is_a_directory', path);
			if (typeof input.baseMtime === 'number' && stat && stat.mtime !== input.baseMtime) {
				throw new HttpError(409, 'document_changed', `${path} は開いたあとで PC 側で書き換えられました。読み直してから保存してください。`);
			}
			const saved = await this._fileService.writeFile(uri, buffer);
			this._documentsRevision++;
			this._revision++;
			const result: RemoteDocumentContent = { path, content: input.content, size: saved.size, mtime: saved.mtime };
			return result;
		});
	}

	/** 承認待ちのレビューの成果物 (複数の役割をまとめて確認するときは allFlowOutputs) */
	private _reviewOutputs(review: NonNullable<ReturnType<OrchestraRemoteControlContribution['_pendingFlowReview']>>) {
		return review.allFlowOutputs?.length
			? review.allFlowOutputs
			: [{ role: review.flowRole, mdFileName: review.mdFileName, mdFilePath: review.mdFilePath, mdContent: review.mdContent }];
	}

	/** POST /api/chat/approve の editedOutputs を検証する。承認待ちの成果物のうち、中身が変わったものだけを返す */
	private _editedOutputs(threadId: string, raw: unknown): Array<{ mdFileName: string; mdContent: string }> | undefined {
		if (raw === undefined || raw === null) return undefined;
		if (!Array.isArray(raw)) throw new HttpError(400, 'invalid_request', 'editedOutputs must be an array');
		const review = this._pendingFlowReview(threadId);
		if (!review) return undefined;
		const outputs = this._reviewOutputs(review);
		const edited: Array<{ mdFileName: string; mdContent: string }> = [];
		for (const entry of raw) {
			const e = asObject(entry);
			const name = requireString(e.mdFileName, 'editedOutputs[].mdFileName');
			if (typeof e.mdContent !== 'string' || !e.mdContent.trim()) throw new HttpError(400, 'invalid_request', `${name} の中身が空です。`);
			const original = outputs.find(o => o.mdFileName === name);
			if (!original) throw new HttpError(400, 'invalid_request', `${name} は承認待ちの成果物ではありません。`);
			if (e.mdContent !== original.mdContent) edited.push({ mdFileName: name, mdContent: e.mdContent });
		}
		if (!edited.length) return undefined;
		// 編集しなかった成果物もそのまま送る (デスクトップのチャットの承認と同じ形)
		return outputs.map(o => edited.find(e => e.mdFileName === o.mdFileName) ?? { mdFileName: o.mdFileName, mdContent: o.mdContent })
			.filter(o => o.mdContent.trim());
	}

	/** .division の下の文書のパスだけを受け付ける (それ以外・'..' は 403) */
	private _resolveDocumentPath(rawPath: string): { uri: URI; path: string } {
		const { root, uri, path } = this._resolveWorkspacePath(rawPath);
		if (!isEqualOrParent(uri, joinPath(root, DIVISION_DIR)) || !DOCUMENT_EXTENSIONS.test(path)) {
			throw new HttpError(403, 'not_a_document', `${rawPath} は .division の文書ではありません。`);
		}
		return { uri, path };
	}

	private async _listDocuments(): Promise<RemoteDocument[]> {
		const root = this._workspaceContextService.getWorkspace().folders[0]?.uri;
		if (!root) throw new HttpError(409, 'no_workspace', 'IDE でフォルダが開かれていません。');
		const dir = joinPath(root, DIVISION_DIR);
		const stat = await this._fileService.resolve(dir, { resolveMetadata: true }).catch(() => undefined);
		if (!stat?.isDirectory) return [];
		const docs: RemoteDocument[] = [];
		const entry = (resource: URI, name: string, kind: RemoteDocumentKind, size: number, mtime: number): RemoteDocument =>
			({ path: relativePath(root, resource) ?? `${DIVISION_DIR}/${name}`, name, kind, size, mtime });
		for (const child of stat.children ?? []) {
			if (child.isDirectory) {
				if (child.name !== DESIGN_DIR) continue;
				const design = await this._fileService.resolve(child.resource, { resolveMetadata: true }).catch(() => undefined);
				const pages = (design?.children ?? []).filter(c => !c.isDirectory && /\.html?$/i.test(c.name));
				const order = sortDesignPageNames(pages.map(p => p.name));
				for (const name of order) {
					const page = pages.find(p => p.name === name)!;
					docs.push(entry(page.resource, `${DESIGN_DIR}/${name}`, 'design', page.size ?? 0, page.mtime ?? 0));
				}
				continue;
			}
			if (child.name === LEGACY_DESIGN_FILE) { docs.push(entry(child.resource, child.name, 'design', child.size ?? 0, child.mtime ?? 0)); continue; }
			if (!/\.(md|markdown)$/i.test(child.name)) continue;
			const kind: RemoteDocumentKind = (child.name === MARKET_RESEARCH_DOCUMENT || child.name === LEGACY_PAPER_DOCUMENT) ? 'market-research' : child.name === SPEC_DOCUMENT ? 'specification' : 'output';
			docs.push(entry(child.resource, child.name, kind, child.size ?? 0, child.mtime ?? 0));
		}
		const rank: Record<RemoteDocumentKind, number> = { 'market-research': 0, specification: 1, design: 2, output: 3 };
		return docs.sort((a, b) => rank[a.kind] - rank[b.kind] || (a.kind === 'design' ? 0 : a.name.localeCompare(b.name)));
	}

	// -----------------------------------------------------------------------
	// 状態の組み立て
	// -----------------------------------------------------------------------

	private _snapshot() {
		return {
			ide: this._ideInfo(),
			division: this._divisionState(),
			kanban: this._kanbanState(),
			chat: this._chatState(),
			threads: this._threads(),
			remoteSession: this._remoteSessionInfo(),
			documentsRevision: this._documentsRevision,
			revision: this._revision,
			generatedAt: Date.now(),
		};
	}

	private _ideInfo(): RemoteIdeInfo {
		const workspace = this._workspaceContextService.getWorkspace();
		return {
			protocolVersion: REMOTE_CONTROL_PROTOCOL_VERSION,
			appName: this._productService.nameLong || 'Orchestra',
			version: this._productService.version,
			workspaceName: workspace.folders[0]?.name ?? '',
			workspaceFolders: workspace.folders.map(f => f.uri.fsPath),
			uiLanguage: language,
		};
	}

	private _kanbanState() {
		const { board, isLoaded, source, isPolling, isRunning, awaitingApproval, runningTaskId, queuedTaskIds, lastPolledAt, lastError } = this._kanbanService.state;
		const autoRunEnabled = (this._settingsService.state.globalSettings.kanban ?? defaultKanbanSettings).autoRunEnabled;
		return {
			board,
			runtime: { isLoaded, source, isPolling, isRunning, awaitingApproval, runningTaskId, queuedTaskIds, lastPolledAt, lastError, autoRunEnabled },
		};
	}

	private _divisionState(): RemoteDivisionState {
		const service = this._divisionProjectService;
		return {
			projects: service.projects.map(p => ({
				projectId: p.projectId,
				name: p.name,
				agents: p.agents.map(a => ({ role: a.role, provider: a.provider, model: a.model })),
				isActive: service.isProjectActive(p.projectId),
			})),
			activeProjectIds: [...service.activeProjectIds],
			configPath: service.projectConfigUri?.fsPath ?? null,
			hasProject: service.hasProject,
		};
	}

	private _roleProviderOptions() {
		const { settingsOfProvider, globalSettings } = this._settingsService.state;
		return roleProviderOptions(settingsOfProvider, globalSettings.divisionProviders);
	}

	private _providerModels(): { provider: string; displayName: string; models: string[] }[] {
		// ロールに選べるのは、Division API から取得した Supabase で isEnabled = true のプロバイダ / モデルのみ
		return this._roleProviderOptions().map(o => ({ provider: o.value, displayName: o.displayName, models: o.models }));
	}

	/**
	 * モバイルのチャットが向くスレッド。`/remote-control` で同期中ならそのスレッド、
	 * そうでなければデスクトップで開いているスレッド。
	 */
	private _remoteThreadId(): string {
		const synced = this._remoteSessionSyncService.synced;
		if (synced && this._chatThreadService.state.allThreads[synced.threadId]) return synced.threadId;
		return this._chatThreadService.state.currentThreadId;
	}

	/** 同期中はデスクトップの表示を動かさず、モバイルの向き先だけ変える */
	private _switchThread(threadId: string): void {
		if (this._remoteSessionSyncService.synced) this._remoteSessionSyncService.retarget(threadId);
		else this._chatThreadService.switchToThread(threadId);
	}

	private _openNewThread(): void {
		this._chatThreadService.openNewThread();
		if (this._remoteSessionSyncService.synced) this._remoteSessionSyncService.retarget(this._chatThreadService.state.currentThreadId);
	}

	private _remoteSessionInfo(): RemoteSessionInfo | null {
		const synced = this._remoteSessionSyncService.synced;
		if (!synced || !this._chatThreadService.state.allThreads[synced.threadId]) return null;
		return { threadId: synced.threadId, title: this._threadTitle(synced.threadId), syncedAt: synced.syncedAt };
	}

	private _chatState(): RemoteChatState {
		const threadId = this._remoteThreadId();
		const thread = this._chatThreadService.state.allThreads[threadId];
		const stream = this._chatThreadService.streamState[threadId];
		const messages = (thread?.messages ?? []).map(m => this._toRemoteMessage(m)).filter((m): m is RemoteChatMessage => !!m);

		// ストリーミング中の返答はまだ messages に入っていないので末尾に足す
		if (stream?.isRunning === 'LLM' && (stream.llmInfo.displayContentSoFar || stream.llmInfo.reasoningSoFar)) {
			messages.push({
				role: 'assistant',
				text: truncateChatTextForRemote(stream.llmInfo.displayContentSoFar, MAX_MESSAGE_CHARS),
				...remoteReasoning(stream.llmInfo.reasoningSoFar),
			});
		} else if (stream?.isRunning === 'tool') {
			messages.push({ role: 'tool', text: '実行中…', toolName: stream.toolInfo.toolName });
		}

		const awaitingApproval = stream?.isRunning === 'awaiting_user';
		const review = awaitingApproval ? this._pendingFlowReview(threadId) : undefined;
		const pendingReview: RemotePendingReview | null = review ? {
			flowRole: review.flowRole,
			title: review.flowRole === 'goal-loop' ? '目標はまだ達成されていません' : review.mdFileName,
			content: truncate(review.mdContent),
			completed: review.completedTaskIndex + 1,
			total: review.totalTasks,
			// goal-loop は成果物ではなく次のラウンドへ進むかの確認なので、編集するものは無い
			...(review.flowRole === 'goal-loop' ? {} : { outputs: this._reviewOutputs(review).map(o => ({ role: o.role, mdFileName: o.mdFileName })) }),
			contentTruncated: review.mdContent.length > MAX_MESSAGE_CHARS,
		} : null;

		const wr = awaitingApproval ? this._pendingWorkflowReview(threadId) : undefined;
		const pendingWorkflow: RemotePendingWorkflow | null = wr ? { workflow: wr.workflow, input: truncate(wr.input), ...(wr.leader ? { leader: wr.leader } : {}) } : null;

		return {
			threadId,
			messages: messages.slice(-MAX_MESSAGES),
			tasks: localTaskGroups(localTaskSource(thread?.messages ?? []), stream?.llmInfo?.displayContentSoFar ?? '', !!stream?.isRunning),
			isRunning: !!stream?.isRunning,
			awaitingApproval,
			pendingReview,
			pendingWorkflow,
			goalLoopMode: this._goalLoopMode(),
			error: stream?.error?.message,
		};
	}

	/** 最後のメッセージが未回答の Leader のワークフロー案なら、それを返す */
	private _pendingWorkflowReview(threadId: string) {
		const messages = this._chatThreadService.state.allThreads[threadId]?.messages ?? [];
		const last = messages[messages.length - 1];
		return last?.role === 'workflow_review' && last.status === 'pending' ? last : undefined;
	}

	/** 最後のメッセージが未回答のフローのレビューなら、それを返す */
	private _pendingFlowReview(threadId: string) {
		const messages = this._chatThreadService.state.allThreads[threadId]?.messages ?? [];
		const last = messages[messages.length - 1];
		return last?.role === 'flow_review' && last.status === 'pending' ? last : undefined;
	}

	private _goalLoopMode(): RemoteGoalLoopMode | null {
		const { modelSelectionOfFeature, globalSettings } = this._settingsService.state;
		if (modelSelectionOfFeature.Chat?.providerName !== 'divisionAPI') return null;
		return globalSettings.divisionGoalLoopMode ?? 'auto';
	}

	private _toRemoteMessage(message: ChatMessage): RemoteChatMessage | undefined {
		switch (message.role) {
			case 'user':
				return { role: 'user', text: truncate(message.displayContent || message.content) };
			case 'assistant':
				return { role: 'assistant', text: truncateChatTextForRemote(message.displayContent, MAX_MESSAGE_CHARS), ...remoteReasoning(message.reasoning) };
			case 'tool': {
				const text = message.type === 'tool_request' ? '承認待ち'
					: message.type === 'running_now' ? '実行中…'
						: message.type === 'rejected' ? '却下されました'
							: message.content;
				return { role: 'tool', text: truncate(text ?? ''), toolName: message.name };
			}
			case 'interrupted_streaming_tool':
				return { role: 'interrupted', text: '中断されました', toolName: message.name };
			case 'checkpoint':
				return { role: 'checkpoint', text: '' };
			case 'flow_review':
				return { role: 'system', text: truncate(`${message.flowRole}: ${message.mdFileName} (${message.status})`) };
			case 'compaction':
				return { role: 'system', text: '会話が長くなったので、ここまでの経緯を要約しました' };
			case 'workflow_review':
				return { role: 'system', text: `ワークフロー案 (${message.status === 'pending' ? '承認待ち' : message.status === 'approved' ? '承認済み' : message.status === 'revised' ? '差し戻し' : '中止'})` };
			default:
				return undefined;
		}
	}

	private _threads(): RemoteThreadSummary[] {
		return Object.values(this._chatThreadService.state.allThreads)
			.filter((t): t is NonNullable<typeof t> => !!t && t.messages.length > 0)
			.sort((a, b) => b.lastModified.localeCompare(a.lastModified))
			.slice(0, MAX_THREADS)
			.map(t => ({
				threadId: t.id,
				title: this._threadTitle(t.id),
				lastModified: t.lastModified,
				messageCount: t.messages.length,
			}));
	}

	private _threadTitle(threadId: string): string {
		const firstUser = this._chatThreadService.state.allThreads[threadId]?.messages.find(m => m.role === 'user');
		const title = firstUser?.role === 'user' ? (firstUser.displayContent || firstUser.content).trim().split('\n')[0] : '';
		return truncate(title || '(無題)', 80);
	}

	// -----------------------------------------------------------------------
	// 入力の検証
	// -----------------------------------------------------------------------

	private _findTask(taskId: string): KanbanTask | null {
		return this._kanbanService.state.board.tasks.find(t => t.id === taskId) ?? null;
	}

	private _requireTask(taskId: string): KanbanTask {
		const task = this._findTask(taskId);
		if (!task) throw new HttpError(404, 'task_not_found', taskId);
		return task;
	}

	private _requireColumn(columnId: string): void {
		if (!this._kanbanService.state.board.columns.some(c => c.id === columnId)) throw new HttpError(404, 'column_not_found', columnId);
	}

	private _requireProject(projectId: string): DivisionProjectConfig {
		const project = this._divisionProjectService.projects.find(p => p.projectId === projectId);
		if (!project) throw new HttpError(404, 'project_not_found', projectId);
		return project;
	}

	private _requireThread(threadId: string): void {
		if (!this._chatThreadService.state.allThreads[threadId]) throw new HttpError(404, 'thread_not_found', threadId);
	}

	private _threadIdFrom(body: unknown): string {
		const threadId = optionalString(asObject(body).threadId) || this._remoteThreadId();
		this._requireThread(threadId);
		return threadId;
	}

	private _requireAwaitingApproval(threadId: string): void {
		if (this._chatThreadService.streamState[threadId]?.isRunning !== 'awaiting_user') {
			throw new HttpError(409, 'not_awaiting_approval', '承認待ちのツールはありません。');
		}
	}

	/** 保存できなかったときは、成功として返さずに理由を伝える */
	private _requireSaved(result: DivisionSaveResult): void {
		if (result.status !== 'error') return;
		const { reason, roles, savedRoles, httpStatus } = result;
		const statusOfReason: Partial<Record<typeof reason, number>> = { forbidden: 403, notFound: 404, signIn: 409, duplicate: 400, unsupported: 400, disk: 500 };
		throw new HttpError(statusOfReason[reason] ?? 502, `division_save_${reason}`, [
			'Division プロジェクトを保存できませんでした。',
			httpStatus ? `サーバーの応答: HTTP ${httpStatus}。` : '',
			roles.length > 0 ? `保存できなかったロール: ${roles.join(', ')}。` : '',
			savedRoles ? `保存済みのロール: ${savedRoles.join(', ')}。` : '',
		].join(''));
	}

	/** 指定の無い項目 (effort など) は、同じロールの今の値 (current) を引き継ぐ */
	private _parseAgents(raw: unknown, current: RoleAssignment[] = []): RoleAssignment[] | undefined {
		if (!Array.isArray(raw)) return undefined;
		// Orchestra のプロバイダ名に加えて、Division のプロバイダ (例: typesafe) も受け付ける
		const knownProviders = new Set<string>([...providerNames, ...this._roleProviderOptions().map(o => o.value)]);
		return raw.map((entry, i) => {
			const a = asObject(entry);
			const provider = requireString(a.provider, `agents[${i}].provider`);
			if (!knownProviders.has(provider)) throw new HttpError(400, 'invalid_request', `agents[${i}].provider: unknown provider ${provider}`);
			const role = requireString(a.role, `agents[${i}].role`) as AgentRole;
			const ofRole = current.filter(c => c.role === role);
			const { effort: currentEffort, ...rest }: Partial<RoleAssignment> = ofRole.find(c => c.provider === provider) ?? ofRole[0] ?? {};
			const effort = 'effort' in a ? normalizeReasoningEffort(a.effort) : currentEffort;
			return {
				...rest,
				...(effort ? { effort } : {}),
				role,
				provider,
				model: requireString(a.model, `agents[${i}].model`),
			};
		});
	}

	/** ワークスペース内の相対パスだけを受け付ける ('..' でルートの外へ出るものは拒否) */
	private _resolveWorkspacePath(rawPath: string): { root: URI; uri: URI; path: string } {
		const root = this._workspaceContextService.getWorkspace().folders[0]?.uri;
		if (!root) throw new HttpError(409, 'no_workspace', 'IDE でフォルダが開かれていません。');
		const segments = rawPath.split(/[\\/]+/).filter(s => s && s !== '.');
		const uri = segments.length ? joinPath(root, ...segments) : root;
		if (!isEqualOrParent(uri, root)) throw new HttpError(403, 'outside_workspace', rawPath);
		return { root, uri, path: relativePath(root, uri) ?? '' };
	}

	/** コマンドの戻り値は何でもあり得るので、JSON にできないものは捨てる */
	private _toJson(value: unknown): unknown {
		if (value === undefined) return null;
		try {
			return JSON.parse(JSON.stringify(value)) ?? null;
		} catch {
			return null;
		}
	}
}

registerWorkbenchContribution2(OrchestraRemoteControlContribution.ID, OrchestraRemoteControlContribution, WorkbenchPhase.AfterRestored);
