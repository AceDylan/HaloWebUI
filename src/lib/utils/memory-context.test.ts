import { describe, expect, it } from 'vitest';
import { CONTEXT_NOTE, MEMORY_HEADING, PROFILE_HEADING, formatMemoryContext } from './memory-context';

describe('formatMemoryContext', () => {
	it('is null without anything to say', () => {
		expect(formatMemoryContext(null)).toBeNull();
		expect(formatMemoryContext({ documents: [[]], metadatas: [[]] })).toBeNull();
		expect(formatMemoryContext({ documents: [['  ']], metadatas: [[{}]] })).toBeNull();
	});

	it('puts the Hermes profile first, then pinned and dated memories, then the rule', () => {
		const text = formatMemoryContext({
			documents: [['身份：中文交流', '用中文回答', '喜欢猫']],
			metadatas: [[{ source: 'profile' }, { pinned: true, created_at: 1 }, { created_at: 1765584000 }]]
		});
		expect(text).toBe(
			[
				`${PROFILE_HEADING}\n- 身份：中文交流`,
				`${MEMORY_HEADING}\n1. [置顶] 用中文回答\n2. [2025-12-13] 喜欢猫`,
				CONTEXT_NOTE
			].join('\n\n')
		);
	});

	it('works with only plain memories (no profile, no dates)', () => {
		expect(formatMemoryContext({ documents: [['住在上海']], metadatas: [[null]] })).toBe(
			`${MEMORY_HEADING}\n1. 住在上海\n\n${CONTEXT_NOTE}`
		);
	});
});
