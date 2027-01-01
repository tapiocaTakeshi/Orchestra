/*--------------------------------------------------------------------------------------
 *  Copyright 2025 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// エージェントの画面 (タイトルバーの下を覆う全画面の画面) の置き場所と、クラウドエージェントのコマンド。
//
// 画面は 3 列: 左にスレッドの一覧 (クラウドもローカルも同じ一覧)、中央に選んだスレッドの会話と入力欄、
// 右に変更ファイルと差分 (React: react/src/cloud-agents-tsx)。クラウドで動かすときもローカルで動かすときも
// 同じ画面で、どちらを手前に出すか・前面かどうかは IAgentWorkspaceService が持つ。
//
// その下にある VS Code の画面 (エディタ・ファイル一覧・ターミナル) は「コードの画面」として残してある。
// エディタ領域に何かが開いたら (ファイル・設定・カンバン・取り込んだ差分など) コードの画面を前面に出し、
// タイトルバーの「エージェントに戻る」(orchestraModeSwitch.ts) か実行環境のスイッチでエージェントの画面に戻る。

import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import * as nls from '../../../../nls.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { $, append, isAncestor } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IPaneCompositePartService } from '../../../services/panecomposite/browser/panecomposite.js';
import { ViewContainerLocation } from '../../../common/views.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { FileOperation, IFileService } from '../../../../platform/files/common/files.js';

import { mountCloudAgents } from './react/out/cloud-agents-tsx/index.js';
import { mountVoidSettings } from './react/out/void-settings-tsx/index.js';
import type { VoidSettingsTab } from './voidSettingsTabRequest.js';
import { ICloudAgentService } from './cloudAgentServiceInterface.js';
import { IAgentWorkspaceService } from './agentWorkspaceServiceInterface.js';
import {
	CLOUD_AGENTS_NEW_ACTION_ID,
	CLOUD_AGENTS_OPEN_ACTION_ID,
	CLOUD_AGENTS_STOP_ALL_ACTION_ID,
	isCloudSessionActive,
} from '../common/cloudAgentTypes.js';


/** 動いているクラウドエージェントがあるか (「すべて止める」の有効 / 無効に使う) */
const CloudAgentsActiveContext = new RawContextKey<boolean>('orchestra.cloudAgentsActive', false);

/** エージェントの画面に隠れているあいだ、操作もフォーカスも受け付けないようにする VS Code の部品 */
const COVERED_PARTS = [Parts.ACTIVITYBAR_PART, Parts.SIDEBAR_PART, Parts.EDITOR_PART, Parts.PANEL_PART, Parts.AUXILIARYBAR_PART, Parts.STATUSBAR_PART] as const;

/** エージェントの画面が前面のあいだ、ウィンドウの一番外側に付ける印 (media/void.css が見る) */
const AGENT_VIEW_FRONT_CLASS = 'orchestra-agent-view-front';

/** コードの画面の初期化 (下記 prepareCodeView) を済ませたワークスペースの印 */
const CODE_VIEW_PREPARED_KEY = 'orchestra.agentWorkspace.codeViewPrepared';
/** 以前の「クラウドエージェントモード」が、入る前のサイドバー・パネルの表示状態を覚えていたキー */
const LEGACY_SAVED_LAYOUT_KEY = 'orchestra.ui.cloudMode.savedLayout';

/** ファイルの移動に伴うタブの差し替えを「ユーザーが開いた」と数えない時間 (ミリ秒) */
const FILE_MOVE_GRACE_MS = 1000;


// ---------------------------------------------------------------------------
// エージェントの画面: タイトルバーの下を覆う
// ---------------------------------------------------------------------------

/** サイドバーの「機能」から 1 つの機能のページとして開いたときの、帯の見出し */
const featurePageTitle = (tab: VoidSettingsTab): string | undefined => {
	switch (tab) {
		case 'division': return nls.localize('orchestraFeature.division', "Division プロジェクト");
		case 'bot': return nls.localize('orchestraFeature.bot', "オーケストラボット");
		case 'social': return nls.localize('orchestraFeature.social', "ソーシャル");
		case 'skills': return nls.localize('orchestraFeature.skills', "スキル");
		case 'mcp': return nls.localize('orchestraFeature.mcp', "MCP");
		case 'kanban': return nls.localize('orchestraFeature.kanban', "カンバンの設定");
		case 'obsidian': return nls.localize('orchestraFeature.obsidian', "Obsidian");
		case 'cost': return nls.localize('orchestraFeature.cost', "コスト管理");
		case 'models': return nls.localize('orchestraFeature.models', "モデル");
		default: return undefined;
	}
};

class AgentWorkspaceHost extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orchestraAgentWorkspace';

	/** タイトルバーの下を覆う画面 */
	private readonly root: HTMLElement;
	/** 会話の画面 (React) を載せる場所 */
	private readonly agentEl: HTMLElement;
	/** 会話の画面の上に重ねる Orchestra の設定画面。最初に開いたときに中身を作る */
	private readonly settingsEl: HTMLElement;
	private settingsMounted = false;
	/** 設定画面の帯の見出し (「設定」、または 1 つの機能のページならその名前) */
	private settingsTitleEl: HTMLElement | undefined;

	/** 復元が終わって、中身 (React) とイベントの監視を始めたか */
	private started = false;
	/** エディタが閉じて次のタブが前に出ただけの「開く」を見分けるための印 (同じ処理の中だけ立つ) */
	private closingEditor = false;
	private lastFileMoveAt = 0;

	constructor(
		@IWorkbenchLayoutService private readonly layoutService: IWorkbenchLayoutService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IEditorService private readonly editorService: IEditorService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@ICloudAgentService private readonly cloudAgentService: ICloudAgentService,
		@IAgentWorkspaceService private readonly agentWorkspaceService: IAgentWorkspaceService,
		@IPaneCompositePartService private readonly paneCompositeService: IPaneCompositePartService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkspaceContextService private readonly contextService: IWorkspaceContextService,
		@IFileService private readonly fileService: IFileService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
	) {
		super();

		// ファイルを指定して起動したとき (「このアプリで開く」など) は、そのファイルが見えるようにコードの画面から始める
		if (environmentService.filesToOpenOrCreate?.length || environmentService.filesToDiff?.length || environmentService.filesToMerge?.length) {
			this.agentWorkspaceService.showCodeView();
		}

		// 画面そのものは、最初の描画より前に置く (起動時に VS Code の画面が一瞬見えないように)。
		// 中身 (React) とイベントの監視は、エディタの復元が終わってから (start)
		// エディタ・サイドバーなどの上、メニュー・クイック入力・通知・ダイアログの下
		this.root = append(this.layoutService.mainContainer, $('.orchestra-agent-workspace'));
		Object.assign(this.root.style, {
			// 右側に固定したオーケストラボット (orchestraBotWidget.ts) が開いていれば、その分だけ空ける
			position: 'absolute', left: '0', right: 'var(--orchestra-bot-side-width, 0px)', bottom: '0', zIndex: '40',
			background: 'var(--vscode-sideBar-background)',
		});
		this._register(toDisposable(() => this.root.remove()));

		this.agentEl = append(this.root, $('.orchestra-agent-workspace-main'));
		Object.assign(this.agentEl.style, { position: 'absolute', inset: '0' });
		this.settingsEl = this.createSettingsLayer();

		this.applyVisibility(false);
		// タイトルバーの高さが変わったら (全画面表示・ズームなど) 合わせる
		this._register(this.layoutService.onDidLayoutMainContainer(() => this.position()));

		void lifecycleService.when(LifecyclePhase.Restored).then(() => {
			if (!this._store.isDisposed) this.start();
		});
	}

	private start(): void {
		this.started = true;
		// VS Code の部品ができたので、隠れている部品を先に「操作不可」にする (この後の処理がフォーカスを奪わないように)
		this.applyVisibility(false);
		this.prepareCodeView();

		this.instantiationService.invokeFunction(accessor => {
			const disposeFn = mountCloudAgents(this.agentEl, accessor)?.dispose;
			this._register(toDisposable(() => disposeFn?.()));
		});
		this._register(toDisposable(() => this.cloudAgentService.setPaneVisible(false)));
		this._register(this.agentWorkspaceService.onDidChangeState(() => this.applyVisibility(true)));

		// エディタ領域に何かが開いたら (ファイル・設定・カンバン・取り込んだ差分など)、それが見えるようコードの画面を前面に出す。
		// 「アクティブなエディタが変わった」ではなく「開こうとしている」を見る: 既に開いているものを開き直したときも拾えて、
		// かつ下の 2 つ (ユーザーが開いたのではないもの) を見分けられるため。
		this._register(this.editorService.onDidCloseEditor(() => {
			// エディタが閉じると (エージェントがファイルを消したときなど)、同じ処理の中で次のタブを「開く」。これは数えない
			this.closingEditor = true;
			queueMicrotask(() => { this.closingEditor = false; });
		}));
		this._register(this.fileService.onDidRunOperation(e => {
			// ファイルの移動・名前の変更では、開いているタブが新しい場所のものに差し替わる。これも数えない
			if (e.isOperation(FileOperation.MOVE)) this.lastFileMoveAt = Date.now();
		}));
		this._register(this.editorService.onWillOpenEditor(e => {
			if (!this.agentWorkspaceService.state.agentViewVisible) return;
			if (this.agentWorkspaceService.isBackgroundOpen(e.editor.resource) || this.closingEditor) return;
			if (Date.now() - this.lastFileMoveAt < FILE_MOVE_GRACE_MS) return;
			// 別ウィンドウ (カンバンを別ウィンドウで開いたときなど) に開いたものは、このウィンドウの画面を変えない
			const group = this.editorGroupsService.getGroup(e.groupId);
			if (group && group.windowId !== mainWindow.vscodeWindowId) return;
			this.agentWorkspaceService.showCodeView();
		}));
	}

	/**
	 * コードの画面を、初めて見たときに使える形にしておく (ワークスペースごとに 1 回)。
	 * - チャットは以前、右の補助バーにあった。そのビューはもう無いので、補助バーが開いたまま残っていたら閉じる (毎回)
	 * - 以前の「クラウドエージェントモード」はサイドバーとパネルを閉じていた。フォルダを開いているなら
	 *   ファイル一覧を出し、入る前にパネルが開いていたならそれも戻す
	 */
	private prepareCodeView(): void {
		try {
			if (this.layoutService.isVisible(Parts.AUXILIARYBAR_PART) && !this.paneCompositeService.getActivePaneComposite(ViewContainerLocation.AuxiliaryBar)) {
				this.layoutService.setPartHidden(true, Parts.AUXILIARYBAR_PART);
			}
			if (this.storageService.getBoolean(CODE_VIEW_PREPARED_KEY, StorageScope.WORKSPACE, false)) return;
			this.storageService.store(CODE_VIEW_PREPARED_KEY, true, StorageScope.WORKSPACE, StorageTarget.MACHINE);

			let saved: { panel?: unknown } = {};
			try {
				saved = JSON.parse(this.storageService.get(LEGACY_SAVED_LAYOUT_KEY, StorageScope.WORKSPACE, '{}')) ?? {};
			} catch {
				saved = {};
			}
			this.storageService.remove(LEGACY_SAVED_LAYOUT_KEY, StorageScope.WORKSPACE);

			if (this.contextService.getWorkbenchState() !== WorkbenchState.EMPTY) {
				this.layoutService.setPartHidden(false, Parts.SIDEBAR_PART);
			}
			if (saved.panel === true) {
				this.layoutService.setPartHidden(false, Parts.PANEL_PART);
			}
		} catch (err) {
			console.warn('[Orchestra] コードの画面の準備に失敗しました', err);
		}
	}

	/**
	 * 設定画面の層: 上に「会話に戻る」の帯、下に設定 (React の Settings)。
	 * 設定はエディタのタブとしては開かず、既定の画面 (エージェントの画面) の中に出す。
	 */
	private createSettingsLayer(): HTMLElement {
		const layer = append(this.root, $('.orchestra-agent-settings'));
		layer.tabIndex = -1;
		Object.assign(layer.style, {
			position: 'absolute', inset: '0', zIndex: '1', display: 'none', flexDirection: 'column',
			background: 'var(--vscode-editor-background)',
		});

		const header = append(layer, $('.orchestra-agent-settings-header'));
		Object.assign(header.style, {
			flex: '0 0 auto', height: '40px', display: 'flex', alignItems: 'center', gap: '10px', padding: '0 16px',
			borderBottom: '1px solid var(--vscode-editorGroupHeader-tabsBorder, var(--vscode-widget-border, transparent))',
			background: 'var(--vscode-sideBar-background)', color: 'var(--vscode-foreground)',
		});
		const back = append(header, $('button.orchestra-agent-settings-back')) as HTMLButtonElement;
		back.type = 'button';
		back.title = nls.localize('orchestraSettings.backTitle', "会話に戻る (Esc)");
		Object.assign(back.style, {
			display: 'inline-flex', alignItems: 'center', gap: '6px', height: '26px', padding: '0 10px 0 6px',
			border: 'none', borderRadius: '6px', background: 'transparent', color: 'inherit', cursor: 'pointer', font: 'inherit', fontSize: '12.5px',
		});
		append(back, $(`span.codicon.codicon-${Codicon.arrowLeft.id}`));
		append(back, $('span')).textContent = nls.localize('orchestraSettings.back', "会話に戻る");
		back.addEventListener('mouseenter', () => { back.style.background = 'var(--vscode-toolbar-hoverBackground, var(--vscode-list-hoverBackground))'; });
		back.addEventListener('mouseleave', () => { back.style.background = 'transparent'; });
		back.addEventListener('click', () => this.agentWorkspaceService.hideSettings());

		const sep = append(header, $('span'));
		Object.assign(sep.style, { width: '1px', height: '16px', background: 'var(--vscode-widget-border, transparent)' });
		const title = append(header, $('span'));
		this.settingsTitleEl = title;
		title.textContent = nls.localize('orchestraSettings.title', "設定");
		Object.assign(title.style, { fontSize: '13px', fontWeight: '600' });

		const body = append(layer, $('.orchestra-agent-settings-body'));
		Object.assign(body.style, { flex: '1 1 auto', minHeight: '0', position: 'relative', overflow: 'hidden' });

		layer.addEventListener('keydown', e => {
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			const target = e.target as HTMLElement | null;
			// 入力中の欄やメニューの Esc はそちらに任せる
			if (target && target !== layer && target.closest('input, textarea, select, [contenteditable="true"], [role="listbox"], [role="menu"]')) return;
			e.preventDefault();
			this.agentWorkspaceService.hideSettings();
		});
		return layer;
	}

	private applySettingsVisibility(): void {
		const { agentViewVisible, settingsVisible } = this.agentWorkspaceService.state;
		const show = agentViewVisible && settingsVisible;
		const wasShown = this.settingsEl.style.display !== 'none';
		if (show && !this.settingsMounted && this.started) {
			this.settingsMounted = true;
			const body = this.settingsEl.querySelector<HTMLElement>('.orchestra-agent-settings-body')!;
			const mountEl = append(body, $('div'));
			Object.assign(mountEl.style, { position: 'absolute', inset: '0' });
			this.instantiationService.invokeFunction(accessor => {
				const disposeFn = mountVoidSettings(mountEl, accessor)?.dispose;
				this._register(toDisposable(() => disposeFn?.()));
			});
		}
		if (this.settingsTitleEl) {
			const page = this.agentWorkspaceService.state.settingsPage;
			this.settingsTitleEl.textContent = (page && featurePageTitle(page)) || nls.localize('orchestraSettings.title', "設定");
		}
		this.settingsEl.style.display = show ? 'flex' : 'none';
		// 下の会話の画面にはフォーカスも Tab も届かないようにする
		this.agentEl.toggleAttribute('inert', show);
		if (show && !wasShown) {
			this.settingsEl.focus();
		}
	}

	private position(): void {
		this.root.style.top = `${this.layoutService.mainContainerOffset.top}px`;
	}

	/**
	 * エージェントの画面を前面に出す / 下げる。
	 * moveFocus: 下げたとき、フォーカスがエージェントの画面の中に残っていたらエディタへ移す
	 * (前面に出したときの入力欄へのフォーカスは React 側が focusRequest を見て行う)
	 */
	private applyVisibility(moveFocus: boolean): void {
		const { agentViewVisible, env } = this.agentWorkspaceService.state;
		const hadFocus = isAncestor(this.root.ownerDocument.activeElement, this.root);

		this.position();
		this.root.style.display = agentViewVisible ? '' : 'none';
		this.applySettingsVisibility();

		// 隠れている VS Code の部品には、フォーカスも操作も渡さない。こうしておかないと、エージェントがファイルを
		// 消してタブが入れ替わったときなどに、見えていないエディタがフォーカスを取り、入力がそちらへ流れてしまう
		for (const part of COVERED_PARTS) {
			this.layoutService.getContainer(mainWindow, part)?.toggleAttribute('inert', agentViewVisible);
		}
		// Webview (ブラウザのタブ・Markdown のプレビューなど) とノートブックの中身は、エディタ領域の中ではなく
		// この画面と同じ階層に置かれる。そちらは void.css がこの印を見て隠す (フォーカスも Tab も届かなくなる)
		this.layoutService.mainContainer.classList.toggle(AGENT_VIEW_FRONT_CLASS, agentViewVisible);

		// クラウドの会話を見ているあいだだけ、一覧の取得を速くする (完了の通知も、見ている会話の分は出さない)。
		// 起動の途中 (start より前) はサービスを起こさない
		if (this.started) {
			this.cloudAgentService.setPaneVisible(agentViewVisible && !this.agentWorkspaceService.state.settingsVisible && env === 'cloud');
		}

		if (moveFocus && !agentViewVisible && hadFocus) {
			this.editorGroupsService.activeGroup.focus();
		}
	}
}
// 最初の描画より前に画面を置きたいので BlockRestore (VS Code の部品が作られる前に呼ばれる)
registerWorkbenchContribution2(AgentWorkspaceHost.ID, AgentWorkspaceHost, WorkbenchPhase.BlockRestore);


// ---------------------------------------------------------------------------
// コマンド
// ---------------------------------------------------------------------------

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CLOUD_AGENTS_OPEN_ACTION_ID,
			title: nls.localize2('orchestraCloudAgents.open', "クラウドエージェントを開く"),
			category: nls.localize2('orchestraCloudAgents.category', "Orchestra"),
			f1: true,
			icon: Codicon.cloud,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyA,
			},
			// タイトルバーには出さない: スイッチの「クラウド」(orchestraModeSwitch.ts) が同じことをする
		});
	}

	run(accessor: ServicesAccessor): void {
		accessor.get(IAgentWorkspaceService).reveal({ env: 'cloud' });
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CLOUD_AGENTS_NEW_ACTION_ID,
			title: nls.localize2('orchestraCloudAgents.new', "新しいクラウドエージェントを起動"),
			category: nls.localize2('orchestraCloudAgents.category', "Orchestra"),
			f1: true,
			icon: Codicon.add,
		});
	}

	run(accessor: ServicesAccessor): void {
		const cloudAgentService = accessor.get(ICloudAgentService);
		cloudAgentService.select(null);
		accessor.get(IAgentWorkspaceService).reveal({ env: 'cloud' });
		cloudAgentService.requestFocusForm();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CLOUD_AGENTS_STOP_ALL_ACTION_ID,
			title: nls.localize2('orchestraCloudAgents.stopAll', "動いているクラウドエージェントをすべて止める"),
			category: nls.localize2('orchestraCloudAgents.category', "Orchestra"),
			f1: true,
			icon: Codicon.debugStop,
			precondition: CloudAgentsActiveContext,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const cloudAgentService = accessor.get(ICloudAgentService);
		const notificationService = accessor.get(INotificationService);
		const stopped = await cloudAgentService.stopAll();
		notificationService.info(stopped
			? nls.localize('orchestraCloudAgents.stopped', "{0} 個のクラウドエージェントを止めました。", stopped)
			: nls.localize('orchestraCloudAgents.nothingToStop', "動いているクラウドエージェントはありません。"));
	}
});


// ---------------------------------------------------------------------------
// 起動時: サービスを立ち上げてポーリングを始める (クラウドの会話を見ていなくても、完了を通知できるように)。
// 動いているものがあるかをコンテキストキーに流す。
// ---------------------------------------------------------------------------

class CloudAgentsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orchestraCloudAgents';

	constructor(
		@ICloudAgentService cloudAgentService: ICloudAgentService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		const active = CloudAgentsActiveContext.bindTo(contextKeyService);
		const sync = () => active.set(cloudAgentService.state.sessions.some(s => isCloudSessionActive(s.status)));
		sync();
		this._register(cloudAgentService.onDidChangeState(sync));
	}
}
registerWorkbenchContribution2(CloudAgentsContribution.ID, CloudAgentsContribution, WorkbenchPhase.Eventually);
