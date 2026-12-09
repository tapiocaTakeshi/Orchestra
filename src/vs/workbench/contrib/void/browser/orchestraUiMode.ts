/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// Orchestra の画面まわり: 設定・見た目の既定値・コンテキストキー・コマンド・タイトルバー。
//
// 画面は「エージェントの画面」1 つ (左: スレッド一覧 / 中央: 会話と入力欄 / 右: 変更。cloudAgentsPane.ts)。
// クラウドで動かすときもローカルで動かすときも同じ画面で、タイトルバーのスイッチは
// 「エージェントをどこで動かすか (実行環境)」を切り替えるだけ。レイアウトは変わらない。
// 状態 (手前の実行環境・エージェントの画面が前面か) は IAgentWorkspaceService が持つ。
//
// VS Code 由来の画面 (エディタ・ファイル一覧・ターミナル) は「コードの画面」として下に残してあり、
// タイトルバーの </> ボタンか、ファイルを開いたときに前面に出る。IDE らしい部品 (ステータスバー・
// ミニマップ・パンくず・レイアウトコントロール等) は、どちらの実行環境でも出さない。
//
// (以前は「クラウドエージェントモード / 上級者モード」の 2 つの表示モードがあり、切り替えるたびに
//  レイアウトを組み替えていた。設定に 'pro' が残っていたら、実行環境 'local' として読む。)
//
// 見た目の調整は「設定の既定値の上書き (configuration defaults)」で、ユーザーの settings.json には
// 何も書き込まない。ユーザーが settings.json で明示的に値を書いていればそちらが優先される。

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { localize, localize2 } from '../../../../nls.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { Extensions as ConfigurationExtensions, IConfigurationDefaults, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ContextKeyExpr, IContextKey, IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { KeybindingsRegistry, KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';
import { RedoCommand, SelectAllCommand, UndoCommand } from '../../../../editor/browser/editorExtensions.js';
import { getActiveWindow } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IsAuxiliaryWindowFocusedContext } from '../../../common/contextkeys.js';
import { ConfigurationKeyValuePairs, Extensions as WorkbenchConfigurationExtensions, IConfigurationMigrationRegistry } from '../../../common/configuration.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { VIEWLET_ID as EXPLORER_VIEWLET_ID } from '../../files/common/files.js';
import { TERMINAL_VIEW_ID } from '../../terminal/common/terminal.js';
import {
	AgentEnv,
	ORCHESTRA_UI_MODE_SETTING,
	ORCHESTRA_UI_MODE_CONTEXT_KEY,
	ORCHESTRA_AGENT_VIEW_VISIBLE_CONTEXT_KEY,
	ORCHESTRA_AGENT_RUNNING_CONTEXT_KEY,
	ORCHESTRA_AGENT_AWAITING_CONTEXT_KEY,
	ORCHESTRA_UI_SET_LOCAL_MODE_ACTION_ID,
	ORCHESTRA_UI_SET_PRO_MODE_LEGACY_ACTION_ID,
	ORCHESTRA_UI_SET_CLOUD_MODE_ACTION_ID,
	ORCHESTRA_UI_TOGGLE_MODE_ACTION_ID,
	ORCHESTRA_UI_TOGGLE_CODE_VIEW_ACTION_ID,
	ORCHESTRA_UI_SHOW_AGENT_VIEW_ACTION_ID,
	ORCHESTRA_UI_NEW_THREAD_ACTION_ID,
	ORCHESTRA_UI_TOGGLE_FILES_ACTION_ID,
	ORCHESTRA_UI_TOGGLE_TERMINAL_ACTION_ID,
	ORCHESTRA_UI_TOGGLE_CHAT_ACTION_ID,
	ORCHESTRA_AGENT_STOP_ACTION_ID,
	ORCHESTRA_AGENT_SHOW_PENDING_ACTION_ID,
	ORCHESTRA_CHAT_SEND_PROMPT_ACTION_ID,
} from './orchestraUiModeTypes.js';
import { IAgentWorkspaceService } from './agentWorkspaceServiceInterface.js';
import { IChatThreadService } from './chatThreadServiceInterface.js';
import { ICloudAgentService } from './cloudAgentServiceInterface.js';
import './orchestraModeSwitch.js';
import { OrchestraTitleBarMoreMenu } from './orchestraTitleBarMenu.js';


// ---------------------------------------------------------------------------------------
// 設定・コンテキストキー
// ---------------------------------------------------------------------------------------

const OrchestraAgentEnvContext = new RawContextKey<AgentEnv>(ORCHESTRA_UI_MODE_CONTEXT_KEY, 'cloud');
const OrchestraAgentViewVisibleContext = new RawContextKey<boolean>(ORCHESTRA_AGENT_VIEW_VISIBLE_CONTEXT_KEY, true);
const OrchestraAgentRunningContext = new RawContextKey<boolean>(ORCHESTRA_AGENT_RUNNING_CONTEXT_KEY, false);
const OrchestraAgentAwaitingContext = new RawContextKey<boolean>(ORCHESTRA_AGENT_AWAITING_CONTEXT_KEY, false);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'orchestraUi',
	order: 1,
	title: localize('orchestraUi.configTitle', "Orchestra エージェント"),
	type: 'object',
	properties: {
		[ORCHESTRA_UI_MODE_SETTING]: {
			type: 'string',
			enum: ['cloud', 'local'],
			enumDescriptions: [
				localize('orchestraUi.mode.cloud', "クラウド: クラウドのサンドボックスでエージェントを動かします。いくつでも並列に任せられます。"),
				localize('orchestraUi.mode.local', "ローカル: 手元のワークスペースでエージェントを動かします。"),
			],
			default: 'cloud',
			description: localize('orchestraUi.mode', "最初に手前に出す、エージェントの実行環境。画面はどちらも同じで、タイトルバーのスイッチでいつでも切り替えられます (切り替えた結果は、この設定ではなくアプリが覚えます)。"),
		},
	},
});

// 以前の版は、選んだモードをこの設定に書き込んでいた ('pro' = 今の 'local'、'agent' / 'simple' = 廃止)。
// 今の選択肢に無い値が settings.json に残ると警告が出るので、読み替えておく
Registry.as<IConfigurationMigrationRegistry>(WorkbenchConfigurationExtensions.ConfigurationMigration).registerConfigurationMigrations([{
	key: ORCHESTRA_UI_MODE_SETTING,
	migrateFn: (value: unknown): ConfigurationKeyValuePairs => {
		if (value === 'pro') return [[ORCHESTRA_UI_MODE_SETTING, { value: 'local' }]];
		if (value === 'agent' || value === 'simple') return [[ORCHESTRA_UI_MODE_SETTING, { value: undefined }]];
		return [];
	},
}]);


// ---------------------------------------------------------------------------------------
// 見た目の既定値
// ---------------------------------------------------------------------------------------

// これらは「既定値」であって「ユーザー設定」ではない。ユーザーが settings.json に同じキーを
// 書いていればそちらが勝つ。実行環境によらず常に同じなので、モジュール読み込み時点
// (= 設定サービスの初期化より前) に一度だけ登録する。
const AGENT_WORKSPACE_DEFAULTS: IConfigurationDefaults = {
	source: { id: 'orchestra.agentWorkspace', displayName: 'Orchestra' },
	overrides: {
		// コードの画面: 左端の縦のアイコン列と下端のステータスバーは出さない。
		// ファイル一覧・検索・ソース管理の切り替えは、サイドバーの上端に小さく並べる。
		'workbench.activityBar.location': 'top',
		'workbench.statusBar.visible': false,
		'workbench.layoutControl.enabled': false,
		'window.commandCenter': false,
		// メニュー (ファイル / 編集 / …) は横に並べず、「☰」1 つにまとめる (macOS は OS のメニューバーなので変わらない)
		'window.menuBarVisibility': 'compact',
		'workbench.tips.enabled': false,
		'workbench.startupEditor': 'none',
		// エージェントが変更したファイルを眺めるのに要らない要素を減らす。
		'breadcrumbs.enabled': false,
		'editor.minimap.enabled': false,
		'editor.glyphMargin': false,
		'editor.scrollBeyondLastLine': false,
		'editor.stickyScroll.enabled': false,
		'editor.wordWrap': 'on',
		'editor.fontSize': 15,
		'editor.lineHeight': 1.6,
		'editor.padding.top': 12,
		// エクスプローラーはフォルダをまとめて折りたたまない (a/b/c のような表示は分かりにくい)。
		'explorer.compactFolders': false,
		'explorer.confirmDelete': true,
		'explorer.confirmDragAndDrop': true,
		// ターミナルにフォーカスがあっても、エージェントの画面へ戻る / 実行環境を切り替えるショートカットは効くようにする
		// (既定では、ターミナルの中のキーはシェルに渡る)
		'terminal.integrated.commandsToSkipShell': [ORCHESTRA_UI_TOGGLE_CODE_VIEW_ACTION_ID, ORCHESTRA_UI_SHOW_AGENT_VIEW_ACTION_ID, ORCHESTRA_UI_TOGGLE_MODE_ACTION_ID],
	},
};
Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerDefaultConfigurations([AGENT_WORKSPACE_DEFAULTS]);


// ---------------------------------------------------------------------------------------
// contribution
// ---------------------------------------------------------------------------------------

// 手前の実行環境と、エージェントの画面が前面かどうかをコンテキストキーに流す (メニューやキーバインドの when に使う)。
// タイトルバーが最初に描かれる前に値を入れておきたいので BlockStartup。
class OrchestraAgentWorkspaceContextContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orchestraUiMode';

	constructor(
		@IAgentWorkspaceService agentWorkspaceService: IAgentWorkspaceService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		const envKey = OrchestraAgentEnvContext.bindTo(contextKeyService);
		const visibleKey = OrchestraAgentViewVisibleContext.bindTo(contextKeyService);
		const sync = () => {
			envKey.set(agentWorkspaceService.state.env);
			visibleKey.set(agentWorkspaceService.state.agentViewVisible);
		};
		sync();
		this._register(agentWorkspaceService.onDidChangeState(sync));
	}
}
registerWorkbenchContribution2(OrchestraAgentWorkspaceContextContribution.ID, OrchestraAgentWorkspaceContextContribution, WorkbenchPhase.BlockStartup);


// ローカルのエージェントの稼働状況をコンテキストキーに流す。「止める」「確認する」コマンドの precondition に使う。
class OrchestraAgentActivityContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orchestraAgentActivity';

	private readonly runningKey: IContextKey<boolean>;
	private readonly awaitingKey: IContextKey<boolean>;

	constructor(
		@IContextKeyService contextKeyService: IContextKeyService,
		@IChatThreadService private readonly chatThreadService: IChatThreadService,
	) {
		super();
		this.runningKey = OrchestraAgentRunningContext.bindTo(contextKeyService);
		this.awaitingKey = OrchestraAgentAwaitingContext.bindTo(contextKeyService);
		this.sync();
		this._register(this.chatThreadService.onDidChangeStreamState(() => this.sync()));
	}

	private sync(): void {
		let running = false;
		let awaiting = false;
		for (const s of Object.values(this.chatThreadService.streamState)) {
			if (!s?.isRunning) { continue; }
			if (s.isRunning === 'awaiting_user') { awaiting = true; }
			else { running = true; }
		}
		this.runningKey.set(running);
		this.awaitingKey.set(awaiting);
	}
}
registerWorkbenchContribution2(OrchestraAgentActivityContribution.ID, OrchestraAgentActivityContribution, WorkbenchPhase.AfterRestored);


// ---------------------------------------------------------------------------------------
// コマンド
// ---------------------------------------------------------------------------------------

const category = localize2('orchestraUi.category', "Orchestra");
const isAgentViewVisible = ContextKeyExpr.equals(ORCHESTRA_AGENT_VIEW_VISIBLE_CONTEXT_KEY, true);
/**
 * エージェントの画面が前面で、かつ操作しているのがそのウィンドウ (メインウィンドウ) のとき。
 * エージェントの画面が覆うのはメインウィンドウだけなので、別ウィンドウに出したエディタのショートカットは変えない
 */
const isAgentViewCoveringFocus = ContextKeyExpr.and(isAgentViewVisible, IsAuxiliaryWindowFocusedContext.toNegated());
const isAgentRunning = ContextKeyExpr.equals(ORCHESTRA_AGENT_RUNNING_CONTEXT_KEY, true);
const isAgentAwaiting = ContextKeyExpr.equals(ORCHESTRA_AGENT_AWAITING_CONTEXT_KEY, true);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_UI_SET_LOCAL_MODE_ACTION_ID,
			title: localize2('orchestraUi.setLocal', "ローカルのエージェントを開く"),
			category,
			f1: true,
			icon: Codicon.deviceDesktop,
		});
	}
	run(accessor: ServicesAccessor): void {
		accessor.get(IAgentWorkspaceService).reveal({ env: 'local' });
	}
});
// 以前の「上級者モードに切り替える」。キーバインドなどに残っていても動くように別名にしておく
CommandsRegistry.registerCommandAlias(ORCHESTRA_UI_SET_PRO_MODE_LEGACY_ACTION_ID, ORCHESTRA_UI_SET_LOCAL_MODE_ACTION_ID);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_UI_SET_CLOUD_MODE_ACTION_ID,
			title: localize2('orchestraUi.setCloud', "クラウドのエージェントを開く"),
			category,
			f1: true,
			icon: Codicon.cloud,
		});
	}
	run(accessor: ServicesAccessor, options?: unknown): void {
		const cloudAgentService = accessor.get(ICloudAgentService);
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);
		const sessionId = options && typeof options === 'object' && 'sessionId' in options ? options.sessionId : undefined;
		const newAgent = !!options && typeof options === 'object' && 'newAgent' in options && options.newAgent === true;
		if (typeof sessionId === 'string' && sessionId) {
			// カンバンの「クラウドで開く」などから: そのエージェントの会話を出す
			cloudAgentService.select(sessionId);
		} else if (newAgent) {
			// 「クラウドで並列に任せる」などから: 新しいスレッドの入力欄を出す
			cloudAgentService.select(null);
		}
		agentWorkspaceService.reveal({ env: 'cloud' });
		if (newAgent) {
			cloudAgentService.requestFocusForm();
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_UI_TOGGLE_MODE_ACTION_ID,
			title: localize2('orchestraUi.toggle', "エージェントの実行環境を切り替える (クラウド / ローカル)"),
			category,
			f1: true,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyU,
			},
			// タイトルバーの切り替えスイッチ (Orchestra のボタン群の右端)。見た目は orchestraModeSwitch.ts の
			// 「クラウド | ローカル」スイッチ。アイコンとツールチップは、スイッチを描けない所向けの予備。
			icon: Codicon.arrowSwap,
			tooltip: localize('orchestraUi.titleBar.toggle', "エージェントの実行環境を切り替える (クラウド / ローカル)"),
			menu: { id: MenuId.TitleBar, group: 'navigation', order: 10 },
		});
	}
	run(accessor: ServicesAccessor): void {
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);
		const { env, agentViewVisible } = agentWorkspaceService.state;
		if (!agentViewVisible) {
			// コードの画面が前面のときは、まず今の実行環境のまま戻る (戻った先がどちらか分からなくならないように)
			agentWorkspaceService.reveal();
		} else {
			agentWorkspaceService.switchEnv(env === 'cloud' ? 'local' : 'cloud');
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_UI_TOGGLE_CODE_VIEW_ACTION_ID,
			title: localize2('orchestraUi.toggleCodeView', "コードの画面を表示 / エージェントの画面に戻る"),
			category,
			f1: true,
			keybinding: {
				weight: KeybindingWeight.WorkbenchContrib,
				primary: KeyMod.CtrlCmd | KeyMod.Alt | KeyCode.KeyE,
			},
			icon: Codicon.code,
			// タイトルバーでは orchestraModeSwitch.ts が描く (コードの画面が前面のあいだは「← エージェントに戻る」になる)
			menu: { id: MenuId.TitleBar, group: 'navigation', order: 9.5 },
		});
	}
	run(accessor: ServicesAccessor): void {
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);
		if (agentWorkspaceService.state.agentViewVisible) {
			agentWorkspaceService.showCodeView();
		} else {
			agentWorkspaceService.reveal();
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_UI_SHOW_AGENT_VIEW_ACTION_ID,
			title: localize2('orchestraUi.showAgentView', "エージェントの画面に戻る"),
			category,
			f1: true,
			icon: Codicon.arrowLeft,
		});
	}
	run(accessor: ServicesAccessor): void {
		accessor.get(IAgentWorkspaceService).reveal();
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_UI_NEW_THREAD_ACTION_ID,
			title: localize2('orchestraUi.newThread', "新しいスレッド"),
			category,
			f1: true,
			icon: Codicon.add,
			keybinding: {
				// エージェントの画面が前面のあいだだけ、Ctrl/Cmd+N を「新しいファイル」ではなく「新しいスレッド」にする
				weight: KeybindingWeight.VoidExtension,
				primary: KeyMod.CtrlCmd | KeyCode.KeyN,
				when: isAgentViewCoveringFocus,
			},
		});
	}
	run(accessor: ServicesAccessor): void {
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);
		const env = agentWorkspaceService.state.env;
		if (env === 'cloud') {
			const cloudAgentService = accessor.get(ICloudAgentService);
			cloudAgentService.select(null);
			agentWorkspaceService.reveal();
			cloudAgentService.requestFocusForm();
		} else {
			accessor.get(IChatThreadService).openNewThread();
			agentWorkspaceService.reveal();
		}
	}
});


// コードの画面の「ファイル一覧」「ターミナル」の開閉。タイトルバーの「⋯」とコマンドパレットから使う。
// エージェントの画面が前面のときは、コードの画面に切り替えたうえで必ず表示する (閉じない)。

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_UI_TOGGLE_FILES_ACTION_ID,
			title: localize2('orchestraUi.toggleFiles', "ファイル一覧を表示 / 隠す"),
			category,
			f1: true,
			icon: Codicon.files,
			menu: { id: OrchestraTitleBarMoreMenu, group: '2_codeView', order: 1 },
		});
	}
	run(accessor: ServicesAccessor): void {
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);
		const layoutService = accessor.get(IWorkbenchLayoutService);
		const viewsService = accessor.get(IViewsService);
		const wasCodeView = !agentWorkspaceService.state.agentViewVisible;
		agentWorkspaceService.showCodeView();
		if (wasCodeView && layoutService.isVisible(Parts.SIDEBAR_PART)) {
			layoutService.setPartHidden(true, Parts.SIDEBAR_PART);
		} else {
			layoutService.setPartHidden(false, Parts.SIDEBAR_PART);
			void viewsService.openViewContainer(EXPLORER_VIEWLET_ID);
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_UI_TOGGLE_TERMINAL_ACTION_ID,
			title: localize2('orchestraUi.toggleTerminal', "ターミナルを表示 / 隠す"),
			category,
			f1: true,
			icon: Codicon.terminal,
			menu: { id: OrchestraTitleBarMoreMenu, group: '2_codeView', order: 2 },
		});
	}
	run(accessor: ServicesAccessor): void {
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);
		const layoutService = accessor.get(IWorkbenchLayoutService);
		const viewsService = accessor.get(IViewsService);
		const wasCodeView = !agentWorkspaceService.state.agentViewVisible;
		agentWorkspaceService.showCodeView();
		if (wasCodeView && layoutService.isVisible(Parts.PANEL_PART)) {
			layoutService.setPartHidden(true, Parts.PANEL_PART);
		} else {
			layoutService.setPartHidden(false, Parts.PANEL_PART);
			void viewsService.openViewContainer(TERMINAL_VIEW_ID);
		}
	}
});

// エージェントの画面が前面のあいだ、VS Code のショートカットが「下に隠れているコードの画面」を黙って操作しないようにする。
// 隠れている部品は操作不可 (inert) にしてあるが、それはフォーカスとマウスを止めるだけで、ショートカットは止めない。
// - ファイル一覧 / パネル / ターミナルの開閉は、上の 2 つのコマンドに回す (コードの画面に切り替えて、必ず表示する)
// - タブを閉じる (Ctrl/Cmd+W) は、見えていないタブを閉じてしまうので何もしない
// - 元に戻す / やり直す / すべて選択は、フォーカスが入力欄に無いと「アクティブなエディタ」に回される。それは
//   エージェントが直前に書き換えたファイルなので、見えないところで編集が取り消されてしまう。ここで受け止めて何もしない
const ORCHESTRA_UI_NOOP_COMMAND_ID = 'orchestra.ui.agentViewNoop';
CommandsRegistry.registerCommand(ORCHESTRA_UI_NOOP_COMMAND_ID, () => { });

KeybindingsRegistry.registerKeybindingRule({
	id: ORCHESTRA_UI_TOGGLE_FILES_ACTION_ID,
	weight: KeybindingWeight.VoidExtension,
	when: isAgentViewCoveringFocus,
	primary: KeyMod.CtrlCmd | KeyCode.KeyB,
});
KeybindingsRegistry.registerKeybindingRule({
	id: ORCHESTRA_UI_TOGGLE_TERMINAL_ACTION_ID,
	weight: KeybindingWeight.VoidExtension,
	when: isAgentViewCoveringFocus,
	primary: KeyMod.CtrlCmd | KeyCode.KeyJ,
	secondary: [KeyMod.CtrlCmd | KeyCode.Backquote],
	mac: { primary: KeyMod.CtrlCmd | KeyCode.KeyJ, secondary: [KeyMod.WinCtrl | KeyCode.Backquote] },
});
KeybindingsRegistry.registerKeybindingRule({
	id: ORCHESTRA_UI_NOOP_COMMAND_ID,
	weight: KeybindingWeight.VoidExtension,
	when: isAgentViewCoveringFocus,
	primary: KeyMod.CtrlCmd | KeyCode.KeyW,
	win: { primary: KeyMod.CtrlCmd | KeyCode.F4, secondary: [KeyMod.CtrlCmd | KeyCode.KeyW] },
});

for (const command of [UndoCommand, RedoCommand, SelectAllCommand]) {
	// 優先度 1: エディタや入力欄にフォーカスがあるとき (それぞれ自分で処理する) より後、「アクティブなエディタに回す」(0) より前
	command.addImplementation(1, 'orchestra-agent-view', accessor => {
		return accessor.get(IAgentWorkspaceService).state.agentViewVisible && getActiveWindow() === mainWindow;
	});
}


// 以前は「右のチャットを表示 / 隠す」。チャットはエージェントの画面に移ったので、ローカルの会話を前面に出す
// (既にそれが前面なら、コードの画面に戻る)。
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_UI_TOGGLE_CHAT_ACTION_ID,
			title: localize2('orchestraUi.toggleChat', "ローカルのエージェントを表示 / 隠す"),
			category,
			f1: true,
			icon: Codicon.robot,
		});
	}
	run(accessor: ServicesAccessor): void {
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);
		const { env, agentViewVisible } = agentWorkspaceService.state;
		if (agentViewVisible && env === 'local') {
			agentWorkspaceService.showCodeView();
		} else {
			agentWorkspaceService.reveal({ env: 'local' });
		}
	}
});


// ローカルのエージェントの制御: 動いている間は「止める」、承認待ちなら「確認する」。

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_AGENT_STOP_ACTION_ID,
			title: localize2('orchestraAgent.stop', "ローカルのエージェントを止める"),
			category,
			f1: true,
			icon: Codicon.debugStop,
			precondition: isAgentRunning,
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const chatThreadService = accessor.get(IChatThreadService);
		const running = Object.entries(chatThreadService.streamState)
			.filter(([, s]) => s?.isRunning && s.isRunning !== 'awaiting_user')
			.map(([threadId]) => threadId);
		await Promise.all(running.map(threadId => chatThreadService.abortRunning(threadId)));
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_AGENT_SHOW_PENDING_ACTION_ID,
			title: localize2('orchestraAgent.showPending', "エージェントの確認待ちを見る"),
			category,
			f1: true,
			icon: Codicon.bellDot,
			precondition: isAgentAwaiting,
		});
	}
	run(accessor: ServicesAccessor): void {
		const chatThreadService = accessor.get(IChatThreadService);
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);

		// 今のスレッドが承認待ちでなければ、承認待ちのスレッドへ切り替える。
		const currentId = chatThreadService.state.currentThreadId;
		if (chatThreadService.streamState[currentId]?.isRunning !== 'awaiting_user') {
			const pending = Object.entries(chatThreadService.streamState).find(([, s]) => s?.isRunning === 'awaiting_user');
			if (pending) {
				chatThreadService.switchToThread(pending[0]);
			}
		}
		agentWorkspaceService.reveal({ env: 'local' });
	}
});

// タイトルバーの「⋯」: たまに使う画面 (Division プロジェクト・コスト管理・カンバン) と、コードの画面の部品の開閉をまとめる。
// タイトルバーに並ぶのは、この「⋯」・コードの画面のボタン・実行環境のスイッチの 3 つだけにする。
MenuRegistry.appendMenuItem(MenuId.TitleBar, {
	submenu: OrchestraTitleBarMoreMenu,
	title: localize('orchestraUi.titleBar.more', "その他"),
	icon: Codicon.ellipsis,
	group: 'navigation',
	order: 9,
});


// ---------------------------------------------------------------------------------------
// 文字列を 1 つ渡して、そのままローカルのエージェントに送る
// ---------------------------------------------------------------------------------------

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_CHAT_SEND_PROMPT_ACTION_ID,
			title: localize2('orchestraUi.sendPrompt', "Orchestra: エージェントにメッセージを送る"),
		});
	}
	async run(accessor: ServicesAccessor, userMessage?: unknown): Promise<void> {
		const chatThreadService = accessor.get(IChatThreadService);
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);

		const text = typeof userMessage === 'string' ? userMessage.trim() : '';
		// 途中のスレッドに混ぜない。外から始めるのは常に新しい会話。
		if (text && chatThreadService.getCurrentThread().messages.length > 0) {
			chatThreadService.openNewThread();
		}
		agentWorkspaceService.reveal({ env: 'local' });
		if (!text) {
			return;
		}
		const threadId = chatThreadService.state.currentThreadId;
		await chatThreadService.addUserMessageAndStreamResponse({ userMessage: text, threadId });
	}
});
