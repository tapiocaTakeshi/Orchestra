/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { useState, useEffect, useCallback } from 'react'
import { RefreshableProviderName } from '../../../../../../../workbench/contrib/void/common/voidSettingsTypes.js'
import { DisposableStore, IDisposable } from '../../../../../../../base/common/lifecycle.js'
import { VoidSettingsState } from '../../../../../../../workbench/contrib/void/common/voidSettingsService.js'
import { ColorScheme } from '../../../../../../../platform/theme/common/theme.js'
import { RefreshModelStateOfProvider } from '../../../../../../../workbench/contrib/void/common/refreshModelService.js'

import { ServicesAccessor } from '../../../../../../../editor/browser/editorExtensions.js';
import { IExplorerService } from '../../../../../../../workbench/contrib/files/browser/files.js'
import { IModelService } from '../../../../../../../editor/common/services/model.js';
import { IClipboardService } from '../../../../../../../platform/clipboard/common/clipboardService.js';
import { IContextViewService, IContextMenuService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { IFileService } from '../../../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { IThemeService } from '../../../../../../../platform/theme/common/themeService.js';
import { IProductService } from '../../../../../../../platform/product/common/productService.js';
import { ILLMMessageService } from '../../../../common/sendLLMMessageService.js';
import { IRefreshModelService } from '../../../../../../../workbench/contrib/void/common/refreshModelService.js';
import { IVoidSettingsService } from '../../../../../../../workbench/contrib/void/common/voidSettingsService.js';
import { IExtensionTransferService } from '../../../../../../../workbench/contrib/void/browser/extensionTransferService.js'


import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js'
import { ICodeEditorService } from '../../../../../../../editor/browser/services/codeEditorService.js'
import { ICommandService } from '../../../../../../../platform/commands/common/commands.js'
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js'
import { INotificationService } from '../../../../../../../platform/notification/common/notification.js'
import { IAccessibilityService } from '../../../../../../../platform/accessibility/common/accessibility.js'
import { ILanguageConfigurationService } from '../../../../../../../editor/common/languages/languageConfigurationRegistry.js'
import { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js'
import { ILanguageDetectionService } from '../../../../../../services/languageDetection/common/languageDetectionWorkerService.js'
import { IKeybindingService } from '../../../../../../../platform/keybinding/common/keybinding.js'
import { IEnvironmentService } from '../../../../../../../platform/environment/common/environment.js'
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js'
import type { AgentEnv } from '../../../orchestraUiModeTypes.js'
import { IAgentWorkspaceService } from '../../../agentWorkspaceServiceInterface.js'
import type { AgentWorkspaceState } from '../../../agentWorkspaceServiceInterface.js'
import { IPathService } from '../../../../../../../workbench/services/path/common/pathService.js'
import { IMetricsService } from '../../../../../../../workbench/contrib/void/common/metricsService.js'
import { URI } from '../../../../../../../base/common/uri.js'
import { IChatThreadService } from '../../../chatThreadServiceInterface.js'
import type { ThreadsState, ThreadStreamState } from '../../../chatThreadService.js'
import { ITerminalToolService } from '../../../terminalToolService.js'
import { ILanguageService } from '../../../../../../../editor/common/languages/language.js'
import { IVoidModelService } from '../../../../common/voidModelService.js'
import { IWorkspaceContextService } from '../../../../../../../platform/workspace/common/workspace.js'
import { IWorkspacesService } from '../../../../../../../platform/workspaces/common/workspaces.js'
import { IHostService } from '../../../../../../../workbench/services/host/browser/host.js'
import { IFileDialogService } from '../../../../../../../platform/dialogs/common/dialogs.js'
import { IVoidCommandBarService } from '../../../voidCommandBarServiceInterface.js'
import { INativeHostService } from '../../../../../../../platform/native/common/native.js';
import { IEditCodeService } from '../../../editCodeServiceInterface.js'
import { IToolsService } from '../../../toolsService.js'
import { IConvertToLLMMessageService } from '../../../convertToLLMMessageService.js'
import { ITerminalService } from '../../../../../terminal/browser/terminal.js'
import { ISearchService } from '../../../../../../services/search/common/search.js'
import { IExtensionManagementService } from '../../../../../../../platform/extensionManagement/common/extensionManagement.js'
import { IMCPService } from '../../../../common/mcpService.js';
import { ISkillService } from '../../../../common/skillService.js';
import { IKanbanService } from '../../../kanbanService.js';
import { ICloudAgentService } from '../../../cloudAgentServiceInterface.js';
import { IDivisionBrowserLoginService } from '../../../divisionBrowserLoginService.js';
import type { CloudAgentState } from '../../../cloudAgentServiceInterface.js';
import { IObsidianService } from '../../../../common/obsidianService.js';
import { IStorageService, StorageScope } from '../../../../../../../platform/storage/common/storage.js'
import { OPT_OUT_KEY } from '../../../../common/storageKeys.js'
import { DivisionProjectConfig, IDivisionProjectService } from '../../../divisionProjectService.js'
import { IVoidUpdateService } from '../../../../../../../workbench/contrib/void/common/voidUpdateService.js'
import { OrchestraUpdateState } from '../../../../../../../workbench/contrib/void/common/voidUpdateServiceTypes.js'
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js'
import { IDialogService } from '../../../../../../../platform/dialogs/common/dialogs.js'
import { syncMobileRemoteSession } from '../void-login-tsx/divisionAuth.js'


// normally to do this you'd use a useEffect that calls .onDidChangeState(), but useEffect mounts too late and misses initial state changes

// even if React hasn't mounted yet, the variables are always updated to the latest state.
// React listens by adding a setState function to these listeners.

let chatThreadsState: ThreadsState
const chatThreadsStateListeners: Set<(s: ThreadsState) => void> = new Set()

let chatThreadsStreamState: ThreadStreamState
const chatThreadsStreamStateListeners: Set<(threadId: string) => void> = new Set()

let settingsState: VoidSettingsState
const settingsStateListeners: Set<(s: VoidSettingsState) => void> = new Set()

let refreshModelState: RefreshModelStateOfProvider
const refreshModelStateListeners: Set<(s: RefreshModelStateOfProvider) => void> = new Set()
const refreshModelProviderListeners: Set<(p: RefreshableProviderName, s: RefreshModelStateOfProvider) => void> = new Set()

let colorThemeState: ColorScheme
const colorThemeStateListeners: Set<(s: ColorScheme) => void> = new Set()

const ctrlKZoneStreamingStateListeners: Set<(diffareaid: number, s: boolean) => void> = new Set()
const commandBarURIStateListeners: Set<(uri: URI) => void> = new Set();
const activeURIListeners: Set<(uri: URI | null) => void> = new Set();

const mcpListeners: Set<() => void> = new Set()
const skillListeners: Set<() => void> = new Set()
const kanbanListeners: Set<() => void> = new Set()

// クラウドエージェント (Division のサンドボックスで並列に動くセッション)
let cloudAgentState: CloudAgentState
const cloudAgentStateListeners: Set<(s: CloudAgentState) => void> = new Set()
const obsidianListeners: Set<() => void> = new Set()

// エージェントの画面の状態 (手前の実行環境: クラウド / ローカル、エージェントの画面が前面か)
let agentWorkspaceState: AgentWorkspaceState
const agentWorkspaceStateListeners: Set<(s: AgentWorkspaceState) => void> = new Set()

let divisionProjectConfig: DivisionProjectConfig | null = null
let divisionProjects: DivisionProjectConfig[] = []
const divisionProjectListeners: Set<(c: DivisionProjectConfig | null) => void> = new Set()
const divisionProjectsListeners: Set<(projects: DivisionProjectConfig[]) => void> = new Set()


// アップデート (GitHub Release) の取得結果を購読
let orchestraUpdateState: OrchestraUpdateState = { kind: 'idle' }
const orchestraUpdateStateListeners: Set<(s: OrchestraUpdateState) => void> = new Set()


// must call this before you can use any of the hooks below
// this should only be called ONCE! this is the only place you don't need to dispose onDidChange. If you use state.onDidChange anywhere else, make sure to dispose it!
export const _registerServices = (accessor: ServicesAccessor) => {

	const disposables: IDisposable[] = []

	_registerAccessor(accessor)

	const stateServices = {
		chatThreadsStateService: accessor.get(IChatThreadService),
		settingsStateService: accessor.get(IVoidSettingsService),
		refreshModelService: accessor.get(IRefreshModelService),
		themeService: accessor.get(IThemeService),
		editCodeService: accessor.get(IEditCodeService),
		voidCommandBarService: accessor.get(IVoidCommandBarService),
		mcpService: accessor.get(IMCPService),
		skillService: accessor.get(ISkillService),
		kanbanService: accessor.get(IKanbanService),
		obsidianService: accessor.get(IObsidianService),
		divisionProjectService: accessor.get(IDivisionProjectService),
		voidUpdateService: accessor.get(IVoidUpdateService),
		cloudAgentService: accessor.get(ICloudAgentService),
		agentWorkspaceService: accessor.get(IAgentWorkspaceService),
	}

	const { settingsStateService, chatThreadsStateService, refreshModelService, themeService, editCodeService, voidCommandBarService, mcpService, skillService, kanbanService, obsidianService, divisionProjectService, voidUpdateService, cloudAgentService, agentWorkspaceService } = stateServices




	chatThreadsState = chatThreadsStateService.state
	disposables.push(
		chatThreadsStateService.onDidChangeCurrentThread(() => {
			chatThreadsState = chatThreadsStateService.state
			chatThreadsStateListeners.forEach(l => l(chatThreadsState))
		})
	)

	// same service, different state
	chatThreadsStreamState = chatThreadsStateService.streamState
	disposables.push(
		chatThreadsStateService.onDidChangeStreamState(({ threadId }) => {
			chatThreadsStreamState = chatThreadsStateService.streamState
			chatThreadsStreamStateListeners.forEach(l => l(threadId))
		})
	)

	settingsState = settingsStateService.state
	const syncRemoteSession = () => {
		const globals = settingsState.globalSettings
		void syncMobileRemoteSession(
			globals.isLoggedIn && globals.divisionUserId && globals.divisionAccessToken
				? { userId: globals.divisionUserId, email: globals.divisionUserEmail, accessToken: globals.divisionAccessToken }
				: null,
		)
	}
	syncRemoteSession()
	disposables.push(
		settingsStateService.onDidChangeState(() => {
			settingsState = settingsStateService.state
			syncRemoteSession()
			settingsStateListeners.forEach(l => l(settingsState))
		})
	)

	refreshModelState = refreshModelService.state
	disposables.push(
		refreshModelService.onDidChangeState((providerName) => {
			refreshModelState = refreshModelService.state
			refreshModelStateListeners.forEach(l => l(refreshModelState))
			refreshModelProviderListeners.forEach(l => l(providerName, refreshModelState)) // no state
		})
	)

	colorThemeState = themeService.getColorTheme().type
	disposables.push(
		themeService.onDidColorThemeChange(({ type }) => {
			colorThemeState = type
			colorThemeStateListeners.forEach(l => l(colorThemeState))
		})
	)

	// no state
	disposables.push(
		editCodeService.onDidChangeStreamingInCtrlKZone(({ diffareaid }) => {
			const isStreaming = editCodeService.isCtrlKZoneStreaming({ diffareaid })
			ctrlKZoneStreamingStateListeners.forEach(l => l(diffareaid, isStreaming))
		})
	)

	disposables.push(
		voidCommandBarService.onDidChangeState(({ uri }) => {
			commandBarURIStateListeners.forEach(l => l(uri));
		})
	)

	disposables.push(
		voidCommandBarService.onDidChangeActiveURI(({ uri }) => {
			activeURIListeners.forEach(l => l(uri));
		})
	)

	disposables.push(
		mcpService.onDidChangeState(() => {
			mcpListeners.forEach(l => l())
		})
	)

	disposables.push(
		skillService.onDidChangeState(() => {
			skillListeners.forEach(l => l())
		})
	)

	disposables.push(
		kanbanService.onDidChangeState(() => {
			kanbanListeners.forEach(l => l())
		})
	)

	disposables.push(
		obsidianService.onDidChangeState(() => {
			obsidianListeners.forEach(l => l())
		})
	)

	divisionProjectConfig = divisionProjectService.projectConfig
	divisionProjects = divisionProjectService.projects
	disposables.push(
		divisionProjectService.onDidChangeProject(() => {
			divisionProjectConfig = divisionProjectService.projectConfig
			divisionProjects = divisionProjectService.projects
			divisionProjectListeners.forEach(l => l(divisionProjectConfig))
			divisionProjectsListeners.forEach(l => l(divisionProjects))
		})
	)

	orchestraUpdateState = voidUpdateService.state
	disposables.push(
		voidUpdateService.onDidChangeUpdateState((s) => {
			orchestraUpdateState = s
			orchestraUpdateStateListeners.forEach(l => l(s))
		})
	)

	cloudAgentState = cloudAgentService.state
	disposables.push(
		cloudAgentService.onDidChangeState(() => {
			cloudAgentState = cloudAgentService.state
			cloudAgentStateListeners.forEach(l => l(cloudAgentState))
		})
	)

	agentWorkspaceState = agentWorkspaceService.state
	disposables.push(
		agentWorkspaceService.onDidChangeState(() => {
			agentWorkspaceState = agentWorkspaceService.state
			agentWorkspaceStateListeners.forEach(l => l(agentWorkspaceState))
		})
	)


	return disposables
}



const getReactAccessor = (accessor: ServicesAccessor) => {
	const reactAccessor = {
		IModelService: accessor.get(IModelService),
		IClipboardService: accessor.get(IClipboardService),
		IContextViewService: accessor.get(IContextViewService),
		IContextMenuService: accessor.get(IContextMenuService),
		IFileService: accessor.get(IFileService),
		IHoverService: accessor.get(IHoverService),
		IThemeService: accessor.get(IThemeService),
		ILLMMessageService: accessor.get(ILLMMessageService),
		IRefreshModelService: accessor.get(IRefreshModelService),
		IVoidSettingsService: accessor.get(IVoidSettingsService),
		IEditCodeService: accessor.get(IEditCodeService),
		IChatThreadService: accessor.get(IChatThreadService),

		IInstantiationService: accessor.get(IInstantiationService),
		ICodeEditorService: accessor.get(ICodeEditorService),
		ICommandService: accessor.get(ICommandService),
		IContextKeyService: accessor.get(IContextKeyService),
		INotificationService: accessor.get(INotificationService),
		IAccessibilityService: accessor.get(IAccessibilityService),
		ILanguageConfigurationService: accessor.get(ILanguageConfigurationService),
		ILanguageDetectionService: accessor.get(ILanguageDetectionService),
		ILanguageFeaturesService: accessor.get(ILanguageFeaturesService),
		IKeybindingService: accessor.get(IKeybindingService),
		ISearchService: accessor.get(ISearchService),

		IExplorerService: accessor.get(IExplorerService),
		IEnvironmentService: accessor.get(IEnvironmentService),
		IConfigurationService: accessor.get(IConfigurationService),
		IPathService: accessor.get(IPathService),
		IMetricsService: accessor.get(IMetricsService),
		ITerminalToolService: accessor.get(ITerminalToolService),
		ILanguageService: accessor.get(ILanguageService),
		IVoidModelService: accessor.get(IVoidModelService),
		IWorkspaceContextService: accessor.get(IWorkspaceContextService),
		IWorkspacesService: accessor.get(IWorkspacesService),
		IHostService: accessor.get(IHostService),
		IFileDialogService: accessor.get(IFileDialogService),

		IVoidCommandBarService: accessor.get(IVoidCommandBarService),
		INativeHostService: accessor.get(INativeHostService),
		IToolsService: accessor.get(IToolsService),
		IConvertToLLMMessageService: accessor.get(IConvertToLLMMessageService),
		ITerminalService: accessor.get(ITerminalService),
		IExtensionManagementService: accessor.get(IExtensionManagementService),
		IExtensionTransferService: accessor.get(IExtensionTransferService),
		IMCPService: accessor.get(IMCPService),
		ISkillService: accessor.get(ISkillService),
		IKanbanService: accessor.get(IKanbanService),
		ICloudAgentService: accessor.get(ICloudAgentService),
		IAgentWorkspaceService: accessor.get(IAgentWorkspaceService),
		IDivisionBrowserLoginService: accessor.get(IDivisionBrowserLoginService),
		IObsidianService: accessor.get(IObsidianService),

		IStorageService: accessor.get(IStorageService),
		IDivisionProjectService: accessor.get(IDivisionProjectService),

		IVoidUpdateService: accessor.get(IVoidUpdateService),
		IOpenerService: accessor.get(IOpenerService),
		IDialogService: accessor.get(IDialogService),
		IProductService: accessor.get(IProductService),

	} as const
	return reactAccessor
}

type ReactAccessor = ReturnType<typeof getReactAccessor>


let reactAccessor_: ReactAccessor | null = null
const _registerAccessor = (accessor: ServicesAccessor) => {
	const reactAccessor = getReactAccessor(accessor)
	reactAccessor_ = reactAccessor
}

// -- services --
export const useAccessor = () => {
	if (!reactAccessor_) {
		throw new Error(`⚠️ Void useAccessor was called before _registerServices!`)
	}

	return { get: <S extends keyof ReactAccessor,>(service: S): ReactAccessor[S] => reactAccessor_![service] }
}



// -- state of services --

export const useSettingsState = () => {
	const [s, ss] = useState(settingsState)
	useEffect(() => {
		ss(settingsState)
		settingsStateListeners.add(ss)
		return () => { settingsStateListeners.delete(ss) }
	}, [ss])
	return s
}

export const useChatThreadsState = () => {
	const [s, ss] = useState(chatThreadsState)
	useEffect(() => {
		ss(chatThreadsState)
		chatThreadsStateListeners.add(ss)
		return () => { chatThreadsStateListeners.delete(ss) }
	}, [ss])
	return s
	// allow user to set state natively in react
	// const ss: React.Dispatch<React.SetStateAction<ThreadsState>> = (action)=>{
	// 	_ss(action)
	// 	if (typeof action === 'function') {
	// 		const newState = action(chatThreadsState)
	// 		chatThreadsState = newState
	// 	} else {
	// 		chatThreadsState = action
	// 	}
	// }
	// return [s, ss] as const
}




export const useChatThreadsStreamState = (threadId: string) => {
	const [s, ss] = useState<ThreadStreamState[string] | undefined>(chatThreadsStreamState[threadId])
	useEffect(() => {
		ss(chatThreadsStreamState[threadId])
		const listener = (threadId_: string) => {
			if (threadId_ !== threadId) return
			ss(chatThreadsStreamState[threadId])
		}
		chatThreadsStreamStateListeners.add(listener)
		return () => { chatThreadsStreamStateListeners.delete(listener) }
	}, [ss, threadId])
	return s
}

export const useFullChatThreadsStreamState = () => {
	const [s, ss] = useState(chatThreadsStreamState)
	useEffect(() => {
		ss(chatThreadsStreamState)
		const listener = () => { ss(chatThreadsStreamState) }
		chatThreadsStreamStateListeners.add(listener)
		return () => { chatThreadsStreamStateListeners.delete(listener) }
	}, [ss])
	return s
}



export const useRefreshModelState = () => {
	const [s, ss] = useState(refreshModelState)
	useEffect(() => {
		ss(refreshModelState)
		refreshModelStateListeners.add(ss)
		return () => { refreshModelStateListeners.delete(ss) }
	}, [ss])
	return s
}


export const useRefreshModelListener = (listener: (providerName: RefreshableProviderName, s: RefreshModelStateOfProvider) => void) => {
	useEffect(() => {
		refreshModelProviderListeners.add(listener)
		return () => { refreshModelProviderListeners.delete(listener) }
	}, [listener, refreshModelProviderListeners])
}

export const useCtrlKZoneStreamingState = (listener: (diffareaid: number, s: boolean) => void) => {
	useEffect(() => {
		ctrlKZoneStreamingStateListeners.add(listener)
		return () => { ctrlKZoneStreamingStateListeners.delete(listener) }
	}, [listener, ctrlKZoneStreamingStateListeners])
}

export const useIsDark = () => {
	const [s, ss] = useState(colorThemeState)
	useEffect(() => {
		ss(colorThemeState)
		colorThemeStateListeners.add(ss)
		return () => { colorThemeStateListeners.delete(ss) }
	}, [ss])

	// s is the theme, return isDark instead of s
	const isDark = s === ColorScheme.DARK || s === ColorScheme.HIGH_CONTRAST_DARK
	return isDark
}

export const useCommandBarURIListener = (listener: (uri: URI) => void) => {
	useEffect(() => {
		commandBarURIStateListeners.add(listener);
		return () => { commandBarURIStateListeners.delete(listener) };
	}, [listener]);
};
export const useCommandBarState = () => {
	const accessor = useAccessor()
	const commandBarService = accessor.get('IVoidCommandBarService')
	const [s, ss] = useState({ stateOfURI: commandBarService.stateOfURI, sortedURIs: commandBarService.sortedURIs });
	const listener = useCallback(() => {
		ss({ stateOfURI: commandBarService.stateOfURI, sortedURIs: commandBarService.sortedURIs });
	}, [commandBarService])
	useCommandBarURIListener(listener)

	return s;
}



// roughly gets the active URI - this is used to get the history of recent URIs
export const useActiveURI = () => {
	const accessor = useAccessor()
	const commandBarService = accessor.get('IVoidCommandBarService')
	const [s, ss] = useState(commandBarService.activeURI)
	useEffect(() => {
		const listener = () => { ss(commandBarService.activeURI) }
		activeURIListeners.add(listener);
		return () => { activeURIListeners.delete(listener) };
	}, [])
	return { uri: s }
}




export const useMCPServiceState = () => {
	const accessor = useAccessor()
	const mcpService = accessor.get('IMCPService')
	const [s, ss] = useState(mcpService.state)
	useEffect(() => {
		const listener = () => { ss(mcpService.state) }
		mcpListeners.add(listener);
		return () => { mcpListeners.delete(listener) };
	}, []);
	return s
}

export const useSkillServiceState = () => {
	const accessor = useAccessor()
	const skillService = accessor.get('ISkillService')
	const [s, ss] = useState(skillService.state)
	useEffect(() => {
		const listener = () => { ss(skillService.state) }
		skillListeners.add(listener);
		return () => { skillListeners.delete(listener) };
	}, []);
	return s
}

export const useKanbanServiceState = () => {
	const accessor = useAccessor()
	const kanbanService = accessor.get('IKanbanService')
	const [s, ss] = useState(kanbanService.state)
	useEffect(() => {
		const listener = () => { ss(kanbanService.state) }
		kanbanListeners.add(listener);
		return () => { kanbanListeners.delete(listener) };
	}, []);
	return s
}

export const useCloudAgentState = () => {
	const [s, ss] = useState(cloudAgentState)
	useEffect(() => {
		ss(cloudAgentState)
		cloudAgentStateListeners.add(ss)
		return () => { cloudAgentStateListeners.delete(ss) }
	}, [ss])
	return s
}

export const useObsidianServiceState = () => {
	const accessor = useAccessor()
	const obsidianService = accessor.get('IObsidianService')
	const [s, ss] = useState(obsidianService.state)
	useEffect(() => {
		const listener = () => { ss(obsidianService.state) }
		obsidianListeners.add(listener);
		return () => { obsidianListeners.delete(listener) };
	}, []);
	return s
}



export const useDivisionProjectConfig = () => {
	const [s, ss] = useState(divisionProjectConfig)
	useEffect(() => {
		ss(divisionProjectConfig)
		divisionProjectListeners.add(ss)
		return () => { divisionProjectListeners.delete(ss) }
	}, [ss])
	return s
}

export const useDivisionProjects = () => {
	const [s, ss] = useState(divisionProjects)
	useEffect(() => {
		ss(divisionProjects)
		divisionProjectsListeners.add(ss)
		return () => { divisionProjectsListeners.delete(ss) }
	}, [ss])
	return s
}


export const useOrchestraUpdateState = () => {
	const [s, ss] = useState(orchestraUpdateState)
	useEffect(() => {
		ss(orchestraUpdateState)
		orchestraUpdateStateListeners.add(ss)
		return () => { orchestraUpdateStateListeners.delete(ss) }
	}, [ss])
	return s
}


export const useIsOptedOut = () => {
	const accessor = useAccessor()
	const storageService = accessor.get('IStorageService')

	const getVal = useCallback(() => {
		return storageService.getBoolean(OPT_OUT_KEY, StorageScope.APPLICATION, false)
	}, [storageService])

	const [s, ss] = useState(getVal())

	useEffect(() => {
		const disposables = new DisposableStore();
		const d = storageService.onDidChangeValue(StorageScope.APPLICATION, OPT_OUT_KEY, disposables)(e => {
			ss(getVal())
		})
		disposables.add(d)
		return () => disposables.clear()
	}, [storageService, getVal])

	return s
}


// エージェントの画面の状態 (agentWorkspaceService.ts)。画面は 1 つで、クラウドとローカルは「実行環境」の違いだけ。
// env を切り替えてもレイアウトは変えない: 中央の会話が入れ替わるだけにすること。
export const useAgentWorkspaceState = (): AgentWorkspaceState => {
	const [s, ss] = useState(agentWorkspaceState)
	useEffect(() => {
		ss(agentWorkspaceState)
		agentWorkspaceStateListeners.add(ss)
		return () => { agentWorkspaceStateListeners.delete(ss) }
	}, [ss])
	return s
}

/** 手前に出ている実行環境 ('cloud' | 'local')。切り替えは useAccessor().get('IAgentWorkspaceService').setEnv() */
export const useAgentEnv = (): AgentEnv => useAgentWorkspaceState().env


// 一覧の行に出す、ローカルのスレッドの状態。
// 'running' = 生成中・ツール実行中 / 'awaiting' = 承認待ち / 'error' = エラーで止まった / 'idle' = それ以外
export type LocalThreadStatus = 'running' | 'awaiting' | 'error' | 'idle'

const computeLocalThreadStatuses = (): Record<string, LocalThreadStatus> => {
	const statuses: Record<string, LocalThreadStatus> = {}
	for (const threadId in chatThreadsState.allThreads) {
		const thread = chatThreadsState.allThreads[threadId]
		if (!thread) continue
		const stream = chatThreadsStreamState[threadId]
		let status: LocalThreadStatus = 'idle'
		if (stream?.isRunning === 'awaiting_user') status = 'awaiting'
		else if (stream?.isRunning) status = 'running'
		else if (stream?.error) status = 'error'
		else {
			// 再起動の直後は streamState が空。承認待ちは最後のメッセージから読み取る
			const last = thread.messages[thread.messages.length - 1]
			if (last?.role === 'tool' && last.type === 'tool_request') status = 'awaiting'
			else if ((last?.role === 'flow_review' || last?.role === 'workflow_review') && last.status === 'pending') status = 'awaiting'
		}
		statuses[threadId] = status
	}
	return statuses
}

const sameLocalThreadStatuses = (a: Record<string, LocalThreadStatus>, b: Record<string, LocalThreadStatus>): boolean => {
	const aKeys = Object.keys(a)
	if (aKeys.length !== Object.keys(b).length) return false
	return aKeys.every(k => a[k] === b[k])
}

/**
 * スレッドごとの状態 (一覧用)。streamState はトークンごとに変わるが、状態が実際に変わったときだけ再描画する。
 * (useFullChatThreadsStreamState は同じオブジェクトを返し続けるので、一覧の再描画には使えない)
 */
export const useLocalThreadStatuses = (): Record<string, LocalThreadStatus> => {
	const [s, ss] = useState(computeLocalThreadStatuses)
	useEffect(() => {
		const update = () => ss(prev => {
			const next = computeLocalThreadStatuses()
			return sameLocalThreadStatuses(prev, next) ? prev : next
		})
		update()
		chatThreadsStateListeners.add(update)
		chatThreadsStreamStateListeners.add(update)
		return () => {
			chatThreadsStateListeners.delete(update)
			chatThreadsStreamStateListeners.delete(update)
		}
	}, [ss])
	return s
}
