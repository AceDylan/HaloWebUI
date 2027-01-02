<script lang="ts">
	// 星港真活指挥台: operate real HaloWebUI functions without leaving 星港 —
	// 1) dispatch work (chat / 精答 / 讨论 / 生图 / 协作 / 后台任务) with your real Prompt Deck
	// 2) save a real workspace note right in place (createNewNote)
	// 3) save & optionally pin a real AI memory right in place (addNewMemory / setMemoryPinned, undoable)
	import { onDestroy, onMount } from 'svelte';
	import { addNewMemory, deleteMemoryById, setMemoryPinned } from '$lib/apis/memories';
	import { createNewNote } from '$lib/apis/notes';
	import { getPromptList, type PromptRecord } from '$lib/apis/prompts';
	import { config, models, user } from '$lib/stores';
	import { formatError } from '$lib/utils/format-error';
	import { hermesModelSelection } from '$lib/utils/hermes';
	import { artUrl } from './art';
	import {
		buildOpsDispatch,
		defaultNoteTitle,
		dispatchFromPort,
		OPS_TARGETS,
		RUNNER_CHOICES,
		type OpsTargetId,
		type RunnerChoiceId
	} from './port-ops';
	import { buzz, play } from './sfx';

	export let onClose: () => void;
	export let onOpen: (href: string) => void;

	type Tab = 'dispatch' | 'note' | 'memory';
	let tab: Tab = 'dispatch';
	let sheet: HTMLElement;
	let alive = true;

	const admin = $user?.role === 'admin';
	$: targets = OPS_TARGETS.filter((t) => !t.adminOnly || admin);

	// ---- tab 1: dispatch + real prompts ----
	let target: OpsTargetId = 'chat';
	let runner: RunnerChoiceId = 'officlaude';
	let promptText = '';
	let prompts: PromptRecord[] = [];
	let promptsLoaded = false;
	let dispatchError = '';
	let dispatchHint = '';

	// ---- tab 2: quick note ----
	let noteTitle = '';
	let noteBody = '';
	let noteBusy = false;
	let noteError = '';
	let savedNote: { id: string; title: string } | null = null;

	// ---- tab 3: quick memory ----
	let memText = '';
	let memPin = false;
	let memBusy = false;
	let memError = '';
	let savedMem: { id: string; content: string; pinned: boolean; undone?: boolean } | null = null;

	const keepKeys = (event: KeyboardEvent) => {
		if (event.key !== 'Escape' && !sheet?.contains(event.target as Node)) event.stopPropagation();
	};

	onMount(() => {
		sheet?.focus?.({ preventScroll: true });
		window.addEventListener('keydown', keepKeys, true);
		const token = typeof localStorage !== 'undefined' ? localStorage.token : '';
		if (token) {
			getPromptList(token, { page: 1 })
				.then((res) => {
					if (!alive) return;
					prompts = (res?.items ?? []).filter((p) => p?.content?.trim()).slice(0, 8);
					promptsLoaded = true;
				})
				.catch(() => {
					if (alive) promptsLoaded = true;
				});
		} else {
			promptsLoaded = true;
		}
	});
	onDestroy(() => {
		alive = false;
		window.removeEventListener('keydown', keepKeys, true);
	});

	$: currentTarget = targets.find((t) => t.id === target) ?? targets[0];

	function pickPrompt(item: PromptRecord) {
		const content = String(item.content ?? '').trim();
		if (!content) return;
		promptText = content;
		dispatchError = '';
		dispatchHint = `已填入提示词「${item.name || item.command || '未命名'}」`;
		play('tap');
	}

	async function sendDispatch() {
		if (!promptText.trim()) {
			dispatchError = '先写一句你想交代的事，或点上面的提示词填入';
			play('no');
			return;
		}
		dispatchError = '';
		const hm = hermesModelSelection($models as never, $config?.hermes_agent_model_ids);
		const built = buildOpsDispatch(target, promptText, { runner, hermesModel: hm || '' });
		const state = await dispatchFromPort(
			{ to: built.to, text: built.text, models: built.models, ownerId: $user?.id },
			{
				go: (href) => {
					onClose();
					onOpen(href);
				},
				onCopied: () => {
					dispatchHint = '已复制内容并切到目标工作台，粘贴即可使用';
				}
			}
		);
		if (state === 'failed') {
			dispatchError = '没能带过去，请先复制文本再切到目标页面';
			play('no');
			return;
		}
		play('snap');
		buzz(20);
	}

	async function saveNote() {
		const content = noteBody.trim();
		if (!content || noteBusy) return;
		noteBusy = true;
		noteError = '';
		const title = noteTitle.trim() || defaultNoteTitle('quick');
		try {
			const created = await createNewNote(localStorage.token, {
				title,
				content,
				meta: { journal: false },
				access_control: {}
			});
			if (!created?.id) throw new Error('未收到笔记保存回执');
			savedNote = { id: created.id, title: created.title || title };
			noteTitle = '';
			noteBody = '';
			play('win');
			buzz(24);
		} catch (error) {
			noteError = formatError(error, '没存成笔记，已保留输入内容，请再试一次');
			play('no');
		} finally {
			noteBusy = false;
		}
	}

	async function saveMemory() {
		const content = memText.trim();
		if (!content || memBusy) return;
		memBusy = true;
		memError = '';
		try {
			const created = (await addNewMemory(localStorage.token, content)) as { id?: string; content?: string } | null;
			const id = String(created?.id ?? '');
			let pinned = false;
			if (memPin && id) {
				try {
					await setMemoryPinned(localStorage.token, id, true);
					pinned = true;
				} catch {
					// Saved successfully even if pin limit reached.
				}
			}
			savedMem = { id, content, pinned };
			memText = '';
			memPin = false;
			play('win');
			buzz(24);
		} catch (error) {
			memError = formatError(error, '没记进记忆，已保留输入内容，请再试一次');
			play('no');
		} finally {
			memBusy = false;
		}
	}

	async function undoMemory() {
		if (!savedMem?.id || savedMem.undone || memBusy) return;
		memBusy = true;
		memError = '';
		try {
			await deleteMemoryById(localStorage.token, savedMem.id);
			savedMem = { ...savedMem, undone: true };
			play('snap');
		} catch (error) {
			memError = formatError(error, '没能撤回，请去设置里删除');
			play('no');
		} finally {
			memBusy = false;
		}
	}
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="g-veil ops-veil" data-halo-port-ops on:keydown|stopPropagation on:keyup|stopPropagation>
	<div
		bind:this={sheet}
		tabindex="-1"
		class="g-sheet ops-sheet"
		role="dialog"
		aria-modal="true"
		aria-label="星港指挥台：直接操作 HaloWebUI"
	>
		<div class="ops-head">
			<img src={artUrl('icon-blueprint')} alt="" />
			<div class="ops-title">
				<h3>星港指挥台</h3>
				<small>不退出星港直接操作 HaloWebUI；发指令只预填不自动扣费</small>
			</div>
			<button type="button" class="g-x" aria-label="关闭" on:click={onClose}>×</button>
		</div>

		<nav class="g-tabs ops-tabs" aria-label="指挥台功能">
			<button type="button" aria-pressed={tab === 'dispatch'} data-halo-ops-tab="dispatch" on:click={() => { tab = 'dispatch'; play('tap'); }}>发指令</button>
			<button type="button" aria-pressed={tab === 'note'} data-halo-ops-tab="note" on:click={() => { tab = 'note'; play('tap'); }}>记笔记</button>
			<button type="button" aria-pressed={tab === 'memory'} data-halo-ops-tab="memory" on:click={() => { tab = 'memory'; play('tap'); }}>记记忆</button>
		</nav>

		{#if tab === 'dispatch'}
			<div class="ops-body" data-halo-ops-pane="dispatch">
				<div class="pills" role="group" aria-label="发往哪个工作台">
					{#each targets as t (t.id)}
						<button
							type="button"
							aria-pressed={target === t.id}
							data-halo-ops-target={t.id}
							title={t.hint}
							on:click={() => { target = t.id; dispatchError = ''; play('tap'); }}
						>
							{t.label}
						</button>
					{/each}
				</div>

				{#if target === 'runner'}
					<div class="pills is-sub" role="group" aria-label="选择执行伙伴">
						{#each RUNNER_CHOICES as r (r.id)}
							<button
								type="button"
								aria-pressed={runner === r.id}
								data-halo-ops-runner={r.id}
								on:click={() => { runner = r.id; play('tap'); }}
							>
								{r.name}
							</button>
						{/each}
					</div>
				{/if}

				{#if prompts.length}
					<div class="prompt-strip" data-halo-ops-prompts>
						<small>我的常用提示词：</small>
						<div class="prompt-chips">
							{#each prompts as item (item.id || item.command || item.name)}
								<button
									type="button"
									data-halo-ops-prompt={item.id || item.name}
									on:click={() => pickPrompt(item)}
								>
									{item.name || item.command || '提示词'}
								</button>
							{/each}
						</div>
					</div>
				{:else if promptsLoaded}
					<small class="muted">提示：在「提示词」页收藏常用卡后，这里能一键填入。</small>
				{/if}

				<textarea
					rows="3"
					placeholder={target === 'studio'
						? '写下想画的画面提示词…'
						: target === 'runner'
							? '写下要交办的后台任务要求…'
							: `写下要发给「${currentTarget.label}」的内容…`}
					aria-label="要发送的指令内容"
					data-halo-ops-input
					bind:value={promptText}
				></textarea>

				{#if dispatchHint}<p class="ok" role="status">{dispatchHint}</p>{/if}
				{#if dispatchError}<p class="bad" role="alert">{dispatchError}</p>{/if}

				<div class="g-acts">
					<button
						type="button"
						class="g-btn is-small is-gold"
						data-halo-ops-send
						disabled={!promptText.trim()}
						on:click={() => void sendDispatch()}
					>
						带去{currentTarget.label}（预填不自动发）
					</button>
					<button type="button" class="g-btn is-small" on:click={onClose}>回星港</button>
				</div>
			</div>
		{:else if tab === 'note'}
			<div class="ops-body" data-halo-ops-pane="note">
				<input
					type="text"
					maxlength="80"
					placeholder={`标题（留空默认「${defaultNoteTitle('quick')}」）`}
					aria-label="笔记标题"
					data-halo-ops-note-title
					bind:value={noteTitle}
				/>
				<textarea
					rows="4"
					placeholder="记下灵感、待办或结论，保存后直接留在星港继续玩…"
					aria-label="笔记内容"
					data-halo-ops-note-body
					bind:value={noteBody}
				></textarea>

				{#if noteError}<p class="bad" role="alert">{noteError}</p>{/if}
				{#if savedNote}
					<div class="ok-box" role="status" data-halo-ops-note-saved={savedNote.id}>
						<span>✓ 已存入工作区笔记「{savedNote.title}」</span>
						<button
							type="button"
							class="link-btn"
							on:click={() => {
								const id = savedNote?.id;
								onClose();
								if (id) onOpen(`/workspace/notes?item=${encodeURIComponent(id)}`);
							}}
						>
							去笔记页看看 ›
						</button>
					</div>
				{/if}

				<div class="g-acts">
					<button
						type="button"
						class="g-btn is-small is-mint"
						data-halo-ops-note-save
						disabled={noteBusy || !noteBody.trim()}
						on:click={() => void saveNote()}
					>
						{noteBusy ? '正在存…' : '直接存进笔记库'}
					</button>
					<button type="button" class="g-btn is-small" on:click={onClose}>回星港</button>
				</div>
			</div>
		{:else}
			<div class="ops-body" data-halo-ops-pane="memory">
				<textarea
					rows="3"
					placeholder="一句话让 AI 长期记住（偏好、习惯、项目背景等）…"
					aria-label="AI 记忆内容"
					data-halo-ops-mem-input
					bind:value={memText}
				></textarea>
				<label class="pin-check">
					<input type="checkbox" data-halo-ops-mem-pin bind:checked={memPin} />
					<span>置顶这条记忆（每次对话优先带上）</span>
				</label>

				{#if memError}<p class="bad" role="alert">{memError}</p>{/if}
				{#if savedMem}
					<div class="ok-box" role="status" data-halo-ops-mem-saved>
						{#if savedMem.undone}
							<span>已撤回这条记忆。</span>
						{:else}
							<span>✓ 已写入 AI 记忆{savedMem.pinned ? '并置顶' : ''}：「{savedMem.content.slice(0, 36)}{savedMem.content.length > 36 ? '…' : ''}」</span>
							{#if savedMem.id}
								<button type="button" class="link-btn" disabled={memBusy} data-halo-ops-mem-undo on:click={() => void undoMemory()}>
									撤回删除
								</button>
							{/if}
							<button
								type="button"
								class="link-btn"
								on:click={() => {
									onClose();
									onOpen('/settings/account');
								}}
							>
								管理全部记忆 ›
							</button>
						{/if}
					</div>
				{/if}

				<div class="g-acts">
					<button
						type="button"
						class="g-btn is-small is-sky"
						data-halo-ops-mem-save
						disabled={memBusy || !memText.trim()}
						on:click={() => void saveMemory()}
					>
						{memBusy ? '正在记…' : '直接写入 AI 记忆'}
					</button>
					<button type="button" class="g-btn is-small" on:click={onClose}>回星港</button>
				</div>
			</div>
		{/if}
	</div>
</div>

<style>
	.ops-veil {
		z-index: 34;
	}
	.ops-sheet {
		width: min(540px, 100%);
		text-align: left;
		user-select: text;
	}
	.ops-head {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}
	.ops-head img {
		width: 38px;
		height: 38px;
		flex: none;
		padding: 4px;
		border: 2.5px solid var(--ink);
		border-radius: 12px;
		background: #fff4d6;
		object-fit: contain;
	}
	.ops-title {
		flex: 1;
		min-width: 0;
	}
	.ops-title h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.ops-tabs {
		padding: 10px 0 0;
	}
	.ops-body {
		display: grid;
		gap: 9px;
		margin-top: 10px;
	}
	.pills {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.pills button {
		min-height: 34px;
		padding: 0 11px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font-size: 12.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.pills button[aria-pressed='true'] {
		background: var(--gold);
	}
	.pills.is-sub button[aria-pressed='true'] {
		background: #cfeaff;
	}
	.prompt-strip {
		display: grid;
		gap: 4px;
	}
	.prompt-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.prompt-chips button {
		max-width: 100%;
		min-height: 30px;
		padding: 2px 9px;
		overflow: hidden;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: #f1e9ff;
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 750;
		text-overflow: ellipsis;
		white-space: nowrap;
		cursor: pointer;
	}
	.muted {
		display: block;
		color: var(--soft);
	}
	input[type='text'],
	textarea {
		box-sizing: border-box;
		width: 100%;
		padding: 8px 10px;
		border: 2.5px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 16px;
	}
	textarea {
		resize: vertical;
	}
	.pin-check {
		display: inline-flex;
		align-items: center;
		gap: 7px;
		font-size: 13px;
		font-weight: 700;
		cursor: pointer;
	}
	.pin-check input {
		width: 17px;
		height: 17px;
	}
	.ok,
	.ok-box {
		margin: 0;
		padding: 7px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #d9f6e6;
		font-size: 12.5px;
		font-weight: 750;
	}
	.ok-box {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 10px;
	}
	.bad {
		margin: 0;
		padding: 6px 10px;
		border: 2px solid #c6352b;
		border-radius: 10px;
		background: #fff0ee;
		color: #8c1914;
		font-size: 12.5px;
		font-weight: 750;
	}
	.link-btn {
		padding: 2px 3px;
		border: 0;
		background: none;
		color: var(--ink);
		font-size: 12px;
		font-weight: 850;
		text-decoration: underline;
		cursor: pointer;
	}
</style>
