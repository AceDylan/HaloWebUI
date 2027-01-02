<script lang="ts">
	/**
	 * 阅后即焚: write it, get a link that opens once within ten minutes. The text is encrypted here
	 * and is never kept: not in a draft, not in storage, and the box is emptied once the link exists.
	 */
	import { onDestroy } from 'svelte';
	import Eye from 'lucide-svelte/icons/eye';
	import Flame from 'lucide-svelte/icons/flame';
	import KeyRound from 'lucide-svelte/icons/key-round';
	import LockKeyhole from 'lucide-svelte/icons/lock-keyhole';
	import Timer from 'lucide-svelte/icons/timer';
	import { toast } from 'svelte-sonner';
	import { createBurnNote, discardBurnNote, peekBurnNote } from '$lib/apis/burn';
	import { MAX_TEXT_BYTES, seal, textBytes } from '$lib/utils/burn-crypto';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { formatError } from '$lib/utils/format-error';
	import { madeResult, takeSecret } from '$lib/components/toolbox/shared';
	import { createReloadHold } from '$lib/utils/reload-hold';

	const CHECK_MS = 5000;

	// 密码生成's 发给别人 brings one along
	let text = takeSecret();
	let passphrase = '';
	let busy = false;
	let made: { id: string; link: string; expiresAt: number; locked: boolean } | null = null;
	let state: 'waiting' | 'gone' | 'expired' | 'destroyed' = 'waiting';
	let now = Date.now();
	let clock: ReturnType<typeof setInterval> | undefined;
	let checkedAt = 0;

	const hold = createReloadHold();
	$: tooLong = textBytes(text) > MAX_TEXT_BYTES;
	$: hold.set(!!text.trim() || (!!made && state === 'waiting'));
	$: left = made ? Math.max(0, Math.ceil((made.expiresAt - now) / 1000)) : 0;

	const stop = () => clearInterval(clock);
	onDestroy(() => {
		stop();
		hold.set(false);
	});

	const settle = (next: typeof state) => {
		state = next;
		stop();
	};

	const tick = async () => {
		now = Date.now();
		if (!made || state !== 'waiting') return;
		if (now >= made.expiresAt) return settle('expired');
		if (document.hidden || now - checkedAt < CHECK_MS) return;
		checkedAt = now;
		const id = made.id;
		const found = await peekBurnNote(id).catch(() => null);
		if (found && !found.available && made?.id === id && state === 'waiting') {
			settle(Date.now() >= made.expiresAt ? 'expired' : 'gone');
		}
	};

	const copy = async () => {
		if (!made) return;
		if (await copyToClipboard(made.link)) toast.success('链接已复制');
		else toast.error('复制失败，请长按链接手动复制');
	};

	const create = async () => {
		if (busy || !text.trim() || tooLong) return;
		busy = true;
		try {
			const { fragment, ...sealed } = await seal(text, passphrase);
			const note = await createBurnNote(localStorage.token, sealed);
			made = {
				id: note.id,
				link: `${window.location.origin}/burn/${note.id}#${fragment}`,
				expiresAt: note.expires_at,
				locked: !!passphrase
			};
			text = '';
			passphrase = '';
			state = 'waiting';
			madeResult();
			now = checkedAt = Date.now();
			stop();
			clock = setInterval(tick, 1000);
		} catch (error) {
			toast.error(formatError(error) || '没有生成，请再试一次');
		} finally {
			busy = false;
		}
	};

	const destroy = async () => {
		if (!made) return;
		try {
			const done = await discardBurnNote(localStorage.token, made.id);
			settle(done ? 'destroyed' : 'gone');
		} catch (error) {
			toast.error(formatError(error));
		}
	};

	const again = () => {
		stop();
		made = null;
	};
</script>

<div class="lk-page">
	<div class="lk-grid">
		<section class="workspace-section lk-sheet" aria-label="阅后即焚" data-burn-composer>
			{#if made}
				<div class="flex flex-col gap-3" data-burn-link={state}>
					{#if state === 'waiting'}
						<p class="font-medium" role="status">
							链接好了，<span class="lk-count"
								>{Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</span
							> 后销毁
						</p>
						<input
							class="lk-out"
							aria-label="一次性链接"
							readonly
							value={made.link}
							on:focus={(event) => event.currentTarget.select()}
						/>
						<p class="lk-note">
							{made.locked ? '口令请换个渠道告诉对方。' : ''}别自己点开查看，看一次就没了。
						</p>
						<div class="lk-foot">
							<button type="button" class="workspace-chip is-start" on:click={again}>再发一条</button>
							<button type="button" class="workspace-secondary-button" on:click={destroy}
								>立即销毁</button
							>
							<button type="button" class="workspace-primary-button" on:click={copy}
								>复制链接</button
							>
						</div>
					{:else}
						<div class="lk-end">
							<Flame class="size-5" strokeWidth={1.75} aria-hidden="true" />
							<p class="font-medium" role="status">
								{state === 'gone'
									? '内容已销毁：对方看过了'
									: state === 'expired'
										? '内容已销毁：10 分钟到了'
										: '内容已销毁，链接打不开了'}
							</p>
							{#if state === 'gone'}
								<p class="lk-note">如果对方说没看到，可能是别人先点开了，请更换里面的密码。</p>
							{/if}
							<button type="button" class="workspace-chip mt-2" on:click={again}>再发一条</button>
						</div>
					{/if}
				</div>
			{:else}
				<textarea
					class="lk-text is-tall is-code"
					rows="7"
					aria-label="要发送的内容"
					placeholder="密码、API Key、.env 配置…"
					autocomplete="off"
					spellcheck="false"
					bind:value={text}
				></textarea>
				{#if tooLong}
					<p role="alert" class="text-xs text-amber-700 dark:text-amber-300">
						内容太长，最多约 200 KB。
					</p>
				{/if}
				<div class="lk-foot">
					<div class="lk-pass">
						<KeyRound class="size-3.5" strokeWidth={2} aria-hidden="true" />
						<input
							class="workspace-field"
							aria-label="口令"
							placeholder="口令（可不填）"
							autocomplete="off"
							maxlength="200"
							bind:value={passphrase}
						/>
					</div>
					<button
						type="button"
						class="workspace-primary-button"
						disabled={busy || !text.trim() || tooLong}
						on:click={create}>{busy ? '正在加密…' : '生成链接'}</button
					>
				</div>
			{/if}
		</section>

		<aside class="workspace-section" aria-label="怎么保密">
			<ul class="lk-facts">
				<li class="lk-fact">
					<LockKeyhole class="size-4" strokeWidth={2} aria-hidden="true" /><strong>浏览器里加密</strong>
					<p class="lk-note">在你的浏览器里加密，服务器看不到内容。</p>
				</li>
				<li class="lk-fact">
					<Eye class="size-4" strokeWidth={2} aria-hidden="true" /><strong>只能看一次</strong>
					<p class="lk-note">对方不用登录，看过就销毁。</p>
				</li>
				<li class="lk-fact">
					<Timer class="size-4" strokeWidth={2} aria-hidden="true" /><strong>最多留 10 分钟</strong>
					<p class="lk-note">没人看，到时间也会销毁。</p>
				</li>
			</ul>
		</aside>
	</div>
</div>
