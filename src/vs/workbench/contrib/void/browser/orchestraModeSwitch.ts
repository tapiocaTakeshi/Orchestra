/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// タイトルバーの実行環境スイッチ (クラウド ⇄ ローカル)。
//
// 「エージェントの実行環境を切り替える」コマンド (orchestraUiMode.ts) のタイトルバー項目を、アイコン 1 つではなく
// 2 つの区画が並んだ小さなスイッチとして描く:
//
//   ( クラウド | ローカル )   … 今の実行環境の区画の下につまみ (thumb) が入り、切り替えると横に滑る
//
// - 切り替えても画面は同じ (レイアウトは変わらず、中央の会話が入れ替わるだけ)。
// - 区画をクリックすると、その実行環境にしてエージェントの画面を前面に出す。今の実行環境の区画でも、
//   コードの画面が前面ならエージェントの画面に戻る。
// - スイッチ全体が 1 つのボタン。キーボード (Enter / Space) や区画の外側のクリックは「切り替え」。
// - タイトルバーのツールバーは他の項目の出入りで作り直されることがある。そのため、前に描いたときの実行環境を
//   覚えておき、新しいスイッチはそこから今の実行環境へ滑らせる。
//
// その左隣の「コードの画面」ボタンもここで描く。エージェントの画面が前面のあいだは </> のアイコンだけ、
// コードの画面が前面のあいだは「← エージェントに戻る」という目立つボタンになる (戻る場所を探させない)。

import { $, append, EventLike, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { BaseActionViewItem, IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IAction } from '../../../../base/common/actions.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IActionViewItemService } from '../../../../platform/actions/browser/actionViewItemService.js';
import { MenuId } from '../../../../platform/actions/common/actions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IAgentWorkspaceService } from './agentWorkspaceServiceInterface.js';
import { AgentEnv, ORCHESTRA_UI_TOGGLE_CODE_VIEW_ACTION_ID, ORCHESTRA_UI_TOGGLE_MODE_ACTION_ID } from './orchestraUiModeTypes.js';
import './media/orchestraModeSwitch.css';

/** 直前に描いたスイッチの実行環境 (作り直されたスイッチを、ここから今の実行環境へ滑らせる) */
let lastShownEnv: AgentEnv | undefined;

class OrchestraModeSwitchViewItem extends BaseActionViewItem {

	private segments: { env: AgentEnv; el: HTMLElement }[] = [];

	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions,
		@IAgentWorkspaceService private readonly agentWorkspaceService: IAgentWorkspaceService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super(undefined, action, options);
	}

	private get env(): AgentEnv {
		return this.agentWorkspaceService.state.env;
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('orchestra-mode-switch-item');

		const root = append(container, $('.orchestra-mode-switch'));
		append(root, $('span.orchestra-mode-switch-thumb'));
		this.segments = [
			{ env: 'cloud', el: this.renderSegment(root, 'cloud', Codicon.cloud, localize('orchestraModeSwitch.cloud', "クラウド")) },
			{ env: 'local', el: this.renderSegment(root, 'local', Codicon.deviceDesktop, localize('orchestraModeSwitch.local', "ローカル")) },
		];

		const current = this.env;
		if (lastShownEnv && lastShownEnv !== current) {
			// 前の実行環境の位置で描いてから、次のフレームで今の実行環境へ滑らせる
			this.apply(root, lastShownEnv);
			const handle = getWindow(container).requestAnimationFrame(() => this.apply(root, this.env));
			this._register({ dispose: () => getWindow(container).cancelAnimationFrame(handle) });
		} else {
			this.apply(root, current);
		}
		lastShownEnv = current;

		this._register(this.agentWorkspaceService.onDidChangeState(() => {
			lastShownEnv = this.env;
			this.apply(root, this.env);
		}));
		this._register(this.keybindingService.onDidUpdateKeybindings(() => this.updateTooltip()));
	}

	private renderSegment(root: HTMLElement, env: AgentEnv, icon: ThemeIcon, label: string): HTMLElement {
		const seg = append(root, $('span.orchestra-mode-switch-segment'));
		seg.dataset.mode = env;
		const iconEl = append(seg, $('span.orchestra-mode-switch-icon'));
		iconEl.classList.add(...ThemeIcon.asClassNameArray(icon));
		append(seg, $('span.orchestra-mode-switch-label')).textContent = label;
		return seg;
	}

	private apply(root: HTMLElement, env: AgentEnv): void {
		root.dataset.mode = env;
		// コードの画面が前面のあいだは、つまみを薄くする (どちらの会話も今は見えていない)
		root.classList.toggle('behind', !this.agentWorkspaceService.state.agentViewVisible);
		for (const s of this.segments) {
			s.el.classList.toggle('active', s.env === env);
		}
		if (this.element) {
			this.element.setAttribute('role', 'switch');
			this.element.setAttribute('aria-checked', String(env === 'local'));
		}
		this.updateTooltip();
	}

	protected override getTooltip(): string {
		const kb = this.keybindingService.lookupKeybinding(ORCHESTRA_UI_TOGGLE_MODE_ACTION_ID)?.getLabel();
		const text = this.env === 'cloud'
			? localize('orchestraModeSwitch.tooltip.cloud', "エージェントの実行環境: クラウド — クリックでローカルに切り替え")
			: localize('orchestraModeSwitch.tooltip.local', "エージェントの実行環境: ローカル — クリックでクラウドに切り替え");
		return kb ? `${text} (${kb})` : text;
	}

	override onClick(event: EventLike, preserveFocus = false): void {
		// 区画を直接クリックしたら、その実行環境にしてエージェントの画面を前面に出す
		// (今の実行環境の区画でも、コードの画面からエージェントの画面に戻る入口になる)
		const target = 'target' in event ? event.target : undefined;
		const seg = isHTMLElement(target) ? target.closest<HTMLElement>('.orchestra-mode-switch-segment') : null;
		const env = seg?.dataset.mode;
		if (env === 'cloud' || env === 'local') {
			this.agentWorkspaceService.reveal({ env });
			return;
		}
		super.onClick(event, preserveFocus);
	}
}

/**
 * 「コードの画面を表示 / 隠す」のタイトルバー項目。
 * エージェントの画面が前面: </> のアイコン。コードの画面が前面: 「← エージェントに戻る」。
 */
class OrchestraCodeViewToggleViewItem extends BaseActionViewItem {

	constructor(
		action: IAction,
		options: IBaseActionViewItemOptions,
		@IAgentWorkspaceService private readonly agentWorkspaceService: IAgentWorkspaceService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
	) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		super.render(container);
		container.classList.add('orchestra-code-view-toggle-item');
		container.setAttribute('role', 'button');

		const root = append(container, $('.orchestra-code-view-toggle'));
		const icon = append(root, $('span.orchestra-code-view-toggle-icon'));
		append(root, $('span.orchestra-code-view-toggle-label')).textContent = localize('orchestraCodeViewToggle.back', "エージェントに戻る");

		const apply = () => {
			const codeViewInFront = !this.agentWorkspaceService.state.agentViewVisible;
			root.classList.toggle('back', codeViewInFront);
			icon.className = `orchestra-code-view-toggle-icon ${ThemeIcon.asClassName(codeViewInFront ? Codicon.arrowLeft : Codicon.code)}`;
			this.updateTooltip();
		};
		apply();
		this._register(this.agentWorkspaceService.onDidChangeState(apply));
		this._register(this.keybindingService.onDidUpdateKeybindings(() => this.updateTooltip()));
	}

	protected override getTooltip(): string {
		const kb = this.keybindingService.lookupKeybinding(ORCHESTRA_UI_TOGGLE_CODE_VIEW_ACTION_ID)?.getLabel();
		const text = this.agentWorkspaceService.state.agentViewVisible
			? localize('orchestraCodeViewToggle.tooltip.show', "コードの画面を表示 (エディタ・ファイル一覧・ターミナル)")
			: localize('orchestraCodeViewToggle.tooltip.back', "エージェントの画面に戻る");
		return kb ? `${text} (${kb})` : text;
	}
}

class OrchestraModeSwitchContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orchestraModeSwitch';

	constructor(
		@IActionViewItemService actionViewItemService: IActionViewItemService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		this._register(actionViewItemService.register(MenuId.TitleBar, ORCHESTRA_UI_TOGGLE_MODE_ACTION_ID, (action, options) =>
			instantiationService.createInstance(OrchestraModeSwitchViewItem, action, options)));
		this._register(actionViewItemService.register(MenuId.TitleBar, ORCHESTRA_UI_TOGGLE_CODE_VIEW_ACTION_ID, (action, options) =>
			instantiationService.createInstance(OrchestraCodeViewToggleViewItem, action, options)));
	}
}
// タイトルバーが最初に描かれる前に登録しておく
registerWorkbenchContribution2(OrchestraModeSwitchContribution.ID, OrchestraModeSwitchContribution, WorkbenchPhase.BlockStartup);
