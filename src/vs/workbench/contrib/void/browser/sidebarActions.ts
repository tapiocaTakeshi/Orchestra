/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';


import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';

import { KeybindingWeight } from '../../../../platform/keybinding/common/keybindingsRegistry.js';

import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { getWindow } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IRange } from '../../../../editor/common/core/range.js';
import { IMetricsService } from '../common/metricsService.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { VOID_OPEN_SETTINGS_ACTION_ID } from './voidSettingsPane.js';
import { ORCHESTRA_CHAT_SHOW_LOGIN_COMMAND_ID, VOID_CTRL_L_ACTION_ID } from './actionIDs.js';
import { localize2 } from '../../../../nls.js';
import { IChatThreadService } from './chatThreadServiceInterface.js';
import { IAgentWorkspaceService } from './agentWorkspaceServiceInterface.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IVoidSettingsService } from '../common/voidSettingsService.js';

// チャット (ローカルのエージェントとの会話) は、以前は右の補助バーのビューだった。今はエージェントの画面
// (cloudAgentsPane.ts) の中央にあり、ここのコマンドは「その画面を前面に出して、ローカルの会話に渡す」ものになっている。

// ---------- Register commands and keybindings ----------


export const roundRangeToLines = (range: IRange | null | undefined, options: { emptySelectionBehavior: 'null' | 'line' }) => {
	if (!range)
		return null

	// treat as no selection if selection is empty
	if (range.endColumn === range.startColumn && range.endLineNumber === range.startLineNumber) {
		if (options.emptySelectionBehavior === 'null')
			return null
		else if (options.emptySelectionBehavior === 'line')
			return { startLineNumber: range.startLineNumber, startColumn: 1, endLineNumber: range.startLineNumber, endColumn: 1 }
	}

	// IRange is 1-indexed
	const endLine = range.endColumn === 1 ? range.endLineNumber - 1 : range.endLineNumber // e.g. if the user triple clicks, it selects column=0, line=line -> column=0, line=line+1
	const newRange: IRange = {
		startLineNumber: range.startLineNumber,
		startColumn: 1,
		endLineNumber: endLine,
		endColumn: Number.MAX_SAFE_INTEGER
	}
	return newRange
}

// const getContentInRange = (model: ITextModel, range: IRange | null) => {
// 	if (!range)
// 		return null
// 	const content = model.getValueInRange(range)
// 	const trimmedContent = content
// 		.replace(/^\s*\n/g, '') // trim pure whitespace lines from start
// 		.replace(/\n\s*$/g, '') // trim pure whitespace lines from end
// 	return trimmedContent
// }



// ローカルのエージェントの会話を前面に出す。以前は「右のチャットを開く」コマンドで、ID はキーバインドや
// 他の画面 (カンバンなど) から呼ばれているのでそのまま残してある ('void.openSidebar' も同じ)。
const VOID_OPEN_SIDEBAR_ACTION_ID = 'void.sidebar.open'
registerAction2(class extends Action2 {
	constructor() {
		super({ id: VOID_OPEN_SIDEBAR_ACTION_ID, title: localize2('voidOpenSidebar', 'Orchestra: ローカルのエージェントを開く') });
	}
	run(accessor: ServicesAccessor): void {
		accessor.get(IAgentWorkspaceService).reveal({ env: 'local' })
	}
})
CommandsRegistry.registerCommandAlias('void.openSidebar', VOID_OPEN_SIDEBAR_ACTION_ID)


// cmd L
/**
 * そのエディタが、エージェントの画面の下に隠れているか。
 * エージェントの画面が覆うのはメインウィンドウだけ。別ウィンドウに出したエディタは、前面がどちらでも見えている
 */
const isEditorCoveredByAgentView = (editor: ICodeEditor | null, agentWorkspaceService: IAgentWorkspaceService): boolean => {
	if (!agentWorkspaceService.state.agentViewVisible) return false
	const node = editor?.getDomNode()
	return !node || getWindow(node) === mainWindow
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: VOID_CTRL_L_ACTION_ID,
			f1: true,
			title: localize2('voidCmdL', 'Void: Add Selection to Chat'),
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyCode.KeyL,
				weight: KeybindingWeight.VoidExtension
			}
		});
	}
	run(accessor: ServicesAccessor): void {
		const metricsService = accessor.get(IMetricsService)
		const editorService = accessor.get(ICodeEditorService)
		const chatThreadService = accessor.get(IChatThreadService)
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService)

		metricsService.capture('Ctrl+L', {})

		// エージェントの画面の下に隠れているエディタからは、入力欄に移るだけ。選択は拾わない
		// (見えていないものを、気づかないうちに添付しないように)
		const editor = editorService.getActiveCodeEditor()
		if (isEditorCoveredByAgentView(editor, agentWorkspaceService)) {
			agentWorkspaceService.reveal()
			return
		}

		// 見えているエディタ (コードの画面・別ウィンドウ) から: 選択範囲 (無ければ今のファイル) をローカルのエージェントに渡して、会話を前面に出す
		const model = editor?.getModel()
		if (model) {
			const selectionRange = roundRangeToLines(editor?.getSelection(), { emptySelectionBehavior: 'null' })
			if (selectionRange) {
				editor?.setSelection({
					startLineNumber: selectionRange.startLineNumber,
					endLineNumber: selectionRange.endLineNumber,
					startColumn: 1,
					endColumn: Number.MAX_SAFE_INTEGER
				})
				chatThreadService.addNewStagingSelection({
					type: 'CodeSelection',
					uri: model.uri,
					language: model.getLanguageId(),
					range: [selectionRange.startLineNumber, selectionRange.endLineNumber],
					state: { wasAddedAsCurrentFile: false },
				})
			}
			else {
				chatThreadService.addNewStagingSelection({
					type: 'File',
					uri: model.uri,
					language: model.getLanguageId(),
					state: { wasAddedAsCurrentFile: false },
				})
			}
		}

		agentWorkspaceService.reveal({ env: 'local' })
	}
})


// New chat keybind (ローカルの新しいスレッド。入力中の文字と添付は引き継ぐ)
const VOID_CMD_SHIFT_L_ACTION_ID = 'void.cmdShiftL'
registerAction2(class extends Action2 {
	constructor() {
		super({
			id: VOID_CMD_SHIFT_L_ACTION_ID,
			title: 'New Chat',
			keybinding: {
				primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyL,
				weight: KeybindingWeight.VoidExtension,
			},
			icon: { id: 'add' },
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {

		const metricsService = accessor.get(IMetricsService)
		const chatThreadsService = accessor.get(IChatThreadService)
		const editorService = accessor.get(ICodeEditorService)
		const agentWorkspaceService = accessor.get(IAgentWorkspaceService)
		metricsService.capture('Chat Navigation', { type: 'Start New Chat' })

		// 見えているエディタから呼ばれたときだけ、その選択範囲を新しいスレッドに渡す (Ctrl+L と同じ理由)。
		// 下で画面を切り替える前に見ておく
		const fromVisibleEditor = !isEditorCoveredByAgentView(editorService.getActiveCodeEditor(), agentWorkspaceService)

		// get current selections and value to transfer
		const oldThreadId = chatThreadsService.state.currentThreadId
		const oldThread = chatThreadsService.state.allThreads[oldThreadId]

		const oldUI = await oldThread?.state.mountedInfo?.whenMounted

		const oldSelns = oldThread?.state.stagingSelections
		const oldVal = oldUI?.textAreaRef?.current?.value

		// open and focus new thread
		chatThreadsService.openNewThread()
		agentWorkspaceService.reveal({ env: 'local' })


		// set new thread values
		const newThreadId = chatThreadsService.state.currentThreadId
		const newThread = chatThreadsService.state.allThreads[newThreadId]

		const newUI = await newThread?.state.mountedInfo?.whenMounted
		chatThreadsService.setCurrentThreadState({ stagingSelections: oldSelns, })
		if (newUI?.textAreaRef?.current && oldVal) newUI.textAreaRef.current.value = oldVal


		// if has selection, add it
		if (!fromVisibleEditor) return
		const editor = editorService.getActiveCodeEditor()
		const model = editor?.getModel()
		if (!model) return
		const selectionRange = roundRangeToLines(editor?.getSelection(), { emptySelectionBehavior: 'null' })
		if (!selectionRange) return
		editor?.setSelection({ startLineNumber: selectionRange.startLineNumber, endLineNumber: selectionRange.endLineNumber, startColumn: 1, endColumn: Number.MAX_SAFE_INTEGER })
		chatThreadsService.addNewStagingSelection({
			type: 'CodeSelection',
			uri: model.uri,
			language: model.getLanguageId(),
			range: [selectionRange.startLineNumber, selectionRange.endLineNumber],
			state: { wasAddedAsCurrentFile: false },
		})
	}
})

// ---------- ログイン・アカウント・テーマ ----------
// エージェントの画面の一覧の下 (アカウントの行) やログインの案内から呼ばれる。
// メニューの文言は Orchestra の表示言語 (uiLanguage) に合わせる。

type AccountText = { ja: string; en: string }
const ACCOUNT_TEXT = {
	signedInAs: { ja: '{email} でログイン中', en: 'Signed in as {email}' },
	signOutItem: { ja: 'サインアウト…', en: 'Sign Out…' },
	signOutConfirm: { ja: 'Orchestra からサインアウトしますか？', en: 'Sign out of Orchestra?' },
	signOutConfirmDetail: { ja: 'エージェントを使うには、もう一度ログインが必要です。', en: 'You will need to log in again to use the agents.' },
	signOut: { ja: 'サインアウト', en: 'Sign Out' },
	cancel: { ja: 'キャンセル', en: 'Cancel' },
} satisfies Record<string, AccountText>

const accountLanguage = (voidSettingsService: IVoidSettingsService): keyof AccountText =>
	voidSettingsService.state.globalSettings.uiLanguage === 'en' ? 'en' : 'ja'

const ORCHESTRA_CHAT_LOG_IN_ACTION_ID = 'orchestra.chat.logIn'
registerAction2(class extends Action2 {
	constructor() {
		super({ id: ORCHESTRA_CHAT_LOG_IN_ACTION_ID, title: localize2('orchestraChatLogIn', 'Orchestra: ログイン') })
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const commandService = accessor.get(ICommandService)
		accessor.get(IAgentWorkspaceService).reveal({ focus: false })
		// ログイン画面はエージェントの画面の中に出す。まだ描画されていなければ (起動直後)、ログインボタンのある設定画面を開く。
		if (CommandsRegistry.getCommand(ORCHESTRA_CHAT_SHOW_LOGIN_COMMAND_ID)) {
			await commandService.executeCommand(ORCHESTRA_CHAT_SHOW_LOGIN_COMMAND_ID)
		} else {
			await commandService.executeCommand(VOID_OPEN_SETTINGS_ACTION_ID)
		}
	}
})

const ORCHESTRA_CHAT_ACCOUNT_ACTION_ID = 'orchestra.chat.account'
registerAction2(class extends Action2 {
	constructor() {
		super({ id: ORCHESTRA_CHAT_ACCOUNT_ACTION_ID, title: localize2('orchestraChatAccount', 'Orchestra: アカウント') })
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const voidSettingsService = accessor.get(IVoidSettingsService)
		const quickInputService = accessor.get(IQuickInputService)
		const dialogService = accessor.get(IDialogService)
		const language = accountLanguage(voidSettingsService)
		const text = (key: keyof typeof ACCOUNT_TEXT) => ACCOUNT_TEXT[key][language]

		const email = voidSettingsService.state.globalSettings.divisionUserEmail || 'Orchestra'
		const picked = await quickInputService.pick(
			[{ id: 'signOut', label: `$(sign-out) ${text('signOutItem')}` }],
			{ placeHolder: text('signedInAs').replace('{email}', email) },
		)
		if (picked?.id !== 'signOut') return

		// 押し間違いで作業中にログアウトしないよう、必ず確認してから消す
		const { confirmed } = await dialogService.confirm({
			message: text('signOutConfirm'),
			detail: text('signOutConfirmDetail'),
			primaryButton: text('signOut'),
			cancelButton: text('cancel'),
		})
		if (!confirmed) return
		voidSettingsService.setGlobalSetting('isLoggedIn', false)
		voidSettingsService.setGlobalSetting('divisionUserId', '')
		voidSettingsService.setGlobalSetting('divisionUserEmail', '')
		voidSettingsService.setGlobalSetting('divisionAccessToken', '')
		voidSettingsService.setGlobalSetting('divisionRefreshToken', '')
		voidSettingsService.setGlobalSetting('divisionApiKey', '')
		voidSettingsService.setGlobalSetting('divisionUserApiKey', '')
	}
})

const ORCHESTRA_THEMES = [
	{ id: 'orchestra.theme.light', themeName: 'Orchestra Light' },
	{ id: 'orchestra.theme.dark', themeName: 'Orchestra Dark' },
	{ id: 'orchestra.theme.sunRed', themeName: 'Sun Red' },
	{ id: 'orchestra.theme.glassDark', themeName: 'Liquid Glass Dark' },
	{ id: 'orchestra.theme.glassLight', themeName: 'Liquid Glass Light' },
]
for (const { id, themeName } of ORCHESTRA_THEMES) {
	registerAction2(class extends Action2 {
		constructor() {
			super({ id, title: localize2('orchestraSetTheme', 'Orchestra: テーマを {0} にする', themeName) })
		}
		async run(accessor: ServicesAccessor): Promise<void> {
			await accessor.get(IConfigurationService).updateValue('workbench.colorTheme', themeName)
		}
	})
}



// export class TabSwitchListener extends Disposable {

// 	constructor(
// 		onSwitchTab: () => void,
// 		@ICodeEditorService private readonly _editorService: ICodeEditorService,
// 	) {
// 		super()

// 		// when editor switches tabs (models)
// 		const addTabSwitchListeners = (editor: ICodeEditor) => {
// 			this._register(editor.onDidChangeModel(e => {
// 				if (e.newModelUrl?.scheme !== 'file') return
// 				onSwitchTab()
// 			}))
// 		}

// 		const initializeEditor = (editor: ICodeEditor) => {
// 			addTabSwitchListeners(editor)
// 		}

// 		// initialize current editors + any new editors
// 		for (let editor of this._editorService.listCodeEditors()) initializeEditor(editor)
// 		this._register(this._editorService.onCodeEditorAdd(editor => { initializeEditor(editor) }))
// 	}
// }
