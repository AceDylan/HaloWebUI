import { runnerSideChat } from '$lib/stores';

/** Puts the start of a command before what is in the input. */
export const composeCommand = (command: string) =>
	window.dispatchEvent(new CustomEvent('chat:set-input', { detail: { prompt: `${command} `, before: true } }));

/** 旁聊: questions about the run that it does not notice, beside the chat; again closes it. */
export const askRunner = ({ run_id, agent, chat_id }: { run_id: string; agent: string; chat_id: string }) =>
	runnerSideChat.update((open) => (open?.run_id === run_id ? null : { run_id, agent, chat_id }));
