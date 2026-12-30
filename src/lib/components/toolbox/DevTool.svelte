<script lang="ts">
	/** JSON 与编码: formatting, encodings, what a JWT says, and hashes. */
	import { onDestroy } from 'svelte';
	import { formatFileSize } from '$lib/utils';
	import { createReloadHold } from '$lib/utils/reload-hold';
	import {
		CODECS,
		JsonError,
		decode,
		decodeJwt,
		encode,
		formatJson,
		hashes,
		textBytes,
		type Codec,
		type JsonProblem,
		type Jwt
	} from '$lib/utils/toolbox/codec';
	import { clockText, fromNow } from '$lib/utils/toolbox/dates';
	import FileDrop from './FileDrop.svelte';
	import Seg from './Seg.svelte';
	import { copyText } from './shared';

	const MAX_HASH = 1024 * 1024 * 1024;

	let mode: Input['mode'] = 'json';
	let text = '';
	let shape: Input['shape'] = 'pretty';
	let codec: Codec = 'base64';
	let direction: Input['direction'] = 'decode';
	let file: File | null = null;
	let expected = '';

	let output = '';
	let error = '';
	let problem: JsonProblem | null = null;
	let jwt: Jwt | null = null;
	let sums: { name: string; hex: string }[] = [];
	let busy = false;

	type Input = {
		mode: 'json' | 'code' | 'jwt' | 'hash';
		text: string;
		shape: 'pretty' | 'compact' | 'yaml';
		codec: Codec;
		direction: 'encode' | 'decode';
		file: File | null;
	};
	let seq = 0;
	const work = async ({ mode, text, shape, codec, direction, file }: Input) => {
		const mine = ++seq;
		const next = {
			output: '',
			error: '',
			problem: null as JsonProblem | null,
			jwt: null as Jwt | null,
			sums: [] as typeof sums
		};
		const source = mode === 'hash' ? file : null;
		try {
			if (source || text.trim()) {
				if (mode === 'json') {
					if (shape === 'yaml') {
						const checked = formatJson(text, '');
						const { parseDocument } = await import('yaml');
						// JSON is YAML: read as such, a 19-digit id is not rounded
						const doc = parseDocument(checked, { intAsBigInt: true });
						const { visit } = await import('yaml');
						visit(doc, {
							Collection: (_key, node) => void (node.flow = false),
							Scalar: (_key, node) => void (node.type = undefined)
						});
						next.output = doc.toString({ lineWidth: 0 });
					} else next.output = formatJson(text, shape === 'pretty' ? '  ' : '');
				} else if (mode === 'code') {
					next.output = direction === 'encode' ? encode(text, codec) : await decode(text, codec);
				} else if (mode === 'jwt') {
					next.jwt = decodeJwt(text);
				} else {
					if (source && source.size > MAX_HASH) throw new Error('文件超过 1 GB，浏览器算不了');
					busy = !!source;
					next.sums = await hashes(source ? await source.arrayBuffer() : textBytes(text));
				}
			}
		} catch (e) {
			if (e instanceof JsonError) next.problem = e.problem;
			else next.error = (e as Error).message;
		}
		if (mine !== seq) return;
		busy = false;
		({ output, error, problem, jwt, sums } = next);
	};
	$: void work({ mode, text, shape, codec, direction, file });

	$: wanted = expected.trim().toLowerCase();
	$: match = wanted ? sums.find((sum) => sum.hex === wanted) : undefined;

	const PLACEHOLDER = {
		json: '贴一段 JSON',
		code: '贴要转换的内容',
		jwt: '贴一个 JWT（eyJ 开头，中间有两个点）',
		hash: '贴一段文字，或选一个文件'
	};

	const hold = createReloadHold();
	$: hold.set(!!text.trim() || !!file);
	onDestroy(() => hold.set(false));
</script>

<div class="lk-page">
	<div class="tb-cols is-even">
		<section class="workspace-section lk-sheet" aria-label="输入">
			<Seg
				label="做什么"
				bind:value={mode}
				options={[
					{ value: 'json', label: 'JSON' },
					{ value: 'code', label: '编码' },
					{ value: 'jwt', label: 'JWT' },
					{ value: 'hash', label: '哈希' }
				]}
			/>
			{#if mode === 'hash' && file}
				<div class="tb-row">
					<div class="is-main">
						<p class="truncate font-medium">{file.name}</p>
						<p class="lk-note">{formatFileSize(file.size)}</p>
					</div>
					<button type="button" class="workspace-chip" on:click={() => (file = null)}>移除</button>
				</div>
			{:else}
				<textarea
					class="lk-text is-tall is-code"
					rows="9"
					aria-label="输入"
					placeholder={PLACEHOLDER[mode]}
					autocapitalize="off"
					autocomplete="off"
					spellcheck="false"
					bind:value={text}
				></textarea>
			{/if}
			<div class="lk-foot !justify-start">
				<div class="tb-chips">
					{#if mode === 'json'}
						<Seg
							label="整理成"
							bind:value={shape}
							options={[
								{ value: 'pretty', label: '展开' },
								{ value: 'compact', label: '压成一行' },
								{ value: 'yaml', label: 'YAML' }
							]}
						/>
					{:else if mode === 'code'}
						<Seg label="哪种编码" bind:value={codec} options={CODECS} />
						<Seg
							label="方向"
							bind:value={direction}
							options={[
								{ value: 'decode', label: '解码' },
								{ value: 'encode', label: '编码' }
							]}
						/>
					{:else if mode === 'hash'}
						<FileDrop
							compact
							accept=""
							label="选择文件"
							on:files={(event) => (file = event.detail[0])}
						/>
					{/if}
					{#if text && !(mode === 'hash' && file)}
						<button type="button" class="workspace-chip" on:click={() => (text = '')}>清空</button>
					{/if}
				</div>
			</div>
		</section>

		<section class="workspace-section lk-sheet" aria-label="结果" data-tool-dev>
			{#if problem}
				<p class="font-medium" role="status">
					第 {problem.line} 行第 {problem.column} 个字符：{problem.message}
				</p>
				{#if problem.excerpt}<p class="tb-mono tb-error">…{problem.excerpt}…</p>{/if}
			{:else if error}
				<p class="tb-error" role="status">{error}</p>
			{:else if jwt}
				{#if jwt.times.length}
					<dl class="tb-facts">
						{#each jwt.times as time (time.label)}
							<div class="tb-fact">
								<dt>{time.label}</dt>
								<dd>{clockText(time.at, 'Asia/Shanghai')}（{fromNow(time.at, Date.now())}）</dd>
							</div>
						{/each}
					</dl>
				{/if}
				<pre class="tb-out tb-mono">{JSON.stringify(jwt.payload, null, 2)}</pre>
				<pre class="tb-out tb-mono opacity-60">{JSON.stringify(jwt.header, null, 2)}</pre>
				<div class="lk-foot">
					<p class="lk-note is-start">只是读出内容，没有验证签名。时间是北京时间。</p>
					<button
						type="button"
						class="workspace-primary-button"
						on:click={() => copyText(JSON.stringify(jwt?.payload, null, 2))}>复制内容</button
					>
				</div>
			{:else if sums.length}
				<dl class="tb-facts">
					{#each sums as sum (sum.name)}
						<div class="tb-fact">
							<dt>{sum.name}</dt>
							<dd>
								<button
									type="button"
									class="tb-mono"
									title="点一下复制"
									on:click={() => copyText(sum.hex, sum.name + ' ')}>{sum.hex}</button
								>
							</dd>
						</div>
					{/each}
				</dl>
				<div class="tb-option is-wide">
					<label for="tb-expected">和官网给的比一比</label>
					<input
						id="tb-expected"
						class="workspace-field tb-mono"
						placeholder="贴上官网写的哈希"
						autocomplete="off"
						bind:value={expected}
					/>
				</div>
				{#if wanted}
					<p class={match ? 'font-medium' : 'tb-error'} role="status">
						{match ? `一致，${match.name} 对得上` : '不一致，文件可能不完整或被改过'}
					</p>
				{/if}
			{:else if output}
				<pre class="tb-out tb-mono" data-tool-output>{output}</pre>
				<div class="lk-foot">
					<button type="button" class="workspace-primary-button" on:click={() => copyText(output)}
						>复制</button
					>
				</div>
			{:else}
				<div class="lk-end">
					<p class="lk-note">{busy ? '正在计算…' : '结果会出现在这里，内容不会上传'}</p>
				</div>
			{/if}
		</section>
	</div>
</div>
