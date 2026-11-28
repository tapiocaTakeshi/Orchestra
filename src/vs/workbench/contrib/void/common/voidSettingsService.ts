/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { deepClone } from '../../../../base/common/objects.js';
import { IEncryptionService } from '../../../../platform/encryption/common/encryptionService.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IMetricsService } from './metricsService.js';
import { defaultProviderSettings, getModelCapabilities, ModelOverrides } from './modelCapabilities.js';
import { VOID_SETTINGS_BACKUP_STORAGE_KEY, VOID_SETTINGS_STORAGE_KEY } from './storageKeys.js';
import { readSettingsWithFallback } from './settingsBackup.js';
import { defaultSettingsOfProvider, FeatureName, ProviderName, ModelSelectionOfFeature, SettingsOfProvider, SettingName, providerNames, ModelSelection, modelSelectionsEqual, featureNames, VoidStatefulModelInfo, GlobalSettings, GlobalSettingName, defaultGlobalSettings, ModelSelectionOptions, OptionsOfModelSelection, ChatMode, OverridesOfModel, defaultOverridesOfModel, MCPUserStateOfName as MCPUserStateOfName, MCPUserState, SkillUserStateOfName, SkillUserState } from './voidSettingsTypes.js';


// name is the name in the dropdown
export type ModelOption = { name: string, selection: ModelSelection }



type SetSettingOfProviderFn = <S extends SettingName>(
	providerName: ProviderName,
	settingName: S,
	newVal: SettingsOfProvider[ProviderName][S extends keyof SettingsOfProvider[ProviderName] ? S : never],
) => Promise<void>;

type SetModelSelectionOfFeatureFn = <K extends FeatureName>(
	featureName: K,
	newVal: ModelSelectionOfFeature[K],
) => Promise<void>;

type SetGlobalSettingFn = <T extends GlobalSettingName>(settingName: T, newVal: GlobalSettings[T]) => void;

type SetOptionsOfModelSelection = (featureName: FeatureName, providerName: ProviderName, modelName: string, newVal: Partial<ModelSelectionOptions>) => void


export type VoidSettingsState = {
	readonly settingsOfProvider: SettingsOfProvider; // optionsOfProvider
	readonly modelSelectionOfFeature: ModelSelectionOfFeature; // stateOfFeature
	readonly optionsOfModelSelection: OptionsOfModelSelection;
	readonly overridesOfModel: OverridesOfModel;
	readonly globalSettings: GlobalSettings;
	readonly mcpUserStateOfName: MCPUserStateOfName; // user-controlled state of MCP servers
	readonly skillUserStateOfName: SkillUserStateOfName; // user-controlled state of Skills

	readonly _modelOptions: ModelOption[] // computed based on the two above items
}

// type RealVoidSettings = Exclude<keyof VoidSettingsState, '_modelOptions'>
// type EventProp<T extends RealVoidSettings = RealVoidSettings> = T extends 'globalSettings' ? [T, keyof VoidSettingsState[T]] : T | 'all'


export interface IVoidSettingsService {
	readonly _serviceBrand: undefined;
	readonly state: VoidSettingsState; // in order to play nicely with react, you should immutably change state
	readonly waitForInitState: Promise<void>;

	onDidChangeState: Event<void>;

	setSettingOfProvider: SetSettingOfProviderFn;
	setModelSelectionOfFeature: SetModelSelectionOfFeatureFn;
	setOptionsOfModelSelection: SetOptionsOfModelSelection;
	setGlobalSetting: SetGlobalSettingFn;
	setGlobalSettings(settings: Partial<GlobalSettings>): Promise<void>;
	// setMCPServerStates: (newStates: MCPServerStates) => Promise<void>;

	// setting to undefined CLEARS it, unlike others:
	setOverridesOfModel(providerName: ProviderName, modelName: string, overrides: Partial<ModelOverrides> | undefined): Promise<void>;

	dangerousSetState(newState: VoidSettingsState): Promise<void>;
	resetState(): Promise<void>;

	setAutodetectedModels(providerName: ProviderName, modelNames: string[], logging: object): void;
	toggleModelHidden(providerName: ProviderName, modelName: string): void;
	addModel(providerName: ProviderName, modelName: string): void;
	deleteModel(providerName: ProviderName, modelName: string): boolean;

	addMCPUserStateOfNames(userStateOfName: MCPUserStateOfName): Promise<void>;
	removeMCPUserStateOfNames(serverNames: string[]): Promise<void>;
	setMCPServerState(serverName: string, state: MCPUserState): Promise<void>;

	addSkillUserStateOfNames(userStateOfName: SkillUserStateOfName): Promise<void>;
	removeSkillUserStateOfNames(skillNames: string[]): Promise<void>;
	setSkillState(skillName: string, state: SkillUserState): Promise<void>;
}




const _modelsWithSwappedInNewModels = (options: { existingModels: VoidStatefulModelInfo[], models: string[], type: 'autodetected' | 'default' }) => {
	const { existingModels, models, type } = options

	const existingModelsMap: Record<string, VoidStatefulModelInfo> = {}
	for (const existingModel of existingModels) {
		existingModelsMap[existingModel.modelName] = existingModel
	}

	const newDefaultModels = models.map((modelName) => ({ modelName, type, isHidden: !!existingModelsMap[modelName]?.isHidden, }))

	const merged = [
		...newDefaultModels, // swap out all the models of this type for the new models of this type
		...existingModels.filter(m => {
			const keep = m.type !== type
			return keep
		})
	]

	// Deduplicate by modelName to prevent duplicate React keys / duplicate _modelOptions entries.
	// 例: 既存に同名の autodetected と新規 default が混在するケースを排除する。
	const seen = new Set<string>()
	const deduped: VoidStatefulModelInfo[] = []
	for (const m of merged) {
		if (seen.has(m.modelName)) continue
		seen.add(m.modelName)
		deduped.push(m)
	}
	return deduped
}


const isJevModel = (model: ModelSelection) => {
	if (model.providerName !== 'divisionAPI') return false
	const modelId = model.modelName.split('/').pop()?.toLowerCase()
	return modelId === 'jev'
}

export const modelFilterOfFeatureName: {
	[featureName in FeatureName]: {
		filter: (
			o: ModelSelection,
			opts: { chatMode: ChatMode, overridesOfModel: OverridesOfModel }
		) => boolean;
		emptyMessage: null | { message: string, priority: 'always' | 'fallback' }
	} } = {
	'Autocomplete': { filter: (o, opts) => !isJevModel(o) && getModelCapabilities(o.providerName, o.modelName, opts.overridesOfModel).supportsFIM, emptyMessage: { message: 'No models support FIM', priority: 'always' } },
	// JEV is the leader AI model. Chat is the leader AI selection; keep it out of every other role.
	'Chat': { filter: o => true, emptyMessage: null, },
	'Ctrl+K': { filter: o => !isJevModel(o), emptyMessage: null, },
	'Apply': { filter: o => !isJevModel(o), emptyMessage: null, },
	'SCM': { filter: o => !isJevModel(o), emptyMessage: null, },
	'ErrorFix': { filter: o => !isJevModel(o), emptyMessage: null, },
}


const _stateWithMergedDefaultModels = (state: VoidSettingsState): VoidSettingsState => {
	let newSettingsOfProvider = state.settingsOfProvider

	// recompute default models
	for (const providerName of providerNames) {
		const defaultModels = defaultSettingsOfProvider[providerName]?.models ?? []
		const currentModels = newSettingsOfProvider[providerName]?.models ?? []
		const defaultModelNames = defaultModels.map(m => m.modelName)
		let newModels = _modelsWithSwappedInNewModels({ existingModels: currentModels, models: defaultModelNames, type: 'default' })

		// Division API models are always visible (auth-based, no API key needed)
		if (providerName === 'divisionAPI') {
			newModels = newModels.map(m => ({ ...m, isHidden: false }))
		}

		newSettingsOfProvider = {
			...newSettingsOfProvider,
			[providerName]: {
				...newSettingsOfProvider[providerName],
				models: newModels,
			},
		}
	}
	return {
		...state,
		settingsOfProvider: newSettingsOfProvider,
	}
}

const _validatedModelState = (state: Omit<VoidSettingsState, '_modelOptions'>): VoidSettingsState => {

	let newSettingsOfProvider = state.settingsOfProvider

	// recompute _didFillInProviderSettings
	for (const providerName of providerNames) {
		const settingsAtProvider = newSettingsOfProvider[providerName]

		const didFillInProviderSettings = Object.keys(defaultProviderSettings[providerName]).every(key => !!settingsAtProvider[key as keyof typeof settingsAtProvider])

		if (didFillInProviderSettings === settingsAtProvider._didFillInProviderSettings) continue

		newSettingsOfProvider = {
			...newSettingsOfProvider,
			[providerName]: {
				...settingsAtProvider,
				_didFillInProviderSettings: didFillInProviderSettings,
			},
		}
	}

	// update model options
	let newModelOptions: ModelOption[] = []
	const seenModelKeys = new Set<string>()
	for (const providerName of providerNames) {
		const providerTitle = providerName // displayInfoOfProviderName(providerName).title.toLowerCase() // looks better lowercase, best practice to not use raw providerName
		if (!newSettingsOfProvider[providerName]._didFillInProviderSettings) continue // if disabled, don't display model options
		for (const { modelName, isHidden } of newSettingsOfProvider[providerName].models) {
			if (isHidden) continue
			// 同一 (providerName, modelName) は重複排除（React key 衝突対策）
			const key = `${providerName}::${modelName}`
			if (seenModelKeys.has(key)) continue
			seenModelKeys.add(key)
			newModelOptions.push({ name: `${modelName} (${providerTitle})`, selection: { providerName, modelName } })
		}
	}

	// now that model options are updated, make sure the selection is valid
	// if the user-selected model is no longer in the list, update the selection for each feature that needs it to something relevant (the 0th model available, or null)
	let newModelSelectionOfFeature = state.modelSelectionOfFeature
	for (const featureName of featureNames) {

		const { filter } = modelFilterOfFeatureName[featureName]
		const filterOpts = { chatMode: state.globalSettings.chatMode, overridesOfModel: state.overridesOfModel }
		const modelOptionsForThisFeature = newModelOptions.filter((o) => filter(o.selection, filterOpts))

		const modelSelectionAtFeature = newModelSelectionOfFeature[featureName]
		const selnIdx = modelSelectionAtFeature === null ? -1 : modelOptionsForThisFeature.findIndex(m => modelSelectionsEqual(m.selection, modelSelectionAtFeature))

		if (selnIdx !== -1) continue // no longer in list, so update to 1st in list or null

		newModelSelectionOfFeature = {
			...newModelSelectionOfFeature,
			[featureName]: modelOptionsForThisFeature.length === 0 ? null : modelOptionsForThisFeature[0].selection
		}
	}


	const newState = {
		...state,
		settingsOfProvider: newSettingsOfProvider,
		modelSelectionOfFeature: newModelSelectionOfFeature,
		overridesOfModel: state.overridesOfModel,
		_modelOptions: newModelOptions,
	} satisfies VoidSettingsState

	return newState
}





const defaultState = () => {
	const d: VoidSettingsState = {
		settingsOfProvider: deepClone(defaultSettingsOfProvider),
		modelSelectionOfFeature: {
			'Chat': { providerName: 'divisionAPI', modelName: 'division-orchestrator' },
			'Ctrl+K': { providerName: 'divisionAPI', modelName: 'division-orchestrator' },
			'Autocomplete': null,
			'Apply': { providerName: 'divisionAPI', modelName: 'division-orchestrator' },
			'SCM': { providerName: 'divisionAPI', modelName: 'division-orchestrator' },
			'ErrorFix': { providerName: 'divisionAPI', modelName: 'division-orchestrator' },
		},
		globalSettings: deepClone(defaultGlobalSettings),
		optionsOfModelSelection: { 'Chat': {}, 'Ctrl+K': {}, 'Autocomplete': {}, 'Apply': {}, 'SCM': {}, 'ErrorFix': {} },
		overridesOfModel: deepClone(defaultOverridesOfModel),
		_modelOptions: [], // computed later
		mcpUserStateOfName: {},
		skillUserStateOfName: {},
	}
	return d
}


export const IVoidSettingsService = createDecorator<IVoidSettingsService>('VoidSettingsService');
class VoidSettingsService extends Disposable implements IVoidSettingsService {
	_serviceBrand: undefined;

	private readonly _onDidChangeState = new Emitter<void>();
	readonly onDidChangeState: Event<void> = this._onDidChangeState.event; // this is primarily for use in react, so react can listen + update on state changes

	state: VoidSettingsState;

	private readonly _resolver: () => void
	waitForInitState: Promise<void> // await this if you need a valid state initially

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IEncryptionService private readonly _encryptionService: IEncryptionService,
		@IMetricsService private readonly _metricsService: IMetricsService,
		// could have used this, but it's clearer the way it is (+ slightly different eg StorageTarget.USER)
		// @ISecretStorageService private readonly _secretStorageService: ISecretStorageService,
	) {
		super()

		// at the start, we haven't read the partial config yet, but we need to set state to something
		this.state = defaultState()
		let resolver: () => void = () => { }
		this.waitForInitState = new Promise((res, rej) => resolver = res)
		this._resolver = resolver

		this.readAndInitializeState()
	}




	dangerousSetState = async (newState: VoidSettingsState) => {
		this.state = _validatedModelState(newState)
		await this._storeState()
		this._onDidChangeState.fire()
		this._onUpdate_syncApplyToChat()
		this._onUpdate_syncSCMToChat()
		this._onUpdate_syncErrorFixToChat()
	}
	async resetState() {
		await this.dangerousSetState(defaultState())
	}




	async readAndInitializeState() {
		let readS: VoidSettingsState
		// 控えから読んだとき (今使える鍵で暗号化し直す) と、控えがまだ無いとき (控えを作る) は保存し直す
		let needsStore = false
		try {
			const read = await this._readState();
			readS = read.state
			needsStore = read.needsStore
			// 1.0.3 addition, remove when enough users have had this code run
			if (readS.globalSettings.includeToolLintErrors === undefined) readS.globalSettings.includeToolLintErrors = true

			// autoapprove is now an obj not a boolean (1.2.5)
			if (typeof readS.globalSettings.autoApprove === 'boolean') readS.globalSettings.autoApprove = {}

			// ターミナルコマンドは承認待ちにせず、生成された瞬間に自動実行する。
			// ユーザーが明示的にオフにしていた場合はその選択を尊重する。
			if (readS.globalSettings.autoApprove.terminal === undefined) readS.globalSettings.autoApprove.terminal = true

			// 1.3.5 add source control feature
			if (readS.modelSelectionOfFeature && !readS.modelSelectionOfFeature['SCM']) {
				readS.modelSelectionOfFeature['SCM'] = deepClone(readS.modelSelectionOfFeature['Chat'])
				readS.optionsOfModelSelection['SCM'] = deepClone(readS.optionsOfModelSelection['Chat'])
			}

			// add error fix feature
			if (readS.modelSelectionOfFeature && !readS.modelSelectionOfFeature['ErrorFix']) {
				readS.modelSelectionOfFeature['ErrorFix'] = deepClone(readS.modelSelectionOfFeature['Chat'])
				readS.optionsOfModelSelection['ErrorFix'] = deepClone(readS.optionsOfModelSelection['Chat'])
			}
			if (readS.globalSettings.syncErrorFixToChat === undefined) {
				readS.globalSettings.syncErrorFixToChat = defaultGlobalSettings.syncErrorFixToChat
			}
			// add disableSystemMessage feature
			if (readS.globalSettings.disableSystemMessage === undefined) readS.globalSettings.disableSystemMessage = false;

			// add autoAcceptLLMChanges feature
			if (readS.globalSettings.autoAcceptLLMChanges === undefined) readS.globalSettings.autoAcceptLLMChanges = false;

			const legacyMaxReviewIterations = (readS.globalSettings as any).maxReviewIterations;
			if (readS.globalSettings.maxBriefGateIterations === undefined) {
				readS.globalSettings.maxBriefGateIterations = typeof legacyMaxReviewIterations === 'number' ? legacyMaxReviewIterations : defaultGlobalSettings.maxBriefGateIterations;
			}
			if (readS.globalSettings.maxReviewerIterations === undefined) {
				readS.globalSettings.maxReviewerIterations = typeof legacyMaxReviewIterations === 'number' ? legacyMaxReviewIterations : defaultGlobalSettings.maxReviewerIterations;
			}

			// add divisionGoalLoopMode (目標ループを自動で回すか、ラウンドごとに確認するか)
			if (readS.globalSettings.divisionGoalLoopMode === undefined) {
				readS.globalSettings.divisionGoalLoopMode = defaultGlobalSettings.divisionGoalLoopMode;
			}
			// add divisionFlowApprovalMode feature
			if (readS.globalSettings.divisionFlowApprovalMode === undefined) {
				readS.globalSettings.divisionFlowApprovalMode = defaultGlobalSettings.divisionFlowApprovalMode;
			}
			// 承認モードは既定オンになった: 以前の既定 (オフ) のまま保存されていた値を一度だけオンにする
			if (!readS.globalSettings.divisionFlowApprovalModeDefaultOn) {
				readS.globalSettings.divisionFlowApprovalMode = true;
				readS.globalSettings.divisionFlowApprovalModeDefaultOn = true;
			}
			// add divisionFlowApprovalCoderWriterOnly (承認で止めるのを coder / writer だけにする)
			if (readS.globalSettings.divisionFlowApprovalCoderWriterOnly === undefined) {
				readS.globalSettings.divisionFlowApprovalCoderWriterOnly = defaultGlobalSettings.divisionFlowApprovalCoderWriterOnly;
			}

			// add divisionProviders (Division API から取得するプロバイダ一覧。次の取得までは空)
			if (!Array.isArray(readS.globalSettings.divisionProviders)) {
				readS.globalSettings.divisionProviders = [];
			}

			// add uiLanguage setting (English/Japanese toggle for Orchestra's own UI)
			if (readS.globalSettings.uiLanguage === undefined) {
				readS.globalSettings.uiLanguage = defaultGlobalSettings.uiLanguage;
			}

			// add Obsidian integration settings. Same per-field merge pattern as other integrations, so a
			// settings file written by an older build keeps its vault path and folder toggles.
			readS.globalSettings.obsidian = {
				...deepClone(defaultGlobalSettings.obsidian),
				...(readS.globalSettings.obsidian ?? {}),
				folderStateOfName: { ...(readS.globalSettings.obsidian?.folderStateOfName ?? {}) },
			};

			// add built-in Kanban settings. Same per-field merge as above so a settings file
			// written before a knob existed still gets that knob's default.
			readS.globalSettings.kanban = {
				...deepClone(defaultGlobalSettings.kanban),
				...(readS.globalSettings.kanban ?? {}),
			};

			// Cleanup legacy auth state
			if ((readS.globalSettings as any).auth0Token !== undefined) delete (readS.globalSettings as any).auth0Token;
			if ((readS.globalSettings as any).auth0User !== undefined) delete (readS.globalSettings as any).auth0User;
			if ((readS.globalSettings as any).clerkUser !== undefined) delete (readS.globalSettings as any).clerkUser;
			if ((readS.globalSettings as any).clerkSessionId !== undefined) delete (readS.globalSettings as any).clerkSessionId;

			// Supabase 認証フィールドのデフォルト補完（v1.4 以降で追加）
			if (readS.globalSettings.divisionUserId === undefined) readS.globalSettings.divisionUserId = '';
			if (readS.globalSettings.divisionUserEmail === undefined) readS.globalSettings.divisionUserEmail = '';
			if (readS.globalSettings.divisionAccessToken === undefined) readS.globalSettings.divisionAccessToken = '';
			if (readS.globalSettings.divisionRefreshToken === undefined) readS.globalSettings.divisionRefreshToken = '';
			if (readS.globalSettings.divisionUserApiKey === undefined) readS.globalSettings.divisionUserApiKey = '';
		}
		catch (e) {
			readS = defaultState()
		}

		// the stored data structure might be outdated, so we need to update it here
		try {
			readS = {
				...defaultState(),
				...readS,
				// no idea why this was here, seems like a bug
				// ...defaultSettingsOfProvider,
				// ...readS.settingsOfProvider,
			}

			for (const providerName of providerNames) {
				readS.settingsOfProvider[providerName] = {
					...defaultSettingsOfProvider[providerName],
					...readS.settingsOfProvider[providerName],
				} as any

				// conversion from 1.0.3 to 1.2.5 (can remove this when enough people update)
				for (const m of readS.settingsOfProvider[providerName].models) {
					if (!m.type) {
						const old = (m as { isAutodetected?: boolean; isDefault?: boolean })
						if (old.isAutodetected)
							m.type = 'autodetected'
						else if (old.isDefault)
							m.type = 'default'
						else m.type = 'custom'
					}
				}

				// remove when enough people have had it run (default is now {})
				if (providerName === 'openAICompatible' && !readS.settingsOfProvider[providerName].headersJSON) {
					readS.settingsOfProvider[providerName].headersJSON = '{}'
				}
			}
		}

		catch (e) {
			readS = defaultState()
		}

		this.state = readS
		this.state = _stateWithMergedDefaultModels(this.state)
		this.state = _validatedModelState(this.state);

		if (needsStore) {
			await this._storeState()
		}


		this._resolver();
		this._onDidChangeState.fire();

	}


	private async _readState(): Promise<{ state: VoidSettingsState, needsStore: boolean }> {
		// 復号できない (アップデートで macOS のキーチェーン鍵が読めなくなった等) ときは控えから読む
		const backup = this._storageService.get(VOID_SETTINGS_BACKUP_STORAGE_KEY, StorageScope.APPLICATION)
		const read = await readSettingsWithFallback<VoidSettingsState>(
			this._storageService.get(VOID_SETTINGS_STORAGE_KEY, StorageScope.APPLICATION),
			backup,
			value => this._encryptionService.decrypt(value),
		)
		if (read.kind === 'none')
			return { state: defaultState(), needsStore: false }
		return { state: read.state, needsStore: read.kind === 'backup' || !backup }
	}


	private async _storeState() {
		const state = this.state

		const stateStr = JSON.stringify(state)

		// 控えは暗号鍵に依存させない (アップデート後に復号できなくても設定を保つため)。
		// MACHINE なので設定同期でアップロードされない。
		this._storageService.store(VOID_SETTINGS_BACKUP_STORAGE_KEY, stateStr, StorageScope.APPLICATION, StorageTarget.MACHINE);

		let encryptedState: string
		try {
			encryptedState = await this._encryptionService.encrypt(stateStr)
		} catch (e) {
			// 暗号化できなくても (キーチェーンにアクセスできない等) ログインや設定変更は止めない。
			// 設定は上の控えに残っている。
			console.error('[VoidSettingsService] Could not encrypt settings:', e)
			return
		}
		this._storageService.store(VOID_SETTINGS_STORAGE_KEY, encryptedState, StorageScope.APPLICATION, StorageTarget.USER);
	}

	setSettingOfProvider: SetSettingOfProviderFn = async (providerName, settingName, newVal) => {

		const newModelSelectionOfFeature = this.state.modelSelectionOfFeature

		const newOptionsOfModelSelection = this.state.optionsOfModelSelection

		const newSettingsOfProvider: SettingsOfProvider = {
			...this.state.settingsOfProvider,
			[providerName]: {
				...this.state.settingsOfProvider[providerName],
				[settingName]: newVal,
			}
		}

		const newGlobalSettings = this.state.globalSettings
		const newOverridesOfModel = this.state.overridesOfModel
		const newMCPUserStateOfName = this.state.mcpUserStateOfName
		const newSkillUserStateOfName = this.state.skillUserStateOfName

		const newState = {
			modelSelectionOfFeature: newModelSelectionOfFeature,
			optionsOfModelSelection: newOptionsOfModelSelection,
			settingsOfProvider: newSettingsOfProvider,
			globalSettings: newGlobalSettings,
			overridesOfModel: newOverridesOfModel,
			mcpUserStateOfName: newMCPUserStateOfName,
			skillUserStateOfName: newSkillUserStateOfName,
		}

		this.state = _validatedModelState(newState)

		await this._storeState()
		this._onDidChangeState.fire()

	}


	private _onUpdate_syncApplyToChat() {
		// if sync is turned on, sync (call this whenever Chat model or !!sync changes)
		this.setModelSelectionOfFeature('Apply', deepClone(this.state.modelSelectionOfFeature['Chat']))
	}

	private _onUpdate_syncSCMToChat() {
		this.setModelSelectionOfFeature('SCM', deepClone(this.state.modelSelectionOfFeature['Chat']))
	}

	private _onUpdate_syncErrorFixToChat() {
		this.setModelSelectionOfFeature('ErrorFix', deepClone(this.state.modelSelectionOfFeature['Chat']))
	}

	setGlobalSetting: SetGlobalSettingFn = async (settingName, newVal) => {
		await this.setGlobalSettings({ [settingName]: newVal });
	}

	async setGlobalSettings(settings: Partial<GlobalSettings>): Promise<void> {
		const newState: VoidSettingsState = {
			...this.state,
			globalSettings: {
				...this.state.globalSettings,
				...settings
			}
		}
		this.state = _validatedModelState(newState)
		await this._storeState()
		this._onDidChangeState.fire()

		// hooks
		if (this.state.globalSettings.syncApplyToChat) this._onUpdate_syncApplyToChat()
		if (this.state.globalSettings.syncSCMToChat) this._onUpdate_syncSCMToChat()
		if (this.state.globalSettings.syncErrorFixToChat) this._onUpdate_syncErrorFixToChat()

	}


	setModelSelectionOfFeature: SetModelSelectionOfFeatureFn = async (featureName, newVal) => {
		const newState: VoidSettingsState = {
			...this.state,
			modelSelectionOfFeature: {
				...this.state.modelSelectionOfFeature,
				[featureName]: newVal
			}
		}

		this.state = _validatedModelState(newState)

		await this._storeState()
		this._onDidChangeState.fire()

		// hooks
		if (featureName === 'Chat') {
			// When Chat model changes, update synced features
			this._onUpdate_syncApplyToChat()
			this._onUpdate_syncSCMToChat()
			this._onUpdate_syncErrorFixToChat()
		}
	}


	setOptionsOfModelSelection = async (featureName: FeatureName, providerName: ProviderName, modelName: string, newVal: Partial<ModelSelectionOptions>) => {
		const newState: VoidSettingsState = {
			...this.state,
			optionsOfModelSelection: {
				...this.state.optionsOfModelSelection,
				[featureName]: {
					...this.state.optionsOfModelSelection[featureName],
					[providerName]: {
						...this.state.optionsOfModelSelection[featureName][providerName],
						[modelName]: {
							...this.state.optionsOfModelSelection[featureName][providerName]?.[modelName],
							...newVal
						}
					}
				}
			}
		}
		this.state = _validatedModelState(newState)

		await this._storeState()
		this._onDidChangeState.fire()
	}

	setOverridesOfModel = async (providerName: ProviderName, modelName: string, overrides: Partial<ModelOverrides> | undefined) => {
		const newState: VoidSettingsState = {
			...this.state,
			overridesOfModel: {
				...this.state.overridesOfModel,
				[providerName]: {
					...this.state.overridesOfModel[providerName],
					[modelName]: overrides === undefined ? undefined : {
						...this.state.overridesOfModel[providerName][modelName],
						...overrides
					},
				}
			}
		};

		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();

		this._metricsService.capture('Update Model Overrides', { providerName, modelName, overrides });
	}




	setAutodetectedModels(providerName: ProviderName, autodetectedModelNames: string[], logging: object) {

		const { models } = this.state.settingsOfProvider[providerName]
		const oldModelNames = models.map(m => m.modelName)

		const newModels = _modelsWithSwappedInNewModels({ existingModels: models, models: autodetectedModelNames, type: 'autodetected' })
		this.setSettingOfProvider(providerName, 'models', newModels)

		// if the models changed, log it
		const new_names = newModels.map(m => m.modelName)
		if (!(oldModelNames.length === new_names.length
			&& oldModelNames.every((_, i) => oldModelNames[i] === new_names[i]))
		) {
			this._metricsService.capture('Autodetect Models', { providerName, newModels: newModels, ...logging })
		}
	}
	toggleModelHidden(providerName: ProviderName, modelName: string) {


		const { models } = this.state.settingsOfProvider[providerName]
		const modelIdx = models.findIndex(m => m.modelName === modelName)
		if (modelIdx === -1) return
		const newIsHidden = !models[modelIdx].isHidden
		const newModels: VoidStatefulModelInfo[] = [
			...models.slice(0, modelIdx),
			{ ...models[modelIdx], isHidden: newIsHidden },
			...models.slice(modelIdx + 1, Infinity)
		]
		this.setSettingOfProvider(providerName, 'models', newModels)

		this._metricsService.capture('Toggle Model Hidden', { providerName, modelName, newIsHidden })

	}
	addModel(providerName: ProviderName, modelName: string) {
		const { models } = this.state.settingsOfProvider[providerName]
		const existingIdx = models.findIndex(m => m.modelName === modelName)
		if (existingIdx !== -1) return // if exists, do nothing
		const newModels = [
			...models,
			{ modelName, type: 'custom', isHidden: false } as const
		]
		this.setSettingOfProvider(providerName, 'models', newModels)

		this._metricsService.capture('Add Model', { providerName, modelName })

	}
	deleteModel(providerName: ProviderName, modelName: string): boolean {
		const { models } = this.state.settingsOfProvider[providerName]
		const delIdx = models.findIndex(m => m.modelName === modelName)
		if (delIdx === -1) return false
		const newModels = [
			...models.slice(0, delIdx), // delete the idx
			...models.slice(delIdx + 1, Infinity)
		]
		this.setSettingOfProvider(providerName, 'models', newModels)

		this._metricsService.capture('Delete Model', { providerName, modelName })

		return true
	}

	// MCP Server State
	private _setMCPUserStateOfName = async (newStates: MCPUserStateOfName) => {
		const newState: VoidSettingsState = {
			...this.state,
			mcpUserStateOfName: {
				...this.state.mcpUserStateOfName,
				...newStates
			}
		};
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
		this._metricsService.capture('Set MCP Server States', { newStates });
	}

	addMCPUserStateOfNames = async (newMCPStates: MCPUserStateOfName) => {
		const { mcpUserStateOfName: mcpServerStates } = this.state
		const newMCPServerStates = {
			...mcpServerStates,
			...newMCPStates,
		}
		await this._setMCPUserStateOfName(newMCPServerStates)
		this._metricsService.capture('Add MCP Servers', { servers: Object.keys(newMCPStates).join(', ') });
	}

	removeMCPUserStateOfNames = async (serverNames: string[]) => {
		const { mcpUserStateOfName: mcpServerStates } = this.state
		const newMCPServerStates = {
			...mcpServerStates,
		}
		serverNames.forEach(serverName => {
			if (serverName in newMCPServerStates) {
				delete newMCPServerStates[serverName]
			}
		})
		await this._setMCPUserStateOfName(newMCPServerStates)
		this._metricsService.capture('Remove MCP Servers', { servers: serverNames.join(', ') });
	}

	setMCPServerState = async (serverName: string, state: MCPUserState) => {
		const { mcpUserStateOfName } = this.state
		const newMCPServerStates = {
			...mcpUserStateOfName,
			[serverName]: state,
		}
		await this._setMCPUserStateOfName(newMCPServerStates)
		this._metricsService.capture('Update MCP Server State', { serverName, state });
	}

	// Skill State
	private _setSkillUserStateOfName = async (newStates: SkillUserStateOfName) => {
		const newState: VoidSettingsState = {
			...this.state,
			skillUserStateOfName: {
				...this.state.skillUserStateOfName,
				...newStates
			}
		};
		this.state = _validatedModelState(newState);
		await this._storeState();
		this._onDidChangeState.fire();
		this._metricsService.capture('Set Skill States', { newStates });
	}

	addSkillUserStateOfNames = async (newSkillStates: SkillUserStateOfName) => {
		const { skillUserStateOfName } = this.state
		const newSkillUserStateOfName = {
			...skillUserStateOfName,
			...newSkillStates,
		}
		await this._setSkillUserStateOfName(newSkillUserStateOfName)
		this._metricsService.capture('Add Skills', { skills: Object.keys(newSkillStates).join(', ') });
	}

	removeSkillUserStateOfNames = async (skillNames: string[]) => {
		const { skillUserStateOfName } = this.state
		const newSkillUserStateOfName = {
			...skillUserStateOfName,
		}
		skillNames.forEach(skillName => {
			if (skillName in newSkillUserStateOfName) {
				delete newSkillUserStateOfName[skillName]
			}
		})
		await this._setSkillUserStateOfName(newSkillUserStateOfName)
		this._metricsService.capture('Remove Skills', { skills: skillNames.join(', ') });
	}

	setSkillState = async (skillName: string, state: SkillUserState) => {
		const { skillUserStateOfName } = this.state
		const newSkillUserStateOfName = {
			...skillUserStateOfName,
			[skillName]: state,
		}
		await this._setSkillUserStateOfName(newSkillUserStateOfName)
		this._metricsService.capture('Update Skill State', { skillName, state });
	}

}


registerSingleton(IVoidSettingsService, VoidSettingsService, InstantiationType.Eager);
