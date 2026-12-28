/**
 * Hülle um ein LangChain-Chat-Modell.
 *
 * Prinzip: Das Objekt wird per Object.create(inner) vom echten Modell "abgeleitet".
 * Dadurch bleiben instanceof- und Duck-Typing-Prüfungen von n8n/LangChain gültig,
 * alle Felder (Callbacks, Credentials, Parameter) werden geerbt — überschrieben
 * wird nur `generate()`, der Trichter, durch den invoke/batch/bindTools/
 * withStructuredOutput laufen. Streaming wird abgeschaltet (Fallback auf invoke),
 * weil Kürzel sonst über mehrere Chunks zerrissen werden.
 *
 * Bewusst KEIN import von @langchain/core: n8n bringt seine eigene Kopie mit,
 * eine zweite würde instanceof-Prüfungen brechen. Wo Klassen nötig sind, werden
 * sie zur Laufzeit aus n8ns eigener Installation geladen (loadCore).
 */
import { learnFromText, pseudonymizeField, pseudonymizeText, restoreText, type PseudonymizeOptions, type Session } from './engine';

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyMsg = any;
type StringFn = (s: string) => string;
/** What to do with texts and, within tool arguments, with values whose field name is known. */
interface Replacer {
	text: StringFn;
	field?: (key: string, value: string | number) => string | undefined;
}

export const TOKEN_HINT =
	'Hinweis: Platzhalter im Format «TYP_XXXXX» (z.B. ein PERSON- oder FIRMA-Platzhalter) stehen für vertrauliche Daten wie Personen, Firmen oder Kontaktdaten. ' +
	'Übernimm sie exakt und unverändert, auch als Argumente in Tool-Aufrufen. Erfinde keine neuen Platzhalter und versuche nicht, sie aufzulösen.';

export interface WrapperConfig {
	getSession: () => Session;
	pseudonymize: PseudonymizeOptions;
	addHint: boolean;
	onUnknown: 'warn' | 'error';
	warn: (msg: string) => void;
}

/** Lädt ein @langchain/core-Modul aus n8ns eigener Installation (Fallback: lokal, z.B. Tests). */
export function loadCore(path: string): any {
	const main = require.main;
	if (main) {
		try {
			return main.require(path);
		} catch {
			/* weiter mit lokalem require */
		}
	}
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	return require(path);
}

/** Technische Schlüssel in Nachrichten-/Content-Blöcken (nicht in Tool-Argumenten!) */
const SKIP_KEYS = new Set(['type', 'id', 'name', 'tool_call_id', 'index', 'role', 'mime_type', 'source_type']);
/** Unterhalb dieser Schlüssel stehen Nutzdaten (Tool-Argumente) — dort wird alles bearbeitet */
const PAYLOAD_KEYS = new Set(['args', 'input', 'arguments']);

/**
 * Applies the replacer to all texts. Technical keys are left out, except within tool arguments (payload = true);
 * there the field name rules apply as well, also to numbers.
 */
function deepMap(value: unknown, r: Replacer, key?: string, payload = false): unknown {
	if (payload && key !== undefined && (typeof value === 'string' || typeof value === 'number')) {
		const replaced = r.field?.(key, value);
		if (replaced !== undefined) return replaced;
	}
	if (typeof value === 'string') return !payload && key && SKIP_KEYS.has(key) ? value : r.text(value);
	if (Array.isArray(value)) return value.map((v) => deepMap(v, r, payload ? key : undefined, payload));
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value)) out[k] = deepMap(v, r, k, payload || PAYLOAD_KEYS.has(k));
		return out;
	}
	return value;
}

/** Tool-Argumente: komplett Nutzdaten */
function mapPayload(value: unknown, r: Replacer): unknown {
	return deepMap(value, r, undefined, true);
}

/** JSON-String (z.B. OpenAI-Tool-Argumente) strukturiert bearbeiten, damit Escaping stimmt. */
function mapJsonString(raw: unknown, r: Replacer): unknown {
	if (typeof raw !== 'string') return raw;
	try {
		return JSON.stringify(mapPayload(JSON.parse(raw), r));
	} catch {
		return r.text(raw);
	}
}

export function messageType(m: AnyMsg): string {
	if (typeof m === 'string') return 'human';
	if (Array.isArray(m)) return String(m[0]);
	if (typeof m?._getType === 'function') return m._getType();
	if (typeof m?.getType === 'function') return m.getType();
	return String(m?.role ?? m?.type ?? '');
}

/**
 * Kopiert eine Nachricht (Prototyp bleibt erhalten) und wendet den Replacer auf alle
 * inhaltlichen Felder an: content, tool_calls[].args, invalid_tool_calls,
 * additional_kwargs.tool_calls/function_call.
 */
export function transformMessage(m: AnyMsg, r: Replacer): AnyMsg {
	if (typeof m === 'string') return r.text(m);
	if (Array.isArray(m)) return [m[0], deepMap(m[1], r, 'content')];
	if (!m || typeof m !== 'object') return m;

	const c = Object.assign(Object.create(Object.getPrototypeOf(m)), m);
	const changed: Record<string, unknown> = {};

	if (m.content !== undefined) changed.content = deepMap(m.content, r);
	if (Array.isArray(m.tool_calls)) {
		changed.tool_calls = m.tool_calls.map((tc: AnyMsg) => ({ ...tc, args: mapPayload(tc.args, r) }));
	}
	if (Array.isArray(m.invalid_tool_calls)) {
		changed.invalid_tool_calls = m.invalid_tool_calls.map((tc: AnyMsg) => ({
			...tc,
			args: typeof tc.args === 'string' ? r.text(tc.args) : tc.args,
		}));
	}
	if (Array.isArray(m.tool_call_chunks)) {
		changed.tool_call_chunks = m.tool_call_chunks.map((tc: AnyMsg) => ({
			...tc,
			args: typeof tc.args === 'string' ? r.text(tc.args) : tc.args,
		}));
	}
	if (m.additional_kwargs && typeof m.additional_kwargs === 'object') {
		const ak = { ...m.additional_kwargs };
		if (Array.isArray(ak.tool_calls)) {
			ak.tool_calls = ak.tool_calls.map((tc: AnyMsg) =>
				tc?.function ? { ...tc, function: { ...tc.function, arguments: mapJsonString(tc.function.arguments, r) } } : tc,
			);
		}
		if (ak.function_call?.arguments !== undefined) {
			ak.function_call = { ...ak.function_call, arguments: mapJsonString(ak.function_call.arguments, r) };
		}
		changed.additional_kwargs = ak;
	}

	Object.assign(c, changed);
	// lc_kwargs werden bei Serialisierung/Tracing verwendet — synchron halten
	if (m.lc_kwargs && typeof m.lc_kwargs === 'object') {
		const kw = { ...m.lc_kwargs };
		for (const k of Object.keys(changed)) if (k in kw) kw[k] = changed[k];
		c.lc_kwargs = kw;
	}
	return c;
}

function appendHint(messages: AnyMsg[]): AnyMsg[] {
	const idx = messages.findIndex((m) => messageType(m) === 'system');
	if (idx >= 0) {
		const appendFn = (content: unknown): unknown =>
			typeof content === 'string'
				? `${content}\n\n${TOKEN_HINT}`
				: Array.isArray(content)
					? [...content, { type: 'text', text: TOKEN_HINT }]
					: content;
		const m = messages[idx];
		const copy = Object.assign(Object.create(Object.getPrototypeOf(m)), m);
		copy.content = appendFn(m.content);
		if (m.lc_kwargs) copy.lc_kwargs = { ...m.lc_kwargs, content: copy.content };
		const out = [...messages];
		out[idx] = copy;
		return out;
	}
	try {
		const { SystemMessage } = loadCore('@langchain/core/messages');
		return [new SystemMessage(TOKEN_HINT), ...messages];
	} catch {
		return messages;
	}
}

export function pseudonymizeMessages(messages: AnyMsg[], session: Session, cfg: WrapperConfig): AnyMsg[] {
	const opts = cfg.pseudonymize;
	const field: Replacer['field'] = (key, value) => pseudonymizeField(key, value, session, opts)?.text;
	// First pass: a name recognised in the last tool result is then hidden in the first message as well.
	const learn = (s: string): string => {
		learnFromText(s, session, opts);
		return s;
	};
	for (const m of messages) transformMessage(m, { text: learn, field });
	const out = messages.map((m) => transformMessage(m, { text: (s) => pseudonymizeText(s, session, opts).text, field }));
	return cfg.addHint && session.size > 0 ? appendHint(out) : out;
}

export function restoreMessage(m: AnyMsg, session: Session, unknown: string[]): AnyMsg {
	return transformMessage(m, {
		text: (s) => {
			const r = restoreText(s, session);
			unknown.push(...r.unknown);
			return r.text;
		},
	});
}

function handleUnknown(unknown: string[], cfg: WrapperConfig): void {
	if (!unknown.length) return;
	const list = [...new Set(unknown)].join(', ');
	if (cfg.onUnknown === 'error') throw new Error(`Unbekannte Kürzel in der Modell-Antwort: ${list}`);
	cfg.warn(`Pseudonymizer: unbekannte Kürzel in der Modell-Antwort (unverändert gelassen): ${list}`);
}

export function wrapChatModel<T extends object>(inner: T, cfg: WrapperConfig): T {
	const base = inner as AnyMsg;
	if (typeof base.generate !== 'function') {
		throw new Error('Das angeschlossene Modell ist kein LangChain-Chat-Modell (generate() fehlt)');
	}
	const baseGenerate = base.generate as (...args: unknown[]) => Promise<AnyMsg>;
	const wrapped = Object.create(inner) as AnyMsg;

	// Kein Token-Streaming: Kürzel könnten über Chunks zerrissen werden.
	wrapped.disableStreaming = true;
	wrapped.streaming = false;
	wrapped.__pseudonymizerWrapped = true;

	wrapped.generate = async function (messages: AnyMsg[][], options?: unknown, callbacks?: unknown) {
		const session = cfg.getSession();
		const pseudo = messages.map((list) => pseudonymizeMessages(list, session, cfg));
		const result = await baseGenerate.call(this, pseudo, options, callbacks);
		const unknown: string[] = [];
		const generations = result.generations.map((gens: AnyMsg[]) =>
			gens.map((g: AnyMsg) => {
				const text = typeof g.text === 'string' ? restoreText(g.text, session).text : g.text;
				const restored = Object.assign(Object.create(Object.getPrototypeOf(g)), g, { text });
				if (g.message) restored.message = restoreMessage(g.message, session, unknown);
				return restored;
			}),
		);
		handleUnknown(unknown, cfg);
		return { ...result, generations };
	};

	/**
	 * bindTools/withStructuredOutput laufen über withConfig(). Manche Modelle
	 * (z.B. ChatOpenAI ab @langchain/openai 1.4) liefern dort eine NEUE Instanz
	 * aus ihren Feldern statt eines RunnableBinding auf `this` — die Hülle wäre
	 * damit weg und das Modell bekäme Klartext. Neue Modell-Instanzen werden
	 * deshalb ebenfalls umhüllt.
	 */
	const baseWithConfig = base.withConfig as ((config: unknown) => AnyMsg) | undefined;
	if (typeof baseWithConfig === 'function') {
		wrapped.withConfig = function (config: unknown) {
			const result = baseWithConfig.call(this, config);
			if (
				result &&
				result !== this &&
				typeof result.generate === 'function' &&
				result.__pseudonymizerWrapped !== true
			) {
				return wrapChatModel(result, cfg);
			}
			return result;
		};
	}

	/**
	 * Fallback für APIs, die _streamResponseChunks direkt aufrufen (z.B. das neue
	 * streamEvents ohne version): Antwort komplett erzeugen, als EIN Chunk liefern.
	 */
	wrapped._streamResponseChunks = async function* (messages: AnyMsg[], options?: AnyMsg) {
		const { signal, ...rest } = options ?? {};
		const result = await this.generate([messages], { ...rest, signal });
		const gen = result.generations[0][0];
		const msg = gen.message ?? {};
		const { AIMessageChunk } = loadCore('@langchain/core/messages');
		const { ChatGenerationChunk } = loadCore('@langchain/core/outputs');
		const toolCallChunks = Array.isArray(msg.tool_calls)
			? msg.tool_calls.map((tc: AnyMsg, index: number) => ({
					name: tc.name,
					args: JSON.stringify(tc.args ?? {}),
					id: tc.id,
					index,
					type: 'tool_call_chunk',
				}))
			: undefined;
		yield new ChatGenerationChunk({
			text: gen.text ?? '',
			message: new AIMessageChunk({
				content: msg.content ?? gen.text ?? '',
				additional_kwargs: msg.additional_kwargs ?? {},
				response_metadata: msg.response_metadata ?? {},
				tool_call_chunks: toolCallChunks,
				usage_metadata: msg.usage_metadata,
				id: msg.id,
			}),
			generationInfo: gen.generationInfo,
		});
	};

	return wrapped as T;
}
