// claimBeforeCitation against a real DOM: the sentence a [n] chip follows.
import { describe, expect, it } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom('http://localhost/');

const { claimBeforeCitation } = await import('./cited-paragraph');

describe('claim before a citation chip', () => {
	it('takes the sentence before the chip, leaving other chips out', () => {
		document.body.innerHTML =
			'<p>前一句已经说完。北京今天最高气温 12 摄氏度<button data-inline-citation="true">weather.com</button>，后面还有<button id="b" data-inline-citation="true">x</button></p>';
		const chips = document.querySelectorAll('button');
		expect(claimBeforeCitation(chips[0])).toBe('北京今天最高气温 12 摄氏度');
		expect(claimBeforeCitation(chips[1])).toBe('北京今天最高气温 12 摄氏度，后面还有');
	});

	it('joins a short sentence with the one before it', () => {
		document.body.innerHTML =
			'<li>The release adds two-factor sign-in. Shipped<button data-inline-citation="true">1</button></li>';
		expect(claimBeforeCitation(document.querySelector('button'))).toBe(
			'The release adds two-factor sign-in. Shipped'
		);
	});

});
