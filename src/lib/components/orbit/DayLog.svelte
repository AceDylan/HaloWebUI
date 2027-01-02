<script lang="ts">
	// 今天的航线: what was really done today as planets on a chart. The lit ones, each with a word of
	// one's own if one likes, go on to the journal page as a draft; nothing is saved from here.
	import { createEventDispatcher, onMount } from 'svelte';
	import { createNewNote } from '$lib/apis/notes';
	import { addJournalEntry, journalSavedText } from '$lib/apis/vault';
	import { user } from '$lib/stores';
	import { doneText, doneThings, leaveForJournal, startOfDay, startOfWeek, type DoneThing } from '$lib/utils/day-done';
	import { formatError } from '$lib/utils/format-error';
	import { artUrl } from './art';
	import { planets } from './cargo-data';
	import { dayLogStreakOf, selectDayLogIds, summarizeDayLog, type DayLogPickMode } from './daylog-summary';
	import { DAYLOG_COINS, takePerk } from './perk';
	import { buildDayLogVaultEntry, defaultNoteTitle } from './port-ops';
	import { dayKey, hash } from './rand';
	import { addToday, change, save } from './save';
	import { buzz, play } from './sfx';
	import { portGo, sheetOpen } from './ui';

	export let owner: string;
	const dispatch = createEventDispatcher<{ close: void }>();
	let week = false;
	let things: DoneThing[] | null = null;
	let lit = new Set<string>();
	let notes: Record<string, string> = {};
	let trouble = '';
	let savingNote = false;
	let savedNote: { id: string; title: string } | null = null;
	let savingVault = false;
	let savedVaultMsg = '';
	let run = 0;
	$: admin = $user?.role === 'admin';

	async function load(whole: boolean) {
		const mine = ++run;
		week = whole;
		things = null;
		trouble = '';
		try {
			const found = await doneThings(localStorage.token, whole ? startOfWeek() : startOfDay());
			if (mine === run) things = found;
		} catch {
			if (mine === run) trouble = '没读到今天做过的事，等会儿再来';
		}
	}
	onMount(() => {
		void load(false);
		const off = sheetOpen(() => dispatch('close'));
		return () => {
			run++;
			off();
		};
	});
	function light(id: string) {
		if (!lit.delete(id)) lit.add(id);
		lit = lit;
		play(lit.has(id) ? 'gem' : 'tap');
		buzz(12);
	}
	$: chosen = (things ?? []).filter((one) => lit.has(one.id));
	$: summary = summarizeDayLog(chosen);
	$: streakInfo = dayLogStreakOf($save);

	function quickPick(mode: DayLogPickMode) {
		if (!things?.length) return;
		lit = selectDayLogIds(things, mode);
		play(mode === 'clear' ? 'tap' : 'gem');
		buzz(12);
	}
	function send() {
		if (!chosen.length) return;
		if (!leaveForJournal(owner, doneText(chosen, notes, week))) return void (trouble = '没能带过去，这台设备的存储满了');
		change((s) => {
			takePerk(s, 'daylog', dayKey(), DAYLOG_COINS);
			addToday(s, 'daylog');
		});
		play('win');
		dispatch('close');
		$portGo?.('/workspace/notes');
	}
	async function saveDirectNote() {
		if (!chosen.length || savingNote) return;
		savingNote = true;
		trouble = '';
		const title = defaultNoteTitle(week ? 'weeklog' : 'daylog');
		try {
			const created = await createNewNote(localStorage.token, {
				title,
				content: doneText(chosen, notes, week),
				meta: { journal: false },
				access_control: {}
			});
			if (!created?.id) throw new Error('未收到笔记保存回执');
			change((s) => {
				takePerk(s, 'daylog', dayKey(), DAYLOG_COINS);
				addToday(s, 'daylog');
			});
			savedNote = { id: created.id, title: created.title || title };
			play('win');
			buzz(28);
		} catch (error) {
			trouble = formatError(error, '没存成笔记，请再点一次');
			play('no');
		} finally {
			savingNote = false;
		}
	}
	async function saveVaultJournal() {
		if (!admin || !chosen.length || savingVault || typeof addJournalEntry !== 'function') return;
		const title = defaultNoteTitle(week ? 'weeklog' : 'daylog');
		const payload = buildDayLogVaultEntry(
			title,
			doneText(chosen, notes, week),
			`${dayKey()}-${week ? 'w' : 'd'}`,
			chosen.map((c) => c.id)
		);
		if (!payload) return;
		savingVault = true;
		trouble = '';
		try {
			const res = await addJournalEntry(localStorage.token, payload);
			change((s) => {
				takePerk(s, 'daylog', dayKey(), DAYLOG_COINS);
				addToday(s, 'daylog');
			});
			savedVaultMsg = typeof journalSavedText === 'function' ? journalSavedText(res) : `已记到 ${res.path}`;
			play('win');
			buzz(28);
		} catch (error) {
			trouble = formatError(error, '没写进 Obsidian 日记，已保留当前选择');
			play('no');
		} finally {
			savingVault = false;
		}
	}
	function keyed(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		dispatch('close');
	}
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="g-veil" on:keydown={keyed}><div class="g-sheet log" role="dialog" aria-label="今天的航线" data-halo-daylog>
	<button type="button" class="g-x close" aria-label="关闭" on:click={() => dispatch('close')}>×</button>
	<h3>{week ? '这周的航线' : '今天的航线'}</h3>
	<p>
		<small>每颗星是一件真做完的事。点亮值得记的，写进日志草稿。</small>
		{#if streakInfo.streak > 0 || streakInfo.days > 0}
			<span class="streak-tag" data-halo-daylog-streak>{streakInfo.streak > 0 ? `连续 ${streakInfo.streak} 天` : `近两周写过 ${streakInfo.days} 天`}</span>
		{/if}
	</p>
	<div class="g-tabs" data-halo-daylog-tabs>
		<button type="button" aria-pressed={!week} data-halo-daylog-scope="day" on:click={() => load(false)}>今天</button>
		<button type="button" aria-pressed={week} data-halo-daylog-scope="week" on:click={() => load(true)}>这周</button>
	</div>
	{#if trouble}<p class="bad" role="alert">{trouble}</p>{/if}
	{#if things?.length}
		<div class="quick" data-halo-daylog-quick>
			<button type="button" class="g-btn is-small" data-halo-daylog-pick="all" on:click={() => quickPick('all')}>全亮</button>
			<button type="button" class="g-btn is-small is-sky" data-halo-daylog-pick="focus" on:click={() => quickPick('focus')}>挑重点</button>
			{#if chosen.length}<button type="button" class="g-btn is-small" data-halo-daylog-pick="clear" on:click={() => quickPick('clear')}>清空</button>{/if}
		</div>
		{#if summary.count > 0}
			<div class="sum-strip" data-halo-daylog-summary>
				<b>已亮 {summary.count} 颗星{#if summary.minutes} · 共 {summary.minutes} 分钟{/if}</b>
				<small>{summary.byKind.map((k) => `${k.by} ×${k.count}`).join(' · ')}</small>
			</div>
		{/if}
		<ul>
			{#each things as one (one.id)}
				<li class:is-lit={lit.has(one.id)}>
					<button type="button" aria-pressed={lit.has(one.id)} on:click={() => light(one.id)}>
						<img src={artUrl(`planet-${hash(one.id) % planets.length}`)} alt="" loading="lazy" />
						<span><b>{one.title}</b><small>{one.by}{one.minutes ? ` · ${one.minutes} 分钟` : ''}</small></span>
					</button>
					{#if lit.has(one.id)}<input type="text" maxlength="200" placeholder="补一句，不补也行" aria-label={`给「${one.title}」补一句`} bind:value={notes[one.id]} />{/if}
				</li>
			{/each}
		</ul>
	{:else if things}<p>{week ? '这周' : '今天'}还没有做完的事，晚点再来。</p>
	{:else if !trouble}<p><small>正在看今天都去了哪…</small></p>{/if}
	{#if savedNote}
		<div class="saved-box" role="status" data-halo-daylog-saved={savedNote.id}>
			<span>✓ 已直接存进工作区笔记「{savedNote.title}」</span>
			<button
				type="button"
				class="g-btn is-small"
				on:click={() => {
					const id = savedNote?.id;
					dispatch('close');
					if (id) $portGo?.(`/workspace/notes?item=${encodeURIComponent(id)}`);
				}}
			>
				去看看
			</button>
		</div>
	{/if}
	{#if savedVaultMsg}
		<div class="saved-box" role="status" data-halo-daylog-vault-saved>
			<span>✓ {savedVaultMsg}</span>
		</div>
	{/if}
	<div class="g-acts">
		{#if admin}
			<button
				type="button"
				class="g-btn is-sky"
				disabled={!chosen.length || savingVault || savingNote}
				on:click={() => void saveVaultJournal()}
				data-halo-daylog-vault-journal
			>
				{savingVault ? '正在写入…' : `写进 Obsidian 日记${chosen.length ? `（${chosen.length}）` : ''}`}
			</button>
		{/if}
		<button type="button" class="g-btn is-mint" disabled={!chosen.length || savingNote || savingVault} on:click={() => void saveDirectNote()} data-halo-daylog-save-note>
			{savingNote ? '正在存…' : `直接存成笔记${chosen.length ? `（${chosen.length}）` : ''}`}
		</button>
		<button type="button" class="g-btn is-gold" disabled={!chosen.length || savingNote || savingVault} on:click={send} data-halo-daylog-send>写进日志{chosen.length ? `（${chosen.length}）` : ''}</button>
	</div>
</div></div>

<style>
	.log {
		position: relative;
	}
	.close {
		position: absolute;
		top: 8px;
		right: 8px;
	}
	ul {
		display: grid;
		gap: 7px;
		max-height: 52dvh;
		margin: 10px 0 0;
		padding: 2px;
		overflow: auto;
		list-style: none;
		text-align: left;
	}
	li {
		border: 2px solid var(--ink);
		border-radius: 14px;
		background: #e7e3f2;
	}
	li.is-lit {
		background: #fff3c4;
	}
	li button {
		display: flex;
		align-items: center;
		gap: 9px;
		width: 100%;
		min-height: 48px;
		padding: 5px 10px;
		border: 0;
		background: none;
		color: inherit;
		font: inherit;
		text-align: left;
		cursor: pointer;
	}
	li img {
		flex: none;
		width: 36px;
		filter: grayscale(0.9) brightness(0.75);
	}
	li.is-lit img {
		filter: drop-shadow(0 0 5px #ffc83d);
	}
	li b,
	li small {
		display: block;
		overflow-wrap: anywhere;
	}
	input {
		box-sizing: border-box;
		width: calc(100% - 20px);
		margin: 0 10px 9px;
		padding: 7px 9px;
		border: 2px solid var(--soft);
		border-radius: 10px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 16px;
	}
	.streak-tag {
		display: inline-block;
		margin-left: 6px;
		padding: 1px 8px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-size: 11.5px;
		font-weight: 850;
	}
	.quick {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 6px;
		margin-top: 8px;
	}
	.sum-strip {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 4px 10px;
		margin-top: 8px;
		padding: 6px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #fff6d6;
		font-size: 12.5px;
		text-align: left;
	}
	.bad {
		color: #b3261e;
		font-weight: 700;
	}
	.saved-box {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-top: 10px;
		padding: 7px 10px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #d9f6e6;
		font-size: 12.5px;
		font-weight: 750;
		text-align: left;
	}
</style>
