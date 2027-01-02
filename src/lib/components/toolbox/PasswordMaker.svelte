<script lang="ts">
	/** 密码生成: random here, kept nowhere; 发给别人 hands it to 阅后即焚. */
	import { goto } from '$app/navigation';
	import RefreshCw from 'lucide-svelte/icons/refresh-cw';
	import {
		pinCode,
		randomPassword,
		secretKey,
		spokenPassword,
		strength,
		type KeyKind,
		type Secret
	} from '$lib/utils/toolbox/password';
	import { toolHref } from '$lib/utils/toolbox/tools';
	import Seg from './Seg.svelte';
	import { copyText, handSecret, madeResult } from './shared';

	let kind: 'random' | 'spoken' | 'pin' | 'key' = 'random';
	let length = 16;
	let words = 3;
	let pin = 6;
	let key: KeyKind = 'hex';
	let use = { upper: true, digits: true, symbols: true, clear: true };
	const USES: { key: keyof typeof use; label: string }[] = [
		{ key: 'upper', label: '大写字母' },
		{ key: 'digits', label: '数字' },
		{ key: 'symbols', label: '符号' },
		{ key: 'clear', label: '不用易混字符' }
	];

	let list: Secret[] = [];
	$: choice = { kind, length, words, pin, key, use };
	const make = ({ kind, length, words, pin, key, use }: typeof choice) => {
		const one = () =>
			kind === 'random'
				? randomPassword({ length, ...use })
				: kind === 'spoken'
					? spokenPassword(words)
					: kind === 'pin'
						? pinCode(pin)
						: secretKey(key);
		list = Array.from({ length: 4 }, one);
	};
	$: make(choice);
	$: [first, ...others] = list;
	$: rating = strength(first.bits);

	const send = () => {
		handSecret(first.text);
		madeResult();
		goto(toolHref('burn'));
	};
</script>

<div class="lk-page">
	<div class="tb-cols">
		<section class="workspace-section lk-sheet" aria-label="密码设置">
			<Seg
				label="哪一种"
				bind:value={kind}
				options={[
					{ value: 'random', label: '随机' },
					{ value: 'spoken', label: '好记' },
					{ value: 'pin', label: 'PIN' },
					{ value: 'key', label: '密钥' }
				]}
			/>
			<div class="tb-options">
				{#if kind === 'random'}
					<div class="tb-option is-wide">
						<label for="tb-length">长度 <output>{length} 位</output></label>
						<input
							id="tb-length"
							class="tb-range"
							type="range"
							min="8"
							max="40"
							bind:value={length}
						/>
					</div>
					<div class="tb-option is-wide">
						<span>包含</span>
						<div class="tb-chips">
							{#each USES as one (one.key)}
								<button
									type="button"
									class="workspace-chip"
									aria-pressed={use[one.key]}
									on:click={() => (use = { ...use, [one.key]: !use[one.key] })}>{one.label}</button
								>
							{/each}
						</div>
					</div>
				{:else if kind === 'spoken'}
					<div class="tb-option is-wide">
						<label for="tb-words">词数 <output>{words}</output></label>
						<input id="tb-words" class="tb-range" type="range" min="2" max="6" bind:value={words} />
					</div>
				{:else if kind === 'pin'}
					<div class="tb-option">
						<span>位数</span>
						<Seg
							label="位数"
							bind:value={pin}
							options={[4, 6, 8].map((n) => ({ value: n, label: `${n} 位` }))}
						/>
					</div>
				{:else}
					<div class="tb-option">
						<span>格式</span>
						<Seg
							label="格式"
							bind:value={key}
							options={[
								{ value: 'hex', label: '十六进制' },
								{ value: 'base64', label: 'Base64' },
								{ value: 'uuid', label: 'UUID' }
							]}
						/>
					</div>
				{/if}
			</div>
			<p class="lk-note">
				{kind === 'random'
					? '易混字符是 0 O o 1 l I，手抄或念给别人时容易认错。'
					: kind === 'spoken'
						? '用拼音拼成，念得出来，电视和手机上也好输入。'
						: kind === 'pin'
							? '只适合锁屏、门锁这类输错几次就锁住的地方。'
							: '256 位随机数（UUID 是 122 位），适合当 API Key 或 .env 里的密钥。'}
			</p>
		</section>

		<section class="workspace-section lk-sheet" aria-label="生成的密码" data-tool-password>
			<p class="result tb-mono" data-tool-output>{first.text}</p>
			<div class="meter" data-level={rating.level} aria-hidden="true">
				{#each [0, 1, 2, 3] as step}<span class:is-on={step <= rating.level}></span>{/each}
			</div>
			<p class="lk-note" role="status">
				<strong class="font-semibold">{rating.label}</strong>（{Math.floor(first.bits)} 位强度），{rating.hint}
			</p>
			<div class="lk-foot">
				<button type="button" class="workspace-chip is-start" on:click={() => make(choice)}
					><RefreshCw class="size-3.5" aria-hidden="true" />换一批</button
				>
				<button type="button" class="workspace-secondary-button" on:click={send}>发给别人</button>
				<button type="button" class="workspace-primary-button" on:click={() => copyText(first.text)}
					>复制</button
				>
			</div>
			<div>
				<p class="lk-note">这几个也可以，点一下复制</p>
				<div class="tb-facts">
					{#each others as other}
						<div class="tb-fact !justify-start">
							<button type="button" class="tb-mono !text-left" on:click={() => copyText(other.text)}
								>{other.text}</button
							>
						</div>
					{/each}
				</div>
			</div>
		</section>
	</div>
</div>

<style>
	.result {
		padding: 1rem;
		border: 1px solid color-mix(in oklab, var(--lk-accent) 35%, var(--surface-border));
		border-radius: 0.875rem;
		background: color-mix(in oklab, var(--lk-accent) 5%, transparent);
		font-size: 1.125rem;
		overflow-wrap: anywhere;
		user-select: all;
	}
	.meter {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: 0.375rem;
	}
	.meter span {
		height: 0.25rem;
		border-radius: 1rem;
		background: rgb(127 127 127 / 0.2);
	}
	.meter .is-on {
		background: #22a06b;
	}
	.meter[data-level='0'] .is-on {
		background: #dc4c3f;
	}
	.meter[data-level='1'] .is-on {
		background: #d9952b;
	}
</style>
