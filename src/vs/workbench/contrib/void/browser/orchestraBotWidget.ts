/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// 画面にいつもいるオーケストラボットの置き場所と、開くコマンド。中身は React (react/src/orchestra-bot-tsx)。
// タイトルバーの下全体に透明な層を重ね、キャラクターと会話だけが操作を受け取る。エージェントの画面でもコードの画面でも見える。

import * as nls from '../../../../nls.js';
import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { getWorkbenchContribution, IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { mountOrchestraBot } from './react/out/cloud-agents-tsx/index.js';

/** 右に固定したパネルの幅。エージェントの画面 (cloudAgentsPane.ts) が、その分だけ右を空ける */
const ORCHESTRA_BOT_SIDE_WIDTH_VAR = '--orchestra-bot-side-width';

class OrchestraBotHost extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.orchestraBot';

	private openRequest = 0;
	private readonly rerender: (props: object) => void;

	constructor(
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@IInstantiationService instantiationService: IInstantiationService,
	) {
		super();
		const container = layoutService.mainContainer;
		const layer = append(container, $('.orchestra-bot-layer'));
		// エージェントの画面 (40) の上、メニュー・クイック入力・通知・ダイアログの下
		Object.assign(layer.style, { position: 'absolute', left: '0', right: '0', bottom: '0', zIndex: '60', pointerEvents: 'none' });
		const position = () => { layer.style.top = `${layoutService.mainContainerOffset.top}px`; };
		position();
		this._register(layoutService.onDidLayoutMainContainer(position));
		this._register(toDisposable(() => {
			layer.remove();
			container.style.removeProperty(ORCHESTRA_BOT_SIDE_WIDTH_VAR);
		}));

		const onSideWidth = (width: number) => container.style.setProperty(ORCHESTRA_BOT_SIDE_WIDTH_VAR, `${width}px`);
		const mounted = instantiationService.invokeFunction(accessor => mountOrchestraBot(layer, accessor, { openRequest: 0, onSideWidth }));
		this.rerender = props => mounted?.rerender({ onSideWidth, ...props });
		this._register(toDisposable(() => mounted?.dispose()));
	}

	open(): void {
		this.rerender({ openRequest: ++this.openRequest });
	}
}
registerWorkbenchContribution2(OrchestraBotHost.ID, OrchestraBotHost, WorkbenchPhase.AfterRestored);

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'orchestra.bot.open',
			title: nls.localize2('orchestraBot.open', "オーケストラボットを開く"),
			category: nls.localize2('orchestraBot.category', "Orchestra"),
			f1: true,
			icon: Codicon.commentDiscussion,
		});
	}
	run(_accessor: ServicesAccessor): void {
		getWorkbenchContribution<OrchestraBotHost>(OrchestraBotHost.ID).open();
	}
});
