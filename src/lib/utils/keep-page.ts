import { toast } from 'svelte-sonner';
import { get } from 'svelte/store';

import { goto } from '$app/navigation';
import { keepPage } from '$lib/apis/pages';
import { chatTitle } from '$lib/stores';
import { formatError } from './format-error';
import { savedPageHref, savedPageTitle } from './saved-page';

/** 「收藏为小网页」 under a page previewed in a chat. */
export const keepPreviewedPage = async (html: string, chatId: string, messageId: string) => {
	try {
		const page = await keepPage({
			title: savedPageTitle(html, get(chatTitle)),
			html,
			chat_id: chatId,
			message_id: messageId
		});
		toast.success(page.existing ? `「${page.title}」已经收藏过了` : `已收藏「${page.title}」`, {
			description: '在「文件 → 小网页」里，随时点开就能用',
			action: { label: '打开', onClick: () => void goto(savedPageHref(page.id)) }
		});
	} catch (error) {
		toast.error(`没有收藏成：${formatError(error)}`);
	}
};
