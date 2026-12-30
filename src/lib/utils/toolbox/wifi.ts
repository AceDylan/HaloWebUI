// The text of a Wi-Fi QR code (WIFI:T:WPA;S:name;P:password;;), both ways.

export type Wifi = { ssid: string; password: string; hidden?: boolean };

const escape = (text: string) => text.replace(/([\\;,:"])/g, '\\$1');

export const wifiText = ({ ssid, password, hidden }: Wifi) =>
	`WIFI:T:${password ? 'WPA' : 'nopass'};S:${escape(ssid)};${password ? `P:${escape(password)};` : ''}${hidden ? 'H:true;' : ''};`;

export const parseWifi = (text: string): Wifi | null => {
	if (!/^WIFI:/i.test(text)) return null;
	const found: Record<string, string> = {};
	for (const [, key, value] of text.slice(5).matchAll(/([A-Z]+):((?:\\.|[^\\;])*);/gi)) {
		found[key.toUpperCase()] = value.replace(/\\(.)/g, '$1');
	}
	return found.S ? { ssid: found.S, password: found.P ?? '', hidden: found.H === 'true' } : null;
};
