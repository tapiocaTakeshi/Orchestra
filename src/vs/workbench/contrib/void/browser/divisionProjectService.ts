/*--------------------------------------------------------------------------------------
 *  Division Project Service
 *  Manages .division/projects.json per workspace for project-local agent role assignments.
 *  Supports multiple division projects with an active project selection.
 *  Auto-syncs project data to Supabase when projects change (push), and periodically
 *  polls Supabase for role/provider changes made remotely (pull), so local roles stay
 *  in sync without requiring a manual "Pull from Remote".
 *--------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../base/common/uuid.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { AgentRole, RETIRED_ROLE_TO_DIVISION_ROLE, defaultRoleAssignments, displayInfoOfProviderName, isDivisionRole, normalizeReasoningEffort, ProviderName, providerNames, ReasoningEffort, RoleAssignment, RoleProvider } from '../common/voidSettingsTypes.js';
import { IVoidSettingsService } from '../common/voidSettingsService.js';
import { divisionProviderIdOfRoleProvider, roleModelOptionsOfProvider } from '../common/divisionModelCatalog.js';
import * as dom from '../../../../base/browser/dom.js';
import { ProxyChannel } from '../../../../base/parts/ipc/common/ipc.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { CLOUD_AGENT_CHANNEL_NAME, CloudAgentResponse, DIVISION_PROJECTS_API_PREFIX, ICloudAgentMainService } from '../common/cloudAgentTypes.js';
import { DIVISION_API_BASE_URL } from '../common/divisionAuthConfig.js';
import { ensureDivisionSession } from '../common/divisionSession.js';
import { changedRoles, duplicateAssignments, mergeRemoteAgents, rolesNotApplied } from '../common/divisionProjectModels.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { bindDivisionSession } from './react/out/division-session/index.js';


// --- Auto-pull configuration ---
// Supabase 側（Web ダッシュボード等）でロール/プロバイダが変更された場合に、
// 手動で "Pull from Remote" を叩かなくても自動的にローカルへ反映されるようにする。
const AUTO_PULL_INTERVAL_MS = 60 * 1000; // 1 minute

// 通信エラーで push に失敗したときの再試行 (指数バックオフで最大 3 回)
const PUSH_RETRY_DELAYS_MS = [500, 1000, 2000];
const PUSH_TIMEOUT_MS = 15 * 1000;


// --- Canonical ID normalizers ---
// projects.json と Supabase から流入する値は表示名や別名で汚れていることがあるため、
// 内部 ProviderName / AgentRole に正規化する。

const ALL_AGENT_ROLES: AgentRole[] = [
	'leader', 'coder', 'planner', 'search', 'research',
	'design', 'writing', 'ideaman', 'filesearch', 'image', 'review',
];

const PROVIDER_ALIASES: Record<string, ProviderName> = {
	'google': 'gemini',
	'google ai': 'gemini',
	'googleai': 'gemini',
	'open ai': 'openAI',
	'openai': 'openAI',
	'claude': 'anthropic',
	'grok': 'xAI',
	'xai': 'xAI',
	'azure': 'microsoftAzure',
	'bedrock': 'awsBedrock',
	'vertex': 'googleVertex',
	'lm studio': 'lmStudio',
	'lmstudio': 'lmStudio',
	'litellm': 'liteLLM',
	'vllm': 'vLLM',
	'openrouter': 'openRouter',
	'openai-compatible': 'openAICompatible',
	'openaicompatible': 'openAICompatible',
	'division api': 'divisionAPI',
	'divisionapi': 'divisionAPI',
};

const ROLE_ALIASES: Record<string, AgentRole> = {
	'reviewer': 'review',
	'designer': 'design',
	'imager': 'image',
	'planning': 'planner',
	'idea man': 'ideaman',
	'idea-man': 'ideaman',
	'deep-research': 'research',
	'deep-researcher': 'research',
	'coding': 'coder',
	'writer': 'writing',
	'searcher': 'search',
	'researcher': 'research',
	'file-searcher': 'filesearch',
	'filesearcher': 'filesearch',
	'file_searcher': 'filesearch',
	'file search': 'filesearch',
};

// Supabase の Role.id (= サーバーのロール slug) は一部 Orchestra 内部名と違う。
// 同期時は ROLE_ALIASES の逆向きでサーバー側の名前にする (Role に無い ID は外部キー違反で入らない)。
const AGENT_ROLE_TO_SUPABASE_ID: Partial<Record<AgentRole, string>> = {
	review: 'reviewer',
	design: 'designer',
	writing: 'writer',
	search: 'searcher',
	research: 'researcher',
};

function normalizeProviderName(value: string | undefined | null): ProviderName | null {
	if (!value) return null;
	const raw = String(value).trim();
	if (!raw) return null;

	if ((providerNames as string[]).includes(raw)) return raw as ProviderName;

	const lower = raw.toLowerCase();
	const ciMatch = providerNames.find(p => p.toLowerCase() === lower);
	if (ciMatch) return ciMatch;

	for (const p of providerNames) {
		try {
			if (displayInfoOfProviderName(p).title.toLowerCase() === lower) return p;
		} catch { /* ignore */ }
	}

	if (PROVIDER_ALIASES[lower]) return PROVIDER_ALIASES[lower];

	return null;
}

function normalizeAgentRole(value: string | undefined | null): AgentRole | null {
	if (!value) return null;
	const raw = String(value).trim();
	if (!raw) return null;

	const lower = raw.toLowerCase();
	const direct = ALL_AGENT_ROLES.find(r => r.toLowerCase() === lower);
	if (direct) return direct;

	if (ROLE_ALIASES[lower]) return ROLE_ALIASES[lower];

	return null;
}


// --- Supabase canonical IDs ---
// Supabase 側の Provider.id は CHECK 制約 (anthropic / openai / google / perplexity / xai / deepseek)
// のいずれかでなければ INSERT/UPSERT 不可。内部 ProviderName からの対応表を一元管理する。
const PROVIDER_NAME_TO_SUPABASE_ID: Partial<Record<ProviderName, string>> = {
	anthropic: 'anthropic',
	openAI: 'openai',
	deepseek: 'deepseek',
	gemini: 'google',
	xAI: 'xai',
	perplexity: 'perplexity',
};

function toSupabaseProviderId(providerName: string | undefined | null): string | null {
	const canonical = normalizeProviderName(providerName ?? null);
	if (!canonical) return null;
	return PROVIDER_NAME_TO_SUPABASE_ID[canonical] ?? null;
}


// --- Supabase configuration ---

const SUPABASE_URL = 'https://wmhrbhcnxglvqwvnbxlt.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndtaHJiaGNueGdsdnF3dm5ieGx0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU3OTg1MDAsImV4cCI6MjA5MTM3NDUwMH0.4qjCIOjFwm4XnmtqZN_N0zcZlhjGc2GQ4-x7ygMa3hM';

const SUPABASE_READ_HEADERS: Record<string, string> = {
	'apikey': SUPABASE_ANON_KEY,
	'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
};


// --- Division Project types ---

export type DivisionProjectConfig = {
	projectId: string;
	name: string;
	/** 保存済みの割り当て。実行に使うのは常にこの値 */
	agents: RoleAssignment[];
	/** 設定画面で選んだが、まだ保存できていない割り当て (再起動後も残す) */
	draftAgents?: RoleAssignment[];
	/** ローカルには保存したが、まだ push できていないロール。pull で上書きしない */
	unsyncedRoles?: AgentRole[];
};

export type DivisionSaveFailure = 'disk' | 'network' | 'signIn' | 'forbidden' | 'rejected' | 'duplicate' | 'unsupported' | 'notApplied' | 'notFound';
export type DivisionSaveResult =
	| { status: 'saved' | 'localOnly'; roles: AgentRole[] }
	/** roles は保存できなかったロール。savedRoles は同じ操作で保存できたロール (無ければ省略) */
	| { status: 'error'; reason: DivisionSaveFailure; roles: AgentRole[]; savedRoles?: AgentRole[]; httpStatus?: number };

type PushFailure = { ok: false; reason: DivisionSaveFailure; httpStatus?: number };
type PushResult = { ok: true } | PushFailure;
/**
 * applied はサーバーから読み戻して反映を確かめたロール。failure は最初の失敗の理由。
 * 書き込みを拒否されても、サーバーの値が既に同じなら failed は空で failure だけが入る。
 */
type PushOutcome = { applied: AgentRole[]; failed: AgentRole[]; failure?: PushFailure };
type WriteCredentials = { token: string; userId: string };

/** Division API の RoleAssignment (Role / Provider を埋め込んだもの) */
type RemoteAssignment = {
	roleId: string;
	providerId: string;
	priority: number;
	config: string;
	Role?: { id: string; slug?: string; name?: string } | null;
	Provider?: { id: string; name?: string; displayName?: string } | null;
};

/** On-disk format for .division/projects.json */
export type DivisionProjectsFile = {
	activeProjectIds: string[];
	projects: DivisionProjectConfig[];
};

const DEFAULT_DIVISION_PROJECT_NAME = 'Default Division Project';

const defaultDivisionProjectConfig = (): DivisionProjectConfig => ({
	projectId: '',
	name: DEFAULT_DIVISION_PROJECT_NAME,
	agents: [...defaultRoleAssignments],
});

const defaultDivisionProjectsFile = (): DivisionProjectsFile => {
	const project = defaultDivisionProjectConfig();
	return {
		activeProjectIds: [project.projectId],
		projects: [project],
	};
};


// --- Service interface ---

export const IDivisionProjectService = createDecorator<IDivisionProjectService>('DivisionProjectService');

export interface IDivisionProjectService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeProject: Event<void>;

	/** The first active project config (null if no workspace) */
	readonly projectConfig: DivisionProjectConfig | null;

	/** All active project configs */
	readonly activeProjects: DivisionProjectConfig[];

	/** All configured division projects */
	readonly projects: DivisionProjectConfig[];

	/** The IDs of the currently active projects */
	readonly activeProjectIds: string[];

	readonly projectConfigUri: URI | null;

	/** Whether a .division/projects.json exists in the workspace */
	readonly hasProject: boolean;

	/** Re-read the config from disk */
	reload(): Promise<void>;

	/** プロジェクト名を変え、サーバーに反映されたことを確かめる。失敗したときは元の名前のまま */
	renameProject(projectId: string, name: string): Promise<DivisionSaveResult>;

	/** 未保存の選択を残す。null で破棄する。実行に使う値は変わらない */
	setDraftAgents(projectId: string, agents: RoleAssignment[] | null): Promise<void>;

	/**
	 * ロール割り当てを保存し、サーバーに反映されたことを確かめる。
	 * 失敗したロールは実行に使う値を変更前のまま保ち、選択を draftAgents に残す。
	 */
	saveAgents(projectId: string, agents: RoleAssignment[]): Promise<DivisionSaveResult>;

	/** サーバーに同期できるプロバイダか */
	isSyncableProvider(provider: RoleProvider): boolean;

	/** 編集・実行の対象にするプロジェクトを選ぶ (ほかの有効なプロジェクトは有効のまま) */
	selectProject(projectId: string): Promise<void>;

	/** Toggle a project's active state */
	toggleActiveProject(projectId: string): Promise<void>;

	/** Set a project as the only active project (exclusive selection) */
	setActiveProject(projectId: string): Promise<void>;

	/** Check if a project is active */
	isProjectActive(projectId: string): boolean;

	/** Add a new division project */
	addProject(config: DivisionProjectConfig): Promise<void>;

	/** Remove a division project by ID */
	removeProject(id: string): Promise<void>;

	/**
	 * Fetch project data from Supabase and update projects.json.
	 * With `projectId`, only that project is refreshed.
	 * Without it, every division project owned by the signed-in account is pulled
	 * and merged into projects.json (falling back to refreshing the locally
	 * configured Project IDs when no account is signed in).
	 */
	fetchFromSupabase(projectId?: string): Promise<{ success: boolean; message: string }>;

	/** Push local projects.json data to Supabase */
	pushToSupabase(): Promise<{ success: boolean; message: string }>;
}


// --- Service implementation ---

class DivisionProjectService extends Disposable implements IDivisionProjectService {
	readonly _serviceBrand: undefined;

	private readonly _onDidChangeProject = new Emitter<void>();
	readonly onDidChangeProject: Event<void> = this._onDidChangeProject.event;

	private _projects: DivisionProjectConfig[] = [];
	private _activeProjectIds: string[] = [];
	private _projectConfigUri: URI | null = null;

	private _autoPullIntervalId: number | undefined;
	private _isAutoPulling = false;

	/** projects.json の、この版が知らないトップレベルの項目 */
	private _fileExtras: Record<string, unknown> = {};
	private _lastSynced: string | undefined;
	private _writeQueue: Promise<void> = Promise.resolve();
	private _syncQueue: Promise<unknown> = Promise.resolve();

	private readonly _main: ICloudAgentMainService;

	get projectConfig(): DivisionProjectConfig | null {
		const firstActiveId = this._activeProjectIds[0];
		if (!firstActiveId) return null;
		return this._projects.find(p => p.projectId === firstActiveId) ?? this._projects[0] ?? null;
	}
	get activeProjects(): DivisionProjectConfig[] {
		// 選択中のプロジェクトが先頭になるよう、activeProjectIds の順に並べる
		return this._activeProjectIds.flatMap(id => this._projects.filter(p => p.projectId === id));
	}
	get projects(): DivisionProjectConfig[] { return this._projects; }
	get activeProjectIds(): string[] { return this._activeProjectIds; }
	get projectConfigUri(): URI | null { return this._projectConfigUri; }
	get hasProject(): boolean { return this._projects.length > 0; }

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IVoidSettingsService private readonly voidSettingsService: IVoidSettingsService,
		@IMainProcessService mainProcessService: IMainProcessService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._main = ProxyChannel.toService<ICloudAgentMainService>(mainProcessService.getChannel(CLOUD_AGENT_CHANNEL_NAME));
		this._register(bindDivisionSession(voidSettingsService));

		// Sync active projects' config to globalSettings when they change.
		// push はここではしない (pull や再読込でも発火するので、古い値を送り返してしまう)
		this._register(this._onDidChangeProject.event(() => {
			const actives = this.activeProjects;
			if (actives.length > 0) {
				const mergedAgents = actives.flatMap(p => p.agents);
				this.voidSettingsService.setGlobalSetting('roleAssignments', mergedAgents);
				this.voidSettingsService.setGlobalSetting('divisionProjectId', actives[0].projectId);
			}
			void this._ensureRemoteProjectIds();
		}));

		// ログインした時点で、ID 未発行のプロジェクトを Division に登録する
		this._register(this.voidSettingsService.onDidChangeState(() => {
			void this._ensureRemoteProjectIds();
		}));

		// Initialize for existing workspace folders
		this._initForWorkspace();

		// Re-initialize when workspace folders change
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(() => {
			this._initForWorkspace();
		}));

		// Eagerly fetch the Division API key at startup (independent of sync)
		this._fetchAndStoreDivisionApiKey();

		// Periodically pull the latest roles from Supabase so that changes made
		// remotely (e.g. via the web dashboard) are reflected locally automatically.
		this._startAutoPull();
	}

	/**
	 * 新しいワークスペースの既定プロジェクトは projectId が空のまま作られる。Division API は
	 * 実在する Project (とそのロール割り当て) を必須にしているので、空のままだとタスク作成が
	 * 「projectId must contain at least 1 character」で必ず失敗する。
	 * ログイン済みなら ID を発行して projects.json に保存する。続けて
	 * _pushInBackground が Project 行 (所有者はログイン中のアカウント) とロール割り当てを作る。
	 * (Division API の POST /api/projects はレンダラーからだと CORS で呼べない。)
	 */
	private async _ensureRemoteProjectIds(): Promise<void> {
		if (!this._projectConfigUri || !this._projects.some(p => !p.projectId)) return;
		const { isLoggedIn, divisionUserId } = this.voidSettingsService.state.globalSettings;
		if (!isLoggedIn || !divisionUserId) return;

		const created: string[] = [];
		const projects = this._projects.map(p => {
			if (p.projectId) return p;
			const projectId = generateUuid();
			created.push(projectId);
			return { ...p, projectId, unsyncedRoles: [...new Set(p.agents.map(a => a.role))].filter(isDivisionRole) };
		});
		try {
			await this._commit(projects, this._activeProjectIds.map(id => id || created[0]));
		} catch (e) {
			this.logService.error('[DivisionProjectService] Could not store the new project IDs', e);
			return;
		}
		await this._pushInBackground(created);
	}

	private _startAutoPull(): void {
		const { window } = dom.getActiveWindow();
		this._autoPullIntervalId = window.setInterval(() => {
			this._autoPullFromSupabase();
		}, AUTO_PULL_INTERVAL_MS);
	}

	private async _autoPullFromSupabase(): Promise<void> {
		if (this._isAutoPulling) return;
		if (!this._projectConfigUri || this._projects.length === 0) return;

		this._isAutoPulling = true;
		try {
			await this._pushInBackground(this._projects.filter(p => p.unsyncedRoles?.length).map(p => p.projectId));
			const result = await this.fetchFromSupabase();
			if (result.success) {
				console.log('[DivisionProjectService] Auto-pull from Supabase:', result.message);
			} else {
				// Not logged in / no project configured yet — not an error, just skip quietly.
				console.log('[DivisionProjectService] Auto-pull skipped:', result.message);
			}
		} catch (e) {
			console.warn('[DivisionProjectService] Auto-pull from Supabase failed:', e);
		} finally {
			this._isAutoPulling = false;
		}
	}

	override dispose(): void {
		if (this._autoPullIntervalId !== undefined) {
			const { window } = dom.getActiveWindow();
			window.clearInterval(this._autoPullIntervalId);
			this._autoPullIntervalId = undefined;
		}
		super.dispose();
	}

	private async _initForWorkspace(): Promise<void> {
		const folders = this.workspaceContextService.getWorkspace().folders;
		if (folders.length === 0) {
			this._projects = [];
			this._activeProjectIds = [];
			this._projectConfigUri = null;
			this._onDidChangeProject.fire();
			return;
		}

		const rootUri = folders[0].uri;
		const divisionDir = URI.joinPath(rootUri, '.division');
		const agentsJsonUri = URI.joinPath(divisionDir, 'projects.json');
		this._projectConfigUri = agentsJsonUri;

		try {
			const exists = await this.fileService.exists(agentsJsonUri);
			if (exists) {
				await this._readConfig(agentsJsonUri);
			} else {
				await this._createDefaultConfig(divisionDir, agentsJsonUri);
			}
		} catch (e) {
			console.error('[DivisionProjectService] Error initializing:', e);
			const file = defaultDivisionProjectsFile();
			this._projects = file.projects;
			this._activeProjectIds = file.activeProjectIds;
			this._onDidChangeProject.fire();
		}

		// Watch for changes to the file
		try {
			const watcher = this.fileService.watch(agentsJsonUri);
			this._register(watcher);
			this._register(this.fileService.onDidFilesChange(async (e) => {
				if (e.affects(agentsJsonUri)) {
					await this._writeQueue;
					await this._readConfig(agentsJsonUri, true);
				}
			}));
		} catch {
			// Watching is best-effort
		}
	}

	/**
	 * agents 配列を正規化された RoleAssignment[] に変換する。
	 * 表示名や別名（例: "OpenAI", "Google", "reviewer", "designer"）を内部 ID に揃える。
	 * 正規化に失敗した値は元のまま残し、UI/ストアでは扱えるが Supabase 同期で再正規化される。
	 */
	private _parseAgents(agents: any): { agents: RoleAssignment[]; changed: boolean } {
		if (!Array.isArray(agents)) {
			return { agents: [...defaultRoleAssignments], changed: true };
		}
		let changed = false;
		const result: RoleAssignment[] = agents.map((a: any) => {
			const rawRole = a?.role;
			const rawProvider = a?.provider;

			const normRole = normalizeAgentRole(rawRole);
			const normProvider = normalizeProviderName(rawProvider);

			const role: AgentRole = (normRole ?? rawRole) as AgentRole;
			const provider: RoleProvider = normProvider ?? rawProvider;

			if (rawRole !== role || rawProvider !== provider) changed = true;

			const savedModel = String(a?.model ?? '').trim();
			if (!savedModel && !provider) {
				const fallback = defaultRoleAssignments.find(d => d.role === role);
				if (fallback) return { ...a, ...fallback };
			}
			const model = savedModel || (provider ? this._defaultModel(role, provider) : '');

			const { effort: rawEffort, ...rest } = a ?? {};
			const effort = normalizeReasoningEffort(rawEffort);
			return {
				...rest, // この版が知らない項目も残す
				role,
				provider,
				model,
				...(effort ? { effort } : {}),
			};
		});
		// ロールは 7 つだけ: 廃止したロール (planner / ideaman / image) は引き継ぎ先のロールにする。
		// 引き継ぎ先がもうあれば、廃止したロールの行は捨てる。
		const merged: RoleAssignment[] = [];
		for (const a of result) {
			const target = RETIRED_ROLE_TO_DIVISION_ROLE[a.role];
			if (!target) { merged.push(a); continue; }
			changed = true;
			if (!result.some(x => x.role === target) && !merged.some(x => x.role === target)) merged.push({ ...a, role: target });
		}
		return { agents: merged, changed };
	}

	/** model が空の割り当てに補うモデル。プロバイダは変えない */
	private _defaultModel(role: AgentRole, provider: RoleProvider): string {
		const defaults = defaultRoleAssignments.filter(d => d.provider === provider);
		const ofRole = defaults.find(d => d.role === role);
		if (ofRole) return ofRole.model;
		const { settingsOfProvider, globalSettings } = this.voidSettingsService.state;
		const catalog = roleModelOptionsOfProvider(settingsOfProvider, globalSettings.divisionProviders, provider);
		return defaults.find(d => catalog.includes(d.model))?.model ?? catalog[0] ?? defaults[0]?.model ?? '';
	}

	/**
	 * projects.json が外部で編集されたとき、変わったロールを未同期にする。
	 * 印が無いと、次の pull でサーバーの古い値に戻ってしまう。
	 */
	private _markExternalEdits(before: DivisionProjectConfig[], after: DivisionProjectConfig[]): { projects: DivisionProjectConfig[]; editedIds: string[] } {
		const editedIds: string[] = [];
		const projects = after.map(p => {
			const previous = p.projectId ? before.find(b => b.projectId === p.projectId) : undefined;
			if (!previous) return p;
			// 行ごと消えたロールは送るものが無い。未同期にせず、次の pull でサーバーの値に戻す
			const hasRows = (role: AgentRole) => p.agents.some(a => a.role === role);
			const edited = changedRoles(previous.agents, p.agents).filter(role => isDivisionRole(role) && hasRows(role));
			if (edited.length === 0) return p;
			editedIds.push(p.projectId);
			const { draftAgents, ...rest } = p;
			return {
				...rest,
				unsyncedRoles: [...new Set([...(previous.unsyncedRoles ?? []), ...(p.unsyncedRoles ?? []), ...edited])].filter(hasRows),
				...this._rebasedDraft(previous.agents, draftAgents, p.agents),
			};
		});
		return { projects, editedIds };
	}

	/** 使用中の値が変わったとき、下書きにはユーザーが選んだロールだけを残す */
	private _rebasedDraft(before: RoleAssignment[], draft: RoleAssignment[] | undefined, after: RoleAssignment[]): { draftAgents?: RoleAssignment[] } {
		if (!draft) return {};
		const draftAgents = mergeRemoteAgents(draft, after, changedRoles(before, draft));
		return changedRoles(after, draftAgents).length > 0 ? { draftAgents } : {};
	}

	private async _readConfig(uri: URI, isReload = false): Promise<void> {
		try {
			// 読んでいる間に自分の書き込みが入ったら読み直す (古い内容を外部の編集と取り違えないため)
			let text: string;
			let queue: Promise<void>;
			do {
				queue = this._writeQueue;
				await queue;
				text = (await this.fileService.readFile(uri)).value.toString();
			} while (queue !== this._writeQueue);
			if (this._projectConfigUri?.toString() !== uri.toString()) return;
			if (isReload && text === this._lastSynced) return;
			const parsed = JSON.parse(text);
			this._lastSynced = text;

			let needsRewrite = false;
			let editedIds: string[] = [];

			if (Array.isArray(parsed.projects)) {
				const { activeProjectIds: _ids, projects: _projects, ...extras } = parsed;
				this._fileExtras = extras;
				let projects: DivisionProjectConfig[] = parsed.projects.map((p: any) => {
					const parsedAgents = this._parseAgents(p.agents);
					if (parsedAgents.changed) needsRewrite = true;
					const { draftAgents, unsyncedRoles, ...rest } = p;
					const unsynced = Array.isArray(unsyncedRoles) ? unsyncedRoles.filter(role => isDivisionRole(role) && parsedAgents.agents.some(a => a.role === role)) : [];
					return {
						...rest,
						projectId: typeof p.projectId === 'string' ? p.projectId : '',
						name: p.name || 'Division Project',
						agents: parsedAgents.agents,
						...(Array.isArray(draftAgents) ? { draftAgents: this._parseAgents(draftAgents).agents } : {}),
						...(unsynced.length > 0 ? { unsyncedRoles: unsynced } : {}),
					};
				});
				if (isReload) {
					({ projects, editedIds } = this._markExternalEdits(this._projects, projects));
					if (editedIds.length > 0) needsRewrite = true;
				}
				if (projects.length === 0) {
					const def = defaultDivisionProjectConfig();
					projects.push(def);
				}
				this._projects = projects;
				if (Array.isArray(parsed.activeProjectIds)) {
					this._activeProjectIds = parsed.activeProjectIds.filter((pid: string) => projects.some(p => p.projectId === pid));
					if (this._activeProjectIds.length === 0) this._activeProjectIds = [projects[0].projectId];
				} else {
					this._activeProjectIds = [projects[0].projectId];
				}

				// 表示名/別名を canonical ID に書き戻す（ディスクのクリーンアップ）
				if (needsRewrite) {
					await this._persistToDisk().catch(e => this.logService.warn('[DivisionProjectService] Could not rewrite projects.json', e));
				}
			}
			// Legacy format: { name, projectId, agents }
			else if (parsed.name || parsed.agents) {
				const parsedAgents = this._parseAgents(parsed.agents);
				const legacyProject: DivisionProjectConfig = {
					projectId: typeof parsed.projectId === 'string' ? parsed.projectId : '',
					name: parsed.name || 'Division Project',
					agents: parsedAgents.agents,
				};
				this._projects = [legacyProject];
				this._activeProjectIds = [legacyProject.projectId];
				await this._persistToDisk();
			}
			else {
				const file = defaultDivisionProjectsFile();
				this._projects = file.projects;
				this._activeProjectIds = file.activeProjectIds;
			}

			this._onDidChangeProject.fire();
			void this._pushInBackground(editedIds);
		} catch (e) {
			if (isReload && this._projects.length > 0) {
				// 編集途中の壊れた JSON など。既定値に置き換えず、読めるようになるまで今の値を使う
				this.logService.warn('[DivisionProjectService] Could not re-read projects.json. Keeping the current values', e);
				return;
			}
			console.error('[DivisionProjectService] Error reading config:', e);
			const file = defaultDivisionProjectsFile();
			this._projects = file.projects;
			this._activeProjectIds = file.activeProjectIds;
			this._onDidChangeProject.fire();
		}
	}

	private async _createDefaultConfig(divisionDir: URI, agentsJsonUri: URI): Promise<void> {
		const file = defaultDivisionProjectsFile();
		const jsonStr = JSON.stringify(file, null, 2) + '\n';

		try {
			try {
				await this.fileService.createFolder(divisionDir);
			} catch {
				// Directory may already exist
			}

			await this.fileService.writeFile(agentsJsonUri, VSBuffer.fromString(jsonStr));
			this._lastSynced = jsonStr;
			this._projects = file.projects;
			this._activeProjectIds = file.activeProjectIds;
			this._onDidChangeProject.fire();
		} catch (e) {
			console.error('[DivisionProjectService] Error creating default config:', e);
			this._projects = file.projects;
			this._activeProjectIds = file.activeProjectIds;
			this._onDidChangeProject.fire();
		}
	}

	/** 書き込みは 1 件ずつ行い、必ずその時点の最新の内容を書く */
	private _persistToDisk(): Promise<void> {
		const write = this._writeQueue.then(async () => {
			if (!this._projectConfigUri) return;
			const file: DivisionProjectsFile = {
				...this._fileExtras,
				activeProjectIds: this._activeProjectIds,
				projects: this._projects,
			};
			const text = JSON.stringify(file, null, 2) + '\n';
			await this.fileService.writeFile(this._projectConfigUri, VSBuffer.fromString(text));
			this._lastSynced = text;
		});
		this._writeQueue = write.catch(() => { /* 失敗は呼び出し元に返す */ });
		return write;
	}

	/** 状態を差し替えて保存する。書き込めなければ元に戻して例外を返す */
	private async _commit(projects: DivisionProjectConfig[], activeProjectIds = this._activeProjectIds): Promise<void> {
		const before = { projects: this._projects, activeProjectIds: this._activeProjectIds };
		this._projects = projects;
		this._activeProjectIds = activeProjectIds;
		try {
			await this._persistToDisk();
		} catch (e) {
			if (this._projects === projects) {
				this._projects = before.projects;
				this._activeProjectIds = before.activeProjectIds;
			}
			this._onDidChangeProject.fire();
			throw e;
		}
		this._onDidChangeProject.fire();
	}

	/** draftAgents / unsyncedRoles は空ならキーごと落とす */
	private _patched(projectId: string, patch: Partial<DivisionProjectConfig>): DivisionProjectConfig[] {
		return this._projects.map(p => {
			if (p.projectId !== projectId) return p;
			const { draftAgents, unsyncedRoles, ...rest } = { ...p, ...patch };
			return {
				...rest,
				...(draftAgents ? { draftAgents } : {}),
				...(unsyncedRoles?.length ? { unsyncedRoles } : {}),
			};
		});
	}

	/** pull と push を重ねない (push 前に読んだ古い値で、push 後の値を上書きしないため) */
	private _enqueueSync<T>(task: () => Promise<T>): Promise<T> {
		const run = this._syncQueue.then(task);
		this._syncQueue = run.catch(() => { /* 失敗は呼び出し元に返す */ });
		return run;
	}

	// --- Supabase sync ---

	/** ログイン中のアカウントとして書き込む。通信エラーと 5xx だけ再試行する */
	private async _supabaseWrite(method: 'POST' | 'PATCH' | 'DELETE', pathAndQuery: string, token: string, body?: object, prefer?: string): Promise<PushResult> {
		let result: PushResult = { ok: false, reason: 'network' };
		for (let attempt = 0; attempt <= PUSH_RETRY_DELAYS_MS.length; attempt++) {
			if (attempt > 0) await new Promise(r => setTimeout(r, PUSH_RETRY_DELAYS_MS[attempt - 1]));
			try {
				const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
					method,
					headers: {
						'Content-Type': 'application/json',
						'apikey': SUPABASE_ANON_KEY,
						'Authorization': `Bearer ${token}`,
						...(prefer ? { 'Prefer': prefer } : {}),
					},
					...(body ? { body: JSON.stringify(body) } : {}),
					signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
				});
				if (res.ok) return { ok: true };
				result = { ok: false, reason: res.status === 403 ? 'forbidden' : 'rejected', httpStatus: res.status };
			} catch {
				result = { ok: false, reason: 'network' };
			}
			this.logService.warn(`[DivisionProjectService] ${method} ${pathAndQuery.split('?')[0]} failed: ${result.reason} ${result.httpStatus ?? ''}`);
			if (result.httpStatus !== undefined && result.httpStatus < 500) return result;
		}
		return result;
	}

	private async _supabaseRpc<T = unknown>(fnName: string, params: Record<string, unknown> = {}): Promise<T | null> {
		try {
			const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fnName}`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'apikey': SUPABASE_ANON_KEY,
					'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
				},
				body: JSON.stringify(params),
			});
			if (!res.ok) {
				const body = await res.text();
				console.error(`[DivisionProjectService] Supabase RPC ${fnName} failed (${res.status}):`, body);
				return null;
			}
			return await res.json() as T;
		} catch (e) {
			console.error(`[DivisionProjectService] Supabase RPC ${fnName} error:`, e);
			return null;
		}
	}

	private async _fetchAndStoreDivisionApiKey(): Promise<void> {
		// Wait for settings service to be ready
		await this.voidSettingsService.waitForInitState;

		// ログイン中はログイン時に入れたアクセストークンが Division API の認証に使われる。
		// profiles.division_api_key は古い ak_ キーのことがあり、上書きすると 401 になる。
		if (this.voidSettingsService.state.globalSettings.isLoggedIn) return;

		const projectId = this.voidSettingsService.state.globalSettings.divisionProjectId
			|| this.projectConfig?.projectId;
		if (!projectId) {
			console.log('[DivisionProjectService] No project ID available for API key fetch');
			return;
		}

		try {
			const apiKey = await this._supabaseRpc<string>('get_api_key_for_project', { p_project_id: projectId });
			if (apiKey && typeof apiKey === 'string') {
				this.voidSettingsService.setGlobalSetting('divisionApiKey', apiKey);
				console.log('[DivisionProjectService] Division API key fetched and stored successfully');
			} else {
				// 応答にキーが含まれていても漏れないよう、中身は出さない
				console.warn('[DivisionProjectService] No API key returned from RPC for project:', projectId, 'response type:', typeof apiKey);
			}
		} catch (e) {
			console.error('[DivisionProjectService] Failed to fetch Division API key:', e);
		}
	}

	private _syncProviderId(provider: RoleProvider): string | null {
		// Orchestra に無い Division のプロバイダ (例: typesafe) は、取得済みのプロバイダ一覧の id をそのまま使う
		return toSupabaseProviderId(provider)
			?? divisionProviderIdOfRoleProvider(provider, this.voidSettingsService.state.globalSettings.divisionProviders);
	}

	isSyncableProvider(provider: RoleProvider): boolean {
		return this._syncProviderId(provider) !== null;
	}

	private async _writeCredentials(): Promise<WriteCredentials | null> {
		const session = await ensureDivisionSession(this.voidSettingsService);
		const { isLoggedIn, divisionUserId, divisionAccessToken } = this.voidSettingsService.state.globalSettings;
		const token = session?.access_token || divisionAccessToken;
		return isLoggedIn && divisionUserId && token ? { token, userId: divisionUserId } : null;
	}

	private _readFailure(status: number): PushFailure {
		return { ok: false, reason: status === 0 ? 'network' : status === 403 ? 'forbidden' : 'rejected', ...(status ? { httpStatus: status } : {}) };
	}

	/**
	 * サーバーに Project があることを確かめ、無ければ作る。既にある Project の名前と所有者は変えない。
	 * 読めない Project には割り当ても書かない (反映を確かめられないため)。
	 */
	private async _ensureRemoteProject(project: DivisionProjectConfig, { token, userId }: WriteCredentials): Promise<PushResult> {
		const existing = await this._fetchRemoteProject(project.projectId);
		if (existing.ok) return { ok: true };
		if (existing.status === 0 || existing.status === 401 || existing.status >= 500) return this._readFailure(existing.status);
		const created = await this._supabaseWrite('POST', 'Project', token,
			[{ id: project.projectId, name: project.name, updatedAt: new Date().toISOString(), ownerId: userId }], 'resolution=ignore-duplicates');
		if (!created.ok) return created;
		const readBack = await this._fetchRemoteProject(project.projectId);
		return readBack.ok ? { ok: true } : this._readFailure(readBack.status);
	}

	/** 1 ロール分の行を書き、使わなくなったプロバイダの行を消す */
	private async _writeRole(projectId: string, agents: RoleAssignment[], role: AgentRole, token: string): Promise<PushResult> {
		const sending = agents.filter(a => a.role === role);
		if (duplicateAssignments(sending).length > 0) return { ok: false, reason: 'duplicate' };
		if (sending.some(a => !this.isSyncableProvider(a.provider))) return { ok: false, reason: 'unsupported' };

		const roleSlug = AGENT_ROLE_TO_SUPABASE_ID[role] ?? role;
		const providerIds: string[] = [];
		for (const agent of sending) {
			const providerId = this._syncProviderId(agent.provider)!;
			providerIds.push(providerId);
			const written = await this._supabaseWrite('POST', 'RoleAssignment', token, [{
				id: `${projectId}-${roleSlug}-${providerId}`,
				projectId,
				roleId: roleSlug,
				providerId,
				priority: agents.indexOf(agent),
				config: JSON.stringify({ model: agent.model, ...(agent.effort ? { effort: agent.effort } : {}) }),
				updatedAt: new Date().toISOString(),
			}], 'resolution=merge-duplicates');
			if (!written.ok) return written;
		}
		// 行 ID にプロバイダが入るので、プロバイダを変えると前の行が残る。残すと次の pull で古い割り当てが戻る
		const others = `&providerId=not.in.(${providerIds.map(encodeURIComponent).join(',')})`;
		return this._supabaseWrite('DELETE', `RoleAssignment?projectId=eq.${encodeURIComponent(projectId)}&roleId=eq.${encodeURIComponent(roleSlug)}${others}`, token);
	}

	/**
	 * 指定したロールの割り当てをサーバーに送る。まとめて更新する API が無く、途中のロールだけ失敗しうるので、
	 * 読み戻した値でロールごとに反映されたかを決める。
	 */
	private async _pushRoles(project: DivisionProjectConfig, agents: RoleAssignment[], requested: AgentRole[]): Promise<PushOutcome> {
		// サーバーにあるロールだけを送る (filesearch などはローカル専用)。
		// 割り当ての無いロールは送らない。空で送ると、サーバーの行を消すだけになる
		const roles = requested.filter(role => isDivisionRole(role) && agents.some(a => a.role === role));
		if (roles.length === 0) return { applied: [], failed: [] };
		const allFailed = (failure: PushFailure): PushOutcome => ({ applied: [], failed: roles, failure });

		const credentials = await this._writeCredentials();
		if (!credentials) return allFailed({ ok: false, reason: 'signIn' });
		const ensured = await this._ensureRemoteProject(project, credentials);
		if (!ensured.ok) return allFailed(ensured);

		let failure: PushFailure | undefined;
		for (const role of roles) {
			const written = await this._writeRole(project.projectId, agents, role, credentials.token);
			if (written.ok) continue;
			failure ??= written;
			// 接続やサーバーの障害なら、残りのロールも同じ結果になる
			if (written.reason === 'network' || (written.httpStatus ?? 0) >= 500) break;
		}

		const remote = await this._fetchRemoteProject(project.projectId);
		if (!remote.ok) return allFailed(failure ?? this._readFailure(remote.status));
		const readBack = this._assignmentsToAgents(remote.assignments, await this._buildRoleProviderMaps());
		const failed = rolesNotApplied(agents, readBack, roles);
		const applied = roles.filter(role => !failed.includes(role));
		this.logService.info(`[DivisionProjectService] Pushed ${project.projectId}: ${agents.filter(a => applied.includes(a.role)).map(a => `${a.role}=${a.provider}/${a.model}`).join(', ') || 'none'}`);
		if (failed.length === 0) return { applied, failed, ...(failure ? { failure } : {}) };
		failure ??= { ok: false, reason: 'notApplied' };
		this.logService.warn(`[DivisionProjectService] Push was not applied for ${project.projectId}: ${failed.join(', ')} (${failure.reason})`);
		return { applied, failed, failure };
	}

	/** 未同期のロールを送る。失敗したロールは unsyncedRoles に残り、pull で上書きされない */
	private async _pushInBackground(projectIds: string[]): Promise<void> {
		const { isLoggedIn, divisionUserId } = this.voidSettingsService.state.globalSettings;
		if (!isLoggedIn || !divisionUserId) return;
		for (const projectId of projectIds) {
			if (!projectId) continue;
			await this._enqueueSync(async () => {
				const project = this._projects.find(p => p.projectId === projectId);
				if (!project?.unsyncedRoles?.length) return;
				const { applied } = await this._pushRoles(project, project.agents, project.unsyncedRoles);
				await this._markSynced(projectId, project.agents, applied);
			}).catch(e => this.logService.error('[DivisionProjectService] Background sync failed', e));
		}
	}

	/** push 中にさらに変わったロールは未同期のまま残す */
	private async _markSynced(projectId: string, sent: RoleAssignment[], roles: AgentRole[]): Promise<void> {
		const project = this._projects.find(p => p.projectId === projectId);
		if (!project?.unsyncedRoles?.length || roles.length === 0) return;
		const changedSince = changedRoles(sent, project.agents);
		await this._commit(this._patched(projectId, {
			unsyncedRoles: project.unsyncedRoles.filter(r => !roles.includes(r) || changedSince.includes(r)),
		}));
	}

	async reload(): Promise<void> {
		if (this._projectConfigUri) {
			await this._readConfig(this._projectConfigUri, true);
		}
	}

	renameProject(projectId: string, name: string): Promise<DivisionSaveResult> {
		return this._enqueueSync(async (): Promise<DivisionSaveResult> => {
			const project = this._projects.find(p => p.projectId === projectId);
			if (!project) return { status: 'error', reason: 'notFound', roles: [] };
			const failed = ({ reason, httpStatus }: PushFailure): DivisionSaveResult => ({ status: 'error', reason, roles: [], ...(httpStatus ? { httpStatus } : {}) });
			if (projectId) {
				const credentials = await this._writeCredentials();
				if (!credentials) return failed({ ok: false, reason: 'signIn' });
				const ensured = await this._ensureRemoteProject({ ...project, name }, credentials);
				if (!ensured.ok) return failed(ensured);
				const written = await this._supabaseWrite('PATCH', `Project?id=eq.${encodeURIComponent(projectId)}`, credentials.token, { name, updatedAt: new Date().toISOString() });
				if (!written.ok) return failed(written);
				// 更新できる行が無くても成功が返るので、読み戻して確かめる
				const remote = await this._fetchRemoteProject(projectId);
				if (!remote.ok) return failed(this._readFailure(remote.status));
				if (remote.name !== name) return failed({ ok: false, reason: 'notApplied' });
			}
			try {
				await this._commit(this._patched(projectId, { name }));
			} catch (e) {
				this.logService.error('[DivisionProjectService] Could not save the project name', e);
				return failed({ ok: false, reason: 'disk' });
			}
			return { status: projectId ? 'saved' : 'localOnly', roles: [] };
		});
	}

	async setDraftAgents(projectId: string, agents: RoleAssignment[] | null): Promise<void> {
		const project = this._projects.find(p => p.projectId === projectId);
		if (!project) return;
		const draftAgents = agents && changedRoles(project.agents, agents).length > 0 ? agents : undefined;
		await this._commit(this._patched(projectId, { draftAgents }));
	}

	saveAgents(projectId: string, requested: RoleAssignment[]): Promise<DivisionSaveResult> {
		return this._enqueueSync(async (): Promise<DivisionSaveResult> => {
			const project = this._projects.find(p => p.projectId === projectId);
			if (!project) return { status: 'error', reason: 'notFound', roles: [] };

			// リモート操作からは 'reviewer' などの別名でも届く
			const incoming = this._parseAgents(requested).agents;
			const synced = incoming.filter(a => isDivisionRole(a.role));
			const duplicates = duplicateAssignments(synced);
			if (duplicates.length > 0) return { status: 'error', reason: 'duplicate', roles: duplicates.map(d => d.role) };
			const unsupported = synced.filter(a => !this.isSyncableProvider(a.provider));
			if (unsupported.length > 0) return { status: 'error', reason: 'unsupported', roles: unsupported.map(a => a.role) };

			// 指定されたロールだけを置き換える。ほかのロールの値と下書きは変えない
			const incomingRoles = incoming.map(a => a.role);
			const agents = mergeRemoteAgents(incoming, project.agents, incomingRoles);
			const choice = project.draftAgents ? mergeRemoteAgents(incoming, project.draftAgents, incomingRoles) : agents;
			const otherDrafts = changedRoles(agents, choice);
			const remainingDraft = (confirmed: RoleAssignment[], failed: AgentRole[]) => {
				const draft = mergeRemoteAgents(choice, confirmed, [...failed, ...otherDrafts]);
				return changedRoles(confirmed, draft).length > 0 ? draft : undefined;
			};

			const changed = changedRoles(project.agents, agents);
			const roles = [...new Set([...(project.unsyncedRoles ?? []), ...changed])].filter(isDivisionRole);
			const { isLoggedIn, divisionUserId } = this.voidSettingsService.state.globalSettings;
			try {
				if (!projectId || !isLoggedIn || !divisionUserId) {
					await this._commit(this._patched(projectId, { agents, draftAgents: remainingDraft(agents, []), unsyncedRoles: roles }));
					return { status: 'localOnly', roles };
				}
				// 先に選択を残しておく。push に失敗しても、途中で終了しても消えない
				await this.setDraftAgents(projectId, choice);
				const { applied, failed, failure } = await this._pushRoles(project, agents, roles);

				// サーバーに反映されたロールだけを確定する。push 中に外部で編集されたロールは、その編集を残す
				const current = this._projects.find(p => p.projectId === projectId);
				if (!current) return { status: 'error', reason: 'notFound', roles };
				const editedSince = changedRoles(project.agents, current.agents);
				const settled = [...applied, ...changed.filter(r => !isDivisionRole(r))].filter(r => !editedSince.includes(r));
				const confirmed = mergeRemoteAgents(current.agents, agents, changedRoles(current.agents, agents).filter(r => !settled.includes(r)));
				await this._commit(this._patched(projectId, {
					agents: confirmed,
					draftAgents: remainingDraft(confirmed, failed),
					unsyncedRoles: (current.unsyncedRoles ?? []).filter(r => !settled.includes(r)),
				}));
				if (!failure || failed.length === 0) return { status: 'saved', roles: applied };
				return {
					status: 'error', reason: failure.reason, roles: failed,
					...(applied.length > 0 ? { savedRoles: applied } : {}),
					...(failure.httpStatus ? { httpStatus: failure.httpStatus } : {}),
				};
			} catch (e) {
				this.logService.error('[DivisionProjectService] Could not save the role assignments', e);
				return { status: 'error', reason: 'disk', roles };
			}
		});
	}

	async toggleActiveProject(projectId: string): Promise<void> {
		if (!this._projects.some(p => p.projectId === projectId)) return;
		const ids = this._activeProjectIds;
		if (!ids.includes(projectId)) return this._commit(this._projects, [...ids, projectId]);
		if (ids.length > 1) return this._commit(this._projects, ids.filter(id => id !== projectId));
	}

	async selectProject(projectId: string): Promise<void> {
		if (!this._projects.some(p => p.projectId === projectId)) return;
		await this._commit(this._projects, [projectId, ...this._activeProjectIds.filter(id => id !== projectId)]);
	}

	isProjectActive(projectId: string): boolean {
		return this._activeProjectIds.includes(projectId);
	}

	async setActiveProject(projectId: string): Promise<void> {
		if (!this._projects.some(p => p.projectId === projectId)) return;
		await this._commit(this._projects, [projectId]);
	}

	async addProject(config: DivisionProjectConfig): Promise<void> {
		const { agents } = this._parseAgents(config.agents);
		const unsyncedRoles = [...new Set(agents.map(a => a.role))].filter(isDivisionRole);
		await this._commit([...this._projects, { ...config, agents, ...(unsyncedRoles.length > 0 ? { unsyncedRoles } : {}) }]);
		void this._pushInBackground([config.projectId]);
	}

	async removeProject(projectId: string): Promise<void> {
		if (this._projects.length <= 1) return;
		const projects = this._projects.filter(p => p.projectId !== projectId);
		const activeIds = this._activeProjectIds.filter(id => id !== projectId);
		await this._commit(projects, activeIds.length > 0 ? activeIds : [projects[0]?.projectId ?? '']);
	}

	async pushToSupabase(): Promise<{ success: boolean; message: string }> {
		const projects = this._projects.filter(p => p.projectId);
		if (projects.length === 0) {
			return { success: false, message: 'No projects with Project ID configured' };
		}
		return this._enqueueSync(async () => {
			const failed: string[] = [];
			for (const project of projects) {
				const roles = [...new Set([...(project.unsyncedRoles ?? []), ...project.agents.map(a => a.role)])];
				const result = await this._pushRoles(project, project.agents, roles);
				await this._markSynced(project.projectId, project.agents, result.applied);
				if (result.failure) failed.push(`${[project.name, result.failed.join(', ')].filter(Boolean).join(': ')} — ${result.failure.reason}${result.failure.httpStatus ? ` (HTTP ${result.failure.httpStatus})` : ''}`);
			}
			return failed.length > 0
				? { success: false, message: `Push failed — ${failed.join(', ')}` }
				: { success: true, message: `${projects.length} project(s) pushed to Supabase` };
		}).catch(e => ({ success: false, message: `Supabase push error: ${e}` }));
	}

	/**
	 * Role / Provider テーブルから ID → canonical slug/name へのマップを構築する。
	 * displayName は表示用なので使わない。常に slug / name（内部識別子）を優先する。
	 */
	private async _buildRoleProviderMaps(): Promise<{ roleIdToSlug: Map<string, string>; providerIdToName: Map<string, string> }> {
		const roleIdToSlug = new Map<string, string>();
		const providerIdToName = new Map<string, string>();

		try {
			const [rolesRes, providersRes] = await Promise.all([
				fetch(`${SUPABASE_URL}/rest/v1/Role?select=id,slug,name`, { headers: SUPABASE_READ_HEADERS }),
				fetch(`${SUPABASE_URL}/rest/v1/Provider?select=id,name,displayName`, { headers: SUPABASE_READ_HEADERS }),
			]);

			if (rolesRes.ok) {
				const roles: Array<{ id: string; slug?: string; name?: string }> = await rolesRes.json();
				for (const r of roles) {
					roleIdToSlug.set(r.id, r.slug || r.id);
				}
				console.log(`[DivisionProjectService] Fetched ${roles.length} roles from Supabase`);
			} else {
				console.warn(`[DivisionProjectService] Role table fetch failed: ${rolesRes.status}`);
			}

			if (providersRes.ok) {
				const providers: Array<{ id: string; name?: string; displayName?: string }> = await providersRes.json();
				for (const p of providers) {
					providerIdToName.set(p.id, p.name || p.id);
				}
				console.log(`[DivisionProjectService] Fetched ${providers.length} providers from Supabase`);
			} else {
				console.warn(`[DivisionProjectService] Provider table fetch failed: ${providersRes.status}`);
			}
		} catch (e) {
			console.warn('[DivisionProjectService] Role/Provider lookup failed, will use raw IDs:', e);
		}

		return { roleIdToSlug, providerIdToName };
	}

	/**
	 * Project / RoleAssignment は RLS でサーバー専用になっていて、anon キーでは 0 件しか返らない。
	 * ログイン中アカウントの認証情報で Division API から読む。Division API は CORS を返さないので
	 * クラウドエージェントと同じく main プロセス経由で呼ぶ。
	 * 401 になった認証情報は飛ばして次の候補を試す (古い ak_ キーが残っているアカウントがある)。
	 */
	private async _divisionApiGet(path: string): Promise<CloudAgentResponse> {
		await ensureDivisionSession(this.voidSettingsService);
		const g = this.voidSettingsService.state.globalSettings;
		const tokens = [...new Set([g.divisionUserApiKey, g.divisionAccessToken, g.divisionApiKey].filter((t): t is string => !!t))];
		if (!g.isLoggedIn || tokens.length === 0) {
			return { ok: false, status: 401, data: null, error: 'Sign in to Division to pull the projects of your account' };
		}
		const endpoint = (this.voidSettingsService.state.settingsOfProvider.divisionAPI?.endpoint || DIVISION_API_BASE_URL).trim().replace(/\/+$/, '');
		let res: CloudAgentResponse = { ok: false, status: 0, data: null, error: 'request failed' };
		for (const token of tokens) {
			try {
				res = await this._main.request({ endpoint, token, method: 'GET', path });
			} catch (e) {
				res = { ok: false, status: 0, data: null, error: e instanceof Error ? e.message : String(e) };
			}
			if (res.status !== 401) return res;
			if (token === g.divisionAccessToken) {
				const session = await ensureDivisionSession(this.voidSettingsService, token);
				if (session && session.access_token !== token) {
					try {
						res = await this._main.request({ endpoint, token: session.access_token, method: 'GET', path });
					} catch (e) {
						res = { ok: false, status: 0, data: null, error: e instanceof Error ? e.message : String(e) };
					}
					if (res.status !== 401) return res;
				}
			}
		}
		return res;
	}

	private _describeApiError(res: CloudAgentResponse): string {
		if (res.status === 401) return res.error && !res.data ? res.error : 'Division rejected the sign-in. Sign in to Division again';
		const detail = (res.data && typeof res.data.error === 'string') ? res.data.error : res.error;
		return `HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
	}

	/** GET /api/projects/:id — プロジェクトとロール割り当て (Role / Provider 付き) */
	private async _fetchRemoteProject(projectId: string): Promise<
		| { ok: true; name: string | undefined; assignments: RemoteAssignment[] }
		| { ok: false; status: number; error: string }
	> {
		const res = await this._divisionApiGet(`${DIVISION_PROJECTS_API_PREFIX}/${encodeURIComponent(projectId)}`);
		if (!res.ok || !res.data || typeof res.data !== 'object') {
			return { ok: false, status: res.status, error: this._describeApiError(res) };
		}
		const raw: any[] = Array.isArray(res.data.assignments) ? res.data.assignments : [];
		const assignments: RemoteAssignment[] = raw
			.filter(a => a && typeof a.roleId === 'string' && typeof a.providerId === 'string')
			.map(a => ({
				roleId: a.roleId,
				providerId: a.providerId,
				priority: typeof a.priority === 'number' ? a.priority : 0,
				config: typeof a.config === 'string' ? a.config : '',
				Role: a.role ?? null,
				Provider: a.provider ?? null,
			}))
			// API はロール名順で返すので、従来どおり priority 昇順に並べる
			.sort((x, y) => x.priority - y.priority);
		return { ok: true, name: typeof res.data.name === 'string' ? res.data.name : undefined, assignments };
	}

	/**
	 * 1 プロジェクト分の RoleAssignment を取得して RoleAssignment[] に変換する。
	 * 取得自体に失敗した場合は null（呼び出し側でローカル値を維持するため、空配列と区別する）。
	 */
	private async _fetchRemoteAgents(
		projectId: string,
		maps: { roleIdToSlug: Map<string, string>; providerIdToName: Map<string, string> },
	): Promise<RoleAssignment[] | null> {
		const project = await this._fetchRemoteProject(projectId);
		if (!project.ok) {
			console.warn(`[DivisionProjectService] RoleAssignment fetch failed for ${projectId}: ${project.error}`);
			return null;
		}
		console.log(`[DivisionProjectService] Fetched ${project.assignments.length} assignments for project ${projectId}:`, JSON.stringify(project.assignments).substring(0, 500));
		return this._assignmentsToAgents(project.assignments, maps);
	}

	private _assignmentsToAgents(
		assignments: RemoteAssignment[],
		maps: { roleIdToSlug: Map<string, string>; providerIdToName: Map<string, string> },
	): RoleAssignment[] {
		return assignments.map(a => {
			let model = '';
			let effort: ReasoningEffort | undefined;
			try {
				const cfg = JSON.parse(a.config || '{}');
				model = cfg.model || '';
				effort = normalizeReasoningEffort(cfg.effort);
			} catch { /* ignore */ }

			// Resolve role: 埋め込みリレーションの slug → ルックアップマップ → raw roleId の順で探索する。
			// displayName 用の `name` は使わない（内部識別子と乖離するため）。
			let roleRaw = a.roleId;
			if (a.Role && a.Role.slug) {
				roleRaw = a.Role.slug;
			} else if (maps.roleIdToSlug.has(a.roleId)) {
				roleRaw = maps.roleIdToSlug.get(a.roleId)!;
			}

			// Resolve provider: 埋め込みリレーションの name（内部識別子） → ルックアップマップ → raw providerId。
			// displayName は人間向けの表示文字列なので絶対に採用しない。
			let providerRaw = a.providerId;
			if (a.Provider && a.Provider.name) {
				providerRaw = a.Provider.name;
			} else if (maps.providerIdToName.has(a.providerId)) {
				providerRaw = maps.providerIdToName.get(a.providerId)!;
			}

			// 別名・表示名で汚れていた場合に備えて最後に正規化する。 Orchestra に無いプロバイダ (例: typesafe) は
			// 表示名 (TypeSafe API) ではなく Division のプロバイダ id のまま持つ。
			const role = (normalizeAgentRole(roleRaw) ?? roleRaw) as AgentRole;
			const provider: RoleProvider = normalizeProviderName(providerRaw) ?? normalizeProviderName(a.providerId) ?? a.providerId;

			return { role, provider, model, ...(effort ? { effort } : {}) };
		});
	}

	/**
	 * "Pull from Remote" の既定動作。
	 * ログイン中アカウントが所有する Division プロジェクトを Supabase から取得し、
	 * projects.json にマージする（ローカルにしか無いプロジェクトは残す）。
	 */
	private async _pullAccountProjectsFromSupabase(): Promise<{ success: boolean; message: string }> {
		try {
			// Project.ownerId / Project.userId のどちらにユーザー ID が入っているかは
			// 作成経路（IDE 同期 / Web）で異なるため、両方を OR で引く。
			const projectsRes = await this._divisionApiGet(DIVISION_PROJECTS_API_PREFIX);
			if (!projectsRes.ok) {
				return { success: false, message: `Project fetch failed (${this._describeApiError(projectsRes)})` };
			}

			const rows: Array<{ id?: string; name?: string; updatedAt?: string }> = Array.isArray(projectsRes.data) ? projectsRes.data : [];
			// 新しく更新されたものから (先頭が既定のアクティブプロジェクトになる)
			rows.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
			const remoteProjects = rows.filter((r): r is { id: string; name?: string } => typeof r.id === 'string' && !!r.id);
			if (remoteProjects.length === 0) {
				return { success: false, message: 'No division projects found for the signed-in account' };
			}

			// 新しいワークスペースで自動生成された既定プロジェクトは、アカウントのプロジェクトを pull したら消す。
			// ログイン時に ID が振られているので空 ID では見分けられない。名前で見分け、リモートにあるものは残す。
			const remoteIds = new Set(remoteProjects.map(r => r.id));
			const isPlaceholder = (p: DivisionProjectConfig) =>
				p.name === DEFAULT_DIVISION_PROJECT_NAME && !remoteIds.has(p.projectId)
				// モデルを変えてあれば、ユーザーの設定なので消さない
				&& !p.draftAgents && changedRoles(defaultRoleAssignments, p.agents).length === 0;
			const maps = await this._buildRoleProviderMaps();
			const fetched: { id: string; name?: string; agents: RoleAssignment[] | null }[] = [];
			for (const row of remoteProjects) fetched.push({ ...row, agents: await this._fetchRemoteAgents(row.id, maps) });

			// 通信がすべて終わってから、その時点のローカルの状態に取り込む
			const projects = this._projects.filter(p => !isPlaceholder(p));
			const removedPlaceholders = this._projects.length - projects.length;
			let added = 0;
			let updated = 0;
			for (const row of fetched) {
				const idx = projects.findIndex(p => p.projectId === row.id);
				if (idx >= 0) {
					projects[idx] = this._withRemote(projects[idx], row.name, row.agents);
					updated++;
				} else {
					projects.push({ projectId: row.id, name: row.name || 'Division Project', agents: row.agents?.length ? row.agents : [...defaultRoleAssignments] });
					added++;
				}
			}

			const validIds = new Set(projects.map(p => p.projectId));
			const activeIds = this._activeProjectIds.filter(id => validIds.has(id));
			await this._commit(projects, activeIds.length > 0 ? activeIds : [remoteProjects[0].id]);

			return {
				success: true,
				message: `Pulled ${remoteProjects.length} division project(s) from your account (${added} added, ${updated} updated`
					+ (removedPlaceholders > 0 ? `, removed the default project)` : ')'),
			};
		} catch (e) {
			return { success: false, message: `Supabase fetch error: ${e}` };
		}
	}

	/**
	 * リモートの内容を取り込む。未同期のロールと未保存の選択は残す。
	 * 未保存の選択があるロールは使用中の値も変えない。ただしサーバーが選択と同じ値なら、保存は届いているので確定する。
	 * リモートに RoleAssignment が 1 件も無い / 取得失敗の場合はローカル設定を維持する。
	 */
	private _withRemote(project: DivisionProjectConfig, name: string | undefined, remote: RoleAssignment[] | null): DivisionProjectConfig {
		const { draftAgents: draft, ...rest } = project;
		const drafted = remote && draft ? rolesNotApplied(draft, remote, changedRoles(project.agents, draft))
			// 使用中の値がまだ無いロール (追加した直後のプロジェクト) は、サーバーの値を使う
			.filter(role => project.agents.some(a => a.role === role)) : [];
		const agents = remote?.length ? mergeRemoteAgents(project.agents, remote, [...(project.unsyncedRoles ?? []), ...drafted]) : project.agents;
		return {
			...rest,
			name: name || project.name,
			agents,
			...this._rebasedDraft(project.agents, draft, agents),
		};
	}

	/** projects.json に既に書かれている Project ID を Supabase の内容で更新する。 */
	private async _refreshLocalProjectsFromSupabase(projectIds: string[]): Promise<{ success: boolean; message: string }> {
		try {
			const targetProjects = this._projects.filter(p => p.projectId && projectIds.includes(p.projectId));
			if (targetProjects.length === 0) {
				return { success: false, message: 'No projects with Project ID configured' };
			}

			const maps = await this._buildRoleProviderMaps();

			let totalUpdated = 0;
			let lastError = '';

			for (const project of targetProjects) {
				const remote = await this._fetchRemoteProject(project.projectId);
				if (!remote.ok) {
					console.warn(`[DivisionProjectService] Project fetch failed for ${project.projectId}: ${remote.error}`);
					lastError = remote.error;
					continue;
				}

				const agents = this._assignmentsToAgents(remote.assignments, maps);

				await this._commit(this._projects.map(p => p.projectId === project.projectId ? this._withRemote(p, remote.name, agents) : p));
				totalUpdated++;
			}

			if (totalUpdated === 0) {
				return { success: false, message: lastError ? `Project fetch failed (${lastError})` : 'No projects found in Division' };
			}
			return { success: true, message: `${totalUpdated} project(s) synced from Supabase` };
		} catch (e) {
			return { success: false, message: `Supabase fetch error: ${e}` };
		}
	}

	async fetchFromSupabase(projectId?: string): Promise<{ success: boolean; message: string }> {
		// 特定プロジェクト指定時は、そのプロジェクトだけを更新する（従来動作）。
		if (projectId) {
			return this._enqueueSync(() => this._refreshLocalProjectsFromSupabase([projectId]));
		}

		await this.voidSettingsService.waitForInitState;
		const { isLoggedIn, divisionUserId } = this.voidSettingsService.state.globalSettings;

		// ログイン済みなら、そのアカウントが所有する Division プロジェクトを取得する。
		if (isLoggedIn && divisionUserId) {
			return this._enqueueSync(() => this._pullAccountProjectsFromSupabase());
		}

		// Project / RoleAssignment はログイン中アカウントの認証情報でしか読めない (RLS でサーバー専用)。
		return { success: false, message: 'Sign in to Division to pull the projects of your account' };
	}
}


registerSingleton(IDivisionProjectService, DivisionProjectService, InstantiationType.Eager);
