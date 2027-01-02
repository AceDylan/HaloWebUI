/** From a game to a new chat with Hermes, the words already in its box; one reads them and sends. */
import { get } from 'svelte/store';
import { config, models } from '$lib/stores';
import { handOff, HANDOFF_PATH, type HandoffOrigin } from '$lib/utils/handoff';
import { hermesModelSelection } from '$lib/utils/hermes';

/** The address to go to; '' when the words could not be taken along. */
export function handToHermes(text: string, from: HandoffOrigin | null = null): string {
	const model = hermesModelSelection(get(models) as never, get(config)?.hermes_agent_model_ids);
	const kept = handOff(typeof sessionStorage === 'undefined' ? null : sessionStorage, { to: 'chat', text, models: model ? [model] : [], from });
	return kept ? HANDOFF_PATH.chat : '';
}
