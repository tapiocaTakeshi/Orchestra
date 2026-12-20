/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import * as nls from '../../../../nls.js';
import { EditorExtensions } from '../../../common/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { Dimension } from '../../../../base/browser/dom.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Action2, MenuId, MenuRegistry, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { OrchestraTitleBarMoreMenu } from './orchestraTitleBarMenu.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { URI } from '../../../../base/common/uri.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';


import { mountVoidSettings } from './react/out/void-settings-tsx/index.js'
import { Codicon } from '../../../../base/common/codicons.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { ORCHESTRA_OPEN_COST_MANAGEMENT_ACTION_ID, ORCHESTRA_OPEN_DIVISION_PROJECTS_ACTION_ID, ORCHESTRA_OPEN_SOCIAL_ACTION_ID } from './actionIDs.js';
import { IAgentWorkspaceService } from './agentWorkspaceServiceInterface.js';
import { isVoidSettingsTab, VoidSettingsTab } from './voidSettingsTabRequest.js';


// refer to preferences.contribution.ts keybindings editor

class VoidSettingsInput extends EditorInput {

	static readonly ID: string = 'workbench.input.void.settings';

	static readonly RESOURCE = URI.from({ // I think this scheme is invalid, it just shuts up TS
		scheme: 'void',  // Custom scheme for our editor (try Schemas.https)
		path: 'settings'
	})
	readonly resource = VoidSettingsInput.RESOURCE;

	constructor() {
		super();
	}

	override get typeId(): string {
		return VoidSettingsInput.ID;
	}

	override getName(): string {
		return nls.localize('voidSettingsInputsName', 'Void\'s Settings');
	}

	override getIcon() {
		return Codicon.checklist // symbol for the actual editor pane
	}

}


class VoidSettingsPane extends EditorPane {
	static readonly ID = 'workbench.test.myCustomPane';

	// private _scrollbar: DomScrollableElement | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService
	) {
		super(VoidSettingsPane.ID, group, telemetryService, themeService, storageService);
	}

	protected createEditor(parent: HTMLElement): void {
		parent.style.height = '100%';
		parent.style.width = '100%';

		const settingsElt = document.createElement('div');
		settingsElt.style.height = '100%';
		settingsElt.style.width = '100%';

		parent.appendChild(settingsElt);

		// this._scrollbar = this._register(new DomScrollableElement(scrollableContent, {}));
		// parent.appendChild(this._scrollbar.getDomNode());
		// this._scrollbar.scanDomNode();

		// Mount React into the scrollable content
		this.instantiationService.invokeFunction(accessor => {
			const disposeFn = mountVoidSettings(settingsElt, accessor)?.dispose;
			this._register(toDisposable(() => disposeFn?.()))

			// setTimeout(() => { // this is a complete hack and I don't really understand how scrollbar works here
			// 	this._scrollbar?.scanDomNode();
			// }, 1000)
		});
	}

	layout(dimension: Dimension): void {
		// if (!settingsElt) return
		// settingsElt.style.height = `${dimension.height}px`;
		// settingsElt.style.width = `${dimension.width}px`;
	}


	override get minimumWidth() { return 700 }

}

// register Settings pane
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(VoidSettingsPane, VoidSettingsPane.ID, nls.localize('VoidSettingsPane', "Void\'s Settings Pane")),
	[new SyncDescriptor(VoidSettingsInput)]
);


// register the gear on the top right
export const VOID_TOGGLE_SETTINGS_ACTION_ID = 'workbench.action.toggleVoidSettings'
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: VOID_TOGGLE_SETTINGS_ACTION_ID,
			title: nls.localize2('voidSettings', "Void: Toggle Settings"),
			icon: Codicon.settingsGear,
			menu: [
				{
					id: MenuId.LayoutControlMenuSubmenu,
					group: 'z_end',
				},
				{
					id: MenuId.LayoutControlMenu,
					when: ContextKeyExpr.equals('config.workbench.layoutControl.type', 'both'),
					group: 'z_end'
				}
			]
		});
	}

	// 設定はエディタのタブではなく、既定の画面 (エージェントの画面) の中に出す。開いていれば閉じる
	async run(accessor: ServicesAccessor): Promise<void> {
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService);
		const { agentViewVisible, settingsVisible } = agentWorkspaceService.state;
		if (agentViewVisible && settingsVisible) {
			agentWorkspaceService.hideSettings();
			return;
		}
		agentWorkspaceService.showSettings();
	}
})



export const VOID_OPEN_SETTINGS_ACTION_ID = 'workbench.action.openVoidSettings'
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: VOID_OPEN_SETTINGS_ACTION_ID,
			title: nls.localize2('voidSettingsAction2', "Void: Open Settings"),
			f1: true,
			icon: Codicon.settingsGear,
		});
	}
	// 引数 { tab } でタブを指定できる (例: executeCommand(VOID_OPEN_SETTINGS_ACTION_ID, { tab: 'division' }))
	async run(accessor: ServicesAccessor, options?: unknown): Promise<void> {
		const tab = options && typeof options === 'object' ? (options as { tab?: unknown }).tab : undefined;
		accessor.get(IAgentWorkspaceService).showSettings(isVoidSettingsTab(tab) ? tab : undefined);
	}
})


// ---------------------------------------------------------------------------
// 設定画面を特定のタブで開く: Division プロジェクト / コスト管理 / ソーシャル
//
// タイトルバーの「⋯」から、どちらの実行環境でも同じ画面に手が届くようにする。エディタ領域には開かず、
// 既定の画面 (エージェントの画面) の中に設定画面を出す。開いていれば閉じずにタブだけ切り替える。
// ---------------------------------------------------------------------------

// 設定のタブの一覧は出さず、その機能のページだけを出す (サイドバーの「機能」と同じ見せ方)
const openVoidSettingsAtTab = async (accessor: ServicesAccessor, tab: VoidSettingsTab): Promise<void> => {
	accessor.get(IAgentWorkspaceService).showSettings(tab, { single: true });
};

// エージェントの画面のサイドバーの「機能」から、1 つの機能のページを開く。引数 { tab }
export const ORCHESTRA_OPEN_FEATURE_PAGE_ACTION_ID = 'orchestra.featurePage.open';
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_OPEN_FEATURE_PAGE_ACTION_ID,
			title: nls.localize2('orchestraOpenFeaturePage', "Orchestra: Open Feature Page"),
		});
	}
	async run(accessor: ServicesAccessor, options?: unknown): Promise<void> {
		const tab = options && typeof options === 'object' ? (options as { tab?: unknown }).tab : undefined;
		if (isVoidSettingsTab(tab) && tab !== 'all') await openVoidSettingsAtTab(accessor, tab);
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_OPEN_DIVISION_PROJECTS_ACTION_ID,
			title: nls.localize2('orchestraOpenDivisionProjects', "Division プロジェクトを開く (ロールとモデルの割り当て)"),
			category: nls.localize2('orchestraCategory', "Orchestra"),
			f1: true,
			icon: Codicon.organization,
			// タイトルバーの「⋯」の中
			menu: { id: OrchestraTitleBarMoreMenu, group: '1_orchestra', order: 1 },
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		await openVoidSettingsAtTab(accessor, 'division');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_OPEN_COST_MANAGEMENT_ACTION_ID,
			title: nls.localize2('orchestraOpenCostManagement', "コスト管理を開く (コストの自動調整・クレジット・利用額)"),
			category: nls.localize2('orchestraCategory', "Orchestra"),
			f1: true,
			icon: Codicon.creditCard,
			// タイトルバーの「⋯」の中、Division プロジェクトの次 (カンバンはその後)
			menu: { id: OrchestraTitleBarMoreMenu, group: '1_orchestra', order: 1.5 },
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		await openVoidSettingsAtTab(accessor, 'cost');
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: ORCHESTRA_OPEN_SOCIAL_ACTION_ID,
			title: nls.localize2('orchestraOpenSocial', "ソーシャルを開く (ロール割り当ての共有・いいね・コメント・フォロー)"),
			category: nls.localize2('orchestraCategory', "Orchestra"),
			f1: true,
			icon: Codicon.commentDiscussion,
			// タイトルバーの「⋯」の中、コスト管理の次 (カンバンはその後)
			menu: { id: OrchestraTitleBarMoreMenu, group: '1_orchestra', order: 1.7 },
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		await openVoidSettingsAtTab(accessor, 'social');
	}
});





// add to settings gear on bottom left
MenuRegistry.appendMenuItem(MenuId.GlobalActivity, {
	group: '0_command',
	command: {
		id: VOID_TOGGLE_SETTINGS_ACTION_ID,
		title: nls.localize('voidSettingsActionGear', "Void\'s Settings")
	},
	order: 1
});
