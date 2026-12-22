/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { changedRoles, duplicateAssignments, mergeRemoteAgents, rolesNotApplied } from '../../common/divisionProjectModels.js';
import type { RoleAssignment } from '../../common/voidSettingsTypes.js';

const leader: RoleAssignment = { role: 'leader', provider: 'openAI', model: 'leader-1' };
const coder: RoleAssignment = { role: 'coder', provider: 'openAI', model: 'old-model' };
const edited: RoleAssignment = { role: 'coder', provider: 'anthropic', model: 'new-model', effort: 'high' };

suite('Division project models', () => {
	test('finds only the roles whose assignment changed', () => {
		assert.deepStrictEqual(changedRoles([leader, coder], [leader, edited]), ['coder']);
		assert.deepStrictEqual(changedRoles([leader, coder], [coder, leader]), []);
		assert.deepStrictEqual(changedRoles([leader], [leader, coder]), ['coder']);
		assert.deepStrictEqual(changedRoles([coder], [{ ...coder, effort: 'low' }]), ['coder']);
	});

	test('a pull keeps an unsynced role and updates the others', () => {
		const remoteLeader: RoleAssignment = { ...leader, model: 'leader-2' };
		assert.deepStrictEqual(mergeRemoteAgents([leader, edited], [remoteLeader, coder], ['coder']), [remoteLeader, edited]);
		assert.deepStrictEqual(mergeRemoteAgents([leader, edited], [remoteLeader], ['coder']), [remoteLeader, edited]);
	});

	test('a pull takes the remote value once every role is synced', () => {
		assert.deepStrictEqual(mergeRemoteAgents([leader, edited], [leader, coder], []), [leader, coder]);
	});

	test('reports duplicates of the same role and provider only', () => {
		assert.deepStrictEqual(duplicateAssignments([leader, coder, { ...coder, model: 'other' }]), [{ role: 'coder', provider: 'openAI', count: 2 }]);
		assert.deepStrictEqual(duplicateAssignments([leader, coder, edited]), []);
	});

	test('detects a push that the server did not apply', () => {
		assert.deepStrictEqual(rolesNotApplied([leader, edited], [leader, coder], ['coder']), ['coder']);
		assert.deepStrictEqual(rolesNotApplied([leader, edited], [leader, coder, edited], ['coder']), ['coder']);
		assert.deepStrictEqual(rolesNotApplied([leader, edited], [leader, edited], ['coder']), []);
	});
});
