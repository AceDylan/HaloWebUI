/**
 * 视频发射台的流程链: the steps a video started from the workbench really goes through, drawn
 * before it starts (every stop pending) with the same strip as the 协作台 launch pad
 * (teams/deck PipelineStrip). Only what the settings decide is drawn: an MV has no script (it is
 * made from the song and its lyrics), 「你拍板」 is a stop only when the script flow asks the user.
 */
import type { PipeNode } from '$lib/components/teams/deck/deck';
import { flowName } from '$lib/utils/studio-prep';

type Flow = { writer?: string | null; reviewer?: string | null; approval?: string | null } | null;

export type VideoLaunchInput = {
	mv: boolean;
	original?: boolean;
	/** 视频剧本流程 (设置 → 界面 → 对话); null while unread: the default (gpt-chat writes) */
	flow: Flow;
	/** the maker's command key ('' = Hermes itself) and its label */
	maker: { key: string; label: string };
	place: { key: string; label: string };
};

export const videoLaunchNodes = ({ mv, original, flow, maker, place }: VideoLaunchInput): PipeNode[] => {
	const nodes: PipeNode[] = [];
	if (mv) nodes.push({ key: 'brief', label: '歌和歌词', sub: '识别并对齐人声', state: 'pending' });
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
	nodes.push({
		key: 'make',
		label: '制作',
		sub: maker.label,
		engines: [maker.key || 'hermes'],
		state: 'pending'
	});
	nodes.push({ key: 'render', label: '渲染', sub: place.label, state: 'pending' });
	nodes.push({ key: 'library', label: '进视频库', icon: 'check', state: 'pending' });
	return nodes;
};
