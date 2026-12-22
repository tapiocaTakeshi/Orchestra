/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getSingletonServiceDescriptors } from '../../../../../platform/instantiation/common/extensions.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IDivisionProjectService } from '../../browser/divisionProjectService.js';
import { draftToCarryOver } from '../../common/divisionProjectModels.js';
import { defaultRoleAssignments, type RoleAssignment } from '../../common/voidSettingsTypes.js';

type Row = { id: string; projectId: string; roleId: string; providerId: string; priority: number; config: string };

const coder: RoleAssignment = { role: 'coder', provider: 'openAI', model: 'old-model' };
const edited: RoleAssignment = { role: 'coder', provider: 'openAI', model: 'new-model' };

suite('DivisionProjectService model updates', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const originalFetch = globalThis.fetch;

	let disk: string;
	let diskFails: boolean;
	let writeStatus: number;
	/** 一部の書き込みだけを拒否する。undefined なら writeStatus に従う */
	let refuse: (method: string, table: string, roleId: string | undefined) => number | undefined;
	let remoteProject: { id: string; name: string; ownerId: string } | undefined;
	let rows: Row[];
	let globals: Record<string, any>;

	setup(() => {
		disk = JSON.stringify({ activeProjectIds: ['p1'], projects: [{ projectId: 'p1', name: 'P', customField: 'keep', agents: [coder] }] });
		diskFails = false;
		writeStatus = 200;
		refuse = () => undefined;
		remoteProject = { id: 'p1', name: 'P', ownerId: 'owner' };
		rows = [{ id: 'p1-coder-openai', projectId: 'p1', roleId: 'coder', providerId: 'openai', priority: 0, config: JSON.stringify({ model: 'old-model' }) }];
		globals = { isLoggedIn: true, divisionUserId: 'u1', divisionAccessToken: 't', divisionProviders: [], divisionProjectId: '' };
		globalThis.fetch = async (input, init) => {
			const url = new URL(String(input));
			const table = url.pathname.split('/').pop()!;
			if (init?.method === 'POST' || init?.method === 'PATCH' || init?.method === 'DELETE') {
				const body = init.body ? JSON.parse(String(init.body)) : undefined;
				const eq = (key: string) => url.searchParams.get(key)?.replace(/^eq\./, '');
				const status = refuse(init.method, table, body?.[0]?.roleId ?? eq('roleId')) ?? writeStatus;
				if (status !== 200) return new Response('denied', { status });
				if (table === 'Project') {
					const merges = new Headers(init.headers).get('Prefer')?.includes('merge-duplicates');
					if (init.method === 'PATCH' && remoteProject) remoteProject = { ...remoteProject, ...body };
					if (init.method === 'POST' && (!remoteProject || merges)) remoteProject = body[0];
				} else if (table === 'RoleAssignment' && init.method === 'POST') {
					const sent: Row[] = body;
					rows = [...rows.filter(r => !sent.some(s => s.id === r.id)), ...sent];
				} else if (table === 'RoleAssignment') {
					const kept = url.searchParams.get('providerId')?.replace(/^not\.in\.\((.*)\)$/, '$1').split(',') ?? [];
					rows = rows.filter(r => r.projectId !== eq('projectId') || r.roleId !== eq('roleId') || kept.includes(r.providerId));
				}
			}
			return new Response('[]', { status: 200 });
		};
	});

	teardown(() => { globalThis.fetch = originalFetch; });

	const start = async (): Promise<IDivisionProjectService> => {
		const noEvent = () => ({ dispose() { } });
		const files = {
			exists: async () => true,
			readFile: async () => ({ value: VSBuffer.fromString(disk) }),
			writeFile: async (_uri: URI, content: VSBuffer) => {
				if (diskFails) throw new Error('disk full');
				disk = content.toString();
			},
			watch: noEvent,
			onDidFilesChange: noEvent,
		};
		const workspace = { getWorkspace: () => ({ folders: [{ uri: URI.file('/w') }] }), onDidChangeWorkspaceFolders: noEvent };
		const settings = {
			state: { globalSettings: globals, settingsOfProvider: { divisionAPI: { endpoint: 'https://mock.invalid', models: [] } } },
			waitForInitState: Promise.resolve(),
			onDidChangeState: noEvent,
			setGlobalSetting: async (key: string, value: unknown) => { globals[key] = value; },
			setGlobalSettings: async (update: object) => { Object.assign(globals, update); },
		};
		const channel = {
			call: async (_command: string, args: { path: string }[]) => {
				if (args[0].path === '/api/projects') return { ok: true, status: 200, data: remoteProject ? [remoteProject] : [] };
				if (!remoteProject) return { ok: false, status: 404, data: null };
				return { ok: true, status: 200, data: { name: remoteProject.name, assignments: rows } };
			},
			listen: () => noEvent,
		};
		const ctor = getSingletonServiceDescriptors().find(([id]) => id === IDivisionProjectService)![1].ctor;
		const service = store.add(new ctor(files, workspace, settings, { getChannel: () => channel }, new NullLogService()));
		await new Promise(resolve => setTimeout(resolve, 20));
		return service;
	};

	const models = (agents: readonly RoleAssignment[] | undefined) => agents?.map(a => `${a.provider}/${a.model}`);

	test('a saved model reaches the server, the run settings and the next start', async () => {
		const service = await start();
		const before = service.projects;
		assert.deepStrictEqual(await service.saveAgents('p1', [edited]), { status: 'saved', roles: ['coder'] });

		assert.notStrictEqual(service.projects, before, 'React re-renders only when the array changes');
		assert.deepStrictEqual(models(globals.roleAssignments), ['openAI/new-model']);
		assert.strictEqual(JSON.parse(rows[0].config).model, 'new-model');
		assert.strictEqual(JSON.parse(disk).projects[0].customField, 'keep');

		await service.fetchFromSupabase();
		assert.deepStrictEqual(models(service.projects[0].agents), ['openAI/new-model']);
		assert.deepStrictEqual(models((await start()).projects[0].agents), ['openAI/new-model']);
	});

	test('a refused push keeps the previous model in use and the choice as a draft', async () => {
		const service = await start();
		writeStatus = 403;
		assert.deepStrictEqual(await service.saveAgents('p1', [edited]), { status: 'error', reason: 'forbidden', roles: ['coder'], httpStatus: 403 });
		await service.fetchFromSupabase();

		for (const s of [service, await start()]) {
			assert.deepStrictEqual(models(s.projects[0].agents), ['openAI/old-model']);
			assert.deepStrictEqual(models(s.projects[0].draftAgents), ['openAI/new-model']);
		}
		assert.deepStrictEqual(models(globals.roleAssignments), ['openAI/old-model']);
		assert.strictEqual((await service.pushToSupabase()).success, false);

		writeStatus = 200;
		assert.strictEqual((await service.saveAgents('p1', service.projects[0].draftAgents!)).status, 'saved');
		assert.strictEqual(service.projects[0].draftAgents, undefined);
	});

	test('a role that failed keeps its previous model while the saved role is confirmed', async () => {
		const review: RoleAssignment = { role: 'review', provider: 'openAI', model: 'old-review' };
		const editedReview: RoleAssignment = { ...review, model: 'new-review' };
		disk = JSON.stringify({ activeProjectIds: ['p1'], projects: [{ projectId: 'p1', name: 'P', agents: [coder, review] }] });
		rows.push({ id: 'p1-reviewer-openai', projectId: 'p1', roleId: 'reviewer', providerId: 'openai', priority: 1, config: JSON.stringify({ model: 'old-review' }) });
		const service = await start();
		refuse = (_method, _table, roleId) => roleId === 'reviewer' ? 403 : undefined;
		assert.deepStrictEqual(await service.saveAgents('p1', [edited, editedReview]), { status: 'error', reason: 'forbidden', roles: ['review'], savedRoles: ['coder'], httpStatus: 403 });

		const check = () => {
			assert.deepStrictEqual(models(service.projects[0].agents), ['openAI/new-model', 'openAI/old-review']);
			assert.deepStrictEqual(models(service.projects[0].draftAgents), ['openAI/new-model', 'openAI/new-review']);
			assert.deepStrictEqual(models(globals.roleAssignments), ['openAI/new-model', 'openAI/old-review']);
		};
		check();
		await service.fetchFromSupabase();
		check();
	});

	test('a model edited in projects.json is pushed and survives a pull', async () => {
		const service = await start();
		writeStatus = 401;
		disk = disk.replace('old-model', 'new-model');
		await service.reload();
		await service.fetchFromSupabase();
		assert.deepStrictEqual(models(service.projects[0].agents), ['openAI/new-model']);
		assert.deepStrictEqual(service.projects[0].unsyncedRoles, ['coder']);

		writeStatus = 200;
		assert.strictEqual((await service.pushToSupabase()).success, true);
		assert.strictEqual(JSON.parse(rows[0].config).model, 'new-model');
		assert.strictEqual(service.projects[0].unsyncedRoles, undefined);
	});

	test('a half-written projects.json does not replace the current models', async () => {
		const service = await start();
		disk = '{ "projects": [';
		await service.reload();
		assert.deepStrictEqual(models(service.projects[0].agents), ['openAI/old-model']);
	});

	test('saving or adding an existing project keeps its name and owner', async () => {
		remoteProject = { id: 'p1', name: 'Remote name', ownerId: 'owner' };
		const service = await start();
		assert.strictEqual((await service.saveAgents('p1', [edited])).status, 'saved');
		await service.removeProject('p1');
		await service.addProject({ projectId: 'p1', name: 'p1', agents: [] });
		await service.pushToSupabase();
		assert.deepStrictEqual(remoteProject, { id: 'p1', name: 'Remote name', ownerId: 'owner' });
	});

	test('a project missing on the server is created before its models', async () => {
		remoteProject = undefined;
		const service = await start();
		assert.strictEqual((await service.saveAgents('p1', [edited])).status, 'saved');
		const created = remoteProject as { name: string; ownerId: string } | undefined;
		assert.deepStrictEqual([created?.name, created?.ownerId], ['P', 'u1']);
	});

	test('a rename is confirmed on the server, and a refused one is reported', async () => {
		const service = await start();
		assert.deepStrictEqual(await service.renameProject('p1', 'Renamed'), { status: 'saved', roles: [] });
		await service.fetchFromSupabase();
		assert.strictEqual(service.projects[0].name, 'Renamed');
		assert.strictEqual(remoteProject?.ownerId, 'owner');

		writeStatus = 403;
		assert.deepStrictEqual(await service.renameProject('p1', 'Again'), { status: 'error', reason: 'forbidden', roles: [], httpStatus: 403 });
		assert.strictEqual(service.projects[0].name, 'Renamed');
	});

	test('roles that exist only in Orchestra are not sent', async () => {
		disk = JSON.stringify({ activeProjectIds: ['p1'], projects: [{ projectId: 'p1', name: 'P', agents: [coder, { role: 'filesearch', provider: 'openAI', model: 'm' }] }] });
		const service = await start();
		assert.strictEqual((await service.pushToSupabase()).success, true);
		assert.deepStrictEqual(rows.map(r => r.roleId), ['coder']);
	});

	const reviewRow: Row = { id: 'p1-reviewer-openai', projectId: 'p1', roleId: 'reviewer', providerId: 'openai', priority: 1, config: JSON.stringify({ model: 'server-review' }) };
	const review: RoleAssignment = { role: 'review', provider: 'openAI', model: 'server-review' };
	const serverModels = () => Object.fromEntries(rows.map(r => [r.roleId, JSON.parse(r.config).model]));

	test('adding an existing project and saving changes only the edited role on the server', async () => {
		const local = defaultRoleAssignments.map(a => a.role === 'coder' ? edited : a);
		disk = JSON.stringify({ activeProjectIds: [''], projects: [{ projectId: '', name: 'P', agents: defaultRoleAssignments, draftAgents: local }] });
		rows.push(reviewRow);
		globals.isLoggedIn = false; // ログイン中は、ID 未設定のプロジェクトに自動で ID が振られる
		const service = await start();
		await service.addProject({ projectId: 'p1', name: 'P', agents: [], draftAgents: draftToCarryOver(defaultRoleAssignments, local) });
		await service.selectProject('p1');
		await service.removeProject('');
		globals.isLoggedIn = true;
		await service.fetchFromSupabase('p1');

		const [project] = service.projects;
		assert.deepStrictEqual(models(project.agents), ['openAI/old-model', 'openAI/server-review'], 'the server values are in use until the draft is saved');
		assert.deepStrictEqual(models(project.draftAgents), ['openAI/new-model', 'openAI/server-review']);
		assert.deepStrictEqual(await service.saveAgents('p1', project.draftAgents!), { status: 'saved', roles: ['coder'] });
		assert.deepStrictEqual(serverModels(), { coder: 'new-model', reviewer: 'server-review' });
	});

	test('saving some of the roles keeps the other roles and their drafts', async () => {
		disk = JSON.stringify({ activeProjectIds: ['p1'], projects: [{ projectId: 'p1', name: 'P', agents: [coder, review], draftAgents: [coder, { ...review, model: 'draft-review' }] }] });
		rows.push(reviewRow);
		const service = await start();
		assert.deepStrictEqual(await service.saveAgents('p1', [edited]), { status: 'saved', roles: ['coder'] });
		assert.deepStrictEqual(serverModels(), { coder: 'new-model', reviewer: 'server-review' });
		assert.deepStrictEqual(models(service.projects[0].agents), ['openAI/new-model', 'openAI/server-review']);
		assert.deepStrictEqual(models(service.projects[0].draftAgents), ['openAI/new-model', 'openAI/draft-review']);
	});

	test('a role removed from projects.json is not deleted on the server', async () => {
		disk = JSON.stringify({ activeProjectIds: ['p1'], projects: [{ projectId: 'p1', name: 'P', agents: [coder, review] }] });
		rows.push(reviewRow);
		const service = await start();
		disk = JSON.stringify({ activeProjectIds: ['p1'], projects: [{ projectId: 'p1', name: 'P', agents: [coder] }] });
		await service.reload();
		await service.fetchFromSupabase('p1');
		assert.deepStrictEqual(serverModels(), { coder: 'old-model', reviewer: 'server-review' });
		assert.deepStrictEqual(models(service.projects[0].agents), ['openAI/old-model', 'openAI/server-review']);
	});

	test('an empty model is filled in without changing the provider', async () => {
		globals.isLoggedIn = false;
		disk = JSON.stringify({ activeProjectIds: ['p1'], projects: [{ projectId: 'p1', name: 'P', agents: [{ role: 'coder', provider: 'gemini', model: '' }] }] });
		const [agent] = (await start()).projects[0].agents;
		assert.strictEqual(agent.provider, 'gemini');
		assert.notStrictEqual(agent.model, '');
	});

	test('a provider change is not confirmed while the previous row remains', async () => {
		const service = await start();
		refuse = method => method === 'DELETE' ? 403 : undefined;
		const result = await service.saveAgents('p1', [{ role: 'coder', provider: 'anthropic', model: 'new-model' }]);
		assert.strictEqual(result.status, 'error');
		await service.fetchFromSupabase();
		assert.deepStrictEqual(models(service.projects[0].agents), ['openAI/old-model']);
		assert.deepStrictEqual(models(service.projects[0].draftAgents), ['anthropic/new-model']);
	});

	test('changing the provider removes the previous row', async () => {
		const service = await start();
		await service.saveAgents('p1', [{ role: 'coder', provider: 'anthropic', model: 'new-model' }]);
		assert.deepStrictEqual(rows.map(r => r.providerId), ['anthropic']);
		await service.fetchFromSupabase();
		assert.deepStrictEqual(models(service.projects[0].agents), ['anthropic/new-model']);
	});

	test('duplicate rows are refused instead of dropping one of them', async () => {
		const service = await start();
		assert.deepStrictEqual(await service.saveAgents('p1', [coder, edited]), { status: 'error', reason: 'duplicate', roles: ['coder'] });
		assert.deepStrictEqual(models(service.projects[0].agents), ['openAI/old-model']);
	});

	test('signed out, the model is saved locally and marked as not synced', async () => {
		globals.isLoggedIn = false;
		const service = await start();
		assert.deepStrictEqual(await service.saveAgents('p1', [edited]), { status: 'localOnly', roles: ['coder'] });
		const restarted = await start();
		assert.deepStrictEqual(models(restarted.projects[0].agents), ['openAI/new-model']);
		assert.deepStrictEqual(restarted.projects[0].unsyncedRoles, ['coder']);
	});

	test('a failed file write restores the previous model', async () => {
		globals.isLoggedIn = false;
		const service = await start();
		diskFails = true;
		assert.deepStrictEqual(await service.saveAgents('p1', [edited]), { status: 'error', reason: 'disk', roles: ['coder'] });
		assert.deepStrictEqual(models(service.projects[0].agents), ['openAI/old-model']);
		assert.deepStrictEqual(models(globals.roleAssignments), ['openAI/old-model']);
	});

	test('the selected project is the one that runs', async () => {
		disk = JSON.stringify({ activeProjectIds: ['p1', 'p2'], projects: [{ projectId: 'p1', name: 'P', agents: [coder] }, { projectId: 'p2', name: 'Q', agents: [edited] }] });
		const service = await start();
		assert.strictEqual(globals.divisionProjectId, 'p1');
		await service.selectProject('p2');
		assert.strictEqual(globals.divisionProjectId, 'p2');
		assert.deepStrictEqual(models(globals.roleAssignments), ['openAI/new-model', 'openAI/old-model']);
		assert.deepStrictEqual(service.activeProjectIds, ['p2', 'p1']);
	});
});
