import { toast } from 'svelte-sonner';
import { copyToClipboard } from '$lib/utils/clipboard';

export const copyText = async (text: string, what = '') => {
	if (await copyToClipboard(text)) toast.success(what ? `${what}已复制` : '已复制');
	else toast.error('复制失败，请选中文字手动复制');
};

/** A password on its way to 阅后即焚: in memory only, and handed over once. */
let secret = '';
export const handSecret = (text: string) => (secret = text);
export const takeSecret = () => {
	const text = secret;
	secret = '';
	return text;
};
