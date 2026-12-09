/*--------------------------------------------------------------------------------------
 *  Agent workspace mount function
 *--------------------------------------------------------------------------------------*/

// エージェントの画面 (クラウドとローカルを 1 つの画面で扱う) をマウントする。cloudAgentsPane.ts の AgentWorkspaceHost が 1 回だけ呼ぶ。
// 名前が mountCloudAgents / CloudAgentsPanel のままなのは、ビルドの出力先 (react/out/cloud-agents-tsx) と読み込む側を変えないため。

import { mountFnGenerator } from '../util/mountFnGenerator.js'
import { CloudAgentsPanel } from './CloudAgentsPanel.js'

export const mountCloudAgents = mountFnGenerator(CloudAgentsPanel)
