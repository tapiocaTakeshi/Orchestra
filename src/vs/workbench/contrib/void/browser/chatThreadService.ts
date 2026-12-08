/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { registerSingleton, InstantiationType } from '../../../../platform/instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

import { URI } from '../../../../base/common/uri.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ILLMMessageService } from '../common/sendLLMMessageService.js';
import { chat_userMessageContent, isABuiltinToolName } from '../common/prompt/prompts.js';
import { AnthropicReasoning, getErrorMessage, RawToolCallObj, RawToolParamsObj } from '../common/sendLLMMessageTypes.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ChatMode, FeatureName, ModelSelection, ModelSelectionOptions } from '../common/voidSettingsTypes.js';
import { INIT_COMMAND_PROMPT, isInitCommand } from '../common/slashCommands.js';
import { assistantStepsSinceCompaction, cleanSummary, isCompactCommand, MIN_ASSISTANT_STEPS_BETWEEN_COMPACTIONS, MIN_SUMMARY_CHARS } from '../common/chatCompaction.js';
import { IVoidSettingsService } from '../common/voidSettingsService.js';
import { approvalTypeOfBuiltinToolName, BuiltinToolCallParams, ToolCallParams, ToolName, ToolResult } from '../common/toolsServiceTypes.js';
import { IToolsService } from './toolsService.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ILanguageFeaturesService } from '../../../../editor/common/services/languageFeatures.js';
import { ChatMessage, CheckpointEntry, CodespanLocationLink, StagingSelectionItem, ToolMessage } from '../common/chatThreadServiceTypes.js';
import { Position } from '../../../../editor/common/core/position.js';
import { IMetricsService } from '../common/metricsService.js';
import { shorten } from '../../../../base/common/labels.js';
import { IVoidModelService } from '../common/voidModelService.js';
import { findLast, findLastIdx } from '../../../../base/common/arraysFind.js';
import { IEditCodeService } from './editCodeServiceInterface.js';
import { VoidFileSnapshot } from '../common/editCodeServiceTypes.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { highRiskCommandReason } from '../common/commandRisk.js';
import { truncate } from '../../../../base/common/strings.js';
import { THREAD_STORAGE_KEY } from '../common/storageKeys.js';
import { IConvertToLLMMessageService } from './convertToLLMMessageService.js';
import { IChatThreadService } from './chatThreadServiceInterface.js';
import { timeout } from '../../../../base/common/async.js';
import { deepClone } from '../../../../base/common/objects.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IDirectoryStrService } from '../common/directoryStrService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IMCPService } from '../common/mcpService.js';
import { RawMCPToolCall } from '../common/mcpServiceTypes.js';
import { ISkillService } from '../common/skillService.js';
import { IObsidianService } from '../common/obsidianService.js';
import { IAgentWorkspaceService } from './agentWorkspaceServiceInterface.js';
import { IRemoteSessionSyncService, parseRemoteControlCommand, RemoteControlCommand, RemoteGatewayStatus } from './remoteSessionSyncService.js';


// related to retrying when LLM message has error
const CHAT_RETRIES = 3
const RETRY_DELAY = 2500


// =====================================================================
// Division Reviewer 自動添付
// =====================================================================
// 簡素化された Division オーケストレーションは、最終 Reviewer の出力を
//   <!-- DIVISION_REVIEWER_BEGIN -->
//   ... reviewer の生 markdown ...
//   <!-- DIVISION_REVIEWER_END -->
// で挟み、assistant メッセージ末尾に埋め込む。 HTML コメントなので
// markdown レンダラ上は不可視。
//
// 次のユーザー送信時に「直前 assistant のレビュー出力」をユーザー入力に
// 自動 prepend して送る。これで後続 AI はレビュー指摘を踏まえた回答が
// できる。 「直前」とは thread.messages を末尾から走査して最初に見つかる
// assistant ロールのメッセージ。 一度抽出しても元メッセージは書き換えない
// (ChatMessage を mutate しない) が、 prepend されるのは「次の 1 ターン」
// だけで自然に役目を終える: 次々ターンでは「直前 assistant」が新しく
// 生成されたものに変わるため、同じレビューが二重添付されない。
const DIVISION_REVIEWER_BEGIN = '<!-- DIVISION_REVIEWER_BEGIN -->'
const DIVISION_REVIEWER_END = '<!-- DIVISION_REVIEWER_END -->'

const extractLastReviewerNote = (messages: ChatMessage[]): string | null => {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i]
		if (m.role !== 'assistant') continue
		const content = m.displayContent || ''
		const beginIdx = content.lastIndexOf(DIVISION_REVIEWER_BEGIN)
		if (beginIdx < 0) return null
		const endIdx = content.indexOf(DIVISION_REVIEWER_END, beginIdx + DIVISION_REVIEWER_BEGIN.length)
		if (endIdx < 0) return null
		const inner = content
			.slice(beginIdx + DIVISION_REVIEWER_BEGIN.length, endIdx)
			.trim()
		return inner.length > 0 ? inner : null
	}
	return null
}

const augmentWithLastReviewerNote = (userMessage: string, messages: ChatMessage[]): string => {
	const reviewerNote = extractLastReviewerNote(messages)
	if (!reviewerNote) return userMessage
	return [
		userMessage,
		'',
		'---',
		'',
		'## （自動添付）直前ターンの Reviewer 指摘',
		'',
		'> Division オーケストレーションが直前で生成した最終レビュー結果です。',
		'> ユーザーの新規メッセージに沿って改善を進める際の参考にしてください。',
		'',
		reviewerNote,
	].join('\n')
}


const findStagingSelectionIndex = (currentSelections: StagingSelectionItem[] | undefined, newSelection: StagingSelectionItem): number | null => {
	if (!currentSelections) return null

	for (let i = 0; i < currentSelections.length; i += 1) {
		const s = currentSelections[i]

		if (s.type === 'ContextTag' && newSelection.type === 'ContextTag') {
			if (s.tagId === newSelection.tagId && s.tagGroup === newSelection.tagGroup) return i
			continue
		}
		if (s.type === 'ContextTag' || newSelection.type === 'ContextTag') continue

		if (s.uri.fsPath !== newSelection.uri.fsPath) continue

		if (s.type === 'File' && newSelection.type === 'File') {
			return i
		}
		if (s.type === 'CodeSelection' && newSelection.type === 'CodeSelection') {
			if (s.uri.fsPath !== newSelection.uri.fsPath) continue
			// if there's any collision return true
			const [oldStart, oldEnd] = s.range
			const [newStart, newEnd] = newSelection.range
			if (oldStart !== newStart || oldEnd !== newEnd) continue
			return i
		}
		if (s.type === 'Folder' && newSelection.type === 'Folder') {
			return i
		}
	}
	return null
}


/*

Store a checkpoint of all "before" files on each x.
x's show up before user messages and LLM edit tool calls.

x     A          (edited A -> A')
(... user modified changes ...)
User message

x     A' B C     (edited A'->A'', B->B', C->C')
LLM Edit
x
LLM Edit
x
LLM Edit


INVARIANT:
A checkpoint appears before every LLM message, and before every user message (before user really means directly after LLM is done).
*/


export type UserMessageType = ChatMessage & { role: 'user' }
export type UserMessageState = UserMessageType['state']
/** `/remote-control` の返信に載せる接続の案内。トークンは LLM に渡る履歴に残さないので書かない */
const describeRemoteGateway = (status: RemoteGatewayStatus | undefined): string[] => {
	if (!status) return ['このアプリではリモートコントロールを使えません (デスクトップ版の Orchestra が必要です)。'];
	if (!status.listening) return [`リモートコントロールのサーバーが起動していません${status.error ? ` (${status.error})` : ''}。Orchestra を再起動してください。`];
	if (!status.accountEmail) return ['Division アカウントにログインすると、Orchestra Mobile の「見つかったデバイス」に出るようになります。'];
	const lines = [
		'',
		'スマホで開くには:',
		`1. Orchestra Mobile に ${status.accountEmail} でログインする`,
		`2. 「見つかったデバイス」から「${status.deviceLabel}」を選ぶ (接続済みならそのままこのチャットに切り替わります)`,
		status.relayConnected
			? '外出先 (モバイルデータや別の Wi-Fi) からも、暗号化した中継経由でそのまま操作できます。'
			: '※ 外出先から繋ぐための中継にまだ接続できていません。同じ Wi-Fi の中からは操作できます。',
	];
	if (!status.published) {
		lines.push('', `※ 接続先の登録に失敗しました${status.error ? ` (${status.error})` : ''}。見つからないときは、通知の「ペアリングリンクをコピー」からリンクを送って手入力で接続してください。`);
	}
	return lines;
};

const defaultMessageState: UserMessageState = {
	stagingSelections: [],
	isBeingEdited: false,
}

// a 'thread' means a chat message history

type WhenMounted = {
	textAreaRef: { current: HTMLTextAreaElement | null }; // the textarea that this thread has, gets set in SidebarChat
	scrollToBottom: () => void;
	// 入力欄の値を上書きする (TextAreaFns.setValue と等価)。
	// メッセージカード上のボタン (例: Reviewer 指摘の「次のプロンプトに挿入」) から呼び出される。
	setInputText?: (text: string) => void;
}



export type ThreadType = {
	id: string; // store the id here too
	createdAt: string; // ISO string
	lastModified: string; // ISO string

	messages: ChatMessage[];
	filesWithUserChanges: Set<string>;

	// this doesn't need to go in a state object, but feels right
	state: {
		currCheckpointIdx: number | null; // the latest checkpoint we're at (null if not at a particular checkpoint, like if the chat is streaming, or chat just finished and we haven't clicked on a checkpt)

		stagingSelections: StagingSelectionItem[];
		focusedMessageIdx: number | undefined; // index of the user message that is being edited (undefined if none)

		linksOfMessageIdx: { // eg. link = linksOfMessageIdx[4]['RangeFunction']
			[messageIdx: number]: {
				[codespanName: string]: CodespanLocationLink
			}
		}


		mountedInfo?: {
			whenMounted: Promise<WhenMounted>
			_whenMountedResolver: (res: WhenMounted) => void
			mountedIsResolvedRef: { current: boolean };
		}


	};
}

type ChatThreads = {
	[id: string]: undefined | ThreadType;
}


export type ThreadsState = {
	allThreads: ChatThreads;
	currentThreadId: string; // intended for internal use only
}

export type IsRunningType =
	| 'LLM' // the LLM is currently streaming
	| 'tool' // whether a tool is currently running
	| 'awaiting_user' // awaiting user call
	| 'idle' // nothing is running now, but the chat should still appear like it's going (used in-between calls)
	| undefined

export type ThreadStreamState = {
	[threadId: string]: undefined | {
		isRunning: undefined;
		error?: { message: string, fullError: Error | null, };
		llmInfo?: undefined;
		toolInfo?: undefined;
		interrupt?: undefined;
	} | { // an assistant message is being written
		isRunning: 'LLM';
		error?: undefined;
		llmInfo: {
			displayContentSoFar: string;
			reasoningSoFar: string;
			toolCallSoFar: RawToolCallObj | null;
			reasoningStartMs?: number;
			reasoningEndMs?: number;
		};
		toolInfo?: undefined;
		interrupt: Promise<() => void>; // calling this should have no effect on state - would be too confusing. it just cancels the tool
	} | { // a tool is being run
		isRunning: 'tool';
		error?: undefined;
		llmInfo?: undefined;
		toolInfo: {
			toolName: ToolName;
			toolParams: ToolCallParams<ToolName>;
			id: string;
			content: string;
			rawParams: RawToolParamsObj;
			mcpServerName: string | undefined;
		};
		interrupt: Promise<() => void>;
	} | {
		isRunning: 'awaiting_user';
		error?: undefined;
		llmInfo?: undefined;
		toolInfo?: undefined;
		interrupt?: undefined;
	} | {
		isRunning: 'idle';
		error?: undefined;
		llmInfo?: undefined;
		toolInfo?: undefined;
		interrupt: 'not_needed' | Promise<() => void>; // calling this should have no effect on state - would be too confusing. it just cancels the tool
		/** The model is writing a compaction summary (auto or /compact). */
		compacting?: boolean;
	}
}

const newThreadObject = () => {
	const now = new Date().toISOString()
	return {
		id: generateUuid(),
		createdAt: now,
		lastModified: now,
		messages: [],
		state: {
			currCheckpointIdx: null,
			stagingSelections: [],
			focusedMessageIdx: undefined,
			linksOfMessageIdx: {},
		},
		filesWithUserChanges: new Set()
	} satisfies ThreadType
}






// IChatThreadService の interface / decorator は循環 import を避けるため
// chatThreadServiceInterface.ts に分離してある (理由はそのファイルのコメント参照)。
// 既存の import 元を壊さないよう、ここから再 export しておく。
export { IChatThreadService };
/** 「続ける」で送る指示 (チャットには「続ける」とだけ出す) */
const CONTINUE_AFTER_ERROR_PROMPT = 'さっきの返答はエラーで途中で止まりました。ここまでの会話・途中までの返答・ツールの結果を踏まえて、最初からやり直さずに止まったところから続けてください。終わった手順は繰り返さないでください。'

class ChatThreadService extends Disposable implements IChatThreadService {
	_serviceBrand: undefined;

	// this fires when the current thread changes at all (a switch of currentThread, or a message added to it, etc)
	private readonly _onDidChangeCurrentThread = new Emitter<void>();
	readonly onDidChangeCurrentThread: Event<void> = this._onDidChangeCurrentThread.event;

	private readonly _onDidChangeStreamState = new Emitter<{ threadId: string }>();
	readonly onDidChangeStreamState: Event<{ threadId: string }> = this._onDidChangeStreamState.event;

	readonly streamState: ThreadStreamState = {}
	state: ThreadsState // allThreads is persisted, currentThread is not

	// non-persisted: which FeatureName's model selection to use for a thread's currently-running agent loop
	// (eg. 'ErrorFix' when the run was started from "Fix with Agent"). Cleared whenever a plain user message is sent.
	private readonly _threadRunFeatureOverride: Record<string, FeatureName | undefined> = {}

	// used in checkpointing
	// private readonly _userModifiedFilesToCheckInCheckpoints = new LRUCache<string, null>(50)



	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IVoidModelService private readonly _voidModelService: IVoidModelService,
		@ILLMMessageService private readonly _llmMessageService: ILLMMessageService,
		@IToolsService private readonly _toolsService: IToolsService,
		@IVoidSettingsService private readonly _settingsService: IVoidSettingsService,
		@ILanguageFeaturesService private readonly _languageFeaturesService: ILanguageFeaturesService,
		@IMetricsService private readonly _metricsService: IMetricsService,
		@IEditCodeService private readonly _editCodeService: IEditCodeService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IConvertToLLMMessageService private readonly _convertToLLMMessagesService: IConvertToLLMMessageService,
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IDirectoryStrService private readonly _directoryStringService: IDirectoryStrService,
		@IFileService private readonly _fileService: IFileService,
		@IMCPService private readonly _mcpService: IMCPService,
		@ISkillService private readonly _skillService: ISkillService,
		@IObsidianService private readonly _obsidianService: IObsidianService,
		@IAgentWorkspaceService private readonly _agentWorkspaceService: IAgentWorkspaceService,
		@IRemoteSessionSyncService private readonly _remoteSessionSyncService: IRemoteSessionSyncService,
		@IDialogService private readonly _dialogService: IDialogService,
	) {
		super()
		this.state = { allThreads: {}, currentThreadId: null as unknown as string } // default state

		const readThreads = this._readAllThreads() || {}

		const allThreads = readThreads
		this.state = {
			allThreads: allThreads,
			currentThreadId: null as unknown as string, // gets set in startNewThread()
		}

		// always be in a thread
		this.openNewThread()

		// Register file operation handler for Division API
		// When the main process sends file operations via IPC, apply them through the editor
		this._llmMessageService.registerFileOperationHandler(async (operations) => {
			for (const op of operations) {
				try {
					const uri = URI.file(op.filePath);

					if (op.action === 'edit' && op.searchReplaceBlocks) {
						// EDIT: Apply search/replace blocks through editCodeService for diff highlighting.
						// 自動 accept はしない: 追加行 (緑) / 削除行 (赤) の diff をエディタ上に
						// 残し、ユーザーが内容を確認してから明示的に Accept / Reject できるように
						// する。 「変更されたファイル」バーから一括承諾も可能。
						await this._voidModelService.initializeModel(uri);
						await this._editCodeService.callBeforeApplyOrEdit(uri);
						this._editCodeService.instantlyApplySearchReplaceBlocks({
							uri,
							searchReplaceBlocks: op.searchReplaceBlocks,
						});
						// 緑 / 赤の diff ハイライトはエディタ表示中のファイルにしか乗らない。
						// 該当ファイルをエディタで開いておき、コードの画面に移れば必ず差分を見られるようにする
						// (エージェントの画面を見ている最中なら、画面は切り替えずに裏で開く)。
						try {
							await this._agentWorkspaceService.openEditorInBackground({ resource: uri, options: { pinned: false } });
						} catch (openErr) {
							console.warn(`[FileOperation] failed to reveal edited file ${op.filePath}:`, openErr);
						}
						console.log(`[FileOperation] Applied editor edit (pending accept): ${op.filePath}`);
					} else if (op.action === 'create') {
						// CREATE / OVERWRITE: route through editCodeService so the change is
						// tracked as a diffZone. If the file doesn't exist yet, create an empty
						// one first so the model can be initialized.
						// edit と同様、自動 accept はしないでユーザーに緑/赤 diff を見せる。
						const exists = await this._fileService.exists(uri);
						if (!exists) {
							try {
								await this._fileService.createFolder(URI.joinPath(uri, '..'));
								await this._fileService.createFile(uri);
							} catch (createErr) {
								console.error(`[FileOperation] Failed to create file ${op.filePath}:`, createErr);
								continue;
							}
						}
						await this._voidModelService.initializeModel(uri);
						await this._editCodeService.callBeforeApplyOrEdit(uri);
						this._editCodeService.instantlyRewriteFile({
							uri,
							newContent: op.content ?? '',
						});
						try {
							await this._agentWorkspaceService.openEditorInBackground({ resource: uri, options: { pinned: false } });
						} catch (openErr) {
							console.warn(`[FileOperation] failed to reveal created/overwritten file ${op.filePath}:`, openErr);
						}
						console.log(`[FileOperation] Applied create/overwrite (pending accept): ${op.filePath}`);
					}
				} catch (err) {
					console.error(`[FileOperation] Error processing ${op.action} for ${op.filePath}:`, err);
				}
			}
		});

		this._llmMessageService.registerCommandOperationHandler(async (commands) => {
			const threadId = this.state.currentThreadId;
			if (!threadId) return;

			for (const cmd of commands) {
				try {
					const toolId = generateUuid();
					const toolName = 'run_command';
					const unvalidatedToolParams = { command: cmd.command };

					// Division API が発行したコマンド。ターミナルの自動承認がオンで、かつ危険なコマンド
					// (commandRisk.ts) でなければそのまま実行する。それ以外は実行前にダイアログで確認する。
					// (チャットの承認 UI は承認後に LLM へ再リクエストするので、Division のコマンドには使わない)
					const riskReason = highRiskCommandReason(cmd.command);
					const autoApprove = !!this._settingsService.state.globalSettings.autoApprove['terminal'];
					if (riskReason || !autoApprove) {
						const { confirmed } = await this._dialogService.confirm({
							type: riskReason ? 'warning' : 'question',
							message: riskReason ? `Division が危険な可能性のあるコマンドを実行しようとしています (${riskReason})` : 'Division がコマンドを実行しようとしています',
							detail: cmd.command,
							primaryButton: '実行する',
							cancelButton: '実行しない',
						});
						if (!confirmed) {
							this._notificationService.notify({ severity: Severity.Info, message: `コマンドを実行しませんでした: ${cmd.command}` });
							continue;
						}
					}

					let validatedParams: BuiltinToolCallParams['run_command'];
					try {
						validatedParams = this._toolsService.validateParams['run_command'](unvalidatedToolParams);
					} catch (validationErr) {
						console.error(`[CommandOperation] Failed to validate command "${cmd.command}":`, validationErr);
						continue;
					}

					const { interrupted } = await this._runToolCall(threadId, toolName, toolId, undefined, {
						preapproved: true,
						unvalidatedToolParams,
						validatedParams,
					});

					const currentStreamState = this.streamState[threadId];
					if (currentStreamState?.isRunning === 'tool' && currentStreamState.toolInfo.id === toolId) {
						this._setStreamState(threadId, undefined);
						if (!interrupted) this._addUserCheckpoint({ threadId });
					}

				} catch (err) {
					console.error(`[CommandOperation] Error starting command ${cmd.command}:`, err);
				}
			}
		});

		// keep track of user-modified files
		// const disposablesOfModelId: { [modelId: string]: IDisposable[] } = {}
		// this._register(
		// 	this._modelService.onModelAdded(e => {
		// 		if (!(e.id in disposablesOfModelId)) disposablesOfModelId[e.id] = []
		// 		disposablesOfModelId[e.id].push(
		// 			e.onDidChangeContent(() => { this._userModifiedFilesToCheckInCheckpoints.set(e.uri.fsPath, null) })
		// 		)
		// 	})
		// )
		// this._register(this._modelService.onModelRemoved(e => {
		// 	if (!(e.id in disposablesOfModelId)) return
		// 	disposablesOfModelId[e.id].forEach(d => d.dispose())
		// }))

	}

	async focusCurrentChat() {
		const threadId = this.state.currentThreadId
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		const s = await thread.state.mountedInfo?.whenMounted
		if (!this.isCurrentlyFocusingMessage()) {
			s?.textAreaRef.current?.focus()
		}
	}
	async blurCurrentChat() {
		const threadId = this.state.currentThreadId
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		const s = await thread.state.mountedInfo?.whenMounted
		if (!this.isCurrentlyFocusingMessage()) {
			s?.textAreaRef.current?.blur()
		}
	}



	dangerousSetState = (newState: ThreadsState) => {
		this.state = newState
		this._onDidChangeCurrentThread.fire()
	}
	resetState = () => {
		this.state = { allThreads: {}, currentThreadId: null as unknown as string } // see constructor
		this.openNewThread()
		this._onDidChangeCurrentThread.fire()
	}

	// !!! this is important for properly restoring URIs from storage
	// should probably re-use code from void/src/vs/base/common/marshalling.ts instead. but this is simple enough
	private _convertThreadDataFromStorage(threadsStr: string): ChatThreads {
		return JSON.parse(threadsStr, (key, value) => {
			if (value && typeof value === 'object' && value.$mid === 1) { // $mid is the MarshalledId. $mid === 1 means it is a URI
				return URI.from(value); // TODO URI.revive instead of this?
			}
			return value;
		});
	}

	private _readAllThreads(): ChatThreads | null {
		const threadsStr = this._storageService.get(THREAD_STORAGE_KEY, StorageScope.APPLICATION);
		if (!threadsStr) {
			return null
		}
		const threads = this._convertThreadDataFromStorage(threadsStr);

		return threads
	}

	private _storeAllThreads(threads: ChatThreads) {
		// browser_use のスクリーンショット (JPEG の data URL) は表示中のセッションでだけ使い、保存しない
		// (1 枚あたり数十 KB あり、スレッドの保存データが際限なく大きくなるため)
		const serializedThreads = JSON.stringify(threads, (key, value) =>
			key === 'screenshot' && typeof value === 'string' && value.startsWith('data:image/') ? null : value
		);
		this._storageService.store(
			THREAD_STORAGE_KEY,
			serializedThreads,
			StorageScope.APPLICATION,
			StorageTarget.USER
		);
	}


	// this should be the only place this.state = ... appears besides constructor
	private _setState(state: Partial<ThreadsState>, doNotRefreshMountInfo?: boolean) {
		const newState = {
			...this.state,
			...state
		}

		this.state = newState

		this._onDidChangeCurrentThread.fire()


		// if we just switched to a thread, update its current stream state if it's not streaming to possibly streaming
		const threadId = newState.currentThreadId
		const streamState = this.streamState[threadId]
		if (streamState?.isRunning === undefined && !streamState?.error) {

			// set streamState
			const messages = newState.allThreads[threadId]?.messages
			const lastMessage = messages && messages[messages.length - 1]
			// if awaiting user but stream state doesn't indicate it (happens if restart Void)
			if (lastMessage && lastMessage.role === 'tool' && lastMessage.type === 'tool_request')
				this._setStreamState(threadId, { isRunning: 'awaiting_user', })

			// if flow_review pending but stream state doesn't indicate it (happens if restart Void)
			if (lastMessage && lastMessage.role === 'flow_review' && lastMessage.status === 'pending')
				this._setStreamState(threadId, { isRunning: 'awaiting_user', })
			if (lastMessage && lastMessage.role === 'workflow_review' && lastMessage.status === 'pending')
				this._setStreamState(threadId, { isRunning: 'awaiting_user', })

			// if running now but stream state doesn't indicate it (happens if restart Void), cancel that last tool
			if (lastMessage && lastMessage.role === 'tool' && lastMessage.type === 'running_now') {

				this._updateLatestTool(threadId, { role: 'tool', type: 'rejected', content: lastMessage.content, id: lastMessage.id, rawParams: lastMessage.rawParams, result: null, name: lastMessage.name, params: lastMessage.params, mcpServerName: lastMessage.mcpServerName })
			}

		}


		// if we did not just set the state to true, set mount info
		if (doNotRefreshMountInfo) return

		let whenMountedResolver: (w: WhenMounted) => void
		const whenMountedPromise = new Promise<WhenMounted>((res) => whenMountedResolver = res)

		this._setThreadState(threadId, {
			mountedInfo: {
				whenMounted: whenMountedPromise,
				mountedIsResolvedRef: { current: false },
				_whenMountedResolver: (w: WhenMounted) => {
					whenMountedResolver(w)
					const mountInfo = this.state.allThreads[threadId]?.state.mountedInfo
					if (mountInfo) mountInfo.mountedIsResolvedRef.current = true
				},
			}
		}, true) // do not trigger an update



	}


	private _setStreamState(threadId: string, state: ThreadStreamState[string]) {
		this.streamState[threadId] = state
		this._onDidChangeStreamState.fire({ threadId })
	}


	// ---------- streaming ----------



	private _currentModelSelectionProps = (threadId: string) => {
		// these settings should not change throughout the loop (eg anthropic breaks if you change its thinking mode and it's using tools)
		const featureName: FeatureName = this._threadRunFeatureOverride[threadId] ?? 'Chat'
		const chosen = this._settingsService.state.modelSelectionOfFeature[featureName]
		// コスト調整が有効なチャットは、モデルも Division がステップごとに自動で選ぶ
		const modelSelection: typeof chosen = featureName === 'Chat' && this._settingsService.state.globalSettings.divisionAutoRouting
			? { providerName: 'divisionAPI', modelName: 'division-orchestrator' }
			: chosen
		const modelSelectionOptions = modelSelection ? this._settingsService.state.optionsOfModelSelection[featureName][modelSelection.providerName]?.[modelSelection.modelName] : undefined
		return { modelSelection, modelSelectionOptions }
	}



	private _swapOutLatestStreamingToolWithResult = (threadId: string, tool: ChatMessage & { role: 'tool' }) => {
		const messages = this.state.allThreads[threadId]?.messages
		if (!messages) return false
		const lastMsg = messages[messages.length - 1]
		if (!lastMsg) return false

		if (lastMsg.role === 'tool' && lastMsg.type !== 'invalid_params') {
			this._editMessageInThread(threadId, messages.length - 1, tool)
			return true
		}
		return false
	}
	private _updateLatestTool = (threadId: string, tool: ChatMessage & { role: 'tool' }) => {
		const swapped = this._swapOutLatestStreamingToolWithResult(threadId, tool)
		if (swapped) return
		this._addMessageToThread(threadId, tool)
	}

	approveLatestToolRequest(threadId: string) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return // should never happen

		const lastMsg = thread.messages[thread.messages.length - 1]
		if (!(lastMsg.role === 'tool' && lastMsg.type === 'tool_request')) return // should never happen

		const callThisToolFirst: ToolMessage<ToolName> = lastMsg

		this._wrapRunAgentToNotify(
			this._runChatAgent({ callThisToolFirst, threadId, ...this._currentModelSelectionProps(threadId) })
			, threadId
		)
	}
	rejectLatestToolRequest(threadId: string) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return // should never happen

		const lastMsg = thread.messages[thread.messages.length - 1]

		let params: ToolCallParams<ToolName>
		if (lastMsg.role === 'tool' && lastMsg.type !== 'invalid_params') {
			params = lastMsg.params
		}
		else return

		const { name, id, rawParams, mcpServerName } = lastMsg

		const errorMessage = this.toolErrMsgs.rejected
		this._updateLatestTool(threadId, { role: 'tool', type: 'rejected', params: params, name: name, content: errorMessage, result: null, id, rawParams, mcpServerName })
		this._setStreamState(threadId, undefined)
	}

	async approveFlowReview(threadId: string, editedOutputs?: Array<{ mdFileName: string; mdContent: string }>) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		const lastMsg = thread.messages[thread.messages.length - 1]
		if (!(lastMsg.role === 'flow_review' && lastMsg.status === 'pending')) return

		// The review keeps showing what was approved: the edited content, not the role's first draft.
		const editedOf = (name: string) => editedOutputs?.find(e => e.mdFileName === name)?.mdContent
		this._editMessageInThread(threadId, thread.messages.length - 1, {
			...lastMsg,
			status: 'approved',
			mdContent: editedOf(lastMsg.mdFileName) ?? lastMsg.mdContent,
			...(lastMsg.allFlowOutputs ? { allFlowOutputs: lastMsg.allFlowOutputs.map(o => ({ ...o, mdContent: editedOf(o.mdFileName) ?? o.mdContent })) } : {}),
		})

		// Update orchestration state file via IPC — must complete before resuming
		await this._llmMessageService.approveOrchestration(editedOutputs)

		// Resume the stream directly without adding a visible user message
		this._setThreadState(threadId, { currCheckpointIdx: null })
		this._wrapRunAgentToNotify(
			this._runChatAgent({ threadId, ...this._currentModelSelectionProps(threadId) }),
			threadId,
		)
	}

	private _pendingWorkflowReview(threadId: string) {
		const thread = this.state.allThreads[threadId]
		const lastIdx = thread ? thread.messages.length - 1 : -1
		const lastMsg = thread?.messages[lastIdx]
		return lastMsg && lastMsg.role === 'workflow_review' && lastMsg.status === 'pending' ? { lastMsg, lastIdx } : null
	}

	private _resumeAfterWorkflowReview(threadId: string) {
		this._setThreadState(threadId, { currCheckpointIdx: null })
		this._wrapRunAgentToNotify(
			this._runChatAgent({ threadId, ...this._currentModelSelectionProps(threadId) }),
			threadId,
		)
	}

	async approveWorkflowReview(threadId: string, workflow?: import('../common/divisionWorkflow.js').DivisionWorkflow) {
		const pending = this._pendingWorkflowReview(threadId)
		if (!pending) return
		this._editMessageInThread(threadId, pending.lastIdx, { ...pending.lastMsg, status: 'approved', ...(workflow ? { approvedWorkflow: workflow } : {}) })
		// The main process reads the decision from the orchestration state file, so it must be written before resuming.
		await this._llmMessageService.approveOrchestration(undefined, { action: 'approve', ...(workflow ? { workflow } : {}) })
		this._resumeAfterWorkflowReview(threadId)
	}

	async reviseWorkflowReview(threadId: string, feedback: string) {
		const pending = this._pendingWorkflowReview(threadId)
		if (!pending || !feedback.trim()) return
		this._editMessageInThread(threadId, pending.lastIdx, { ...pending.lastMsg, status: 'revised', feedback: feedback.trim() })
		await this._llmMessageService.approveOrchestration(undefined, { action: 'revise', feedback: feedback.trim() })
		this._resumeAfterWorkflowReview(threadId)
	}

	rejectWorkflowReview(threadId: string) {
		const pending = this._pendingWorkflowReview(threadId)
		if (!pending) return
		this._editMessageInThread(threadId, pending.lastIdx, { ...pending.lastMsg, status: 'rejected' })
		this._setStreamState(threadId, undefined)
		this._addUserCheckpoint({ threadId })
	}

	rejectFlowReview(threadId: string) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		const lastMsg = thread.messages[thread.messages.length - 1]
		if (!(lastMsg.role === 'flow_review' && lastMsg.status === 'pending')) return

		// Update the flow_review message status to 'rejected'
		this._editMessageInThread(threadId, thread.messages.length - 1, { ...lastMsg, status: 'rejected' })

		// Clear the orchestration state file
		this._setStreamState(threadId, undefined)
		this._addUserCheckpoint({ threadId })
	}

	private _computeMCPServerOfToolName = (toolName: string) => {
		return this._mcpService.getMCPTools()?.find(t => t.name === toolName)?.mcpServerName
			?? this._skillService.getSkillTools()?.find(t => t.name === toolName)?.mcpServerName
			?? this._obsidianService.getObsidianTools()?.find(t => t.name === toolName)?.mcpServerName
	}

	async abortRunning(threadId: string) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return // should never happen

		// add assistant message
		if (this.streamState[threadId]?.isRunning === 'LLM') {
			const { displayContentSoFar, reasoningSoFar, toolCallSoFar, reasoningStartMs, reasoningEndMs } = this.streamState[threadId].llmInfo
			let reasoningDuration: number | undefined = undefined;
			if (reasoningStartMs && !reasoningEndMs) {
				reasoningDuration = (Date.now() - reasoningStartMs) / 1000;
			} else if (reasoningStartMs && reasoningEndMs) {
				reasoningDuration = (reasoningEndMs - reasoningStartMs) / 1000;
			}
			this._addMessageToThread(threadId, { role: 'assistant', displayContent: displayContentSoFar, reasoning: reasoningSoFar, anthropicReasoning: null, reasoningDuration })
			if (toolCallSoFar) this._addMessageToThread(threadId, { role: 'interrupted_streaming_tool', name: toolCallSoFar.name, mcpServerName: this._computeMCPServerOfToolName(toolCallSoFar.name) })
		}
		// add tool that's running
		else if (this.streamState[threadId]?.isRunning === 'tool') {
			const { toolName, toolParams, id, content: content_, rawParams, mcpServerName } = this.streamState[threadId].toolInfo
			const content = content_ || this.toolErrMsgs.interrupted
			this._updateLatestTool(threadId, { role: 'tool', name: toolName, params: toolParams, id, content, rawParams, type: 'rejected', result: null, mcpServerName })
		}
		// reject the tool for the user if relevant
		else if (this.streamState[threadId]?.isRunning === 'awaiting_user') {
			this.rejectLatestToolRequest(threadId)
		}
		else if (this.streamState[threadId]?.isRunning === 'idle') {
			// do nothing
		}

		this._addUserCheckpoint({ threadId })

		// interrupt any effects
		const interrupt = await this.streamState[threadId]?.interrupt
		if (typeof interrupt === 'function')
			interrupt()


		this._setStreamState(threadId, undefined)
	}



	private readonly toolErrMsgs = {
		rejected: 'Tool call was rejected by the user.',
		interrupted: 'Tool call was interrupted by the user.',
		errWhenStringifying: (error: any) => `Tool call succeeded, but there was an error stringifying the output.\n${getErrorMessage(error)}`
	}


	// private readonly _currentlyRunningToolInterruptor: { [threadId: string]: (() => void) | undefined } = {}

	// 実行中リクエストの requestId / provider を追跡。user が「途中で乱入」したときに
	// abort ではなく interject を投げる判定に使う（divisionAPI のみ interject 対応）。
	private readonly _currentLLMRequestOfThread: { [threadId: string]: { requestId: string; providerName: string } | undefined } = {}


	// returns true when the tool call is waiting for user approval
	private _runToolCall = async (
		threadId: string,
		toolName: ToolName,
		toolId: string,
		mcpServerName: string | undefined,
		opts: { preapproved: true, unvalidatedToolParams: RawToolParamsObj, validatedParams: ToolCallParams<ToolName> } | { preapproved: false, unvalidatedToolParams: RawToolParamsObj },
	): Promise<{ awaitingUserApproval?: boolean, interrupted?: boolean }> => {

		// compute these below
		let toolParams: ToolCallParams<ToolName>
		let toolResult: ToolResult<ToolName>
		let toolResultStr: string

		// Check if it's a built-in tool
		const isBuiltInTool = isABuiltinToolName(toolName)
		// Skills are local, read-only, and don't need approval (they only load instructions into context)
		const isSkillTool = !isBuiltInTool && !!this._skillService.getSkillTools()?.some(t => t.name === toolName)
		// Obsidian tools only read Markdown out of the vault the user connected, so like skills they don't need approval
		const isObsidianTool = !isBuiltInTool && !isSkillTool && !!this._obsidianService.getObsidianTools()?.some(t => t.name === toolName)


		if (!opts.preapproved) { // skip this if pre-approved
			// 1. validate tool params
			try {
				if (isBuiltInTool) {
					const params = this._toolsService.validateParams[toolName](opts.unvalidatedToolParams)
					toolParams = params
				}
				else {
					toolParams = opts.unvalidatedToolParams
				}
			}
			catch (error) {
				const errorMessage = getErrorMessage(error)
				this._addMessageToThread(threadId, { role: 'tool', type: 'invalid_params', rawParams: opts.unvalidatedToolParams, result: null, name: toolName, content: errorMessage, id: toolId, mcpServerName })
				return {}
			}
			// once validated, add checkpoint for edit
			if (toolName === 'edit_file') { this._addToolEditCheckpoint({ threadId, uri: (toolParams as BuiltinToolCallParams['edit_file']).uri }) }
			if (toolName === 'rewrite_file') { this._addToolEditCheckpoint({ threadId, uri: (toolParams as BuiltinToolCallParams['rewrite_file']).uri }) }
			if (toolName === 'apply_patch') {
				// One checkpoint covering every existing file the patch touches, so the edit can be undone as a whole.
				const uris = Object.values((toolParams as BuiltinToolCallParams['apply_patch']).uriOfPath)
				for (const uri of uris) { await this._voidModelService.initializeModel(uri) }
				this._addToolEditCheckpointForUris({ threadId, uris })
			}

			// 2. if tool requires approval, break from the loop, awaiting approval

			const approvalType = isBuiltInTool ? approvalTypeOfBuiltinToolName[toolName] : isSkillTool || isObsidianTool ? undefined : 'MCP tools'
			if (approvalType) {
				// Commands that delete a lot, escalate, rewrite shared history or send data out always wait for the user.
				const command = approvalType === 'terminal' && typeof (toolParams as { command?: unknown }).command === 'string' ? (toolParams as { command: string }).command : ''
				const autoApprove = this._settingsService.state.globalSettings.autoApprove[approvalType] && !highRiskCommandReason(command)
				// add a tool_request because we use it for UI if a tool is loading (this should be improved in the future)
				this._addMessageToThread(threadId, { role: 'tool', type: 'tool_request', content: '(Awaiting user permission...)', result: null, name: toolName, params: toolParams, id: toolId, rawParams: opts.unvalidatedToolParams, mcpServerName })
				if (!autoApprove) {
					return { awaitingUserApproval: true }
				}
			}
		}
		else {
			toolParams = opts.validatedParams
		}






		// 3. call the tool
		// this._setStreamState(threadId, { isRunning: 'tool' }, 'merge')
		const runningTool = { role: 'tool', type: 'running_now', name: toolName, params: toolParams, content: '(value not received yet...)', result: null, id: toolId, rawParams: opts.unvalidatedToolParams, mcpServerName } as const
		this._updateLatestTool(threadId, runningTool)


		let interrupted = false
		let resolveInterruptor: (r: () => void) => void = () => { }
		const interruptorPromise = new Promise<() => void>(res => { resolveInterruptor = res })
		try {

			// set stream state
			this._setStreamState(threadId, { isRunning: 'tool', interrupt: interruptorPromise, toolInfo: { toolName, toolParams, id: toolId, content: 'interrupted...', rawParams: opts.unvalidatedToolParams, mcpServerName } })

			if (isBuiltInTool) {
				const { result, interruptTool } = await this._toolsService.callTool[toolName](toolParams as any)
				const interruptor = () => { interrupted = true; interruptTool?.() }
				resolveInterruptor(interruptor)

				toolResult = await result
			}
			else if (isSkillTool) {
				resolveInterruptor(() => { })
				toolResult = this._skillService.callSkillTool(toolName)
			}
			else if (isObsidianTool) {
				resolveInterruptor(() => { })
				toolResult = await this._obsidianService.callObsidianTool(toolName, toolParams as RawToolParamsObj)
			}
			else {
				const mcpTools = this._mcpService.getMCPTools()
				const mcpTool = mcpTools?.find(t => t.name === toolName)
				if (!mcpTool) { throw new Error(`MCP tool ${toolName} not found`) }

				resolveInterruptor(() => { })

				toolResult = (await this._mcpService.callMCPTool({
					serverName: mcpTool.mcpServerName ?? 'unknown_mcp_server',
					toolName: toolName,
					params: toolParams
				})).result
			}

			if (interrupted) { return { interrupted: true } } // the tool result is added where we interrupt, not here
		}
		catch (error) {
			resolveInterruptor(() => { }) // resolve for the sake of it
			if (interrupted) { return { interrupted: true } } // the tool result is added where we interrupt, not here

			const errorMessage = getErrorMessage(error)
			this._updateLatestTool(threadId, { role: 'tool', type: 'tool_error', params: toolParams, result: errorMessage, name: toolName, content: errorMessage, id: toolId, rawParams: opts.unvalidatedToolParams, mcpServerName })
			return {}
		}

		// 4. stringify the result to give to the LLM
		try {
			if (isBuiltInTool) {
				toolResultStr = this._toolsService.stringOfResult[toolName](toolParams as any, toolResult as any)
			}
			// For MCP tools, handle the result based on its type
			else {
				toolResultStr = this._mcpService.stringifyResult(toolResult as RawMCPToolCall)
			}
		} catch (error) {
			const errorMessage = this.toolErrMsgs.errWhenStringifying(error)
			this._updateLatestTool(threadId, { role: 'tool', type: 'tool_error', params: toolParams, result: errorMessage, name: toolName, content: errorMessage, id: toolId, rawParams: opts.unvalidatedToolParams, mcpServerName })
			return {}
		}

		// 5. add to history and keep going
		this._updateLatestTool(threadId, { role: 'tool', type: 'success', params: toolParams, result: toolResult, name: toolName, content: toolResultStr, id: toolId, rawParams: opts.unvalidatedToolParams, mcpServerName })
		return {}
	};




	private async _runChatAgent({
		threadId,
		modelSelection,
		modelSelectionOptions,
		callThisToolFirst,
	}: {
		threadId: string,
		modelSelection: ModelSelection | null,
		modelSelectionOptions: ModelSelectionOptions | undefined,

		callThisToolFirst?: ToolMessage<ToolName> & { type: 'tool_request' }
	}) {


		let interruptedWhenIdle = false
		const idleInterruptor = Promise.resolve(() => { interruptedWhenIdle = true })
		// _runToolCall does not need setStreamState({idle}) before it, but it needs it after it. (handles its own setStreamState)

		// above just defines helpers, below starts the actual function
		const { chatMode } = this._settingsService.state.globalSettings // should not change as we loop even if user changes it, so it goes here
		const { overridesOfModel } = this._settingsService.state

		let nMessagesSent = 0
		let shouldSendAnotherMessage = true
		let isRunningWhenEnd: IsRunningType = undefined

		// before enter loop, call tool
		if (callThisToolFirst) {
			const { interrupted } = await this._runToolCall(threadId, callThisToolFirst.name, callThisToolFirst.id, callThisToolFirst.mcpServerName, { preapproved: true, unvalidatedToolParams: callThisToolFirst.rawParams, validatedParams: callThisToolFirst.params })
			if (interrupted) {
				this._setStreamState(threadId, undefined)
				this._addUserCheckpoint({ threadId })

			}
		}
		this._setStreamState(threadId, { isRunning: 'idle', interrupt: 'not_needed' })  // just decorative, for clarity


		// tool use loop
		while (shouldSendAnotherMessage) {
			// false by default each iteration
			shouldSendAnotherMessage = false
			isRunningWhenEnd = undefined
			nMessagesSent += 1

			// スレッドが途中で削除された (deleteThread)。消えたスレッドのために次の依頼を送らない
			if (!this.state.allThreads[threadId]) {
				this._setStreamState(threadId, undefined)
				return
			}

			this._setStreamState(threadId, { isRunning: 'idle', interrupt: idleInterruptor })

			// Auto-compaction (as in Codex): summarize the conversation when it nears the context window.
			// A /compact typed while the agent was working is handled here, before the next model call.
			const forceCompaction = !!this._compactRequested[threadId]
			delete this._compactRequested[threadId]
			const compaction = await this._maybeCompactThread({ threadId, modelSelection, modelSelectionOptions, chatMode, force: forceCompaction })
			if (forceCompaction && compaction !== 'compacted' && compaction !== 'aborted') {
				this._notificationService.warn(this._manualCompactionBlocker(threadId, modelSelection) ?? 'ここまでの会話を要約できませんでした。そのまま作業を続けます。')
			}
			if (compaction === 'aborted' || interruptedWhenIdle) {
				this._setStreamState(threadId, undefined)
				return
			}
			if (compaction === 'compacted') this._setStreamState(threadId, { isRunning: 'idle', interrupt: idleInterruptor })

			const chatMessages = this.state.allThreads[threadId]?.messages ?? []
			const { messages, separateSystemMessage } = await this._convertToLLMMessagesService.prepareLLMChatMessages({
				chatMessages,
				modelSelection,
				chatMode
			})

			if (interruptedWhenIdle) {
				this._setStreamState(threadId, undefined)
				return
			}

			let shouldRetryLLM = true
			let nAttempts = 0
			while (shouldRetryLLM) {
				shouldRetryLLM = false
				nAttempts += 1

				type ResTypes =
					| { type: 'llmDone', toolCall?: RawToolCallObj, info: { fullText: string, fullReasoning: string, anthropicReasoning: AnthropicReasoning[] | null, reasoningDuration?: number }, flowReview?: import('../common/sendLLMMessageTypes.js').FlowReviewData, workflowReview?: import('../common/sendLLMMessageTypes.js').WorkflowReviewData }
					| { type: 'llmError', error?: { message: string; fullError: Error | null; } }
					| { type: 'llmAborted' }

				let resMessageIsDonePromise: (res: ResTypes) => void // resolves when user approves this tool use (or if tool doesn't require approval)
				const messageIsDonePromise = new Promise<ResTypes>((res, rej) => { resMessageIsDonePromise = res })

				const _currentProviderName = modelSelection?.providerName ?? '';
				const llmCancelToken = this._llmMessageService.sendLLMMessage({
					messagesType: 'chatMessages',
					chatMode,
					messages: messages,
					modelSelection,
					modelSelectionOptions,
					overridesOfModel,
					logging: { loggingName: `Chat - ${chatMode}`, loggingExtras: { threadId, nMessagesSent, chatMode } },
					separateSystemMessage: separateSystemMessage,
					onText: ({ fullText, fullReasoning, toolCall }) => {
						if (!reasoningStartMs && fullReasoning) {
							reasoningStartMs = Date.now()
						}
						// If fullText starts accumulating after reasoning started, we found the end
						if (reasoningStartMs && !reasoningEndMs && fullText) {
							reasoningEndMs = Date.now()
						}
						this._setStreamState(threadId, { isRunning: 'LLM', llmInfo: { displayContentSoFar: fullText, reasoningSoFar: fullReasoning, toolCallSoFar: toolCall ?? null, reasoningStartMs, reasoningEndMs }, interrupt: Promise.resolve(() => { if (llmCancelToken) this._llmMessageService.abort(llmCancelToken) }) })
					},
					onFinalMessage: async ({ fullText, fullReasoning, toolCall, anthropicReasoning, flowReview, workflowReview, }) => {
						// Fallback if we have reasoning but never hit fullText
						if (reasoningStartMs && !reasoningEndMs) {
							reasoningEndMs = Date.now()
						}
						let reasoningDuration: number | undefined = undefined;
						if (reasoningStartMs && reasoningEndMs) {
							reasoningDuration = (reasoningEndMs - reasoningStartMs) / 1000;
						}
						resMessageIsDonePromise({ type: 'llmDone', toolCall, info: { fullText, fullReasoning, anthropicReasoning, reasoningDuration }, flowReview, workflowReview }) // resolve with tool calls
					},
					onError: async (error) => {
						resMessageIsDonePromise({ type: 'llmError', error: error })
					},
					onAbort: () => {
						// stop the loop to free up the promise, but don't modify state (already handled by whatever stopped it)
						resMessageIsDonePromise({ type: 'llmAborted' })
						this._metricsService.capture('Agent Loop Done (Aborted)', { nMessagesSent, chatMode })
					},
				})

				// mark as streaming
				if (!llmCancelToken) {
					this._setStreamState(threadId, { isRunning: undefined, error: { message: 'There was an unexpected error when sending your chat message.', fullError: null } })
					break
				}
				this._currentLLMRequestOfThread[threadId] = { requestId: llmCancelToken, providerName: _currentProviderName }

				let reasoningStartMs: number | undefined = undefined;
				let reasoningEndMs: number | undefined = undefined;

				this._setStreamState(threadId, { isRunning: 'LLM', llmInfo: { displayContentSoFar: '', reasoningSoFar: '', toolCallSoFar: null }, interrupt: Promise.resolve(() => this._llmMessageService.abort(llmCancelToken)) })
				const llmRes = await messageIsDonePromise // wait for message to complete

				// if something else started running in the meantime
				if (this.streamState[threadId]?.isRunning !== 'LLM') {
					// console.log('Chat thread interrupted by a newer chat thread', this.streamState[threadId]?.isRunning)
					return
				}

				// リクエスト完了（成功/失敗/中断いずれも）したので currentLLMRequest を解除
				this._currentLLMRequestOfThread[threadId] = undefined

				// llm res aborted
				if (llmRes.type === 'llmAborted') {
					this._setStreamState(threadId, undefined)
					return
				}
				// llm res error
				else if (llmRes.type === 'llmError') {
					// error, should retry
					if (nAttempts < CHAT_RETRIES) {
						shouldRetryLLM = true
						this._setStreamState(threadId, { isRunning: 'idle', interrupt: idleInterruptor })
						await timeout(RETRY_DELAY)
						if (interruptedWhenIdle) {
							this._setStreamState(threadId, undefined)
							return
						}
						else
							continue // retry
					}
					// error, but too many attempts
					else {
						const { error } = llmRes
						const { displayContentSoFar, reasoningSoFar, toolCallSoFar, reasoningStartMs, reasoningEndMs } = this.streamState[threadId].llmInfo
						let reasoningDuration: number | undefined = undefined;
						if (reasoningStartMs && !reasoningEndMs) {
							reasoningDuration = (Date.now() - reasoningStartMs) / 1000;
						} else if (reasoningStartMs && reasoningEndMs) {
							reasoningDuration = (reasoningEndMs - reasoningStartMs) / 1000;
						}
						this._addMessageToThread(threadId, { role: 'assistant', displayContent: displayContentSoFar, reasoning: reasoningSoFar, anthropicReasoning: null, reasoningDuration })
						if (toolCallSoFar) this._addMessageToThread(threadId, { role: 'interrupted_streaming_tool', name: toolCallSoFar.name, mcpServerName: this._computeMCPServerOfToolName(toolCallSoFar.name) })

						this._setStreamState(threadId, { isRunning: undefined, error })
						this._addUserCheckpoint({ threadId })
						return
					}
				}

				// llm res success
				const { toolCall, info } = llmRes

				this._addMessageToThread(threadId, { role: 'assistant', displayContent: info.fullText, reasoning: info.fullReasoning, anthropicReasoning: info.anthropicReasoning, reasoningDuration: info.reasoningDuration })

				// Workflow review: the leader's plan as a workflow diagram; pause until the user answers it
				if (llmRes.workflowReview) {
					const wr = llmRes.workflowReview;
					this._addMessageToThread(threadId, {
						role: 'workflow_review',
						workflow: wr.workflow,
						filePath: wr.filePath,
						input: wr.input,
						...(wr.leader ? { leader: wr.leader } : {}),
						status: 'pending',
					})
					isRunningWhenEnd = 'awaiting_user'
					break
				}

				// Flow review: if Division API sent flowReview data, add a flow_review message and pause for user approval
				if (llmRes.flowReview) {
					const fr = llmRes.flowReview;
					this._addMessageToThread(threadId, {
						role: 'flow_review',
						flowRole: fr.flowRole,
						mdFileName: fr.mdFileName,
						mdFilePath: fr.mdFilePath,
						mdContent: fr.mdContent,
						sessionId: fr.sessionId,
						completedTaskIndex: fr.completedTaskIndex,
						totalTasks: fr.totalTasks,
						status: 'pending',
						allFlowOutputs: fr.allFlowOutputs,
					})
					isRunningWhenEnd = 'awaiting_user'
					// Do not continue the tool call loop — wait for user review
					break
				}

				this._setStreamState(threadId, { isRunning: 'idle', interrupt: 'not_needed' }) // just decorative for clarity

				// call tool if there is one
				if (toolCall) {
					const mcpTools = this._mcpService.getMCPTools()
					const mcpTool = mcpTools?.find(t => t.name === toolCall.name)
					const skillTool = this._skillService.getSkillTools()?.find(t => t.name === toolCall.name)
					const obsidianTool = this._obsidianService.getObsidianTools()?.find(t => t.name === toolCall.name)

					const { awaitingUserApproval, interrupted } = await this._runToolCall(threadId, toolCall.name, toolCall.id, mcpTool?.mcpServerName ?? skillTool?.mcpServerName ?? obsidianTool?.mcpServerName, { preapproved: false, unvalidatedToolParams: toolCall.rawParams })
					if (interrupted) {
						this._setStreamState(threadId, undefined)
						return
					}
					if (awaitingUserApproval) { isRunningWhenEnd = 'awaiting_user' }
					else { shouldSendAnotherMessage = true }

					this._setStreamState(threadId, { isRunning: 'idle', interrupt: 'not_needed' }) // just decorative, for clarity
				}

			} // end while (attempts)
		} // end while (send message)

		// if awaiting user approval, keep isRunning true, else end isRunning
		this._setStreamState(threadId, { isRunning: isRunningWhenEnd })

		// add checkpoint before the next user message
		if (!isRunningWhenEnd) this._addUserCheckpoint({ threadId })

		// capture number of messages sent
		this._metricsService.capture('Agent Loop Done', { nMessagesSent, chatMode })
	}


	private _addCheckpoint(threadId: string, checkpoint: CheckpointEntry) {
		this._addMessageToThread(threadId, checkpoint)
		// // update latest checkpoint idx to the one we just added
		// const newThread = this.state.allThreads[threadId]
		// if (!newThread) return // should never happen
		// const currCheckpointIdx = newThread.messages.length - 1
		// this._setThreadState(threadId, { currCheckpointIdx: currCheckpointIdx })
	}



	private _editMessageInThread(threadId: string, messageIdx: number, newMessage: ChatMessage,) {
		const { allThreads } = this.state
		const oldThread = allThreads[threadId]
		if (!oldThread) return // should never happen
		// update state and store it
		const newThreads = {
			...allThreads,
			[oldThread.id]: {
				...oldThread,
				lastModified: new Date().toISOString(),
				messages: [
					...oldThread.messages.slice(0, messageIdx),
					newMessage,
					...oldThread.messages.slice(messageIdx + 1, Infinity),
				],
			}
		}
		this._storeAllThreads(newThreads)
		this._setState({ allThreads: newThreads }) // the current thread just changed (it had a message added to it)
	}


	private _getCheckpointInfo = (checkpointMessage: ChatMessage & { role: 'checkpoint' }, fsPath: string, opts: { includeUserModifiedChanges: boolean }) => {
		const voidFileSnapshot = checkpointMessage.voidFileSnapshotOfURI ? checkpointMessage.voidFileSnapshotOfURI[fsPath] ?? null : null
		if (!opts.includeUserModifiedChanges) { return { voidFileSnapshot, } }

		const userModifiedVoidFileSnapshot = fsPath in checkpointMessage.userModifications.voidFileSnapshotOfURI ? checkpointMessage.userModifications.voidFileSnapshotOfURI[fsPath] ?? null : null
		return { voidFileSnapshot: userModifiedVoidFileSnapshot ?? voidFileSnapshot, }
	}

	private _computeNewCheckpointInfo({ threadId }: { threadId: string }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		const lastCheckpointIdx = findLastIdx(thread.messages, (m) => m.role === 'checkpoint') ?? -1
		if (lastCheckpointIdx === -1) return

		const voidFileSnapshotOfURI: { [fsPath: string]: VoidFileSnapshot | undefined } = {}

		// add a change for all the URIs in the checkpoint history
		const { lastIdxOfURI } = this._getCheckpointsBetween({ threadId, loIdx: 0, hiIdx: lastCheckpointIdx, }) ?? {}
		for (const fsPath in lastIdxOfURI ?? {}) {
			const { model } = this._voidModelService.getModelFromFsPath(fsPath)
			if (!model) continue
			const checkpoint2 = thread.messages[lastIdxOfURI[fsPath]] || null
			if (!checkpoint2) continue
			if (checkpoint2.role !== 'checkpoint') continue
			const res = this._getCheckpointInfo(checkpoint2, fsPath, { includeUserModifiedChanges: false })
			if (!res) continue
			const { voidFileSnapshot: oldVoidFileSnapshot } = res

			// if there was any change to the str or diffAreaSnapshot, update. rough approximation of equality, oldDiffAreasSnapshot === diffAreasSnapshot is not perfect
			const voidFileSnapshot = this._editCodeService.getVoidFileSnapshot(URI.file(fsPath))
			if (oldVoidFileSnapshot === voidFileSnapshot) continue
			voidFileSnapshotOfURI[fsPath] = voidFileSnapshot
		}

		// // add a change for all user-edited files (that aren't in the history)
		// for (const fsPath of this._userModifiedFilesToCheckInCheckpoints.keys()) {
		// 	if (fsPath in lastIdxOfURI) continue // if already visisted, don't visit again
		// 	const { model } = this._voidModelService.getModelFromFsPath(fsPath)
		// 	if (!model) continue
		// 	currStrOfFsPath[fsPath] = model.getValue(EndOfLinePreference.LF)
		// }

		return { voidFileSnapshotOfURI }
	}


	private _addUserCheckpoint({ threadId }: { threadId: string }) {
		const { voidFileSnapshotOfURI } = this._computeNewCheckpointInfo({ threadId }) ?? {}
		this._addCheckpoint(threadId, {
			role: 'checkpoint',
			type: 'user_edit',
			voidFileSnapshotOfURI: voidFileSnapshotOfURI ?? {},
			userModifications: { voidFileSnapshotOfURI: {}, },
		})
	}
	// call this right after LLM edits a file
	private _addToolEditCheckpointForUris({ threadId, uris }: { threadId: string, uris: URI[] }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		const voidFileSnapshotOfURI: { [fsPath: string]: ReturnType<IEditCodeService['getVoidFileSnapshot']> } = {}
		for (const uri of uris) {
			const { model } = this._voidModelService.getModel(uri)
			if (!model) continue // a file the patch creates
			voidFileSnapshotOfURI[uri.fsPath] = this._editCodeService.getVoidFileSnapshot(uri)
		}
		if (Object.keys(voidFileSnapshotOfURI).length === 0) return
		this._addCheckpoint(threadId, {
			role: 'checkpoint',
			type: 'tool_edit',
			voidFileSnapshotOfURI,
			userModifications: { voidFileSnapshotOfURI: {} },
		})
	}

	private _addToolEditCheckpoint({ threadId, uri, }: { threadId: string, uri: URI }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		const { model } = this._voidModelService.getModel(uri)
		if (!model) return // should never happen
		const diffAreasSnapshot = this._editCodeService.getVoidFileSnapshot(uri)
		this._addCheckpoint(threadId, {
			role: 'checkpoint',
			type: 'tool_edit',
			voidFileSnapshotOfURI: { [uri.fsPath]: diffAreasSnapshot },
			userModifications: { voidFileSnapshotOfURI: {} },
		})
	}


	private _getCheckpointBeforeMessage = ({ threadId, messageIdx }: { threadId: string, messageIdx: number }): [CheckpointEntry, number] | undefined => {
		const thread = this.state.allThreads[threadId]
		if (!thread) return undefined
		for (let i = messageIdx; i >= 0; i--) {
			const message = thread.messages[i]
			if (message.role === 'checkpoint') {
				return [message, i]
			}
		}
		return undefined
	}

	private _getCheckpointsBetween({ threadId, loIdx, hiIdx }: { threadId: string, loIdx: number, hiIdx: number }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return { lastIdxOfURI: {} } // should never happen
		const lastIdxOfURI: { [fsPath: string]: number } = {}
		for (let i = loIdx; i <= hiIdx; i += 1) {
			const message = thread.messages[i]
			if (message?.role !== 'checkpoint') continue
			for (const fsPath in message.voidFileSnapshotOfURI) { // do not include userModified.beforeStrOfURI here, jumping should not include those changes
				lastIdxOfURI[fsPath] = i
			}
		}
		return { lastIdxOfURI }
	}

	private _readCurrentCheckpoint(threadId: string): [CheckpointEntry, number] | undefined {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		const { currCheckpointIdx } = thread.state
		if (currCheckpointIdx === null) return

		const checkpoint = thread.messages[currCheckpointIdx]
		if (!checkpoint) return
		if (checkpoint.role !== 'checkpoint') return
		return [checkpoint, currCheckpointIdx]
	}
	private _addUserModificationsToCurrCheckpoint({ threadId }: { threadId: string }) {
		const { voidFileSnapshotOfURI } = this._computeNewCheckpointInfo({ threadId }) ?? {}
		const res = this._readCurrentCheckpoint(threadId)
		if (!res) return
		const [checkpoint, checkpointIdx] = res
		this._editMessageInThread(threadId, checkpointIdx, {
			...checkpoint,
			userModifications: { voidFileSnapshotOfURI: voidFileSnapshotOfURI ?? {}, },
		})
	}


	private _makeUsStandOnCheckpoint({ threadId }: { threadId: string }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		if (thread.state.currCheckpointIdx === null) {
			const lastMsg = thread.messages[thread.messages.length - 1]
			if (lastMsg?.role !== 'checkpoint')
				this._addUserCheckpoint({ threadId })
			this._setThreadState(threadId, { currCheckpointIdx: thread.messages.length - 1 })
		}
	}

	jumpToCheckpointBeforeMessageIdx({ threadId, messageIdx, jumpToUserModified }: { threadId: string, messageIdx: number, jumpToUserModified: boolean }) {

		// if null, add a new temp checkpoint so user can jump forward again
		this._makeUsStandOnCheckpoint({ threadId })

		const thread = this.state.allThreads[threadId]
		if (!thread) return
		if (this.streamState[threadId]?.isRunning) return

		const c = this._getCheckpointBeforeMessage({ threadId, messageIdx })
		if (c === undefined) return // should never happen

		const fromIdx = thread.state.currCheckpointIdx
		if (fromIdx === null) return // should never happen

		const [_, toIdx] = c
		if (toIdx === fromIdx) return

		// console.log(`going from ${fromIdx} to ${toIdx}`)

		// update the user's checkpoint
		this._addUserModificationsToCurrCheckpoint({ threadId })

		/*
if undoing

A,B,C are all files.
x means a checkpoint where the file changed.

A B C D E F G H I
  x x x x x   x           <-- you can't always go up to find the "before" version; sometimes you need to go down
  | | | | |   | x
--x-|-|-|-x---x-|-----     <-- to
	| | | | x   x
	| | x x |
	| |   | |
----x-|---x-x-------     <-- from
	  x

We need to revert anything that happened between to+1 and from.
**We do this by finding the last x from 0...`to` for each file and applying those contents.**
We only need to do it for files that were edited since `to`, ie files between to+1...from.
*/
		if (toIdx < fromIdx) {
			const { lastIdxOfURI } = this._getCheckpointsBetween({ threadId, loIdx: toIdx + 1, hiIdx: fromIdx })

			const idxes = function* () {
				for (let k = toIdx; k >= 0; k -= 1) { // first go up
					yield k
				}
				for (let k = toIdx + 1; k < thread.messages.length; k += 1) { // then go down
					yield k
				}
			}

			for (const fsPath in lastIdxOfURI) {
				// find the first instance of this file starting at toIdx (go up to latest file; if there is none, go down)
				for (const k of idxes()) {
					const message = thread.messages[k]
					if (message.role !== 'checkpoint') continue
					const res = this._getCheckpointInfo(message, fsPath, { includeUserModifiedChanges: jumpToUserModified })
					if (!res) continue
					const { voidFileSnapshot } = res
					if (!voidFileSnapshot) continue
					this._editCodeService.restoreVoidFileSnapshot(URI.file(fsPath), voidFileSnapshot)
					break
				}
			}
		}

		/*
if redoing

A B C D E F G H I J
  x x x x x   x     x
  | | | | |   | x x x
--x-|-|-|-x---x-|-|---     <-- from
	| | | | x   x
	| | x x |
	| |   | |
----x-|---x-x-----|---     <-- to
	  x           x


We need to apply latest change for anything that happened between from+1 and to.
We only need to do it for files that were edited since `from`, ie files between from+1...to.
*/
		if (toIdx > fromIdx) {
			const { lastIdxOfURI } = this._getCheckpointsBetween({ threadId, loIdx: fromIdx + 1, hiIdx: toIdx })
			for (const fsPath in lastIdxOfURI) {
				// apply lowest down content for each uri
				for (let k = toIdx; k >= fromIdx + 1; k -= 1) {
					const message = thread.messages[k]
					if (message.role !== 'checkpoint') continue
					const res = this._getCheckpointInfo(message, fsPath, { includeUserModifiedChanges: jumpToUserModified })
					if (!res) continue
					const { voidFileSnapshot } = res
					if (!voidFileSnapshot) continue
					this._editCodeService.restoreVoidFileSnapshot(URI.file(fsPath), voidFileSnapshot)
					break
				}
			}
		}

		this._setThreadState(threadId, { currCheckpointIdx: toIdx })
	}


	/** このスレッドの会話が、いま画面に出ているか (出ていれば、終わったことは見れば分かるので通知しない) */
	private _isThreadInFront(threadId: string): boolean {
		const { env, agentViewVisible } = this._agentWorkspaceService.state
		return agentViewVisible && env === 'local' && threadId === this.state.currentThreadId
	}

	private _wrapRunAgentToNotify(p: Promise<void>, threadId: string) {
		const notify = ({ error }: { error: string | null }) => {
			const thread = this.state.allThreads[threadId]
			if (!thread) return
			const userMsg = findLast(thread.messages, m => m.role === 'user')
			if (!userMsg) return
			if (userMsg.role !== 'user') return
			const messageContent = truncate(userMsg.displayContent, 50, '...')

			this._notificationService.notify({
				severity: error ? Severity.Warning : Severity.Info,
				message: error ? `エージェントがエラーで止まりました: ${error}` : `エージェントの作業が終わりました。`,
				source: messageContent,
				sticky: true,
				actions: {
					primary: [{
						id: 'void.goToChat',
						enabled: true,
						label: `会話を開く`,
						tooltip: '',
						class: undefined,
						run: () => {
							if (!this.state.allThreads[threadId]) return
							this.switchToThread(threadId)
							this._agentWorkspaceService.reveal({ env: 'local' })
							// scroll to bottom
							this.state.allThreads[threadId]?.state.mountedInfo?.whenMounted.then(m => {
								m.scrollToBottom()
							})
						}
					}]
				},
			})
		}

		p.then(() => {
			if (!this._isThreadInFront(threadId)) notify({ error: null })
		}).catch((e) => {
			if (!this._isThreadInFront(threadId)) notify({ error: getErrorMessage(e) })
			throw e
		})
	}

	dismissStreamError(threadId: string): void {
		this._setStreamState(threadId, undefined)
	}

	/**
	 * エラーで止まった返答を、止まったところから続ける。途中までの返答・ツールの結果は履歴に残っているので、
	 * 最初からやり直さずに続きを頼む (チャットには「続ける」とだけ出す)。
	 */
	async continueAfterError(threadId: string): Promise<void> {
		const thread = this.state.allThreads[threadId]
		if (!thread || this.streamState[threadId]?.isRunning) return
		this._setStreamState(threadId, undefined)
		this._setThreadState(threadId, { currCheckpointIdx: null })
		await this._addUserMessageAndStreamResponse({
			threadId,
			userMessage: CONTINUE_AFTER_ERROR_PROMPT,
			displayOverride: '続ける',
		})
	}


	private async _addUserMessageAndStreamResponse({ userMessage, _chatSelections, threadId, featureNameOverride, displayOverride }: { userMessage: string, _chatSelections?: StagingSelectionItem[], threadId: string, featureNameOverride?: FeatureName, /** shown in the chat instead of userMessage (e.g. "/init") */ displayOverride?: string }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return // should never happen

		// interrupt existing stream
		if (this.streamState[threadId]?.isRunning) {
			await this.abortRunning(threadId)
		}

		// add dummy before this message to keep checkpoint before user message idea consistent
		if (thread.messages.length === 0) {
			this._addUserCheckpoint({ threadId })
		}


		// add user's message to chat history
		const instructions = userMessage
		const currSelns: StagingSelectionItem[] = _chatSelections ?? thread.state.stagingSelections

		const userMessageContent = await chat_userMessageContent(instructions, currSelns, { directoryStrService: this._directoryStringService, fileService: this._fileService }) // user message + names of files (NOT content)
		const userHistoryElt: ChatMessage = { role: 'user', content: userMessageContent, displayContent: displayOverride ?? instructions, selections: currSelns, state: defaultMessageState }
		this._addMessageToThread(threadId, userHistoryElt)

		this._setThreadState(threadId, { currCheckpointIdx: null }) // no longer at a checkpoint because started streaming

		// set (or clear) which feature's model to use for this run; a plain user message resets to Chat
		if (featureNameOverride) this._threadRunFeatureOverride[threadId] = featureNameOverride
		else delete this._threadRunFeatureOverride[threadId]

		this._wrapRunAgentToNotify(
			this._runChatAgent({ threadId, ...this._currentModelSelectionProps(threadId), }),
			threadId,
		)

		// scroll to bottom
		this.state.allThreads[threadId]?.state.mountedInfo?.whenMounted.then(m => {
			m.scrollToBottom()
		})
	}


	private async _runRemoteControlCommand(threadId: string, userMessage: string, command: RemoteControlCommand) {
		let reply: string;
		try {
			if (command.action === 'stop') {
				this._remoteSessionSyncService.stop();
				reply = 'Orchestra Mobile との同期を止めました。モバイルはこれまで通り、デスクトップで開いているチャットを表示します。';
			} else if (command.action === 'status') {
				const synced = this._remoteSessionSyncService.synced;
				const status = await this._remoteSessionSyncService.status();
				const syncedLine = synced
					? (synced.threadId === threadId ? 'このチャットを Orchestra Mobile と同期しています。' : '別のチャットを Orchestra Mobile と同期しています。')
					: 'Orchestra Mobile と同期しているチャットはありません。';
				reply = [syncedLine, ...describeRemoteGateway(status)].join('\n');
			} else {
				const status = await this._remoteSessionSyncService.sync(threadId);
				reply = ['このチャットを Orchestra Mobile と同期しました。', ...describeRemoteGateway(status)].join('\n');
				if (status?.listening) {
					this._notificationService.prompt(Severity.Info, 'このチャットを Orchestra Mobile と同期しました。', [{
						label: 'ペアリングリンクをコピー',
						run: () => { void this._remoteSessionSyncService.copyPairingLink(); },
					}]);
				}
			}
		} catch (e) {
			reply = `リモートコントロールの設定に失敗しました: ${e instanceof Error ? e.message : String(e)}`;
		}

		// 実行中のスレッドに差し込むと表示が崩れるので、そのときは通知だけにする
		if (this.streamState[threadId]?.isRunning) {
			this._notificationService.info(reply);
			return;
		}
		this._addMessageToThread(threadId, { role: 'user', content: userMessage, displayContent: userMessage, selections: null, state: defaultMessageState });
		this._addMessageToThread(threadId, { role: 'assistant', displayContent: reply, reasoning: '', anthropicReasoning: null });
	}

	async addUserMessageAndStreamResponse({ userMessage, _chatSelections, threadId, featureNameOverride }: { userMessage: string, _chatSelections?: StagingSelectionItem[], threadId: string, featureNameOverride?: FeatureName }) {
		const thread = this.state.allThreads[threadId];
		if (!thread) return

		// `/remote-control` は LLM に送らず、このスレッドを Orchestra Mobile と同期する
		const remoteControlCommand = parseRemoteControlCommand(userMessage);
		if (remoteControlCommand) {
			await this._runRemoteControlCommand(threadId, userMessage, remoteControlCommand);
			return;
		}

		// `/compact` は LLM に送らず、ここまでの会話を要約する (Codex と同じ)
		if (isCompactCommand(userMessage)) {
			await this._runCompactCommand(threadId);
			return;
		}

		// === Division orchestration が直前ターンで Reviewer 出力を埋め込んでいれば、
		// それを次のユーザーメッセージに自動 prepend する (一度きりの自動添付)。
		// Reviewer 出力は <!-- DIVISION_REVIEWER_BEGIN -->...<!-- DIVISION_REVIEWER_END -->
		// で挟まれているので、ここで抽出して context として付ける。
		// 「直前」とは thread.messages の末尾要素のうち最後の assistant ロール。
		const augmentedUserMessage = augmentWithLastReviewerNote(userMessage, thread.messages);

		// === 途中乱入（interject）: 実行中の Division orchestration があれば、abort+restart
		// ではなく「走っている orchestration に新指示を流し込む」モードにする。
		// チャットは中断されずに進み続け、次の AI ステップから追加リクエストが反映される。
		const running = this._currentLLMRequestOfThread[threadId];
		const isLLMStreaming = this.streamState[threadId]?.isRunning === 'LLM';
		const isDivision = running?.providerName === 'divisionAPI';
		if (isLLMStreaming && running && isDivision) {
			// チャット履歴にも user message を積み、UI 上で見失わないようにする。
			const currSelns: StagingSelectionItem[] = _chatSelections ?? thread.state.stagingSelections;
			const userMessageContent = await chat_userMessageContent(augmentedUserMessage, currSelns, { directoryStrService: this._directoryStringService, fileService: this._fileService });
			const userHistoryElt: ChatMessage = { role: 'user', content: userMessageContent, displayContent: userMessage, selections: currSelns, state: defaultMessageState };
			this._addMessageToThread(threadId, userHistoryElt);
			this._llmMessageService.interject(running.requestId, augmentedUserMessage);
			return;
		}

		// if there's a current checkpoint, delete all messages after it
		if (thread.state.currCheckpointIdx !== null) {
			const checkpointIdx = thread.state.currCheckpointIdx;
			const newMessages = thread.messages.slice(0, checkpointIdx + 1);

			// Update the thread with truncated messages
			const newThreads = {
				...this.state.allThreads,
				[threadId]: {
					...thread,
					lastModified: new Date().toISOString(),
					messages: newMessages,
				}
			};
			this._storeAllThreads(newThreads);
			this._setState({ allThreads: newThreads });
		}

		// `/init` は AGENTS.md を作る依頼に置き換える (Codex と同じ)。チャットには "/init" とだけ出す
		if (isInitCommand(userMessage)) {
			await this._addUserMessageAndStreamResponse({ userMessage: INIT_COMMAND_PROMPT, _chatSelections, threadId, featureNameOverride, displayOverride: '/init' });
			return;
		}

		// Now call the original method to add the user message and stream the response
		await this._addUserMessageAndStreamResponse({ userMessage: augmentedUserMessage, _chatSelections, threadId, featureNameOverride });

	}

	editUserMessageAndStreamResponse: IChatThreadService['editUserMessageAndStreamResponse'] = async ({ userMessage, messageIdx, threadId }) => {

		const thread = this.state.allThreads[threadId]
		if (!thread) return // should never happen

		if (thread.messages?.[messageIdx]?.role !== 'user') {
			throw new Error(`Error: editing a message with role !=='user'`)
		}

		// get prev and curr selections before clearing the message
		const currSelns = thread.messages[messageIdx].state.stagingSelections || [] // staging selections for the edited message

		// clear messages up to the index
		const slicedMessages = thread.messages.slice(0, messageIdx)
		this._setState({
			allThreads: {
				...this.state.allThreads,
				[thread.id]: {
					...thread,
					messages: slicedMessages
				}
			}
		})

		// re-add the message and stream it
		this._addUserMessageAndStreamResponse({ userMessage, _chatSelections: currSelns, threadId })
	}

	// ---------- the rest ----------

	private _getAllSeenFileURIs(threadId: string) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return []

		const fsPathsSet = new Set<string>()
		const uris: URI[] = []
		const addURI = (uri: URI) => {
			if (!fsPathsSet.has(uri.fsPath)) uris.push(uri)
			fsPathsSet.add(uri.fsPath)
			uris.push(uri)
		}

		for (const m of thread.messages) {
			// URIs of user selections
			if (m.role === 'user') {
				for (const sel of m.selections ?? []) {
					if ('uri' in sel && sel.uri) addURI(sel.uri)
				}
			}
			// URIs of files that have been read
			else if (m.role === 'tool' && m.type === 'success' && m.name === 'read_file') {
				const params = m.params as BuiltinToolCallParams['read_file']
				addURI(params.uri)
			}
		}
		return uris
	}



	getRelativeStr = (uri: URI) => {
		const isInside = this._workspaceContextService.isInsideWorkspace(uri)
		if (isInside) {
			const f = this._workspaceContextService.getWorkspace().folders.find(f => uri.fsPath.startsWith(f.uri.fsPath))
			if (f) { return uri.fsPath.replace(f.uri.fsPath, '') }
			else { return undefined }
		}
		else {
			return undefined
		}
	}


	// gets the location of codespan link so the user can click on it
	generateCodespanLink: IChatThreadService['generateCodespanLink'] = async ({ codespanStr: _codespanStr, threadId }) => {

		// process codespan to understand what we are searching for
		// TODO account for more complicated patterns eg `ITextEditorService.openEditor()`
		const functionOrMethodPattern = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/; // `fUnCt10n_name`
		const functionParensPattern = /^([^\s(]+)\([^)]*\)$/; // `functionName( args )`

		let target = _codespanStr // the string to search for
		let codespanType: 'file-or-folder' | 'function-or-class'
		if (target.includes('.') || target.includes('/')) {

			codespanType = 'file-or-folder'
			target = _codespanStr

		} else if (functionOrMethodPattern.test(target)) {

			codespanType = 'function-or-class'
			target = _codespanStr

		} else if (functionParensPattern.test(target)) {
			const match = target.match(functionParensPattern)
			if (match && match[1]) {

				codespanType = 'function-or-class'
				target = match[1]

			}
			else { return null }
		}
		else {
			return null
		}

		// get history of all AI and user added files in conversation + store in reverse order (MRU)
		const prevUris = this._getAllSeenFileURIs(threadId).reverse()

		if (codespanType === 'file-or-folder') {
			const doesUriMatchTarget = (uri: URI) => uri.path.includes(target)

			// check if any prevFiles are the `target`
			for (const [idx, uri] of prevUris.entries()) {
				if (doesUriMatchTarget(uri)) {

					// shorten it

					// TODO make this logic more general
					const prevUriStrs = prevUris.map(uri => uri.fsPath)
					const shortenedUriStrs = shorten(prevUriStrs)
					let displayText = shortenedUriStrs[idx]
					const ellipsisIdx = displayText.lastIndexOf('…/');
					if (ellipsisIdx >= 0) {
						displayText = displayText.slice(ellipsisIdx + 2)
					}

					return { uri, displayText }
				}
			}

			// else search codebase for `target`
			let uris: URI[] = []
			try {
				const { result } = await this._toolsService.callTool['search_pathnames_only']({ query: target, includePattern: null, pageNumber: 0 })
				const { uris: uris_ } = await result
				uris = uris_
			} catch (e) {
				return null
			}

			for (const [idx, uri] of uris.entries()) {
				if (doesUriMatchTarget(uri)) {

					// TODO make this logic more general
					const prevUriStrs = prevUris.map(uri => uri.fsPath)
					const shortenedUriStrs = shorten(prevUriStrs)
					let displayText = shortenedUriStrs[idx]
					const ellipsisIdx = displayText.lastIndexOf('…/');
					if (ellipsisIdx >= 0) {
						displayText = displayText.slice(ellipsisIdx + 2)
					}


					return { uri, displayText }
				}
			}

		}


		if (codespanType === 'function-or-class') {


			// check all prevUris for the target
			for (const uri of prevUris) {

				const modelRef = await this._voidModelService.getModelSafe(uri)
				const { model } = modelRef
				if (!model) continue

				const matches = model.findMatches(
					target,
					false, // searchOnlyEditableRange
					false, // isRegex
					true,  // matchCase
					null, //' ',   // wordSeparators
					true   // captureMatches
				);

				const firstThree = matches.slice(0, 3);

				// take first 3 occurences, attempt to goto definition on them
				for (const match of firstThree) {
					const position = new Position(match.range.startLineNumber, match.range.startColumn);
					const definitionProviders = this._languageFeaturesService.definitionProvider.ordered(model);

					for (const provider of definitionProviders) {

						const _definitions = await provider.provideDefinition(model, position, CancellationToken.None);

						if (!_definitions) continue;

						const definitions = Array.isArray(_definitions) ? _definitions : [_definitions];

						for (const definition of definitions) {

							return {
								uri: definition.uri,
								selection: {
									startLineNumber: definition.range.startLineNumber,
									startColumn: definition.range.startColumn,
									endLineNumber: definition.range.endLineNumber,
									endColumn: definition.range.endColumn,
								},
								displayText: _codespanStr,
							};

							// const defModelRef = await this._textModelService.createModelReference(definition.uri);
							// const defModel = defModelRef.object.textEditorModel;

							// try {
							// 	const symbolProviders = this._languageFeaturesService.documentSymbolProvider.ordered(defModel);

							// 	for (const symbolProvider of symbolProviders) {
							// 		const symbols = await symbolProvider.provideDocumentSymbols(
							// 			defModel,
							// 			CancellationToken.None
							// 		);

							// 		if (symbols) {
							// 			const symbol = symbols.find(s => {
							// 				const symbolRange = s.range;
							// 				return symbolRange.startLineNumber <= definition.range.startLineNumber &&
							// 					symbolRange.endLineNumber >= definition.range.endLineNumber &&
							// 					(symbolRange.startLineNumber !== definition.range.startLineNumber || symbolRange.startColumn <= definition.range.startColumn) &&
							// 					(symbolRange.endLineNumber !== definition.range.endLineNumber || symbolRange.endColumn >= definition.range.endColumn);
							// 			});

							// 			// if we got to a class/function get the full range and return
							// 			if (symbol?.kind === SymbolKind.Function || symbol?.kind === SymbolKind.Method || symbol?.kind === SymbolKind.Class) {
							// 				return {
							// 					uri: definition.uri,
							// 					selection: {
							// 						startLineNumber: definition.range.startLineNumber,
							// 						startColumn: definition.range.startColumn,
							// 						endLineNumber: definition.range.endLineNumber,
							// 						endColumn: definition.range.endColumn,
							// 					}
							// 				};
							// 			}
							// 		}
							// 	}
							// } finally {
							// 	defModelRef.dispose();
							// }
						}
					}
				}
			}

			// unlike above do not search codebase (doesnt make sense)

		}

		return null

	}

	getCodespanLink({ codespanStr, messageIdx, threadId }: { codespanStr: string, messageIdx: number, threadId: string }): CodespanLocationLink | undefined {
		const thread = this.state.allThreads[threadId]
		if (!thread) return undefined;

		const links = thread.state.linksOfMessageIdx?.[messageIdx]
		if (!links) return undefined;

		const link = links[codespanStr]

		return link
	}

	async addCodespanLink({ newLinkText, newLinkLocation, messageIdx, threadId }: { newLinkText: string, newLinkLocation: CodespanLocationLink, messageIdx: number, threadId: string }) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		this._setState({

			allThreads: {
				...this.state.allThreads,
				[threadId]: {
					...thread,
					state: {
						...thread.state,
						linksOfMessageIdx: {
							...thread.state.linksOfMessageIdx,
							[messageIdx]: {
								...thread.state.linksOfMessageIdx?.[messageIdx],
								[newLinkText]: newLinkLocation
							}
						}
					}

				}
			}
		})
	}


	getCurrentThread(): ThreadType {
		const state = this.state
		const thread = state.allThreads[state.currentThreadId]
		if (!thread) throw new Error(`Current thread should never be undefined`)
		return thread
	}

	getCurrentFocusedMessageIdx() {
		const thread = this.getCurrentThread()

		// get the focusedMessageIdx
		const focusedMessageIdx = thread.state.focusedMessageIdx
		if (focusedMessageIdx === undefined) return;

		// check that the message is actually being edited
		const focusedMessage = thread.messages[focusedMessageIdx]
		if (focusedMessage.role !== 'user') return;
		if (!focusedMessage.state) return;

		return focusedMessageIdx
	}

	isCurrentlyFocusingMessage() {
		return this.getCurrentFocusedMessageIdx() !== undefined
	}

	switchToThread(threadId: string, opts?: { revertFiles?: boolean }) {
		// 切り替え対象スレッドが現在実行中なら revert は危険なのでスキップする。
		const targetIsRunning = !!this.streamState[threadId]?.isRunning
		const currentIsRunning = !!this.streamState[this.state.currentThreadId]?.isRunning
		const canRevert = !!opts?.revertFiles
			&& threadId !== this.state.currentThreadId
			&& !targetIsRunning
			&& !currentIsRunning

		if (canRevert) {
			try {
				this.revertFilesToThreadEnd(threadId)
			} catch (e) {
				console.error('[ChatThreadService] revertFilesToThreadEnd failed during switchToThread:', e)
			}
		}

		this._setState({ currentThreadId: threadId })
	}

	revertFilesToThreadEnd(threadId: string): void {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		// 末尾から最初に見つかった checkpoint を「スレッドの最終状態」とみなす。
		// （checkpoint には userModifications 含む voidFileSnapshotOfURI が入っている）
		let lastCheckpoint: (ChatMessage & { role: 'checkpoint' }) | undefined
		for (let i = thread.messages.length - 1; i >= 0; i--) {
			const m = thread.messages[i]
			if (m.role === 'checkpoint') { lastCheckpoint = m; break }
		}
		if (!lastCheckpoint) return

		// 各ファイルについて、userModifications がある場合はそちらを優先（ユーザー手動編集も復元）。
		const fsPaths = new Set<string>([
			...Object.keys(lastCheckpoint.voidFileSnapshotOfURI || {}),
			...Object.keys(lastCheckpoint.userModifications?.voidFileSnapshotOfURI || {}),
		])

		let restoredCount = 0
		for (const fsPath of fsPaths) {
			const userSnapshot = lastCheckpoint.userModifications?.voidFileSnapshotOfURI?.[fsPath]
			const baseSnapshot = lastCheckpoint.voidFileSnapshotOfURI?.[fsPath]
			const snapshot = userSnapshot ?? baseSnapshot
			if (!snapshot) continue
			try {
				this._editCodeService.restoreVoidFileSnapshot(URI.file(fsPath), snapshot)
				restoredCount++
			} catch (e) {
				console.error(`[ChatThreadService] restoreVoidFileSnapshot failed for ${fsPath}:`, e)
			}
		}

		// 復元したスレッドの末尾チェックポイントに「立っている」状態にしておく。
		// （以後 jumpToCheckpointBeforeMessageIdx を使った差分計算が正しくなる）
		const lastCheckpointIdx = findLastIdx(thread.messages, m => m.role === 'checkpoint')
		if (lastCheckpointIdx >= 0) {
			const newAllThreads = {
				...this.state.allThreads,
				[threadId]: {
					...thread,
					state: {
						...thread.state,
						currCheckpointIdx: lastCheckpointIdx,
					},
				},
			}
			this._storeAllThreads(newAllThreads)
			this.state = { ...this.state, allThreads: newAllThreads }
			this._onDidChangeCurrentThread.fire()
		}

		console.log(`[ChatThreadService] revertFilesToThreadEnd: restored ${restoredCount} file(s) for thread ${threadId}`)
	}


	openNewThread() {
		// if a thread with 0 messages already exists, switch to it
		const { allThreads: currentThreads } = this.state
		for (const threadId in currentThreads) {
			if (currentThreads[threadId]!.messages.length === 0) {
				// switch to the existing empty thread and exit
				this.switchToThread(threadId)
				return
			}
		}
		// otherwise, start a new thread
		const newThread = newThreadObject()

		// update state
		const newThreads: ChatThreads = {
			...currentThreads,
			[newThread.id]: newThread
		}
		this._storeAllThreads(newThreads)
		this._setState({ allThreads: newThreads, currentThreadId: newThread.id })
	}


	deleteThread(threadId: string): void {
		if (!this.state.allThreads[threadId]) return

		// 動いている最中なら止める。消したスレッドに書き込み続けないよう、状態は待たずにその場で消す
		// (abortRunning は「中断した」というメッセージを足してから止めるが、スレッドごと消すので要らない)
		const stream = this.streamState[threadId]
		if (stream?.isRunning) {
			Promise.resolve(stream.interrupt).then(interrupt => {
				if (typeof interrupt === 'function') interrupt()
			}).catch(() => { /* 止める手段が無いまま終わっていた */ })
		}
		if (stream) this._setStreamState(threadId, undefined)

		// 見ているスレッドを消すときは、先に別のスレッド (空の新しいスレッド) へ移る。常にどれかのスレッドに居る前提なので
		if (this.state.currentThreadId === threadId) {
			this.openNewThread()
		}

		// delete the thread
		const newThreads = { ...this.state.allThreads };
		delete newThreads[threadId];

		// store the updated threads
		this._storeAllThreads(newThreads);
		this._setState({ ...this.state, allThreads: newThreads })
	}

	duplicateThread(threadId: string) {
		const { allThreads: currentThreads } = this.state
		const threadToDuplicate = currentThreads[threadId]
		if (!threadToDuplicate) return
		const newThread = {
			...deepClone(threadToDuplicate),
			id: generateUuid(),
		}
		const newThreads = {
			...currentThreads,
			[newThread.id]: newThread,
		}
		this._storeAllThreads(newThreads)
		this._setState({ allThreads: newThreads })
	}


	/** Message count of a thread when its last compaction failed (so it is not retried on every step). */
	private readonly _compactionFailedAtLength: { [threadId: string]: number } = {}

	/**
	 * If the thread is close to the model's context window, ask the model for a handoff summary and add a
	 * `compaction` message (see common/chatCompaction.ts). On failure the old trimming still applies.
	 */
	/** /compact typed while the agent was running: compact before its next model call. */
	private readonly _compactRequested: { [threadId: string]: boolean } = {}

	/** Why a manual /compact cannot run now (undefined = it can). */
	private _manualCompactionBlocker(threadId: string, modelSelection: ModelSelection | null): string | undefined {
		if (!modelSelection) return 'モデルが選ばれていないため要約できません。'
		if (modelSelection.providerName === 'divisionAPI' && modelSelection.modelName.includes('division-orchestrator')) {
			return 'Division Project (オーケストレーター) では要約できません。単体のモデルを選んでから /compact してください。'
		}
		const messages = this.state.allThreads[threadId]?.messages ?? []
		if (assistantStepsSinceCompaction(messages) === 0) return '要約するやり取りがまだありません (前回の要約以降、AI の返答がありません)。'
		return undefined
	}

	/** `/compact` (as in Codex): summarize the thread now, whatever its size. */
	private async _runCompactCommand(threadId: string) {
		const thread = this.state.allThreads[threadId]
		if (!thread) return
		if (this.streamState[threadId]?.isRunning) {
			this._compactRequested[threadId] = true
			this._notificationService.info('次のステップの前に、ここまでの会話を要約します。')
			return
		}
		if (thread.state.currCheckpointIdx !== null) {
			this._notificationService.warn('チェックポイントを表示している間は要約できません。最新の状態に戻してから /compact してください。')
			return
		}
		const { modelSelection, modelSelectionOptions } = this._currentModelSelectionProps(threadId)
		const blocker = this._manualCompactionBlocker(threadId, modelSelection)
		if (blocker) {
			this._notificationService.warn(blocker)
			return
		}
		const { chatMode } = this._settingsService.state.globalSettings
		const r = await this._maybeCompactThread({ threadId, modelSelection, modelSelectionOptions, chatMode, force: true })
		if (r === 'aborted') return // stopped by the user (abortRunning already cleared the state)
		if (r === 'compacted') this._setStreamState(threadId, undefined)
		else this._setStreamState(threadId, { isRunning: undefined, error: { message: 'ここまでの会話を要約できませんでした (モデルの呼び出しに失敗したか、要約が空でした)。', fullError: null } })
	}

	private async _maybeCompactThread({ threadId, modelSelection, modelSelectionOptions, chatMode, force }: {
		threadId: string,
		modelSelection: ModelSelection | null,
		modelSelectionOptions: ModelSelectionOptions | undefined,
		chatMode: ChatMode,
		/** Manual /compact: skip the size and spacing checks. */
		force?: boolean,
	}): Promise<'compacted' | 'skipped' | 'aborted'> {
		if (!modelSelection) return 'skipped'
		// The Division orchestrator runs a whole team per request; summarizing through it would be slow and costly.
		if (modelSelection.providerName === 'divisionAPI' && modelSelection.modelName.includes('division-orchestrator')) return 'skipped'
		const chatMessages = this.state.allThreads[threadId]?.messages ?? []
		const steps = assistantStepsSinceCompaction(chatMessages)
		if (steps < (force ? 1 : MIN_ASSISTANT_STEPS_BETWEEN_COMPACTIONS)) return 'skipped'
		const failedAt = this._compactionFailedAtLength[threadId]
		if (!force && failedAt !== undefined && chatMessages.length - failedAt < 10) return 'skipped'

		const check = await this._convertToLLMMessagesService.checkChatCompaction({ chatMessages, chatMode, modelSelection })
		if (!check.shouldCompact && !force) return 'skipped'

		const { messages, separateSystemMessage } = await this._convertToLLMMessagesService.prepareLLMCompactionMessages({ chatMessages, chatMode, modelSelection })
		const { overridesOfModel } = this._settingsService.state
		type Res = { type: 'done', text: string } | { type: 'error' } | { type: 'aborted' }
		let resolve: (r: Res) => void = () => { }
		const done = new Promise<Res>(r => { resolve = r })
		const requestId = this._llmMessageService.sendLLMMessage({
			messagesType: 'chatMessages',
			chatMode,
			messages,
			modelSelection,
			modelSelectionOptions,
			overridesOfModel,
			logging: { loggingName: `Chat - compaction`, loggingExtras: { threadId, chars: check.chars } },
			separateSystemMessage,
			onText: () => { },
			onFinalMessage: ({ fullText }) => resolve({ type: 'done', text: fullText }),
			onError: () => resolve({ type: 'error' }),
			onAbort: () => resolve({ type: 'aborted' }),
		})
		if (!requestId) return 'skipped'
		// Shown as "working"; stopping the chat cancels the summary.
		this._setStreamState(threadId, { isRunning: 'idle', interrupt: Promise.resolve(() => this._llmMessageService.abort(requestId)), compacting: true })
		const res = await done
		// Stopped by the user (abortRunning clears the stream state), or a newer request took over.
		if (res.type === 'aborted' || this.streamState[threadId]?.isRunning !== 'idle') return 'aborted'
		const summary = res.type === 'done' ? cleanSummary(res.text) : ''
		if (summary.length < MIN_SUMMARY_CHARS) {
			this._compactionFailedAtLength[threadId] = chatMessages.length
			return 'skipped'
		}
		delete this._compactionFailedAtLength[threadId]
		this._addMessageToThread(threadId, { role: 'compaction', summary, beforeChars: check.chars, auto: !force, createdAt: new Date().toISOString() })
		this._metricsService.capture('Chat Compaction', { chars: check.chars, budgetChars: check.budgetChars, manual: !!force })
		return 'compacted'
	}

	private _addMessageToThread(threadId: string, message: ChatMessage) {
		const { allThreads } = this.state
		const oldThread = allThreads[threadId]
		if (!oldThread) return // should never happen
		// update state and store it
		const newThreads = {
			...allThreads,
			[oldThread.id]: {
				...oldThread,
				lastModified: new Date().toISOString(),
				messages: [
					...oldThread.messages,
					message
				],
			}
		}
		this._storeAllThreads(newThreads)
		this._setState({ allThreads: newThreads }) // the current thread just changed (it had a message added to it)
	}

	// sets the currently selected message (must be undefined if no message is selected)
	setCurrentlyFocusedMessageIdx(messageIdx: number | undefined) {

		const threadId = this.state.currentThreadId
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		this._setState({
			allThreads: {
				...this.state.allThreads,
				[threadId]: {
					...thread,
					state: {
						...thread.state,
						focusedMessageIdx: messageIdx,
					}
				}
			}
		})

		// // when change focused message idx, jump - do not jump back when click edit, too confusing.
		// if (messageIdx !== undefined)
		// 	this.jumpToCheckpointBeforeMessageIdx({ threadId, messageIdx, jumpToUserModified: true })
	}


	addNewStagingSelection(newSelection: StagingSelectionItem): void {

		const focusedMessageIdx = this.getCurrentFocusedMessageIdx()

		// set the selections to the proper value
		let selections: StagingSelectionItem[] = []
		let setSelections = (s: StagingSelectionItem[]) => { }

		if (focusedMessageIdx === undefined) {
			selections = this.getCurrentThreadState().stagingSelections
			setSelections = (s: StagingSelectionItem[]) => this.setCurrentThreadState({ stagingSelections: s })
		} else {
			selections = this.getCurrentMessageState(focusedMessageIdx).stagingSelections
			setSelections = (s) => this.setCurrentMessageState(focusedMessageIdx, { stagingSelections: s })
		}

		// if matches with existing selection, overwrite (since text may change)
		const idx = findStagingSelectionIndex(selections, newSelection)
		if (idx !== null && idx !== -1) {
			setSelections([
				...selections!.slice(0, idx),
				newSelection,
				...selections!.slice(idx + 1, Infinity)
			])
		}
		// if no match, add it
		else {
			setSelections([...(selections ?? []), newSelection])
		}
	}


	// Pops the staging selections from the current thread's state
	popStagingSelections(numPops: number): void {

		numPops = numPops ?? 1;

		const focusedMessageIdx = this.getCurrentFocusedMessageIdx()

		// set the selections to the proper value
		let selections: StagingSelectionItem[] = []
		let setSelections = (s: StagingSelectionItem[]) => { }

		if (focusedMessageIdx === undefined) {
			selections = this.getCurrentThreadState().stagingSelections
			setSelections = (s: StagingSelectionItem[]) => this.setCurrentThreadState({ stagingSelections: s })
		} else {
			selections = this.getCurrentMessageState(focusedMessageIdx).stagingSelections
			setSelections = (s) => this.setCurrentMessageState(focusedMessageIdx, { stagingSelections: s })
		}

		setSelections([
			...selections.slice(0, selections.length - numPops)
		])

	}

	// set message.state
	private _setCurrentMessageState(state: Partial<UserMessageState>, messageIdx: number): void {

		const threadId = this.state.currentThreadId
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		this._setState({
			allThreads: {
				...this.state.allThreads,
				[threadId]: {
					...thread,
					messages: thread.messages.map((m, i) =>
						i === messageIdx && m.role === 'user' ? {
							...m,
							state: {
								...m.state,
								...state
							},
						} : m
					)
				}
			}
		})

	}

	// set thread.state
	private _setThreadState(threadId: string, state: Partial<ThreadType['state']>, doNotRefreshMountInfo?: boolean): void {
		const thread = this.state.allThreads[threadId]
		if (!thread) return

		this._setState({
			allThreads: {
				...this.state.allThreads,
				[thread.id]: {
					...thread,
					state: {
						...thread.state,
						...state
					}
				}
			}
		}, doNotRefreshMountInfo)

	}


	// closeCurrentStagingSelectionsInThread = () => {
	// 	const currThread = this.getCurrentThreadState()

	// 	// close all stagingSelections
	// 	const closedStagingSelections = currThread.stagingSelections.map(s => ({ ...s, state: { ...s.state, isOpened: false } }))

	// 	const newThread = currThread
	// 	newThread.stagingSelections = closedStagingSelections

	// 	this.setCurrentThreadState(newThread)

	// }

	// closeCurrentStagingSelectionsInMessage: IChatThreadService['closeCurrentStagingSelectionsInMessage'] = ({ messageIdx }) => {
	// 	const currMessage = this.getCurrentMessageState(messageIdx)

	// 	// close all stagingSelections
	// 	const closedStagingSelections = currMessage.stagingSelections.map(s => ({ ...s, state: { ...s.state, isOpened: false } }))

	// 	const newMessage = currMessage
	// 	newMessage.stagingSelections = closedStagingSelections

	// 	this.setCurrentMessageState(messageIdx, newMessage)

	// }



	getCurrentThreadState = () => {
		const currentThread = this.getCurrentThread()
		return currentThread.state
	}
	setCurrentThreadState = (newState: Partial<ThreadType['state']>) => {
		this._setThreadState(this.state.currentThreadId, newState)
	}

	// gets `staging` and `setStaging` of the currently focused element, given the index of the currently selected message (or undefined if no message is selected)

	getCurrentMessageState(messageIdx: number): UserMessageState {
		const currMessage = this.getCurrentThread()?.messages?.[messageIdx]
		if (!currMessage || currMessage.role !== 'user') return defaultMessageState
		return currMessage.state
	}
	setCurrentMessageState(messageIdx: number, newState: Partial<UserMessageState>) {
		const currMessage = this.getCurrentThread()?.messages?.[messageIdx]
		if (!currMessage || currMessage.role !== 'user') return
		this._setCurrentMessageState(newState, messageIdx)
	}



}

registerSingleton(IChatThreadService, ChatThreadService, InstantiationType.Eager);
