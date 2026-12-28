/**
 * Recognition rules. Each one returns spans {start, end, type}.
 * The engine resolves overlaps (longest match, then dictionary, then order).
 */

export interface Span {
	start: number;
	end: number;
	type: string;
	/** lower number: higher priority if spans overlap */
	priority: number;
	/** Plain text value if it differs from the matched text (for example unescaped JSON) */
	value?: string;
	/** text around the token, needed where a JSON number becomes a string */
	quote?: string;
}

export interface RegexDetector {
	id: string;
	type: string;
	label: string;
	regex: RegExp;
	/** Capture group that is replaced (0: the whole match) */
	group?: number;
	validate?: (match: string) => boolean;
	/** turns the matched text into the plain text to store */
	transform?: (match: string, all: RegExpMatchArray) => string;
	/** next shorter candidate if validate() refuses the match, undefined = give up */
	shorten?: (match: string) => string | undefined;
	/** quote to put around the token (JSON numbers) */
	quote?: (all: RegExpMatchArray) => string;
	defaultOn: boolean;
}

// ---------- Checksums ----------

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

/** German tax ID: 11 digits, ISO 7064 MOD 11,10 and the rule for repeated digits */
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

// ---------- Regex detectors (made for German and EU data) ----------

/** Word boundaries that know umlauts and accents (\b does not). */
const START = '(?<![\\p{L}\\p{M}\\p{N}])';
const END = '(?![\\p{L}\\p{M}\\p{N}])';
/** Blank within a line */
const BLANK = '[ \\t\\u00a0]';

/** Matches a word in lower case, capitalised or in capitals. */
const anyCase = (word: string): string =>
	[...word].map((c) => (c.toUpperCase() !== c && c !== 'ß' ? `[${c}${c.toUpperCase()}]` : c.replace('.', '\\.'))).join('');

// ---------- Names ----------

const NAME_PART = "(?:\\p{Lu}['’])?\\p{Lu}[\\p{L}\\p{M}]+";
const NAME = `${NAME_PART}(?:-${NAME_PART})*${END}`;
const PARTICLE_WORDS =
	'von|van|vom|zu|zum|zur|der|den|dem|de|di|da|del|della|la|le|du|ten|ter|bin|ibn|al|el|Von|Van|Vom|Zu|Zum|Zur|De|Di|Da|Del|Della|La|Le|Du|Ten|Ter|Al|El';
const PARTICLES = `(?:(?:${PARTICLE_WORDS})${BLANK}+){0,3}`;
const TITLE = `(?:(?:Dr|Prof|Dipl|Mag|Ing|Kfm|med|dent|vet|jur|rer|nat|pol|phil|oec|habil|h\\.${BLANK}?c|\\p{Lu})\\.[ \\t\\u00a0-]*)`;
/** "Müller von der Muster GmbH": the second part is a company, not a name */
const LEGAL_FORM = `(?:(?:&|und)${BLANK}+Co|GmbH|mbH|AG|KG|KGaA|OHG|GbR|UG|SE|Ltd|Inc|B\\.V)${END}`;
const NO_COMPANY = `(?!${BLANK}+${LEGAL_FORM})`;

/**
 * Words that often stand next to a name or in a signature but are no names. They end a recognised name
 * and are never followed up in other places.
 */
const NO_NAME = new Set(
	(
		'ab abteilung adresse am an anbei angebot anfrage auch auftrag aus außerdem bei bescheid bestellung bestens bis bitte buchhaltung ' +
		'danke das dein deine dem den der die durch ein eine einkauf email es fax firma für geschäftsführer geschäftsführung gern gerne ' +
		'gruß grüße haben hat hatte herr herrn frau ich ihr ihre ihren im in info innendienst ist kann können könnte könnten kunde kundennummer kundenservice kundin lager ' +
		'leitung lieferadresse lieferanschrift lieferung liefertermin mail mit mobil möchte möchten nach oder rechnung reklamation rückfrage rückruf ' +
		'sachbearbeiter sachbearbeitung sehr sind soll sollen sekretariat service sie tel telefon termin team über um und uns unser unsere verkauf ' +
		'versand vertrieb vielen von war waren wegen wird wir wurde würde würden zentrale zu zum zur'
	).split(' '),
);
/** Names that are everyday adjectives as well: followed up only where they are capitalised. */
const ADJECTIVES = new Set(
	'alt blank braun breit bunt dick dunkel ernst fest frei fromm gelb grau groß grün gut hart hell hoch jung kalt klein klug kurz lang lange neu reich rot scharf schön schwarz spät stark still stolz süß tief weiß wild'.split(' '),
);

const isNoName = (word: string): boolean => NO_NAME.has(word.toLowerCase());

/** Cuts words that are no names off the end, together with particles left over: "Müller Bescheid" -> "Müller". */
function trimName(name: string): string | undefined {
	let out = name;
	for (;;) {
		const m = /^([\s\S]*?)\s+(\S+)$/.exec(out);
		if (!m || !(isNoName(m[2]) || new RegExp(`^(?:${PARTICLE_WORDS})$`).test(m[2]))) break;
		out = m[1];
	}
	return out === name ? undefined : out;
}

/**
 * What to look for in other places once a name is known: the full name, first and last names alone, and a
 * last part with particles as a phrase ("von der Heide", but not "Heide", because it may be a department).
 */
export function nameVariants(name: string): string[] {
	const full = name.trim();
	const particle = new RegExp(`(?<=\\S)[\\s,]+((?:(?:${PARTICLE_WORDS})\\s+)+\\S.*)$`).exec(full);
	const words = (particle ? full.slice(0, particle.index) : full).split(/[\s,;/&]+/);
	const parts = words.filter((w) => /^[\p{L}][\p{L}\p{M}'’-]{2,}$/u.test(w) && !new RegExp(`^(?:${PARTICLE_WORDS})$`).test(w));
	return [full, ...(particle ? [particle[1]] : []), ...parts].filter((v) => !isNoName(v));
}

// ---------- Streets ----------

const STREET_WORD = `(?:${['straße', 'strasse'].map(anyCase).join('|')}|${anyCase('str')}\\.)`;
const WAY_WORD = `(?:${['weg', 'gasse', 'platz', 'allee', 'ring', 'damm', 'ufer', 'steige', 'pfad'].map(anyCase).join('|')})`;
const STREET_ADJECTIVE = `(?:(?:Äußere|Innere|Obere|Untere|Vordere|Hintere|Mittlere|Alte|Neue|Große|Kleine|Lange|Kurze|Hohe)[rn]?${BLANK}+)?`;
const STREET = [
	// Musterstraße, Kurt-Muster-Straße, Dr.-Muster-Str., musterstraße
	`(?:[\\p{L}\\p{M}]+\\.?-){0,6}[\\p{L}\\p{M}]*${STREET_WORD}`,
	`(?:[\\p{L}\\p{M}]+\\.?-){0,6}\\p{Lu}[\\p{L}\\p{M}]*${WAY_WORD}`,
	// Stuttgarter Straße, Überlinger Weg
	`\\p{Lu}[\\p{L}\\p{M}-]*${BLANK}+(?:${STREET_WORD}|${WAY_WORD})`,
].join('|');
const HOUSE_NUMBER = `\\d{1,4}(?:${BLANK}?[a-zA-Z]${END})?(?:${BLANK}?[-–/+]${BLANK}?\\d{1,4}(?:${BLANK}?[a-zA-Z]${END})?)?`;

// ---------- Phone numbers ----------

const PHONE_GAP = '[ \\t\\u00a0/.\\-–]{0,3}';
// At least one separator per group: without it, long rows of digits could be split in countless ways.
const PHONE_REST = `(?:${PHONE_GAP.replace('{0,3}', '{1,3}')}\\d+){0,6}`;
const PHONE = [
	// +49 171 …, +49 (0)30 …, +49 (30) …, 0049 …
	`(?<![\\w+])(?:\\+|00)\\d{1,3}${PHONE_GAP}(?:\\(0\\)${PHONE_GAP})?(?:\\(\\d{1,5}\\)|\\d{2,5})${PHONE_GAP}\\d{2,}${PHONE_REST}`,
	// (030) …
	`\\(0\\d{1,5}\\)${PHONE_GAP}\\d{2,}${PHONE_REST}`,
	// 030 …
	`(?<![\\w+]|\\d[.,])0\\d{2,5}${PHONE_GAP}\\d{2,}${PHONE_REST}`,
].join('|');

export const BUILTIN_DETECTORS: RegexDetector[] = [
	{
		id: 'email',
		type: 'EMAIL',
		label: 'Email Addresses',
		regex: /(?<![\p{L}\p{M}\p{N}._%+-])[\p{L}\p{M}\p{N}._%+-]+@[\p{L}\p{M}\p{N}.-]+\.\p{L}{2,}/gu,
		defaultOn: true,
	},
	{
		id: 'iban',
		type: 'IBAN',
		label: 'IBAN (With Checksum)',
		regex: /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g,
		validate: ibanValid,
		defaultOn: true,
	},
	{
		id: 'ustid',
		type: 'USTID',
		label: 'VAT ID (DE, AT, CH, NL, FR, IT, BE, ES)',
		regex: /\b(?:DE ?\d{9}|ATU ?\d{8}|CHE-?\d{3}\.?\d{3}\.?\d{3}|NL ?\d{9}B\d{2}|FR ?[A-Z0-9]{2}\d{9}|IT ?\d{11}|BE ?0?\d{9}|ES ?[A-Z0-9]\d{7}[A-Z0-9])\b/g,
		defaultOn: true,
	},
	{
		id: 'card',
		type: 'KARTE',
		label: 'Credit Card Numbers (Luhn)',
		regex: /\b\d(?:[ -]?\d){12,18}\b/g,
		validate: luhnValid,
		defaultOn: true,
	},
	{
		id: 'steuerid',
		type: 'STEUERID',
		label: 'German Tax ID (With Check Digit)',
		regex: /\b[1-9]\d{10}\b/g,
		validate: steuerIdValid,
		defaultOn: true,
	},
	{
		id: 'phone',
		type: 'TELEFON',
		label: 'Phone and Fax Numbers',
		regex: new RegExp(`(?:${PHONE})(?![\\w.]\\d)`, 'gu'),
		validate: (m) => digitCount(m) >= 7 && digitCount(m) <= 15,
		// a number that follows directly must not make the whole match invalid
		shorten: (m) => (digitCount(m) > 15 ? /^(.*\d)[^\d]+\d+$/s.exec(m)?.[1] : undefined),
		defaultOn: true,
	},
	{
		id: 'street',
		type: 'ADRESSE',
		label: 'Street and House Number',
		regex: new RegExp(`${START}${STREET_ADJECTIVE}(?:${STREET})${BLANK}*${HOUSE_NUMBER}(?!\\d)`, 'gu'),
		defaultOn: true,
	},
	{
		id: 'plzort',
		type: 'ORT',
		label: 'Postcode and Town',
		regex: new RegExp(
			`\\b\\d{5}\\s+(?:(?:Bad|Sankt|St\\.)${BLANK}+)?${NAME}(?:\\s(?:an der|am|im|in der|ob der|bei)\\s${NAME})?`,
			'gu',
		),
		defaultOn: true,
	},
	{
		id: 'salutation',
		type: 'PERSON',
		label: 'Names After a Salutation (Herr/Frau/Dr. …)',
		regex: new RegExp(
			`${START}(?:Herrn?|Frau|Hr\\.|Fr\\.|Dr\\.|Prof\\.)\\s+${TITLE}*(${PARTICLES}${NAME}` +
				// up to two more names; on a new line only if it does not start an address
				`(?:(?:${BLANK}+${PARTICLES}${NAME}|${BLANK}*\\r?\\n${BLANK}*${NAME}(?!${BLANK}*\\d|\\.))${NO_COMPANY})?` +
				`(?:${BLANK}+${PARTICLES}${NAME}${NO_COMPANY})?)`,
			'gdu',
		),
		group: 1,
		validate: (m) => trimName(m) === undefined,
		shorten: trimName,
		defaultOn: true,
	},
	{
		id: 'signature',
		type: 'PERSON',
		label: 'Name Below the Closing Phrase',
		regex: new RegExp(
			`${START}(?:Grüßen?|Grüssen?|Gruß|Gruss|MfG|[VL]G|[Rr]egards)(?:${BLANK}+(?:aus|nach|from)${BLANK}+[\\p{L}-]+)?${BLANK}*[,.!]?${BLANK}*(?:\\r?\\n${BLANK}*){1,3}` +
				`${TITLE}*(${PARTICLES}${NAME}(?:${BLANK}+${PARTICLES}${NAME}){0,2})(?=${BLANK}*(?:[,|(]|\\r?\\n|$))`,
			'gdu',
		),
		group: 1,
		validate: (m) => !m.split(/\s+/).some(isNoName) && !new RegExp(START + LEGAL_FORM, 'u').test(m),
		defaultOn: true,
	},
];

/** Runs a regex detector and returns the valid spans. */
export function runRegexDetector(text: string, det: RegexDetector, priority: number): Span[] {
	const spans: Span[] = [];
	const re = new RegExp(det.regex.source, det.regex.flags.includes('d') ? det.regex.flags : det.regex.flags + 'd');
	for (const m of text.matchAll(re)) {
		const g = det.group ?? 0;
		const idx = (m as RegExpMatchArray & { indices?: Array<[number, number] | undefined> }).indices?.[g];
		if (!idx) continue;
		let value = text.slice(idx[0], idx[1]);
		if (!value.trim()) continue;
		while (det.validate && !det.validate(value)) {
			const shorter = det.shorten?.(value);
			if (!shorter) {
				value = '';
				break;
			}
			value = shorter;
		}
		if (!value) continue;
		spans.push({
			start: idx[0],
			end: idx[0] + value.length,
			type: det.type,
			priority,
			value: det.transform ? det.transform(value, m) : undefined,
			quote: det.quote?.(m),
		});
	}
	return spans;
}

// ---------- Field name rules (structured data in JSON and XML) ----------

/** Type -> field names (case-insensitive, exact). Without a plain "name" on purpose: it would replace item names. */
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
		throw new Error('Field name rules must be an object {TYPE: [field names]}');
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

/** JSON within a JSON string: the quotes carry 1, 3, 7 … backslashes, one level more each time. */
function unescapeNested(raw: string, backslashes: number): string {
	let out = raw;
	for (let n = backslashes; n > 0; n = (n - 1) / 2) out = unescapeJsonString(out);
	return unescapeJsonString(out);
}

/** Field name (lower case) -> type, for data that is not text. */
export function keyFieldTypes(map: Record<string, string[]>): Map<string, string> {
	const out = new Map<string, string>();
	for (const [type, keys] of Object.entries(map)) for (const k of keys) if (!out.has(k.toLowerCase())) out.set(k.toLowerCase(), type);
	return out;
}

/** Creates the JSON and XML detectors of each type for the given field names. */
export function keyFieldDetectors(map: Record<string, string[]>): RegexDetector[] {
	const out: RegexDetector[] = [];
	for (const [type, keys] of Object.entries(map)) {
		if (!keys.length) continue;
		const alt = keys.map(escapeRe).join('|');
		out.push({
			id: `key-json-${type}`,
			type,
			label: `JSON Field (${type})`,
			regex: new RegExp(`"(?:${alt})"\\s*:\\s*"((?:[^"\\\\]|\\\\.)+)"`, 'gi'),
			group: 1,
			transform: unescapeJsonString,
			defaultOn: true,
		});
		out.push({
			id: `key-json-nested-${type}`,
			type,
			label: `JSON Field in Text (${type})`,
			regex: new RegExp(`(?<!\\\\)(\\\\+)"(?:${alt})\\1"\\s*:\\s*\\1"([\\s\\S]+?)(?<!\\\\)\\1"`, 'gi'),
			group: 2,
			transform: (v, m) => unescapeNested(v, m[1].length),
			defaultOn: true,
		});
		out.push({
			id: `key-json-number-${type}`,
			type,
			label: `JSON Number (${type})`,
			regex: new RegExp(`(?<!\\\\)(\\\\*)"(?:${alt})\\1"\\s*:\\s*(-?\\d+(?:\\.\\d+)?)(?=\\s*[,}\\]])`, 'gi'),
			group: 2,
			// a token is text, so the number needs quotes to keep the JSON valid
			quote: (m) => `${m[1]}"`,
			defaultOn: true,
		});
		out.push({
			id: `key-xml-${type}`,
			type,
			label: `XML Field (${type})`,
			regex: new RegExp(`<(?:[\\w-]+:)?(?:${alt})(?:\\s[^>]*)?>([^<]+)<`, 'gi'),
			group: 1,
			defaultOn: true,
		});
	}
	return out;
}

// ---------- Dictionary (for example master data from the ERP system) ----------

export interface DictionaryEntry {
	value: string;
	type: string;
}

/**
 * Accepts:
 *  - ["Müller GmbH", "Hans Meier"]                         (type: defaultType)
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
		throw new Error('The dictionary must be an array or an object');
	}
	return out.filter((e) => e.value.trim().length >= 2);
}

function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

type Matcher = Array<{ regex: RegExp; types: Map<string, string>; fallback: string }>;
/** Compiling is the expensive part with large master data lists, so it is done once per list. */
const matchers = new WeakMap<DictionaryEntry[], Matcher>();

const lookupKey = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();

function matcherFor(entries: DictionaryEntry[]): Matcher {
	let matcher = matchers.get(entries);
	if (matcher) return matcher;
	matcher = [];
	const sorted = [...entries].sort((a, b) => b.value.length - a.value.length);
	// in chunks, to keep the regex small with large master data lists
	const CHUNK = 500;
	for (let i = 0; i < sorted.length; i += CHUNK) {
		const chunk = sorted.slice(i, i + CHUNK);
		const types = new Map<string, string>();
		for (const e of chunk) if (!types.has(lookupKey(e.value))) types.set(lookupKey(e.value), e.type);
		const alternation = chunk.map((e) => escapeRe(e.value.trim()).replace(/\s+/g, '\\s+')).join('|');
		matcher.push({ regex: new RegExp(`${START}(${alternation})((?:['’]?s)?)${END}`, 'giu'), types, fallback: chunk[0].type });
	}
	matchers.set(entries, matcher);
	return matcher;
}

/**
 * Dictionary matches, case-insensitive, at word boundaries; longest entries first.
 * Persons are also found in the genitive ("Brenners").
 */
export function runDictionary(text: string, entries: DictionaryEntry[], priority: number, followUp = false): Span[] {
	const spans: Span[] = [];
	if (!entries.length) return spans;
	for (const { regex, types, fallback } of matcherFor(entries)) {
		for (const m of text.matchAll(regex)) {
			const type = types.get(lookupKey(m[1])) ?? fallback;
			// "2 m klein" is not Mrs Klein
			if (followUp && type === 'PERSON' && ADJECTIVES.has(m[1])) continue;
			const length = type === 'PERSON' ? m[0].length : m[1].length;
			spans.push({ start: m.index!, end: m.index! + length, type, priority });
		}
	}
	return spans;
}
