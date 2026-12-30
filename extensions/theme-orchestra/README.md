# Orchestra Theme

Orchestra 公式カラーテーマです。Grok Build に合わせた、色味のないグレーを基調とする
`Orchestra Dark` / `Orchestra Light` と、透明な `Liquid Glass Dark` / `Liquid Glass Light` を含みます。

- **Orchestra Dark** — ほぼ黒の背景 (#141414 / #191919) に、白い主ボタン
- **Orchestra Light** — 明るいグレーの背景に、黒い主ボタン
- **Liquid Glass Dark / Light** — パネルが透けるガラス調。色は半透明で定義し、背景の光とぼかしは
  `src/vs/workbench/browser/media/liquidGlass.css` が描きます。macOS ではぼかしたデスクトップも透けます
  (`window.desktopTranslucency`。Windows 11 22H2 以降でもオンにできます)

赤はロゴとエラー・差分の削除だけに使います。

`コマンドパレット → 基本設定: 配色テーマ` から切り替えられます。
