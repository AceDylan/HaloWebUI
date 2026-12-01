declare module 'file-saver' {
	const fileSaver: any;
	export default fileSaver;
}

declare module '@sveltejs/svelte-virtual-list' {
	const VirtualList: any;
	export default VirtualList;
}

declare module 'uuid' {
	export function v4(): string;
}

declare module 'sortablejs' {
	const Sortable: any;
	export default Sortable;
}

// Svelte 4 ships its runtime internals untyped; client-error-watch.ts runs the update loop.
declare module 'svelte/internal' {
	export function flush(): void;
}

// KaTeX's \ce / \pu macros: loaded for their side effect (katex-loader.ts).
declare module 'katex/contrib/mhchem';
