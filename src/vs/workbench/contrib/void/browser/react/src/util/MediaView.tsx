/*--------------------------------------------------------------------------------------
 *  Copyright 2025 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// エージェントが出したスクリーンショット・録画を会話の中に表示する。
// クラウド (tool イベントの data.media) とローカル (browser_use の録画) の両方で使う。
// 中身は bytes で受け取り、blob: URL にして <img> / <video> で出す (CSP の media-src に blob: が要る)。

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Play } from 'lucide-react';
import { VSBuffer } from '../../../../../../../base/common/buffer.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { useAccessor } from './services.js';
import { useTranslation } from './i18n.js';

export type MediaInfo = {
	kind: 'image' | 'video';
	name: string;
	mime: string;
	/** バイト数。大きい動画は押されるまで読み込まない */
	size?: number;
	width?: number;
	height?: number;
	caption?: string;
};
export type MediaLoadResult = { bytes: Uint8Array } | { error: string };

/** これより大きい動画は、押されてから読み込む */
const AUTO_LOAD_VIDEO_BYTES = 5 * 1024 * 1024;
const MAX_HEIGHT = 420;

export const MediaView = ({ media, load }: { media: MediaInfo; load: () => Promise<MediaLoadResult> }) => {
	const accessor = useAccessor();
	const { t } = useTranslation();
	const auto = media.kind === 'image' || (media.size ?? 0) <= AUTO_LOAD_VIDEO_BYTES;
	const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>(auto ? 'loading' : 'idle');
	const [url, setUrl] = useState<string | null>(null);
	const [error, setError] = useState('');
	const [large, setLarge] = useState(false);
	const bytesRef = useRef<Uint8Array | null>(null);
	const mounted = useRef(true);
	const loadRef = useRef(load);
	loadRef.current = load;

	const start = useCallback(async () => {
		setState('loading');
		const result = await loadRef.current().catch((e): MediaLoadResult => ({ error: e instanceof Error ? e.message : String(e) }));
		if (!mounted.current) return;
		if ('error' in result) {
			setError(result.error);
			setState('error');
			return;
		}
		bytesRef.current = result.bytes;
		setUrl(URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: media.mime })));
		setState('ready');
	}, [media.mime]);

	useEffect(() => {
		mounted.current = true;
		if (auto) void start();
		return () => { mounted.current = false; };
	}, [auto, start]);
	useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

	const save = async () => {
		const bytes = bytesRef.current;
		if (!bytes) return;
		try {
			const dialogs = accessor.get('IFileDialogService');
			const target = await dialogs.showSaveDialog({ defaultUri: URI.joinPath(await dialogs.defaultFilePath(), media.name) });
			if (target) await accessor.get('IFileService').writeFile(target, VSBuffer.wrap(bytes));
		} catch (e) {
			accessor.get('INotificationService').error(`${t('media.saveFailed')}: ${e instanceof Error ? e.message : String(e)}`);
		}
	};

	const label = media.caption || media.name;
	const ratio = media.width && media.height ? `${media.width} / ${media.height}` : undefined;
	const fit: React.CSSProperties = {
		display: 'block', maxWidth: '100%', maxHeight: large ? 'none' : `${MAX_HEIGHT}px`, width: 'auto', height: 'auto',
		borderRadius: '8px', border: '1px solid var(--void-border-3)', boxSizing: 'border-box',
	};
	// 読み込む前から同じ大きさの枠を取り、会話の位置が動かないようにする
	const placeholder: React.CSSProperties = {
		aspectRatio: ratio ?? '16 / 9', height: media.height ? `${Math.min(media.height, MAX_HEIGHT)}px` : '180px', maxWidth: '100%',
		display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', padding: '8px', boxSizing: 'border-box',
		borderRadius: '8px', border: '1px solid var(--void-border-3)', background: 'var(--void-bg-1)', color: 'var(--void-fg-3)', fontSize: '12px', fontFamily: 'inherit',
	};

	return (
		<figure style={{ margin: '4px 0 8px', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px', minWidth: 0 }}>
			{state === 'ready' && url ? (
				media.kind === 'video'
					? <video src={url} controls muted playsInline preload='auto' aria-label={label} style={fit} />
					: (
						<button type='button' onClick={() => setLarge(v => !v)} title={t(large ? 'media.shrink' : 'media.enlarge')} style={{ padding: 0, border: 'none', background: 'none', cursor: large ? 'zoom-out' : 'zoom-in', maxWidth: '100%' }}>
							<img src={url} alt={label} style={fit} />
						</button>
					)
			) : state === 'loading' ? (
				<div style={placeholder} role='status'>{t('media.loading')}</div>
			) : (
				<button type='button' onClick={() => { void start(); }} style={{ ...placeholder, cursor: 'pointer' }}>
					{state === 'error'
						? <span style={{ color: 'var(--vscode-errorForeground)', wordBreak: 'break-word' }}>{error} — {t('media.retry')}</span>
						: <><Play size={14} />{t('media.play')}{media.size ? ` (${(media.size / 1024 / 1024).toFixed(1)} MB)` : ''}</>}
				</button>
			)}
			<figcaption style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11.5px', color: 'var(--void-fg-3)', maxWidth: '100%' }}>
				<span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
				{state === 'ready' && (
					<button type='button' onClick={() => { void save(); }} title={t('media.save')} aria-label={`${label}: ${t('media.save')}`} style={{ display: 'inline-flex', padding: '2px', border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', flexShrink: 0 }}>
						<Download size={13} />
					</button>
				)}
			</figcaption>
		</figure>
	);
};
