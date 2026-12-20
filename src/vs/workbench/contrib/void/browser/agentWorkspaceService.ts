/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// エージェントの画面の状態: 手前に出ている実行環境 (クラウド / ローカル) と、エージェントの画面が前面かどうか。
//
// 以前は「クラウドエージェントモード / 上級者モード」を設定 (orchestra.ui.mode) に書き、切り替えるたびに
// レイアウトを組み替えていた。今は画面が 1 つで、切り替えは中央の会話が入れ替わるだけなので、
// メモリ上の状態を即座に変えて通知し、選択はストレージに覚える (settings.json は書き換えない)。
// 設定 orchestra.ui.mode は、まだ一度も切り替えていないときの既定値としてだけ読む。

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IResourceEditorInput } from '../../../../platform/editor/common/editor.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { AgentWorkspaceRevealOptions, AgentWorkspaceState, IAgentWorkspaceService } from './agentWorkspaceServiceInterface.js';
import { AgentEnv, ORCHESTRA_UI_MODE_SETTING, parseAgentEnv } from './orchestraUiModeTypes.js';
import { requestVoidSettingsTab, VoidSettingsTab } from './voidSettingsTabRequest.js';

/** 最後に選んだ実行環境 (プロファイルごと) */
const ENV_STORAGE_KEY = 'orchestra.agentWorkspace.env';

class AgentWorkspaceService extends Disposable implements IAgentWorkspaceService {
	declare readonly _serviceBrand: undefined;

	private _state: AgentWorkspaceState;
	get state(): AgentWorkspaceState { return this._state; }

	private readonly _onDidChangeState = this._register(new Emitter<void>());
	readonly onDidChangeState: Event<void> = this._onDidChangeState.event;

	private readonly _onWillSwitchEnv = this._register(new Emitter<{ from: AgentEnv; to: AgentEnv }>());
	readonly onWillSwitchEnv: Event<{ from: AgentEnv; to: AgentEnv }> = this._onWillSwitchEnv.event;

	/** openEditorInBackground が開いている最中のファイル (同じものを重ねて開くことがあるので数える) */
	private readonly _backgroundOpens = new Map<string, number>();
	isBackgroundOpen(resource: URI | undefined): boolean {
		return !!resource && this._backgroundOpens.has(resource.toString());
	}

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IConfigurationService configurationService: IConfigurationService,
		@IEditorService private readonly _editorService: IEditorService,
	) {
		super();
		const stored = this._storageService.get(ENV_STORAGE_KEY, StorageScope.PROFILE);
		this._state = {
			env: parseAgentEnv(stored ?? configurationService.getValue(ORCHESTRA_UI_MODE_SETTING)),
			// 起動したらまずエージェントの画面。コードの画面はファイルを開いたときに前面に出る
			agentViewVisible: true,
			focusRequest: 0,
			settingsVisible: false,
			settingsPage: null,
		};
	}

	private _setState(next: Partial<AgentWorkspaceState>): void {
		const prev = this._state;
		const state = { ...prev, ...next };
		if (state.env === prev.env && state.agentViewVisible === prev.agentViewVisible && state.focusRequest === prev.focusRequest && state.settingsVisible === prev.settingsVisible && state.settingsPage === prev.settingsPage) {
			return;
		}
		this._state = state;
		if (state.env !== prev.env) {
			this._storageService.store(ENV_STORAGE_KEY, state.env, StorageScope.PROFILE, StorageTarget.USER);
		}
		this._onDidChangeState.fire();
	}

	setEnv(env: AgentEnv): void {
		this._setState({ env });
	}

	switchEnv(env: AgentEnv): void {
		if (env !== this._state.env) {
			this._onWillSwitchEnv.fire({ from: this._state.env, to: env });
		}
		this.reveal({ env });
	}

	reveal(options?: AgentWorkspaceRevealOptions): void {
		this._setState({
			env: options?.env ?? this._state.env,
			agentViewVisible: true,
			settingsVisible: false,
			focusRequest: options?.focus === false ? this._state.focusRequest : this._state.focusRequest + 1,
		});
	}

	showCodeView(): void {
		this._setState({ agentViewVisible: false, settingsVisible: false });
	}

	showSettings(tab?: VoidSettingsTab, options?: { single?: boolean }): void {
		const single = !!tab && !!options?.single;
		// ふつうの設定画面に戻すときも、1 つの機能のページの表示を解く
		if (tab) requestVoidSettingsTab(tab, single);
		else if (this._state.settingsPage) requestVoidSettingsTab('models');
		this._setState({ agentViewVisible: true, settingsVisible: true, settingsPage: single ? tab : null });
	}

	hideSettings(): void {
		this._setState({ settingsVisible: false, focusRequest: this._state.focusRequest + 1 });
	}

	async openEditorInBackground(input: IResourceEditorInput): Promise<void> {
		const key = input.resource.toString();
		this._backgroundOpens.set(key, (this._backgroundOpens.get(key) ?? 0) + 1);
		try {
			await this._editorService.openEditor({ ...input, options: { ...input.options, preserveFocus: true } });
		} finally {
			// 「アクティブなエディタが変わった」の通知は開き終わる前後に届くので、それが済んでから解除する
			setTimeout(() => {
				const left = (this._backgroundOpens.get(key) ?? 1) - 1;
				if (left > 0) this._backgroundOpens.set(key, left);
				else this._backgroundOpens.delete(key);
			}, 0);
		}
	}
}

registerSingleton(IAgentWorkspaceService, AgentWorkspaceService, InstantiationType.Delayed);
