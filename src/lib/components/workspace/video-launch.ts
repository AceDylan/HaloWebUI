/**
 * 视频发射台的流程链: the steps a video started from the workbench really goes through, drawn
 * before it starts (every stop pending) with the same strip as the 协作台 launch pad
 * (teams/deck PipelineStrip). Only what the settings decide is drawn: an MV has no script (it is
 * made from the song and its lyrics), 「你拍板」 is a stop only when the script flow asks the user,
 * 「看小样」 only when the maker is to show its 画面小样 first. The last stop says where the video
 * ends up: the library for one rendered on the server, the home PC for one rendered there.
 */
import type { PipeNode } from '$lib/components/teams/deck/deck';
import { flowName } from '$lib/utils/studio-prep';

type Flow = { writer?: string | null; reviewer?: string | null; approval?: string | null } | null;

export type VideoLaunchInput = {
	mv: boolean;
	/** 诗词: the MV is a poem read aloud (understood and aligned first, the table shown with the samples) */
	poem?: boolean;
	original?: boolean;
	/** 视频剧本流程 (设置 → 界面 → 对话); null while unread: the default (gpt-chat writes) */
	flow: Flow;
	/** the maker's command key ('' = Hermes itself) and its label */
	maker: { key: string; label: string };
	place: { key: string; label: string };
	/** 画面小样 (default on): the maker stops at its samples for the user's go-ahead */
	sample?: boolean;
};

export const videoLaunchNodes = ({ mv, poem = false, original, flow, maker, place, sample = true }: VideoLaunchInput): PipeNode[] => {
	const nodes: PipeNode[] = [];
	const reading = mv && poem;
	if (reading) nodes.push({ key: 'brief', label: '诗和音频', sub: '读懂诗意，对齐人声', state: 'pending' });
	else if (mv) nodes.push({ key: 'brief', label: '歌和歌词', sub: '识别并对齐人声', state: 'pending' });
	else {
		nodes.push({ key: 'brief', label: original ? '使用原稿' : '写需求', sub: '你写', state: 'pending' });
		const reviewer = flowName(flow?.reviewer);
		if (!original) nodes.push({
			key: 'script',
			label: '写剧本',
			sub: `${flowName(flow?.writer) || 'gpt-chat'} 写${reviewer ? ` · ${reviewer} 复核` : ''}`,
			state: 'pending'
		});
		if (flow?.approval === 'user') nodes.push({ key: 'approve', label: '你拍板', icon: 'approve', state: 'pending' });
	}
	if (sample) nodes.push({ key: 'sample', label: '看小样', sub: reading ? '你确认诗画对照和画面' : '你确认画面', icon: 'approve', state: 'pending' });
	nodes.push({
		key: 'make',
		label: '制作',
		sub: maker.label,
		engines: [maker.key || 'hermes'],
		state: 'pending'
	});
	nodes.push({ key: 'render', label: '渲染', sub: place.label, state: 'pending' });
	nodes.push(
		place.key === 'pc'
			? { key: 'library', label: '留在家里电脑', sub: 'D:\\HermesWork\\视频', icon: 'check', state: 'pending' }
			: { key: 'library', label: '进视频库', icon: 'check', state: 'pending' }
	);
	return nodes;
};
