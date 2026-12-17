import { describe, expect, it } from 'vitest';
import { videoLaunchNodes } from './video-launch';

const hermes = { key: '', label: 'Hermes' };
const pc = { key: 'pc', label: '家里电脑' };

describe('videoLaunchNodes', () => {
	it('draws a normal video as 写需求 → 写剧本 → 制作 → 渲染 → 进视频库, nothing started', () => {
		const nodes = videoLaunchNodes({ mv: false, flow: null, maker: hermes, place: pc, sample: false });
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
			place: { key: 'server', label: '服务器' },
			sample: false
		});
		expect(nodes.map((n) => n.key)).toEqual(['brief', 'script', 'approve', 'make', 'render', 'library']);
		expect(nodes[1].sub).toBe('officlaude 写 · codex 复核');
		expect(nodes[3].engines).toEqual(['codex']);
	});

	it('an MV is made from the song: no script, no approval', () => {
		const nodes = videoLaunchNodes({ mv: true, flow: { writer: '', reviewer: '', approval: 'user' }, maker: hermes, place: pc, sample: false });
		expect(nodes.map((n) => n.key)).toEqual(['brief', 'make', 'render', 'library']);
		expect(nodes[0].label).toBe('歌和歌词');
	});

	it('stops at 看小样 before 制作 when the maker shows its samples first (the default)', () => {
		const nodes = videoLaunchNodes({ mv: false, flow: null, maker: hermes, place: pc });
		expect(nodes.map((n) => n.key)).toEqual(['brief', 'script', 'sample', 'make', 'render', 'library']);
		expect(nodes[2]).toMatchObject({ label: '看小样', icon: 'approve', state: 'pending' });
		const mv = videoLaunchNodes({ mv: true, flow: null, maker: hermes, place: pc, sample: true });
		expect(mv.map((n) => n.key)).toEqual(['brief', 'sample', 'make', 'render', 'library']);
	});

	it('says where the video ends up: the home PC keeps its own, the server files it in the library', () => {
		expect(videoLaunchNodes({ mv: false, flow: null, maker: hermes, place: pc }).at(-1)).toMatchObject({
			label: '留在家里电脑',
			sub: 'D:\\HermesWork\\视频'
		});
		const server = videoLaunchNodes({ mv: false, flow: null, maker: hermes, place: { key: 'server', label: '服务器' } });
		expect(server.at(-1)).toMatchObject({ label: '进视频库' });
		expect(server.at(-1)?.sub).toBeUndefined();
	});

	it('a poem starts from the poem and its reading, and its samples come with the table', () => {
		const poem = videoLaunchNodes({ mv: true, poem: true, flow: null, maker: hermes, place: pc });
		expect(poem.map((n) => n.key)).toEqual(['brief', 'sample', 'make', 'render', 'library']);
		expect(poem[0]).toMatchObject({ label: '诗和音频', sub: '读懂诗意，对齐人声' });
		expect(poem[1]).toMatchObject({ label: '看小样', sub: '你确认诗画对照和画面' });
		// a song (or a poem flag left over from an ordinary video) keeps its own steps
		expect(videoLaunchNodes({ mv: true, poem: false, flow: null, maker: hermes, place: pc })[0]).toMatchObject({ label: '歌和歌词' });
		expect(videoLaunchNodes({ mv: false, poem: true, flow: null, maker: hermes, place: pc })[0]).toMatchObject({ label: '写需求' });
	});
});
