/*--------------------------------------------------------------------------------------
 *  Copyright 2026 He-ro Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

// Division プロジェクトのロール別モデル設定。
// 選択は下書き (draftAgents) に置き、「変更を保存」でサーバーへの反映を確かめてから実行用の値を変える。

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { displayNameOfRoleProvider, roleProviderOptions, type RoleProviderOption } from '../../../../common/divisionModelCatalog.js';
import { changedRoles, draftToCarryOver, duplicateAssignments } from '../../../../common/divisionProjectModels.js';
import { DIVISION_ROLES, defaultRoleAssignments, divisionRoleLabel, normalizeReasoningEffort, reasoningEffortLabels, reasoningEfforts, type AgentRole, type RoleAssignment } from '../../../../common/voidSettingsTypes.js';
import type { DivisionProjectConfig, DivisionSaveFailure, DivisionSaveResult } from '../../../divisionProjectService.js';
import { useTranslation, type TranslationKey } from '../util/i18n.js';
import { useAccessor, useDivisionProjects, useSettingsState } from '../util/services.js';
import { LoginScreen } from '../void-login-tsx/LoginScreen.js';

type Message = { text: string; isError: boolean };

const fill = (text: string, values: Record<string, string | number>) =>
	text.replace(/\{(\w+)\}/g, (match, key) => key in values ? String(values[key]) : match);

const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);

const reasonKey: Record<DivisionSaveFailure, TranslationKey> = {
	disk: 'division.models.reason.disk',
	network: 'division.models.reason.network',
	signIn: 'division.models.reason.signIn',
	forbidden: 'division.models.reason.forbidden',
	rejected: 'division.models.reason.rejected',
	duplicate: 'division.models.reason.duplicate',
	unsupported: 'division.models.reason.unsupported',
	notApplied: 'division.models.reason.notApplied',
	notFound: 'division.models.reason.notFound',
};

const recoveryKey: Record<DivisionSaveFailure, TranslationKey> = {
	disk: 'division.models.recovery.disk',
	network: 'division.models.recovery.network',
	signIn: 'division.models.recovery.signIn',
	forbidden: 'division.models.recovery.forbidden',
	rejected: 'division.models.recovery.rejected',
	duplicate: 'division.models.recovery.duplicate',
	unsupported: 'division.models.recovery.unsupported',
	notApplied: 'division.models.recovery.rejected',
	notFound: 'division.models.recovery.notFound',
};

const withEffort = (row: RoleAssignment, value: string): RoleAssignment => {
	// 空文字 = モデル既定。キーごと落として config に残さない。
	const { effort: _drop, ...rest } = row;
	const effort = normalizeReasoningEffort(value);
	return effort ? { ...rest, effort } : rest;
};

/** ロールの先頭の割り当てを置き換える。無ければ追加する */
const replaceFirstOfRole = (agents: readonly RoleAssignment[], next: RoleAssignment): RoleAssignment[] => {
	const index = agents.findIndex(a => a.role === next.role);
	return index < 0 ? [...agents, next] : agents.map((a, i) => i === index ? next : a);
};


// --- モデル選択 ---

type ModelOption = { key: string; provider: string; providerName: string; model: string };

const optionKey = (provider: string, model: string) => `${provider}\n${model}`;

const ModelPicker = ({ id, role, current, saved, isDirty, providers, onApply, onClose }: {
	id: string;
	role: AgentRole;
	current: RoleAssignment;
	saved: RoleAssignment | undefined;
	isDirty: boolean;
	providers: RoleProviderOption[];
	onApply: (provider: string, model: string) => void;
	onClose: () => void;
}) => {
	const { t } = useTranslation();
	const uid = useId();
	const [query, setQuery] = useState('');
	const [provider, setProvider] = useState('');
	const options = useMemo<ModelOption[]>(() => providers.flatMap(p => p.models.map(model => ({
		key: optionKey(p.value, model), provider: p.value, providerName: p.displayName, model,
	}))), [providers]);
	const [selectedKey, setSelectedKey] = useState<string>(optionKey(current.provider, current.model));

	const searchRef = useRef<HTMLInputElement | null>(null);
	const applyRef = useRef<HTMLButtonElement | null>(null);
	const optionRefs = useRef(new Map<string, HTMLLIElement>());
	useEffect(() => { searchRef.current?.focus(); }, []);

	const visibleOf = (q: string, p: string) => {
		const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
		return options.filter(o => {
			const text = `${o.model} ${o.providerName} ${o.provider}`.toLowerCase();
			return (!p || o.provider === p) && words.every(w => text.includes(w));
		});
	};
	const visible = visibleOf(query, provider);
	const selected = visible.find(o => o.key === selectedKey);
	const tabStop = selected?.key ?? visible[0]?.key;

	const filter = (q: string, p: string) => {
		setQuery(q);
		setProvider(p);
		const next = visibleOf(q, p);
		if (next.length > 0 && !next.some(o => o.key === selectedKey)) setSelectedKey(next[0].key);
	};

	const onOptionKeyDown = (e: React.KeyboardEvent, index: number) => {
		const target = e.key === 'ArrowDown' ? Math.min(index + 1, visible.length - 1)
			: e.key === 'ArrowUp' ? Math.max(index - 1, 0)
				: e.key === 'Home' ? 0
					: e.key === 'End' ? visible.length - 1
						: undefined;
		if (target !== undefined) {
			e.preventDefault();
			setSelectedKey(visible[target].key);
			optionRefs.current.get(visible[target].key)?.focus();
		} else if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			setSelectedKey(visible[index].key);
			if (e.key === 'Enter') applyRef.current?.focus();
		}
	};

	return (
		<section
			id={id}
			className="dms-picker"
			aria-labelledby={`${uid}-title`}
			onKeyDown={e => {
				if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
				e.preventDefault();
				e.stopPropagation();
				onClose();
			}}
		>
			<div className="dms-picker-head">
				<div>
					<h4 id={`${uid}-title`} className="dms-role-title">{fill(t('division.models.picker.title'), { role: divisionRoleLabel[role] })}</h4>
					<p className="dms-secondary">{t('division.models.picker.note')}</p>
				</div>
				{isDirty && <span className="dms-badge dms-accent">● {t('division.models.unsaved')}</span>}
			</div>
			<div className="dms-filters">
				<div className="dms-field">
					<label htmlFor={`${uid}-search`}>{t('division.models.picker.search')}</label>
					<input
						id={`${uid}-search`}
						ref={searchRef}
						type="search"
						autoComplete="off"
						className="dms-input"
						aria-controls={`${uid}-options`}
						aria-describedby={`${uid}-help`}
						value={query}
						onChange={e => filter(e.target.value, provider)}
					/>
					<span id={`${uid}-help`} className="dms-muted">{t('division.models.picker.searchHelp')}</span>
				</div>
				<div className="dms-field">
					<label htmlFor={`${uid}-provider`}>{t('division.models.provider')}</label>
					<select id={`${uid}-provider`} className="dms-input" aria-controls={`${uid}-options`} value={provider} onChange={e => filter(query, e.target.value)}>
						<option value="">{t('division.models.picker.allProviders')}</option>
						{providers.map(p => <option key={p.divisionProviderId} value={p.value}>{p.displayName}</option>)}
					</select>
				</div>
			</div>
			<p className="dms-result-count dms-secondary" role="status" aria-atomic="true">{fill(t('division.models.picker.count'), { count: visible.length })}</p>
			{visible.length > 0 ? (
				<ul id={`${uid}-options`} className="dms-options" role="listbox" aria-label={t('division.models.picker.options')} aria-describedby={`${uid}-keys`}>
					{visible.map((o, i) => {
						const isSelected = o.key === selectedKey;
						return (
							<li
								key={o.key}
								ref={el => { if (el) optionRefs.current.set(o.key, el); else optionRefs.current.delete(o.key); }}
								className={`dms-option ${isSelected ? 'dms-option-selected' : ''}`}
								role="option"
								aria-selected={isSelected}
								tabIndex={o.key === tabStop ? 0 : -1}
								onClick={() => setSelectedKey(o.key)}
								onKeyDown={e => onOptionKeyDown(e, i)}
							>
								<div>
									<div className="dms-model-name">{o.model}</div>
									<div className="dms-model-id">{o.providerName} · {o.model}</div>
									{saved?.provider === o.provider && saved.model === o.model && <div className="dms-secondary">{t('division.models.picker.current')}</div>}
								</div>
								<span className="dms-check" aria-hidden="true">{isSelected ? `✓ ${t('division.models.picker.selected')}` : ''}</span>
							</li>
						);
					})}
				</ul>
			) : (
				<div id={`${uid}-options`} className="dms-empty">
					<strong>{t(options.length > 0 ? 'division.models.picker.noMatch' : 'division.models.picker.noCatalog')}</strong>
					<p className="dms-secondary">{t(options.length > 0 ? 'division.models.picker.noMatchHelp' : 'division.models.picker.noCatalogHelp')}</p>
					{options.length > 0 && <button type="button" className="dms-btn" onClick={() => { filter('', ''); searchRef.current?.focus(); }}>{t('division.models.picker.clear')}</button>}
				</div>
			)}
			<div className="dms-picker-actions">
				<div role="status" aria-atomic="true">
					<strong>{fill(t('division.models.picker.summary'), { model: selected?.model ?? t('division.models.picker.none') })}</strong>
					{selected && <div className="dms-model-id">{selected.providerName} · {selected.model}</div>}
				</div>
				<div className="dms-actions">
					<button type="button" className="dms-btn dms-btn-ghost" onClick={onClose}>{t('division.models.cancel')}</button>
					<button ref={applyRef} type="button" className="dms-btn dms-btn-primary" disabled={!selected} onClick={() => selected && onApply(selected.provider, selected.model)}>{t('division.models.picker.apply')}</button>
				</div>
			</div>
			<p id={`${uid}-keys`} className="dms-muted">{t('division.models.picker.keys')}</p>
		</section>
	);
};


// --- ロールのカード ---

const RoleCard = ({ role, agents, savedAgents, providers, locked, readOnly, failure, justSaved, isOpen, onOpenChange, onChange }: {
	role: AgentRole;
	agents: RoleAssignment[];
	savedAgents: RoleAssignment[];
	providers: RoleProviderOption[];
	locked: boolean;
	readOnly: boolean;
	failure: DivisionSaveFailure | undefined;
	justSaved: boolean;
	isOpen: boolean;
	onOpenChange: (open: boolean) => void;
	onChange: (agents: RoleAssignment[]) => void;
}) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const dialogService = accessor.get('IDialogService');
	const divisionProjectService = accessor.get('IDivisionProjectService');
	const divisionProviders = useSettingsState().globalSettings.divisionProviders;
	const uid = useId();
	const changeRef = useRef<HTMLButtonElement | null>(null);
	const [idInput, setIdInput] = useState<string | null>(null);

	const rows = agents.filter(a => a.role === role);
	const savedRows = savedAgents.filter(a => a.role === role);
	const fallback = defaultRoleAssignments.find(a => a.role === role);
	const row = rows[0] ?? fallback;
	if (!row) return null;

	const providerName = (a: RoleAssignment) => displayNameOfRoleProvider(a.provider, divisionProviders);
	const describe = (a: RoleAssignment) => `${providerName(a)} · ${a.model || t('division.models.notSet')}${a.effort ? ` · ${reasoningEffortLabels[a.effort]}` : ''}`;

	const isDirty = changedRoles(savedRows, rows).length > 0;
	const duplicates = duplicateAssignments(rows);
	const isUnsupported = rows.some(a => !divisionProjectService.isSyncableProvider(a.provider));
	// カタログを取得する前は、どのモデルもカタログ外とは言えない
	const isUnknown = !isUnsupported && providers.length > 0 && rows.length > 0 && !isInCatalog(row, providers);
	const hasInlineMessage = duplicates.length > 0 || isUnsupported || isUnknown || !!failure || rows.length === 0 || readOnly;

	const close = () => {
		onOpenChange(false);
		changeRef.current?.focus();
	};
	const update = (next: RoleAssignment) => onChange(replaceFirstOfRole(agents, next));
	const removeRow = (target: RoleAssignment) => onChange(agents.filter(a => a !== target));

	const reset = async () => {
		if (!fallback) return;
		const { confirmed } = await dialogService.confirm({
			message: fill(t('division.models.reset.confirm'), { role: divisionRoleLabel[role] }),
			detail: fill(t('division.models.reset.detail'), { value: describe(fallback) }),
			primaryButton: t('division.models.reset'),
		});
		if (confirmed) update({ ...withEffort(row, ''), provider: fallback.provider, model: fallback.model });
	};

	return (
		<article className={`dms-card ${isDirty ? 'dms-card-changed' : ''}`} aria-labelledby={`${uid}-title`}>
			<div className="dms-role-layout">
				<div>
					<div className="dms-role-heading">
						<h4 id={`${uid}-title`} className="dms-role-title">{divisionRoleLabel[role]}</h4>
						{duplicates.length > 0 && <span className="dms-badge dms-error">× {t('division.models.duplicate')}</span>}
						{isUnsupported && <span className="dms-badge dms-error">× {t('division.models.unsupported')}</span>}
						{isUnknown && <span className="dms-badge dms-warning">⚠ {t('division.models.unknown')}</span>}
						{isDirty ? <span className="dms-badge dms-accent">● {t('division.models.unsaved')}</span>
							: justSaved && <span className="dms-badge dms-success">✓ {t('division.models.savedBadge')}</span>}
					</div>
					{(rows.length > 0 ? rows : [row]).map((a, i) => (
						<div key={i} className={rows.length > 1 ? 'dms-assignment' : ''}>
							<div>
								<div className="dms-model-name">{a.model || t('division.models.notSet')}</div>
								<div className="dms-model-id">{describe(a)}</div>
							</div>
							{rows.length > 1 && (
								<button type="button" className="dms-btn dms-btn-ghost" disabled={locked} aria-label={`${t('division.models.removeAssignment')}: ${describe(a)}`} onClick={() => removeRow(a)}>
									{t('division.models.removeAssignment')}
								</button>
							)}
						</div>
					))}
					{isDirty && <p className="dms-secondary">{fill(t('division.models.previous'), { value: savedRows.length > 0 ? savedRows.map(describe).join(' / ') : t('division.models.notSet') })}</p>}
				</div>
				<button
					ref={changeRef}
					type="button"
					className="dms-btn"
					disabled={locked}
					aria-expanded={isOpen}
					aria-controls={`${uid}-picker`}
					aria-describedby={`${uid}-title${hasInlineMessage ? ` ${uid}-message` : ''}`}
					onClick={() => isOpen ? close() : onOpenChange(true)}
				>
					{t(isUnsupported ? 'division.models.changeProvider' : 'division.models.change')}
				</button>
			</div>

			{hasInlineMessage && (
				<div id={`${uid}-message`} className={`dms-inline ${duplicates.length > 0 || isUnsupported || failure ? 'dms-inline-error' : ''}`}>
					{rows.length === 0 && <p>{t('division.models.missingHelp')}</p>}
					{duplicates.map(d => (
						<div key={d.provider}>
							<strong>{fill(t('division.models.duplicateMessage'), { count: d.count })}</strong>
							<p>{t('division.models.recovery.duplicate')}</p>
						</div>
					))}
					{isUnsupported && <><strong>{t('division.models.unsupportedMessage')}</strong><p>{t('division.models.recovery.unsupported')}</p></>}
					{isUnknown && <><strong>{t('division.models.unknownMessage')}</strong><p>{t('division.models.unknownHelp')}</p></>}
					{failure && <p>{fill(t('division.models.notSaved'), { reason: t(reasonKey[failure]) })}</p>}
					{readOnly && <p>{t('division.models.readOnly')}</p>}
				</div>
			)}

			{isOpen && !locked && (
				<ModelPicker
					id={`${uid}-picker`}
					role={role}
					current={row}
					saved={savedRows[0]}
					isDirty={isDirty}
					providers={providers}
					onApply={(provider, model) => { update({ ...row, provider, model }); close(); }}
					onClose={close}
				/>
			)}

			<details>
				<summary>{t('division.models.details')}</summary>
				<div className="dms-details">
					<div className="dms-field">
						<label htmlFor={`${uid}-effort`}>{t('division.models.effort')}</label>
						<select id={`${uid}-effort`} className="dms-input" disabled={locked} value={row.effort ?? ''} onChange={e => update(withEffort(row, e.target.value))}>
							<option value="">{t('division.models.effortDefault')}</option>
							{reasoningEfforts.map(level => <option key={level} value={level}>{reasoningEffortLabels[level]}</option>)}
						</select>
					</div>
					<button type="button" className="dms-btn dms-btn-ghost" disabled={locked || !fallback} onClick={reset}>{t('division.models.reset')}</button>
				</div>
				{isUnknown && (
					<form className="dms-details" onSubmit={e => {
						e.preventDefault();
						const model = idInput?.trim();
						if (model) update({ ...row, model });
						setIdInput(null);
					}}>
						<div className="dms-field">
							<label htmlFor={`${uid}-id`}>{t('division.models.modelId')}</label>
							<input id={`${uid}-id`} className="dms-input" disabled={locked} value={idInput ?? row.model} onChange={e => setIdInput(e.target.value)} />
						</div>
						<button type="submit" className="dms-btn" disabled={locked || !idInput?.trim()}>{t('division.models.editId')}</button>
					</form>
				)}
			</details>
		</article>
	);
};

const isInCatalog = (a: RoleAssignment, providers: RoleProviderOption[]) =>
	providers.some(p => p.value === a.provider && p.models.includes(a.model));


// --- 選択中のプロジェクトのモデル ---

const ProjectModels = ({ project, saving, setSaving }: { project: DivisionProjectConfig; saving: boolean; setSaving: (saving: boolean) => void }) => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const dialogService = accessor.get('IDialogService');
	const divisionProjectService = accessor.get('IDivisionProjectService');
	const { settingsOfProvider, globalSettings } = useSettingsState();
	const providers = useMemo(() => roleProviderOptions(settingsOfProvider, globalSettings.divisionProviders), [settingsOfProvider, globalSettings.divisionProviders]);
	const uid = useId();
	const saveRef = useRef<HTMLButtonElement | null>(null);

	// 下書きのディスク書き込みを待つ間も、選んだ値をすぐに表示する
	const [pending, setPending] = useState<RoleAssignment[] | null>(null);
	const pendingRef = useRef<RoleAssignment[] | null>(null);
	const [result, setResult] = useState<DivisionSaveResult | null>(null);
	const [draftError, setDraftError] = useState<string | null>(null);
	const [openRole, setOpenRole] = useState<AgentRole | null>(null);
	const [showLogin, setShowLogin] = useState(false);

	const savedAgents = project.agents;
	const agents = pending ?? project.draftAgents ?? savedAgents;
	const dirty = changedRoles(savedAgents, agents);
	const unsynced = project.unsyncedRoles ?? [];
	// 画面に無いロール (filesearch など) は同期されず、ここでは直せないので、保存を止めない
	const synced = agents.filter(a => DIVISION_ROLES.includes(a.role));
	const blocked = duplicateAssignments(synced).length > 0 || synced.some(a => !divisionProjectService.isSyncableProvider(a.provider));
	const unknown = providers.length > 0 ? agents.filter(a => dirty.includes(a.role) && !isInCatalog(a, providers)) : [];
	const failure = result?.status === 'error' ? result : null;
	const savedRoles = result?.status === 'saved' ? result.roles : failure?.savedRoles ?? [];
	// 権限は事前に分からないので、保存を拒否されてから閲覧のみにする。一部でも保存できたなら編集はできる
	const readOnly = failure?.reason === 'forbidden' && savedRoles.length === 0;
	const canSave = dirty.length > 0 && !blocked && !saving && !readOnly;
	const isSignedIn = globalSettings.isLoggedIn && !!globalSettings.divisionUserId;

	const writeDraft = async (next: RoleAssignment[] | null) => {
		pendingRef.current = next ?? savedAgents;
		const mine = pendingRef.current;
		setPending(mine);
		setResult(null);
		setDraftError(null);
		try {
			await divisionProjectService.setDraftAgents(project.projectId, next);
		} catch (e) {
			setDraftError(errorText(e));
		}
		// 後から選んだ値の書き込みを待っているときは、それを消さない
		if (pendingRef.current === mine) {
			pendingRef.current = null;
			setPending(null);
		}
	};

	const save = async (target: RoleAssignment[]) => {
		setSaving(true);
		setResult(null);
		setDraftError(null);
		setOpenRole(null);
		try {
			setResult(await divisionProjectService.saveAgents(project.projectId, target));
		} catch {
			setResult({ status: 'error', reason: 'disk', roles: changedRoles(savedAgents, target) });
		} finally {
			setSaving(false);
		}
	};

	const onSave = async () => {
		if (!canSave) return;
		if (unknown.length > 0) {
			const { confirmed } = await dialogService.confirm({
				message: t('division.models.unknownConfirm'),
				detail: [
					fill(t('division.models.saveTarget'), { name: project.name, id: project.projectId || t('division.models.notSet') }),
					...unknown.map(a => `${divisionRoleLabel[a.role]}: ${displayNameOfRoleProvider(a.provider, globalSettings.divisionProviders)} · ${a.model}`),
				].join('\n'),
				primaryButton: t('division.models.confirmSave'),
			});
			if (!confirmed) return;
		}
		await save(agents);
	};

	const discard = async () => {
		const { confirmed } = await dialogService.confirm({ message: t('division.models.discardConfirm'), primaryButton: t('division.models.discard') });
		if (!confirmed) return;
		await writeDraft(null);
		saveRef.current?.focus();
	};

	const duringSave = saving && <><strong><span className="dms-spinner" aria-hidden="true" /> {t('division.models.saving')}</strong><p>{t('division.models.savingHelp')}</p></>;
	const afterSave = result?.status === 'saved' && <><strong>✓ {t('division.models.saved')}</strong><p>{fill(t('division.models.savedHelp'), { count: result.roles.length })}</p></>;

	return <>
		<div className="dms-models-head">
			<div>
				<h3 className="dms-heading">{t('division.models.title')}{readOnly && <> <span className="dms-badge">{t('division.models.readOnlyBadge')}</span></>}</h3>
				<p className="dms-secondary">{t('division.models.subtitle')}</p>
			</div>
			<div className="dms-actions">
				<span className={dirty.length > 0 ? 'dms-accent' : 'dms-secondary'}>
					{dirty.length > 0 ? fill(t('division.models.unsavedCount'), { count: dirty.length }) : unsynced.length > 0 ? t('division.models.unsyncedSummary') : t('division.models.allSaved')}
				</span>
				{/* disabled にするとフォーカスが外れるので aria-disabled にする */}
				<button ref={saveRef} type="button" className="dms-btn dms-btn-primary" aria-disabled={!canSave} aria-describedby={blocked ? `${uid}-blocked` : undefined} onClick={onSave}>
					{saving && <span className="dms-spinner" aria-hidden="true" />}
					{t(saving ? 'division.models.saving' : unknown.length > 0 ? 'division.models.confirmSave' : 'division.models.save')}
				</button>
			</div>
		</div>

		{/* 読み上げられるように、通知の枠は先に置いておく */}
		<div role="status" aria-atomic="true">
			{(duringSave || afterSave) && <div className={`dms-status ${afterSave ? 'dms-status-success' : ''}`}>{duringSave || afterSave}</div>}
		</div>
		<div role="alert">
			{failure && (
				<div className="dms-status dms-status-error">
					<strong>× {fill(t(savedRoles.length > 0 ? 'division.models.partlySaved' : 'division.models.notSaved'), { reason: `${t(reasonKey[failure.reason])}${failure.httpStatus ? ` / HTTP ${failure.httpStatus}` : ''}` })}</strong>
					<p>{t(recoveryKey[failure.reason])}</p>
					{failure.roles.length > 0 && <p>{fill(t('division.models.affected'), { roles: failure.roles.map(r => divisionRoleLabel[r]).join(', ') })}</p>}
					{savedRoles.length > 0 && <p>{fill(t('division.models.savedRoles'), { roles: savedRoles.map(r => divisionRoleLabel[r]).join(', ') })}</p>}
					<div className="dms-actions">
						{failure.reason === 'signIn' && <button type="button" className="dms-btn" onClick={() => setShowLogin(true)}>{t('division.models.logIn')}</button>}
						<button type="button" className="dms-btn" disabled={blocked} onClick={() => { saveRef.current?.focus(); void save(agents); }}>{t(readOnly ? 'division.models.recheck' : 'division.models.retry')}</button>
						{dirty.length > 0 && <button type="button" className="dms-btn dms-btn-ghost" onClick={discard}>{t('division.models.discard')}</button>}
					</div>
				</div>
			)}
			{draftError && <div className="dms-status dms-status-error"><strong>× {t('division.models.draftFailed')}</strong><p>{draftError}</p></div>}
			{blocked && <div id={`${uid}-blocked`} className="dms-status dms-status-error"><strong>× {t('division.models.blocked')}</strong><p>{t('division.models.blockedHelp')}</p></div>}
		</div>
		{!saving && !failure && dirty.length === 0 && unsynced.length > 0 && (
			<div className="dms-status">
				<strong>{t(!project.projectId ? 'division.models.needsId' : isSignedIn ? 'division.models.unsynced' : 'division.models.needsLogin')}</strong>
				{project.projectId && (
					<div className="dms-actions">
						{!isSignedIn && <button type="button" className="dms-btn" onClick={() => setShowLogin(true)}>{t('division.models.logIn')}</button>}
						<button type="button" className="dms-btn" disabled={!isSignedIn || blocked} onClick={() => { saveRef.current?.focus(); void save(savedAgents); }}>{t('division.models.resync')}</button>
					</div>
				)}
			</div>
		)}

		<div className="dms-role-list" role="group" aria-label={t('division.models.title')}>
			{DIVISION_ROLES.map(role => (
				<RoleCard
					key={role}
					role={role}
					agents={agents}
					savedAgents={savedAgents}
					providers={providers}
					locked={saving || readOnly}
					readOnly={readOnly}
					failure={failure?.roles.includes(role) ? failure.reason : undefined}
					justSaved={savedRoles.includes(role)}
					isOpen={openRole === role}
					onOpenChange={open => setOpenRole(open ? role : null)}
					onChange={next => void writeDraft(next)}
				/>
			))}
		</div>
		{showLogin && <LoginScreen onClose={() => setShowLogin(false)} />}
	</>;
};


// --- プロジェクトと同期 ---

const AddProjectForm = ({ disabled, onAdd }: { disabled: boolean; onAdd: (projectId: string) => Promise<void> }) => {
	const { t } = useTranslation();
	const uid = useId();
	const [projectId, setProjectId] = useState('');
	return (
		<form className="dms-details" onSubmit={async e => {
			e.preventDefault();
			if (!projectId.trim()) return;
			await onAdd(projectId.trim());
			setProjectId('');
		}}>
			<div className="dms-field">
				<label htmlFor={uid}>{t('division.models.addId')}</label>
				<input id={uid} className="dms-input" autoComplete="off" disabled={disabled} value={projectId} onChange={e => setProjectId(e.target.value)} />
			</div>
			<button type="submit" className="dms-btn" disabled={disabled || !projectId.trim()}>{t('division.models.addProject')}</button>
		</form>
	);
};

const ProjectNameField = ({ project, disabled, onRename }: { project: DivisionProjectConfig; disabled: boolean; onRename: (name: string) => void }) => {
	const { t } = useTranslation();
	const uid = useId();
	const [name, setName] = useState(project.name);
	useEffect(() => { setName(project.name); }, [project.name]);
	return (
		<form className="dms-details" onSubmit={e => { e.preventDefault(); if (name.trim()) onRename(name.trim()); }}>
			<div className="dms-field">
				<label htmlFor={uid}>{t('division.models.projectName')}</label>
				<input id={uid} className="dms-input" disabled={disabled} value={name} onChange={e => setName(e.target.value)} />
			</div>
			<button type="submit" className="dms-btn" disabled={disabled || !name.trim() || name.trim() === project.name}>{t('division.models.rename')}</button>
		</form>
	);
};

export const DivisionProjectModels = () => {
	const { t } = useTranslation();
	const accessor = useAccessor();
	const dialogService = accessor.get('IDialogService');
	const divisionProjectService = accessor.get('IDivisionProjectService');
	const projects = useDivisionProjects();
	const uid = useId();
	const [saving, setSaving] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState<Message | null>(null);

	const project = projects.find(p => p.projectId === divisionProjectService.projectConfig?.projectId) ?? projects[0];
	const isActive = !!project && divisionProjectService.isProjectActive(project.projectId);
	const locked = saving || busy;

	/** 失敗を握りつぶさず、結果をその場に表示する */
	const run = async (task: () => Promise<{ success: boolean; message: string } | void>) => {
		setBusy(true);
		setMessage(null);
		try {
			const result = await task();
			if (result) setMessage({ text: result.message, isError: !result.success });
		} catch (e) {
			setMessage({ text: fill(t('division.models.actionFailed'), { reason: errorText(e) }), isError: true });
		} finally {
			setBusy(false);
		}
	};

	const addProject = (projectId: string) => run(async () => {
		if (projects.some(p => p.projectId === projectId)) return { success: false, message: t('division.models.projectExists') };
		// 既存プロジェクトの割り当てを既定値で上書きしないよう、空で追加してからサーバーの値を取り込む
		const blank = projects.find(p => !p.projectId);
		const draftAgents = blank && draftToCarryOver(defaultRoleAssignments, blank.draftAgents ?? blank.agents);
		await divisionProjectService.addProject({ projectId, name: blank?.name ?? projectId, agents: [], ...(draftAgents ? { draftAgents } : {}) });
		await divisionProjectService.selectProject(projectId);
		if (blank) await divisionProjectService.removeProject(blank.projectId);
		return divisionProjectService.fetchFromSupabase(projectId);
	});

	const rename = (name: string) => run(async () => {
		const result = await divisionProjectService.renameProject(project.projectId, name);
		if (result.status !== 'error') return { success: true, message: t('division.models.renamed') };
		const reason = `${t(reasonKey[result.reason])}${result.httpStatus ? ` / HTTP ${result.httpStatus}` : ''}`;
		return { success: false, message: `${fill(t('division.models.notSaved'), { reason })} ${t(recoveryKey[result.reason])}` };
	});

	const removeProject = async () => {
		const { confirmed } = await dialogService.confirm({
			message: fill(t('division.models.removeConfirm'), { name: project.name }),
			detail: t('division.models.removeDetail'),
			primaryButton: t('division.models.removeProject'),
		});
		if (confirmed) await run(() => divisionProjectService.removeProject(project.projectId));
	};

	const messageBox = <>
		<div role="status">{message && !message.isError && <div className="dms-status">{message.text}</div>}</div>
		<div role="alert">{message?.isError && <div className="dms-status dms-status-error">× {message.text}</div>}</div>
	</>;

	if (!project) return (
		<div className="dms">
			<div className="dms-empty">
				<strong>{t('division.models.noProject')}</strong>
				<AddProjectForm disabled={busy} onAdd={addProject} />
				<button type="button" className="dms-btn" disabled={busy} onClick={() => run(() => divisionProjectService.fetchFromSupabase())}>{t('division.models.importProjects')}</button>
			</div>
			{messageBox}
		</div>
	);

	return (
		<div className="dms">
			<div className="dms-project-bar">
				<div className="dms-field">
					<label htmlFor={`${uid}-project`}>{t('division.models.project')}</label>
					<select id={`${uid}-project`} className="dms-input" disabled={locked} value={project.projectId} onChange={e => { const id = e.target.value; void run(() => divisionProjectService.selectProject(id)); }}>
						{projects.map(p => <option key={p.projectId} value={p.projectId}>{p.name || p.projectId}</option>)}
					</select>
				</div>
				{isActive && <span className="dms-badge dms-accent">● {t('division.models.active')}</span>}
			</div>
			{messageBox}

			<ProjectModels key={project.projectId} project={project} saving={saving} setSaving={setSaving} />

			<details className="dms-advanced">
				<summary>{t('division.models.projectDetails')}</summary>
				{project.projectId && (
					<div className="dms-field">
						<label htmlFor={`${uid}-id`}>{t('division.models.projectId')}</label>
						<input id={`${uid}-id`} className="dms-input" readOnly value={project.projectId} />
					</div>
				)}
				<ProjectNameField key={project.projectId} project={project} disabled={locked} onRename={rename} />
				<p className="dms-secondary">{t('division.models.syncHelp')}</p>
				<div className="dms-actions">
					<button type="button" className="dms-btn" disabled={locked} onClick={() => run(() => divisionProjectService.fetchFromSupabase())}>{t('division.models.pull')}</button>
					<button type="button" className="dms-btn" disabled={locked || !project.projectId} onClick={() => run(() => divisionProjectService.fetchFromSupabase(project.projectId))}>{t('division.models.refresh')}</button>
					<button type="button" className="dms-btn" disabled={locked} onClick={() => run(() => divisionProjectService.pushToSupabase())}>{t('division.models.push')}</button>
				</div>
				<AddProjectForm disabled={locked} onAdd={addProject} />
				<div className="dms-actions">
					<button type="button" className="dms-btn" disabled={locked || divisionProjectService.activeProjectIds.length <= 1} onClick={() => run(() => divisionProjectService.toggleActiveProject(project.projectId))}>{t('division.models.deactivate')}</button>
					<button type="button" className="dms-btn dms-btn-ghost dms-error" disabled={locked || projects.length <= 1} onClick={removeProject}>{t('division.models.removeProject')}</button>
				</div>
			</details>
		</div>
	);
};
