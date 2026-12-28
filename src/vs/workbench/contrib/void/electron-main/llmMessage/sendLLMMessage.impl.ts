/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { randomUUID as routingRequestId } from 'node:crypto';

// disable foreign import complaints
/* eslint-disable */
import Anthropic from '@anthropic-ai/sdk';
import { Ollama } from 'ollama';
import OpenAI, { ClientOptions, AzureOpenAI } from 'openai';
import { MistralCore } from '@mistralai/mistralai/core.js';
import { fimComplete } from '@mistralai/mistralai/funcs/fimComplete.js';
import { Tool as GeminiTool, FunctionDeclaration, GoogleGenAI, ThinkingConfig, Schema, Type } from '@google/genai';
import { GoogleAuth } from 'google-auth-library'
import * as fs from 'fs';
import { spawn } from 'child_process';
import * as path from 'path';
/* eslint-enable */

import { AnthropicLLMChatMessage, GeminiLLMChatMessage, LLMChatMessage, LLMFIMMessage, ModelListParams, OllamaModelResponse, OnError, OnFinalMessage, OnText, RawToolCallObj, RawToolParamsObj, FileOperationItem, CommandOperationItem, DivisionAPIModelResponse } from '../../common/sendLLMMessageTypes.js';
import { ChatMode, displayInfoOfProviderName, ModelSelectionOptions, OverridesOfModel, ProviderName, RoleAssignment, SettingsOfProvider } from '../../common/voidSettingsTypes.js';
import { getSendableReasoningInfo, getModelCapabilities, getProviderCapabilities, defaultProviderSettings, getReservedOutputTokenSpace } from '../../common/modelCapabilities.js';
import { extractReasoningWrapper, extractXMLToolsWrapper } from './extractGrammar.js';
import {
	isEmptyProjectContext,
	mergeProjectContext,
	parseProjectContext,
	renderSharedContext,
	selectRelevantFilesForRole,
	type ContextFile,
	type ProjectContext,
} from './divisionProjectContext.js';
import {
	applyContextPolicy,
	ContextRequestLedger,
	parseContextRequest,
	renderDecision,
	roleReceivesFileBodies,
	type ContextRequest,
} from './divisionContextPolicy.js';
import { availableTools, InternalToolInfo } from '../../common/prompt/prompts.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { extractSearchReplaceBlocks } from '../../common/helpers/extractCodeFromResult.js';
import { DESIGN_DIR, DESIGN_INDEX_PAGE, LEGACY_DESIGN_FILE, sortDesignPageNames, splitDesignPages } from '../../common/designPages.js';
import { MissingDeliverable, applyTaskStreamEvent, finishTaskStream, missingDeliverablesMarkdown, newTaskStreamState } from '../../common/divisionTaskStream.js';
import { CHANGES_FILE, CHANGES_HEADER, DRIFT_CHECK_PROMPT, DRIFT_FILE, GOAL_FILE, changeEntry, driftCheckInput, driftReport, goalDocument, goalInstructionBlock, hasDocumentsToCheck, latestChangeNote, lineChanges, parseDriftVerdict } from '../../common/divisionGoal.js';
import { DivisionWorkflow, loopLabel, normalizeWorkflow, tasksToWorkflow, WORKFLOW_FILE_NAME, workflowErrors, WorkflowLoopTag, WorkflowWhileCheck, workflowToTasks } from '../../common/divisionWorkflow.js';
import { extractSearchedSites, mergeSearchedSites, logSearchedSites, searchedSitesMarkdown, isDefaultWebSearchEnabled, isWebSearchRejectedError } from '../../common/searchedSites.js';
import { ParallelLogBuilder } from '../../common/parallelLog.js';

const getGoogleApiKey = async () => {
	// module‑level singleton
	const auth = new GoogleAuth({ scopes: `https://www.googleapis.com/auth/cloud-platform` });
	const key = await auth.getAccessToken()
	if (!key) throw new Error(`Google API failed to generate a key.`)
	return key
}




type InternalCommonMessageParams = {
	onText: OnText;
	onFinalMessage: OnFinalMessage;
	onError: OnError;
	onFileOperation?: (operations: FileOperationItem[]) => void;
	onCommandRun?: (commands: CommandOperationItem[]) => void;
	providerName: ProviderName;
	settingsOfProvider: SettingsOfProvider;
	modelSelectionOptions: ModelSelectionOptions | undefined;
	overridesOfModel: OverridesOfModel | undefined;
	modelName: string;
	_setAborter: (aborter: () => void) => void;
	// ユーザーからの「途中割り込み」テキストを取り出すゲッター。
	// null を返せば割り込み無し。Division API orchestration が各フェーズの
	// 境目（Leader 前 / 各中間タスク前 / Coder 前 / Reviewer 前 / 再分解前）で
	// ポーリングし、テキストがあれば currentInput に追記した上で処理継続。
	takePendingInjection?: () => string | null;
}

type SendChatParams_Internal = InternalCommonMessageParams & {
	messages: LLMChatMessage[];
	separateSystemMessage: string | undefined;
	chatMode: ChatMode | null;
	mcpTools: InternalToolInfo[] | undefined;
	divisionRoleAssignments?: RoleAssignment[];
	divisionAutoRouting?: { minPerformance: number; maxCostUsd: number; maxOutputTokens: number };
	divisionProjectId?: string;
	divisionApiKey?: string;
	divisionMaxBriefGateIterations?: number;
	divisionMaxReviewerIterations?: number;
	divisionMaxReviewIterations?: number;
	divisionFlowApprovalMode?: boolean;
	divisionFlowApprovalCoderWriterOnly?: boolean;
	divisionGoalLoopMode?: 'auto' | 'confirm';
	workspaceFolderPath?: string;
}
type SendFIMParams_Internal = InternalCommonMessageParams & { messages: LLMFIMMessage; separateSystemMessage: string | undefined; }
export type ListParams_Internal<ModelResponse> = ModelListParams<ModelResponse>


const invalidApiKeyMessage = (providerName: ProviderName) => `Invalid ${displayInfoOfProviderName(providerName).title} API key.`

const getApiKey = (providerName: ProviderName, providedKey: string | undefined): string | undefined => {
	if (providedKey) return providedKey;

	switch (providerName) {
		case 'anthropic': return process.env.ANTHROPIC_API_KEY;
		case 'openAI': return process.env.OPENAI_API_KEY;
		case 'gemini': return process.env.GOOGLE_API_KEY;
		default: return undefined;
	}
}

// ------------ OPENAI-COMPATIBLE (HELPERS) ------------



const parseHeadersJSON = (s: string | undefined): Record<string, string | null | undefined> | undefined => {
	if (!s) return undefined
	try {
		return JSON.parse(s)
	} catch (e) {
		throw new Error(`Error parsing OpenAI-Compatible headers: ${s} is not a valid JSON.`)
	}
}

const newOpenAICompatibleSDK = async ({ settingsOfProvider, providerName, includeInPayload }: { settingsOfProvider: SettingsOfProvider, providerName: ProviderName, includeInPayload?: { [s: string]: any } }) => {
	const commonPayloadOpts: ClientOptions = {
		dangerouslyAllowBrowser: true,
		...includeInPayload,
	}
	if (providerName === 'openAI') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ apiKey: getApiKey(providerName, thisConfig.apiKey), ...commonPayloadOpts })
	}
	else if (providerName === 'ollama') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ baseURL: `${thisConfig.endpoint}/v1`, apiKey: 'noop', ...commonPayloadOpts })
	}
	else if (providerName === 'vLLM') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ baseURL: `${thisConfig.endpoint}/v1`, apiKey: 'noop', ...commonPayloadOpts })
	}
	else if (providerName === 'liteLLM') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ baseURL: `${thisConfig.endpoint}/v1`, apiKey: 'noop', ...commonPayloadOpts })
	}
	else if (providerName === 'lmStudio') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ baseURL: `${thisConfig.endpoint}/v1`, apiKey: 'noop', ...commonPayloadOpts })
	}
	else if (providerName === 'openRouter') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({
			baseURL: 'https://openrouter.ai/api/v1',
			apiKey: getApiKey(providerName, thisConfig.apiKey),
			defaultHeaders: {
				'HTTP-Referer': 'https://voideditor.com', // Optional, for including your app on openrouter.ai rankings.
				'X-Title': 'Void', // Optional. Shows in rankings on openrouter.ai.
			},
			...commonPayloadOpts,
		})
	}
	else if (providerName === 'googleVertex') {
		// https://cloud.google.com/vertex-ai/generative-ai/docs/multimodal/call-vertex-using-openai-library
		const thisConfig = settingsOfProvider[providerName]
		const baseURL = `https://${thisConfig.region}-aiplatform.googleapis.com/v1/projects/${thisConfig.project}/locations/${thisConfig.region}/endpoints/${'openapi'}`
		const apiKey = await getGoogleApiKey()
		return new OpenAI({ baseURL: baseURL, apiKey: apiKey, ...commonPayloadOpts })
	}
	else if (providerName === 'microsoftAzure') {
		// https://learn.microsoft.com/en-us/rest/api/aifoundry/model-inference/get-chat-completions/get-chat-completions?view=rest-aifoundry-model-inference-2024-05-01-preview&tabs=HTTP
		//  https://github.com/openai/openai-node?tab=readme-ov-file#microsoft-azure-openai
		const thisConfig = settingsOfProvider[providerName]
		const endpoint = `https://${thisConfig.project}.openai.azure.com/`;
		const apiVersion = thisConfig.azureApiVersion ?? '2024-04-01-preview';
		const options = { endpoint, apiKey: getApiKey(providerName, thisConfig.apiKey), apiVersion };
		return new AzureOpenAI({ ...options, ...commonPayloadOpts });
	}
	else if (providerName === 'awsBedrock') {
		const { endpoint, apiKey } = settingsOfProvider.awsBedrock
		let baseURL = endpoint || 'http://localhost:4000/v1'
		if (!baseURL.endsWith('/v1'))
			baseURL = baseURL.replace(/\/+$/, '') + '/v1'

		return new OpenAI({ baseURL, apiKey: getApiKey(providerName, apiKey), ...commonPayloadOpts })
	}


	else if (providerName === 'deepseek') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ baseURL: 'https://api.deepseek.com/v1', apiKey: getApiKey(providerName, thisConfig.apiKey), ...commonPayloadOpts })
	}
	else if (providerName === 'openAICompatible') {
		const thisConfig = settingsOfProvider[providerName]
		const headers = parseHeadersJSON(thisConfig.headersJSON)
		return new OpenAI({ baseURL: thisConfig.endpoint, apiKey: getApiKey(providerName, thisConfig.apiKey), defaultHeaders: headers, ...commonPayloadOpts })
	}
	else if (providerName === 'groq') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ baseURL: 'https://api.groq.com/openai/v1', apiKey: getApiKey(providerName, thisConfig.apiKey), ...commonPayloadOpts })
	}
	else if (providerName === 'xAI') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ baseURL: 'https://api.x.ai/v1', apiKey: getApiKey(providerName, thisConfig.apiKey), ...commonPayloadOpts })
	}
	else if (providerName === 'mistral') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ baseURL: 'https://api.mistral.ai/v1', apiKey: getApiKey(providerName, thisConfig.apiKey), ...commonPayloadOpts })
	}
	else if (providerName === 'perplexity') {
		const thisConfig = settingsOfProvider[providerName]
		return new OpenAI({ baseURL: 'https://api.perplexity.ai', apiKey: getApiKey(providerName, thisConfig.apiKey), ...commonPayloadOpts })
	}

	else throw new Error(`Void providerName was invalid: ${providerName}.`)
}


const _sendOpenAICompatibleFIM = async ({ messages: { prefix, suffix, stopTokens }, onFinalMessage, onError, settingsOfProvider, modelName: modelName_, _setAborter, providerName, overridesOfModel }: SendFIMParams_Internal) => {

	const {
		modelName,
		supportsFIM,
		additionalOpenAIPayload,
	} = getModelCapabilities(providerName, modelName_, overridesOfModel)

	if (!supportsFIM) {
		if (modelName === modelName_)
			onError({ message: `Model ${modelName} does not support FIM.`, fullError: null })
		else
			onError({ message: `Model ${modelName_} (${modelName}) does not support FIM.`, fullError: null })
		return
	}

	const openai = await newOpenAICompatibleSDK({ providerName, settingsOfProvider, includeInPayload: additionalOpenAIPayload })
	openai.completions
		.create({
			model: modelName,
			prompt: prefix,
			suffix: suffix,
			stop: stopTokens,
			max_tokens: 300,
		})
		.then(async response => {
			const fullText = response.choices[0]?.text
			onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
		})
		.catch(error => {
			if (error instanceof OpenAI.APIError && error.status === 401) { onError({ message: invalidApiKeyMessage(providerName), fullError: error }); }
			else { onError({ message: error + '', fullError: error }); }
		})
}


const toOpenAICompatibleTool = (toolInfo: InternalToolInfo) => {
	const { name, description, params } = toolInfo

	const paramsWithType: { [s: string]: { description: string; type: 'string' } } = {}
	for (const key in params) { paramsWithType[key] = { ...params[key], type: 'string' } }

	return {
		type: 'function',
		function: {
			name: name,
			// strict: true, // strict mode - https://platform.openai.com/docs/guides/function-calling?api-mode=chat
			description: description,
			parameters: {
				type: 'object',
				properties: params,
				// required: Object.keys(params), // in strict mode, all params are required and additionalProperties is false
				// additionalProperties: false,
			},
		}
	} satisfies OpenAI.Chat.Completions.ChatCompletionTool
}

const openAITools = (chatMode: ChatMode | null, mcpTools: InternalToolInfo[] | undefined) => {
	const allowedTools = availableTools(chatMode, mcpTools)
	if (!allowedTools || Object.keys(allowedTools).length === 0) return null

	const openAITools: OpenAI.Chat.Completions.ChatCompletionTool[] = []
	for (const t in allowedTools ?? {}) {
		openAITools.push(toOpenAICompatibleTool(allowedTools[t]))
	}
	return openAITools
}


// convert LLM tool call to our tool format
const rawToolCallObjOfParamsStr = (name: string, toolParamsStr: string, id: string): RawToolCallObj | null => {
	let input: unknown
	try { input = JSON.parse(toolParamsStr) }
	catch (e) { return null }

	if (input === null) return null
	if (typeof input !== 'object') return null

	const rawParams: RawToolParamsObj = input
	return { id, name, rawParams, doneParams: Object.keys(rawParams), isDone: true }
}


const rawToolCallObjOfAnthropicParams = (toolBlock: Anthropic.Messages.ToolUseBlock): RawToolCallObj | null => {
	const { id, name, input } = toolBlock

	if (input === null) return null
	if (typeof input !== 'object') return null

	const rawParams: RawToolParamsObj = input
	return { id, name, rawParams, doneParams: Object.keys(rawParams), isDone: true }
}


// ------------ OPENAI-COMPATIBLE ------------


const _sendOpenAICompatibleChat = async ({ messages, onText, onFinalMessage, onError, settingsOfProvider, modelSelectionOptions, modelName: modelName_, _setAborter, providerName, chatMode, separateSystemMessage, overridesOfModel, mcpTools }: SendChatParams_Internal) => {
	const {
		modelName,
		specialToolFormat,
		reasoningCapabilities,
		additionalOpenAIPayload,
	} = getModelCapabilities(providerName, modelName_, overridesOfModel)

	const { providerReasoningIOSettings } = getProviderCapabilities(providerName)

	// reasoning
	const { canIOReasoning, openSourceThinkTags } = reasoningCapabilities || {}
	const reasoningInfo = getSendableReasoningInfo('Chat', providerName, modelName_, modelSelectionOptions, overridesOfModel) // user's modelName_ here

	const includeInPayload = {
		...providerReasoningIOSettings?.input?.includeInPayload?.(reasoningInfo),
		...additionalOpenAIPayload
	}

	// tools
	const potentialTools = openAITools(chatMode, mcpTools)
	const nativeToolsObj = potentialTools && specialToolFormat === 'openai-style' ?
		{ tools: potentialTools } as const
		: {}

	// instance
	const openai: OpenAI = await newOpenAICompatibleSDK({ providerName, settingsOfProvider, includeInPayload })
	if (providerName === 'microsoftAzure') {
		// Required to select the model
		(openai as AzureOpenAI).deploymentName = modelName;
	}
	const options: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming = {
		model: modelName,
		messages: messages as any,
		stream: true,
		...nativeToolsObj,
		...additionalOpenAIPayload
		// max_completion_tokens: maxTokens,
	}

	// open source models - manually parse think tokens
	const { needsManualParse: needsManualReasoningParse, nameOfFieldInDelta: nameOfReasoningFieldInDelta } = providerReasoningIOSettings?.output ?? {}
	const manuallyParseReasoning = needsManualReasoningParse && canIOReasoning && openSourceThinkTags
	if (manuallyParseReasoning) {
		const { newOnText, newOnFinalMessage } = extractReasoningWrapper(onText, onFinalMessage, openSourceThinkTags)
		onText = newOnText
		onFinalMessage = newOnFinalMessage
	}

	// manually parse out tool results if XML
	if (!specialToolFormat) {
		const { newOnText, newOnFinalMessage } = extractXMLToolsWrapper(onText, onFinalMessage, chatMode, mcpTools)
		onText = newOnText
		onFinalMessage = newOnFinalMessage
	}

	let fullReasoningSoFar = ''
	let fullTextSoFar = ''

	let toolName = ''
	let toolId = ''
	let toolParamsStr = ''
	let searchedSites: string[] = []

	openai.chat.completions
		.create(options)
		.then(async response => {
			_setAborter(() => response.controller.abort())
			// when receive text
			for await (const chunk of response) {
				searchedSites = mergeSearchedSites(searchedSites, extractSearchedSites(chunk))
				// message
				const newText = chunk.choices[0]?.delta?.content ?? ''
				fullTextSoFar += newText

				// tool call
				for (const tool of chunk.choices[0]?.delta?.tool_calls ?? []) {
					const index = tool.index
					if (index !== 0) continue

					toolName += tool.function?.name ?? ''
					toolParamsStr += tool.function?.arguments ?? '';
					toolId += tool.id ?? ''
				}


				// reasoning
				let newReasoning = ''
				if (nameOfReasoningFieldInDelta) {
					// @ts-ignore
					newReasoning = (chunk.choices[0]?.delta?.[nameOfReasoningFieldInDelta] || '') + ''
					fullReasoningSoFar += newReasoning
				}

				// call onText
				onText({
					fullText: fullTextSoFar,
					fullReasoning: fullReasoningSoFar,
					toolCall: !toolName ? undefined : { name: toolName, rawParams: {}, isDone: false, doneParams: [], id: toolId },
				})

			}
			logSearchedSites(`${providerName} ${modelName}`, searchedSites)
			// on final
			if (!fullTextSoFar && !fullReasoningSoFar && !toolName) {
				onError({ message: 'Void: Response from model was empty.', fullError: null })
			}
			else {
				const toolCall = rawToolCallObjOfParamsStr(toolName, toolParamsStr, toolId)
				const toolCallObj = toolCall ? { toolCall } : {}
				onFinalMessage({ fullText: fullTextSoFar, fullReasoning: fullReasoningSoFar, anthropicReasoning: null, ...toolCallObj });
			}
		})
		// when error/fail - this catches errors of both .create() and .then(for await)
		.catch(error => {
			if (error instanceof OpenAI.APIError && error.status === 401) { onError({ message: invalidApiKeyMessage(providerName), fullError: error }); }
			else { onError({ message: error + '', fullError: error }); }
		})
}



type OpenAIModel = {
	id: string;
	created: number;
	object: 'model';
	owned_by: string;
}
const _openaiCompatibleList = async ({ onSuccess: onSuccess_, onError: onError_, settingsOfProvider, providerName }: ListParams_Internal<OpenAIModel>) => {
	const onSuccess = ({ models }: { models: OpenAIModel[] }) => {
		onSuccess_({ models })
	}
	const onError = ({ error }: { error: string }) => {
		onError_({ error })
	}
	try {
		const openai = await newOpenAICompatibleSDK({ providerName, settingsOfProvider })
		openai.models.list()
			.then(async (response) => {
				const models: OpenAIModel[] = []
				models.push(...response.data)
				while (response.hasNextPage()) {
					models.push(...(await response.getNextPage()).data)
				}
				onSuccess({ models })
			})
			.catch((error) => {
				onError({ error: error + '' })
			})
	}
	catch (error) {
		onError({ error: error + '' })
	}
}

// Division API `/api/models` のレスポンス例 (実 API)
// {
//   providers: [
//     { id: 'anthropic', name: 'Anthropic', apiType: 'anthropic', modelId: '',
//       models: [ { modelId: 'claude-opus-4-7', displayName: 'Claude Opus 4.7' }, ... ] },
//     { id: 'openai', ... },
//   ]
// }
//
// 単一モデルとしてユーザーに選ばせるため、`<providerId>/<modelId>` 形式の文字列を
// modelName として返す。 こうすると後段 (callDivisionGenerateStream) で provider と
// model を分離して `/api/generate/stream` に正しく投げられる。
//
// provider の displayName も providerDisplayName として添える (ロール割り当てのプロバイダ選択肢に使う)。
//
// 後方互換として、他の構造 (data.models[], data.data[], 文字列等) も受け付ける。
//   - models[] / data[] 直下の entry は providerId 不明なので modelId だけ返す。
//   - 文字列 entry はそのまま使う。
const getDivisionAPIModels = (data: any): DivisionAPIModelResponse[] => {
	const orderedModels: DivisionAPIModelResponse[] = []
	const seen = new Set<string>()
	const push = (name: string, providerDisplayName?: string) => {
		const trimmed = name.trim()
		if (!trimmed || seen.has(trimmed)) return
		seen.add(trimmed)
		orderedModels.push(providerDisplayName ? { name: trimmed, providerDisplayName } : { name: trimmed })
	}
	push('division-orchestrator')

	const pickModelId = (model: unknown): string | null => {
		if (typeof model === 'string') return model
		if (!model || typeof model !== 'object') return null
		const m = model as { modelId?: unknown; id?: unknown; name?: unknown; model?: unknown }
		for (const v of [m.modelId, m.id, m.name, m.model]) {
			if (typeof v === 'string' && v.trim()) return v.trim()
		}
		return null
	}

	const addProviderEntry = (provider: unknown) => {
		if (!provider || typeof provider !== 'object') {
			const single = pickModelId(provider)
			if (single) push(single)
			return
		}
		const p = provider as { id?: unknown; name?: unknown; displayName?: unknown; apiType?: unknown; models?: unknown }
		// providerId は id > apiType > name の優先で決定。 すべて欠けるなら "" 扱い。
		const providerId = (
			(typeof p.id === 'string' && p.id.trim()) ? p.id.trim()
				: (typeof p.apiType === 'string' && p.apiType.trim()) ? p.apiType.trim()
					: (typeof p.name === 'string' && p.name.trim()) ? p.name.trim()
						: ''
		)
		const providerDisplayName = (
			(typeof p.displayName === 'string' && p.displayName.trim()) ? p.displayName.trim()
				: (typeof p.name === 'string' && p.name.trim()) ? p.name.trim()
					: providerId
		)
		if (Array.isArray(p.models)) {
			for (const m of p.models) {
				const modelId = pickModelId(m)
				if (!modelId) continue
				if (providerId) push(`${providerId}/${modelId}`, providerDisplayName)
				else push(modelId)
			}
		} else {
			// 配下に models[] が無い provider entry は model として扱う後方互換
			const single = pickModelId(provider)
			if (single) push(single)
		}
	}

	if (Array.isArray(data)) data.forEach(addProviderEntry)
	if (Array.isArray(data?.providers)) data.providers.forEach(addProviderEntry)
	// providers の外側にフラットな models[] が並ぶ別レスポンスへの後方互換
	if (Array.isArray(data?.models)) {
		for (const m of data.models) {
			const modelId = pickModelId(m)
			if (modelId) push(modelId)
		}
	}
	if (Array.isArray(data?.data)) {
		for (const m of data.data) {
			const modelId = pickModelId(m)
			if (modelId) push(modelId)
		}
	}

	return orderedModels
}

const divisionAPIList = async ({ onSuccess: onSuccess_, onError: onError_, settingsOfProvider, divisionApiKey }: ListParams_Internal<DivisionAPIModelResponse>) => {
	const endpoint = settingsOfProvider.divisionAPI.endpoint || defaultProviderSettings.divisionAPI.endpoint
	const url = `${endpoint.replace(/\/+$/, '')}/api/models`

	try {
		// 認証は (1) ユーザーが UI で設定した divisionApiKey, (2) 環境変数 DIVISION_API_KEY,
		// の順にフォールバック。チャット送信側と同じ規約。空なら無認証で叩く。
		const apiKey = (divisionApiKey || process.env.DIVISION_API_KEY || '').trim()
		const headers: Record<string, string> = { 'Accept': 'application/json' }
		if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`

		const response = await fetch(url, { headers })
		if (!response.ok) {
			let bodySnippet = ''
			try { bodySnippet = (await response.text()).slice(0, 200) } catch { /* ignore */ }
			const msg = `Division API /api/models failed: ${response.status} ${response.statusText}${bodySnippet ? ` — ${bodySnippet}` : ''}`
			console.warn('[DivisionAPI]', msg, { url, hasApiKey: !!apiKey })
			onError_({ error: msg })
			return
		}

		const data = await response.json()
		const models = getDivisionAPIModels(data)
		if (models.length === 0) {
			const msg = 'Division API /api/models response did not contain any models.'
			console.warn('[DivisionAPI]', msg, { url, data })
			onError_({ error: msg })
			return
		}

		onSuccess_({ models })
	}
	catch (error) {
		console.warn('[DivisionAPI] /api/models fetch threw:', error, { url })
		onError_({ error: error + '' })
	}
}




// ------------ ANTHROPIC (HELPERS) ------------
const toAnthropicTool = (toolInfo: InternalToolInfo) => {
	const { name, description, params } = toolInfo
	const paramsWithType: { [s: string]: { description: string; type: 'string' } } = {}
	for (const key in params) { paramsWithType[key] = { ...params[key], type: 'string' } }
	return {
		name: name,
		description: description,
		input_schema: {
			type: 'object',
			properties: paramsWithType,
			// required: Object.keys(params),
		},
	} satisfies Anthropic.Messages.Tool
}

const anthropicTools = (chatMode: ChatMode | null, mcpTools: InternalToolInfo[] | undefined) => {
	const allowedTools = availableTools(chatMode, mcpTools)
	if (!allowedTools || Object.keys(allowedTools).length === 0) return null

	const anthropicTools: Anthropic.Messages.ToolUnion[] = []
	for (const t in allowedTools ?? {}) {
		anthropicTools.push(toAnthropicTool(allowedTools[t]))
	}
	return anthropicTools
}



// ------------ ANTHROPIC ------------
const sendAnthropicChat = async ({ messages, providerName, onText, onFinalMessage, onError, settingsOfProvider, modelSelectionOptions, overridesOfModel, modelName: modelName_, _setAborter, separateSystemMessage, chatMode, mcpTools }: SendChatParams_Internal) => {
	const {
		modelName,
		specialToolFormat,
	} = getModelCapabilities(providerName, modelName_, overridesOfModel)

	const thisConfig = settingsOfProvider.anthropic
	const { providerReasoningIOSettings } = getProviderCapabilities(providerName)

	// reasoning
	const reasoningInfo = getSendableReasoningInfo('Chat', providerName, modelName_, modelSelectionOptions, overridesOfModel) // user's modelName_ here
	const includeInPayload = providerReasoningIOSettings?.input?.includeInPayload?.(reasoningInfo) || {}

	// anthropic-specific - max tokens
	const maxTokens = getReservedOutputTokenSpace(providerName, modelName_, { isReasoningEnabled: !!reasoningInfo?.isReasoningEnabled, overridesOfModel })

	// tools
	const potentialTools = anthropicTools(chatMode, mcpTools)
	const nativeToolsObj: { tools?: Anthropic.Messages.ToolUnion[] } = potentialTools && specialToolFormat === 'anthropic-style' ?
		{ tools: potentialTools as Anthropic.Messages.ToolUnion[] }
		: {}


	// instance
	const anthropic = new Anthropic({
		apiKey: getApiKey(providerName, thisConfig.apiKey),
		dangerouslyAllowBrowser: true
	});

	// manually parse out tool results if XML
	if (!specialToolFormat) {
		const { newOnText, newOnFinalMessage } = extractXMLToolsWrapper(onText, onFinalMessage, chatMode, mcpTools)
		onText = newOnText
		onFinalMessage = newOnFinalMessage
	}

	// Built-in web search (server tool: Anthropic runs it, so it never comes back as our tool call)
	const webSearchTool = { type: 'web_search_20250305', name: 'web_search', max_uses: 5 }

	const startStream = (withWebSearch: boolean) => {
		const tools = [
			...(nativeToolsObj.tools ?? []),
			...(withWebSearch ? [webSearchTool] : []),
		]
		const stream = anthropic.messages.stream({
			system: separateSystemMessage ?? undefined,
			messages: messages as AnthropicLLMChatMessage[],
			model: modelName,
			max_tokens: maxTokens ?? 4_096, // anthropic requires this
			...includeInPayload,
			...(tools.length ? { tools: tools as Anthropic.Messages.ToolUnion[], tool_choice: { type: 'auto' } as const } : {}),
		})

		// when receive text
		let fullText = ''
		let fullReasoning = ''

		let fullToolName = ''
		let fullToolParams = ''
		// input_json_delta also streams the web search query (server_tool_use); only our tool_use is a tool call
		let activeBlockType = ''
		let emitted = false


		const runOnText = () => {
			emitted = true
			onText({
				fullText,
				fullReasoning,
				toolCall: !fullToolName ? undefined : { name: fullToolName, rawParams: {}, isDone: false, doneParams: [], id: 'dummy' },
			})
		}
		// there are no events for tool_use, it comes in at the end
		stream.on('streamEvent', e => {
			// start block
			if (e.type === 'content_block_start') {
				activeBlockType = e.content_block.type
				if (e.content_block.type === 'text') {
					if (fullText) fullText += '\n\n' // starting a 2nd text block
					fullText += e.content_block.text
					runOnText()
				}
				else if (e.content_block.type === 'thinking') {
					if (fullReasoning) fullReasoning += '\n\n' // starting a 2nd reasoning block
					fullReasoning += e.content_block.thinking
					runOnText()
				}
				else if (e.content_block.type === 'redacted_thinking') {
					console.log('delta', e.content_block.type)
					if (fullReasoning) fullReasoning += '\n\n' // starting a 2nd reasoning block
					fullReasoning += '[redacted_thinking]'
					runOnText()
				}
				else if (e.content_block.type === 'tool_use') {
					fullToolName += e.content_block.name ?? '' // anthropic gives us the tool name in the start block
					runOnText()
				}
			}

			// delta
			else if (e.type === 'content_block_delta') {
				if (e.delta.type === 'text_delta') {
					fullText += e.delta.text
					runOnText()
				}
				else if (e.delta.type === 'thinking_delta') {
					fullReasoning += e.delta.thinking
					runOnText()
				}
				else if (e.delta.type === 'input_json_delta' && activeBlockType === 'tool_use') { // tool use
					fullToolParams += e.delta.partial_json ?? '' // anthropic gives us the partial delta (string) here - https://docs.anthropic.com/en/api/messages-streaming
					runOnText()
				}
			}
		})

		// on done - (or when error/fail) - this is called AFTER last streamEvent
		stream.on('finalMessage', (response) => {
			logSearchedSites(`Anthropic ${modelName}`, extractSearchedSites(response))
			const anthropicReasoning = response.content.filter(c => c.type === 'thinking' || c.type === 'redacted_thinking')
			const tools = response.content.filter(c => c.type === 'tool_use')
			// console.log('TOOLS!!!!!!', JSON.stringify(tools, null, 2))
			// console.log('TOOLS!!!!!!', JSON.stringify(response, null, 2))
			const toolCall = tools[0] && rawToolCallObjOfAnthropicParams(tools[0])
			const toolCallObj = toolCall ? { toolCall } : {}

			onFinalMessage({ fullText, fullReasoning, anthropicReasoning, ...toolCallObj })
		})
		// on error
		stream.on('error', (error) => {
			// The model or the organization cannot use web search: ask again without it
			if (withWebSearch && !emitted && isWebSearchRejectedError(error)) {
				console.log(`[Anthropic ${modelName}] web search rejected; retrying without it: ${error}`)
				startStream(false)
				return
			}
			if (error instanceof Anthropic.APIError && error.status === 401) { onError({ message: invalidApiKeyMessage(providerName), fullError: error }) }
			else { onError({ message: error + '', fullError: error }) }
		})
		_setAborter(() => stream.controller.abort())
	}
	startStream(isDefaultWebSearchEnabled(process.env))
}



// ------------ MISTRAL ------------
// https://docs.mistral.ai/api/#tag/fim
const sendMistralFIM = ({ messages, onFinalMessage, onError, settingsOfProvider, overridesOfModel, modelName: modelName_, _setAborter, providerName }: SendFIMParams_Internal) => {
	const { modelName, supportsFIM } = getModelCapabilities(providerName, modelName_, overridesOfModel)
	if (!supportsFIM) {
		if (modelName === modelName_)
			onError({ message: `Model ${modelName} does not support FIM.`, fullError: null })
		else
			onError({ message: `Model ${modelName_} (${modelName}) does not support FIM.`, fullError: null })
		return
	}

	const mistral = new MistralCore({ apiKey: getApiKey(providerName, settingsOfProvider.mistral.apiKey) })
	fimComplete(mistral,
		{
			model: modelName,
			prompt: messages.prefix,
			suffix: messages.suffix,
			stream: false,
			maxTokens: 300,
			stop: messages.stopTokens,
		})
		.then(async response => {

			// unfortunately, _setAborter() does not exist
			let content = response?.ok ? response.value.choices?.[0]?.message?.content ?? '' : '';
			const fullText = typeof content === 'string' ? content
				: content.map(chunk => (chunk.type === 'text' ? chunk.text : '')).join('')

			onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
		})
		.catch(error => {
			onError({ message: error + '', fullError: error });
		})
}


// ------------ OLLAMA ------------
const newOllamaSDK = ({ endpoint }: { endpoint: string }) => {
	// if endpoint is empty, normally ollama will send to 11434, but we want it to fail - the user should type it in
	if (!endpoint) throw new Error(`Ollama Endpoint was empty (please enter ${defaultProviderSettings.ollama.endpoint} in Void if you want the default url).`)
	const ollama = new Ollama({ host: endpoint })
	return ollama
}

const ollamaList = async ({ onSuccess: onSuccess_, onError: onError_, settingsOfProvider }: ListParams_Internal<OllamaModelResponse>) => {
	const onSuccess = ({ models }: { models: OllamaModelResponse[] }) => {
		onSuccess_({ models })
	}
	const onError = ({ error }: { error: string }) => {
		onError_({ error })
	}
	try {
		const thisConfig = settingsOfProvider.ollama
		const ollama = newOllamaSDK({ endpoint: thisConfig.endpoint })
		ollama.list()
			.then((response) => {
				const { models } = response
				onSuccess({ models })
			})
			.catch((error) => {
				onError({ error: error + '' })
			})
	}
	catch (error) {
		onError({ error: error + '' })
	}
}

const sendOllamaFIM = ({ messages, onFinalMessage, onError, settingsOfProvider, modelName, _setAborter }: SendFIMParams_Internal) => {
	const thisConfig = settingsOfProvider.ollama
	const ollama = newOllamaSDK({ endpoint: thisConfig.endpoint })

	let fullText = ''
	ollama.generate({
		model: modelName,
		prompt: messages.prefix,
		suffix: messages.suffix,
		options: {
			stop: messages.stopTokens,
			num_predict: 300, // max tokens
			// repeat_penalty: 1,
		},
		raw: true,
		stream: true, // stream is not necessary but lets us expose the
	})
		.then(async stream => {
			_setAborter(() => stream.abort())
			for await (const chunk of stream) {
				const newText = chunk.response
				fullText += newText
			}
			onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null })
		})
		// when error/fail
		.catch((error) => {
			onError({ message: error + '', fullError: error })
		})
}

// ---------------- GEMINI NATIVE IMPLEMENTATION ----------------

const toGeminiFunctionDecl = (toolInfo: InternalToolInfo) => {
	const { name, description, params } = toolInfo
	return {
		name,
		description,
		parameters: {
			type: Type.OBJECT,
			properties: Object.entries(params).reduce((acc, [key, value]) => {
				acc[key] = {
					type: Type.STRING,
					description: value.description
				};
				return acc;
			}, {} as Record<string, Schema>)
		}
	} satisfies FunctionDeclaration
}

const geminiTools = (chatMode: ChatMode | null, mcpTools: InternalToolInfo[] | undefined): GeminiTool[] | null => {
	const allowedTools = availableTools(chatMode, mcpTools)
	if (!allowedTools || Object.keys(allowedTools).length === 0) return null
	const functionDecls: FunctionDeclaration[] = []
	for (const t in allowedTools ?? {}) {
		functionDecls.push(toGeminiFunctionDecl(allowedTools[t]))
	}
	const tools: GeminiTool = { functionDeclarations: functionDecls, }
	return [tools]
}



// Implementation for Gemini using Google's native API
const sendGeminiChat = async ({
	messages,
	separateSystemMessage,
	onText,
	onFinalMessage,
	onError,
	settingsOfProvider,
	overridesOfModel,
	modelName: modelName_,
	_setAborter,
	providerName,
	modelSelectionOptions,
	chatMode,
	mcpTools,
}: SendChatParams_Internal) => {

	if (providerName !== 'gemini') throw new Error(`Sending Gemini chat, but provider was ${providerName}`)

	const thisConfig = settingsOfProvider[providerName]

	const {
		modelName,
		specialToolFormat,
		// reasoningCapabilities,
	} = getModelCapabilities(providerName, modelName_, overridesOfModel)

	// const { providerReasoningIOSettings } = getProviderCapabilities(providerName)

	// reasoning
	// const { canIOReasoning, openSourceThinkTags, } = reasoningCapabilities || {}
	const reasoningInfo = getSendableReasoningInfo('Chat', providerName, modelName_, modelSelectionOptions, overridesOfModel) // user's modelName_ here
	// const includeInPayload = providerReasoningIOSettings?.input?.includeInPayload?.(reasoningInfo) || {}

	const thinkingConfig: ThinkingConfig | undefined = !reasoningInfo?.isReasoningEnabled ? undefined
		: reasoningInfo.type === 'budget_slider_value' ?
			{ thinkingBudget: reasoningInfo.reasoningBudget }
			: undefined

	// tools
	const potentialTools = geminiTools(chatMode, mcpTools)
	const toolConfig = potentialTools && specialToolFormat === 'gemini-style' ?
		potentialTools
		: undefined

	// instance
	const genAI = new GoogleGenAI({ apiKey: getApiKey(providerName, thisConfig.apiKey) || '' });


	// manually parse out tool results if XML
	if (!specialToolFormat) {
		const { newOnText, newOnFinalMessage } = extractXMLToolsWrapper(onText, onFinalMessage, chatMode, mcpTools)
		onText = newOnText
		onFinalMessage = newOnFinalMessage
	}

	// Built-in Google Search grounding. Gemini 2.x cannot mix it with function calling,
	// so there it is only sent when no function tools are; Gemini 3+ takes both.
	const canMixSearchWithFunctions = /gemini-([3-9]|\d{2,})/i.test(modelName)
	const wantWebSearch = isDefaultWebSearchEnabled(process.env) && (!toolConfig || canMixSearchWithFunctions)

	const startStream = (withWebSearch: boolean) => {
		let fullReasoningSoFar = ''
		let fullTextSoFar = ''

		let toolName = ''
		let toolParamsStr = ''
		let toolId = ''
		let searchedSites: string[] = []
		let emitted = false

		const tools: GeminiTool[] = [
			...(toolConfig ?? []),
			...(withWebSearch ? [{ googleSearch: {} } as GeminiTool] : []),
		]

		genAI.models.generateContentStream({
			model: modelName,
			config: {
				systemInstruction: separateSystemMessage,
				thinkingConfig: thinkingConfig,
				tools: tools.length ? tools : undefined,
			},
			contents: messages as GeminiLLMChatMessage[],
		})
			.then(async (stream) => {
				_setAborter(() => { stream.return(fullTextSoFar); });

				// Process the stream
				for await (const chunk of stream) {
					searchedSites = mergeSearchedSites(searchedSites, extractSearchedSites(chunk))
					// message
					const newText = chunk.text ?? ''
					fullTextSoFar += newText

					// tool call
					const functionCalls = chunk.functionCalls
					if (functionCalls && functionCalls.length > 0) {
						const functionCall = functionCalls[0] // Get the first function call
						toolName = functionCall.name ?? ''
						toolParamsStr = JSON.stringify(functionCall.args ?? {})
						toolId = functionCall.id ?? ''
					}

					// (do not handle reasoning yet)

					// call onText
					emitted = true
					onText({
						fullText: fullTextSoFar,
						fullReasoning: fullReasoningSoFar,
						toolCall: !toolName ? undefined : { name: toolName, rawParams: {}, isDone: false, doneParams: [], id: toolId },
					})
				}

				logSearchedSites(`Gemini ${modelName}`, searchedSites)
				// on final
				if (!fullTextSoFar && !fullReasoningSoFar && !toolName) {
					onError({ message: 'Void: Response from model was empty.', fullError: null })
				} else {
					if (!toolId) toolId = generateUuid() // ids are empty, but other providers might expect an id
					const toolCall = rawToolCallObjOfParamsStr(toolName, toolParamsStr, toolId)
					const toolCallObj = toolCall ? { toolCall } : {}
					onFinalMessage({ fullText: fullTextSoFar, fullReasoning: fullReasoningSoFar, anthropicReasoning: null, ...toolCallObj });
				}
			})
			.catch(error => {
				// The model cannot use Google Search here: ask again without it
				if (withWebSearch && !emitted && isWebSearchRejectedError(error)) {
					console.log(`[Gemini ${modelName}] web search rejected; retrying without it: ${error}`)
					startStream(false)
					return
				}
				const message = error?.message
				if (typeof message === 'string') {

					if (error.message?.includes('API key')) {
						onError({ message: invalidApiKeyMessage(providerName), fullError: error });
					}
					else if (error?.message?.includes('429')) {
						onError({ message: 'Rate limit reached. ' + error, fullError: error });
					}
					else
						onError({ message: error + '', fullError: error });
				}
				else {
					onError({ message: error + '', fullError: error });
				}
			})
	}
	startStream(wantWebSearch)
};



// --------- DIVISION API ---------

// アプリ制作の生きた文書 (.division の下)。マーケットリサーチ → 仕様書 → デザイン の順に作り、coder は仕様書とデザインから実装する。
const MARKET_RESEARCH_FILE = 'market-research.md';
/** 以前のマーケットリサーチ (論文) のファイル。market-research.md が無ければこれをマーケットリサーチとして読む */
const LEGACY_PAPER_FILE = 'paper.md';
const SPEC_FILE = 'specification.md';
/** 生きた文書の以前の版の置き場 (.division/history/<market-research|specification|design>/<時刻>/) */
const HISTORY_DIR = 'history';

/** マーケットリサーチ・仕様書・デザインのどれかなら true (常に保存し、更新はするが一新しない) */
const isLivingDocument = (filename: string): boolean =>
	filename === MARKET_RESEARCH_FILE || filename === LEGACY_PAPER_FILE || filename === SPEC_FILE || filename.startsWith(`${DESIGN_DIR}/`);

/**
 * 生きた文書の今の版があるファイル名。market-research.md がまだ無く、以前の paper.md があれば paper.md
 * (その内容を引き継いで market-research.md に書く)。
 */
const livingSourceName = (divisionDir: string, filename: string): string =>
	filename === MARKET_RESEARCH_FILE && !fs.existsSync(path.join(divisionDir, MARKET_RESEARCH_FILE)) && fs.existsSync(path.join(divisionDir, LEGACY_PAPER_FILE))
		? LEGACY_PAPER_FILE : filename;

/**
 * 生きた文書を書き換える前に、今の版を .division/history/ に写す。
 * ロールが文書を丸ごと書き直してしまっても、以前の版は失われない。
 */
const snapshotLivingDocument = (divisionDir: string, target: string): string | null => {
	const filename = livingSourceName(divisionDir, target);
	const isDesign = filename.startsWith(`${DESIGN_DIR}/`);
	const source = path.join(divisionDir, isDesign ? DESIGN_DIR : filename);
	if (!fs.existsSync(source)) return null;
	const name = isDesign ? DESIGN_DIR : filename.replace(/\.md$/, '');
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	const dest = path.join(divisionDir, HISTORY_DIR, name, stamp);
	try {
		fs.mkdirSync(dest, { recursive: true });
		fs.cpSync(source, path.join(dest, path.basename(source)), { recursive: true });
		return `.division/${HISTORY_DIR}/${name}/${stamp}`;
	} catch (_e) { /* the write still happens; history is best effort */ return null; }
};

/** 生きた文書の今の本文 (デザインは全ページをつないだもの)。差分の行数を数えるのに使う。 */
const readLivingDocument = (divisionDir: string, filename: string): string => {
	try {
		if (filename.startsWith(`${DESIGN_DIR}/`)) {
			const dir = path.join(divisionDir, DESIGN_DIR);
			return sortDesignPageNames(fs.readdirSync(dir).filter(n => /\.html?$/i.test(n)))
				.map(n => `<!-- ${n} -->\n${fs.readFileSync(path.join(dir, n), 'utf-8')}`).join('\n');
		}
		return fs.readFileSync(path.join(divisionDir, livingSourceName(divisionDir, filename)), 'utf-8');
	} catch { return ''; }
};

/**
 * 生きた文書を更新したら、何を・なぜ変えたかを .division/changes.md に 1 件追記する。
 * 理由は文書の「## 変更履歴」の最後の行 (ロールが書く) から取る。変わっていなければ書かない。
 */
const recordLivingDocumentChange = (divisionDir: string, filename: string, role: string, title: string, request: string, before: string, after: string, snapshot: string | null, why?: string): void => {
	const { added, removed } = lineChanges(before, after);
	if (added === 0 && removed === 0) return;
	const isDesign = filename.startsWith(`${DESIGN_DIR}/`);
	const label = isDesign ? `デザイン (.division/${DESIGN_DIR}/)` : (filename === MARKET_RESEARCH_FILE || filename === LEGACY_PAPER_FILE) ? `マーケットリサーチ (.division/${filename})` : `仕様書 (.division/${SPEC_FILE})`;
	try {
		const file = path.join(divisionDir, CHANGES_FILE);
		if (!fs.existsSync(file)) fs.writeFileSync(file, CHANGES_HEADER, 'utf-8');
		fs.appendFileSync(file, changeEntry({ label, role, title, request, why: why ?? latestChangeNote(after), added, removed, snapshot }), 'utf-8');
	} catch (_e) { /* the change log is best effort */ }
};

/** .division/goal.md の今の内容 (無ければ '') */
const readGoalFile = (workspaceFolderPath: string | undefined): string => {
	if (!workspaceFolderPath) return '';
	try { return fs.readFileSync(path.join(workspaceFolderPath, '.division', GOAL_FILE), 'utf-8'); } catch { return ''; }
};

/** プロジェクトの目的。goal.md が無ければユーザーの最初の依頼から作る (以後 AI は変更しない)。 */
const ensureGoalFile = (workspaceFolderPath: string | undefined, request: string): string => {
	if (!workspaceFolderPath) return '';
	const current = readGoalFile(workspaceFolderPath);
	if (current.trim() || !request.trim()) return current;
	const content = goalDocument(request);
	try {
		fs.mkdirSync(path.join(workspaceFolderPath, '.division'), { recursive: true });
		fs.writeFileSync(path.join(workspaceFolderPath, '.division', GOAL_FILE), content, 'utf-8');
		return content;
	} catch { return ''; }
};

/** goal.md (ワークスペース内の絶対パス) なら true */
const isGoalFilePath = (workspaceFolderPath: string, filePath: string): boolean =>
	path.resolve(workspaceFolderPath, filePath) === path.resolve(workspaceFolderPath, '.division', GOAL_FILE);

/** .division/<filename> の今の内容 (無ければ '') */
const readDivisionFile = (workspaceFolderPath: string | undefined, filename: string): string => {
	if (!workspaceFolderPath) return '';
	try { return fs.readFileSync(path.join(workspaceFolderPath, '.division', filename), 'utf-8').trim(); } catch { return ''; }
};

/** マーケットリサーチの今の内容。market-research.md が無ければ以前の paper.md (どちらも無ければ '') */
const readMarketResearchFile = (workspaceFolderPath: string | undefined): string =>
	readDivisionFile(workspaceFolderPath, MARKET_RESEARCH_FILE) || readDivisionFile(workspaceFolderPath, LEGACY_PAPER_FILE);

// Flow MD file management: save each flow's result as a structured MD document
const FLOW_ROLE_TO_FILENAME: Record<string, string> = {
	'leader': 'LEADER.md',
	'coder': 'CODER.md',
	'coding': 'CODER.md',
	// designer は .division/design/ に画面ごとの HTML を書く (common/designPages.ts)。ここには先頭ページを置く。
	'design': `${DESIGN_DIR}/${DESIGN_INDEX_PAGE}`,
	'designer': `${DESIGN_DIR}/${DESIGN_INDEX_PAGE}`,
	// アプリ制作の流れ: マーケットリサーチ (market-research.md) → 仕様書 (specification.md) → デザイン (design/) → coder の実装。
	// この 3 つは常に保存され、更新はするが一新はしない (isLivingDocument)。
	'search': MARKET_RESEARCH_FILE,
	'searcher': MARKET_RESEARCH_FILE,
	'file-search': 'FILE.md',
	'filesearch': 'FILE.md',
	'file_search': 'FILE.md',
	'file-searcher': 'FILE.md',
	'filesearcher': 'FILE.md',
	'research': MARKET_RESEARCH_FILE,
	'researcher': MARKET_RESEARCH_FILE,
	'deep-research': MARKET_RESEARCH_FILE,
	'deep-researcher': MARKET_RESEARCH_FILE,
	'review': 'REVIEW.md',
	'reviewer': 'REVIEW.md',
	'writing': SPEC_FILE,
	'writer': SPEC_FILE,
	'planning': 'PLANNING.md',
	'planner': 'PLANNING.md',
	'ideaman': 'IDEAMAN.md',
	'image': 'IMAGE.md',
};

// The designer answers with one self-contained HTML document per screen, each in a
// ```html <file name> block. Every page is written to .division/design/<name>.html;
// pages the designer did not output this time are kept. Returns the written paths.
const writeDesignPages = (divisionDir: string, content: string): string[] => {
	const pages = splitDesignPages(content);
	if (pages.length === 0) { return []; }
	const dir = path.join(divisionDir, DESIGN_DIR);
	fs.mkdirSync(dir, { recursive: true });
	return pages.map(page => {
		const filePath = path.join(dir, page.name);
		fs.writeFileSync(filePath, page.html, 'utf-8');
		return filePath;
	});
};

/** .division/design/ にあるページ名 (index.html が先頭) */
const listDesignPages = (workspaceFolderPath: string): string[] => {
	try {
		const names = fs.readdirSync(path.join(workspaceFolderPath, '.division', DESIGN_DIR)).filter(n => /\.html?$/i.test(n));
		return sortDesignPageNames(names);
	} catch {
		return [];
	}
};

const saveFlowResultAsMd = (
	workspaceFolderPath: string,
	role: string,
	_title: string,
	content: string,
	_sessionId: string,
	append: boolean = false,
	/** The request the change was made for (recorded in .division/changes.md). */
	request: string = '',
): string | null => {
	const filename = FLOW_ROLE_TO_FILENAME[role.toLowerCase()];
	if (!filename || !workspaceFolderPath) return null;

	const divisionDir = path.join(workspaceFolderPath, '.division');
	const filePath = path.join(divisionDir, filename);

	try {
		fs.mkdirSync(divisionDir, { recursive: true });
		const living = isLivingDocument(filename);
		const before = living ? readLivingDocument(divisionDir, filename) : '';
		const snapshot = living ? snapshotLivingDocument(divisionDir, filename) : null;
		if (filename.startsWith(`${DESIGN_DIR}/`)) {
			// Appending with a Markdown rule would break the documents, so pages are always replaced.
			const written = writeDesignPages(divisionDir, content);
			if (written.length === 0) { return null; }
			recordLivingDocumentChange(divisionDir, filename, role, _title, request, before, readLivingDocument(divisionDir, filename), snapshot,
				written.length ? `次のページを更新: ${written.map(p => path.basename(p)).join(', ')}` : undefined);
			return written.find(p => path.basename(p) === DESIGN_INDEX_PAGE) ?? written[0] ?? null;
		} else if (append && fs.existsSync(filePath)) {
			const existing = fs.readFileSync(filePath, 'utf-8');
			fs.writeFileSync(filePath, existing + '\n\n---\n\n' + content, 'utf-8');
		} else {
			fs.writeFileSync(filePath, content, 'utf-8');
		}
		if (living) recordLivingDocumentChange(divisionDir, filename, role, _title, request, before, readLivingDocument(divisionDir, filename), snapshot);
		return filePath;
	} catch (_e) {
		return null;
	}
};

// role に対応する .division/*.md の出力先情報。ファイルを生成しない role
// (leader 自身など、FLOW_ROLE_TO_FILENAME に無い role) の場合は null。
const buildMdFileInfo = (workspaceFolderPath: string, role: string): { mdFileName: string; mdFilePath: string } | null => {
	const filename = FLOW_ROLE_TO_FILENAME[role.toLowerCase()];
	if (!filename) return null;
	return { mdFileName: filename, mdFilePath: path.join(workspaceFolderPath, '.division', filename) };
};

// Division API の image ロールは生成画像を base64 (生の base64 または
// `data:image/<type>;base64,...` data URI) で返す。チャット欄に巨大な
// base64 文字列をそのまま流すとUIが著しく重くなるため、デコードして
// `.division/images/` 配下に実ファイルとして書き出し、出力テキスト中の
// base64 部分は相対パスの markdown 画像参照に置き換える。
const IMAGE_EXT_BY_MIME: Record<string, string> = {
	png: 'png', jpeg: 'jpeg', jpg: 'jpeg', gif: 'gif', webp: 'webp', 'svg+xml': 'svg',
};

const saveBase64ImageFile = (
	workspaceFolderPath: string,
	base64Data: string,
	ext: string,
	sessionId: string,
	index: number,
): string | null => {
	try {
		const imagesDir = path.join(workspaceFolderPath, '.division', 'images');
		fs.mkdirSync(imagesDir, { recursive: true });
		const filename = `image-${sessionId}-${index}.${ext}`;
		const filePath = path.join(imagesDir, filename);
		fs.writeFileSync(filePath, Buffer.from(base64Data, 'base64'));
		return filePath;
	} catch (_e) {
		return null;
	}
};

// output 内の base64 画像データを検出して実ファイル化し、markdown の画像
// 参照に差し替えた文字列を返す。data URI が見つからない場合は、200 文字
// 以上の base64 のみからなるブロック（生の base64 レスポンス）にフォール
// バックする。画像が見つからなければ output をそのまま返す。
const extractAndSaveBase64Images = (
	output: string,
	workspaceFolderPath: string,
	sessionId: string,
): { markdown: string; savedImagePaths: string[] } => {
	const savedImagePaths: string[] = [];
	let index = 0;

	const dataUriRe = /data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);base64,([A-Za-z0-9+/=]+)/g;
	let markdown = output.replace(dataUriRe, (full: string, imgExt: string, base64Data: string) => {
		const ext = IMAGE_EXT_BY_MIME[imgExt.toLowerCase()] || 'png';
		index++;
		const filePath = saveBase64ImageFile(workspaceFolderPath, base64Data, ext, sessionId, index);
		if (!filePath) return full;
		savedImagePaths.push(filePath);
		const relPath = path.relative(path.join(workspaceFolderPath, '.division'), filePath).split(path.sep).join('/');
		return `![Generated image ${index}](${relPath})`;
	});

	if (savedImagePaths.length === 0) {
		const bareBase64Re = /(^|\n)([A-Za-z0-9+/]{200,}={0,2})(?=\n|$)/g;
		markdown = markdown.replace(bareBase64Re, (full: string, prefix: string, base64Data: string) => {
			index++;
			const filePath = saveBase64ImageFile(workspaceFolderPath, base64Data, 'png', sessionId, index);
			if (!filePath) return full;
			savedImagePaths.push(filePath);
			const relPath = path.relative(path.join(workspaceFolderPath, '.division'), filePath).split(path.sep).join('/');
			return `${prefix}![Generated image ${index}](${relPath})`;
		});
	}

	return { markdown, savedImagePaths };
};

// 承認モード ("各 MD ファイルで承認を得るモード") 用の一時停止状態。
// フローが一時停止するたびに `.division/.orchestration-state.json` に
// 書き出し、ユーザーが承認 (approveOrchestration IPC) すると `approved: true`
// になった状態で次回の sendDivisionAPIChat 呼び出しから読み直され、
// 続き (nextIndex / reviewer) から再開する。
type OrchestrationTaskLike = {
	taskId: string;
	role: string;
	title: string;
	input?: string;
	output?: string;
	provider?: string;
	dependsOn?: string[];
	description?: string;
	reason?: string;
	mode?: string;
	approval?: boolean;
	systemPrompt?: string;
};
type OrchestrationTaskOutput = {
	role: string;
	title: string;
	output: string;
	mdFileName?: string;
	mdFilePath?: string;
};
type OrchestrationState = {
	approved: boolean;
	workspaceFolderPath: string;
	sessionId: string;
	currentInput: string;
	tasks: OrchestrationTaskLike[];
	taskOutputs: OrchestrationTaskOutput[];
	nextIndex: number;
	totalSteps: number;
	reviewerDone: boolean;
	editedOutputs?: Array<{ mdFileName: string; mdContent: string }>;
	/**
	 * 承認モードで Leader が作ったワークフロー案 (.division/workflow.json) の承認待ち。
	 * 承認 IPC で approvedWorkflow (図で編集した内容) か feedback (差し戻し) が入る。
	 */
	workflowReview?: {
		workflow: DivisionWorkflow;
		goal: DivisionGoal | null;
		approvedWorkflow?: DivisionWorkflow;
		feedback?: string;
	};
	/** 承認した .division/workflow.json のステップをそのまま実行している (最後に Reviewer を足さない) */
	fromWorkflowFile?: boolean;
	/** ドリフト検証で止めた coder のステップ (nextIndex)。承認して再開したら、そのステップは検証し直さない。 */
	driftAcknowledged?: boolean;
	/** 目標ループを「ラウンドごとに確認」で止めたときの続きの情報 */
	goalLoop?: {
		goal: DivisionGoal | null;
		lastVerdict: DivisionVerdict;
		lastReviewOutput: string;
		round: number;
		maxRounds: number;
		producedFiles: [string, string][];
		lastCommandResults?: CommandRunResult[];
	};
};

const orchestrationStatePath = (workspaceFolderPath: string): string =>
	path.join(workspaceFolderPath, '.division', '.orchestration-state.json');

const readOrchestrationState = (workspaceFolderPath: string): OrchestrationState | null => {
	try {
		const p = orchestrationStatePath(workspaceFolderPath);
		if (!fs.existsSync(p)) return null;
		return JSON.parse(fs.readFileSync(p, 'utf-8')) as OrchestrationState;
	} catch (_e) {
		return null;
	}
};

const writeOrchestrationState = (workspaceFolderPath: string, state: OrchestrationState): void => {
	try {
		const dir = path.join(workspaceFolderPath, '.division');
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(orchestrationStatePath(workspaceFolderPath), JSON.stringify(state, null, 2), 'utf-8');
	} catch (_e) { /* ignore */ }
};

// ディスク上の .division/workflow.json を読む (無い・壊れている場合は null)。
// ワークフローのエディタは保存するとここに書くので、承認時の正はこのファイル。
const readWorkflowFile = (workspaceFolderPath: string): DivisionWorkflow | null => {
	try {
		const p = path.join(workspaceFolderPath, '.division', WORKFLOW_FILE_NAME);
		if (!fs.existsSync(p)) return null;
		return normalizeWorkflow(fs.readFileSync(p, 'utf-8'));
	} catch (_e) {
		return null;
	}
};

// フロー完了 (Reviewer 完了 or 却下) 時に一時停止状態を掃除する。
const clearOrchestrationState = (workspaceFolderPath: string): void => {
	try {
		const p = orchestrationStatePath(workspaceFolderPath);
		if (fs.existsSync(p)) fs.unlinkSync(p);
	} catch (_e) { /* ignore */ }
};



// Auto file create/edit: extract code blocks from AI output
// For NEW files: creates them via fs (directories need creation)
// For EDIT operations (SEARCH/REPLACE): returns FileOperationItem for renderer to apply via editCodeService
// For commands (bash/terminal): returns CommandOperationItem for renderer to execute
// SEARCH/REPLACE 区切り行を全バリアントに対応した正規表現で検出する。
//
// 検出対象 (1 行で1ペア):
//   開始: <<<SEARCH | <<<<<<< SEARCH | <<<<<<< ORIGINAL  (山括弧 3 個以上)
//   区切: === | ======= | =====... (= が 3 個以上)
//   終端: >>>REPLACE | >>>>>>> REPLACE | >>>>>>> UPDATED (山括弧 3 個以上)
//
// 行末に余白があってもよい。 ラベル後に余白や追加文字があっても良い (`<<<<<<< SEARCH foo.ts` 等)
// にゆるやかに対応するため、ラベルだけマッチさせ後ろは行末まで許容する。
const SEARCH_REPLACE_PAIR_RE = /^[ \t]*<{3,}[ \t]*(?:SEARCH|ORIGINAL)\b[^\n]*\n([\s\S]*?)^[ \t]*={3,}[ \t]*\n([\s\S]*?)^[ \t]*>{3,}[ \t]*(?:REPLACE|UPDATED)\b[^\n]*$/gm;

// SEARCH/REPLACE マーカーが少なくとも 1 ペア含まれているかの軽量判定。
const hasSearchReplaceBlocks = (code: string): boolean => {
	SEARCH_REPLACE_PAIR_RE.lastIndex = 0;
	const found = SEARCH_REPLACE_PAIR_RE.test(code);
	SEARCH_REPLACE_PAIR_RE.lastIndex = 0;
	return found;
};

// 任意の SEARCH/REPLACE バリアントを editCodeService が期待する標準フォーマット
// (<<<<<<< ORIGINAL / ======= / >>>>>>> UPDATED) に正規化する。
// 連続した複数ペアもまとめて処理する。
const normalizeSearchReplaceToEditorFormat = (code: string): string => {
	SEARCH_REPLACE_PAIR_RE.lastIndex = 0;
	return code.replace(SEARCH_REPLACE_PAIR_RE, (_match, orig: string, repl: string) => {
		// 末尾の余分な改行は trimEnd で 1 つに整える
		const origTrimmed = orig.replace(/\n+$/, '');
		const replTrimmed = repl.replace(/\n+$/, '');
		return `<<<<<<< ORIGINAL\n${origTrimmed}\n=======\n${replTrimmed}\n>>>>>>> UPDATED`;
	});
};

const saveCodeBlocksFromOutput = (output: string, _sessionId: string, workspaceFolderPath?: string): { savedFiles: { filePath: string; language: string; action: 'created' | 'updated' }[]; fileOperations: FileOperationItem[]; commands: CommandOperationItem[] } => {
	const savedFiles: { filePath: string; language: string; action: 'created' | 'updated' }[] = [];
	const fileOperations: FileOperationItem[] = [];
	const commands: CommandOperationItem[] = [];

	// Match code blocks with file path annotations:
	// ```language:path/to/file.ext  OR  ```language // path/to/file.ext
	const codeBlockRegex = /```(\w+)(?::([^\n]+)|\s*\/\/\s*([^\n]+))?\n([\s\S]*?)```/g;
	let match;

	// Use workspace folder path if available, fallback to cwd
	const workspaceRoot = workspaceFolderPath || process.cwd();

	while ((match = codeBlockRegex.exec(output)) !== null) {
		const language = match[1];
		const rawFilePath = (match[2] || match[3] || '').trim();
		const code = match[4];

		if (!code) continue;

		// Handle terminal commands
		if (['bash', 'sh', 'shell', 'terminal', 'cmd'].includes(language.toLowerCase()) && !rawFilePath) {
			const cleanCommand = code.trim();
			if (cleanCommand) {
				commands.push({ command: cleanCommand });
			}
			continue;
		}

		if (!rawFilePath) continue;

		try {
			// Resolve path: if absolute, use as-is; if relative, resolve from workspace root
			const fullPath = path.isAbsolute(rawFilePath)
				? rawFilePath
				: path.join(workspaceRoot, rawFilePath);

			// Security: ensure path is under workspace root
			if (!fullPath.startsWith(workspaceRoot)) {
				continue;
			}

			// SEARCH/REPLACE バリアントを検出 (Division 独自 / Aider 標準 / Void 標準 全部)
			if (hasSearchReplaceBlocks(code) && fs.existsSync(fullPath)) {
				// EDIT MODE: send search/replace blocks to renderer for editor-integrated editing
				// 全バリアント (`<<<SEARCH/===/>>>REPLACE`, `<<<<<<< SEARCH/=======/>>>>>>> REPLACE`,
				// `<<<<<<< ORIGINAL/=======/>>>>>>> UPDATED`) を editor 標準形式に正規化する。
				const editorFormattedBlocks = normalizeSearchReplaceToEditorFormat(code);

				fileOperations.push({
					filePath: fullPath,
					language,
					action: 'edit',
					searchReplaceBlocks: editorFormattedBlocks,
				});
				savedFiles.push({ filePath: fullPath, language, action: 'updated' });
			} else {
				// CREATE/OVERWRITE MODE: we do NOT write the file via fs here anymore.
				// Instead, the renderer will apply the content via editCodeService.instantlyRewriteFile
				// so the change is tracked as a diffZone (shows up in the "変更されたファイル" bar,
				// and respects the autoAcceptLLMChanges setting).
				const existed = fs.existsSync(fullPath);

				fileOperations.push({
					filePath: fullPath,
					language,
					action: 'create',
					content: code,
				});
				savedFiles.push({ filePath: fullPath, language, action: existed ? 'updated' : 'created' });
			}
		} catch (_e) { /* ignore write errors */ }
	}

	// =============================================================================
	// 第 2 パス: フェンスで囲まれていない (= ```lang:path で wrap されていない) SEARCH/REPLACE
	// ブロックを救済する。 モデルが命令を守らず、生 SEARCH/REPLACE をテキスト中に出した
	// 場合でもコード変更を反映できるようにする。 直前 6 行以内に「ファイルパスらしき行」
	// が出現していればそのファイルへの edit と判定する。
	//
	// 対応するファイルパス書式:
	//   - `### path/to/foo.ts` (markdown 見出し)
	//   - `**path/to/foo.ts**` (bold)
	//   - `path/to/foo.ts:` (行末コロン)
	//   - `「path/to/foo.ts」` / 「`path/to/foo.ts`」 等 (バッククォート)
	//   - 単純に `path/to/foo.ts` 単体
	//
	// 既に第 1 パスで処理した範囲とのバッティングを避けるため、フェンス内に含まれる
	// SEARCH/REPLACE はここではスキップする (フェンス範囲を別途記憶しておく)。
	// =============================================================================
	{
		// フェンスで囲まれた範囲 [start, end) のリストを作る
		const fenceRanges: { start: number; end: number }[] = [];
		const fenceRe = /```[\s\S]*?```/g;
		let fm: RegExpExecArray | null;
		while ((fm = fenceRe.exec(output)) !== null) {
			fenceRanges.push({ start: fm.index, end: fm.index + fm[0].length });
		}
		const insideFence = (idx: number) => fenceRanges.some(r => idx >= r.start && idx < r.end);

		// ファイルパス推定用の正規表現。 拡張子付きの相対 / 絶対パスらしきものを抽出する。
		// 1 文字以上のディレクトリ + ファイル名 + ピリオド + 拡張子 (英数 1-6 文字) の連続。
		const FILE_PATH_LIKE = /(?:[\w@.\-]+\/)*[\w@.\-]+\.[A-Za-z0-9]{1,8}/;
		const extractFilePath = (line: string): string | null => {
			const trimmed = line.trim();
			if (!trimmed) return null;
			// `### foo.ts` / `**foo.ts**` / `\`foo.ts\`` / `foo.ts:` / `「foo.ts」` 等
			const cleaned = trimmed
				.replace(/^#{1,6}\s+/, '')
				.replace(/^[*_]{1,3}|[*_]{1,3}$/g, '')
				.replace(/^[`「『"']|[`」』"':]\s*$/g, '')
				.trim();
			const m = cleaned.match(FILE_PATH_LIKE);
			if (!m) return null;
			// 行が「ファイルパスっぽい何か」だけで構成されているか、ごく短いコンテキストかを軽く判定。
			// 長い文章中にたまたま foo.ts が出てきたケースを誤検出しないため、抽出した文字列の長さが
			// 行 cleaned 全体の半分以上を占める場合のみ採用する。
			if (m[0].length * 2 < cleaned.length) return null;
			return m[0];
		};

		// 既に第 1 パスで採用した filePath 集合 (重複登録防止)
		const alreadyHandled = new Set<string>(fileOperations.filter(o => o.action === 'edit').map(o => o.filePath));

		// 全文走査して SEARCH/REPLACE ペアを検出
		SEARCH_REPLACE_PAIR_RE.lastIndex = 0;
		let pm: RegExpExecArray | null;
		while ((pm = SEARCH_REPLACE_PAIR_RE.exec(output)) !== null) {
			const matchStart = pm.index;
			if (insideFence(matchStart)) continue;

			// 直前 6 行を遡ってファイルパスを探す
			const prefix = output.slice(0, matchStart);
			const linesBefore = prefix.split('\n');
			let foundPath: string | null = null;
			for (let i = linesBefore.length - 1; i >= 0 && i > linesBefore.length - 1 - 6; i--) {
				foundPath = extractFilePath(linesBefore[i]);
				if (foundPath) break;
			}
			if (!foundPath) continue;

			try {
				const fullPath = path.isAbsolute(foundPath)
					? foundPath
					: path.join(workspaceRoot, foundPath);
				if (!fullPath.startsWith(workspaceRoot)) continue;
				if (!fs.existsSync(fullPath)) continue;
				if (alreadyHandled.has(fullPath)) continue;

				// マッチしたペア部分だけを正規化して送る (周辺の散文は不要)
				const pairText = pm[0];
				const editorFormattedBlocks = normalizeSearchReplaceToEditorFormat(pairText);
				const ext = path.extname(fullPath).slice(1).toLowerCase() || 'plaintext';

				fileOperations.push({
					filePath: fullPath,
					language: ext,
					action: 'edit',
					searchReplaceBlocks: editorFormattedBlocks,
				});
				savedFiles.push({ filePath: fullPath, language: ext, action: 'updated' });
				alreadyHandled.add(fullPath);
			} catch (_e) { /* skip on any path / fs issue */ }
		}
		SEARCH_REPLACE_PAIR_RE.lastIndex = 0;
	}

	return { savedFiles, fileOperations, commands };
};




type DivisionRoutingOptions = { policy?: { minPerformance: number; maxCostUsd: number; maxOutputTokens: number }; requestId: string };

const callDivisionGenerateStream = async (
	endpointBase: string,
	divisionModelName: string,
	input: string,
	signal: AbortSignal,
	onChunk: (text: string) => void,
	mode?: string,
	divisionApiKey?: string,
	sessionId?: string,
	workspacePath?: string,
	routingOptions?: DivisionRoutingOptions,
): Promise<{ output: string; error?: string; provider?: string; durationMs?: number; citations?: string[] }> => {
	try {
		const apiKey = divisionApiKey || process.env.DIVISION_API_KEY || '';
		const headers: Record<string, string> = {
			'Content-Type': 'application/json',
		};
		if (routingOptions?.policy) {
			headers['X-Division-Routing'] = JSON.stringify(routingOptions.policy);
			headers['X-Division-Request-Id'] = routingOptions.requestId;
		}
		if (apiKey) {
			headers['Authorization'] = `Bearer ${apiKey}`;
		}
		// `divisionModelName` は refreshModelService 経由で `<providerId>/<modelId>` 形式
		// (例: "anthropic/claude-opus-4-7") で渡ってくる。
		// Division API の `/api/generate/stream` は `provider` フィールドに **modelId**
		// (例: "claude-opus-4-7") をそのまま渡す仕様 (provider 名 "anthropic" を渡すと
		// 「Provider not found」で 404 になる)。 そのため "/" を含む場合は後ろ半分の
		// modelId のみを provider として送り、追加で `model` 互換フィールドにも同値を
		// 流し込む (将来 API 側で model フィールドをサポートしても整合性を保つため)。
		// "/" を含まない場合 (例: "division-orchestrator", 後方互換でモデル名のみ) は
		// そのまま単一値を provider として送る。
		let bodyProvider = divisionModelName
		let bodyModel: string | undefined = undefined
		const slashIdx = divisionModelName.indexOf('/')
		if (slashIdx > 0 && slashIdx < divisionModelName.length - 1) {
			bodyModel = divisionModelName.slice(slashIdx + 1)
			bodyProvider = bodyModel
		}

		const response = await fetch(`${endpointBase}/api/generate/stream`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				input,
				provider: bodyProvider,
				...(bodyModel ? { model: bodyModel } : {}),
				...(mode ? { mode } : {}),
				...(sessionId ? { sessionId } : {}),
				// Division APIがローカル実行時に file-searcher / coder でユーザーの
				// ワークスペースを走査するために必要。リモートAPI側は無視される。
				...(workspacePath ? { workspacePath } : {}),
			}),
			signal,
		});

		if (!response.ok) {
			const errorText = await response.text();
			return { output: '', error: `HTTP ${response.status}: ${errorText.substring(0, 300)}` };
		}

		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		let sseBuffer = '';
		let currentEvent = '';
		let fullOutput = '';
		let provider = '';
		let durationMs = 0;
		let citations: string[] = [];

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;

			sseBuffer += decoder.decode(value, { stream: true });
			const lines = sseBuffer.split('\n');
			sseBuffer = lines.pop() || '';

			for (const line of lines) {
				if (line.startsWith('event: ')) {
					currentEvent = line.slice(7).trim();
				} else if (line.startsWith('data: ')) {
					const rawData = line.slice(6);
					if (rawData) {
						try {
							const data = JSON.parse(rawData);
							citations = mergeSearchedSites(citations, extractSearchedSites(data));
							switch (currentEvent) {
								case 'chunk':
								case 'text':
									if (data.text) {
										fullOutput += data.text;
										onChunk(data.text);
									}
									break;
								case 'done':
								case 'finish':
									if (data.output) fullOutput = data.output;
									if (data.provider) provider = data.provider;
									if (data.durationMs) durationMs = data.durationMs;
									break;
								case 'error':
									return { output: fullOutput, error: data.error || 'Stream error', provider, durationMs };
								default:
									if (data.text) {
										fullOutput += data.text;
										onChunk(data.text);
									}
									break;
							}
						} catch (_e) { /* skip malformed JSON */ }
					}
					currentEvent = '';
				} else if (line.trim() === '') {
					currentEvent = '';
				}
			}
		}

		logSearchedSites('DivisionAPI', citations);
		return { output: fullOutput, provider, durationMs, ...(citations.length ? { citations } : {}) };
	} catch (e: any) {
		if (e?.name === 'AbortError') {
			return { output: '', error: 'Aborted' };
		}
		return { output: '', error: e?.message || String(e) };
	}
};

// Pull 型。各ロールは足りないファイルを自分から要求できる。
//
//   Coder →「Auth.ts が必要」→ Policy Layer → file-search の成果 → Coder
//
// 要求は divisionContextPolicy のゲートを通り、回数にも上限がある（暴走と循環の防止）。
const PULL_REQUEST_INSTRUCTIONS = `## 足りないファイルの要求

上に載っていないファイルが必要なら、回答の末尾に次のブロックを付けてください。追加のファイルを添えてもう一度あなたに依頼します。

\`\`\`json context-request
{ "paths": ["src/auth/Auth.ts"], "reason": "実装に必要" }
\`\`\`

- 本当に必要なファイルだけを挙げてください（1 回につき最大 8 件、1 タスクにつき最大 2 回）。
- 要求と同時に、いま分かる範囲での回答も書いてください。要求だけを返さないでください。`;

// file-search の成果を Leader へ戻し、残りタスクへのファイル配分を決めさせるための指示。
//
//   User → Leader →「FileSearcher に調査させよう」→ FileSearcher → 検索結果
//        → Leader →「この情報なら Coder には A,B,C を渡そう」→ Coder
const CONTEXT_ROUTING_PROMPT_HEADER = `あなたはAIチームのリーダーです。file-search の調査が終わったので、これから走る各タスクに「どのファイルを渡すか」を配分してください。

## 配分の考え方
- そのタスクを遂行するのに実際に読む必要があるファイルだけを挙げてください。多く渡すほど良いわけではありません。
- ロールによって必要なものは違います。実装なら変更対象と呼び出し元、レビューなら実装とテスト、テストならテストと対象実装、デザインなら画面とスタイル。
- ファイル一覧に無いパスは書かないでください。
- 配分を決めきれないタスクは routes から省いてください。自動選択にフォールバックします。
- サイズ上限・秘密情報の除外・ロール権限・コンテキスト上限は実行側が別途強制します。

## 出力
次の JSON だけを出力してください。挨拶や説明文は出力しないでください。

\`\`\`json
{ "routes": [ { "task": 1, "context": ["src/auth/Auth.ts"] } ] }
\`\`\``;

/** `{"routes":[{"task":n,"context":[...]}]}` を読む。読めなければ空配列。 */
const parseContextRoutes = (output: string): { task: number; context: string[] }[] => {
	const text = String(output ?? '');
	const fence = text.match(/```(?:json)?\s*\n?([\s\S]*?)(\n?```|$)/);
	const candidate = fence && fence[1].trim().startsWith('{')
		? fence[1].trim()
		: text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
	if (!candidate || !candidate.startsWith('{')) return [];
	try {
		const parsed = JSON.parse(candidate) as { routes?: unknown };
		if (!Array.isArray(parsed.routes)) return [];
		const out: { task: number; context: string[] }[] = [];
		for (const entry of parsed.routes) {
			if (!entry || typeof entry !== 'object') continue;
			const rec = entry as Record<string, unknown>;
			const task = Number(rec.task ?? rec.taskIndex ?? rec.index);
			if (!Number.isInteger(task)) continue;
			const raw = rec.context ?? rec.files;
			if (!Array.isArray(raw)) continue;
			const context = raw
				.map(v => (typeof v === 'string' ? v : (v as Record<string, unknown>)?.path))
				.filter((v): v is string => typeof v === 'string' && !!v.trim())
				.map(v => v.trim().replace(/^\.\//, ''));
			if (context.length > 0) out.push({ task, context });
		}
		return out;
	} catch (_e) {
		return [];
	}
};

type DivisionLeaderTask = { taskId: string; role: string; title: string; input?: string; output?: string; provider?: string; dependsOn?: string[]; description?: string; reason?: string; mode?: string; context?: string[]; approval?: boolean; loops?: WorkflowLoopTag[]; whileCheck?: WorkflowWhileCheck; parallel?: string };

// `/api/tasks/create` は保存した Task 行をそのまま返す。各行の ID は `id` (`taskId` は無い) で、
// `dependsOn` は Leader が振った 0 始まりのタスク番号。フローは `taskId` でタスクを引き、
// `dependsOn` に taskId が入っている前提なので、ここで揃える。揃えないと全タスクのキーが
// `undefined` になり、トポロジカルソートで最後の 1 件以外 (designer や file-searcher) が消える。
// 既に `taskId` と taskId の `dependsOn` を持つ形はそのまま通す。
const normalizeDivisionLeaderTasks = (rawTasks: unknown): DivisionLeaderTask[] => {
	const list: any[] = Array.isArray(rawTasks) ? rawTasks.filter(t => t && typeof t === 'object') : [];
	const usedIds = new Set<string>();
	const taskIds = list.map((t, i) => {
		const candidate = [t.taskId, t.id].find(v => (typeof v === 'string' && v.trim()) || typeof v === 'number');
		let id = candidate !== undefined ? String(candidate).trim() : `task-${i}`;
		if (usedIds.has(id)) id = `${id}-${i}`;
		usedIds.add(id);
		return id;
	});
	// dependsOn の数値は Leader が振ったタスク番号 (= orderIndex)。並び順ではなく番号で引く。
	const taskIdOfIndex = new Map<number, string>();
	list.forEach((t, i) => taskIdOfIndex.set(Number.isInteger(t.orderIndex) ? t.orderIndex : i, taskIds[i]));
	const knownIds = new Set(taskIds);
	return list.map((t, i) => {
		const deps: unknown[] = Array.isArray(t.dependsOn) ? t.dependsOn : [];
		const dependsOn = deps
			.map(d => {
				if (typeof d === 'number') return taskIdOfIndex.get(d);
				if (typeof d !== 'string') return undefined;
				const dep = d.trim();
				if (knownIds.has(dep)) return dep;
				return /^\d+$/.test(dep) ? taskIdOfIndex.get(Number(dep)) : undefined;
			})
			.filter((d): d is string => !!d && d !== taskIds[i]);
		return { ...t, taskId: taskIds[i], role: String(t.role ?? ''), title: String(t.title ?? ''), dependsOn: [...new Set(dependsOn)], approval: t.approval === true };
	});
};

const callDivisionTaskCreate = async (
	endpointBase: string,
	projectId: string,
	input: string,
	signal: AbortSignal,
	divisionApiKey?: string,
	chatHistory?: { role: 'user' | 'assistant'; content: string }[],
	workspacePath?: string,
	routingOptions?: DivisionRoutingOptions,
): Promise<{
	sessionId: string;
	tasks: DivisionLeaderTask[];
	finalRole: string;
	/** The project has its own workflow (Division website): the tasks are its steps, in its order. */
	workflow?: boolean;
	error?: string;
}> => {
	try {
		const apiKey = divisionApiKey || process.env.DIVISION_API_KEY || '';
		const headers: Record<string, string> = {
			'Content-Type': 'application/json',
		};
		if (routingOptions?.policy) {
			headers['X-Division-Routing'] = JSON.stringify(routingOptions.policy);
			headers['X-Division-Request-Id'] = routingOptions.requestId;
		}
		if (apiKey) {
			headers['Authorization'] = `Bearer ${apiKey}`;
		}
		const response = await fetch(`${endpointBase}/api/tasks/create`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				projectId,
				input,
				...(chatHistory && chatHistory.length > 0 ? { chatHistory } : {}),
				...(workspacePath ? { workspacePath } : {}),
			}),
			signal,
		});

		if (!response.ok) {
			const errorText = await response.text();
			return { sessionId: '', tasks: [], finalRole: '', error: `HTTP ${response.status}: ${errorText.substring(0, 300)}` };
		}

		const data = await response.json();
		return {
			sessionId: data.sessionId || '',
			tasks: normalizeDivisionLeaderTasks(data.tasks),
			finalRole: data.finalRole || 'coder',
			workflow: data.workflow === true,
			error: data.error,
		};
	} catch (e: any) {
		return { sessionId: '', tasks: [], finalRole: '', error: e?.message || String(e) };
	}
};

// POST /api/tasks/workflow — the project's leader drafts a workflow (graph) for the request; nothing runs.
// fromProject: the project already has the user's own workflow (no review needed).
const callDivisionWorkflowDraft = async (
	endpointBase: string,
	projectId: string,
	input: string,
	signal: AbortSignal,
	divisionApiKey?: string,
	chatHistory?: { role: 'user' | 'assistant'; content: string }[],
	revise?: { previous: unknown; feedback: string },
): Promise<{ workflow: DivisionWorkflow | null; fromProject: boolean; leader?: string; error?: string }> => {
	try {
		const apiKey = divisionApiKey || process.env.DIVISION_API_KEY || '';
		const response = await fetch(`${endpointBase}/api/tasks/workflow`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {}) },
			body: JSON.stringify({
				projectId,
				input,
				...(chatHistory && chatHistory.length > 0 ? { chatHistory } : {}),
				...(revise ? { previous: revise.previous, feedback: revise.feedback } : {}),
			}),
			signal,
		});
		if (!response.ok) {
			const errorText = await response.text();
			return { workflow: null, fromProject: false, error: `HTTP ${response.status}: ${errorText.substring(0, 300)}` };
		}
		const data = await response.json() as any;
		return {
			workflow: normalizeWorkflow(data?.workflow),
			fromProject: data?.fromProject === true,
			...(data?.leader ? { leader: `${data.leader.provider} · ${data.leader.model}` } : {}),
		};
	} catch (e: any) {
		return { workflow: null, fromProject: false, error: e?.message || String(e) };
	}
};

// POST /api/tasks/execute — execute a single role's task.
// Supports SSE streaming when the server sends `Content-Type: text/event-stream`.
// Falls back to parsing a JSON response body (`{ output }` or `{ task: { output } }`) otherwise.
/** ワークフローの while ループを、もう一度回すかを Leader に判定させる。 */
const LOOP_GOAL_JUDGE_PROMPT = `あなたは AI エージェントチームのリーダーです。ワークフローの while ループを、もう一度繰り返すかどうかを決めます。
ループの目標と、ここまでの各ステップの結果を読んで、目標がもう達成できているかを判定してください。
少しでも足りない点があれば未達とします。推測で達成にしないでください。

JSON だけを返してください (説明文は不要):
{"achieved": true | false, "reason": "<判定の理由を 1〜2 文で>"}`;

/** Leader の判定。読めなければ未達 (ループを続ける)。 */
const parseLoopGoalVerdict = (output: string): { achieved: boolean; reason: string } => {
	const text = output || '';
	const fence = /```(?:json)?\s*\n?([\s\S]*?)```/.exec(text);
	for (const c of [fence?.[1], text]) {
		if (!c) { continue; }
		const a = c.indexOf('{');
		const b = c.lastIndexOf('}');
		if (a < 0 || b <= a) { continue; }
		try {
			const v = JSON.parse(c.slice(a, b + 1)) as { achieved?: unknown; reason?: unknown };
			return { achieved: v.achieved === true, reason: typeof v.reason === 'string' ? v.reason.slice(0, 500) : '' };
		} catch { /* next */ }
	}
	return { achieved: false, reason: '' };
};

const callDivisionTaskExecute = async (
	endpointBase: string,
	projectId: string,
	roleSlug: string,
	input: string,
	signal: AbortSignal,
	onChunk: (text: string) => void,
	divisionApiKey?: string,
	sessionId?: string,
	chatHistory?: { role: 'user' | 'assistant'; content: string }[],
	workspacePath?: string,
	routingOptions?: DivisionRoutingOptions,
	/** A workflow step's own system prompt (added after the role's prompt on the server). */
	stepSystemPrompt?: string,
): Promise<{ output: string; error?: string; provider?: string; durationMs?: number; citations?: string[] }> => {
	try {
		const apiKey = divisionApiKey || process.env.DIVISION_API_KEY || '';
		const headers: Record<string, string> = {
			'Content-Type': 'application/json',
			'Accept': 'text/event-stream, application/json',
		};
		if (routingOptions?.policy) {
			headers['X-Division-Routing'] = JSON.stringify(routingOptions.policy);
			headers['X-Division-Request-Id'] = routingOptions.requestId;
		}
		if (apiKey) {
			headers['Authorization'] = `Bearer ${apiKey}`;
		}
		const response = await fetch(`${endpointBase}/api/tasks/execute`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				projectId,
				roleSlug,
				input,
				stream: true,
				...(sessionId ? { sessionId } : {}),
				...(chatHistory && chatHistory.length > 0 ? { chatHistory } : {}),
				...(workspacePath ? { workspacePath } : {}),
				...(stepSystemPrompt?.trim() ? { stepSystemPrompt: stepSystemPrompt.trim() } : {}),
			}),
			signal,
		});

		if (!response.ok) {
			const errorText = await response.text();
			return { output: '', error: `HTTP ${response.status}: ${errorText.substring(0, 300)}` };
		}

		const contentType = (response.headers.get('content-type') || '').toLowerCase();

		// Non-SSE JSON response: extract output directly
		if (!contentType.includes('text/event-stream')) {
			const data = await response.json().catch(() => null) as any;
			const out = (data && (data.output || data?.task?.output || data?.result)) || '';
			if (out) onChunk(out);
			const jsonCitations = extractSearchedSites(data);
			logSearchedSites('DivisionAPI', jsonCitations);
			return {
				...(jsonCitations.length ? { citations: jsonCitations } : {}),
				output: out,
				provider: data?.provider || '',
				durationMs: data?.durationMs || 0,
				error: data?.error || (data?.status === 'error' ? data?.errorMsg || 'Execution failed' : undefined),
			};
		}

		// SSE streaming response (common/divisionTaskStream.ts)
		const reader = response.body!.getReader();
		const decoder = new TextDecoder();
		let sseBuffer = '';
		let currentEvent = '';
		const state = newTaskStreamState();
		let citations: string[] = [];

		while (true) {
			const { done, value } = await reader.read();
			if (done) break;

			sseBuffer += decoder.decode(value, { stream: true });
			const lines = sseBuffer.split('\n');
			sseBuffer = lines.pop() || '';

			for (const line of lines) {
				if (line.startsWith('event: ')) {
					currentEvent = line.slice(7).trim();
				} else if (line.startsWith('data: ')) {
					let data: any = null;
					try { data = JSON.parse(line.slice(6)); } catch (_e) { /* skip malformed JSON */ }
					if (data) {
						citations = mergeSearchedSites(citations, extractSearchedSites(data));
						const text = applyTaskStreamEvent(state, currentEvent, data);
						if (text) onChunk(text);
					}
					currentEvent = '';
				} else if (line.trim() === '') {
					currentEvent = '';
				}
			}
		}

		logSearchedSites('DivisionAPI', citations);
		return { ...finishTaskStream(state), ...(citations.length ? { citations } : {}) };
	} catch (e: any) {
		if (e?.name === 'AbortError') {
			return { output: '', error: 'Aborted' };
		}
		return { output: '', error: e?.message || String(e) };
	}
};

// Local file search: scan the workspace and return matching files with their contents.
// Used to enrich the file-search task output with actual file contents from the user's workspace.
//
// `.division` は Orchestra が Division API の中間成果物 (*.md) を
// 書き出す作業フォルダなので、file-searcher が本体プロジェクトのファイルではなく
// 自分が書いた中間 MD を読み込んでしまうのを防ぐため常に除外する。
const IGNORED_DIRS = new Set([
	'node_modules', '.git', '.next', 'dist', 'build', 'out', '.cache',
	'.turbo', '.vercel', '.nuxt', 'coverage', '__pycache__', '.venv', 'venv',
	'.idea', '.vscode', '.DS_Store', 'target', '.gradle', '.division',
]);
const TEXT_EXTENSIONS = new Set([
	'.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.mdx',
	'.html', '.css', '.scss', '.sass', '.less', '.vue', '.svelte',
	'.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift', '.dart',
	'.c', '.cpp', '.h', '.hpp', '.cs', '.php', '.sh', '.bash', '.zsh',
	'.yml', '.yaml', '.toml', '.xml', '.txt', '.env', '.sql', '.graphql',
]);
// file-search はワークスペース全体の事前読み込みを担う。後続エージェント
// （search / research / design / planner / coder ...）に「とにかく全部見せる」
// ことが価値なので、ファイル数とトータル文字数の予算を大きく確保する。
// 走査範囲は `.divisionignore` と IGNORED_DIRS / TEXT_EXTENSIONS で絞り、
// ノイズ的なバイナリ・ビルド成果物は除外する。
const MAX_SEARCH_FILES = 400;
const MAX_FILE_SIZE_BYTES = 100 * 1024; // 100KB
const MAX_TOTAL_OUTPUT_CHARS = 180000;

// .divisionignore 読込み & マッチャ
//
// gitignore ライクな簡易セマンティクスで file-searcher の走査対象から特定ファイル/
// ディレクトリを除外する。サポートする記法:
//   - `#` 始まりはコメント、空行は無視
//   - `dir/`         → そのディレクトリ以下すべて除外
//   - `*.md`         → basename の glob マッチ（任意の階層）
//   - `path/to/x`    → ワークスペースルートからの相対パスに完全一致 or プレフィックス一致
//   - `name`         → basename が `name` のファイル/ディレクトリを任意の階層で除外
type DivisionIgnoreMatcher = (relativePath: string, isDirectory: boolean) => boolean;

const globToRegExp = (pattern: string): RegExp => {
	let re = '';
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === '*') {
			if (pattern[i + 1] === '*') { re += '.*'; i++; } else { re += '[^/]*'; }
		} else if (c === '?') {
			re += '[^/]';
		} else if (/[.+^${}()|[\]\\]/.test(c)) {
			re += '\\' + c;
		} else {
			re += c;
		}
	}
	return new RegExp('^' + re + '$');
};

const loadDivisionIgnore = (workspaceFolderPath: string): DivisionIgnoreMatcher => {
	const ignoreFilePath = path.join(workspaceFolderPath, '.divisionignore');
	let lines: string[] = [];
	try {
		if (fs.existsSync(ignoreFilePath)) {
			lines = fs.readFileSync(ignoreFilePath, 'utf-8').split(/\r?\n/);
		}
	} catch (_e) { /* no ignore file */ }

	const dirPrefixes: string[] = [];          // `dir/` → ignore everything under it
	const exactRelativePaths: string[] = [];   // `path/to/x` with a slash
	const basenameExact = new Set<string>();   // `name` (no slash, no glob)
	const basenameGlobs: RegExp[] = [];        // `*.md` etc (no slash, has glob char)

	for (const raw of lines) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) continue;
		if (line.endsWith('/')) {
			dirPrefixes.push(line.slice(0, -1).replace(/^\.\//, ''));
		} else if (line.includes('/')) {
			exactRelativePaths.push(line.replace(/^\.\//, ''));
		} else if (/[*?\[]/.test(line)) {
			basenameGlobs.push(globToRegExp(line));
		} else {
			basenameExact.add(line);
		}
	}

	if (dirPrefixes.length === 0 && exactRelativePaths.length === 0 && basenameExact.size === 0 && basenameGlobs.length === 0) {
		return () => false;
	}

	return (relativePath: string, isDirectory: boolean): boolean => {
		const normalized = relativePath.replace(/\\/g, '/');
		const basename = normalized.split('/').pop() || '';
		if (basenameExact.has(basename)) return true;
		for (const re of basenameGlobs) { if (re.test(basename)) return true; }
		for (const prefix of dirPrefixes) {
			if (normalized === prefix) return true;
			if (normalized.startsWith(prefix + '/')) return true;
		}
		for (const exact of exactRelativePaths) {
			if (normalized === exact) return true;
			if (isDirectory && normalized.startsWith(exact + '/')) return true;
		}
		return false;
	};
};

// 日本語 → 英語の簡易シノニムマップ。
// ユーザーが日本語で「ダッシュボード」と書いたときに、ファイル名に現れる
// `dashboard.tsx` 等にヒットさせるために使う。網羅性より再現率重視で足していく。
const JP_EN_SYNONYMS: Record<string, string[]> = {
	'ダッシュボード': ['dashboard'],
	'ログイン': ['login', 'signin', 'auth'],
	'ログアウト': ['logout', 'signout'],
	'サインアップ': ['signup', 'register'],
	'認証': ['auth', 'authentication'],
	'画面': ['page', 'screen', 'view'],
	'ページ': ['page'],
	'ホーム': ['home', 'index'],
	'設定': ['settings', 'config', 'preferences'],
	'ユーザー': ['user'],
	'プロフィール': ['profile'],
	'ボタン': ['button', 'btn'],
	'カード': ['card'],
	'モーダル': ['modal', 'dialog'],
	'リスト': ['list'],
	'テーブル': ['table'],
	'フォーム': ['form'],
	'入力': ['input'],
	'検索': ['search'],
	'ナビゲーション': ['nav', 'navigation', 'navbar'],
	'ヘッダー': ['header'],
	'フッター': ['footer'],
	'サイドバー': ['sidebar'],
	'ルーター': ['router', 'route'],
	'ルーティング': ['router', 'routing', 'route'],
	'状態': ['state', 'store'],
	'ストア': ['store'],
	'スタイル': ['style', 'styles', 'css'],
	'テーマ': ['theme'],
	'エラー': ['error'],
	'通知': ['notification', 'toast'],
	'決済': ['payment', 'checkout', 'stripe'],
	'支払': ['payment', 'checkout'],
	'課金': ['billing', 'payment', 'stripe', 'subscription'],
	'サブスク': ['subscription', 'stripe'],
	'サブスクリプション': ['subscription', 'stripe'],
	'チャット': ['chat', 'message'],
	'メッセージ': ['message', 'chat'],
	'エージェント': ['agent'],
	'レビュー': ['review', 'reviewer'],
	'リーダー': ['leader'],
	'コーダー': ['coder'],
	'プランナー': ['planner'],
	'デザイナー': ['designer', 'design'],
	'アイデア': ['idea', 'ideaman'],
	'プロジェクト': ['project'],
	'ワークスペース': ['workspace'],
	'タスク': ['task'],
	'プロバイダ': ['provider'],
	'プロバイダー': ['provider'],
	'モデル': ['model'],
	'ロール': ['role'],
	'フロー': ['flow'],
	'アセット': ['asset', 'assets'],
	'画像': ['image', 'img'],
	'アイコン': ['icon'],
};

const extractKeywordsFromQuery = (query: string): string[] => {
	const lowered = query.toLowerCase();
	const tokens = lowered.match(/[a-z0-9_\-./]+|[\u3040-\u30ff\u4e00-\u9fff]+/g) || [];
	const stopWords = new Set([
		'the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with',
		'is', 'are', 'was', 'were', 'be', 'been', 'this', 'that', 'these',
		'find', 'search', 'look', 'show', 'list', 'file', 'files', 'about',
		'を', 'は', 'が', 'の', 'に', 'で', 'と', 'から', 'まで', 'して', 'する',
		'ファイル', '検索', '探して', '読み込んで', '読んで', '一覧',
	]);
	const base = tokens.filter(t => t.length >= 2 && !stopWords.has(t));
	const expanded = new Set<string>(base);
	// 日本語トークンに対応する英単語を追加（ファイル名が英語になりやすいため）
	for (const t of base) {
		const syns = JP_EN_SYNONYMS[t];
		if (syns) {
			for (const s of syns) expanded.add(s);
		}
		// 全角カタカナ/ひらがな単体を小文字英字に写像するのは困難なので、
		// マップに無い日本語語はそのまま残す（content-search 側でヒットする可能性）
	}
	return Array.from(expanded);
};

const walkDirectory = (
	dir: string,
	root: string,
	results: string[],
	maxFiles: number,
	ignoreMatcher?: DivisionIgnoreMatcher,
): void => {
	if (results.length >= maxFiles) return;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch (_e) {
		return;
	}
	for (const entry of entries) {
		if (results.length >= maxFiles) return;
		if (entry.name.startsWith('.') && entry.name !== '.env' && entry.name !== '.gitignore') {
			if (IGNORED_DIRS.has(entry.name)) continue;
		}
		if (IGNORED_DIRS.has(entry.name)) continue;
		const full = path.join(dir, entry.name);
		const relative = path.relative(root, full).replace(/\\/g, '/');
		if (ignoreMatcher && ignoreMatcher(relative, entry.isDirectory())) continue;
		if (entry.isDirectory()) {
			walkDirectory(full, root, results, maxFiles, ignoreMatcher);
		} else if (entry.isFile()) {
			const ext = path.extname(entry.name).toLowerCase();
			if (TEXT_EXTENSIONS.has(ext) || entry.name === 'package.json' || entry.name === 'README.md') {
				results.push(full);
			}
		}
	}
};

// プロジェクトのベースライン文脈として、キーワードヒットの有無に関わらず
// 常に AI に渡したい「マニフェスト/エントリ」候補。
// 存在するものだけを拾い、上から順に優先して入れる。
const BASELINE_FILE_CANDIDATES: string[] = [
	// JavaScript / TypeScript
	'package.json', 'tsconfig.json', 'next.config.js', 'next.config.mjs', 'next.config.ts',
	'vite.config.ts', 'vite.config.js', 'tailwind.config.ts', 'tailwind.config.js',
	'nuxt.config.ts', 'svelte.config.js', 'astro.config.mjs',
	// Flutter / Dart
	'pubspec.yaml', 'analysis_options.yaml',
	// Python
	'pyproject.toml', 'requirements.txt', 'setup.py', 'poetry.lock',
	// Rust / Go
	'Cargo.toml', 'go.mod',
	// JVM
	'build.gradle', 'build.gradle.kts', 'pom.xml', 'settings.gradle',
	// PHP / Ruby
	'composer.json', 'Gemfile',
	// Meta
	'README.md', 'README', 'AGENTS.md',
	'.env.example', '.env.local.example',
	// Entry points (best-effort; may or may not exist)
	'src/main.ts', 'src/main.tsx', 'src/index.ts', 'src/index.tsx', 'src/App.tsx',
	'src/main.dart', 'lib/main.dart',
	'app/page.tsx', 'app/layout.tsx', 'pages/index.tsx',
	'main.py', 'app.py',
];

// ディレクトリツリー（上位 maxEntries 件）を整形して返す。
// 「すべてのフォルダやファイルを後続エージェントに見せる」のが file-search の責務なので、
// 既定値はかなり大きめにし、本当に巨大なワークスペースのときだけ省略する。
const buildDirectoryTree = (files: string[], workspaceFolderPath: string, maxEntries = 2000): string => {
	const sorted = files
		.map(f => path.relative(workspaceFolderPath, f).replace(/\\/g, '/'))
		.sort();
	const picked = sorted.slice(0, maxEntries);
	const truncated = sorted.length > picked.length
		? `\n... 他 ${sorted.length - picked.length} ファイル（省略）`
		: '';
	return picked.map(p => `- ${p}`).join('\n') + truncated;
};

const searchWorkspaceFiles = (
	workspaceFolderPath: string,
	query: string,
): { matches: { relativePath: string; content: string }[]; summary: string; tree: string } => {
	const allFiles: string[] = [];
	const ignoreMatcher = loadDivisionIgnore(workspaceFolderPath);
	walkDirectory(workspaceFolderPath, workspaceFolderPath, allFiles, 5000, ignoreMatcher);

	const keywords = extractKeywordsFromQuery(query);

	// 1) Baseline: 主要マニフェスト / エントリーポイントを最優先で含める
	const baselineFiles: string[] = [];
	const seen = new Set<string>();
	for (const candidate of BASELINE_FILE_CANDIDATES) {
		const full = path.join(workspaceFolderPath, candidate);
		try {
			const stat = fs.statSync(full);
			if (stat.isFile() && stat.size <= MAX_FILE_SIZE_BYTES) {
				if (!seen.has(full)) {
					baselineFiles.push(full);
					seen.add(full);
				}
			}
		} catch (_e) { /* not present */ }
	}

	// 2) Keyword score: パスとファイル名にキーワードが含まれるものを高優先度に
	const scored: { file: string; score: number }[] = [];
	for (const file of allFiles) {
		if (seen.has(file)) continue;
		const relative = path.relative(workspaceFolderPath, file).toLowerCase();
		let score = 0;
		for (const kw of keywords) {
			if (relative.includes(kw)) {
				score += relative.endsWith('/' + kw) || relative === kw ? 10 : 3;
			}
			const base = path.basename(relative);
			if (base.includes(kw)) score += 2;
		}
		// 浅いパス（ルート直下に近いほど）に小さなボーナスを付与し、重要なエントリ
		// （src/index.ts, app/page.tsx など）が後段の「全件取り込み」でも先頭側に来やすくする。
		const depth = relative.split('/').length;
		score += Math.max(0, 5 - depth);
		scored.push({ file, score });
	}
	scored.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		// 同点なら相対パスのアルファベット順で安定化（再現性確保）
		return path.relative(workspaceFolderPath, a.file).localeCompare(path.relative(workspaceFolderPath, b.file));
	});

	// 3) Keyword content-fallback: パスにキーワードが無くても本文にヒットしたファイルを救済
	const keywordHitFiles: string[] = [];
	if (keywords.length > 0) {
		const contentScored: { file: string; score: number }[] = [];
		const candidatesForContent = allFiles.slice(0, 500);
		for (const file of candidatesForContent) {
			if (seen.has(file)) continue;
			try {
				const stat = fs.statSync(file);
				if (stat.size > MAX_FILE_SIZE_BYTES) continue;
				const content = fs.readFileSync(file, 'utf-8').toLowerCase();
				let score = 0;
				for (const kw of keywords) {
					const matches = content.split(kw).length - 1;
					if (matches > 0) score += matches;
				}
				if (score > 0) contentScored.push({ file, score });
			} catch (_e) { /* skip */ }
		}
		contentScored.sort((a, b) => b.score - a.score);
		for (const s of contentScored) keywordHitFiles.push(s.file);
	}

	// 4) Final ordering: baseline → score 上位 → 残り全件（パス順）
	//    ユーザー要求「すべてのフォルダやファイルを読み込んで」に応えるため、
	//    キーワード未一致のファイルも予算に余裕がある限り取り込む。
	const orderedFiles: string[] = [];
	const enqueue = (f: string) => {
		if (seen.has(f)) return;
		orderedFiles.push(f);
		seen.add(f);
	};
	for (const f of baselineFiles) enqueue(f);
	for (const s of scored) enqueue(s.file);
	for (const f of keywordHitFiles) enqueue(f);

	const matches: { relativePath: string; content: string }[] = [];
	let totalChars = 0;
	let truncatedDueToBudget = 0;
	for (const file of orderedFiles) {
		if (matches.length >= MAX_SEARCH_FILES) break;
		try {
			const stat = fs.statSync(file);
			if (stat.size > MAX_FILE_SIZE_BYTES) {
				truncatedDueToBudget++;
				continue;
			}
			const content = fs.readFileSync(file, 'utf-8');
			const relativePath = path.relative(workspaceFolderPath, file);
			if (totalChars + content.length > MAX_TOTAL_OUTPUT_CHARS) {
				const remaining = MAX_TOTAL_OUTPUT_CHARS - totalChars;
				if (remaining > 200) {
					matches.push({ relativePath, content: content.slice(0, remaining) + '\n... (truncated)' });
					totalChars = MAX_TOTAL_OUTPUT_CHARS;
				}
				truncatedDueToBudget++;
				break;
			}
			matches.push({ relativePath, content });
			totalChars += content.length;
		} catch (_e) { /* skip */ }
	}

	const tree = buildDirectoryTree(allFiles, workspaceFolderPath);

	const kwLabel = keywords.length > 0 ? keywords.join(', ') : '(全件モード)';
	const includedRatio = allFiles.length > 0
		? Math.round((matches.length / allFiles.length) * 100)
		: 0;
	const summary = matches.length === 0
		? `ワークスペースを走査しましたがテキスト系ファイルが見つかりませんでした。`
			+ `以下のディレクトリツリーを参考に、編集対象ファイルを判断してください。`
		: `${matches.length} / ${allFiles.length} 件 (${includedRatio}%) のファイルを本文込みで読み込みました`
			+ `（キーワード: ${kwLabel}、合計 ${totalChars.toLocaleString()} 文字）。`
			+ ` 主要マニフェスト・エントリポイントを最優先で取り込み、残り予算で全フォルダを順次走査しています。`;

	console.log(`[FileSearch] workspace=${workspaceFolderPath} scanned=${allFiles.length} `
		+ `keywords=[${keywords.join(',')}] baseline=${baselineFiles.length} `
		+ `included=${matches.length} chars=${totalChars} skipped=${truncatedDueToBudget}`);

	return { matches, summary, tree };
};

// 反復ファイルサーチ用：直前のマッチからクエリを拡張して再検索する。
// 派生キーワードはマッチしたファイル名・パス・ディレクトリ部品から抽出。
const deriveNextSearchQuery = (
	prevQuery: string,
	matches: { relativePath: string; content: string }[],
	usedKeywords: Set<string>,
): string => {
	const candidates = new Set<string>();
	const STOPWORDS = new Set([
		'src', 'lib', 'app', 'pages', 'page', 'components', 'component', 'utils',
		'util', 'public', 'index', 'main', 'test', 'tests', 'common', 'core',
		'types', 'type', 'config', 'configs', 'helpers', 'helper', 'styles',
		'style', 'json', 'tsx', 'ts', 'js', 'jsx', 'css', 'scss', 'html',
		'md', 'mdx', 'yaml', 'yml', 'toml', 'lock', 'dist', 'build', 'out',
		'node_modules', 'vendor', 'tmp', 'temp', 'mock', 'mocks', 'fixture',
		'fixtures', 'spec', 'specs', 'd', 'min',
	]);
	for (const m of matches.slice(0, 12)) {
		const parts = m.relativePath.split(/[/\\.\-_]/);
		for (const raw of parts) {
			const p = raw.toLowerCase();
			if (p.length < 4) continue;
			if (STOPWORDS.has(p)) continue;
			if (/^\d+$/.test(p)) continue;
			if (usedKeywords.has(p)) continue;
			candidates.add(p);
		}
	}
	const additions = Array.from(candidates).slice(0, 8);
	for (const a of additions) usedKeywords.add(a);
	if (additions.length === 0) return prevQuery;
	return [prevQuery, ...additions].join(' ');
};

// Wave 1（pre-wave）の File Search を「マージしながらループ」実行する。
// 各反復で前回の結果からクエリを派生させ、新規発見ファイルを蓄積する。
// 新規発見が無くなったら早期終了、最大 maxIterations 回で停止。
const buildFileSearchOutputLooped = (
	workspaceFolderPath: string,
	initialQuery: string,
	options?: {
		maxIterations?: number;
		onIterationProgress?: (text: string) => void;
	},
): string => {
	const maxIterations = Math.max(1, options?.maxIterations ?? 3);
	const onProgress = options?.onIterationProgress;

	const aggregatedMatches = new Map<string, string>();
	const summaryByIter: string[] = [];
	const usedKeywords = new Set<string>(extractKeywordsFromQuery(initialQuery));
	let tree = '';
	let currentQuery = initialQuery;
	let iterationsRun = 0;

	for (let iter = 1; iter <= maxIterations; iter++) {
		iterationsRun = iter;
		const previewQuery = currentQuery.length > 80
			? currentQuery.slice(0, 80) + '…'
			: currentQuery;
		onProgress?.(`🔁 反復 ${iter}/${maxIterations}: クエリ「${previewQuery}」で走査中…\n`);

		const { matches, summary, tree: iterTree } = searchWorkspaceFiles(workspaceFolderPath, currentQuery);
		if (iter === 1) tree = iterTree;

		let newCount = 0;
		for (const m of matches) {
			if (!aggregatedMatches.has(m.relativePath)) {
				aggregatedMatches.set(m.relativePath, m.content);
				newCount++;
			}
		}
		summaryByIter.push(`反復 ${iter}: ${summary}（うち新規 ${newCount} 件、累積 ${aggregatedMatches.size} 件）`);
		onProgress?.(`   → 新規 ${newCount} 件 / 累積 ${aggregatedMatches.size} 件\n`);

		// 新規発見が 0（初回以外）なら、これ以上掘っても伸びないので終了
		if (iter > 1 && newCount === 0) {
			onProgress?.(`   新規ファイルが見つからなかったため反復終了。\n`);
			break;
		}

		// クエリ拡張： 直前マッチからキーワードを派生
		const nextQuery = deriveNextSearchQuery(currentQuery, matches, usedKeywords);
		if (nextQuery === currentQuery) {
			onProgress?.(`   クエリ拡張に有効な新キーワードが無かったため反復終了。\n`);
			break;
		}
		currentQuery = nextQuery;
	}

	const lines: string[] = [
		`## ワークスペース: \`${workspaceFolderPath}\``,
		'',
		`### 反復ファイルサーチ サマリ（${iterationsRun} 回 / 最大 ${maxIterations}）`,
		'',
		...summaryByIter.map(s => `- ${s}`),
		`- 最終累積: **${aggregatedMatches.size} 件** のファイルを統合読み込み`,
		'',
		`### ディレクトリツリー（関連ファイルの追加読取が必要ならパスを明示してください）`,
		'',
		tree,
		'',
	];
	for (const [relativePath, content] of aggregatedMatches) {
		const ext = path.extname(relativePath).slice(1) || 'text';
		lines.push(`### \`${relativePath}\``);
		lines.push('```' + ext);
		lines.push(content);
		lines.push('```');
		lines.push('');
	}
	return lines.join('\n');
};

// ---- ワークスペースの使用言語 / フレームワーク検出 ----
//
// 各種マニフェストファイル（package.json, pubspec.yaml, Cargo.toml, 等）と
// ファイル拡張子の分布から、プロジェクトで使われている言語とフレームワークを
// 推定する。結果は Markdown 文字列で返し、Leader / 各中間タスク / Coder の
// コンテキストに assistant turn として添付する。
//
// これにより、例えば Flutter プロジェクトに対して React コードを生成したり、
// Next.js プロジェクトに Django コードを混ぜ込むといった事故を防ぐ。

type StackInfo = {
	languages: string[];  // 例: ['TypeScript', 'Dart']
	frameworks: string[]; // 例: ['Next.js', 'Tailwind CSS', 'Flutter']
	packageManagers: string[]; // 例: ['npm', 'pub']
	runtime: string[]; // 例: ['Node.js 20', 'Python 3.11']
	notes: string[]; // 補足（検出根拠など）
};

const safeReadText = (p: string, maxBytes = 256 * 1024): string | null => {
	try {
		const stat = fs.statSync(p);
		if (!stat.isFile() || stat.size > maxBytes) return null;
		return fs.readFileSync(p, 'utf-8');
	} catch {
		return null;
	}
};

const tryParseJson = (s: string | null): any | null => {
	if (!s) return null;
	try { return JSON.parse(s); } catch { return null; }
};

// package.json の deps/devDeps から React / Next / Vue / Nuxt / Svelte / Vite などを判定
const detectJsFrameworks = (pkg: any, info: StackInfo): void => {
	if (!pkg || typeof pkg !== 'object') return;
	const deps: Record<string, string> = {
		...(pkg.dependencies || {}),
		...(pkg.devDependencies || {}),
		...(pkg.peerDependencies || {}),
	};
	const has = (name: string) => Object.prototype.hasOwnProperty.call(deps, name);
	const ver = (name: string) => (deps[name] || '').replace(/^[\^~=><\s]+/, '') || '';

	const fw: string[] = [];
	// Meta-frameworks (check before base frameworks so we report the most specific one)
	if (has('next')) fw.push(`Next.js${ver('next') ? ' ' + ver('next') : ''}`);
	if (has('nuxt')) fw.push(`Nuxt${ver('nuxt') ? ' ' + ver('nuxt') : ''}`);
	if (has('@remix-run/react') || has('@remix-run/node')) fw.push('Remix');
	if (has('gatsby')) fw.push('Gatsby');
	if (has('astro')) fw.push('Astro');
	if (has('@sveltejs/kit')) fw.push('SvelteKit');
	if (has('solid-start')) fw.push('SolidStart');
	// UI frameworks
	if (has('react') && !fw.some(f => /next|remix|gatsby/i.test(f))) fw.push(`React${ver('react') ? ' ' + ver('react') : ''}`);
	if (has('vue') && !fw.some(f => /nuxt/i.test(f))) fw.push(`Vue${ver('vue') ? ' ' + ver('vue') : ''}`);
	if (has('svelte') && !fw.some(f => /sveltekit/i.test(f))) fw.push('Svelte');
	if (has('solid-js')) fw.push('SolidJS');
	if (has('@angular/core')) fw.push(`Angular${ver('@angular/core') ? ' ' + ver('@angular/core') : ''}`);
	// Build tools
	if (has('vite')) fw.push('Vite');
	if (has('webpack')) fw.push('webpack');
	if (has('turbo')) fw.push('Turborepo');
	// Styling
	if (has('tailwindcss')) fw.push('Tailwind CSS');
	if (has('styled-components')) fw.push('styled-components');
	if (has('@emotion/react')) fw.push('Emotion');
	if (has('@mui/material')) fw.push('Material-UI (MUI)');
	if (has('@chakra-ui/react')) fw.push('Chakra UI');
	if (has('@shadcn/ui') || has('shadcn-ui')) fw.push('shadcn/ui');
	// State
	if (has('redux') || has('@reduxjs/toolkit')) fw.push('Redux');
	if (has('zustand')) fw.push('Zustand');
	if (has('jotai')) fw.push('Jotai');
	if (has('recoil')) fw.push('Recoil');
	// Backend
	if (has('express')) fw.push('Express');
	if (has('fastify')) fw.push('Fastify');
	if (has('koa')) fw.push('Koa');
	if (has('@nestjs/core')) fw.push('NestJS');
	if (has('hono')) fw.push('Hono');
	// DB/ORM
	if (has('prisma') || has('@prisma/client')) fw.push('Prisma');
	if (has('drizzle-orm')) fw.push('Drizzle ORM');
	if (has('mongoose')) fw.push('Mongoose');
	if (has('typeorm')) fw.push('TypeORM');
	// Supabase / Firebase
	if (has('@supabase/supabase-js')) fw.push('Supabase');
	if (has('firebase')) fw.push('Firebase');
	// Test
	if (has('jest')) fw.push('Jest');
	if (has('vitest')) fw.push('Vitest');
	if (has('@playwright/test')) fw.push('Playwright');
	if (has('cypress')) fw.push('Cypress');

	info.frameworks.push(...fw);

	// Runtime declaration
	if (pkg.engines?.node) info.runtime.push(`Node.js ${pkg.engines.node}`);
	if (pkg.packageManager) info.packageManagers.push(String(pkg.packageManager).split('@')[0]);
};

const detectPythonFrameworks = (info: StackInfo, reqs: string, pyprojectText: string | null): void => {
	const all = (reqs + '\n' + (pyprojectText || '')).toLowerCase();
	const fw: string[] = [];
	if (/\bdjango\b/.test(all)) fw.push('Django');
	if (/\bflask\b/.test(all)) fw.push('Flask');
	if (/\bfastapi\b/.test(all)) fw.push('FastAPI');
	if (/\bstreamlit\b/.test(all)) fw.push('Streamlit');
	if (/\bgradio\b/.test(all)) fw.push('Gradio');
	if (/\bpandas\b/.test(all)) fw.push('pandas');
	if (/\bnumpy\b/.test(all)) fw.push('NumPy');
	if (/\btorch\b|pytorch/.test(all)) fw.push('PyTorch');
	if (/tensorflow/.test(all)) fw.push('TensorFlow');
	if (/\bsqlalchemy\b/.test(all)) fw.push('SQLAlchemy');
	if (/\bpydantic\b/.test(all)) fw.push('Pydantic');
	info.frameworks.push(...fw);
};

const detectRustFrameworks = (info: StackInfo, cargoText: string): void => {
	const low = cargoText.toLowerCase();
	const fw: string[] = [];
	if (/\baxum\b/.test(low)) fw.push('Axum');
	if (/actix-web/.test(low)) fw.push('Actix Web');
	if (/\brocket\b/.test(low)) fw.push('Rocket');
	if (/\btauri\b/.test(low)) fw.push('Tauri');
	if (/\btokio\b/.test(low)) fw.push('Tokio');
	if (/\bserde\b/.test(low)) fw.push('serde');
	if (/\bdiesel\b/.test(low)) fw.push('Diesel');
	info.frameworks.push(...fw);
};

const detectGoFrameworks = (info: StackInfo, goModText: string): void => {
	const low = goModText.toLowerCase();
	const fw: string[] = [];
	if (/gin-gonic\/gin/.test(low)) fw.push('Gin');
	if (/gofiber\/fiber/.test(low)) fw.push('Fiber');
	if (/labstack\/echo/.test(low)) fw.push('Echo');
	if (/grpc/.test(low)) fw.push('gRPC');
	info.frameworks.push(...fw);
};

const detectDartFlutter = (info: StackInfo, pubspecText: string): void => {
	// pubspec.yaml is YAML; a shallow regex parse is enough here
	const hasFlutter = /^\s*flutter\s*:/m.test(pubspecText) || /sdk:\s*flutter/.test(pubspecText);
	if (hasFlutter) {
		info.frameworks.push('Flutter');
		if (!info.languages.includes('Dart')) info.languages.push('Dart');
	}
	const fw: string[] = [];
	if (/riverpod/.test(pubspecText)) fw.push('Riverpod');
	if (/\bbloc\b|flutter_bloc/.test(pubspecText)) fw.push('BLoC');
	if (/\bprovider\b/.test(pubspecText)) fw.push('Provider');
	if (/go_router/.test(pubspecText)) fw.push('go_router');
	if (/firebase_core/.test(pubspecText)) fw.push('Firebase (Flutter)');
	info.frameworks.push(...fw);
};

const detectJvmFrameworks = (info: StackInfo, gradleText: string | null, pomText: string | null): void => {
	const all = ((gradleText || '') + '\n' + (pomText || '')).toLowerCase();
	const fw: string[] = [];
	if (/spring-boot|springframework\.boot/.test(all)) fw.push('Spring Boot');
	if (/androidx\.compose|jetpack\s*compose/.test(all)) fw.push('Jetpack Compose');
	if (/kotlinx\.coroutines/.test(all)) fw.push('Kotlin Coroutines');
	if (/ktor/.test(all)) fw.push('Ktor');
	info.frameworks.push(...fw);
	if (/kotlin/.test(all) && !info.languages.includes('Kotlin')) info.languages.push('Kotlin');
	if (/\bjava\b/.test(all) && !info.languages.includes('Java')) info.languages.push('Java');
};

const detectPhpFrameworks = (info: StackInfo, composerJson: any): void => {
	if (!composerJson || typeof composerJson !== 'object') return;
	const reqs = { ...(composerJson.require || {}), ...(composerJson['require-dev'] || {}) };
	const has = (n: string) => Object.prototype.hasOwnProperty.call(reqs, n);
	const fw: string[] = [];
	if (has('laravel/framework')) fw.push('Laravel');
	if (has('symfony/framework-bundle')) fw.push('Symfony');
	if (has('cakephp/cakephp')) fw.push('CakePHP');
	if (has('slim/slim')) fw.push('Slim');
	info.frameworks.push(...fw);
};

// 拡張子の分布（上位ディレクトリのみ）から言語を推定する副次シグナル
const detectLanguagesFromExtensions = (workspacePath: string, info: StackInfo): void => {
	const extMap: Record<string, string> = {
		ts: 'TypeScript', tsx: 'TypeScript',
		js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
		py: 'Python',
		rb: 'Ruby',
		go: 'Go',
		rs: 'Rust',
		java: 'Java',
		kt: 'Kotlin', kts: 'Kotlin',
		swift: 'Swift',
		dart: 'Dart',
		php: 'PHP',
		cs: 'C#',
		cpp: 'C++', cc: 'C++', cxx: 'C++', hpp: 'C++',
		c: 'C', h: 'C/C++ Header',
		sh: 'Shell', bash: 'Shell', zsh: 'Shell',
		sql: 'SQL',
		html: 'HTML', css: 'CSS', scss: 'SCSS',
		vue: 'Vue SFC', svelte: 'Svelte',
	};
	const counts: Record<string, number> = {};
	try {
		const entries = fs.readdirSync(workspacePath, { withFileTypes: true });
		const roots: string[] = [workspacePath];
		for (const e of entries) {
			if (!e.isDirectory() || IGNORED_DIRS.has(e.name) || e.name.startsWith('.')) continue;
			roots.push(path.join(workspacePath, e.name));
		}
		const walk = (dir: string, depth: number) => {
			if (depth > 2) return;
			let items: fs.Dirent[];
			try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
			for (const it of items) {
				if (it.name.startsWith('.')) continue;
				if (it.isDirectory()) {
					if (IGNORED_DIRS.has(it.name)) continue;
					walk(path.join(dir, it.name), depth + 1);
				} else if (it.isFile()) {
					const ext = path.extname(it.name).slice(1).toLowerCase();
					const lang = extMap[ext];
					if (lang) counts[lang] = (counts[lang] || 0) + 1;
				}
			}
		};
		for (const r of roots) walk(r, 0);
	} catch {
		/* ignore */
	}
	// Top 5 languages by file count
	const sorted = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);
	for (const [lang] of sorted) {
		if (!info.languages.includes(lang)) info.languages.push(lang);
	}
};

const detectWorkspaceStack = (workspacePath: string): StackInfo => {
	const info: StackInfo = { languages: [], frameworks: [], packageManagers: [], runtime: [], notes: [] };

	// --- Node.js / JS / TS ecosystem ---
	const pkgJson = tryParseJson(safeReadText(path.join(workspacePath, 'package.json')));
	if (pkgJson) {
		info.notes.push('package.json を検出');
		// Language inference from presence of tsconfig.json / *.ts files
		if (safeReadText(path.join(workspacePath, 'tsconfig.json')) !== null) {
			info.languages.push('TypeScript');
		} else {
			info.languages.push('JavaScript');
		}
		detectJsFrameworks(pkgJson, info);
		if (safeReadText(path.join(workspacePath, 'pnpm-lock.yaml'))) info.packageManagers.push('pnpm');
		if (safeReadText(path.join(workspacePath, 'yarn.lock'))) info.packageManagers.push('yarn');
		if (safeReadText(path.join(workspacePath, 'package-lock.json'))) info.packageManagers.push('npm');
		if (safeReadText(path.join(workspacePath, 'bun.lockb'))) info.packageManagers.push('bun');
	}

	// --- Python ---
	const reqs = safeReadText(path.join(workspacePath, 'requirements.txt')) || '';
	const pyproject = safeReadText(path.join(workspacePath, 'pyproject.toml'));
	const pipfile = safeReadText(path.join(workspacePath, 'Pipfile'));
	if (reqs || pyproject || pipfile) {
		if (!info.languages.includes('Python')) info.languages.push('Python');
		info.notes.push(
			reqs ? 'requirements.txt を検出'
				: pyproject ? 'pyproject.toml を検出'
					: 'Pipfile を検出',
		);
		detectPythonFrameworks(info, reqs, pyproject || pipfile);
		if (pyproject && /poetry/.test(pyproject)) info.packageManagers.push('Poetry');
		if (reqs) info.packageManagers.push('pip');
	}

	// --- Rust ---
	const cargo = safeReadText(path.join(workspacePath, 'Cargo.toml'));
	if (cargo) {
		if (!info.languages.includes('Rust')) info.languages.push('Rust');
		info.notes.push('Cargo.toml を検出');
		detectRustFrameworks(info, cargo);
		info.packageManagers.push('cargo');
	}

	// --- Go ---
	const goMod = safeReadText(path.join(workspacePath, 'go.mod'));
	if (goMod) {
		if (!info.languages.includes('Go')) info.languages.push('Go');
		info.notes.push('go.mod を検出');
		detectGoFrameworks(info, goMod);
		info.packageManagers.push('go modules');
		const verMatch = goMod.match(/^go\s+([\d.]+)/m);
		if (verMatch) info.runtime.push(`Go ${verMatch[1]}`);
	}

	// --- Dart / Flutter ---
	const pubspec = safeReadText(path.join(workspacePath, 'pubspec.yaml'));
	if (pubspec) {
		if (!info.languages.includes('Dart')) info.languages.push('Dart');
		info.notes.push('pubspec.yaml を検出');
		detectDartFlutter(info, pubspec);
		info.packageManagers.push('pub');
	}

	// --- Ruby ---
	const gemfile = safeReadText(path.join(workspacePath, 'Gemfile'));
	if (gemfile) {
		if (!info.languages.includes('Ruby')) info.languages.push('Ruby');
		info.notes.push('Gemfile を検出');
		if (/rails/.test(gemfile)) info.frameworks.push('Ruby on Rails');
		if (/sinatra/.test(gemfile)) info.frameworks.push('Sinatra');
		info.packageManagers.push('bundler');
	}

	// --- JVM (Gradle / Maven) ---
	const gradle = safeReadText(path.join(workspacePath, 'build.gradle'))
		|| safeReadText(path.join(workspacePath, 'build.gradle.kts'));
	const pom = safeReadText(path.join(workspacePath, 'pom.xml'));
	if (gradle || pom) {
		info.notes.push(gradle ? 'Gradle ビルドを検出' : 'Maven (pom.xml) を検出');
		detectJvmFrameworks(info, gradle, pom);
		if (gradle) info.packageManagers.push('Gradle');
		if (pom) info.packageManagers.push('Maven');
	}

	// --- Swift ---
	if (safeReadText(path.join(workspacePath, 'Package.swift'))) {
		if (!info.languages.includes('Swift')) info.languages.push('Swift');
		info.notes.push('Package.swift を検出');
		info.packageManagers.push('SwiftPM');
	}

	// --- PHP ---
	const composer = tryParseJson(safeReadText(path.join(workspacePath, 'composer.json')));
	if (composer) {
		if (!info.languages.includes('PHP')) info.languages.push('PHP');
		info.notes.push('composer.json を検出');
		detectPhpFrameworks(info, composer);
		info.packageManagers.push('Composer');
	}

	// --- C# / .NET ---
	try {
		const entries = fs.readdirSync(workspacePath);
		if (entries.some(n => /\.(csproj|sln|fsproj)$/.test(n))) {
			if (!info.languages.includes('C#')) info.languages.push('C#');
			info.notes.push('.csproj / .sln を検出');
			info.packageManagers.push('NuGet (dotnet)');
		}
	} catch { /* ignore */ }

	// Secondary signal: extension distribution
	detectLanguagesFromExtensions(workspacePath, info);

	// Deduplicate
	info.languages = Array.from(new Set(info.languages));
	info.frameworks = Array.from(new Set(info.frameworks));
	info.packageManagers = Array.from(new Set(info.packageManagers));
	info.runtime = Array.from(new Set(info.runtime));

	return info;
};

// Build the Markdown block that gets injected as an `assistant` turn into task
// contexts so downstream AIs know which stack they're generating code for.
const buildStackContextMarkdown = (workspacePath: string): string => {
	const info = detectWorkspaceStack(workspacePath);
	if (info.languages.length === 0 && info.frameworks.length === 0) {
		return ''; // Nothing detected (empty workspace?) — skip injection entirely
	}
	const lines: string[] = [];
	lines.push('## ワークスペースの技術スタック (自動検出)');
	lines.push('');
	lines.push('あなたが生成するコード・提案・設計は **必ず以下のスタックに合わせてください**。既存の言語・フレームワークを無視して別のスタック (例: Flutter プロジェクトに React) を提案することは禁止です。');
	lines.push('');
	if (info.languages.length > 0) {
		lines.push(`- **言語**: ${info.languages.join(', ')}`);
	}
	if (info.frameworks.length > 0) {
		lines.push(`- **フレームワーク / 主要ライブラリ**: ${info.frameworks.join(', ')}`);
	}
	if (info.packageManagers.length > 0) {
		lines.push(`- **パッケージマネージャ**: ${info.packageManagers.join(', ')}`);
	}
	if (info.runtime.length > 0) {
		lines.push(`- **ランタイム**: ${info.runtime.join(', ')}`);
	}
	if (info.notes.length > 0) {
		lines.push(`- **検出根拠**: ${info.notes.join(' / ')}`);
	}
	lines.push('');
	lines.push('コード出力時は既存のファイル構造・命名規則・インポートパス・スタイル規約に従い、上記スタックのイディオムに沿った実装を行ってください。必要なパッケージインストールコマンドも、このスタックのパッケージマネージャで出力してください。');
	return lines.join('\n');
};

// Code output instructions appended to prompts when we want the AI to apply code changes.
// The renderer's editCodeService will pick up SEARCH/REPLACE blocks and apply them as a diff.
const buildCodeOutputInstructions = (): string => [
	`## 出力ルール（必ず守ってください）`,
	``,
	`コードを出力する際は、必ず以下のいずれかの形式を使用してください。形式を守らないとファイルに反映されません。`,
	``,
	`### 新規ファイル作成 / ファイル全体上書き`,
	`コードブロックの言語の後にコロン（:）でファイルパスを指定してください（ワークスペースルートからの相対パス）。`,
	``,
	`例:`,
	'```ts:src/components/Button.tsx',
	`export const Button = () => <button>Click</button>;`,
	'```',
	``,
	`### 既存ファイルの部分編集（推奨）`,
	`既存ファイルの一部を変更する場合は、SEARCH/REPLACE形式を使用してください。差分が自動でエディタに反映されます。`,
	``,
	`例:`,
	'```ts:src/utils/api.ts',
	`<<<SEARCH`,
	`const BASE_URL = 'https://old.example.com';`,
	`===`,
	`const BASE_URL = 'https://new.example.com';`,
	`>>>REPLACE`,
	'```',
	``,
	`### ターミナルコマンド（自動実行されます）`,
	`実行が必要なコマンドは bash ブロック（ファイルパス指定なし）で出力してください。ユーザーの環境で自動実行されます。`,
	``,
	`使用例:`,
	`- 依存パッケージのインストール: \`npm install react\`, \`pip install requests\` など`,
	`- ファイル/ディレクトリ操作: \`mkdir -p src/components\`, \`mv old.ts new.ts\` など`,
	`- ビルド・テスト・実行: \`npm run build\`, \`npm test\`, \`python script.py\` など`,
	`- Git操作: \`git init\`, \`git add .\` など`,
	``,
	'```bash',
	`npm install react react-dom`,
	'```',
	``,
	'```bash',
	`mkdir -p src/components && touch src/components/Button.tsx`,
	'```',
	``,
	`複数のコマンドが必要な場合は、bash ブロックを複数出力するか、\`&&\` で連結してください。`,
	``,
	`### 重要な注意点`,
	`- ファイルパスは必ず指定してください（パスがないコードブロックはコマンドとして実行されるか、無視されます）`,
	`- SEARCH部分は既存ファイルの内容と完全に一致する必要があります（インデント・空白も含めて）`,
	`- 既存ファイルを編集する場合は、ファイル全体ではなく SEARCH/REPLACE で必要な箇所だけ変更してください`,
	`- 必要であれば、コード変更とコマンド実行を組み合わせて出力してください`,
	``,
	`### 禁止されるコマンド（出力しないでください）`,
	`あなたは対話的シェルではなくワンショット生成です。以下のような**探索系コマンド**を出力しても実行結果は返ってきません。ワークスペース情報は別エージェント（file-searcher 等）が既に収集済みで、プロンプト内に含まれています。`,
	``,
	`- \`find ...\` / \`ls ...\` / \`tree ...\`（ファイル一覧調査）`,
	`- \`cat ...\` / \`head ...\` / \`tail ...\` / \`less ...\`（ファイル内容閲覧）`,
	`- \`grep ...\` / \`rg ...\` / \`ack ...\`（コード検索）`,
	`- \`pwd\` / \`which ...\` / \`echo ...\`（環境確認）`,
	``,
	`これらを出力するのは禁止です。代わりに、プロンプトに含まれる情報と常識的な推測だけで**実ファイルの作成/編集**を直接出力してください。情報が足りない場合は、最もあり得る構成を仮定して実装を進め、ユーザーが後でパスや内容を調整できるようにしてください。`,
].join('\n');

// Extract prompt from LLM messages
const buildPromptFromMessages = (messages: any[], separateSystemMessage?: string): string => {
	let prompt = '';
	if (separateSystemMessage) {
		prompt += `[System] ${separateSystemMessage}\n\n`;
	}
	for (const msg of messages) {
		const role = msg.role || 'user';
		if ('content' in msg) {
			if (typeof msg.content === 'string') {
				prompt += `[${role}] ${msg.content}\n`;
			} else if (Array.isArray(msg.content)) {
				for (const part of msg.content) {
					if (typeof part === 'string') {
						prompt += `[${role}] ${part}\n`;
					} else if (part && typeof part === 'object' && 'text' in part) {
						prompt += `[${role}] ${(part as { text: string }).text}\n`;
					}
				}
			}
		} else if ('parts' in msg) {
			for (const part of msg.parts) {
				if ('text' in part) {
					prompt += `[${role}] ${part.text}\n`;
				}
			}
		}
	}
	return prompt.trim();
};



// ---------------------------------------------------------------------------
// 目標ループ
//
// Leader が最初に「目標」と「検証できる達成条件」を決め、Reviewer が毎ラウンドその
// 条件で判定する。未達なら Reviewer の指摘を添えて Leader にタスクを作り直させ、
// 達成するか上限ラウンドに達するまで繰り返す。
// ---------------------------------------------------------------------------

type DivisionGoal = { goal: string; criteria: string[] };
type DivisionCriterionCheck = { criterion: string; met: boolean | null; note: string };
type DivisionVerdict = { achieved: boolean; unmet: string[]; next: string; checks: DivisionCriterionCheck[]; readable: boolean };

const extractJsonObject = (text: string): unknown => {
	const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
	const candidates = [fenced?.[1], text];
	for (const c of candidates) {
		if (!c) continue;
		const start = c.indexOf('{');
		const end = c.lastIndexOf('}');
		if (start < 0 || end <= start) continue;
		try { return JSON.parse(c.slice(start, end + 1)); } catch { /* 次の候補 */ }
	}
	return null;
};

/**
 * Reviewer の出力から判定を読む。JSON ブロック (achieved / criteria / next) を優先し、
 * 無ければ 1 行目の「判定: 合格 / 不合格」で決める。どちらも読めなければ未達扱い。
 */
const parseDivisionVerdict = (text: string, criteria: string[]): DivisionVerdict => {
	const obj = extractJsonObject(text) as {
		achieved?: unknown;
		criteria?: { index?: unknown; met?: unknown; note?: unknown }[];
		next?: unknown;
	} | null;
	const next = obj && typeof obj.next === 'string' ? obj.next.trim() : '';
	const entries = obj && Array.isArray(obj.criteria) ? obj.criteria : [];
	// 達成条件ごとの照合結果。Reviewer が触れなかった条件は met: null (判定なし)。
	const checks: DivisionCriterionCheck[] = criteria.map((criterion, n) => {
		const e = entries.find(c => c?.index === n + 1);
		return {
			criterion,
			met: typeof e?.met === 'boolean' ? e.met : null,
			note: typeof e?.note === 'string' ? e.note.trim() : '',
		};
	});
	if (obj && typeof obj.achieved === 'boolean') {
		const unmet: string[] = [];
		for (const c of entries) {
			if (c?.met !== false) continue;
			const idx = typeof c.index === 'number' ? c.index : NaN;
			const label = criteria[idx - 1] ?? `条件 ${Number.isFinite(idx) ? idx : '?'}`;
			unmet.push(typeof c.note === 'string' && c.note.trim() ? `${label} — ${c.note.trim()}` : label);
		}
		// achieved: true でも未達の条件が挙がっていれば未達として扱う (甘い判定で止めない)
		return { achieved: obj.achieved && unmet.length === 0, unmet, next, checks, readable: true };
	}
	const verdictLine = text.split('\n').map(l => l.trim()).find(l => l.startsWith('判定')) ?? '';
	const achieved = /合格/.test(verdictLine) && !/不合格/.test(verdictLine);
	// readable: 判定そのものが読み取れたか。読めなかったときは判定だけを頼み直す。
	return { achieved, unmet: [], next, checks, readable: !!verdictLine };
};

// ---------------------------------------------------------------------------
// ループ中のコマンド実行
//
// エージェントが出したコマンド (テストやビルドなど) を各ラウンドの最後に作業フォルダで
// 実行し、結果を Reviewer の判定と次のラウンドの計画に使う。
// ---------------------------------------------------------------------------

type CommandRunResult = { command: string; exitCode: number | null; timedOut: boolean; output: string; durationMs: number };

const COMMAND_TIMEOUT_MS = 120_000;
const COMMAND_OUTPUT_CAP = 200_000;

const runShellCommand = (command: string, cwd: string, signal: AbortSignal): Promise<CommandRunResult> =>
	new Promise(resolve => {
		const started = Date.now();
		let output = '';
		let timedOut = false;
		let settled = false;
		// detached: シェルとそこから起動された子 (npm → node など) を 1 つのプロセスグループにし、
		// 打ち切るときにまとめて止める。シェルだけ止めると子が残り、出力パイプも閉じない。
		const isWindows = process.platform === 'win32';
		const child = spawn(command, { cwd, shell: true, env: process.env, detached: !isWindows });
		const append = (chunk: Buffer) => {
			if (output.length < COMMAND_OUTPUT_CAP) output += chunk.toString('utf8');
		};
		child.stdout?.on('data', append);
		child.stderr?.on('data', append);
		const killTree = (sig: NodeJS.Signals) => {
			if (child.pid === undefined) return;
			try {
				if (isWindows) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']);
				else process.kill(-child.pid, sig);
			} catch { /* すでに終了している */ }
		};
		const kill = () => {
			if (settled) return;
			killTree('SIGTERM');
			setTimeout(() => { if (!settled) killTree('SIGKILL'); }, 3000);
		};
		const timer = setTimeout(() => { timedOut = true; kill(); }, COMMAND_TIMEOUT_MS);
		const onAbort = () => kill();
		signal.addEventListener('abort', onAbort, { once: true });
		const finish = (exitCode: number | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal.removeEventListener('abort', onAbort);
			resolve({ command, exitCode, timedOut, output, durationMs: Date.now() - started });
		};
		child.on('error', err => { output += `\n${err.message}`; finish(null); });
		child.on('close', code => finish(code));
	});

/**
 * Coder の出力はエディタ側で適用・保存されるので、ディスクに反映されるまで少しかかる。
 * コマンドが古いファイルに対して走らないよう、期待する中身がディスクに乗るまで待つ。
 * 期限内に一致しなかったファイルを返す。
 */
const waitForFilesOnDisk = async (expected: Map<string, string>, timeoutMs: number, signal: AbortSignal): Promise<string[]> => {
	const norm = (t: string) => t.replace(/\r\n/g, '\n').replace(/\s+$/, '');
	const pending = () => [...expected].filter(([fp, body]) => {
		const onDisk = safeReadText(fp, MAX_FILE_SIZE_BYTES);
		return onDisk === null || norm(onDisk) !== norm(body);
	}).map(([fp]) => fp);
	const deadline = Date.now() + timeoutMs;
	let left = pending();
	while (left.length > 0 && Date.now() < deadline && !signal.aborted) {
		await new Promise(r => setTimeout(r, 300));
		left = pending();
	}
	return left;
};

const describeCommandResult = (r: CommandRunResult): string => {
	const secs = (r.durationMs / 1000).toFixed(1);
	if (r.timedOut) return `⏱ ${COMMAND_TIMEOUT_MS / 1000} 秒で打ち切り（サーバーの起動など、終わらないコマンドの可能性）`;
	if (r.exitCode === 0) return `✅ 成功（${secs} 秒）`;
	return `❌ 失敗（終了コード ${r.exitCode ?? '不明'}、${secs} 秒）`;
};

/** Reviewer や次のラウンドに渡す用。出力は末尾を中心に切り詰める。 */
const renderCommandResultsForPrompt = (results: CommandRunResult[], maxOutputChars: number): string =>
	results.map(r => {
		const out = r.output.trim();
		const shown = out.length > maxOutputChars ? `…(前略)…\n${out.slice(-maxOutputChars)}` : out;
		return [`### $ ${r.command}`, describeCommandResult(r), '````text', shown || '(出力なし)', '````'].join('\n');
	}).join('\n\n');

// Division API の HTTP エラーを、チャットに出すユーザー向けの文言にする。
// 401 は未ログイン (またはセッション切れ) なので、生の JSON ではなく次にやることを伝える。
const divisionErrorMessage = (error: string): string => {
	if (/^HTTP 401\b/.test(error)) {
		return 'Division にログインしていないため、エージェントを実行できません。右上の「ログイン」からサインインしてください (ログイン済みの場合は、一度ログアウトしてから再度ログインしてください)。';
	}
	if (/^HTTP 402\b/.test(error)) {
		return 'クレジットが不足しているため、エージェントを実行できません。設定の「プラン・支払い方法を管理」からクレジットを追加してください。';
	}
	if (/^HTTP 403\b/.test(error) && /Orchestra Plus/.test(error)) {
		return 'エージェントの実行には Orchestra Plus プランが必要です。設定の「プラン・支払い方法を管理」からアップグレードしてください。';
	}
	if (/^HTTP 503\b/.test(error) && /Billing verification/.test(error)) {
		return 'Division 側でプラン・クレジットの確認ができず、エージェントを実行できませんでした (サーバー側の一時的な問題です)。しばらくしてから再度お試しください。';
	}
	return `Division API エラー: ${error}`;
};

const sendDivisionAPIChat = async (params: SendChatParams_Internal): Promise<void> => {
	const {
		messages,
		onText,
		onFinalMessage,
		onError,
		onFileOperation,
		onCommandRun,
		_setAborter,
		separateSystemMessage,
		divisionProjectId: divisionProjectIdParam,
		divisionApiKey,
		workspaceFolderPath,
		modelName: selectedModel,
		chatMode,
		settingsOfProvider,
		takePendingInjection,
		divisionFlowApprovalMode,
		divisionFlowApprovalCoderWriterOnly,
	} = params

	// 旧フローには Brief Gate / Reviewer のリトライループ + 最大試行回数があったが、
	// シンプル化版では Reviewer は 1 回しか走らせないため、これらの設定は使わない。
	// 互換のため params 側のキー (divisionMax*) は受け入れるが、ここでは無視する。

	const routingOptions: DivisionRoutingOptions = { policy: params.divisionAutoRouting, requestId: routingRequestId() };

	try {
		const endpointBase = settingsOfProvider.divisionAPI.endpoint || 'https://api.division.he-ro.io';
		const projectId = divisionProjectIdParam || '';
		const prompt = buildPromptFromMessages(messages, separateSystemMessage);

		const controller = new AbortController()

		// サーバ側の `/api/tasks/stop` を呼ぶための、現在有効な sessionId 集合。
		// 各サイクルの /api/tasks/create 成功時に追加し、停止/最終化のたびに
		// 中身は維持する（停止後に再度送らないよう、stopServerSessions が clear する）。
		const activeServerSessionIds = new Set<string>();
		const stopServerSessions = async () => {
			const ids = Array.from(activeServerSessionIds);
			activeServerSessionIds.clear();
			if (ids.length === 0) return;
			const headers: Record<string, string> = { 'Content-Type': 'application/json' };
			const apiKey = divisionApiKey || process.env.DIVISION_API_KEY || '';
			if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
			await Promise.all(ids.map(sessionId =>
				fetch(`${settingsOfProvider.divisionAPI.endpoint || 'https://api.division.he-ro.io'}/api/tasks/stop`, {
					method: 'POST',
					headers,
					body: JSON.stringify({ projectId: divisionProjectIdParam || '', sessionId }),
				}).catch(err => {
					console.warn('[DivisionAPI] /api/tasks/stop failed:', err?.message || err);
					return null;
				})
			));
		};

		_setAborter(() => {
			// サーバ側へ停止指示を投げる（fire-and-forget; 完了を待つ必要はない）
			void stopServerSessions();
			// ローカルの fetch ストリームも即座に中断
			controller.abort();
		});

		// fullText = committedText + the parallel group still running (re-rendered as its branches write).
		let fullText = '';
		let committedText = '';
		/** The parallel node's branches being run now: each has its own lane in the chat. */
		let parallelLog = null as ParallelLogBuilder | null;
		/** The branch whose step the loop is on: appendText writes into its lane. */
		let parallelLane = null as number | null;
		const publishText = () => {
			fullText = committedText + (parallelLog ? parallelLog.render() : '');
			onText({ fullText, fullReasoning: '' });
		};
		/** End the parallel group: its lanes stay in the message as they are. `seal` marks branches still going as stopped. */
		const commitParallelLog = (seal: boolean) => {
			if (!parallelLog) return;
			if (seal) parallelLog.seal(Date.now());
			committedText += parallelLog.render();
			parallelLog = null;
			parallelLane = null;
			fullText = committedText;
		};
		const appendText = (text: string) => {
			if (parallelLog && parallelLane !== null && parallelLog.has(parallelLane)) {
				parallelLog.append(parallelLane, text);
			} else {
				commitParallelLog(false);
				committedText += text;
			}
			publishText();
		};
		const pendingCommandRuns: CommandOperationItem[] = [];
		const queueCommandRuns = (commands: CommandOperationItem[]) => {
			if (commands.length === 0) return;
			pendingCommandRuns.push(...commands);
		};
		const flushCommandRunsAfterFinalMessage = () => {
			if (!onCommandRun || pendingCommandRuns.length === 0) return;
			const commands = pendingCommandRuns.splice(0);
			setTimeout(() => onCommandRun(commands), 0);
		};

		// =============================================
		// DIRECT MODEL MODE: If user selected a specific model (not orchestrator),
		// skip orchestration and call /api/generate/stream with that model
		// =============================================
		if (selectedModel && selectedModel !== 'division-orchestrator') {

			const mode = chatMode === 'agent' ? 'function_calling' : chatMode === 'gather' ? 'search' : 'chat';

			// 単独モデル選択時（Leader によるロール分解を経由しない）でも、file-searcher と
			// 同じローカル実装（main process の fs アクセス）でワークスペースの実ファイルを
			// 読み込み、プロンプトへ埋め込んで渡す。リモート Division API へは workspacePath
			// を送っているだけでは無視される（file-searcher / coder はローカル実行専用）ので、
			// ここで読んでおかないとモデルは実際のコード内容を一切見られない。
			let workspaceContextMarkdown = '';
			if (workspaceFolderPath) {
				const stackMd = buildStackContextMarkdown(workspaceFolderPath);
				const fileSearchMd = buildFileSearchOutputLooped(workspaceFolderPath, prompt, {
					maxIterations: 2,
					onIterationProgress: (text) => appendText(text),
				});
				workspaceContextMarkdown = [stackMd, fileSearchMd].filter(Boolean).join('\n\n---\n\n');
				if (workspaceContextMarkdown) {
					const parsedCtx = parseProjectContext(fileSearchMd);
					const fileCount = !isEmptyProjectContext(parsedCtx) ? parsedCtx.files.length : 0;
					appendText(`📂 ワークスペースのファイルを読み込みました（${fileCount} ファイル）\n\n`);
				}
			}

			// In agent mode, append code output instructions so the model produces
			// file-targeted code blocks / SEARCH-REPLACE diffs that we can auto-apply.
			const directPrompt = [
				workspaceContextMarkdown,
				chatMode === 'agent' ? buildCodeOutputInstructions() : '',
				prompt,
			].filter(Boolean).join('\n\n---\n\n');

			const result = await callDivisionGenerateStream(
				endpointBase, selectedModel, directPrompt, controller.signal,
				(chunk) => appendText(chunk),
				mode, divisionApiKey, undefined, workspaceFolderPath, routingOptions,
			);

			if (result.error) {
				onError({ message: divisionErrorMessage(result.error), fullError: null });
				return;
			} else {
				const output = result.output;
				const codeBlockOpens = (output.match(/```/g) || []).length;
				if (codeBlockOpens % 2 !== 0) {
					appendText('\n```\n');
				}
				appendText('\n\n');
				appendText(searchedSitesMarkdown(result.citations ?? []));

				if (workspaceFolderPath) {
					const { savedFiles, fileOperations, commands } = saveCodeBlocksFromOutput(output, `direct-${selectedModel}`, workspaceFolderPath);
					if (savedFiles.length > 0) {
						for (const sf of savedFiles) {
							const basename = path.basename(sf.filePath);
							appendText(`${basename} — \`${sf.filePath}\`\n`);
						}
						appendText(`\n`);
						if (fileOperations.length > 0 && onFileOperation) {
							onFileOperation(fileOperations);
						}
					}
					queueCommandRuns(commands);
				}
			}

			onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
			flushCommandRunsAfterFinalMessage();
			return;
		}

		// =============================================
		// ORCHESTRATION MODE (シンプル化版)
		//
		//   1. Leader がユーザー入力をタスクに分解 (/api/tasks/create)
		//   2. 各タスクを Leader の生成順に 1 回だけ実行 (/api/tasks/execute)
		//   3. 最後に Reviewer が成果物全体をレビュー (1 回のみ、リトライなし)
		//   4. Reviewer の出力は HTML コメントの delimiter で挟んで assistant
		//      メッセージ末尾に埋め込み、次のユーザー送信時にレンダラ側が
		//      自動的に context として userMessage に prepend する。
		// =============================================

		const extractContent = (msg: LLMChatMessage): string => {
			if ('content' in msg) {
				if (typeof msg.content === 'string') return msg.content;
				if (Array.isArray(msg.content)) {
					return msg.content.map(part => {
						if (typeof part === 'string') return part;
						if (part && typeof part === 'object' && 'text' in part && (part as any).type === 'text') return (part as { text: string }).text;
						return '';
					}).join('');
				}
			} else if ('parts' in msg) {
				return (msg as any).parts.map((part: any) => part.text || '').join('');
			}
			return '';
		};

		const lastMsg = messages[messages.length - 1];
		let currentInput = lastMsg ? extractContent(lastMsg) : prompt;
		if (!currentInput || currentInput.trim() === '') {
			currentInput = prompt;
		}

		// Size caps to avoid HTTP 500 from oversized request bodies
		const MAX_CHARS_PER_CONTEXT = 8_000;
		const MAX_TOTAL_CONTEXT_CHARS = 150_000;
		const MAX_CHARS_PER_HISTORY_MSG = 8_000;
		const MAX_TOTAL_HISTORY_CHARS = 20_000;
		const truncateForContext = (s: string, max: number): string => {
			if (!s) return '';
			if (s.length <= max) return s;
			const head = s.slice(0, Math.floor(max * 0.8));
			const tail = s.slice(-Math.floor(max * 0.15));
			return `${head}\n\n... [中略 ${s.length - head.length - tail.length} 文字省略] ...\n\n${tail}`;
		};

		const rawChatHistory = messages.slice(0, -1)
			.filter(msg => msg.role !== 'system' && msg.role !== 'developer')
			.map(msg => ({
				role: (msg.role === 'model' ? 'assistant' : msg.role) as 'user' | 'assistant',
				content: extractContent(msg)
			}));
		const chatHistory: { role: 'user' | 'assistant'; content: string }[] = [];
		{
			let totalHistoryChars = 0;
			const reversed = [...rawChatHistory].reverse();
			const keptReversed: { role: 'user' | 'assistant'; content: string }[] = [];
			for (const msg of reversed) {
				if (!msg.content || !msg.content.trim()) continue;
				const truncated = truncateForContext(msg.content, MAX_CHARS_PER_HISTORY_MSG);
				if (totalHistoryChars + truncated.length > MAX_TOTAL_HISTORY_CHARS) break;
				keptReversed.push({ role: msg.role, content: truncated });
				totalHistoryChars += truncated.length;
			}
			chatHistory.push(...keptReversed.reverse());
		}

		const codeOutputInstructions = buildCodeOutputInstructions();

		const stackContextMarkdown = workspaceFolderPath
			? buildStackContextMarkdown(workspaceFolderPath)
			: '';
		const stackContextTurn: { role: 'user' | 'assistant'; content: string } | null =
			stackContextMarkdown ? { role: 'assistant', content: stackContextMarkdown } : null;
		if (stackContextTurn) {
			console.log('[DivisionAPI] Detected workspace stack context:\n' + stackContextMarkdown);
		}

		const withStackContext = (
			history: { role: 'user' | 'assistant'; content: string }[],
		): { role: 'user' | 'assistant'; content: string }[] =>
			stackContextTurn ? [stackContextTurn, ...history] : history;

		// orchestration 中の途中追加メッセージ (UI 側 interject) を取り込むユーティリティ。
		// 目標ループの次のラウンドにも引き継ぐため、受け取った内容は injectedRequests にも残す。
		const injectedRequests: string[] = [];
		const drainInjections = (): boolean => {
			if (!takePendingInjection) return false;
			const injected = takePendingInjection();
			if (!injected || !injected.trim()) return false;
			const banner = `\n\n> 💬 **ユーザー割り込み受信** — 次のステップから反映します\n> ${injected.split('\n').join('\n> ')}\n\n`;
			appendText(banner);
			currentInput = [
				currentInput,
				'',
				'---',
				'',
				'## ユーザーからの追加リクエスト（途中送信）',
				injected,
			].join('\n');
			chatHistory.push({ role: 'user', content: injected });
			injectedRequests.push(injected);
			return true;
		};

		type DivisionTask = {
			taskId: string;
			role: string;
			title: string;
			input?: string;
			output?: string;
			provider?: string;
			dependsOn?: string[];
			description?: string;
			reason?: string;
			mode?: string;
			/**
			 * Leader がこのタスクに配分したファイルパス。空なら自動選択。
			 * どちらの場合も divisionContextPolicy のゲートを通してから渡す。
			 */
			context?: string[];
			/** プロジェクトのワークフローで、このステップの後に「承認」ノードがある (承認モードでなくても止まる)。 */
			approval?: boolean;
			/** ワークフローでこのステップに書かれたシステムプロンプト。 */
			systemPrompt?: string;
			/** ワークフローのループ (外側から順): このタスクが何回目の繰り返しか */
			loops?: WorkflowLoopTag[];
			/** while ループの 2 回目以降の最初のステップ: 実行する前に目標を判定し、達成していれば残りの回を飛ばす */
			whileCheck?: WorkflowWhileCheck;
			/** 並列ノードから出た分岐のステップ (同じ並列ノードの分岐はまとめて同時に実行する) */
			parallel?: string;
		};

		const isFileSearchRole = (r: string): boolean => {
			const role = (r || '').toLowerCase();
			return role === 'file-search' || role === 'filesearch' || role === 'file_search'
				|| role === 'file-searcher' || role === 'filesearcher';
		};
		// 画面に出すステップ番号。ファイル読み込みは AI ステップではないので 0 にし
		// (レンダラは 0 番を「準備」として番号なしで描く)、AI ステップだけを 1 から数える。
		// tasks.length を渡すと最後の Reviewer の番号になる。
		const displayStepNumber = (index: number): number => {
			if (index < tasks.length && isFileSearchRole(tasks[index].role)) return 0;
			return tasks.slice(0, index + 1).filter(t => !isFileSearchRole(t.role)).length + (index >= tasks.length ? 1 : 0);
		};
		// The designer's latest pages on disk (.division/design/*.html, or the older single
		// .division/DESIGN.html). They outlive a round, so later rounds that do not re-run the
		// designer still hand them to the coder. The budget is shared by all pages.
		const MAX_DESIGN_DOC_CHARS = 60_000;
		const readDesignPages = (): Array<{ file: string; html: string }> => {
			if (!workspaceFolderPath) return [];
			const read = (rel: string) => {
				try { return fs.readFileSync(path.join(workspaceFolderPath, '.division', rel), 'utf-8').trim(); } catch { return ''; }
			};
			let pages = listDesignPages(workspaceFolderPath)
				.map(name => ({ file: `.division/${DESIGN_DIR}/${name}`, html: read(`${DESIGN_DIR}/${name}`) }))
				.filter(p => p.html);
			if (!pages.length) {
				const legacy = read(LEGACY_DESIGN_FILE);
				if (legacy) pages = [{ file: `.division/${LEGACY_DESIGN_FILE}`, html: legacy }];
			}
			const total = pages.reduce((n, p) => n + p.html.length, 0);
			if (total <= MAX_DESIGN_DOC_CHARS) return pages;
			// 大きいときは各ページを長さに比例して切り詰める (どのページも少しは見えるように)
			return pages.map(p => {
				const max = Math.max(2_000, Math.floor(MAX_DESIGN_DOC_CHARS * p.html.length / total));
				return p.html.length > max ? { ...p, html: truncateForContext(p.html, max) } : p;
			});
		};

		// マーケットリサーチ・仕様書を指示に入れるときの上限 (1 文書あたり)
		const MAX_LIVING_DOC_CHARS = 60_000;
		const fenced = (text: string): string => ['````markdown', text, '````'].join('\n');

		// マーケットリサーチ (researcher / searcher) と仕様書 (writer) の担当への指示。
		// どちらも生きた文書なので、今の版を渡して「残したまま書き足す・直す」完全版を出させる
		// (出力はそのまま .division/<file> に保存され、以前の版は .division/history/ に残る)。
		const buildLivingDocumentInstruction = (file: string): string => {
			const research = file === MARKET_RESEARCH_FILE;
			const current = truncateForContext(research ? readMarketResearchFile(workspaceFolderPath) : readDivisionFile(workspaceFolderPath, file), MAX_LIVING_DOC_CHARS);
			const lines = [
				``,
				research
					? `### あなたの成果物: マーケットリサーチ (.division/${MARKET_RESEARCH_FILE})`
					: `### あなたの成果物: 仕様書 (.division/${SPEC_FILE})`,
				research
					? `アプリの土台になる市場調査です。市場規模と成長性・競合 (主なサービスとその機能・価格・強み弱み)・ターゲットユーザー (誰が・どんな課題を抱えているか)・価格設定・トレンドを調べ、そこから言える機会と差別化の方針を書いてください。数値や主張ごとに出典 (URL) を付けてください。`
					: `マーケットリサーチをもとに、目的・利用者・機能・画面と画面遷移・データ・非機能要件・受け入れ条件を書いてください。designer はこれをもとにデザインを、coder は仕様書とデザインからソフトウェアを作るので、抜けや曖昧さが無いようにしてください。`,
				`この文書は常に保存され更新される生きた文書です。**一新しないでください。**`,
				`- 既存の見出し・記述・決定事項はすべて残し、新しいことを書き足し、変わったことを直してください。変えた・取り下げた箇所にはその理由を書いてください。`,
				`- 末尾に「## 変更履歴」を置き、今回の更新を 1 行追加してください: 日付・何を変えたか・なぜか (目的 .division/${GOAL_FILE} や依頼のどこに基づくか)。この行は .division/${CHANGES_FILE} に記録されます。`,
				`- 目的 (.division/${GOAL_FILE}) から文書が離れないようにしてください。依頼が目的と食い違うときは、文書に反映する前にその旨を書いてください。`,
				`- 回答は文書の完全版 (Markdown) だけにしてください。回答全体がそのまま .division/${file} に保存されます。前置き・後書きは書かないでください。`,
			];
			if (!research) {
				const researchDoc = truncateForContext(readMarketResearchFile(workspaceFolderPath), MAX_LIVING_DOC_CHARS);
				lines.push(``, researchDoc ? `#### マーケットリサーチ (.division/${MARKET_RESEARCH_FILE}) — 仕様書の根拠` : `#### マーケットリサーチ (.division/${MARKET_RESEARCH_FILE}) はまだありません。先行タスクの出力とユーザーの依頼をもとに書いてください。`);
				if (researchDoc) lines.push(fenced(researchDoc));
			}
			lines.push(``, current
				? `#### 今の${research ? 'マーケットリサーチ' : '仕様書'} (.division/${file}) — これを残したまま更新する`
				: `#### .division/${file} はまだありません。新しく書いてください。`);
			if (current) lines.push(fenced(current));
			return lines.join('\n');
		};

		// designer への指示: 仕様書をもとにデザインを作り、既存のページは残したまま更新させる。
		const buildDesignSourceBlock = (): string => {
			const spec = truncateForContext(readDivisionFile(workspaceFolderPath, SPEC_FILE), MAX_LIVING_DOC_CHARS);
			const pages = readDesignPages().filter(p => p.file.startsWith(`.division/${DESIGN_DIR}/`));
			const lines = [
				``,
				`### デザインは仕様書から作る生きた文書です`,
				`- 仕様書 (.division/${SPEC_FILE}) の画面・機能・画面遷移をすべてデザインにしてください。`,
				`- .division/${DESIGN_DIR}/ は常に保存され更新されます。**一新しないでください。** 既存ページのトークン・構成・画面は、仕様書が変えた部分以外そのまま残し、変える画面だけを同じファイル名で出力してください。ページは削除されません。`,
				``,
				spec ? `#### 仕様書 (.division/${SPEC_FILE})` : `#### 仕様書 (.division/${SPEC_FILE}) はまだありません。先行タスクの出力とユーザーの依頼をもとにデザインしてください。`,
			];
			if (spec) lines.push(fenced(spec));
			for (const p of pages) lines.push(``, `#### 今のページ ${p.file} — これを残したまま更新する`, '```html', p.html, '```');
			return lines.join('\n');
		};

		const isCoderLikeRole = (r: string): boolean => {
			const role = (r || '').toLowerCase();
			return role === 'coder' || role === 'coding' || role === 'code'
				|| role === 'writer' || role === 'writing';
		};
		// コードを書くのは coder だけ。writer は仕様書 (.division/specification.md) を書く。
		// isCoderLikeRole は「coder / writer だけ承認」の設定にだけ使う。
		const isCodeRole = (r: string): boolean => {
			const role = (r || '').toLowerCase();
			return role === 'coder' || role === 'coding' || role === 'code';
		};
		const isImageRole = (r: string): boolean => {
			const role = (r || '').toLowerCase();
			return role === 'image' || role === 'imager' || role === 'image-generator' || role === 'imagegen';
		};

		// Leader が dependsOn で示した依存関係を尊重して実行順を確定する
		// （トポロジカルソート）。循環や不明な依存先は無視し、元の生成順で
		// タイブレークすることで Leader の意図した並びを崩さないようにする。
		const topoSortTasks = (list: DivisionTask[]): DivisionTask[] => {
			const byId = new Map(list.map(t => [t.taskId, t]));
			const originalIndex = new Map(list.map((t, i) => [t.taskId, i]));
			const indegree = new Map<string, number>();
			const adj = new Map<string, string[]>();
			for (const t of list) {
				indegree.set(t.taskId, 0);
				adj.set(t.taskId, []);
			}
			for (const t of list) {
				for (const dep of t.dependsOn || []) {
					if (dep === t.taskId || !byId.has(dep)) continue;
					adj.get(dep)!.push(t.taskId);
					indegree.set(t.taskId, (indegree.get(t.taskId) || 0) + 1);
				}
			}
			const queue: string[] = list.filter(t => (indegree.get(t.taskId) || 0) === 0).map(t => t.taskId);
			const sortedIds: string[] = [];
			const seen = new Set<string>();
			while (queue.length > 0) {
				queue.sort((a, b) => originalIndex.get(a)! - originalIndex.get(b)!);
				const id = queue.shift()!;
				if (seen.has(id)) continue;
				seen.add(id);
				sortedIds.push(id);
				for (const next of adj.get(id) || []) {
					indegree.set(next, (indegree.get(next) || 0) - 1);
					if ((indegree.get(next) || 0) === 0) queue.push(next);
				}
			}
			// 循環依存や未解決分はトポロジカルソートに乗らないので、元の順序で末尾に足す。
			for (const t of list) {
				if (!seen.has(t.taskId)) sortedIds.push(t.taskId);
			}
			return sortedIds.map(id => byId.get(id)!).filter(Boolean);
		};

		// =============================================
		// Phase 1: Leader がタスクを分解する（承認モードで一時停止していた場合は
		// その続きから再開する）
		// =============================================
		const resumeState = workspaceFolderPath ? readOrchestrationState(workspaceFolderPath) : null;
		// approved: true は「ユーザーが承認ボタンを押した直後」にのみ立つ
		// (approveOrchestration IPC 経由)。それ以外 (未承認 / 却下後の残骸) は無視して
		// 通常どおり Leader からやり直す。
		const isResuming = !!(resumeState && resumeState.approved && resumeState.workspaceFolderPath === workspaceFolderPath);
		// 承認した workflow.json のとおりに動かす実行: ファイルのステップを、ファイルの順に、それだけ実行する
		// (並べ替えず、最後に Reviewer も足さない)。承認ノードなどで止めて再開しても引き継ぐ。
		let runFromWorkflowFile = isResuming && resumeState?.fromWorkflowFile === true;

		let sessionId: string;
		let tasks: DivisionTask[];
		let totalSteps: number;
		let taskOutputs: OrchestrationTaskOutput[];
		let resumeFromIndex = 0;

		// =============================================
		// Phase 2 以降で使う道具 (各ラウンドで共有する)
		// =============================================

		// 承認モード時、1 ステップの .md が完成するたびにここを通って一時停止する。
		// 呼び出し側は true が返ったら即座に return し、ユーザーの承認を待つ。
		const maybePauseForApproval = (
			flowRole: string,
			output: string,
			mdInfo: { mdFileName: string; mdFilePath: string },
			completedIndex: number,
			reviewerDone: boolean,
			/** ワークフローの「承認」ノード: 承認モードの設定に関係なく止まる。 */
			workflowApproval: boolean = false,
			/** 状態ファイルに足す情報 (ドリフト検証で止めたときなど) */
			extraState: Partial<OrchestrationState> = {},
		): boolean => {
			if (!workspaceFolderPath) return false;
			if (!workflowApproval) {
				if (!divisionFlowApprovalMode) return false;
				// 「coder / writer だけ承認」設定なら、それ以外のロールは保存だけして止めずに進む
				if (divisionFlowApprovalCoderWriterOnly && !isCoderLikeRole(flowRole)) return false;
			}
			// 並列の分岐の途中で止まるなら、まだ動いている分岐は「停止」にしてレーンを閉じる (再開時に実行し直す)。
			commitParallelLog(true);
			writeOrchestrationState(workspaceFolderPath, {
				approved: false,
				workspaceFolderPath,
				sessionId,
				currentInput,
				tasks,
				taskOutputs,
				nextIndex: completedIndex,
				totalSteps,
				reviewerDone,
				...(runFromWorkflowFile ? { fromWorkflowFile: true } : {}),
				...extraState,
			});
			onFinalMessage({
				fullText,
				fullReasoning: '',
				anthropicReasoning: null,
				flowReview: {
					flowRole,
					mdFileName: mdInfo.mdFileName,
					mdFilePath: mdInfo.mdFilePath,
					mdContent: output,
					sessionId,
					completedTaskIndex: completedIndex,
					totalTasks: totalSteps,
					allFlowOutputs: taskOutputs
						.filter((o): o is OrchestrationTaskOutput & { mdFileName: string; mdFilePath: string } => !!o.mdFileName && !!o.mdFilePath)
						.map(o => ({ role: o.role, mdFileName: o.mdFileName, mdFilePath: o.mdFilePath, mdContent: o.output })),
				},
			});
			flushCommandRunsAfterFinalMessage();
			return true;
		};

		// file-search の成果は「共有プロジェクトコンテキスト」として全ロールに配る。
		// 全文レポートをそのまま全員に渡すとトークンが爆発し、途中打ち切りで
		// ファイル一覧すら欠落するため、Level 1（要約・ファイル一覧・依存関係）と
		// Level 2（そのロールに関係するファイル本文だけ）に分けて配布する。
		let projectContext: ProjectContext | null = null;

		const absorbFileSearchReport = (report: string): void => {
			if (!report || !report.trim()) return;
			const parsed = parseProjectContext(report);
			if (isEmptyProjectContext(parsed)) return;
			projectContext = mergeProjectContext(projectContext, parsed);
		};
		/** projectContext は複数のクロージャから更新されるので、参照は必ずこの getter 経由で行う。 */
		const currentProjectContext = (): ProjectContext | null =>
			projectContext && !isEmptyProjectContext(projectContext) ? projectContext : null;


		// Pull 型の追加要求を数え、循環と暴走を止める台帳。
		let contextLedger = new ContextRequestLedger();

		// file-search の全件スキャンは予算（MAX_SEARCH_FILES / MAX_TOTAL_OUTPUT_CHARS）で
		// 打ち切られるため、パスは分かっていても本文（ctx.bodies）が無いファイルが残る。
		// これまでは「本文未取得。必要ならツールで読むこと」と却下するだけで、ロール側に
		// 実際の read_file ツールが無いため Level 3 が機能していなかった。
		// main process はワークスペースへの fs アクセスを既に持っているので、Leader 配分や
		// ロールからの Pull 型要求で指定されたパスはここで直接ディスクから読み込んで補完する。
		const loadMissingFileBodies = (ctx: ProjectContext, paths: string[]): void => {
			if (!workspaceFolderPath) return;
			const root = path.resolve(workspaceFolderPath);
			for (const rawPath of paths) {
				const relPath = String(rawPath ?? '').trim();
				if (!relPath || path.isAbsolute(relPath) || ctx.bodies[relPath] !== undefined) continue;
				const full = path.resolve(root, relPath);
				if (full !== root && !full.startsWith(root + path.sep)) continue; // パストラバーサル防止
				const content = safeReadText(full, MAX_FILE_SIZE_BYTES);
				if (content === null) continue;
				ctx.bodies[relPath] = content;
				if (!ctx.files.includes(relPath)) ctx.files.push(relPath);
			}
		};

		// ロールへ渡すコンテキストを組み立てる。
		//
		//  - Level 1（サマリ / ファイル一覧 / 依存関係）は全ロールへ。
		//  - Level 2（本文）は **Leader が配分した task.context** を優先し、
		//    指定が無ければロール別の自動選択にフォールバックする。
		//  - どちらの経路も divisionContextPolicy のゲートを必ず通る。
		//    サイズ上限・秘密情報・ロール権限・コンテキスト上限は Leader には動かせない。
		const buildRoleContextBlock = (
			targetRole: string,
			leaderRoutedPaths: string[] | undefined,
			extraPaths?: string[],
		): { markdown: string; grantedPaths: string[] } => {
			const ctx = currentProjectContext();
			if (!ctx) return { markdown: '', grantedPaths: [] };

			const shared = renderSharedContext(ctx);
			if (!roleReceivesFileBodies(targetRole)) return { markdown: shared, grantedPaths: [] };

			const byPath = new Map(ctx.relevantFiles.map(f => [f.path, f]));
			const toContextFile = (path: string, reason?: string): ContextFile => {
				const known = byPath.get(path);
				if (!known) return { path, ...(reason ? { reason } : {}) };
				return reason ? { ...known, reason } : known;
			};

			const routed = (leaderRoutedPaths ?? []).filter(Boolean);
			const requested: ContextFile[] = [];
			for (const p of extraPaths ?? []) requested.push(toContextFile(p, 'このタスクからの追加要求'));
			if (routed.length > 0) {
				for (const p of routed) requested.push(toContextFile(p, 'Leader が配分'));
			} else {
				requested.push(...selectRelevantFilesForRole(ctx, targetRole));
			}

			loadMissingFileBodies(ctx, requested.map(f => f.path));

			const decision = applyContextPolicy(targetRole, requested, ctx);
			return {
				markdown: [shared, renderDecision(targetRole, decision), PULL_REQUEST_INSTRUCTIONS]
					.filter(Boolean)
					.join('\n\n'),
				grantedPaths: decision.granted.map(g => g.path),
			};
		};

		// file-search の成果を Leader へ戻し、残りのタスクへのファイル配分を決めさせる。
		// 1 実行につき 1 回。失敗しても致命ではない — 配分が得られなければロール別の
		// 自動選択に戻るだけ。
		let contextRoutingDone = false;
		const applyLeaderContextRouting = async (fromIndex: number): Promise<void> => {
			if (contextRoutingDone) return;
			const ctx = currentProjectContext();
			if (!ctx) return;
			contextRoutingDone = true;

			const targets = tasks
				.map((t, idx) => ({ t, idx }))
				.filter(({ t, idx }) =>
					idx >= fromIndex
					&& !isFileSearchRole(t.role)
					&& !isImageRole(t.role)
					&& (t.context ?? []).length === 0
					&& roleReceivesFileBodies(t.role)
				);
			if (targets.length === 0) return;

			const taskList = targets
				.map(({ t, idx }) => `- task ${idx}: role=${t.role} / ${(t.description || t.title || '').slice(0, 200)}`)
				.join('\n');
			const routingInput = [
				CONTEXT_ROUTING_PROMPT_HEADER,
				`## ユーザーの元のリクエスト\n${currentInput}`,
				renderSharedContext(ctx),
				`## 配分先のタスク\n${taskList}`,
			].join('\n\n---\n\n');

			const routingResult = await callDivisionTaskExecute(
				endpointBase, projectId, 'leader', routingInput, controller.signal,
				() => { /* 配分の生ストリームはチャットに流さない */ },
				divisionApiKey, sessionId,
				undefined,
				workspaceFolderPath, routingOptions,
			);
			if (routingResult.error) {
				console.log(`[DivisionAPI] context routing failed: ${routingResult.error}`);
				return;
			}

			const knownPaths = new Set(ctx.files);
			const targetIndices = new Set(targets.map(t => t.idx));
			let applied = 0;
			for (const route of parseContextRoutes(routingResult.output || '')) {
				if (!targetIndices.has(route.task)) continue;
				const paths = route.context.filter(pth => knownPaths.has(pth));
				if (paths.length === 0) continue;
				tasks[route.task].context = paths;
				applied++;
			}
			if (applied > 0) {
				appendText(`🧭 Leader が ${applied} 件のタスクにファイルを配分しました\n\n`);
			}
		};

		const buildPriorContextHistory = (
			targetRole: string,
			leaderRoutedPaths?: string[],
			// 既に組み立て済みのコンテキストブロック（Pull 型の再実行で使う）。
			// 指定するとポリシー適用をやり直さず、そのまま差し込む。
			prebuiltContext?: string,
		): { role: 'user' | 'assistant'; content: string }[] => {
			const entries: { role: 'user' | 'assistant'; content: string }[] = [];
			let total = 0;

			// Level 1 + Level 2: file-search の成果はこのロール向けに整形して渡す。
			const roleContext = prebuiltContext ?? buildRoleContextBlock(targetRole, leaderRoutedPaths).markdown;
			if (roleContext) {
				entries.push({ role: 'assistant', content: roleContext });
				total += roleContext.length;
			}

			for (const o of taskOutputs) {
				if (!o.output || !o.output.trim()) continue;
				// file-search の全文レポートは共有コンテキストとして配布済み。
				if (isFileSearchRole(o.role)) continue;
				const truncated = truncateForContext(o.output.trim(), MAX_CHARS_PER_CONTEXT);
				if (total + truncated.length > MAX_TOTAL_CONTEXT_CHARS) {
					entries.push({
						role: 'assistant',
						content: `[${o.role}] 以降の先行出力は合計上限を超過したため省略されました。`,
					});
					break;
				}
				entries.push({
					role: 'assistant',
					content: `## 先行タスクの出力: ${o.role} — ${o.title || ''}\n\n${truncated}`,
				});
				total += truncated.length;
			}
			return entries;
		};

		// =============================================
		// Phase 0: Leader が目標と達成条件を決める (承認モードの再開時は除く)
		// =============================================
		// 承認モードは 1 ステップずつ止めて確認するモードなので、ループさせず 1 ラウンドで終える。
		// 「ラウンドごとに確認」で止めたあと、ユーザーが続行を選んだときの再開情報。
		const goalLoopResume = isResuming ? resumeState?.goalLoop ?? null : null;
		// ループ実行 (目標を立てて Reviewer が達成と判定するまで回す) はなくなった。繰り返しと目標は
		// ワークフローのループノード (for / while) で設定する。以前のラウンド確認から再開するときだけ、その上限を引き継ぐ。
		const maxRounds = goalLoopResume?.maxRounds ?? 1;
		const confirmEachRound = params.divisionGoalLoopMode === 'confirm';
		/** 承認モードで Leader のワークフロー案に答えた (承認 / 差し戻し) 直後の再開。 */
		const workflowDecision = isResuming && resumeState?.workflowReview ? resumeState.workflowReview : null;
		let goal: DivisionGoal | null = goalLoopResume?.goal ?? workflowDecision?.goal ?? null;
		let lastVerdict: DivisionVerdict | null = goalLoopResume?.lastVerdict ?? null;
		let lastReviewOutput = goalLoopResume?.lastReviewOutput ?? '';
		let lastCommandResults: CommandRunResult[] = goalLoopResume?.lastCommandResults ?? [];
		const baseInput = currentInput;

		if (goalLoopResume) {
			appendText(`▶️ 続行が選ばれたので、ラウンド ${goalLoopResume.round + 1} / ${maxRounds} から再開します。\n\n`);
		}

		// 各ラウンドで Leader・各ロール・Reviewer に渡す入力 (目標と前回の指摘を添える)。
		const composeRoundInput = (): string => {
			const parts = [baseInput, ...injectedRequests.map(r => `## ユーザーからの追加リクエスト（途中送信）\n${r}`)];
			if (goal) {
				parts.push([
					`## Leader が設定した目標`,
					goal.goal,
					...(goal.criteria.length > 0 ? [``, `### 達成条件`, ...goal.criteria.map((c, n) => `${n + 1}. ${c}`)] : []),
				].join('\n'));
			}
			if (lastVerdict && !lastVerdict.achieved) {
				parts.push([
					`## 前回のラウンドでは未達でした`,
					...(lastVerdict.unmet.length > 0 ? [`### 満たせていない条件`, ...lastVerdict.unmet.map(u => `- ${u}`)] : []),
					...(lastVerdict.next ? [``, `### Reviewer が示した次にやること`, lastVerdict.next] : []),
					``,
					...(lastCommandResults.length > 0 ? [``, `### 前回のラウンドで実行したコマンドの結果`, renderCommandResultsForPrompt(lastCommandResults, 3000), ``] : []),
					`### 前回のレビュー全文`,
					truncateForContext(lastReviewOutput, MAX_CHARS_PER_CONTEXT),
					``,
					`すでに達成できている部分はやり直さず、未達の部分だけを埋めるタスクにしてください。`,
				].join('\n'));
			}
			return parts.join('\n\n---\n\n');
		};

		// エージェントが作ったファイルの中身 (パス → 中身)。Reviewer に見せるため。
		// Coder の出力はエディタ側で差分として適用される (承認前はディスクに無いこともある) ので、
		// ディスクではなく「エージェントが出した中身」を持つ。新規はそのまま、編集は
		// SEARCH/REPLACE を直前の中身 (無ければディスク) に当てて求める。
		// 前のラウンドのファイルも判定に要るので、ラウンドをまたいで持ち続ける。
		const producedFiles = new Map<string, string>(goalLoopResume?.producedFiles ?? []);
		const recordProducedFiles = (ops: FileOperationItem[]): void => {
			for (const op of ops) {
				if (op.action === 'create' && typeof op.content === 'string') {
					producedFiles.set(op.filePath, op.content);
					continue;
				}
				if (op.action !== 'edit' || !op.searchReplaceBlocks) continue;
				let body = producedFiles.get(op.filePath) ?? safeReadText(op.filePath, MAX_FILE_SIZE_BYTES);
				if (body === null) continue;
				for (const block of extractSearchReplaceBlocks(op.searchReplaceBlocks)) {
					if (block.state !== 'done') continue;
					const at = body.indexOf(block.orig);
					if (at >= 0) body = body.slice(0, at) + block.final + body.slice(at + block.orig.length);
				}
				producedFiles.set(op.filePath, body);
			}
		};

		for (let round = goalLoopResume ? goalLoopResume.round + 1 : 1; ; round++) {
			const producedAtRoundStart = new Map(producedFiles);
			if (round > 1) {
				// 前のラウンドの成果物はファイルに書き出し済み。ファイル読み込みからやり直して最新の状態を見る。
				projectContext = null;
				contextRoutingDone = false;
				contextLedger = new ContextRequestLedger();
				resumeFromIndex = 0;
				appendText(`\n---\n\n### 0. leader — ラウンド ${round} / ${maxRounds}: 未達の部分をやり直す\n\n`);
				if (lastVerdict && lastVerdict.unmet.length > 0) {
					appendText(`満たせていない条件:\n${lastVerdict.unmet.map(u => `- ${u}`).join('\n')}\n\n`);
				}
			}
			if (!(round === 1 && isResuming)) currentInput = composeRoundInput();

			if (round === 1 && isResuming && resumeState && !workflowDecision) {
				sessionId = resumeState.sessionId;
				if (sessionId) activeServerSessionIds.add(sessionId);
				currentInput = resumeState.currentInput;
				tasks = resumeState.tasks as DivisionTask[];
				totalSteps = resumeState.totalSteps;
				resumeFromIndex = resumeState.nextIndex;

				// 承認時にユーザーが内容を編集していれば、その内容を正として
				// taskOutputs と .md ファイルの両方に反映する。
				taskOutputs = resumeState.taskOutputs.map(o => {
					const edited = resumeState.editedOutputs?.find(e => e.mdFileName === o.mdFileName);
					if (!edited) return o;
					if (workspaceFolderPath && o.mdFileName) {
						try {
							if (o.mdFileName.startsWith(`${DESIGN_DIR}/`)) {
								writeDesignPages(path.join(workspaceFolderPath, '.division'), edited.mdContent);
							} else {
								fs.writeFileSync(path.join(workspaceFolderPath, '.division', o.mdFileName), edited.mdContent, 'utf-8');
							}
						} catch (_e) { /* ignore */ }
					}
					return { ...o, output: edited.mdContent };
				});

				if (resumeState.reviewerDone) {
					appendText(`## ✅ 承認完了\n\nレビュー結果が承認されました。フローを完了します。\n\n`);
					// 次のユーザー送信時に chatThreadService がこの delimiter を検出して
					// レビュー指摘を自動添付するため、承認確定メッセージにも再度埋め込む。
					const reviewEntry = taskOutputs.find(o => o.role === 'review');
					if (reviewEntry?.output) {
						appendText(`\n\n<!-- DIVISION_REVIEWER_BEGIN -->\n${reviewEntry.output}\n\n<!-- DIVISION_REVIEWER_END -->\n`);
					}
				} else {
					appendText(`## 📋 FLOW（承認により再開）\n\n前回承認されたステップの続きから実行します（${resumeFromIndex + 1}/${totalSteps} ステップ目）。\n\n`);
				}
			} else {
				appendText(round === 1
					? `**Leader AI** がタスクを分析中...\n\n`
					: `**Leader AI** がレビューの指摘をもとにタスクを組み直しています...\n\n`);
				const leaderHistory = withStackContext(chatHistory);
				let leaderResult: Awaited<ReturnType<typeof callDivisionTaskCreate>> | null = null;
				const decision = round === 1 ? workflowDecision : null;
				if (decision && resumeState) currentInput = resumeState.currentInput;

				if (decision && decision.feedback === undefined) {
					// ユーザーが承認した (図で編集したかもしれない) ワークフローのステップがそのままタスクになる。
					// 優先順: 承認ボタンの時点でチャット側の図を編集していればその内容 → ディスク上の workflow.json
					// (ワークフローのエディタで編集して保存した内容はここにしか無い) → 最後に Leader の元の案。
					// ディスクを読まずに元の案で上書きすると、エディタでの編集が消えてしまう。
					const fromChat = normalizeWorkflow(decision.approvedWorkflow);
					const fromDisk = workspaceFolderPath ? readWorkflowFile(workspaceFolderPath) : null;
					const approved = fromChat ?? fromDisk ?? normalizeWorkflow(decision.workflow);
					const source = fromChat ? 'chat' : fromDisk ? 'file' : 'leader';
					// Run only what was drawn: a workflow that can't run as drawn (too many steps, cycles,
					// unclosed loops...) would otherwise lose steps silently. The approval stays so it can be fixed and re-sent.
					const invalid = approved ? workflowErrors(approved) : [];
					if (invalid.length) {
						onError({ message: `ワークフローをそのまま実行できません。.division/workflow.json を直してからもう一度送ってください。\n${invalid.map(e => `- ${e}`).join('\n')}`, fullError: null });
						return;
					}
					// 承認は使い切り: 残すと次の新しい依頼でも同じワークフローから再開してしまう。
					if (workspaceFolderPath) clearOrchestrationState(workspaceFolderPath);
					if (approved && workspaceFolderPath) {
						try {
							fs.mkdirSync(path.join(workspaceFolderPath, '.division'), { recursive: true });
							fs.writeFileSync(path.join(workspaceFolderPath, '.division', WORKFLOW_FILE_NAME), JSON.stringify(approved, null, 2) + '\n', 'utf-8');
						} catch (_e) { /* ignore */ }
					}
					appendText(`## ✅ ワークフローを承認しました\n\n${source === 'chat' ? '図で編集した内容で' : source === 'file' ? 'workflow.json で編集した内容で' : 'Leader の案のまま'}実行します。\n\n`);
					leaderResult = { sessionId: '', tasks: approved ? workflowToTasks(approved) : [], finalRole: 'coder', workflow: true };
					runFromWorkflowFile = !!approved;
				} else if (round === 1 && divisionFlowApprovalMode && workspaceFolderPath) {
					// 承認モード: Leader はまず計画をワークフロー図として作り、ユーザーが図を見て承認・編集・差し戻しする。
					const draft = await callDivisionWorkflowDraft(
						endpointBase, projectId, currentInput, controller.signal, divisionApiKey,
						leaderHistory.length > 0 ? leaderHistory : undefined,
						decision ? { previous: decision.workflow, feedback: decision.feedback ?? '' } : undefined,
					);
					if (draft.error) {
						onError({ message: divisionErrorMessage(draft.error), fullError: null });
						return;
					}
					if (draft.workflow && !draft.fromProject) {
						const file = path.join(workspaceFolderPath, '.division', WORKFLOW_FILE_NAME);
						try {
							fs.mkdirSync(path.dirname(file), { recursive: true });
							fs.writeFileSync(file, JSON.stringify(draft.workflow, null, 2) + '\n', 'utf-8');
						} catch (_e) { /* ignore */ }
						writeOrchestrationState(workspaceFolderPath, {
							approved: false,
							workspaceFolderPath,
							sessionId: '',
							currentInput,
							tasks: [],
							taskOutputs: [],
							nextIndex: 0,
							totalSteps: 0,
							reviewerDone: false,
							workflowReview: { workflow: draft.workflow, goal },
						});
						appendText(decision
							? `## 🗺️ ワークフロー案 (作り直し)\n\nフィードバックに沿って Leader が作り直しました。図を確認して、承認・編集・差し戻しをしてください。\n`
							: `## 🗺️ ワークフロー案\n\nLeader が計画をワークフローにしました。図を確認して、承認・編集・差し戻しをしてください。\n`);
						onFinalMessage({
							fullText,
							fullReasoning: '',
							anthropicReasoning: null,
							workflowReview: { workflow: draft.workflow, filePath: file, input: currentInput, ...(draft.leader ? { leader: draft.leader } : {}) },
						});
						flushCommandRunsAfterFinalMessage();
						return;
					}
					// プロジェクト自身のワークフローがある: 承認済みなので、そのとおりにタスクを作る (下の task-create)。
				}
				if (!leaderResult) {
					leaderResult = await callDivisionTaskCreate(
						endpointBase, projectId, currentInput, controller.signal,
						divisionApiKey, leaderHistory.length > 0 ? leaderHistory : undefined,
						workspaceFolderPath, routingOptions,
					);
				}

				if (leaderResult.error) {
					// 進捗テキストは折りたたまれて「分析中...」のまま見えるので、エラーは onError で目に見える形で出す。
					onError({ message: divisionErrorMessage(leaderResult.error), fullError: null });
					return;
				}

				sessionId = leaderResult.sessionId || '';
				if (sessionId) activeServerSessionIds.add(sessionId);

				// Reviewer はサーバ側ではなく最後にローカルで一括実行する。
				// 外した Reviewer に依存していたタスク (例: レビュー指摘の修正) は、Reviewer の依存先を引き継ぐ。
				// ただしユーザーが組んだワークフロー (Division のサイト) のステップは順番も含めてユーザーのものなので、
				// reviewer のステップもその位置で実行する (最終レビューは従来どおり最後に行う)。
				const fromWorkflow = leaderResult.workflow === true;
				const EXCLUDED_ROLES = new Set<string>(fromWorkflow ? [] : ['review', 'reviewer']);
				const leaderTasks = leaderResult.tasks as DivisionTask[];
				const excludedDeps = new Map(leaderTasks
					.filter(t => EXCLUDED_ROLES.has((t.role || '').toLowerCase()))
					.map(t => [t.taskId, t.dependsOn || []] as const));
				const keptDepsOf = (deps: string[], seen: Set<string> = new Set()): string[] => deps.flatMap(dep => {
					if (!excludedDeps.has(dep)) return [dep];
					if (seen.has(dep)) return [];
					seen.add(dep);
					return keptDepsOf(excludedDeps.get(dep)!, seen);
				});
				tasks = leaderTasks
					.filter(t => !excludedDeps.has(t.taskId))
					.map(t => ({ ...t, dependsOn: [...new Set(keptDepsOf(t.dependsOn || []))] }));

				// Coder/Writer が file-search の出力を確実に参照できるよう、Leader が
				// filesearch タスクを生成しなかった場合は先頭に自動挿入する。
				if (workspaceFolderPath && !tasks.some(t => isFileSearchRole(t.role))) {
					tasks.unshift({
						taskId: 'auto-filesearch',
						role: 'filesearch',
						title: 'ファイル読み込み',
						description: '作業フォルダのファイルを読み込み、後続エージェントに共有する (AI は使わない)',
					});
				}

				if (tasks.length === 0) {
					appendText(`Leader が実行可能なタスクを返しませんでした。終了します。\n`);
					if (sessionId) activeServerSessionIds.delete(sessionId);
					onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
					flushCommandRunsAfterFinalMessage();
					return;
				}

				// Leader が示した dependsOn 順に並べ替えてから、以降のフェーズは
				// 常にこの並び (= tasks の配列順) を「唯一の実行順」として扱う。
				// 承認した workflow.json のときは、ファイルのステップの順番がそのまま実行順 (並べ替えない)。
				if (!runFromWorkflowFile) {
					const sortedTasks = topoSortTasks(tasks);
					tasks.length = 0;
					tasks.push(...sortedTasks);
				}

				// 承認モードでなくても、Leader の計画をワークフロー図 (.division/workflow.json) として残す。
				// (承認したワークフローを実行するときは、上で承認済みの図を書いている。)
				if (workspaceFolderPath && !(decision && decision.feedback === undefined)) {
					try {
						const file = path.join(workspaceFolderPath, '.division', WORKFLOW_FILE_NAME);
						fs.mkdirSync(path.dirname(file), { recursive: true });
						fs.writeFileSync(file, JSON.stringify(tasksToWorkflow(tasks.filter(t => !isFileSearchRole(t.role))), null, 2) + '\n', 'utf-8');
					} catch (_e) { /* ignore */ }
				}

				// Reviewer は Phase 3 でローカル実行される最終ステップなので、
				// フロー表示上もステップ番号に含める。workflow.json のとおりに動かすときは足さない
				// (レビューが要るならファイルに reviewer のステップがある)。
				totalSteps = tasks.length + (runFromWorkflowFile ? 0 : 1);
				taskOutputs = [];

				// ファイル読み込み (filesearch) は AI を使わない準備ステップなので、番号付きの
				// AI ステップとは分けて表示する。
				const aiStepCount = totalSteps - tasks.filter(t => isFileSearchRole(t.role)).length;
				appendText(`## 📋 FLOW\n\n`);
				if (tasks.some(t => isFileSearchRole(t.role))) {
					appendText(`📂 **準備:** 作業フォルダのファイルを読み込み、各 AI に渡します（AI は使いません）\n\n`);
				}
				appendText(runFromWorkflowFile
					? `承認した **\`.division/workflow.json\`** のとおりに、以下の ${aiStepCount} ステップをこの順番で実行します。\n\n`
					: fromWorkflow
					? `${maxRounds > 1 ? `ラウンド ${round}: ` : ''}プロジェクトの**ワークフロー**どおりに、以下の ${aiStepCount} ステップを実行します (各ステップの指示は Leader が書きました)。\n\n`
					: `${maxRounds > 1 ? `ラウンド ${round}: ` : ''}Leader が以下の ${aiStepCount} ステップのフローを作成しました。以降、各ロールの AI はこの順番通りに実行されます。\n\n`);
				for (let i = 0; i < tasks.length; i++) {
					const t = tasks[i];
					if (isFileSearchRole(t.role)) continue;
					// 依存先は taskId ではなく、このフローでのステップ番号で示す (準備の file-search や除外した reviewer は省く)
					const depSteps = (t.dependsOn || [])
						.map(dep => tasks.findIndex(x => x.taskId === dep))
						.filter(idx => idx >= 0 && !isFileSearchRole(tasks[idx].role))
						.map(idx => displayStepNumber(idx));
					const depsPart = depSteps.length > 0 ? ` _(依存: ${depSteps.join(', ')})_` : '';
					appendText(`${displayStepNumber(i)}. **${t.role}** — ${t.title || ''}${depsPart}${t.approval ? ' 🔒 _承認_' : ''}\n`);
				}
				if (!runFromWorkflowFile) appendText(`${aiStepCount}. **reviewer** — 最終レビュー\n`);
				if (divisionFlowApprovalMode) {
					appendText(divisionFlowApprovalCoderWriterOnly
						? `\n> 🔒 **承認モード有効 (coder / writer のみ)** — coder / writer の MD ファイルが完成したときだけ一時停止し、あなたの承認を待ちます。designer など他のロールは止まらずに進みます。\n`
						: `\n> 🔒 **承認モード有効** — 各ステップの MD ファイルが完成するたびに一時停止し、あなたの承認を待ちます。\n`);
				}
			}
			appendText(`\n`);

			// 目的 (.division/goal.md): ユーザーが最初に決めた最上位の基準。無ければ最初の依頼から作り、
			// 各ロールの指示の先頭に入れる。AI はこれを変更しない (タスク中に変わったら元に戻す)。
			const goalText = ensureGoalFile(workspaceFolderPath, currentInput);
			const goalBlock = goalInstructionBlock(goalText);
			/** タスクが goal.md を変えていたら元に戻す。戻したら true。 */
			const restoreGoalIfChanged = (): boolean => {
				if (!workspaceFolderPath || !goalText.trim() || readGoalFile(workspaceFolderPath) === goalText) return false;
				try {
					fs.writeFileSync(path.join(workspaceFolderPath, '.division', GOAL_FILE), goalText, 'utf-8');
					appendText(`> 🎯 \`.division/${GOAL_FILE}\` はユーザーが決めた目的なので、AI による変更を元に戻しました。\n\n`);
					return true;
				} catch { return false; }
			};
			// ドリフト検証: 最初の coder の前と、生きた文書が更新されたあとの coder の前に行う。
			let livingDocsChangedSinceDriftCheck = true;

			// 承認モードからの再開時は taskOutputs しか残っていないので、
			// 保存済みの file-search 出力からコンテキストを組み直す。
			for (const o of taskOutputs) {
				if (isFileSearchRole(o.role)) absorbFileSearchReport(o.output || '');
			}

			/** AI を Division API で呼ぶだけの普通のタスク (ファイル読み込み・画像生成・サーバー実行済みは除く) */
			const isPlainAiTask = (t: DivisionTask): boolean => {
				const r = (t.role || '').toLowerCase();
				return !isFileSearchRole(r) && !isImageRole(r) && !(t.output && t.output.trim());
			};
			/** i から始まる並列ノードの分岐で、互いに待ち合わせがなく一緒に始められるタスク (1 つなら並列にしない)。 */
			const parallelGroupAt = (i: number): number[] => {
				const first = tasks[i];
				if (!first.parallel || !isPlainAiTask(first)) return [i];
				const group = new Set([first.taskId]);
				const out = [i];
				for (let j = i + 1; j < tasks.length; j++) {
					const t = tasks[j];
					if (t.parallel !== first.parallel || !isPlainAiTask(t) || t.whileCheck || (t.dependsOn || []).some(d => group.has(d))) { break; }
					group.add(t.taskId);
					out.push(j);
				}
				return out;
			};
			/** タスクへの入力を組み立てて Division API の実行を始める (並列の分岐はまとめて始める)。 */
			const startTaskExecute = (task: DivisionTask, index: number) => {
				const role = (task.role || '').toLowerCase();
				// 並列の分岐は、出力を自分のレーンへ流す (どの分岐も同時に見える)。
				const lane = parallelLog && parallelLog.has(index) ? parallelLog : null;
				lane?.start(index, Date.now());
				const sink = {
					write: lane
						? (chunk: string) => { if (parallelLog === lane) { lane.append(index, chunk); publishText(); } }
						: appendText,
				};
				const isDesigner = role === 'design' || role === 'designer';
				const existingDesignPages = isDesigner && workspaceFolderPath ? listDesignPages(workspaceFolderPath) : [];
				const taskInstruction = isDesigner
					? [
						`直前の assistant メッセージに先行タスクの出力が添付されています（ある場合）。それを踏まえ、ユーザー要求を視覚化した **デザイン HTML（ブラウザで開けるデザイン文書）** を画面ごとに作成してください。保存先は \`.division/${DESIGN_DIR}/\` フォルダで、1 画面 = 1 ファイルです。`,
						``,
						`### 出力要件`,
						`- 画面ごとに \`\`\`html コードブロックを 1 つずつ出力し、開始行にファイル名を付けてください（例: \`\`\`html index.html / \`\`\`html login.html / \`\`\`html dashboard.html）。ファイル名は英小文字・数字・ハイフンのみ。`,
						`- \`${DESIGN_INDEX_PAGE}\` は必須で、デザインシステム（トークン・コンポーネント見本）と全画面へのリンク（\`<a href="login.html">\` のような相対リンク）を置いてください。`,
						`- 各ファイルは \`<!DOCTYPE html>\` から始まる完結した 1 ファイルにし、同じ :root トークンをそれぞれに入れてください。前置き・後書きは書かないでください。`,
						existingDesignPages.length
							? `- 既存のページ: ${existingDesignPages.map(n => `\`${n}\``).join(', ')}。変更するページだけを同じファイル名で出力してください（出力しなかったページはそのまま残ります）。`
							: `- 1 画面だけで足りる場合は \`${DESIGN_INDEX_PAGE}\` 1 つで構いません。`,
						`- インラインの <style> だけで完結させ、React / Next.js / Tailwind / ビルド工程 / 外部画像は使わないでください。`,
						`- トークンは :root の CSS 変数（--color-* / --font-* / --space-* / --radius-* / --shadow-*）で定義し、文書自体もそのトークンで装飾してください。`,
						`- 配色スウォッチ、タイポグラフィ見本、ボタン等コンポーネントの実物、主要画面のワイヤーフレームを HTML で描き、それぞれに値と理由を添えてください。`,
						`- 実装コードではなく、後続の coder エージェントがそのまま実装に使える**デザイン仕様書**が目的です。`,
					].join('\n')
					: `直前の assistant メッセージに先行タスクの出力が添付されています（ある場合）。それを参考に、あなたの担当タスクを遂行してください。出力は Markdown 形式で、後続エージェントが直接利用できるよう具体的・網羅的にまとめてください。`;

				// マーケットリサーチ・仕様書を書くロールには、今の文書 (と前段の文書) を渡し、一新せず更新させる
				const livingFile = FLOW_ROLE_TO_FILENAME[role];
				const livingDocBlock = (livingFile === MARKET_RESEARCH_FILE || livingFile === SPEC_FILE)
					? buildLivingDocumentInstruction(livingFile)
					: isDesigner ? buildDesignSourceBlock() : '';

				// Coder 系には実装指示と existing files を添付
				let extraCoderBlock = '';
				if (isCodeRole(role)) {
					// 既存ファイル一覧は共有コンテキストから引く（全文レポートの見出し解析より
					// 取りこぼしが少なく、承認モードで再開したあとでも同じ結果になる）。
					// 一覧が長くなりすぎないよう、関連度の高いファイルに絞る。
					const coderContext = currentProjectContext();
					const existingFilePaths: string[] = coderContext
						? coderContext.relevantFiles.slice(0, 200).map(f => f.path)
						: [];
					const existingBlock = existingFilePaths.length > 0
						? [
							``,
							`### ワークスペースに既に存在するファイル（必ず編集すること）`,
							...existingFilePaths.map(p => `- \`${p}\``),
							``,
							`上記ファイルは既に存在します。SEARCH/REPLACE 形式で**差分編集**してください。新規作成ブロックで同じパスを上書きしないでください。`,
						].join('\n')
						: '';
					// designer のデザイン HTML は全ページを指示に入れる。先行出力の受け渡し (chatHistory) は
					// 8,000 文字で切り詰められ、Division API の /api/tasks/execute 側でも渡っていないため、
					// ここに入れないと coder はデザインを見ないまま実装する。
					const designPages = readDesignPages();
					const designBlock = designPages.length
						? [
							``,
							`### デザイン仕様 (${designPages.length > 1 ? `.division/${DESIGN_DIR}/ の ${designPages.length} 画面` : designPages[0].file}) — 必ずこの通りに実装すること`,
							`- :root の CSS 変数（色・フォント・余白・角丸・影）は名前と値をそのまま使う。独自の色や変数を作らない。`,
							`- セクション構成・ワイヤーフレーム・コンポーネントの見た目と状態・レスポンシブの規則に従う。`,
							...(designPages.length > 1 ? [`- 各ファイルは 1 画面です。画面ごとに対応するページ・コンポーネントを実装する。`] : []),
							...designPages.flatMap(p => [``, `#### ${p.file}`, '```html', p.html, '```']),
						].join('\n')
						: '';
					const spec = truncateForContext(readDivisionFile(workspaceFolderPath, SPEC_FILE), MAX_LIVING_DOC_CHARS);
					const specBlock = spec
						? [
							``,
							`### 仕様書 (.division/${SPEC_FILE}) — 仕様書とデザインからソフトウェアを作ること`,
							`- 仕様書の機能・画面・データ・受け入れ条件をすべて満たす。仕様書とデザインに無いものは作らない。`,
							`- 仕様書・デザイン・マーケットリサーチ・目的 (.division/) は編集しない。実装して分かった不足や矛盾は回答の最後に書く。`,
							`- 仕様書より上に目的 (.division/${GOAL_FILE}) がある。仕様書に従うと目的に反する箇所があれば、仕様書の範囲で目的の意図に沿わせ、回答の最後にそう書く。`,
							``,
							'````markdown',
							spec,
							'````',
						].join('\n')
						: '';
					extraCoderBlock = [
						specBlock,
						designBlock,
						``,
						`### 出力フォーマット (必須)`,
						`- 既存ファイルの編集: SEARCH/REPLACE ブロック`,
						`- 新規ファイル: ` + '```lang:path/to/file```' + ` ブロック`,
						`- セットアップ・動作確認のコマンド (依存の追加、テスト実行など): ` + '```bash```' + ` ブロック。このラウンドの最後に作業フォルダで実行され、結果がレビューに使われる。サーバーの起動など終わらないコマンドは書かない`,
						`- 探索系コマンド (find / ls / cat / grep / head / tail) は禁止。コンテキストは既に揃っています。`,
						existingBlock,
						``,
						codeOutputInstructions,
					].join('\n');
				}

				const taskInput = [
					`## ユーザーの元のリクエスト`,
					currentInput,
					``,
					goalBlock,
					goalBlock ? `` : '',
					`## あなたの担当タスク`,
					`- ロール: ${task.role}`,
					`- タイトル: ${task.title || ''}`,
					task.description ? `- 説明: ${task.description}` : '',
					task.reason ? `- 目的: ${task.reason}` : '',
					``,
					`## 指示`,
					taskInstruction,
					livingDocBlock,
					extraCoderBlock,
				].filter(Boolean).join('\n');

				// Pull 型: ロールが「このファイルも要る」と要求したら、ポリシーを通して渡し直し、
				// 同じタスクをもう一度だけ実行する。台帳が回数と繰り返しを見張るので止まる。
				const roleContextBlock = buildRoleContextBlock(task.role, task.context);
				const result = callDivisionTaskExecute(
					endpointBase, projectId, task.role, taskInput, controller.signal,
					sink.write,
					divisionApiKey, sessionId,
					withStackContext([
						...chatHistory,
						...buildPriorContextHistory(task.role, task.context, roleContextBlock.markdown),
					]),
					workspaceFolderPath, routingOptions, task.systemPrompt,
				);
				if (lane) {
					const finishLane = (status: 'done' | 'error') => {
						if (parallelLog !== lane) return;
						lane.finish(index, status, Date.now());
						publishText();
					};
					result.then(r => finishLane(r.error ? 'error' : 'done'), () => finishLane('error'));
				}
				return { taskInput, roleContextBlock, result };
			};
			const prefetchedTasks = new Map<number, ReturnType<typeof startTaskExecute>>();
			/** このラウンドで .division に保存できなかった成果物。最後にまとめて知らせる。 */
			const missingDeliverables: MissingDeliverable[] = [];
			/** ロールの成果物を .division に保存する。保存できなければ理由を控える。 */
			const saveDeliverable = (task: OrchestrationTaskLike, output: string, problem?: string): { mdFileName: string; mdFilePath: string } | null => {
				const file = FLOW_ROLE_TO_FILENAME[(task.role || '').toLowerCase()];
				if (!file) return null;
				const isDesign = file.startsWith(`${DESIGN_DIR}/`);
				const reason = problem
					?? (!output.trim() ? '回答が空でした'
						: !workspaceFolderPath ? 'フォルダを開いていないため、保存先がありません'
							: undefined);
				if (!reason && workspaceFolderPath
					&& saveFlowResultAsMd(workspaceFolderPath, task.role, task.title || '', output, sessionId || 'task', false, currentInput)) {
					if (isLivingDocument(file)) livingDocsChangedSinceDriftCheck = true;
					return buildMdFileInfo(workspaceFolderPath, task.role);
				}
				// coder の成果物は実ファイルなので、CODER.md が無くても知らせない。
				if (!isCodeRole((task.role || '').toLowerCase())) {
					missingDeliverables.push({ role: task.role, title: task.title || '', file: isDesign ? `${DESIGN_DIR}/` : file, reason: reason ?? (isDesign ? '回答に画面の HTML がありませんでした' : 'ファイルに書き込めませんでした') });
				}
				return null;
			};
			/** 目標を達成した while ループ: この回以降は飛ばす */
			const finishedLoops = new Map<string, number>();

			for (let i = resumeFromIndex; i < tasks.length; i++) {
				drainInjections();
				const task = tasks[i];
				const role = (task.role || '').toLowerCase();
				// while ループの目標を達成したあとの回は実行しない。
				if (task.loops?.some(l => finishedLoops.has(l.id) && l.iteration >= finishedLoops.get(l.id)!)) {
					continue;
				}
				// while ループの次の回: 始める前に Leader が目標を判定する。
				if (task.whileCheck) {
					const check = task.whileCheck;
					appendText(`\n---\n\n### 🔁 ${loopLabel(task.loops)} の前に、ループの目標を確認します\n\n> 目標: ${check.goal || '(なし)'}\n\n`);
					const sofar = taskOutputs
						.map(o => `- [${o.role}] ${o.title}: ${(o.output || '').replace(/\s+/g, ' ').slice(0, 800)}`)
						.join('\n');
					const judge = await callDivisionTaskExecute(
						endpointBase, projectId, 'leader',
						[LOOP_GOAL_JUDGE_PROMPT, `## ループの目標\n${check.goal || '(なし)'}`, `## ここまでの結果\n${sofar || '(なし)'}`].join('\n\n---\n\n'),
						controller.signal,
						() => { /* JSON の生ストリームはチャットに流さない */ },
						divisionApiKey, undefined, undefined,
						workspaceFolderPath, routingOptions,
					);
					if (controller.signal.aborted) { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }
					const verdict = parseLoopGoalVerdict(judge.error ? '' : judge.output || '');
					if (verdict.achieved) {
						finishedLoops.set(check.loopId, check.iteration);
						appendText(`✅ **目標を達成しました。** 残りの回は実行しません。${verdict.reason ? `\n\n${verdict.reason}` : ''}\n\n`);
						continue;
					}
					appendText(`🔁 **まだ未達です。** もう一度繰り返します。${verdict.reason ? `\n\n${verdict.reason}` : ''}\n\n`);
				}
				// 並列ノードの分岐: 一緒に始める分岐のグループを開き、チャットでは分岐ごとのレーンに出す。
				if (parallelLog && !parallelLog.has(i)) commitParallelLog(false);
				if (!parallelLog) {
					const group = parallelGroupAt(i);
					if (group.length > 1) {
						parallelLog = new ParallelLogBuilder(group.map(j => ({ key: j, step: displayStepNumber(j), role: tasks[j].role, title: tasks[j].title || '' })));
					}
				}
				parallelLane = parallelLog ? i : null;
				// ドリフト検証: coder が実装する前に、Reviewer がマーケットリサーチ・仕様書・デザインを目的 (goal.md) と比べる。
				// 目的から離れていたら、実装せずに止めてユーザーに確認する (承認すればこのまま実装する)。
				const driftAcknowledgedHere = round === 1 && isResuming && i === resumeFromIndex && resumeState?.driftAcknowledged === true;
				if (workspaceFolderPath && isCodeRole(role) && livingDocsChangedSinceDriftCheck && !driftAcknowledgedHere) {
					livingDocsChangedSinceDriftCheck = false;
					const designPages = listDesignPages(workspaceFolderPath);
					const docs = {
						goal: readGoalFile(workspaceFolderPath).trim(),
						research: truncateForContext(readMarketResearchFile(workspaceFolderPath), 30_000),
						spec: truncateForContext(readDivisionFile(workspaceFolderPath, SPEC_FILE), 40_000),
						design: designPages.length
							? [designPages.join('\n'), `--- ${DESIGN_INDEX_PAGE} ---`, truncateForContext(readDivisionFile(workspaceFolderPath, `${DESIGN_DIR}/${DESIGN_INDEX_PAGE}`), 12_000)].join('\n')
							: '',
						changes: readDivisionFile(workspaceFolderPath, CHANGES_FILE).slice(-8_000),
					};
					if (hasDocumentsToCheck(docs)) {
						appendText(`\n---\n\n### 🎯 ドリフト検証 — 実装の前に、文書が目的 (\`.division/${GOAL_FILE}\`) から離れていないかを確認します\n\n`);
						const check = await callDivisionTaskExecute(
							endpointBase, projectId, 'reviewer',
							[DRIFT_CHECK_PROMPT, driftCheckInput(docs, currentInput)].join('\n\n---\n\n'),
							controller.signal,
							() => { /* JSON の生ストリームはチャットに流さない */ },
							divisionApiKey, undefined, undefined,
							workspaceFolderPath, routingOptions,
						);
						if (controller.signal.aborted) { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }
						const verdict = parseDriftVerdict(check.error ? '' : check.output || '');
						if (verdict.drift === true) {
							const report = driftReport(verdict, task.title || task.role);
							try { fs.writeFileSync(path.join(workspaceFolderPath, '.division', DRIFT_FILE), report, 'utf-8'); } catch (_e) { /* the chat still shows it */ }
							appendText(`⛔ **目的からの逸脱が見つかったので、実装を止めました。**\n\n${report.split('\n').slice(2).join('\n')}\n`);
							const driftInfo = { mdFileName: DRIFT_FILE, mdFilePath: path.join(workspaceFolderPath, '.division', DRIFT_FILE) };
							// 承認したらこの coder のステップから再開する (そのステップは検証し直さない)。
							if (maybePauseForApproval('reviewer', report, driftInfo, i, false, true, { driftAcknowledged: true })) return;
						}
						appendText(verdict.drift === false
							? `✅ 文書は目的に沿っています。${verdict.reason ? `\n\n${verdict.reason}` : ''}${verdict.notes ? `\n\n> ${verdict.notes}` : ''}\n\n`
							: `⚠️ ドリフト検証の結果を読み取れませんでした${check.error ? ` (${check.error})` : ''}。実装を続けます。\n\n`);
					}
				}
				// 並列の分岐はレーンの見出しに番号とロールが出るので、本文の見出しは付けない。
				if (parallelLane === null) {
					appendText(`\n---\n\n### ${displayStepNumber(i)}. ${task.role} — ${task.title || ''}${task.loops?.length ? ` _(${loopLabel(task.loops)})_` : ''}${task.parallel ? ' _(並列)_' : ''}\n\n`);
				}

				// File Search はローカル実装でワークスペース全件走査
				if (isFileSearchRole(role)) {
					if (!workspaceFolderPath) {
						const skipMsg = '(ワークスペース未指定のため file-search をスキップ)';
						appendText(`${skipMsg}\n\n`);
						taskOutputs.push({ role: 'filesearch', title: task.title || '', output: skipMsg });
						continue;
					}
					const query = [
						currentInput,
						task.input || task.title || '',
					].filter(Boolean).join('\n');
					try {
						const rawOutput = buildFileSearchOutputLooped(workspaceFolderPath, query, {
							maxIterations: 3,
							onIterationProgress: (text) => appendText(text),
						});
						// 全文レポートは taskOutputs に持っておき（Level 2 の切り出し元）、
						// 後続ロールへは共有コンテキストに変換したものだけを渡す。
						absorbFileSearchReport(rawOutput);
						const searchedContext = currentProjectContext();
						const sharedMarkdown = searchedContext
							? renderSharedContext(searchedContext)
							: truncateForContext(rawOutput, MAX_CHARS_PER_CONTEXT);
						const mdInfo = buildMdFileInfo(workspaceFolderPath, 'file-search');
						if (mdInfo) {
							saveFlowResultAsMd(workspaceFolderPath, 'file-search', task.title || '', sharedMarkdown, sessionId || 'file-search');
						}
						taskOutputs.push({ role: 'filesearch', title: task.title || '', output: rawOutput, mdFileName: mdInfo?.mdFileName, mdFilePath: mdInfo?.mdFilePath });
						const fileCount = searchedContext ? searchedContext.files.length : 0;
						appendText(
							`📂 file-search 完了（${rawOutput.length.toLocaleString()} 文字を走査 → `
							+ `共有コンテキスト ${sharedMarkdown.length.toLocaleString()} 文字 / ${fileCount} ファイル）\n\n`
						);
						// 調査結果を Leader へ戻し、後続タスクへの配分を決めさせる。
						await applyLeaderContextRouting(i + 1);
						if (mdInfo && maybePauseForApproval('filesearch', sharedMarkdown, mdInfo, i + 1, false)) return;
					} catch (e: any) {
						const errMsg = `(file-search failed: ${e?.message || String(e)})`;
						appendText(`⚠️ file-search エラー: ${e?.message || String(e)}\n\n`);
						taskOutputs.push({ role: 'filesearch', title: task.title || '', output: errMsg });
					}
					continue;
				}

				// Image generation: 画像生成ロールの特別処理
				if (isImageRole(role)) {
					if (!workspaceFolderPath) {
						const skipMsg = '(ワークスペース未指定のため image generation をスキップ)';
						appendText(`${skipMsg}\n\n`);
						taskOutputs.push({ role: 'image', title: task.title || '', output: skipMsg });
						continue;
					}

					const imagePrompt = [
						currentInput,
						task.input || task.title || '',
						task.description || '',
					].filter(Boolean).join('\n');

					try {
						appendText(`🖼️ 画像生成中...\n`);

						// Division API の image ロールは生成画像を base64 で返す。
						// SSE チャンクをそのまま appendText すると巨大な base64 断片が
						// チャットに流れてしまうため、ここではストリーム中継せずに
						// 完了後の output をまとめて後処理する。
						const execResult = await callDivisionTaskExecute(
							endpointBase, projectId, task.role,
							`ユーザーリクエスト: ${imagePrompt}\n\n画像またはビジュアルコンテンツを生成してください。`,
							controller.signal,
							() => { /* base64 チャンクの生ストリーミングは行わない */ },
							divisionApiKey, sessionId,
							withStackContext([...chatHistory, ...buildPriorContextHistory(task.role, task.context)]),
							workspaceFolderPath, routingOptions,
						);

						if (execResult.error) {
							const errMsg = `(image generation failed: ${execResult.error})`;
							appendText(`⚠️ 画像生成エラー: ${execResult.error}\n\n`);
							taskOutputs.push({ role: 'image', title: task.title || '', output: errMsg });
						} else {
							const rawOutput = execResult.output || '';
							const { markdown, savedImagePaths } = extractAndSaveBase64Images(rawOutput, workspaceFolderPath, sessionId || 'image');
							appendText(`${markdown}\n\n`);

							const mdInfo = buildMdFileInfo(workspaceFolderPath, 'image');
							if (mdInfo) {
								saveFlowResultAsMd(workspaceFolderPath, 'image', task.title || '', markdown, sessionId || 'image');
							}
							taskOutputs.push({ role: 'image', title: task.title || '', output: markdown, mdFileName: mdInfo?.mdFileName, mdFilePath: mdInfo?.mdFilePath });

							const doneMsg = savedImagePaths.length > 0
								? `🖼️ 画像生成完了（${savedImagePaths.length}件保存）\n\n`
								: `🖼️ 画像生成完了\n\n`;
							appendText(doneMsg);
							if (mdInfo && maybePauseForApproval('image', markdown, mdInfo, i + 1, false, !!task.approval)) return;
						}
					} catch (e: any) {
						const errMsg = `(image generation failed: ${e?.message || String(e)})`;
						appendText(`⚠️ 画像生成エラー: ${e?.message || String(e)}\n\n`);
						taskOutputs.push({ role: 'image', title: task.title || '', output: errMsg });
					}
					continue;
				}

				// Server-side で既に output がついているケース
				if (task.output && task.output.trim()) {
					appendText(`(サーバー実行済み)\n\n${task.output}\n\n`);
					const doneInfo = saveDeliverable(task, task.output);
					taskOutputs.push({ role: task.role, title: task.title || '', output: task.output, mdFileName: doneInfo?.mdFileName, mdFilePath: doneInfo?.mdFilePath });
					continue;
				}

				// 並列ノードの分岐: 先に始めておいたタスクならその結果を使う (出力はもう自分のレーンに出ている)。
				let prepared = prefetchedTasks.get(i);
				prefetchedTasks.delete(i);
				if (!prepared) {
					prepared = startTaskExecute(task, i);
					// グループの最初の分岐なら、残りの分岐も今すぐ一緒に始める。
					if (parallelLog && parallelLog.firstKey === i) {
						for (const j of parallelLog.keys) {
							if (j !== i) prefetchedTasks.set(j, startTaskExecute(tasks[j], j));
						}
					}
				}
				const { taskInput } = prepared;
				let roleContextBlock = prepared.roleContextBlock;
				let execResult = await prepared.result;
				let taskSearchedSites = execResult.citations ?? [];

				if (!execResult.error) {
					contextLedger.recordGranted(i, roleContextBlock.grantedPaths);
					while (true) {
						const request: ContextRequest | null = parseContextRequest(execResult.output || '');
						if (!request) break;

						const denial = contextLedger.tryConsume(i, request);
						if (denial) {
							appendText(`\n> 📁 追加コンテキストの要求を見送りました: ${denial}\n\n`);
							break;
						}

						const followUp = buildRoleContextBlock(task.role, task.context, request.paths);
						const newlyGranted = followUp.grantedPaths.filter(
							pth => !contextLedger.grantedPathsFor(i).has(pth)
						);
						if (newlyGranted.length === 0) {
							appendText(`\n> 📁 要求されたファイルは渡せませんでした（存在しない / ポリシーで非配布）。\n\n`);
							break;
						}
						contextLedger.recordGranted(i, followUp.grantedPaths);
						roleContextBlock = followUp;
						appendText(`\n> 📁 ${task.role} の要求に応じて追加: ${newlyGranted.map(pth => `\`${pth}\``).join(', ')}\n\n`);

						const retryInput = [
							`## 追加コンテキストを渡しました`,
							[
								`あなたが要求したファイル${request.reason ? `（理由: ${request.reason}）` : ''}を添付しました。`,
								`要求が却下されたファイルは理由つきで記載しています。それらは前提から外して進めてください。`,
								`今度は context-request を出さず、最終的な回答を書いてください。`,
							].join('\n'),
							taskInput,
						].join('\n\n---\n\n');

						execResult = await callDivisionTaskExecute(
							endpointBase, projectId, task.role, retryInput, controller.signal,
							(chunk) => appendText(chunk),
							divisionApiKey, sessionId,
							withStackContext([
								...chatHistory,
								...buildPriorContextHistory(task.role, task.context, followUp.markdown),
							]),
							workspaceFolderPath, routingOptions, task.systemPrompt,
						);
						taskSearchedSites = mergeSearchedSites(taskSearchedSites, execResult.citations ?? []);
						if (execResult.error) break;
					}
				}

				if (execResult.error) {
					const errMsg = `(execution failed: ${execResult.error})`;
					appendText(`\n\n⚠️ ${task.role} 実行エラー: ${execResult.error}\n\n`);
					saveDeliverable(task, '', execResult.error);
					taskOutputs.push({ role: task.role, title: task.title || '', output: errMsg });
					continue;
				}

				const output = execResult.output || '';
				if (!output.trim()) {
					// 出力トークンの上限が小さすぎると、モデルが本文を書く前に打ち切られて空になる
					appendText(`⚠️ ${task.role} の回答が空でした。「コスト調整」を使っている場合は、「回答の長さ」を長めにすると改善することがあります。\n\n`);
				}
				const fences = (output.match(/```/g) || []).length;
				if (fences % 2 !== 0) appendText(`\n\`\`\`\n`);
				appendText(`\n\n`);
				appendText(searchedSitesMarkdown(taskSearchedSites, task.role));

				// Coder 系: コードブロックを実ファイルに書き出す
				if (output && workspaceFolderPath && isCodeRole(role)) {
					const saved = saveCodeBlocksFromOutput(output, sessionId || 'task', workspaceFolderPath);
					// goal.md はユーザーの目的なので、coder の出力でも書き換えない (書いていたら下で元に戻す)。
					const savedFiles = saved.savedFiles.filter(sf => !isGoalFilePath(workspaceFolderPath, sf.filePath));
					const fileOperations = saved.fileOperations.filter(op => !isGoalFilePath(workspaceFolderPath, op.filePath));
					const { commands } = saved;
					if (savedFiles.length > 0) {
						appendText(`\n`);
						for (const sf of savedFiles) {
							appendText(`${path.basename(sf.filePath)} — \`${sf.filePath}\`\n`);
						}
						appendText(`\n`);
						recordProducedFiles(fileOperations);
						if (fileOperations.length > 0 && onFileOperation) onFileOperation(fileOperations);
					}
					queueCommandRuns(commands);
				}
				restoreGoalIfChanged();

				// 既知のロールは .division/*.md にも保存
				const mdInfo = saveDeliverable(task, output);
				taskOutputs.push({ role: task.role, title: task.title || '', output, mdFileName: mdInfo?.mdFileName, mdFilePath: mdInfo?.mdFilePath });

				if (mdInfo && maybePauseForApproval(task.role, output, mdInfo, i + 1, false, !!task.approval)) return;
			}
			commitParallelLog(false);
			prefetchedTasks.clear();
			appendText(missingDeliverablesMarkdown(missingDeliverables));

			// =============================================
			// コマンド実行: このラウンドでエージェントが出したコマンドを作業フォルダで実行する
			// (従来はフロー全体の終了後にターミナルで実行していた。結果を判定に使うため前倒しする)
			// =============================================
			lastCommandResults = [];
			const roundCommands = workspaceFolderPath && !divisionFlowApprovalMode ? pendingCommandRuns.splice(0) : [];
			if (roundCommands.length > 0 && workspaceFolderPath) {
				appendText(`\n---\n\n### 0. terminal — コマンドの実行（${roundCommands.length} 件）\n\n`);
				const changedThisRound = new Map([...producedFiles].filter(([fp, body]) => producedAtRoundStart.get(fp) !== body));
				const notOnDisk = await waitForFilesOnDisk(changedThisRound, 15_000, controller.signal);
				if (notOnDisk.length > 0) {
					appendText(`> ⚠️ 次のファイルがまだディスクに書き込まれていない可能性があります: ${notOnDisk.map(fp => `\`${path.relative(workspaceFolderPath, fp)}\``).join(', ')}\n\n`);
				}
				for (const cmd of roundCommands) {
					if (controller.signal.aborted) break;
					appendText(`**$ ${cmd.command}**\n\n`);
					const result = await runShellCommand(cmd.command, workspaceFolderPath, controller.signal);
					lastCommandResults.push(result);
					const out = result.output.trim();
					const shown = out.length > 4000 ? `…(前略)…\n${out.slice(-4000)}` : out;
					appendText(`${describeCommandResult(result)}\n\n` + (shown ? '````text\n' + shown + '\n````\n\n' : ''));
				}
			}

			// =============================================
			// Phase 3: Reviewer が目標の達成条件で判定する (未達なら次のラウンドへ)
			// =============================================

			// 承認モードでレビュー結果も承認済みなら、レビューを再実行せずそのまま完了させる。
			if (isResuming && resumeState?.reviewerDone) {
				if (sessionId) activeServerSessionIds.delete(sessionId);
				if (workspaceFolderPath) clearOrchestrationState(workspaceFolderPath);
				onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
				flushCommandRunsAfterFinalMessage();
				return;
			}

			// workflow.json のとおりに動かすときは、ファイルの最後のステップで終わる (最終レビューは足さない)。
			if (runFromWorkflowFile) {
				appendText(`\n---\n\n## ✅ ワークフローの最後のステップまで実行しました\n\n`);
				if (sessionId) activeServerSessionIds.delete(sessionId);
				if (workspaceFolderPath) clearOrchestrationState(workspaceFolderPath);
				onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
				flushCommandRunsAfterFinalMessage();
				return;
			}

			drainInjections();
			appendText(`\n---\n\n### ${displayStepNumber(tasks.length)}. reviewer — 最終レビュー\n\n`);

			const reviewContextHistory: { role: 'user' | 'assistant'; content: string }[] = [];
			{
				let total = 0;
				// Reviewer にも他ロールと同じ共有コンテキストを渡す（reviewer 向けに絞った関連ファイル本文つき）。
				{
					const reviewerContext = buildRoleContextBlock('reviewer', undefined).markdown;
					if (reviewerContext) {
						reviewContextHistory.push({ role: 'assistant', content: reviewerContext });
						total += reviewerContext.length;
					}
				}
				for (const o of taskOutputs) {
					if (!o.output || !o.output.trim()) continue;
					if (isFileSearchRole(o.role)) continue;
					const truncated = truncateForContext(o.output.trim(), MAX_CHARS_PER_CONTEXT);
					if (total + truncated.length > MAX_TOTAL_CONTEXT_CHARS) {
						reviewContextHistory.push({
							role: 'assistant',
							content: `[${o.role}] 以降は合計上限を超過したため省略。`,
						});
						break;
					}
					reviewContextHistory.push({
						role: 'assistant',
						content: `## ${o.role} — ${o.title || ''}\n\n${truncated}`,
					});
					total += truncated.length;
				}
			}

			// Reviewer はファイルを開けない (ツールが無い) ので、エージェントが作ったファイルの
			// 中身をそのまま渡す。これが無いと「ファイルを確認します」で終わって
			// 判定が出ず、成果物が正しくても未達扱いでループが回り続ける。
			const writtenFilesBlock = (() => {
				if (!workspaceFolderPath || producedFiles.size === 0) return '';
				const root = path.resolve(workspaceFolderPath);
				const sections: string[] = [];
				let total = 0;
				for (const [fp, body] of producedFiles) {
					const rel = path.relative(root, path.resolve(root, fp));
					const shown = truncateForContext(body, MAX_CHARS_PER_CONTEXT);
					if (total + shown.length > MAX_TOTAL_CONTEXT_CHARS / 2) { sections.push(`- ${rel}: (合計上限のため省略)`); continue; }
					total += shown.length;
					sections.push(`### ${rel}\n` + '````\n' + shown + '\n````');
				}
				return [`## エージェントが作ったファイルの現在の中身`, ...sections].join('\n\n');
			})();

			const reviewPrompt = [
				`## ユーザーの要求`,
				currentInput,
				``,
				...(goalBlock ? [goalBlock, ``] : []),
				...(writtenFilesBlock ? [writtenFilesBlock, ``] : []),
				...(lastCommandResults.length > 0 ? [
					`## コマンドの実行結果（このラウンドで実際に作業フォルダで実行したもの）`,
					renderCommandResultsForPrompt(lastCommandResults, 6000),
					``,
				] : []),
				`## 指示`,
				`あなたはファイルを開いたりコマンドを実行したりできません。確認のための文章は書かず、添付の内容だけで判定してください。`,
				...(lastCommandResults.length > 0 ? [`コマンドの実行結果 (成功・失敗と出力) も判定の根拠にしてください。失敗したコマンドがあれば、その原因と直し方を具体的に書いてください。`] : []),
				`直前の assistant メッセージとして、Leader が分解した各タスクの出力 (${taskOutputs.length} 件) が添付されています。`,
				goal
					? `それら全体を、上の「Leader が設定した目標」と「達成条件」に照らして判定し、評価結果と改善提案を Markdown で返してください。`
					: `それら全体を最終レビューし、評価結果と改善提案を Markdown で返してください。`,
				``,
				...(goalBlock ? [`成果物が目的 (.division/${GOAL_FILE}) から離れていないかも確かめてください。仕様書どおりでも、目的から外れていれば指摘してください。`] : []),
				``,
				`### 出力要件`,
				`- 1 行目に必ず ` + '`判定: 合格`' + ` または ` + '`判定: 不合格`' + ` を明記。` + (goal ? `すべての達成条件を満たしたときだけ合格。` : ''),
				`- 続けて、観点別の所見・具体的な改善指示を箇条書きで。`,
				...(goal ? [
					`- 最後に、各達成条件の判定を次の JSON で出力する (index は達成条件の番号)。`,
					'```json',
					`{"achieved": false, "criteria": [{"index": 1, "met": true, "note": "根拠"}, {"index": 2, "met": false, "note": "足りない点"}], "next": "未達を埋めるために次にやること"}`,
					'```',
				] : []),
				``,
				`このレビュー結果は **次のユーザーメッセージに自動的に context として添付** されます。`,
				`次の AI がそのまま改善ステップに着手できるよう、修正対象ファイル / 関数 / 実装手順を具体的に書いてください。`,
			].join('\n');

			// Reviewer 出力をレンダラ側で抽出するための delimiter。
			// HTML コメントなので markdown レンダラ上は不可視。
			const REVIEWER_BEGIN = '<!-- DIVISION_REVIEWER_BEGIN -->';
			const REVIEWER_END = '<!-- DIVISION_REVIEWER_END -->';

			appendText(`\n\n${REVIEWER_BEGIN}\n`);
			let reviewStartInFullText = fullText.length;

			const reviewResult = await callDivisionTaskExecute(
				endpointBase, projectId, 'review', reviewPrompt, controller.signal,
				(chunk) => appendText(chunk),
				divisionApiKey, sessionId,
				withStackContext(reviewContextHistory),
				workspaceFolderPath, routingOptions,
			);

			appendText(`\n\n${REVIEWER_END}\n`); // 前に空行がないと段落の一部として文字のまま表示される

			let reviewMdInfo: { mdFileName: string; mdFilePath: string } | null = null;
			if (reviewResult.error) {
				appendText(`\n⚠️ Reviewer エラー: ${reviewResult.error}\n`);
			} else if (reviewResult.output && workspaceFolderPath) {
				reviewMdInfo = buildMdFileInfo(workspaceFolderPath, 'review');
				if (reviewMdInfo) {
					saveFlowResultAsMd(workspaceFolderPath, 'review', '', reviewResult.output, sessionId || 'review');
				}
			}

			if (reviewMdInfo && reviewResult.output) {
				// 承認モードで再開後に確定メッセージを組み立て直せるよう、
				// レビュー内容も taskOutputs に残しておく。
				taskOutputs.push({ role: 'review', title: '', output: reviewResult.output, mdFileName: reviewMdInfo.mdFileName, mdFilePath: reviewMdInfo.mdFilePath });
				if (maybePauseForApproval('review', reviewResult.output, reviewMdInfo, totalSteps, true)) {
					return;
				}
			}

			// --- 目標との照合: Reviewer の判定をレビューのカードの中に出し、次に進むかを決める ---
			if (reviewResult.error || !reviewResult.output) {
				// 目標の有無に関係なく、何も出さずに終わると「完了」なのか失敗なのか分からない
				appendText(`\n⚠️ Reviewer から回答が得られなかったため、ここで止めます。${reviewResult.error ? '' : '「コスト調整」を使っている場合は、「回答の長さ」を長めにすると改善することがあります。'}\n\n`);
				break;
			}
			lastVerdict = parseDivisionVerdict(reviewResult.output, goal?.criteria ?? []);
			lastReviewOutput = reviewResult.output;

			// Reviewer が「ファイルを確認します」のように確認作業を始めて、判定を書かずに終わることがある。
			// それを未達として 1 ラウンド丸ごとやり直すのは無駄なので、判定だけをもう一度頼む (1 回まで)。
			if (!lastVerdict.readable && !controller.signal.aborted) {
				appendText(`\n> ↻ Reviewer の判定が読み取れなかったため、判定だけをもう一度依頼します。\n`);
				appendText(`\n\n${REVIEWER_BEGIN}\n`);
				const retryStart = fullText.length;
				const retry = await callDivisionTaskExecute(
					endpointBase, projectId, 'review',
					[
						reviewPrompt,
						``,
						`## 重要`,
						`前回の回答は、確認作業の文章だけで判定を含まないまま終わりました。確認は不要です (必要な内容はすべて上に添付済み)。`,
						`1 行目に「判定: 合格」か「判定: 不合格」、続けて理由を短く、最後に指定の JSON を必ず出力してください。`,
					].join('\n'),
					controller.signal,
					(chunk) => appendText(chunk),
					divisionApiKey, sessionId,
					withStackContext(reviewContextHistory),
					workspaceFolderPath, routingOptions,
				);
				appendText(`\n\n${REVIEWER_END}\n`);
				if (!retry.error && retry.output) {
					lastVerdict = parseDivisionVerdict(retry.output, goal?.criteria ?? []);
					lastReviewOutput = retry.output;
					reviewStartInFullText = retryStart;
				}
			}

			// 判定用の生 JSON は読みにくいので、照合表に置き換える
			{
				const reviewText = fullText.slice(reviewStartInFullText);
				const jsonBlock = [...reviewText.matchAll(/```json[\s\S]*?```/g)].pop();
				if (jsonBlock && jsonBlock.index !== undefined) {
					const at = reviewStartInFullText + jsonBlock.index;
					committedText = fullText = fullText.slice(0, at) + fullText.slice(at + jsonBlock[0].length);
					onText({ fullText, fullReasoning: '' });
				}
			}

			const hasNextRound = !lastVerdict.achieved && round < maxRounds && !controller.signal.aborted;
			const pauseForConfirm = hasNextRound && confirmEachRound && !!workspaceFolderPath;
			const checkLines = lastVerdict.checks.map((c, n) =>
				`${c.met === true ? '✅' : c.met === false ? '❌' : '➖'} ${n + 1}. ${c.criterion}${c.note ? ` — ${c.note}` : ''}`);
			appendText([
				``,
				`#### 🎯 目標との照合（ラウンド ${round}）`,
				``,
				...(goal ? [`**${goal.goal}**`, ``] : []),
				...(checkLines.length > 0 ? [checkLines.join('\n\n'), ``] : []),
				lastVerdict.achieved
					? `**🎯 目標を達成しました**（${round} ラウンド目）`
					: !hasNextRound
						? `**⚠️ 上限の ${maxRounds} ラウンドに達したため終了します。** 続けるには、もう一度指示を送ってください。`
						: pauseForConfirm
							? `**⏸ 未達です。** 次のラウンドに進むか選んでください（${round} / ${maxRounds} ラウンド完了）。`
							: `**🔁 未達のため、ラウンド ${round + 1} / ${maxRounds} に進みます。**`,
				``,
			].join('\n'));

			if (!hasNextRound) break;

			if (pauseForConfirm && workspaceFolderPath) {
				writeOrchestrationState(workspaceFolderPath, {
					approved: false,
					workspaceFolderPath,
					sessionId,
					currentInput: baseInput,
					tasks,
					taskOutputs,
					nextIndex: tasks.length,
					totalSteps,
					reviewerDone: false,
					goalLoop: {
						goal,
						lastVerdict,
						lastReviewOutput,
						round,
						maxRounds,
						producedFiles: [...producedFiles.entries()],
						lastCommandResults,
					},
				});
				const unmetMd = lastVerdict.unmet.length > 0
					? `満たせていない条件:\n${lastVerdict.unmet.map(u => `- ${u}`).join('\n')}`
					: '目標はまだ達成されていません。';
				onFinalMessage({
					fullText,
					fullReasoning: '',
					anthropicReasoning: null,
					flowReview: {
						flowRole: 'goal-loop',
						mdFileName: reviewMdInfo?.mdFileName ?? 'REVIEW.md',
						mdFilePath: reviewMdInfo?.mdFilePath ?? '',
						mdContent: [unmetMd, lastVerdict.next ? `\n\n**次にやること:** ${lastVerdict.next}` : ''].join(''),
						sessionId,
						completedTaskIndex: round - 1,
						totalTasks: maxRounds,
					},
				});
				flushCommandRunsAfterFinalMessage();
				return;
			}

		}

		if (sessionId) activeServerSessionIds.delete(sessionId);
		if (workspaceFolderPath) clearOrchestrationState(workspaceFolderPath);
		onFinalMessage({ fullText, fullReasoning: '', anthropicReasoning: null });
		flushCommandRunsAfterFinalMessage();
		return;

	} catch (error: any) {
		if (error?.name === 'AbortError') {
			onFinalMessage({ fullText: '', fullReasoning: '', anthropicReasoning: null })
			return
		}
		onError({ message: error?.message || 'Division API request failed', fullError: error instanceof Error ? error : null })
	}
};


type CallFnOfProvider = {
	[providerName in ProviderName]: {
		sendChat: (params: SendChatParams_Internal) => Promise<void>;
		sendFIM: ((params: SendFIMParams_Internal) => void) | null;
		list: ((params: ListParams_Internal<any>) => void) | null;
	}
}

export const sendLLMMessageToProviderImplementation = {
	divisionAPI: {
		sendChat: sendDivisionAPIChat,
		sendFIM: null,
		list: divisionAPIList,
	},
	anthropic: {
		sendChat: sendAnthropicChat,
		sendFIM: null,
		list: null,
	},
	openAI: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: null,
		list: null,
	},
	xAI: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: null,
		list: null,
	},
	gemini: {
		sendChat: (params) => sendGeminiChat(params),
		sendFIM: null,
		list: null,
	},
	mistral: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: (params) => sendMistralFIM(params),
		list: null,
	},
	ollama: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: sendOllamaFIM,
		list: ollamaList,
	},
	openAICompatible: {
		sendChat: (params) => _sendOpenAICompatibleChat(params), // using openai's SDK is not ideal (your implementation might not do tools, reasoning, FIM etc correctly), talk to us for a custom integration
		sendFIM: (params) => _sendOpenAICompatibleFIM(params),
		list: null,
	},
	openRouter: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: (params) => _sendOpenAICompatibleFIM(params),
		list: null,
	},
	vLLM: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: (params) => _sendOpenAICompatibleFIM(params),
		list: (params) => _openaiCompatibleList(params),
	},
	deepseek: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: null,
		list: null,
	},
	groq: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: null,
		list: null,
	},

	lmStudio: {
		// lmStudio has no suffix parameter in /completions, so sendFIM might not work
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: (params) => _sendOpenAICompatibleFIM(params),
		list: (params) => _openaiCompatibleList(params),
	},
	liteLLM: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: (params) => _sendOpenAICompatibleFIM(params),
		list: null,
	},
	googleVertex: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: null,
		list: null,
	},
	microsoftAzure: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: null,
		list: null,
	},
	awsBedrock: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: null,
		list: null,
	},
	perplexity: {
		sendChat: (params) => _sendOpenAICompatibleChat(params),
		sendFIM: null,
		list: null,
	},

} satisfies CallFnOfProvider




/*
FIM info (this may be useful in the future with vLLM, but in most cases the only way to use FIM is if the provider explicitly supports it):

qwen2.5-coder https://ollama.com/library/qwen2.5-coder/blobs/e94a8ecb9327
<|fim_prefix|>{{ .Prompt }}<|fim_suffix|>{{ .Suffix }}<|fim_middle|>

codestral https://ollama.com/library/codestral/blobs/51707752a87c
[SUFFIX]{{ .Suffix }}[PREFIX] {{ .Prompt }}

deepseek-coder-v2 https://ollama.com/library/deepseek-coder-v2/blobs/22091531faf0
<｜fim▁begin｜>{{ .Prompt }}<｜fim▁hole｜>{{ .Suffix }}<｜fim▁end｜>

starcoder2 https://ollama.com/library/starcoder2/blobs/3b190e68fefe
<file_sep>
<fim_prefix>
{{ .Prompt }}<fim_suffix>{{ .Suffix }}<fim_middle>
<|end_of_text|>

codegemma https://ollama.com/library/codegemma:2b/blobs/48d9a8140749
<|fim_prefix|>{{ .Prompt }}<|fim_suffix|>{{ .Suffix }}<|fim_middle|>

*/
