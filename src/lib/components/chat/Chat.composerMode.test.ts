import { readFileSync } from 'node:fs';
import { parse, preprocess } from 'svelte/compiler';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
	dispatchForModel,
	findHermesContinuation,
	hermesOptionsForMessage,
	hermesOptionsToKeep,
	hermesRunOptionsForRequest,
	isModeDispatch,
	modeOptionsForMessage,
	modeOptionsForRequest
} from '$lib/utils/hermes';

// The composer's 方式 (精答 / 讨论 / 协作) with a model other than Hermes, run out of the real
// Chat.svelte (same technique as Chat.hermesContinuation.test.ts): before, a message to any other
// model never carried a dispatch, so the only way to ask another way was a jump to a workbench
// page that only prefilled it.

let code: string;
let instance: any;
let template: any;

beforeAll(async () => {
	const filename = process.env.HALO_CHAT_COMPONENT_SOURCE ?? 'src/lib/components/chat/Chat.svelte';
	({ code } = await preprocess(readFileSync(filename, 'utf8'), vitePreprocess(), { filename }));
	const ast = parse(code);
	instance = ast.instance!.content;
	template = ast.html;
});

const walk = (node: any, visit: (node: any) => void) => {
	if (!node || typeof node !== 'object') return;
	visit(node);
	for (const value of Object.values(node)) {
		if (Array.isArray(value)) value.forEach((child) => walk(child, visit));
		else if (value && typeof value === 'object' && (value as any).type) walk(value, visit);
	}
};
const sourceOf = (node: any) => code.slice(node.start, node.end);
const declarator = (name: string) => {
	let found: any = null;
	walk(instance, (node) => {
		if (!found && node.type === 'VariableDeclarator' && node.id?.name === name) found = node;
	});
	if (!found) throw new Error(`Chat.svelte no longer declares ${name}`);
	return found;
};
// `$: name = …` and the `$: { … }` block that mentions `marker`.
const reactive = (marker: string) => {
	const found = instance.body.find(
		(node: any) => node.type === 'LabeledStatement' && sourceOf(node.body).includes(marker)
	);
	if (!found) throw new Error(`Chat.svelte has no reactive statement with ${marker}`);
	return sourceOf(found.body);
};

const run = (source: string, store: Record<string, any>, expression = true) => {
	const context = new Proxy(store, {
		has: (target, key) => typeof key === 'string' && (key in target || !(key in globalThis)),
		get: (target, key) => (typeof key === 'string' && key in target ? target[key] : vi.fn()),
		set: (target, key, value) => {
			target[key as string] = value;
			return true;
		}
	});
	return new Function(
		'context',
		expression ? `with (context) { return (${source}); }` : `with (context) { ${source} }`
	)(context);
};

const helpers = {
	dispatchForModel,
	findHermesContinuation,
	hermesOptionsForMessage,
	hermesOptionsToKeep,
	hermesRunOptionsForRequest,
	isModeDispatch,
	modeOptionsForMessage,
	modeOptionsForRequest
};

describe('takeHermesOptionsForMessage with a model other than Hermes', () => {
	const composer = (dispatch: string, modeBlockedReason = '') => {
		const store: Record<string, any> = {
			...helpers,
			showHermesOptions: false,
			modeBlockedReason,
			hermesOptions: { dispatch, model: 'gpt-chat', provider: 'custom' },
			history: { currentId: null, messages: {} }
		};
		const take = run(sourceOf(declarator('takeHermesOptionsForMessage').init), store);
		return { store, take };
	};

	it.each(['answer', 'discuss', 'team'])('sends %s as the dispatch alone, then goes back to 直接', (dispatch) => {
		const { store, take } = composer(dispatch);
		expect(take('租房押金多久退？')).toEqual({ dispatch, model: '', provider: '' });
		// the Hermes model picked earlier stays for the chat; the 方式 was for this message
		expect(store.hermesOptions).toEqual({ dispatch: '', model: 'gpt-chat', provider: 'custom' });
	});

	it.each(['auto', 'codex', 'officlaude', 'hermes', ''])('sends nothing for %s', (dispatch) => {
		const { store, take } = composer(dispatch);
		expect(take('x')).toBeNull();
		expect(store.hermesOptions.dispatch).toBe('');
	});

	it('leaves a message that starts with a command alone', () => {
		const { store, take } = composer('answer');
		expect(take('/model gpt-5')).toBeNull();
		expect(store.hermesOptions.dispatch).toBe('');
	});

	it('sends nothing in a temporary chat or with models side by side', () => {
		const { take } = composer('discuss', '并排多个模型时只能直接回答');
		expect(take('x')).toBeNull();
	});

	it('with Hermes, sends what it always did', () => {
		const store: Record<string, any> = {
			...helpers,
			showHermesOptions: true,
			modeBlockedReason: '',
			hermesOptions: { dispatch: 'codex', model: 'gpt-chat', provider: 'custom' },
			history: { currentId: null, messages: {} }
		};
		const take = run(sourceOf(declarator('takeHermesOptionsForMessage').init), store);
		expect(take('修一下登录')).toEqual({ dispatch: 'codex', model: 'gpt-chat', provider: 'custom' });
		expect(store.hermesOptions.dispatch).toBe('');
	});
});

describe('the request a reply is generated with', () => {
	const requestOptions = (hermesRequest: boolean, replyHermesOptions: any) =>
		run(sourceOf(declarator('requestHermesOptions').init), {
			...helpers,
			hermesRequest,
			replyHermesOptions
		});

	it('carries only 精答 / 讨论 / 协作 to another model, as {dispatch}', () => {
		expect(requestOptions(false, { dispatch: 'answer', model: '', provider: '' })).toEqual({
			dispatch: 'answer'
		});
		expect(requestOptions(false, { dispatch: 'codex', model: 'gpt-chat', provider: 'x' })).toBeNull();
		expect(requestOptions(false, { dispatch: 'auto', model: '', provider: '' })).toBeNull();
		expect(requestOptions(false, { dispatch: '', model: 'gpt-chat', provider: 'x' })).toBeNull();
	});

	it('carries every choice to Hermes, as before', () => {
		expect(requestOptions(true, { dispatch: 'codex', model: 'gpt-chat', provider: 'x' })).toEqual({
			dispatch: 'codex',
			model: 'gpt-chat',
			provider: 'x'
		});
		expect(requestOptions(true, { dispatch: '', model: '', provider: '' })).toBeNull();
	});
});

describe('the composer when the model or the chat changes', () => {
	const settle = (store: Record<string, any>) => {
		// in the order Svelte runs them: the reason first, then what the dispatch still means
		run(reactive('modeBlockedReason ='), store, false);
		run(reactive('dispatchForModel('), store, false);
		return store;
	};
	const state = (dispatch: string, extra: Record<string, any> = {}) =>
		settle({
			...helpers,
			showHermesOptions: false,
			$temporaryChatEnabled: false,
			selectedModels: ['gpt-chat'],
			modeBlockedReason: '',
			hermesOptions: { dispatch, model: 'm', provider: 'p' },
			...extra
		});

	it('off Hermes, a runner, 自动 or "Hermes 自己" goes back to 直接; 精答 / 讨论 / 协作 stay', () => {
		for (const dispatch of ['codex', 'reclaude', 'auto', 'hermes']) {
			expect(state(dispatch).hermesOptions).toEqual({ dispatch: '', model: 'm', provider: 'p' });
		}
		for (const dispatch of ['answer', 'discuss', 'team']) {
			expect(state(dispatch).hermesOptions.dispatch).toBe(dispatch);
		}
		expect(state('codex', { showHermesOptions: true }).hermesOptions.dispatch).toBe('codex');
	});

	it('says why no 方式 can be used, and takes a picked one back', () => {
		const temporary = state('answer', { $temporaryChatEnabled: true });
		expect(temporary.modeBlockedReason).toContain('临时对话');
		expect(temporary.hermesOptions.dispatch).toBe('');
		const sideBySide = state('team', { selectedModels: ['gpt-chat', 'claude-chat'] });
		expect(sideBySide.modeBlockedReason).toBe('并排多个模型时只能直接回答');
		expect(sideBySide.hermesOptions.dispatch).toBe('');
		// a runner is not a 方式: Hermes in a temporary chat keeps it
		const runner = state('codex', { showHermesOptions: true, $temporaryChatEnabled: true });
		expect(runner.hermesOptions.dispatch).toBe('codex');
		expect(state('answer', { selectedModels: ['gpt-chat', ''] }).modeBlockedReason).toBe('');
	});
});

describe('the page', () => {
	const components = (name: string) => {
		const found: any[] = [];
		walk(template, (node) => {
			if (node.type === 'InlineComponent' && node.name === name) found.push(node);
		});
		return found;
	};
	const passes = (node: any, prop: string) =>
		node.attributes.some((attribute: any) => attribute.name === prop);

	it('tells both composers (a chat, a new chat) when no 方式 can be used', () => {
		for (const name of ['MessageInput', 'Placeholder']) {
			const nodes = components(name);
			expect(nodes.length).toBeGreaterThan(0);
			expect(nodes.every((node) => passes(node, 'modeBlockedReason'))).toBe(true);
		}
	});

	it('no longer offers the navbar jump to a workbench', () => {
		const [navbar] = components('Navbar');
		expect(passes(navbar, 'onWorkbenchHandoff')).toBe(false);
		expect(passes(navbar, 'handoffSummary')).toBe(false);
	});
});
