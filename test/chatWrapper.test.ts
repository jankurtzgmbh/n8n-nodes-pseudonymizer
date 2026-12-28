import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import { tool } from '@langchain/core/tools';
import { z } from 'zod';

import { TOKEN_HINT, wrapChatModel, type WrapperConfig } from '../lib/chatWrapper';
import { DEFAULT_KEY_FIELDS, keyFieldDetectors, parseDictionary, BUILTIN_DETECTORS } from '../lib/detectors';
import { Session, pseudonymizeText, restoreText } from '../lib/engine';
import { deleteSession, getOrCreateSession, vaultKey } from '../lib/vault';

/**
 * Simuliertes Modell: protokolliert, was es "sieht", und spielt ein Skript ab.
 * Das Skript bekommt die gesehenen Nachrichten und kann Kürzel daraus zitieren —
 * wie ein echtes LLM.
 */
type Script = (seen: BaseMessage[]) => AIMessage;

class RecordingModel extends BaseChatModel {
	seen: BaseMessage[][] = [];
	boundTools: unknown[] = [];
	constructor(private script: Script[]) {
		super({});
	}
	_llmType(): string {
		return 'recording';
	}
	bindTools(tools: unknown[]) {
		this.boundTools = tools;
		return this.withConfig({ tools } as never);
	}
	async _generate(messages: BaseMessage[]): Promise<ChatResult> {
		this.seen.push(messages);
		const step = this.script[Math.min(this.seen.length - 1, this.script.length - 1)];
		const message = step(messages);
		return { generations: [{ text: typeof message.content === 'string' ? message.content : '', message }] };
	}
}

const PII = ['Sabine', 'Brenner', 'Gartenlust', 'DE89', 's.brenner@', 'Musterstraße', 'Musterstadt', '0171'];

function allText(msgs: BaseMessage[]): string {
	return JSON.stringify(
		msgs.map((m) => ({ c: m.content, tc: (m as AIMessage).tool_calls, ak: m.additional_kwargs })),
	);
}

function assertNoLeak(msgs: BaseMessage[]): void {
	const t = allText(msgs);
	for (const p of PII) assert.ok(!t.includes(p), `Leck "${p}" an das Modell:\n${t}`);
}

function token(text: string, type: string): string {
	const m = text.match(new RegExp(`«${type}_[A-Z0-9]{5}»`));
	assert.ok(m, `kein ${type}-Kürzel in: ${text}`);
	return m![0];
}

let execCounter = 0;
function setup(script: Script[], cfg: Partial<WrapperConfig> = {}) {
	const key = vaultKey(`test-${++execCounter}`, 'default');
	const warnings: string[] = [];
	const inner = new RecordingModel(script);
	const model = wrapChatModel(inner, {
		getSession: () => getOrCreateSession(key, { mode: 'random' }, 5),
		pseudonymize: {
			detectors: [...keyFieldDetectors(DEFAULT_KEY_FIELDS), ...BUILTIN_DETECTORS.filter((d) => d.defaultOn)],
			dictionary: parseDictionary({ FIRMA: ['Gartenlust GmbH'] }),
			learnNames: true,
		},
		addHint: true,
		onUnknown: 'warn',
		warn: (m) => warnings.push(m),
		...cfg,
	});
	return { inner, model, key, warnings };
}

const SYSTEM = new SystemMessage('Du bist Assistent im Vertriebsinnendienst.');
const USER = new HumanMessage(
	'Frau Sabine Brenner von der Gartenlust GmbH (s.brenner@gartenlust.example, 0171 2345678) fragt nach ihrer offenen Rechnung. Bitte Kunde suchen und antworten.',
);

test('Hülle bleibt ein echtes LangChain-Chat-Modell', () => {
	const { model, inner } = setup([() => new AIMessage('ok')]);
	assert.ok(model instanceof BaseChatModel);
	assert.ok(model instanceof RecordingModel);
	assert.equal((model as unknown as { disableStreaming: boolean }).disableStreaming, true);
	assert.equal(inner.disableStreaming, false, 'Original-Modell bleibt unverändert');
});

test('Modell sieht nur Kürzel, Antwort kommt im Klartext zurück, Hinweis wird angehängt', async () => {
	const { model, inner } = setup([
		(seen) => new AIMessage(`Ich schreibe ${token(allText(seen), 'PERSON')} von ${token(allText(seen), 'FIRMA')} an.`),
	]);
	const res = await model.invoke([SYSTEM, USER]);
	assertNoLeak(inner.seen[0]);
	assert.ok(String(inner.seen[0][0].content).includes(TOKEN_HINT));
	assert.equal(res.content, 'Ich schreibe Sabine Brenner von Gartenlust GmbH an.');
});

test('Agent-Schleife: Tool-Argumente im Klartext, Tool-Ergebnis pseudonymisiert, gleiche Kürzel über Runden', async () => {
	let firmaToken = '';
	const { model, inner } = setup([
		// Runde 1: Modell ruft Tool mit Kürzel auf
		(seen) => {
			firmaToken = token(allText(seen), 'FIRMA');
			return new AIMessage({
				content: '',
				tool_calls: [{ id: 'call_1', name: 'kunde_suchen', args: { name: firmaToken } }],
			});
		},
		// Runde 2: Modell fasst Tool-Ergebnis zusammen und zitiert Kürzel daraus
		(seen) => {
			const t = allText(seen);
			return new AIMessage(
				`${token(t, 'FIRMA')} sitzt in ${token(t, 'ORT')}, ${token(t, 'ADRESSE')}. IBAN ${token(t, 'IBAN')}.`,
			);
		},
	]);

	const kundeSuchen = tool(async ({ name }: { name: string }) => JSON.stringify({ name }), {
		name: 'kunde_suchen',
		description: 'Sucht einen Kunden im ERP',
		schema: z.object({ name: z.string() }),
	});
	const bound = model.bindTools!([kundeSuchen]);

	// --- Runde 1
	const r1 = (await bound.invoke([SYSTEM, USER])) as AIMessage;
	assertNoLeak(inner.seen[0]);
	assert.equal(r1.tool_calls![0].args.name, 'Gartenlust GmbH', 'Tool bekommt Klartext');
	assert.equal((model as unknown as RecordingModel).boundTools.length, 1, 'bindTools der Modellklasse wurde aufgerufen');

	// Tool liefert ERP-Daten (JSON mit Feldnamen + XML-Schnipsel)
	const erp = JSON.stringify({
		customerNumber: '51234',
		companyName: 'Gartenlust GmbH',
		street: 'Musterstraße 13',
		zipCode: '12345',
		city: 'Musterstadt',
		iban: 'DE89 3704 0044 0532 0130 00',
		contactPerson: 'Sabine Brenner',
		note: '<email>s.brenner@gartenlust.example</email>',
	});

	// --- Runde 2 (der Agent schickt den Verlauf im Klartext zurück)
	const r2 = (await bound.invoke([SYSTEM, USER, r1, new ToolMessage({ content: erp, tool_call_id: 'call_1' })])) as AIMessage;
	assertNoLeak(inner.seen[1]);
	const seen2 = allText(inner.seen[1]);
	assert.ok(seen2.includes('51234'), 'Kundennummer bleibt lesbar');
	assert.ok(seen2.includes(firmaToken.slice(1, -1)), 'gleiches FIRMA-Kürzel wie in Runde 1');
	assert.equal(
		r2.content,
		'Gartenlust GmbH sitzt in Musterstadt, Musterstraße 13. IBAN DE89 3704 0044 0532 0130 00.',
	);
});

/** Wie ChatOpenAI ab @langchain/openai 1.4: withConfig() liefert eine NEUE Instanz statt eines Bindings. */
class FreshInstanceModel extends RecordingModel {
	constructor(
		private scriptRef: Script[],
		private shared: { seen: BaseMessage[][] },
	) {
		super(scriptRef);
		this.seen = shared.seen;
	}
	withConfig(_config: unknown) {
		return new FreshInstanceModel(this.scriptRef, this.shared) as never;
	}
}

test('Agent mit Modell, dessen withConfig eine neue Instanz baut (ChatOpenAI 1.4): Hülle bleibt erhalten', async () => {
	const shared = { seen: [] as BaseMessage[][] };
	const script: Script[] = [(seen) => new AIMessage(`Hallo ${token(allText(seen), 'PERSON')}.`)];
	const model = wrapChatModel(new FreshInstanceModel(script, shared), {
		getSession: () => getOrCreateSession(vaultKey(`test-fresh-${++execCounter}`, 'default'), { mode: 'random' }, 5),
		pseudonymize: {
			detectors: [...keyFieldDetectors(DEFAULT_KEY_FIELDS), ...BUILTIN_DETECTORS.filter((d) => d.defaultOn)],
			dictionary: parseDictionary({ FIRMA: ['Gartenlust GmbH'] }),
			learnNames: true,
		},
		addHint: true,
		onUnknown: 'warn',
		warn: () => {},
	});
	const kundeSuchen = tool(async () => '', {
		name: 'kunde_suchen',
		description: 'Sucht einen Kunden im ERP',
		schema: z.object({ name: z.string() }),
	});
	const bound = model.bindTools!([kundeSuchen]);
	assert.equal((bound as unknown as { __pseudonymizerWrapped?: boolean }).__pseudonymizerWrapped, true);
	const res = (await bound.invoke([SYSTEM, USER])) as AIMessage;
	assertNoLeak(shared.seen[0]);
	assert.equal(res.content, 'Hallo Sabine Brenner.');
});

test('OpenAI-Rohformat: additional_kwargs.tool_calls werden strukturiert zurückgesetzt (Escaping korrekt)', async () => {
	const { model, inner } = setup(
		[
			(seen) => {
				const f = token(allText(seen), 'FIRMA');
				return new AIMessage({
					content: '',
					additional_kwargs: {
						tool_calls: [
							{ id: 'c1', type: 'function', function: { name: 'mail', arguments: JSON.stringify({ an: f, betreff: `Angebot für ${f}` }) } },
						],
					},
				});
			},
		],
		{
			pseudonymize: { detectors: [], dictionary: parseDictionary({ FIRMA: ['Bäckerei "Zum Korn"'] }), learnNames: false },
		},
	);
	const res = (await model.invoke([new HumanMessage('Angebot an Bäckerei "Zum Korn" schicken')])) as AIMessage;
	assert.ok(!allText(inner.seen[0]).includes('Korn'));
	const raw = (res.additional_kwargs.tool_calls as Array<{ function: { arguments: string } }>)[0].function.arguments;
	assert.deepEqual(JSON.parse(raw), { an: 'Bäckerei "Zum Korn"', betreff: 'Angebot für Bäckerei "Zum Korn"' });
});

test('stream() fällt auf einen kompletten, zurückgesetzten Chunk zurück', async () => {
	const { model, inner } = setup([(seen) => new AIMessage(`Hallo ${token(allText(seen), 'PERSON')}!`)]);
	const chunks: string[] = [];
	for await (const c of await model.stream([USER])) chunks.push(String(c.content));
	assertNoLeak(inner.seen[0]);
	assert.equal(chunks.join(''), 'Hallo Sabine Brenner!');
});

test('_streamResponseChunks direkt (neues streamEvents) ist ebenfalls geschützt', async () => {
	const { model, inner } = setup([(seen) => new AIMessage(`Hallo ${token(allText(seen), 'PERSON')}!`)]);
	const gen = (model as unknown as { _streamResponseChunks: (m: BaseMessage[], o: object) => AsyncGenerator<{ text: string }> })._streamResponseChunks([USER], {});
	const out: string[] = [];
	for await (const c of gen) out.push(c.text);
	assertNoLeak(inner.seen[0]);
	assert.equal(out.join(''), 'Hallo Sabine Brenner!');
});

test('Erfundene Kürzel: Warnung bzw. Fehler', async () => {
	const w = setup([() => new AIMessage('Grüße an «PERSON_ZZZZZ»')]);
	await w.model.invoke([USER]);
	assert.equal(w.warnings.length, 1);

	const e = setup([() => new AIMessage('Grüße an «PERSON_ZZZZZ»')], { onUnknown: 'error' });
	await assert.rejects(() => e.model.invoke([USER]), /Unbekannte Kürzel/);
});

test('Zusammenspiel mit dem Pseudonymisieren-Node (gemeinsame Zuordnung)', async () => {
	const { model, inner, key } = setup([(seen) => new AIMessage(`Antwort an ${token(allText(seen), 'EMAIL')}`)]);
	// Hauptfluss hat vorher schon pseudonymisiert (gleiche Ausführung + Scope)
	const session = getOrCreateSession(key, { mode: 'random' }, 5);
	const pre = pseudonymizeText('Mail von max@firma.example', session).text;
	const res = await model.invoke([new HumanMessage(pre)]);
	assert.ok(allText(inner.seen[0]).includes(token(pre, 'EMAIL')), 'vorhandenes Kürzel bleibt');
	assert.equal(session.size, 1, 'nicht doppelt ersetzt');
	assert.equal(res.content, 'Antwort an max@firma.example');
	deleteSession(key);
});

test('Feldnamen-Regeln: JSON (inkl. Escapes) und XML', () => {
	const s = new Session({ mode: 'random' });
	const opts = { detectors: keyFieldDetectors(DEFAULT_KEY_FIELDS), dictionary: [], learnNames: false };
	const json = '{"city":"Kirchberg an der Murr","lastName":"O\\"Neill","itemName":"Lounge Sessel"}';
	const r = pseudonymizeText(json, s, opts);
	assert.doesNotThrow(() => JSON.parse(r.text), 'JSON bleibt gültig');
	assert.ok(!r.text.includes('Kirchberg') && !r.text.includes('Neill'));
	assert.ok(r.text.includes('Lounge Sessel'), 'Artikelname bleibt');
	assert.equal(restoreText(token(r.text, 'PERSON'), s).text, 'O"Neill', 'Klartext ist unescaped gespeichert');

	const xml = '<ns:customer><ns:companyName>Gartenlust GmbH</ns:companyName><city>Musterstadt</city></ns:customer>';
	const x = pseudonymizeText(xml, s, opts).text;
	assert.ok(!x.includes('Gartenlust') && !x.includes('Musterstadt') && x.includes('</ns:companyName>'), x);
});
