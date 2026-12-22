/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// Division プロジェクトのロール割り当てを、保存・push・pull の間で失わないための純粋関数。

import type { AgentRole, RoleAssignment } from './voidSettingsTypes.js';

const sameAssignment = (a: RoleAssignment, b: RoleAssignment): boolean =>
	a.role === b.role && a.provider === b.provider && a.model === b.model && (a.effort ?? '') === (b.effort ?? '');

const rowsOfRole = (agents: readonly RoleAssignment[], role: AgentRole): RoleAssignment[] => agents.filter(a => a.role === role);

const sameRows = (a: readonly RoleAssignment[], b: readonly RoleAssignment[]): boolean =>
	a.length === b.length && a.every((row, i) => sameAssignment(row, b[i]));

/** 割り当て (プロバイダ / モデル / effort) が変わったロール。追加・削除されたロールも含む */
export const changedRoles = (before: readonly RoleAssignment[], after: readonly RoleAssignment[]): AgentRole[] =>
	[...new Set([...before, ...after].map(a => a.role))]
		.filter(role => !sameRows(rowsOfRole(before, role), rowsOfRole(after, role)));

/**
 * ID 未設定のプロジェクトから、追加するプロジェクトへ引き継ぐ下書き。
 * 既定値のままのロールも渡すと、保存したときにサーバーの値を既定値で上書きしてしまう。
 */
export const draftToCarryOver = (defaults: readonly RoleAssignment[], agents: readonly RoleAssignment[]): RoleAssignment[] | undefined => {
	const edited = changedRoles(defaults, agents);
	const draft = agents.filter(a => edited.includes(a.role));
	return draft.length > 0 ? draft : undefined;
};

/** 同じロール・同じプロバイダの割り当てが 2 件以上あるもの。サーバーの行 ID が同じになり、片方しか保存できない */
export const duplicateAssignments = (agents: readonly RoleAssignment[]): { role: AgentRole; provider: string; count: number }[] => {
	const counts = new Map<string, { role: AgentRole; provider: string; count: number }>();
	for (const { role, provider } of agents) {
		const key = JSON.stringify([role, provider]);
		const entry = counts.get(key) ?? { role, provider, count: 0 };
		entry.count++;
		counts.set(key, entry);
	}
	return [...counts.values()].filter(e => e.count > 1);
};

/** リモートの割り当てを取り込む。まだ push できていないロールはローカルの値を残す */
export const mergeRemoteAgents = (local: readonly RoleAssignment[], remote: readonly RoleAssignment[], unsyncedRoles: readonly AgentRole[]): RoleAssignment[] => {
	const unsynced = new Set(unsyncedRoles);
	const placed = new Set<AgentRole>();
	const result: RoleAssignment[] = [];
	for (const row of remote) {
		if (!unsynced.has(row.role)) {
			// サーバーに無い項目 (この版が知らないもの) はローカルから引き継ぐ
			const { effort: _effort, ...kept } = local.find(a => a.role === row.role && a.provider === row.provider) ?? {} as Partial<RoleAssignment>;
			result.push({ ...kept, ...row });
			continue;
		}
		if (placed.has(row.role)) continue;
		placed.add(row.role);
		result.push(...rowsOfRole(local, row.role));
	}
	result.push(...local.filter(a => unsynced.has(a.role) && !placed.has(a.role)));
	return result;
};

/** push のあとに読み戻した値が、送った値と違うロール。空なら push は反映されている */
export const rolesNotApplied = (sent: readonly RoleAssignment[], readBack: readonly RoleAssignment[], roles: readonly AgentRole[]): AgentRole[] => {
	const differing = new Set(changedRoles(sent, readBack));
	return roles.filter(role => differing.has(role));
};
