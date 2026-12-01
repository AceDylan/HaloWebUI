/**
 * The HTML a 「带格式复制」 puts on the clipboard: the reply's Markdown (with its formulas left as
 * TeX and its <details> kept), and a little styling for where it is pasted.
 *
 * It parses with a Marked of its own, made once. It used to call marked.use() on the global
 * marked on every copy: marked 9 adds another set of tokenizers each time (copies got slower),
 * and the global marked is shared with other parsing (headings, HTML previews), which changed how
 * those read math and <details> after the first copy. It also loaded highlight.js (~480 KB) for a
 * `highlight` option marked 9 no longer has. The output is what the first copy produced.
 */
import { Marked } from 'marked';
import markedExtension from '$lib/utils/marked/extension';
import markedKatexExtension from '$lib/utils/marked/katex-extension';

let copyMarked: Marked | null = null;
const formattedCopyMarked = () =>
	(copyMarked ??= new Marked(
		markedKatexExtension({ throwOnError: false }),
		markedExtension({ throwOnError: false })
	));

/** The Markdown as HTML (synchronous: no async extension is registered). */
export const renderFormattedCopy = (text: string): string =>
	formattedCopyMarked().parse(text) as string;

export const buildFormattedCopyHtml = (text: string): string => {
	const htmlContent = renderFormattedCopy(text);

	// Add basic styling to make the content look better when pasted
	return `
			<div>
				<style>
					pre {
						background-color: #f6f8fa;
						border-radius: 6px;
						padding: 16px;
						overflow: auto;
					}
					code {
						font-family: 'JetBrains Mono', 'Fira Code', 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace;
						font-size: 14px;
					}
					.hljs-keyword { color: #d73a49; }
					.hljs-string { color: #032f62; }
					.hljs-comment { color: #6a737d; }
					.hljs-function { color: #6f42c1; }
					.hljs-number { color: #005cc5; }
					.hljs-operator { color: #d73a49; }
					.hljs-class { color: #6f42c1; }
					.hljs-title { color: #6f42c1; }
					.hljs-params { color: #24292e; }
					.hljs-built_in { color: #005cc5; }
					blockquote {
						border-left: 4px solid #dfe2e5;
						padding-left: 16px;
						color: #6a737d;
						margin-left: 0;
						margin-right: 0;
					}
					table {
						border-collapse: collapse;
						width: 100%;
						margin-bottom: 16px;
					}
					table, th, td {
						border: 1px solid #dfe2e5;
					}
					th, td {
						padding: 8px 12px;
					}
					th {
						background-color: #f6f8fa;
					}
				</style>
				${htmlContent}
			</div>
		`;
};
