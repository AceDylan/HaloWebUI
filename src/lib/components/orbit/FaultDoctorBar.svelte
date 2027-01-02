<script lang="ts">
	// 后台出错 · 星舰急诊室 (HermesErrorRecovery.svelte):
	// Classifies a failed Hermes reply's error text, recommends the safest recovery move,
	// and awards a consolation salvage perk when the user clicks recover. Never auto-retries.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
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

{#if ready && !$offPlays.has('fault-doctor')}
	<div
		class="plb is-row not-prose halo-own-size"
		data-fault-kind={diag.kind}
		aria-label="星舰急诊诊断"
		data-halo-fault-doctor={diag.kind}
	>
		<img class="plb-icon" src={artUrl('icon-hammer')} alt="" />
		<div class="plb-text">
			<div class="plb-line">
				<b>星舰急诊 · {diag.title}</b>
				<span class="plb-tag is-warn" data-halo-fault-rec={diag.recommended}>
					{diag.recommended === 'switch'
						? '推荐：换模型重试'
						: diag.recommended === 'fresh'
							? '推荐：换大窗口或新对话'
							: '推荐：直接继续'}
				</span>
				{#if paid}
					<em class="plb-coin" role="status" data-halo-fault-paid>排障补贴 +{paid} 星币</em>
				{/if}
			</div>
			<small>{diag.summary} {diag.actionHint}</small>
		</div>
		<button
			type="button"
			class="plb-btn"
			data-halo-fault-open-gate
			title="进星港星门讨伐查看近期网关故障与线路修复"
			on:click={() => void launch('gate')}
		>
			星门讨伐 ›
		</button>
		<PlayOff id="fault-doctor" />
	</div>
{/if}
