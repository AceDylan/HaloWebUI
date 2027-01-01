<script lang="ts">
	// 后台出错 · 星舰急诊室 (HermesErrorRecovery.svelte):
	// Classifies a failed Hermes reply's error text, recommends the safest recovery move,
	// and awards a consolation salvage perk when the user clicks recover. Never auto-retries.
	import { onMount } from 'svelte';
	import { artUrl } from './art';
	import {
		claimMedicReward,
		diagnoseHermesError,
		medicRewarded
	} from './fault-doctor';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let errorText = '';
	export let messageId = '';
	export let owner = '';
	export let recovered = false;

	let ready = false;
	let paid = 0;
	let settled = false;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	$: diag = diagnoseHermesError(errorText);
	$: key = messageId || `err:${errorText.slice(0, 40)}`;
	$: rewarded = medicRewarded($save, key);

	$: if (ready && owner && recovered && !settled && !rewarded) {
		settled = true;
		let earned = 0;
		change((s) => {
			earned = claimMedicReward(s, key, diag.kind);
		});
		paid = earned;
		setMuted($save.pref.mute === true);
		play(earned ? 'coin' : 'snap');
		buzz(16);
	}
</script>

{#if ready}
	<div
		class="fd-card not-prose halo-own-size"
		data-fault-kind={diag.kind}
		aria-label="星舰急诊诊断"
		data-halo-fault-doctor={diag.kind}
	>
		<img class="fd-icon" src={artUrl('icon-hammer')} alt="" />
		<div class="fd-body">
			<div class="fd-top">
				<b>{diag.badge} 星舰急诊 · {diag.title}</b>
				<span class="fd-rec" data-halo-fault-rec={diag.recommended}>
					{diag.recommended === 'switch'
						? '推荐：换模型重试'
						: diag.recommended === 'fresh'
							? '推荐：换大窗口或新对话'
							: '推荐：直接继续'}
				</span>
				{#if paid}
					<em class="fd-coin" role="status" data-halo-fault-paid>排障补贴 +{paid} 星币</em>
				{/if}
			</div>
			<small>{diag.summary} {diag.actionHint}</small>
		</div>
	</div>
{/if}

<style>
	.fd-card {
		display: flex;
		align-items: flex-start;
		gap: 8px;
		margin: 4px 0 6px;
		padding: 7px 10px;
		border-radius: 12px;
		background: linear-gradient(135deg, rgba(255, 251, 235, 0.92), rgba(254, 242, 242, 0.72));
		box-shadow: inset 0 0 0 1px rgba(217, 119, 6, 0.28);
		font-size: 12px;
	}
	:global(.dark) .fd-card {
		background: linear-gradient(135deg, rgba(146, 64, 14, 0.22), rgba(127, 29, 29, 0.16));
		box-shadow: inset 0 0 0 1px rgba(251, 191, 36, 0.25);
	}
	.fd-icon {
		width: 24px;
		height: 24px;
		flex: none;
		margin-top: 1px;
		object-fit: contain;
	}
	.fd-body {
		display: flex;
		flex-direction: column;
		gap: 3px;
		min-width: 0;
		flex: 1;
	}
	.fd-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.fd-top b {
		font-size: 12.5px;
		font-weight: 800;
	}
	.fd-rec {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(255, 200, 61, 0.32);
		color: #2a1440;
		font-size: 11px;
		font-weight: 800;
	}
	:global(.dark) .fd-rec {
		background: rgba(255, 200, 61, 0.22);
		color: #fde68a;
	}
	.fd-coin {
		padding: 0 6px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-style: normal;
		font-size: 11px;
		font-weight: 800;
	}
	.fd-body small {
		font-size: 11.5px;
		line-height: 1.4;
		color: var(--color-gray-600, #4b5563);
	}
	:global(.dark) .fd-body small {
		color: var(--color-gray-300, #d1d5db);
	}
</style>
