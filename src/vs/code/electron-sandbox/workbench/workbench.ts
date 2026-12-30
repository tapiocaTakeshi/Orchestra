/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/* eslint-disable no-restricted-globals */

(async function () {

	// Add a perf entry right from the top
	performance.mark('code/didStartRenderer');

	type INativeWindowConfiguration = import('../../../platform/window/common/window.ts').INativeWindowConfiguration;
	type IBootstrapWindow = import('../../../platform/window/electron-sandbox/window.js').IBootstrapWindow;
	type IMainWindowSandboxGlobals = import('../../../base/parts/sandbox/electron-sandbox/globals.js').IMainWindowSandboxGlobals;
	type IDesktopMain = import('../../../workbench/electron-sandbox/desktop.main.js').IDesktopMain;

	const bootstrapWindow: IBootstrapWindow = (window as any).MonacoBootstrapWindow; 	// defined by bootstrap-window.ts
	const preloadGlobals: IMainWindowSandboxGlobals = (window as any).vscode; 			// defined by preload.ts

	//#region Boot Failure Diagnostics

	// Orchestra: the splash below is the only thing on screen until the workbench has
	// laid out, and nothing takes it down if the boot fails. bootstrap-window only
	// console.errors such a failure, so on a machine where startup breaks the window is
	// left spinning the logo forever with no hint of what happened. Remember the first
	// error here so the splash watchdog can put it on screen.
	let firstBootError: string | undefined = undefined;

	function rememberBootError(error: unknown): void {
		if (firstBootError !== undefined) {
			return; // keep the first error, anything after it is usually fallout
		}

		if (error instanceof Error) {
			firstBootError = error.stack || `${error.name}: ${error.message}`;
		} else if (typeof error === 'string' && error) {
			firstBootError = error;
		} else if (error) {
			try {
				firstBootError = JSON.stringify(error);
			} catch {
				firstBootError = String(error);
			}
		}
	}

	window.addEventListener('error', e => rememberBootError(e.error ?? e.message));
	window.addEventListener('unhandledrejection', e => rememberBootError(e.reason));

	//#endregion

	//#region Splash Screen Helpers

	const SPLASH_LOGO_ELEMENT_ID = 'monaco-workbench-splash-logo';

	// How long the workbench may take to reach its first layout before we treat the boot
	// as hung. Cold starts behind an on-access virus scanner are slow, so stay generous:
	// this is a last resort, not a progress indicator.
	const SPLASH_WATCHDOG_TIMEOUT_MS = 30000;

	// How long a rendered workbench may keep the splash on top of it before we assume
	// nothing is coming to remove it. Comfortably past a healthy first layout.
	const SPLASH_STALE_GRACE_MS = 5000;

	const SPLASH_WATCHDOG_POLL_MS = 500;

	// Colors picked for the splash, reused by the failure screen so it does not flash a
	// different theme at the user.
	let splashShellBackground: string | undefined = undefined;
	let splashShellForeground: string | undefined = undefined;

	// Same cleanup PartsSplash#_removePartsSplash does, for the case where the workbench
	// came up but nothing took the splash down.
	function removeSplash(): void {
		window.document.getElementById(SPLASH_LOGO_ELEMENT_ID)?.remove();
		window.document.getElementById('monaco-parts-splash')?.remove();
		window.document.head.getElementsByClassName('initialShellColors')[0]?.remove();
	}

	function showBootFailure(reason: 'timeout' | 'error'): void {
		const splashLogo = window.document.getElementById(SPLASH_LOGO_ELEMENT_ID);
		if (!splashLogo) {
			return; // splash is already gone, nothing to replace
		}

		performance.mark('code/didFailToBoot');

		// The restored parts (fake title bar, side bar, ...) would sit behind the message
		// and read as a half-loaded editor, so take them down first.
		window.document.getElementById('monaco-parts-splash')?.remove();

		const background = splashShellBackground || '#1e1e1e';
		const foreground = splashShellForeground || '#cccccc';

		// Drop the spinner/logo, then reuse its full-window container for the message.
		splashLogo.textContent = '';
		splashLogo.setAttribute('aria-label', 'Orchestra を起動できませんでした');
		splashLogo.style.flexDirection = 'column';
		splashLogo.style.gap = '12px';
		splashLogo.style.padding = '40px';
		splashLogo.style.boxSizing = 'border-box';
		splashLogo.style.backgroundColor = background;
		splashLogo.style.color = foreground;
		splashLogo.style.pointerEvents = 'auto';
		splashLogo.style.userSelect = 'text';
		splashLogo.style.fontFamily = `system-ui, "Segoe UI", "Yu Gothic UI", -apple-system, sans-serif`;
		splashLogo.style.fontSize = '13px';
		splashLogo.style.overflow = 'auto';

		const title = window.document.createElement('div');
		title.textContent = 'Orchestra を起動できませんでした / Orchestra failed to start';
		title.style.fontSize = '17px';
		title.style.fontWeight = '600';
		splashLogo.appendChild(title);

		const message = window.document.createElement('div');
		message.textContent = reason === 'timeout'
			? `起動処理が ${Math.round(SPLASH_WATCHDOG_TIMEOUT_MS / 1000)} 秒以内に終わりませんでした。下の内容を添えて報告してください。`
			: '起動処理でエラーが発生しました。下の内容を添えて報告してください。';
		message.style.opacity = '.8';
		message.style.textAlign = 'center';
		splashLogo.appendChild(message);

		// The perf marks say how far the boot got, which is the part that actually tells
		// a stalled startup apart from a crashed one (e.g. `willLoadWorkbenchMain`
		// without `didLoadWorkbenchMain` means the workbench bundle never imported).
		const marks = performance.getEntriesByType('mark')
			.filter(mark => mark.name.indexOf('code/') === 0)
			.map(mark => `${Math.round(mark.startTime)}ms ${mark.name}`)
			.join('\n');

		const details = [
			firstBootError || 'No error was reported before the boot stalled.',
			'',
			`platform: ${(preloadGlobals?.process?.platform) ?? 'unknown'}`,
			'boot progress:',
			marks || '(none)'
		].join('\n');

		const detailsElement = window.document.createElement('pre');
		detailsElement.textContent = details;
		detailsElement.style.margin = '0';
		detailsElement.style.padding = '12px';
		detailsElement.style.maxWidth = '760px';
		detailsElement.style.maxHeight = '40vh';
		detailsElement.style.width = '100%';
		detailsElement.style.overflow = 'auto';
		detailsElement.style.whiteSpace = 'pre-wrap';
		detailsElement.style.wordBreak = 'break-word';
		detailsElement.style.fontFamily = `"Cascadia Mono", Consolas, "Courier New", monospace`;
		detailsElement.style.fontSize = '12px';
		detailsElement.style.border = `1px solid ${foreground}33`;
		detailsElement.style.borderRadius = '4px';
		splashLogo.appendChild(detailsElement);

		const buttons = window.document.createElement('div');
		buttons.style.display = 'flex';
		buttons.style.gap = '8px';
		buttons.style.flexWrap = 'wrap';
		buttons.style.justifyContent = 'center';
		splashLogo.appendChild(buttons);

		const addButton = (label: string, run: () => void) => {
			const button = window.document.createElement('button');
			button.textContent = label;
			button.style.font = 'inherit';
			button.style.padding = '6px 14px';
			button.style.color = foreground;
			button.style.backgroundColor = 'transparent';
			button.style.border = `1px solid ${foreground}66`;
			button.style.borderRadius = '4px';
			button.style.cursor = 'pointer';
			button.onclick = run;
			buttons.appendChild(button);
		};

		addButton('再読み込み / Reload', () => preloadGlobals?.ipcRenderer?.send('vscode:reloadWindow'));
		addButton('開発者ツール / Developer Tools', () => preloadGlobals?.ipcRenderer?.send('vscode:openDevTools'));
		addButton('詳細をコピー / Copy details', () => {
			// The window is half-dead at this point, so failing to copy must not throw.
			try {
				navigator.clipboard?.writeText(details).catch(e => console.error(e));
			} catch (e) {
				console.error(e);
			}
		});
	}

	// Orchestra: last line of defense against a window that sits on the loading animation
	// forever. Two things can go wrong, and neither used to leave any way out:
	//  - the workbench came up but nobody took the splash down (PartsSplash is what
	//    normally does it, and it is created through the contribution registry, which
	//    swallows the error when a contribution fails to instantiate). The restored
	//    parts splash covers the real UI, so this looks exactly like a hung startup.
	//  - the boot never finished at all, in which case we owe the user the error.
	function armSplashWatchdog(): void {
		const startedAt = Date.now();

		const handle = setInterval(() => {
			if (!window.document.getElementById(SPLASH_LOGO_ELEMENT_ID)) {
				clearInterval(handle);

				return; // PartsSplash already cleaned up, boot went fine
			}

			const elapsed = Date.now() - startedAt;

			// The workbench is on screen, so the splash is merely stale. Anything past
			// the grace period is well beyond a healthy first layout, so drop it.
			if (elapsed >= SPLASH_STALE_GRACE_MS && window.document.querySelector('.monaco-workbench')) {
				clearInterval(handle);
				removeSplash();

				return;
			}

			if (elapsed >= SPLASH_WATCHDOG_TIMEOUT_MS) {
				clearInterval(handle);
				showBootFailure('timeout');
			}
		}, SPLASH_WATCHDOG_POLL_MS);

		window.addEventListener('beforeunload', () => clearInterval(handle));
	}

	// Orchestra: particles swirl in, gather into the logo, and loosen again for as long as
	// the workbench takes to boot - the same motion as the welcome screen and the loading
	// indicator (`WelcomeAnimation.tsx` / `AiLoading.tsx` in the void React tree).
	// Everything animates `transform` and `opacity` only, so the compositor keeps it moving
	// while the main thread is busy evaluating the workbench bundle.
	const SPLASH_LOGO_SIZE = 132;
	const SPLASH_CYCLE_MS = 3600;
	const SPLASH_ACCENT = '#dd1428';
	// Where each particle sits once gathered: angle (degrees) and radius (% of the logo
	// size), two numbers per particle, sampled from the painted part of the logo.
	const SPLASH_PARTICLES = [0,33,138,40,275,41,53,42,190,46,328,34,105,33,243,38,20,46,158,38,295,42,73,31,210,42,348,40,125,43,263,29,40,45,178,35,315,38,93,44,230,47,8,44,145,37,283,46,60,38,198,31,335,33,113,38,250,42,28,35,165,39,303,36,80,36,218,41,355,41,133,43,270,47,48,43,185,32,323,47,100,41,238,33,15,46,153,41,290,34,68,47,205,46,343,37,120,31,258,34,35,45,173,47,310,42,88,44,225,35,3,47,140,39,278,41,55,32,193,37,330,35,108,36,245,38,23,39,160,41,298,40,76,42,213,39,351,37,128,33,266,35,43,39,181,40,318,37,96,41,233,42,11,42,148,42,286,38,63,43,201,36,338,44,116,44,253,28,31,43,168,34,306,38,83,41,221,35,358,36,136,35,273,36,51,41,188,35,326,36,103,45,241,41,18,35,156,33,293,46,71,38,208,43,346,35,123,35,261,46,38,47,176,32,313,35,91,42,228,47,6,38,143,33,281,40,58,32,196,46,333,46,111,32,248,34,26,46,163,46,301,36,78,31,216,34,353,45,131,34,268,36,46,47,183,38,321,33,98,44,236,46,14,43,151,39,289,34,66,36,204,33,341,41,119,34,256,46,34,48,171,48,309,41,86,44,224,32,1,35,139,43,276,41,54,34,191,47,329,38,106,45,244,36,21,32,159,40,296,46,74,45,211,42,349,34,126,34,264,40,41,45,179,31,316,47,94,39,231,35,9,35,146,36,284,42,61,41,199,36,336,35,114,31,251,40,29,44,166,36,304,36,81,41,219,36,356,46,134,42,271,37,49,39,186,43,324,37,101,43,239,38,16,33,154,40,291,43,69,37,206,37,344,36,121,45,259,34,37,46,174,48,312,45,89,43,227,40,4,41];
	const SPLASH_LOGO_SRC = 'data:image/png;base64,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';

	function splashParticle(index: number): HTMLElement {
		const angle = SPLASH_PARTICLES[index * 2];
		const radius = (SPLASH_PARTICLES[index * 2 + 1] / 100) * SPLASH_LOGO_SIZE;
		// Low-discrepancy pseudo random numbers: evenly spread and the same on every start.
		const spread = (index * 0.7549) % 1, stagger = (index * 0.5698) % 1;
		const farRadius = SPLASH_LOGO_SIZE * (0.75 + 0.95 * spread);
		const size = 2.4 + 2 * stagger;

		const at = (rotation: number, distance: number) => `rotate(${Math.round(rotation)}deg) translateX(${distance.toFixed(1)}px)`;
		const particle = document.createElement('i');
		particle.style.width = particle.style.height = `${size.toFixed(1)}px`;
		particle.style.margin = `${(-size / 2).toFixed(1)}px`;

		// The way in and the way out add up to a full turn, so the loop has no seam.
		particle.animate([
			{ offset: 0, transform: at(angle - 200, farRadius), opacity: 0.25, easing: 'cubic-bezier(0.5, 0, 0.2, 1)' },
			{ offset: 0.34 + 0.08 * stagger, transform: at(angle, radius), opacity: 1 },
			{ offset: 0.6 + 0.06 * stagger, transform: at(angle, radius), opacity: 1, easing: 'cubic-bezier(0.7, 0, 0.6, 1)' },
			{ offset: 1, transform: at(angle + 160, farRadius), opacity: 0.25 }
		], { duration: SPLASH_CYCLE_MS, iterations: Infinity });
		return particle;
	}

	function showSplash(configuration: INativeWindowConfiguration) {
		performance.mark('code/willShowPartsSplash');

		let data = configuration.partsSplash;
		if (data) {
			if (configuration.autoDetectHighContrast && configuration.colorScheme.highContrast) {
				if ((configuration.colorScheme.dark && data.baseTheme !== 'hc-black') || (!configuration.colorScheme.dark && data.baseTheme !== 'hc-light')) {
					data = undefined; // high contrast mode has been turned by the OS -> ignore stored colors and layouts
				}
			} else if (configuration.autoDetectColorScheme) {
				if ((configuration.colorScheme.dark && data.baseTheme !== 'vs-dark') || (!configuration.colorScheme.dark && data.baseTheme !== 'vs')) {
					data = undefined; // OS color scheme is tracked and has changed
				}
			}
		}

		// developing an extension -> ignore stored layouts
		if (data && configuration.extensionDevelopmentPath) {
			data.layoutInfo = undefined;
		}

		// minimal color configuration (works with or without persisted data)
		let baseTheme;
		let shellBackground;
		let shellForeground;
		if (data) {
			baseTheme = data.baseTheme;
			// a translucent editor background would let the restored parts show through the splash
			shellBackground = data.translucent ? data.colorInfo.background : data.colorInfo.editorBackground;
			shellForeground = data.colorInfo.foreground;
		} else if (configuration.autoDetectHighContrast && configuration.colorScheme.highContrast) {
			if (configuration.colorScheme.dark) {
				baseTheme = 'hc-black';
				shellBackground = '#000000';
				shellForeground = '#FFFFFF';
			} else {
				baseTheme = 'hc-light';
				shellBackground = '#FFFFFF';
				shellForeground = '#000000';
			}
		} else if (configuration.autoDetectColorScheme) {
			if (configuration.colorScheme.dark) {
				baseTheme = 'vs-dark';
				shellBackground = '#1E1E1E';
				shellForeground = '#CCCCCC';
			} else {
				baseTheme = 'vs';
				shellBackground = '#FFFFFF';
				shellForeground = '#000000';
			}
		}

		splashShellBackground = shellBackground;
		splashShellForeground = shellForeground;

		const style = document.createElement('style');
		style.className = 'initialShellColors';
		window.document.head.appendChild(style);
		style.textContent = `
			body { background-color: ${shellBackground}; color: ${shellForeground}; margin: 0; padding: 0; }
			#monaco-workbench-splash-logo { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; flex-direction: column; gap: 36px; background-color: ${shellBackground}; pointer-events: none; overflow: hidden; }
			#monaco-workbench-splash-logo .boot-mark { position: relative; width: ${SPLASH_LOGO_SIZE}px; height: ${SPLASH_LOGO_SIZE}px; flex-shrink: 0; animation: monaco-workbench-splash-fade-in 500ms ease-out both; }
			#monaco-workbench-splash-logo .boot-mark i { position: absolute; left: 50%; top: 50%; border-radius: 50%; background: ${SPLASH_ACCENT}; will-change: transform, opacity; }
			#monaco-workbench-splash-logo .boot-mark img { position: absolute; inset: 0; width: 100%; height: 100%; animation: monaco-workbench-splash-logo-form ${SPLASH_CYCLE_MS}ms linear infinite; }
			#monaco-workbench-splash-logo .boot-wordmark { font: 400 20px "Segoe UI Variable Display", "Segoe UI", "Helvetica Neue", system-ui, sans-serif; white-space: nowrap; color: ${shellForeground}; }
			#monaco-workbench-splash-logo .boot-wordmark span { display: inline-block; animation: monaco-workbench-splash-rise 700ms cubic-bezier(0.2, 0.7, 0.2, 1) both; }
			@keyframes monaco-workbench-splash-fade-in { from { opacity: 0; } }
			@keyframes monaco-workbench-splash-logo-form { 0%, 40% { opacity: 0; } 46%, 58% { opacity: 1; } 64%, 100% { opacity: 0; } }
			@keyframes monaco-workbench-splash-rise { from { opacity: 0; transform: translateY(12px); } }
			@media (prefers-reduced-motion: reduce) {
				#monaco-workbench-splash-logo, #monaco-workbench-splash-logo * { animation: none !important; }
			}
		`;

		// Built through the DOM rather than innerHTML on purpose: workbench.html sets
		// `require-trusted-types-for 'script'`, so assigning markup here throws and the
		// window comes up with no splash at all. Removed on first layout (see PartsSplash).
		const splashLogo = document.createElement('div');
		splashLogo.id = 'monaco-workbench-splash-logo';
		splashLogo.setAttribute('role', 'status');
		splashLogo.setAttribute('aria-label', 'Orchestra を起動しています');

		const mark = document.createElement('div');
		mark.className = 'boot-mark';
		mark.setAttribute('aria-hidden', 'true');
		// With reduced motion only the finished logo is shown.
		if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
			for (let i = 0; i < SPLASH_PARTICLES.length / 2; i++) {
				mark.appendChild(splashParticle(i));
			}
		}
		const logo = document.createElement('img');
		logo.src = SPLASH_LOGO_SRC;
		logo.alt = '';
		mark.appendChild(logo);
		splashLogo.appendChild(mark);

		const wordmark = document.createElement('div');
		wordmark.className = 'boot-wordmark';
		wordmark.setAttribute('aria-hidden', 'true');
		[...'Orchestra'].forEach((letter, i) => {
			const span = document.createElement('span');
			span.textContent = letter;
			span.style.animationDelay = `${700 + i * 40}ms`;
			wordmark.appendChild(span);
		});
		splashLogo.appendChild(wordmark);
		window.document.body.appendChild(splashLogo);

		// set zoom level as soon as possible
		if (typeof data?.zoomLevel === 'number' && typeof preloadGlobals?.webFrame?.setZoomLevel === 'function') {
			preloadGlobals.webFrame.setZoomLevel(data.zoomLevel);
		}

		// restore parts if possible (we might not always store layout info)
		if (data?.layoutInfo) {
			const { layoutInfo, colorInfo } = data;

			const splash = document.createElement('div');
			splash.id = 'monaco-parts-splash';
			splash.className = baseTheme ?? 'vs-dark';

			if (layoutInfo.windowBorder && colorInfo.windowBorder) {
				const borderElement = document.createElement('div');
				borderElement.style.position = 'absolute';
				borderElement.style.width = 'calc(100vw - 2px)';
				borderElement.style.height = 'calc(100vh - 2px)';
				borderElement.style.zIndex = '1'; // allow border above other elements
				borderElement.style.border = `1px solid var(--window-border-color)`;
				borderElement.style.setProperty('--window-border-color', colorInfo.windowBorder);

				if (layoutInfo.windowBorderRadius) {
					borderElement.style.borderRadius = layoutInfo.windowBorderRadius;
				}

				splash.appendChild(borderElement);
			}

			// ensure there is enough space
			layoutInfo.auxiliarySideBarWidth = Math.min(layoutInfo.auxiliarySideBarWidth, window.innerWidth - (layoutInfo.activityBarWidth + layoutInfo.editorPartMinWidth + layoutInfo.sideBarWidth));
			layoutInfo.sideBarWidth = Math.min(layoutInfo.sideBarWidth, window.innerWidth - (layoutInfo.activityBarWidth + layoutInfo.editorPartMinWidth + layoutInfo.auxiliarySideBarWidth));

			// part: title
			if (layoutInfo.titleBarHeight > 0) {
				const titleDiv = document.createElement('div');
				titleDiv.style.position = 'absolute';
				titleDiv.style.width = '100%';
				titleDiv.style.height = `${layoutInfo.titleBarHeight}px`;
				titleDiv.style.left = '0';
				titleDiv.style.top = '0';
				titleDiv.style.backgroundColor = `${colorInfo.titleBarBackground}`;
				(titleDiv.style as any)['-webkit-app-region'] = 'drag';
				splash.appendChild(titleDiv);

				if (colorInfo.titleBarBorder) {
					const titleBorder = document.createElement('div');
					titleBorder.style.position = 'absolute';
					titleBorder.style.width = '100%';
					titleBorder.style.height = '1px';
					titleBorder.style.left = '0';
					titleBorder.style.bottom = '0';
					titleBorder.style.borderBottom = `1px solid ${colorInfo.titleBarBorder}`;
					titleDiv.appendChild(titleBorder);
				}
			}

			// part: activity bar
			if (layoutInfo.activityBarWidth > 0) {
				const activityDiv = document.createElement('div');
				activityDiv.style.position = 'absolute';
				activityDiv.style.width = `${layoutInfo.activityBarWidth}px`;
				activityDiv.style.height = `calc(100% - ${layoutInfo.titleBarHeight + layoutInfo.statusBarHeight}px)`;
				activityDiv.style.top = `${layoutInfo.titleBarHeight}px`;
				if (layoutInfo.sideBarSide === 'left') {
					activityDiv.style.left = '0';
				} else {
					activityDiv.style.right = '0';
				}
				activityDiv.style.backgroundColor = `${colorInfo.activityBarBackground}`;
				splash.appendChild(activityDiv);

				if (colorInfo.activityBarBorder) {
					const activityBorderDiv = document.createElement('div');
					activityBorderDiv.style.position = 'absolute';
					activityBorderDiv.style.width = '1px';
					activityBorderDiv.style.height = '100%';
					activityBorderDiv.style.top = '0';
					if (layoutInfo.sideBarSide === 'left') {
						activityBorderDiv.style.right = '0';
						activityBorderDiv.style.borderRight = `1px solid ${colorInfo.activityBarBorder}`;
					} else {
						activityBorderDiv.style.left = '0';
						activityBorderDiv.style.borderLeft = `1px solid ${colorInfo.activityBarBorder}`;
					}
					activityDiv.appendChild(activityBorderDiv);
				}
			}

			// part: side bar (only when opening workspace/folder)
			if (configuration.workspace && layoutInfo.sideBarWidth > 0) {
				const sideDiv = document.createElement('div');
				sideDiv.style.position = 'absolute';
				sideDiv.style.width = `${layoutInfo.sideBarWidth}px`;
				sideDiv.style.height = `calc(100% - ${layoutInfo.titleBarHeight + layoutInfo.statusBarHeight}px)`;
				sideDiv.style.top = `${layoutInfo.titleBarHeight}px`;
				if (layoutInfo.sideBarSide === 'left') {
					sideDiv.style.left = `${layoutInfo.activityBarWidth}px`;
				} else {
					sideDiv.style.right = `${layoutInfo.activityBarWidth}px`;
				}
				sideDiv.style.backgroundColor = `${colorInfo.sideBarBackground}`;
				splash.appendChild(sideDiv);

				if (colorInfo.sideBarBorder) {
					const sideBorderDiv = document.createElement('div');
					sideBorderDiv.style.position = 'absolute';
					sideBorderDiv.style.width = '1px';
					sideBorderDiv.style.height = '100%';
					sideBorderDiv.style.top = '0';
					sideBorderDiv.style.right = '0';
					if (layoutInfo.sideBarSide === 'left') {
						sideBorderDiv.style.borderRight = `1px solid ${colorInfo.sideBarBorder}`;
					} else {
						sideBorderDiv.style.left = '0';
						sideBorderDiv.style.borderLeft = `1px solid ${colorInfo.sideBarBorder}`;
					}
					sideDiv.appendChild(sideBorderDiv);
				}
			}

			// part: auxiliary sidebar
			if (layoutInfo.auxiliarySideBarWidth > 0) {
				const auxSideDiv = document.createElement('div');
				auxSideDiv.style.position = 'absolute';
				auxSideDiv.style.width = `${layoutInfo.auxiliarySideBarWidth}px`;
				auxSideDiv.style.height = `calc(100% - ${layoutInfo.titleBarHeight + layoutInfo.statusBarHeight}px)`;
				auxSideDiv.style.top = `${layoutInfo.titleBarHeight}px`;
				if (layoutInfo.sideBarSide === 'left') {
					auxSideDiv.style.right = '0';
				} else {
					auxSideDiv.style.left = '0';
				}
				auxSideDiv.style.backgroundColor = `${colorInfo.sideBarBackground}`;
				splash.appendChild(auxSideDiv);

				if (colorInfo.sideBarBorder) {
					const auxSideBorderDiv = document.createElement('div');
					auxSideBorderDiv.style.position = 'absolute';
					auxSideBorderDiv.style.width = '1px';
					auxSideBorderDiv.style.height = '100%';
					auxSideBorderDiv.style.top = '0';
					if (layoutInfo.sideBarSide === 'left') {
						auxSideBorderDiv.style.left = '0';
						auxSideBorderDiv.style.borderLeft = `1px solid ${colorInfo.sideBarBorder}`;
					} else {
						auxSideBorderDiv.style.right = '0';
						auxSideBorderDiv.style.borderRight = `1px solid ${colorInfo.sideBarBorder}`;
					}
					auxSideDiv.appendChild(auxSideBorderDiv);
				}
			}

			// part: statusbar
			if (layoutInfo.statusBarHeight > 0) {
				const statusDiv = document.createElement('div');
				statusDiv.style.position = 'absolute';
				statusDiv.style.width = '100%';
				statusDiv.style.height = `${layoutInfo.statusBarHeight}px`;
				statusDiv.style.bottom = '0';
				statusDiv.style.left = '0';
				if (configuration.workspace && colorInfo.statusBarBackground) {
					statusDiv.style.backgroundColor = colorInfo.statusBarBackground;
				} else if (!configuration.workspace && colorInfo.statusBarNoFolderBackground) {
					statusDiv.style.backgroundColor = colorInfo.statusBarNoFolderBackground;
				}
				splash.appendChild(statusDiv);

				if (colorInfo.statusBarBorder) {
					const statusBorderDiv = document.createElement('div');
					statusBorderDiv.style.position = 'absolute';
					statusBorderDiv.style.width = '100%';
					statusBorderDiv.style.height = '1px';
					statusBorderDiv.style.top = '0';
					statusBorderDiv.style.borderTop = `1px solid ${colorInfo.statusBarBorder}`;
					statusDiv.appendChild(statusBorderDiv);
				}
			}

			window.document.body.appendChild(splash);
		}

		armSplashWatchdog();

		performance.mark('code/didShowPartsSplash');
	}

	//#endregion

	const { result, configuration } = await bootstrapWindow.load<IDesktopMain, INativeWindowConfiguration>('vs/workbench/workbench.desktop.main',
		{
			configureDeveloperSettings: function (windowConfig) {
				return {
					// disable automated devtools opening on error when running extension tests
					// as this can lead to nondeterministic test execution (devtools steals focus)
					forceDisableShowDevtoolsOnError: typeof windowConfig.extensionTestsPath === 'string' || windowConfig['enable-smoke-test-driver'] === true,
					// enable devtools keybindings in extension development window
					forceEnableDeveloperKeybindings: Array.isArray(windowConfig.extensionDevelopmentPath) && windowConfig.extensionDevelopmentPath.length > 0,
					removeDeveloperKeybindingsAfterLoad: true
				};
			},
			beforeImport: function (windowConfig) {

				// Show our splash as early as possible
				showSplash(windowConfig);

				// Code windows have a `vscodeWindowId` property to identify them
				Object.defineProperty(window, 'vscodeWindowId', {
					get: () => windowConfig.windowId
				});

				// It looks like browsers only lazily enable
				// the <canvas> element when needed. Since we
				// leverage canvas elements in our code in many
				// locations, we try to help the browser to
				// initialize canvas when it is idle, right
				// before we wait for the scripts to be loaded.
				window.requestIdleCallback(() => {
					const canvas = document.createElement('canvas');
					const context = canvas.getContext('2d');
					context?.clearRect(0, 0, canvas.width, canvas.height);
					canvas.remove();
				}, { timeout: 50 });

				// Track import() perf
				performance.mark('code/willLoadWorkbenchMain');
			}
		}
	).catch(error => {
		// Orchestra: the workbench bundle itself failed to load. Without this the window
		// keeps spinning the splash and the reason only ever reaches a console that
		// nobody has open.
		rememberBootError(error);
		showBootFailure('error');

		throw error;
	});

	// Mark start of workbench
	performance.mark('code/didLoadWorkbenchMain');

	// Load workbench
	//
	// Orchestra: a rejection here means the workbench never renders, which would otherwise
	// leave the splash animation running forever. Report it on the splash right away
	// instead of waiting the watchdog out.
	result.main(configuration).catch(error => {
		rememberBootError(error);
		showBootFailure('error');
	});
}());
