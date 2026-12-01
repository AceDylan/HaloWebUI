/**
 * The reply's Markdown parse while it streams (Markdown.svelte). Every token used to re-parse
 * the whole text; now a streaming text is parsed at most every `intervalMs`, always the latest
 * text, and a text that is no longer streaming (or the stream's end) is parsed at once, so the
 * final render is exactly the one an unthrottled parse gives.
 */
export const STREAM_LEX_MS = 50;

export const createStreamingLexer = <T>({
	lex,
	onTokens,
	intervalMs = STREAM_LEX_MS,
	now = () => Date.now(),
	timers = {
		setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms) as unknown,
		clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>)
	}
}: {
	lex: (value: string) => T;
	onTokens: (tokens: T) => void;
	intervalMs?: number;
	now?: () => number;
	timers?: { setTimeout: (cb: () => void, ms: number) => unknown; clearTimeout: (handle: unknown) => void };
}) => {
	let lastAt = -Infinity;
	let pending: string | null = null;
	let timer: unknown = null;

	const cancel = () => {
		if (timer !== null) timers.clearTimeout(timer);
		timer = null;
	};
	const run = (value: string) => {
		cancel();
		pending = null;
		lastAt = now();
		onTokens(lex(value));
	};

	return {
		/** A new text; `streaming` while the reply is still being written. */
		push(value: string, streaming: boolean) {
			const wait = intervalMs - (now() - lastAt);
			if (!streaming || wait <= 0) {
				run(value);
				return;
			}
			pending = value;
			timer ??= timers.setTimeout(() => {
				timer = null;
				if (pending !== null) run(pending);
			}, wait);
		},
		/** The stream ended: parse what is waiting, now. */
		settle() {
			if (pending !== null) run(pending);
		},
		destroy() {
			cancel();
			pending = null;
		}
	};
};
