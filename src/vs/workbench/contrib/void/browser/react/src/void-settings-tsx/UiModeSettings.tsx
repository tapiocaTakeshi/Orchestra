/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// Settings > 一般 の「エージェントを動かす場所」。
// Orchestra の画面はエージェントの画面 1 つで、クラウドとローカルは「新しいスレッドをどこで動かすか」の違いだけ。
// ここのカードは、タイトルバーや入力欄のスイッチと同じ状態 (agentWorkspaceService.ts) を切り替える。
// 設定画面はコードの画面側にあるので、選んでも画面は切り替えない (エージェントの画面に戻ったときに反映されている)。

import React from 'react';
import { Check, Cloud, Laptop } from 'lucide-react';

import { useAccessor, useAgentEnv } from '../util/services.js';
import { useTranslation } from '../util/i18n.js';


const ModeCard = ({ selected, icon, title, description, currentLabel, onSelect }: {
	selected: boolean;
	icon: React.ReactNode;
	title: string;
	description: string;
	currentLabel: string;
	onSelect: () => void;
}) => (
	<button
		type='button'
		onClick={onSelect}
		aria-pressed={selected}
		className={`flex flex-col items-start gap-2 text-left rounded-lg border px-4 py-3 transition-colors w-full
			${selected
				? 'border-[var(--vscode-focusBorder)] bg-[color-mix(in_srgb,var(--vscode-focusBorder)_10%,var(--void-bg-2))]'
				: 'border-void-border-2 bg-void-bg-2 hover:bg-void-bg-3'}`}
	>
		<div className='flex items-center gap-2 w-full'>
			<span className='text-void-fg-2'>{icon}</span>
			<span className='text-sm font-medium text-void-fg-1'>{title}</span>
			{selected && (
				<span className='ml-auto flex items-center gap-1 text-[11px] text-void-fg-3'>
					<Check size={12} />
					{currentLabel}
				</span>
			)}
		</div>
		<span className='text-[12px] text-void-fg-3 leading-relaxed'>{description}</span>
	</button>
);


export const UiModeSettings = () => {
	const accessor = useAccessor();
	const agentWorkspaceService = accessor.get('IAgentWorkspaceService');
	const env = useAgentEnv();
	const { t } = useTranslation();

	return (
		<div>
			<h2 className='text-3xl mb-2'>{t('general.uiMode.title')}</h2>
			<h4 className='text-void-fg-3 mb-4'>{t('general.uiMode.subtitle')}</h4>
			<div className='grid grid-cols-1 md:grid-cols-2 gap-3 max-w-3xl'>
				<ModeCard
					selected={env === 'cloud'}
					icon={<Cloud size={16} />}
					title={t('general.uiMode.cloud')}
					description={t('general.uiMode.cloud.desc')}
					currentLabel={t('general.uiMode.current')}
					onSelect={() => agentWorkspaceService.setEnv('cloud')}
				/>
				<ModeCard
					selected={env === 'local'}
					icon={<Laptop size={16} />}
					title={t('general.uiMode.local')}
					description={t('general.uiMode.local.desc')}
					currentLabel={t('general.uiMode.current')}
					onSelect={() => agentWorkspaceService.setEnv('local')}
				/>
			</div>
		</div>
	);
};
