/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// オーケストラボットの設定 (モデルと出し方)。会話そのものは画面にいつもいるキャラクター (orchestra-bot-tsx) から開く。

import React from 'react';

import { BOT_DISPLAYS, BotDisplay } from '../../../../common/orchestraBotPlacement.js';
import { useDivisionModelGroups } from '../util/divisionModels.js';
import { TranslationKey, useTranslation } from '../util/i18n.js';
import { VoidButtonBgDarken } from '../util/inputs.js';
import { useAccessor, useSettingsState } from '../util/services.js';

const ORCHESTRA_BOT_OPEN_COMMAND_ID = 'orchestra.bot.open';
const DISPLAY_KEY: Record<BotDisplay, TranslationKey> = { character: 'bot.display.character', side: 'bot.display.side', off: 'bot.display.off' };

// クラス名は className に直接書く (ビルドの接頭辞付けが、変数に入れた文字列を変換しないため)
const Select = ({ value, onChange, children }: { value: string; onChange: (value: string) => void; children: React.ReactNode }) => (
	<select
		value={value}
		onChange={e => onChange(e.target.value)}
		className='w-full max-w-[360px] bg-void-bg-1 border border-void-border-3 rounded-sm px-2 py-1.5 text-xs text-void-fg-1 focus:outline-none focus:border-[var(--vscode-focusBorder)]'
	>
		{children}
	</select>
);

export const OrchestraBotSettings = () => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const settingsService = accessor.get('IVoidSettingsService');
	const commandService = accessor.get('ICommandService');
	const { orchestraBotModel, orchestraBotDisplay } = useSettingsState().globalSettings;
	const model = orchestraBotModel ?? '';
	const groups = useDivisionModelGroups();
	const listed = !model || groups.some(g => g.models.some(m => m.name === model));
	return (
		<div className='flex flex-col gap-5 items-start text-xs text-void-fg-2'>
			<label className='flex flex-col gap-1.5 w-full'>
				<span className='font-medium'>{t('bot.model')}</span>
				<Select value={model} onChange={v => { void settingsService.setGlobalSetting('orchestraBotModel', v); }}>
					<option value=''>{t('bot.model.auto')}</option>
					{!listed && <option value={model}>{t('bot.model.unlisted').replace('{model}', model)}</option>}
					{groups.map(g => (
						<optgroup key={g.providerId} label={g.title}>
							{g.models.map(m => <option key={m.name} value={m.name}>{m.modelId}</option>)}
						</optgroup>
					))}
				</Select>
			</label>
			<label className='flex flex-col gap-1.5 w-full'>
				<span className='font-medium'>{t('bot.display')}</span>
				<Select value={orchestraBotDisplay ?? 'character'} onChange={v => { void settingsService.setGlobalSetting('orchestraBotDisplay', v as BotDisplay); }}>
					{BOT_DISPLAYS.map(d => <option key={d} value={d}>{t(DISPLAY_KEY[d])}</option>)}
				</Select>
				<span className='text-void-fg-3'>{t('bot.display.note')}</span>
			</label>
			<VoidButtonBgDarken className='px-3 py-1' onClick={() => { void commandService.executeCommand(ORCHESTRA_BOT_OPEN_COMMAND_ID); }}>{t('bot.open')}</VoidButtonBgDarken>
		</div>
	);
};
