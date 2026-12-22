import { describe, expect, it } from 'vitest';
import {
	HERMES_TAB_IDS,
	changeCountsByTab,
	changedLanes,
	changesByTab,
	foldPlatforms,
	hermesChangeItems,
	laneSpot,
	routingSpot,
	runnerSpot
} from './hermes-routing-nav';

describe('hermes page places', () => {
	it('has five tabs, 对话路由 first (the address stays clean on it)', () => {
		expect(HERMES_TAB_IDS).toEqual(['chat', 'background', 'runners', 'work', 'models']);
	});

	it('puts every routing change under the tab and block that edits it', () => {
		expect(routingSpot('main')).toEqual({ tab: 'chat', jump: 'main', lane: 'chat' });
		expect(routingSpot('fallback').jump).toBe('fallback');
		expect(routingSpot('reasoning_effort')).toMatchObject({ tab: 'chat', jump: 'effort' });
		expect(routingSpot('reasoning_overrides.claude-chat')).toEqual({
			tab: 'chat',
			jump: 'overrides'
		});
		expect(routingSpot('delegation.fallback')).toMatchObject({
			tab: 'background',
			lane: 'delegation'
		});
		expect(routingSpot('media.timeout')).toMatchObject({ tab: 'background', jump: 'media' });
		expect(routingSpot('auxiliary.web_extract.fallback')).toEqual({
			tab: 'background',
			jump: 'aux:web_extract',
			task: 'web_extract'
		});
	});

	it('sends each lane of the route map to its editor', () => {
		expect(laneSpot('chat')).toMatchObject({ tab: 'chat', jump: 'main' });
		expect(laneSpot('card')).toMatchObject({ tab: 'background', jump: 'agy-card' });
		expect(laneSpot('ui')).toMatchObject({ tab: 'background', jump: 'agy-ui' });
		expect(laneSpot('work-deep')).toMatchObject({ tab: 'work', jump: 'work', preset: 'deep' });
		expect(laneSpot('work')).toMatchObject({ preset: 'default' });
		expect(runnerSpot('codex')).toEqual({ tab: 'runners', jump: 'runner-codex' });
	});

	it('counts the unsaved changes per tab and per lane, and groups them for the save bar', () => {
		const items = hermesChangeItems(
			[
				{ path: 'main', before: 'a', after: 'b' },
				{ path: 'auxiliary.compression.model', before: '', after: 'gpt-chat' }
			],
			[{ key: 'ui_runner', line: '界面任务起点：offiagy → agy' }],
			[{ preset: 'fast', line: '快速 /work · 规划后审阅：关闭 → 开启' }],
			[{ name: 'codex', line: 'codex：a → b' }]
		);
		expect(items.map((item) => item.line)).toEqual([
			'主模型：a → b',
			'上下文压缩：跟随主模型 → gpt-chat',
			'界面任务起点：offiagy → agy',
			'快速 /work · 规划后审阅：关闭 → 开启',
			'codex：a → b'
		]);
		expect(changeCountsByTab(items)).toEqual({
			chat: 1,
			background: 2,
			runners: 1,
			work: 1,
			models: 0
		});
		expect([...changedLanes(items)].sort()).toEqual(['chat', 'ui', 'work-fast']);
		expect(changesByTab(items).map((group) => [group.label, group.items.length])).toEqual([
			['对话路由', 1],
			['后台任务', 2],
			['Runner', 1],
			['/work 策略', 1]
		]);
	});

	it('folds many connected platforms into one chip but keeps the ones with a problem', () => {
		const p = (id: string, tone: string) => ({ id, tone });
		expect(foldPlatforms([])).toEqual({ shown: [], folded: [] });
		const few = [p('telegram', 'ok'), p('qqbot', 'down')];
		expect(foldPlatforms(few)).toEqual({ shown: few, folded: [] });
		const many = [p('a', 'ok'), p('b', 'ok'), p('c', 'warn'), p('d', 'ok'), p('e', 'ok')];
		const folded = foldPlatforms(many);
		expect(folded.shown.map((x) => x.id)).toEqual(['c']);
		expect(folded.folded.map((x) => x.id)).toEqual(['a', 'b', 'd', 'e']);
	});
});
