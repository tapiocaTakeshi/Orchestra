/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Glass Devtools, Inc. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// src/ は src2/ に複製され、compile は両方を読む。src/ に置くと宣言が重複してエラーになるので、ここに置く
// 画像は tsup の dataurl ローダーで JS に埋め込む (値は data: URL)
declare module '*.png' {
	const dataUrl: string;
	export default dataUrl;
}
