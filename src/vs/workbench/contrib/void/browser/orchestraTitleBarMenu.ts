/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

import { MenuId } from '../../../../platform/actions/common/actions.js';

// タイトルバーの「⋯」の中身。
// タイトルバーにボタンを並べすぎないよう、Division プロジェクト・カンバン・コードの画面の部品の開閉などはここにまとめる
// (登録は orchestraUiMode.ts、項目は orchestraUiMode.ts / voidSettingsPane.ts / kanbanPane.ts)。
export const OrchestraTitleBarMoreMenu = new MenuId('OrchestraTitleBarMore');
