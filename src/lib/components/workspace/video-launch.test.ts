import { describe, expect, it } from 'vitest';
import { videoLaunchNodes } from './video-launch';

const hermes = { key: '', label: 'Hermes' };
const pc = { key: 'pc', label: '家里电脑' };

describe('videoLaunchNodes', () => {
	it('draws a normal video as 写需求 → 写剧本 → 制作 → 渲染 → 进视频库, nothing started', () => {
		const nodes = videoLaunchNodes({ mv: false, flow: null, maker: hermes, place: pc });
		expect(nodes.map((n) => n.key)).toEqual(['brief', 'script', 'make', 'render', 'library']);
		expect(nodes.every((n) => n.state === 'pending')).toBe(true);
		expect(nodes[1].sub).toBe('gpt-chat 写');
		expect(nodes[2]).toMatchObject({ sub: 'Hermes', engines: ['hermes'] });
		expect(nodes[3].sub).toBe('家里电脑');
	});

	it('adds 你拍板 and the reviewer when the script flow asks for them', () => {
		const nodes = videoLaunchNodes({
			mv: false,
			flow: { writer: 'runner:officlaude', reviewer: 'runner:codex', approval: 'user' },
			maker: { key: 'codex', label: 'codex' },
			place: { key: 'server', label: '服务器' }
		});
		expect(nodes.map((n) => n.key)).toEqual(['brief', 'script', 'approve', 'make', 'render', 'library']);
		expect(nodes[1].sub).toBe('officlaude 写 · codex 复核');
		expect(nodes[3].engines).toEqual(['codex']);
	});

	it('an MV is made from the song: no script, no approval', () => {
		const nodes = videoLaunchNodes({ mv: true, flow: { writer: '', reviewer: '', approval: 'user' }, maker: hermes, place: pc });
		expect(nodes.map((n) => n.key)).toEqual(['brief', 'make', 'render', 'library']);
		expect(nodes[0].label).toBe('歌和歌词');
	});
});
