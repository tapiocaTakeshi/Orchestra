/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/


// register inline diffs
import './editCodeService.js'

// register command bar (accept/reject の overlay widget と singleton)。
// decorator は voidCommandBarServiceInterface.js に切り出してあり、実装を import
// するのはここだけなので、この副作用 import が無いと registerSingleton が走らない。
import './voidCommandBarService.js'

// register エージェントの画面の状態 (手前の実行環境・前面かどうか)
import './agentWorkspaceService.js'

// register chat actions (keybinds) (Ctrl+L)。チャットはエージェントの画面 (cloudAgentsPane.js) の中にある
import './sidebarActions.js'

// register quick edit (Ctrl+K)
import './quickEditActions.js'

// register editor diagnostic Quick Fix「Fix with Agent」 (送信先はローカルのエージェント)
import './voidFixWithAgent.js'


// register Autocomplete
import './autocompleteService.js'

// register Context services
// import './contextGatheringService.js'
// import './contextUserChangesService.js'

// settings pane
import './voidSettingsPane.js'

// role output pane (main panel for each agent role's markdown output)
import './roleOutputPane.js'

// built-in browser pane (localhost preview / docs, Ctrl+Alt+B)
import './browserPane.js'

// register css
import './media/void.css'

// update (frontend part, also see platform/)
import './voidUpdateActions.js'

import './convertToLLMMessageWorkbenchContrib.js'

// tools
import './toolsService.js'
import './terminalToolService.js'

// register Thread History
import './chatThreadService.js'

// ping
import './metricsPollService.js'

// helper services
import './helperServices/consistentItemService.js'

// register selection helper
import './voidSelectionHelperWidget.js'

// register tooltip service
import './tooltipService.js'

// register onboarding service
import './voidOnboardingService.js'

// register misc service
import './miscWokrbenchContrib.js'

// register Orchestra の画面まわり (実行環境の切り替え・コードの画面との行き来・見た目の既定値・タイトルバー)
import './orchestraUiMode.js'

// register file service (for explorer context menu)
import './fileService.js'

// register division project service (.division/projects.json)
import './divisionProjectService.js'

// register division editor actions (Supabase sync button on projects.json)
import './divisionEditorActions.js'

// register source control management
import './voidSCMService.js'

// register built-in Kanban board (.orchestra/kanban.json, Ctrl+Alt+K)
import './kanbanService.js'
import './kanbanPane.js'
import './kanbanActions.js'

// .division/workflow.json opens as a diagram (the Division Project workflow)
import './workflowFilePane.js'

// register クラウドエージェント (Division のサンドボックスでエージェントを並列に動かす, Ctrl+Alt+A) と、
// エージェントの画面そのもの (クラウドとローカルで共通。cloudAgentsPane.js)
import './cloudAgentService.js'
import './cloudAgentsPane.js'
// 画面にいつもいるオーケストラボット (キャラクター / 右側のパネル)
import './orchestraBotWidget.js'
import './cloudDocumentAiEdit.js'

// register Division の Web サイトでログインするためのリダイレクト (orchestra://division-auth) 受け口
import './divisionBrowserLoginService.js'

// register Orchestra Design (.division/design/*.html の編集モード) に Designer ロールの接続情報を渡すコマンド
import './designModeBridge.js'

// ---------- common (unclear if these actually need to be imported, because they're already imported wherever they're used) ----------

// llmMessage
import '../common/sendLLMMessageService.js'

// voidSettings
import '../common/voidSettingsService.js'

// skills
import '../common/skillService.js'

// obsidian
import '../common/obsidianService.js'

// refreshModel
import '../common/refreshModelService.js'

// metrics
import '../common/metricsService.js'

// updates
import '../common/voidUpdateService.js'

// model service
import '../common/voidModelService.js'
