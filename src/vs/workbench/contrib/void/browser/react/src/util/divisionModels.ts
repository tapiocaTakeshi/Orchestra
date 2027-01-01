/*--------------------------------------------------------------------------------------
 *  Copyright 2025 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { useMemo } from 'react';
import { useSettingsState } from './services.js';

/**
 * Division API のモデル名は `<providerId>/<modelId>` 形式 (ModelDropdown.tsx と同じ分け方)。
 * "/" を含まないもの (division-orchestrator など) は providerId を null にする
 */
export const splitDivisionModelName = (modelName: string): { providerId: string | null; modelId: string } => {
	const idx = modelName.indexOf('/');
	if (idx > 0 && idx < modelName.length - 1) return { providerId: modelName.slice(0, idx), modelId: modelName.slice(idx + 1) };
	return { providerId: null, modelId: modelName };
};

export type DivisionModelGroup = { providerId: string; title: string; models: { name: string; modelId: string }[] };

/**
 * IDE のモデル選択 (ModelDropdown) が divisionAPI について出しているのと同じモデル一覧を、プロバイダごとにまとめたもの。
 * 元は refreshModelService が Division の /api/models から取ってきて settingsOfProvider.divisionAPI.models に入れたもの
 * (`providerId/modelId`。サーバーは model にこの形をそのまま受け付ける)。プロバイダの表示名は globalSettings.divisionProviders
 */
export const useDivisionModelGroups = (): DivisionModelGroup[] => {
	const settings = useSettingsState();
	const models = settings.settingsOfProvider?.divisionAPI?.models;
	const providers = settings.globalSettings?.divisionProviders;
	return useMemo(() => {
		const groups: DivisionModelGroup[] = [];
		const seen = new Set<string>();
		for (const m of models ?? []) {
			if (!m || m.isHidden || typeof m.modelName !== 'string' || seen.has(m.modelName)) continue;
			const { providerId, modelId } = splitDivisionModelName(m.modelName);
			// division-orchestrator (Division Project) は上の専用の行で出す。単体のモデルは provider/model のものだけ
			if (!providerId) continue;
			seen.add(m.modelName);
			let group = groups.find(g => g.providerId === providerId);
			if (!group) {
				const title = (providers ?? []).find(p => p.id === providerId)?.displayName || providerId;
				group = { providerId, title, models: [] };
				groups.push(group);
			}
			group.models.push({ name: m.modelName, modelId });
		}
		return groups;
	}, [models, providers]);
};
