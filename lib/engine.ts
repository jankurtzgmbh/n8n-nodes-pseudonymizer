import {
	BUILTIN_DETECTORS,
	DictionaryEntry,
	RegexDetector,
	Span,
	nameVariants,
	runDictionary,
	runRegexDetector,
} from './detectors';
import {
	DEFAULT_DELIMITERS,
	Delimiters,
	buildTokenRegex,
	formatToken,
	hmacSuffix,
	normalizeType,
	randomSuffix,
	tokenCore,
} from './token';

export type TokenMode = 'random' | 'hmac';

export interface SessionOptions {
	mode: TokenMode;
	secret?: string;
	delimiters?: Delimiters;
}

export interface MappingEntry {
	type: string;
	value: string;
}

/** Serialisierbare Zuordnung Kürzel-Kern -> Klartext */
export type MappingSnapshot = Record<string, MappingEntry>;

/**
 * Schlüssel für "gleicher Wert". Groß-/Kleinschreibung zählt (sonst ginge sie beim
 * Zurückersetzen verloren) — außer bei E-Mail-Adressen, die sind case-insensitiv.
 */
function normalizeValue(v: string, type = ''): string {
	const collapsed = v.replace(/\s+/g, ' ').trim();
	return type === 'EMAIL' ? collapsed.toLowerCase() : collapsed;
}

/** Very short values ("-", "Au", "12") would hit unrelated text. */
function isDistinctive(value: string): boolean {
	const v = value.trim();
	return /\p{L}/u.test(v) ? v.length >= 3 : v.replace(/\D/g, '').length >= 5;
}

/**
 * Eine Session = eine Zuordnungstabelle. Innerhalb der Session bekommt
 * derselbe Wert immer dasselbe Kürzel (auch über mehrere Items hinweg).
 */
export class Session {
	readonly mode: TokenMode;
	readonly delimiters: Delimiters;
	private readonly secret?: string;
	/** "PERSON_K7Q2M" -> { type, value } */
	private readonly forward = new Map<string, MappingEntry>();
	/** "PERSON\0hans meier" -> "PERSON_K7Q2M" */
	private readonly reverse = new Map<string, string>();

	constructor(opts: SessionOptions) {
		this.mode = opts.mode;
		this.delimiters = opts.delimiters ?? DEFAULT_DELIMITERS;
		if (opts.mode === 'hmac') {
			if (!opts.secret || opts.secret.length < 16) {
				throw new Error('Feste Kürzel (HMAC) brauchen ein Secret mit mindestens 16 Zeichen');
			}
			this.secret = opts.secret;
		}
	}

	get size(): number {
		return this.forward.size;
	}

	private known?: { size: number; names: boolean; entries: DictionaryEntry[] };

	/** Values that already have a token, to be found again wherever they occur. */
	knownValues(names: boolean): DictionaryEntry[] {
		if (this.known?.size === this.size && this.known.names === names) return this.known.entries;
		const entries: DictionaryEntry[] = [];
		for (const { type, value } of this.forward.values()) {
			if (type === 'PERSON') {
				if (names) entries.push(...nameVariants(value).map((v) => ({ value: v, type })));
			} else if (isDistinctive(value)) {
				entries.push({ value, type });
			}
		}
		this.known = { size: this.size, names, entries };
		return entries;
	}

	get types(): Set<string> {
		return new Set([...this.forward.values()].map((e) => e.type));
	}

	/** Liefert das (ggf. neue) Kürzel inkl. Begrenzer für einen Wert. */
	tokenFor(rawType: string, value: string): string {
		const type = normalizeType(rawType);
		const key = `${type}\u0000${normalizeValue(value, type)}`;
		let core = this.reverse.get(key);
		if (!core) {
			core = this.newCore(type, normalizeValue(value, type));
			this.forward.set(core, { type, value });
			this.reverse.set(key, core);
		}
		const [t, s] = core.split('_');
		return formatToken(t, s, this.delimiters);
	}

	private newCore(type: string, normalized: string): string {
		for (let attempt = 0; attempt < 50; attempt++) {
			const suffix =
				this.mode === 'hmac' ? hmacSuffix(this.secret!, type, normalized, undefined, attempt) : randomSuffix();
			const core = tokenCore(type, suffix);
			if (!this.forward.has(core)) return core;
		}
		throw new Error('Konnte kein eindeutiges Kürzel erzeugen');
	}

	lookup(core: string): MappingEntry | undefined {
		return this.forward.get(core);
	}

	coresIn(): string[] {
		return [...this.forward.keys()];
	}

	toJSON(): MappingSnapshot {
		return Object.fromEntries(this.forward);
	}

	static fromSnapshot(snapshot: MappingSnapshot, opts: SessionOptions): Session {
		const s = new Session(opts);
		for (const [core, entry] of Object.entries(snapshot)) {
			s.forward.set(core, entry);
			s.reverse.set(`${entry.type}\u0000${normalizeValue(entry.value, entry.type)}`, core);
		}
		return s;
	}
}

// ---------------------------------------------------------------------------

export interface PseudonymizeOptions {
	detectors: RegexDetector[];
	dictionary: DictionaryEntry[];
	/** Namen, die über Anrede erkannt wurden, im ganzen Text nachziehen */
	learnNames: boolean;
	/** field name (lower case) -> type, for item fields and tool arguments */
	keyFields?: Map<string, string>;
}

export const DEFAULT_PSEUDONYMIZE_OPTIONS: PseudonymizeOptions = {
	detectors: BUILTIN_DETECTORS.filter((d) => d.defaultOn),
	dictionary: [],
	learnNames: true,
};

export interface PseudonymizeResult {
	text: string;
	replacements: number;
	byType: Record<string, number>;
}

/**
 * Überlappungen auflösen: bestehende Kürzel zuerst, dann längster Treffer
 * (eine E-Mail schlägt den Namen darin), dann Priorität, dann früher.
 */
function resolveSpans(spans: Span[]): Span[] {
	const sorted = [...spans].sort(
		(a, b) =>
			(a.priority < 0 ? 0 : 1) - (b.priority < 0 ? 0 : 1) ||
			b.end - b.start - (a.end - a.start) ||
			a.priority - b.priority ||
			a.start - b.start,
	);
	const taken: Span[] = [];
	for (const s of sorted) {
		if (taken.some((t) => s.start < t.end && t.start < s.end)) continue;
		taken.push(s);
	}
	return taken.sort((a, b) => a.start - b.start);
}

/** Bereiche, die bereits Kürzel sind, nicht erneut anfassen (idempotent). */
function existingTokenSpans(text: string, session: Session): Span[] {
	const re = buildTokenRegex(session.delimiters);
	const out: Span[] = [];
	for (const m of text.matchAll(re)) {
		if (session.lookup(`${m[1].toUpperCase()}_${m[2].toUpperCase()}`)) {
			out.push({ start: m.index!, end: m.index! + m[0].length, type: '__TOKEN__', priority: -1 });
		}
	}
	return out;
}

function detect(text: string, session: Session, opts: PseudonymizeOptions, known: DictionaryEntry[]): Span[] {
	const spans: Span[] = [...existingTokenSpans(text, session), ...runDictionary(text, opts.dictionary, 0)];
	opts.detectors.forEach((d, i) => spans.push(...runRegexDetector(text, d, 10 + i)));
	spans.push(...runDictionary(text, known, 1000, true)); // known values last
	return resolveSpans(spans);
}

/**
 * Registers everything recognisable in a text without changing it. Run over all texts that go out together
 * first, so that a value recognised in the last one is hidden in the first one as well.
 */
export function learnFromText(text: string, session: Session, opts: PseudonymizeOptions): void {
	if (!text) return;
	for (const s of detect(text, session, opts, [])) {
		if (s.type !== '__TOKEN__') session.tokenFor(s.type, s.value ?? text.slice(s.start, s.end));
	}
}

/** Longer values are a text (a field "mail" with the whole mail), not a single value. */
const MAX_FIELD_LENGTH = 200;

/**
 * Value of a field whose name says what it holds: replaced as a whole, whatever it looks like.
 * Tokens that are already in it stay. Returns undefined if the field has no rule.
 */
export function pseudonymizeField(
	key: string | undefined,
	value: string | number,
	session: Session,
	opts: PseudonymizeOptions,
): PseudonymizeResult | undefined {
	const type = key === undefined ? undefined : opts.keyFields?.get(key.toLowerCase());
	const text = String(value);
	if (!type || !text.trim() || text.length > MAX_FIELD_LENGTH) return undefined;
	let out = '';
	let cursor = 0;
	let replacements = 0;
	const replaceRest = (part: string): string => {
		if (!/[\p{L}\p{N}]/u.test(part)) return part;
		replacements++;
		const [, before, core, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(part)!;
		return before + session.tokenFor(type, core) + after;
	};
	for (const s of existingTokenSpans(text, session)) {
		out += replaceRest(text.slice(cursor, s.start)) + text.slice(s.start, s.end);
		cursor = s.end;
	}
	out += replaceRest(text.slice(cursor));
	return { text: out, replacements, byType: replacements ? { [type]: replacements } : {} };
}

export function pseudonymizeText(
	text: string,
	session: Session,
	opts: PseudonymizeOptions = DEFAULT_PSEUDONYMIZE_OPTIONS,
): PseudonymizeResult {
	if (!text) return { text, replacements: 0, byType: {} };

	learnFromText(text, session, opts);
	const spans = detect(text, session, opts, session.knownValues(opts.learnNames));

	let out = '';
	let cursor = 0;
	const byType: Record<string, number> = {};
	let replacements = 0;
	for (const s of spans) {
		out += text.slice(cursor, s.start);
		if (s.type === '__TOKEN__') {
			out += text.slice(s.start, s.end);
		} else {
			const quote = s.quote ?? '';
			out += quote + session.tokenFor(s.type, s.value ?? text.slice(s.start, s.end)) + quote;
			byType[s.type] = (byType[s.type] ?? 0) + 1;
			replacements++;
		}
		cursor = s.end;
	}
	out += text.slice(cursor);
	return { text: out, replacements, byType };
}

// ---------------------------------------------------------------------------

export interface RestoreResult {
	text: string;
	restored: number;
	/** Kürzel im Output, die nicht in der Zuordnung stehen (Halluzination/Verfälschung) */
	unknown: string[];
}

const isJson = (text: string): boolean => {
	if (!/^\s*[[{]/.test(text)) return false;
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
};

export function restoreText(text: string, session: Session): RestoreResult {
	if (!text) return { text, restored: 0, unknown: [] };
	const knownTypes = session.types;
	const unknown: string[] = [];
	let restored = 0;
	const re = buildTokenRegex(session.delimiters);

	const restorePart = (part: string): string => {
		const json = isJson(part);
		return part.replace(re, (match, type: string, suffix: string) => {
			const core = `${type.toUpperCase()}_${suffix.toUpperCase()}`;
			const entry = session.lookup(core);
			if (entry) {
				restored++;
				if (!json) return entry.value;
				// In JSON the value has to be escaped, and quotes belong to the JSON, not to the token.
				const [open, close] = [match.startsWith('"') ? '"' : '', match.endsWith('"') ? '"' : ''];
				return open + JSON.stringify(entry.value).slice(1, -1) + close;
			}
			// Nur als "unbekannt" melden, wenn der Typ zu uns gehört — sonst ist es
			// normaler Text wie "snake_cases".
			if (knownTypes.has(type.toUpperCase())) unknown.push(match);
			return match;
		});
	};

	// Models often wrap JSON in a code block with text around it: treat block and text separately.
	const out = text
		.split(/(```[^\n`]*\n[\s\S]*?```)/)
		.map((part) => {
			const block = /^(```[^\n`]*\n)([\s\S]*?)(```)$/.exec(part);
			return block ? block[1] + restorePart(block[2]) + block[3] : restorePart(part);
		})
		.join('');
	return { text: out, restored, unknown };
}

/** Alle Kürzel, die in einem Text vorkommen (Kern-Form). */
export function tokensIn(text: string, session: Session): Set<string> {
	const found = new Set<string>();
	for (const m of text.matchAll(buildTokenRegex(session.delimiters))) {
		const core = `${m[1].toUpperCase()}_${m[2].toUpperCase()}`;
		if (session.lookup(core)) found.add(core);
	}
	return found;
}
