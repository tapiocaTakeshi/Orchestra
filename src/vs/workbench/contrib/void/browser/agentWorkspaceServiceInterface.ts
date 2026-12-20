/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// IAgentWorkspaceService の decorator と型。実装は agentWorkspaceService.ts。
//
// React の services.ts と chatThreadService.ts の両方から import されるので、
// chatThreadServiceInterface.ts / cloudAgentServiceInterface.ts と同じく decorator を実装から分けてある。
// このファイルは createDecorator 以外に実行時依存を持たない (型は import type だけ)。

import type { Event } from '../../../../base/common/event.js';
import type { URI } from '../../../../base/common/uri.js';
import type { IResourceEditorInput } from '../../../../platform/editor/common/editor.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import type { AgentEnv } from './orchestraUiModeTypes.js';
import type { VoidSettingsTab } from './voidSettingsTabRequest.js';

export type AgentWorkspaceState = {
	/** 手前に出ている実行環境。新しいスレッドはここで動き、中央にはこの環境の会話が出る */
	env: AgentEnv;
	/** エージェントの画面が前面か (false = コードの画面が前面で、エージェントの画面は隠れている) */
	agentViewVisible: boolean;
	/** 「入力欄にフォーカスして」の通し番号。増えたら、React 側が今の実行環境の入力欄にフォーカスする */
	focusRequest: number;
	/** エージェントの画面の上に Orchestra の設定画面を出しているか (エディタには開かない) */
	settingsVisible: boolean;
	/** 設定画面を 1 つの機能のページとして出しているときの、その機能 (null = ふつうの設定画面) */
	settingsPage: VoidSettingsTab | null;
};

export type AgentWorkspaceRevealOptions = {
	/** 指定すると、この実行環境に切り替えてから前面に出す */
	env?: AgentEnv;
	/** 入力欄にフォーカスするか (既定: する) */
	focus?: boolean;
};

/**
 * エージェントの画面 (cloudAgentsPane.ts の全画面オーバーレイ) の状態。
 *
 * 画面は 1 つで、クラウドとローカルは「実行環境」の違いにすぎない。切り替えてもレイアウトは変わらず、
 * 中央の会話が入れ替わるだけなので、状態はここ (メモリ + ストレージ) に持ち、設定ファイルには書かない。
 */
export interface IAgentWorkspaceService {
	readonly _serviceBrand: undefined;

	readonly state: AgentWorkspaceState;
	readonly onDidChangeState: Event<void>;

	/** 実行環境を切り替える (画面の前後は変えない) */
	setEnv(env: AgentEnv): void;

	/**
	 * ユーザーが実行環境のスイッチを切り替えた (タイトルバー・入力欄のスイッチ・ショートカット)。
	 * エージェントの画面を前面に出し、入力欄にフォーカスする。reveal({ env }) との違いは、実行環境が変わる直前に
	 * onWillSwitchEnv を知らせること: 「新しいスレッド」の画面で切り替えたときは、切り替え先も「新しいスレッド」の画面にして
	 * 書きかけの文を持っていく (エージェントの画面がそれを受けて用意する)。特定のスレッドを見せたいときは reveal を使う。
	 */
	switchEnv(env: AgentEnv): void;

	/** switchEnv で実行環境が変わる直前 (状態はまだ切り替え前) */
	readonly onWillSwitchEnv: Event<{ from: AgentEnv; to: AgentEnv }>;
	/** エージェントの画面を前面に出す (設定画面が出ていれば閉じて会話に戻る)。コマンドや通知から「この会話を見せたい」ときはこれを使う */
	reveal(options?: AgentWorkspaceRevealOptions): void;
	/** コードの画面 (エディタ・ファイル一覧・ターミナル) を前面に出す */
	showCodeView(): void;

	/**
	 * Orchestra の設定画面を、エージェントの画面 (既定の画面) の中に出す。コードの画面には切り替えない。
	 * tab を渡すとそのタブで開く (表示中ならその場で切り替わる)。
	 * single を付けると、設定のタブの一覧を出さず、その機能のページだけを出す (サイドバーの「機能」から開くとき)
	 */
	showSettings(tab?: VoidSettingsTab, options?: { single?: boolean }): void;
	/** 設定画面を閉じて、エージェントの画面 (会話) に戻る */
	hideSettings(): void;

	/**
	 * エージェントの画面を前面に出したまま、エディタでファイルを開く。
	 * エージェントが編集したファイルを裏で開いておく (差分の色はエディタにしか乗らない) ときに使う。
	 * ふつうにエディタを開くと、ユーザーが開いたものとみなしてコードの画面に切り替わる。
	 */
	openEditorInBackground(input: IResourceEditorInput): Promise<void>;
	/** そのファイルを openEditorInBackground が開いている最中か (オーバーレイが「コードの画面に切り替えない」判断に使う) */
	isBackgroundOpen(resource: URI | undefined): boolean;
}

export const IAgentWorkspaceService = createDecorator<IAgentWorkspaceService>('orchestraAgentWorkspaceService');
