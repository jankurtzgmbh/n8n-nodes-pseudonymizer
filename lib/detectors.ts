/**
 * Erkennungsstufen. Jede liefert Treffer-Spans {start, end, type}.
 * Überlappungen löst die Engine auf (Wörterbuch > längster Treffer > Reihenfolge).
 */

export interface Span {
	start: number;
	end: number;
	type: string;
	/** niedrigere Zahl = höhere Priorität bei Überlappung */
	priority: number;
	/** Klartext-Wert, falls abweichend vom Textausschnitt (z.B. JSON-unescaped) */
	value?: string;
}

export interface RegexDetector {
	id: string;
	type: string;
	label: string;
	regex: RegExp;
	/** Capture-Gruppe, die ersetzt wird (0 = ganzer Treffer) */
	group?: number;
	validate?: (match: string) => boolean;
	/** wandelt den Ausschnitt in den zu speichernden Klartext um */
	transform?: (match: string) => string;
	defaultOn: boolean;
}

// ---------- Prüfsummen ----------

export function ibanValid(raw: string): boolean {
	const iban = raw.replace(/\s+/g, '').toUpperCase();
	if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
	const rearranged = iban.slice(4) + iban.slice(0, 4);
	let rem = 0;
	for (const ch of rearranged) {
		const code = /[A-Z]/.test(ch) ? String(ch.charCodeAt(0) - 55) : ch;
		for (const digit of code) rem = (rem * 10 + Number(digit)) % 97;
	}
	return rem === 1;
}

export function luhnValid(raw: string): boolean {
	const digits = raw.replace(/\D/g, '');
	if (digits.length < 13 || digits.length > 19) return false;
	let sum = 0;
	let dbl = false;
	for (let i = digits.length - 1; i >= 0; i--) {
		let d = Number(digits[i]);
		if (dbl) {
			d *= 2;
			if (d > 9) d -= 9;
		}
		sum += d;
		dbl = !dbl;
	}
	return sum % 10 === 0;
}

/** Steuer-IdNr.: 11 Ziffern, ISO 7064 MOD 11,10 + Ziffernverteilungs-Regel */
export function steuerIdValid(raw: string): boolean {
	const s = raw.replace(/\s+/g, '');
	if (!/^[1-9]\d{10}$/.test(s)) return false;
	const counts = new Map<string, number>();
	for (const c of s.slice(0, 10)) counts.set(c, (counts.get(c) ?? 0) + 1);
	const multi = [...counts.values()].filter((n) => n > 1);
	if (multi.length !== 1 || multi[0] > 3) return false;
	let product = 10;
	for (let i = 0; i < 10; i++) {
		let sum = (Number(s[i]) + product) % 10;
		if (sum === 0) sum = 10;
		product = (sum * 2) % 11;
	}
	let check = 11 - product;
	if (check === 10) check = 0;
	return check === Number(s[10]);
}

function digitCount(s: string): number {
	return s.replace(/\D/g, '').length;
}

// ---------- Regex-Detektoren (deutsch/EU-fokussiert) ----------

const UPPER = 'A-ZÄÖÜ';
const LOWER = 'a-zäöüß';
const NAME = `[${UPPER}][${LOWER}]+(?:-[${UPPER}][${LOWER}]+)?`;

export const BUILTIN_DETECTORS: RegexDetector[] = [
	{
		id: 'email',
		type: 'EMAIL',
		label: 'E-Mail-Adressen',
		regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
		defaultOn: true,
	},
	{
		id: 'iban',
		type: 'IBAN',
		label: 'IBAN (mit Prüfsumme)',
		regex: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g,
		validate: ibanValid,
		defaultOn: true,
	},
	{
		id: 'ustid',
		type: 'USTID',
		label: 'USt-IdNr. (DE, AT, CH, NL, FR, IT, BE, ES)',
		regex: /\b(?:DE ?\d{9}|ATU ?\d{8}|CHE-?\d{3}\.?\d{3}\.?\d{3}|NL ?\d{9}B\d{2}|FR ?[A-Z0-9]{2}\d{9}|IT ?\d{11}|BE ?0?\d{9}|ES ?[A-Z0-9]\d{7}[A-Z0-9])\b/g,
		defaultOn: true,
	},
	{
		id: 'card',
		type: 'KARTE',
		label: 'Kreditkartennummern (Luhn)',
		regex: /\b\d(?:[ -]?\d){12,18}\b/g,
		validate: luhnValid,
		defaultOn: true,
	},
	{
		id: 'steuerid',
		type: 'STEUERID',
		label: 'Steuer-IdNr. (mit Prüfziffer)',
		regex: /\b[1-9]\d{10}\b/g,
		validate: steuerIdValid,
		defaultOn: true,
	},
	{
		id: 'phone',
		type: 'TELEFON',
		label: 'Telefon-/Faxnummern',
		regex: /(?:(?<![\w+])(?:\+|00)\d{1,3}[\s/.-]?(?:\(0\)[\s/.-]?)?\d{2,5}(?:[\s/.-]?\d{2,}){1,4}|(?<![\w+.])0\d{2,5}[\s/-]?\d{3,}(?:[\s-]?\d{1,5}){0,3})(?![\w.]\d)/g,
		validate: (m) => digitCount(m) >= 7 && digitCount(m) <= 15,
		defaultOn: true,
	},
	{
		id: 'street',
		type: 'ADRESSE',
		label: 'Straße + Hausnummer',
		regex: new RegExp(
			`\\b[${UPPER}][${LOWER}]+(?:[- ][${UPPER}]?[${LOWER}]+)*(?:straße|strasse|str\\.|weg|gasse|platz|allee|ring|damm|ufer|steige|pfad)\\s+\\d{1,4}(?:\\s?[a-zA-Z])?\\b`,
			'g',
		),
		defaultOn: true,
	},
	{
		id: 'plzort',
		type: 'ORT',
		label: 'PLZ + Ort',
		regex: new RegExp(
			`\\b\\d{5}\\s+[${UPPER}][${LOWER}]+(?:-[${UPPER}][${LOWER}]+)*(?:\\s(?:an der|am|im|in der|ob der|bei)\\s[${UPPER}][${LOWER}]+)?`,
			'g',
		),
		defaultOn: true,
	},
	{
		id: 'salutation',
		type: 'PERSON',
		label: 'Namen nach Anrede (Herr/Frau/Dr. …)',
		regex: new RegExp(
			`\\b(?:Herrn?|Frau|Hr\\.|Fr\\.|Dr\\.|Prof\\.)\\s+(?:(?:Dr|Prof)\\.\\s+)*(${NAME}(?:\\s+${NAME})?)`,
			'gd',
		),
		group: 1,
		defaultOn: true,
	},
];

/** Führt einen Regex-Detektor aus und liefert gültige Spans. */
export function runRegexDetector(text: string, det: RegexDetector, priority: number): Span[] {
	const spans: Span[] = [];
	const re = new RegExp(det.regex.source, det.regex.flags.includes('d') ? det.regex.flags : det.regex.flags + 'd');
	for (const m of text.matchAll(re)) {
		const g = det.group ?? 0;
		const idx = (m as RegExpMatchArray & { indices?: Array<[number, number] | undefined> }).indices?.[g];
		if (!idx) continue;
		const value = text.slice(idx[0], idx[1]);
		if (!value.trim()) continue;
		if (det.validate && !det.validate(value)) continue;
		spans.push({
			start: idx[0],
			end: idx[1],
			type: det.type,
			priority,
			value: det.transform ? det.transform(value) : undefined,
		});
	}
	return spans;
}

// ---------- Feldnamen-Regeln (strukturierte Daten in JSON / XML) ----------

/** Typ -> Feldnamen (case-insensitiv, exakt). Bewusst ohne nacktes "name" (Artikelnamen!). */
export const DEFAULT_KEY_FIELDS: Record<string, string[]> = {
	PERSON: ['firstName', 'lastName', 'fullName', 'contactPerson', 'contactName', 'vorname', 'nachname', 'ansprechpartner'],
	FIRMA: ['companyName', 'customerName', 'supplierName', 'firma', 'firmenname', 'kundenname', 'lieferantenname'],
	ADRESSE: ['street', 'streetAddress', 'addressLine1', 'addressLine2', 'address', 'strasse', 'straße', 'adresse'],
	ORT: ['city', 'town', 'ort'],
	PLZ: ['zipCode', 'postalCode', 'zip', 'plz'],
	EMAIL: ['email', 'eMail', 'mail', 'emailAddress'],
	TELEFON: ['phone', 'phoneNumber', 'mobile', 'fax', 'telefon', 'mobil', 'telefax'],
	IBAN: ['iban'],
	USTID: ['vatId', 'vatNumber', 'ustId', 'ustIdNr'],
};

export function parseKeyFields(input: unknown): Record<string, string[]> {
	if (input == null || input === '') return {};
	const data = typeof input === 'string' ? JSON.parse(input) : input;
	if (!data || typeof data !== 'object' || Array.isArray(data)) {
		throw new Error('Feldnamen-Regeln müssen ein Objekt {TYP: [Feldnamen]} sein');
	}
	const out: Record<string, string[]> = {};
	for (const [type, keys] of Object.entries(data as Record<string, unknown>)) {
		if (Array.isArray(keys)) out[type] = keys.filter((k): k is string => typeof k === 'string' && k.length > 0);
	}
	return out;
}

function unescapeJsonString(raw: string): string {
	try {
		return JSON.parse(`"${raw}"`) as string;
	} catch {
		return raw;
	}
}

/** Erzeugt pro Typ einen JSON- und einen XML-Detektor für die angegebenen Feldnamen. */
export function keyFieldDetectors(map: Record<string, string[]>): RegexDetector[] {
	const out: RegexDetector[] = [];
	for (const [type, keys] of Object.entries(map)) {
		if (!keys.length) continue;
		const alt = keys.map(escapeRe).join('|');
		out.push({
			id: `key-json-${type}`,
			type,
			label: `JSON-Feld (${type})`,
			regex: new RegExp(`"(?:${alt})"\\s*:\\s*"((?:[^"\\\\]|\\\\.)+)"`, 'gi'),
			group: 1,
			transform: unescapeJsonString,
			defaultOn: true,
		});
		out.push({
			id: `key-xml-${type}`,
			type,
			label: `XML-Feld (${type})`,
			regex: new RegExp(`<(?:[\\w-]+:)?(?:${alt})(?:\\s[^>]*)?>([^<]+)<`, 'gi'),
			group: 1,
			defaultOn: true,
		});
	}
	return out;
}

// ---------- Wörterbuch (z.B. Stammdaten aus dem ERP) ----------

export interface DictionaryEntry {
	value: string;
	type: string;
}

/**
 * Akzeptiert:
 *  - ["Müller GmbH", "Hans Meier"]                         (Typ = defaultType)
 *  - [{ "value": "Müller GmbH", "type": "FIRMA" }, …]
 *  - { "FIRMA": ["Müller GmbH"], "PERSON": ["Hans Meier"] }
 */
export function parseDictionary(input: unknown, defaultType = 'BEGRIFF'): DictionaryEntry[] {
	if (input == null || input === '') return [];
	let data = input;
	if (typeof data === 'string') data = JSON.parse(data);
	const out: DictionaryEntry[] = [];
	if (Array.isArray(data)) {
		for (const e of data) {
			if (typeof e === 'string') out.push({ value: e, type: defaultType });
			else if (e && typeof e === 'object' && typeof (e as DictionaryEntry).value === 'string') {
				out.push({ value: (e as DictionaryEntry).value, type: (e as DictionaryEntry).type ?? defaultType });
			}
		}
	} else if (data && typeof data === 'object') {
		for (const [type, values] of Object.entries(data as Record<string, unknown>)) {
			if (Array.isArray(values)) for (const v of values) if (typeof v === 'string') out.push({ value: v, type });
		}
	} else {
		throw new Error('Wörterbuch muss ein Array oder Objekt sein');
	}
	return out.filter((e) => e.value.trim().length >= 2);
}

function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Wörterbuch-Treffer, case-insensitive, an Wortgrenzen; längste Begriffe zuerst. */
export function runDictionary(text: string, entries: DictionaryEntry[], priority: number): Span[] {
	if (!entries.length) return [];
	const sorted = [...entries].sort((a, b) => b.value.length - a.value.length);
	const spans: Span[] = [];
	// in Blöcken, damit die Regex nicht explodiert (große Stammdatenlisten)
	const CHUNK = 500;
	for (let i = 0; i < sorted.length; i += CHUNK) {
		const chunk = sorted.slice(i, i + CHUNK);
		const typeByLower = new Map(chunk.map((e) => [e.value.trim().toLowerCase(), e.type]));
		const alternation = chunk.map((e) => escapeRe(e.value.trim()).replace(/\s+/g, '\\s+')).join('|');
		const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, 'giu');
		for (const m of text.matchAll(re)) {
			const key = m[0].replace(/\s+/g, ' ').toLowerCase();
			const type = typeByLower.get(key) ?? chunk[0].type;
			spans.push({ start: m.index!, end: m.index! + m[0].length, type, priority });
		}
	}
	return spans;
}
