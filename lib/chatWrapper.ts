/**
 * Wrapper around a LangChain chat model.
 *
 * Principle: the object is derived from the real model with Object.create(inner).
 * The instanceof and duck typing checks of n8n and LangChain stay valid and all
 * fields (callbacks, credentials, parameters) are inherited. Only `generate()` is
 * overridden, because invoke, batch, bindTools and withStructuredOutput all go
 * through it. Streaming is switched off (falls back to invoke), because tokens
 * could otherwise be torn apart between chunks.
 *
 * @langchain/core is NOT imported on purpose: n8n brings its own copy, and a second
 * one would break instanceof checks. Where classes are needed, they are loaded from
 * the n8n installation at run time (loadCore).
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
	'Note: placeholders in the format «TYPE_XXXXX» (for example a PERSON or FIRMA placeholder) stand for confidential data such as people, companies or contact details. ' +
	'Copy them exactly and unchanged, also as arguments of tool calls. Do not invent new placeholders and do not try to resolve them.';

export interface WrapperConfig {
	getSession: () => Session;
	pseudonymize: PseudonymizeOptions;
	addHint: boolean;
	onUnknown: 'warn' | 'error';
	warn: (msg: string) => void;
}

/** Loads a @langchain/core module from the n8n installation (fallback: the local one, for example in tests). */
export function loadCore(path: string): any {
	const main = require.main;
	if (main) {
		try {
			return main.require(path);
		} catch {
			/* go on with the local require */
		}
	}
	// eslint-disable-next-line @typescript-eslint/no-require-imports
	return require(path);
}

/** Technical keys in messages and content blocks (not in tool arguments!) */
const SKIP_KEYS = new Set(['type', 'id', 'name', 'tool_call_id', 'index', 'role', 'mime_type', 'source_type']);
/** Below these keys there is payload (tool arguments), where everything is processed */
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

/** Tool arguments: payload throughout */
function mapPayload(value: unknown, r: Replacer): unknown {
	return deepMap(value, r, undefined, true);
}

/** Processes a JSON string (for example OpenAI tool arguments) as a structure, so that the escaping is right. */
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
 * Copies a message (the prototype is kept) and applies the replacer to all fields
 * with content: content, tool_calls[].args, invalid_tool_calls,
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
	// lc_kwargs are used for serialisation and tracing, so keep them in step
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
	if (cfg.onUnknown === 'error') throw new Error(`Unknown tokens in the answer of the model: ${list}`);
	cfg.warn(`Pseudonymizer: unknown tokens in the answer of the model (left unchanged): ${list}`);
}

export function wrapChatModel<T extends object>(inner: T, cfg: WrapperConfig): T {
	const base = inner as AnyMsg;
	if (typeof base.generate !== 'function') {
		throw new Error('The connected model is not a LangChain chat model (generate() is missing)');
	}
	const baseGenerate = base.generate as (...args: unknown[]) => Promise<AnyMsg>;
	const wrapped = Object.create(inner) as AnyMsg;

	// No token streaming: tokens could be torn apart between chunks.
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
	 * bindTools and withStructuredOutput go through withConfig(). Some models (such as
	 * ChatOpenAI from @langchain/openai 1.4 on) return a NEW instance built from their
	 * fields instead of a RunnableBinding on `this`. The wrapper would be lost and the
	 * model would get plain text, so new model instances are wrapped as well.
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
	 * Fallback for APIs that call _streamResponseChunks directly (such as the new
	 * streamEvents without version): create the whole answer and return it as ONE chunk.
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
