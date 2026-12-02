import { describe, expect, it } from 'vitest';

import { createTabVisibility } from './tab-visibility';

describe('tab visibility report', () => {
	it('reports a visible page as visible', () => {
		const doc = { visibilityState: 'visible' };
		expect(createTabVisibility(doc, () => 1000).report()).toEqual({ visible: true, hidden_ms: 0 });
	});

	it('counts hidden time from when the page was hidden, and resets when it is back', () => {
		const doc = { visibilityState: 'hidden' };
		let now = 1000;
		const tab = createTabVisibility(doc, () => now);
		expect(tab.report()).toEqual({ visible: false, hidden_ms: 0 });
		now = 61_000; // a reconnect a minute later keeps the time it went away
		expect(tab.report()).toEqual({ visible: false, hidden_ms: 60_000 });
		doc.visibilityState = 'visible';
		expect(tab.report()).toEqual({ visible: true, hidden_ms: 0 });
		doc.visibilityState = 'hidden';
		now = 70_000;
		expect(tab.report()).toEqual({ visible: false, hidden_ms: 0 });
	});

	it('never reads as away without a document', () => {
		expect(createTabVisibility({}, () => 1).report()).toEqual({ visible: true, hidden_ms: 0 });
	});
});
