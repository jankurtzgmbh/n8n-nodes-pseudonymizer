import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';
import type { ChatResult } from '@langchain/core/outputs';
import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';

import { wrapChatModel } from '../lib/chatWrapper';
import { Session, pseudonymizeText, restoreText } from '../lib/engine';
import { buildPseudonymizeOptions } from '../lib/params';
import { BUILTIN_DETECTORS, DEFAULT_KEY_FIELDS } from '../lib/detectors';
import { Depseudonymize } from '../nodes/Depseudonymize/Depseudonymize.node';
import { Pseudonymize } from '../nodes/Pseudonymize/Pseudonymize.node';

/** Node parameters as a new node has them. */
const DEFAULTS: Record<string, unknown> = {
	tokenMode: 'random',
	fields: '',
	detectors: BUILTIN_DETECTORS.filter((d) => d.defaultOn).map((d) => d.id),
	keyFields: JSON.stringify(DEFAULT_KEY_FIELDS),
	options: {},
	mappingSource: 'vault',
	onUnknown: 'error',
};

const options = (learnNames = true) => buildPseudonymizeOptions((name, _i, fallback) => DEFAULTS[name] ?? fallback, 0, learnNames);

function replace(text: string, session = new Session({ mode: 'random' })): string {
	const out = pseudonymizeText(text, session, options()).text;
	assert.equal(restoreText(out, session).text, text, 'putting back gives the original text');
	return out;
}

function assertHidden(out: unknown, ...words: string[]): void {
	const text = typeof out === 'string' ? out : JSON.stringify(out);
	for (const w of words) assert.ok(!text.includes(w), `plain text "${w}" left in: ${text}`);
}

let executions = 0;
async function runNode(node: Pseudonymize | Depseudonymize, json: IDataObject[], executionId: string, params: IDataObject = {}) {
	const all: Record<string, unknown> = { ...DEFAULTS, ...params };
	const context = {
		getInputData: () => json.map((j) => ({ json: j })),
		getNodeParameter: (name: string, _i: number, fallback?: unknown) => all[name] ?? fallback,
		getExecutionId: () => executionId,
		getNode: () => ({ name: 'test', type: 'test', typeVersion: 1 }),
		continueOnFail: () => false,
	};
	const [items] = await node.execute.call(context as unknown as IExecuteFunctions);
	return items.map((i) => i.json);
}
const hide = (json: IDataObject[], id = `gaps-${++executions}`, params: IDataObject = {}) => runNode(new Pseudonymize(), json, id, params);

class RecordingModel extends BaseChatModel {
	readonly seen: BaseMessage[] = [];
	_llmType(): string {
		return 'recording';
	}
	async _generate(messages: BaseMessage[]): Promise<ChatResult> {
		// the wrapper is derived from this object, so change the list instead of assigning a new one
		this.seen.push(...messages);
		return { generations: [{ text: 'ok', message: new AIMessage('ok') }] };
	}
}

async function seenByModel(messages: BaseMessage[]): Promise<string> {
	const inner = new RecordingModel({});
	const session = new Session({ mode: 'random' });
	const model = wrapChatModel(inner, {
		getSession: () => session,
		pseudonymize: options(),
		addHint: false,
		onUnknown: 'warn',
		warn: () => {},
	});
	await model.invoke(messages);
	assert.equal(inner.seen.length, messages.length);
	return JSON.stringify(inner.seen.map((m) => [m.content, (m as AIMessage).tool_calls, m.additional_kwargs]));
}

// ---------- Recognised values are found again everywhere ----------

test('Wrapper: a recognised name is hidden in every message, also in earlier ones, tool arguments and tool results', async () => {
	const seen = await seenByModel([
		new HumanMessage('Was wissen wir über Sabine Brenner?'),
		new HumanMessage('Frau Sabine Brenner hat angerufen.'),
		new AIMessage({ content: '', tool_calls: [{ id: 'c1', name: 'suche', args: { query: 'Sabine Brenner' } }] }),
		new ToolMessage({ content: 'Letzter Kontakt: Brenner, Sabine. Brenners Rechnung ist offen.', tool_call_id: 'c1' }),
	]);
	assertHidden(seen, 'Sabine', 'Brenner');
	assert.ok(seen.includes('Rechnung ist offen'));
});

test('Wrapper: a company known from a field is hidden in free text too', async () => {
	const seen = await seenByModel([
		new HumanMessage('Was ist bei Gartenlust offen?'),
		new ToolMessage({ content: '{"companyName":"Gartenlust","zipCode":12345}', tool_call_id: 'c1' }),
	]);
	assertHidden(seen, 'Gartenlust', '12345');
});

test('Wrapper: fields and numbers in tool arguments are replaced by field name', async () => {
	const seen = await seenByModel([
		new AIMessage({ content: '', tool_calls: [{ id: 'c1', name: 'suche', args: { city: 'Musterstadt', zipCode: 12345, limit: 10 } }] }),
		new ToolMessage({ content: 'nichts gefunden', tool_call_id: 'c1' }),
	]);
	assertHidden(seen, 'Musterstadt', '12345');
	assert.ok(seen.includes('"limit":10'));
});

test('Node: a name recognised in one item is hidden in all items', async () => {
	const out = await hide([{ text: 'Rückfrage von Sabine Brenner' }, { text: 'Frau Sabine Brenner bestellt.' }]);
	assertHidden(out, 'Sabine', 'Brenner');
});

test('Following up names can still be switched off', () => {
	const out = pseudonymizeText('Frau Brenner. Brenner ruft an.', new Session({ mode: 'random' }), options(false)).text;
	assert.match(out, /^Frau «PERSON_\w+»\. Brenner ruft an\.$/);
});

test('Common words next to a name are not followed up', () => {
	const out = replace('Herr Müller Bescheid geben. Bescheid kam bitte an Müller. Frau Klein: 2 m klein, von Klein.');
	assert.ok(out.includes('Bescheid geben. Bescheid kam bitte an «PERSON_'), out);
	assert.ok(out.includes('2 m klein, von «PERSON_'), out);
});

// ---------- Item fields and numbers ----------

test('Node: normal item fields are replaced by field name, also nested, in lists and as numbers', async () => {
	const item = {
		firstName: 'Sabine',
		companyName: 'Gartenlust',
		customer: { City: 'Musterstadt', zipCode: 12345, phone: ['12 34 56', '65 43 21'] },
		itemName: 'Lounge Sessel',
		quantity: 4,
		fax: null,
		mobile: '',
	};
	const id = `gaps-${++executions}`;
	const [out] = await hide([item], id);
	assertHidden(out, 'Sabine', 'Gartenlust', 'Musterstadt', '12345', '12 34 56', '65 43 21');
	assert.deepEqual([out.itemName, out.quantity, out.fax, out.mobile], ['Lounge Sessel', 4, null, '']);
	assert.equal((out._pseudonymizer as IDataObject).replacements, 6);

	const [back] = await runNode(new Depseudonymize(), [out], id);
	delete back._pseudonymizer;
	assert.deepEqual(back, { ...item, customer: { ...item.customer, zipCode: '12345' } }, 'numbers come back as text');
});

test('Node: field name rules apply to selected field paths', async () => {
	const [out] = await hide([{ customer: { city: 'Musterstadt', zipCode: 12345 }, note: 'x' }], undefined, {
		fields: 'customer.city, customer.zipCode',
	});
	assertHidden(out, 'Musterstadt', '12345');
});

test('Node: a long text in a field such as "mail" is searched, not replaced as a whole', async () => {
	const text = `Frau Brenner fragt nach dem Liefertermin. ${'Bitte um kurze Rückmeldung. '.repeat(10)}`;
	const [out] = await hide([{ mail: text }]);
	assertHidden(out, 'Brenner');
	assert.ok(String(out.mail).includes('Liefertermin'));
});

test('Node: a field that already holds a token stays, the rest of it is replaced', async () => {
	const id = `gaps-${++executions}`;
	const [first] = await hide([{ lastName: 'Brenner' }], id);
	const [second] = await hide([{ lastName: first.lastName, fullName: `Sabine ${first.lastName}` }], id);
	assert.equal(second.lastName, first.lastName);
	assertHidden(second, 'Sabine');
	assert.ok(String(second.fullName).endsWith(String(first.lastName)));
});

test('JSON in a text: numbers and escaped quotes, the JSON stays valid', () => {
	const session = new Session({ mode: 'random' });
	const inner = JSON.stringify({ city: 'Musterstadt', lastName: 'O"Neill', zipCode: 12345, qty: 2 });
	for (const [text, depth] of [
		[inner, 1],
		[JSON.stringify({ body: inner }), 2],
		[JSON.stringify({ outer: JSON.stringify({ body: inner }) }), 3],
	] as Array<[string, number]>) {
		const out = pseudonymizeText(text, session, options()).text;
		assertHidden(out, 'Musterstadt', 'Neill', '12345');
		let data = JSON.parse(out);
		if (depth === 3) data = JSON.parse(data.outer);
		if (depth >= 2) data = JSON.parse(data.body);
		assert.equal(data.qty, 2);
		assert.equal(restoreText(data.lastName, session).text, 'O"Neill');
		assert.equal(restoreText(data.zipCode, session).text, '12345');
	}
});

// ---------- Spellings ----------

test('Streets in several words, with umlauts, in capitals', () => {
	for (const street of [
		'Stuttgarter Straße 12',
		'Überlinger Weg 3',
		'Musterstraße 13',
		'Musterstr. 13a',
		'Musterstr.13',
		'Kurt-Muster-Straße 5',
		'Dr.-Muster-Str. 5',
		'Äußere Ringstraße 7',
		'Alter Musterweg 2',
		'MUSTERSTRASSE 13',
		'Musterweg 3-5',
	]) {
		assert.match(replace(`Lieferung an ${street}, danke`), /^Lieferung an «ADRESSE_\w+», danke$/, street);
	}
});

test('Phone numbers in the usual spellings', () => {
	for (const phone of [
		'(030) 23125-045',
		'+49 (30) 23125045',
		'+49 (0) 30 23125-045',
		'+49 (0)30 / 23125-045',
		'0049 30 23125045',
		'030 / 23125 - 045',
		'030 23 12 50 45',
		'030/23125045',
		'030.23125045',
		'+493023125045',
	]) {
		assert.match(replace(`Tel. ${phone}, danke`), /^Tel\. «TELEFON_\w+», danke$/, phone);
	}
	assertHidden(replace('Tel.030 23125045'), '23125045');
	assertHidden(replace('030 23125045 12345 67890'), '23125045');
	assert.equal(replace('Termin 01.10.2026, 08:30, Menge 100, Artikel 512567'), 'Termin 01.10.2026, 08:30, Menge 100, Artikel 512567');
});

test('Names with particles, other letters, initials and titles', () => {
	for (const [text, ...hidden] of [
		['Frau von Stein', 'Stein'],
		['Frau Sabine von der Heide', 'Sabine', 'Heide'],
		['Herr Şahin', 'ahin'],
		['Herr René Lefèvre', 'Ren', 'Lef', 'vre'],
		['Frau Çelik', 'elik'],
		["Herr O'Neill", 'Neill'],
		['Herr McMuster', 'Muster'],
		['Frau BRENNER', 'BRENNER'],
		['Frau S. Brenner', 'Brenner'],
		['Herr Dr. med. Muster', 'Muster'],
		['Frau Dipl.-Ing. Muster', 'Muster'],
		['Frau Anna Maria Brenner', 'Anna', 'Maria', 'Brenner'],
		['Frau Meier-Muster', 'Meier', 'Muster'],
	]) {
		assertHidden(replace(`Rückruf an ${text}, danke`), ...hidden);
	}
	assertHidden(replace('Frau Meier. Bitte anrufen.'), 'Meier');
});

test('A name before a company or an address block does not swallow it', () => {
	assert.match(replace('Herr Müller von der Muster GmbH'), /^Herr «PERSON_\w+» von der Muster GmbH$/);
	assert.match(replace('Herrn Müller\nMusterstraße 13\n12345 Musterstadt'), /^Herrn «PERSON_\w+»\n«ADRESSE_\w+»\n«ORT_\w+»$/);
	assert.ok(replace('Frau Brenner von der Buchhaltung. Die Buchhaltung prüft.').endsWith('Die Buchhaltung prüft.'));
});

test('E-mail addresses with umlauts', () => {
	assert.match(replace('an jörg.müller@gärten.example senden'), /^an «EMAIL_\w+» senden$/);
});

test('The name in the signature is recognised and followed up', () => {
	const out = replace('Hier Sabine, bitte um Rückruf.\n\nMit freundlichen Grüßen\n\nSabine Brenner\nEinkauf');
	assertHidden(out, 'Sabine', 'Brenner');
	assert.ok(out.endsWith('\nEinkauf'));
	for (const text of ['Viele Grüße\nIhr Team', 'Viele Grüße\nMuster GmbH', 'Mit freundlichen Grüßen\nIhre Buchhaltung']) {
		assert.equal(replace(text), text);
	}
});

// ---------- Putting values back into JSON ----------

test('Putting back keeps JSON valid: quotes in the value, missing delimiters, code block', () => {
	const session = new Session({ mode: 'random' });
	const value = 'Bäckerei "Zum Korn"';
	const t = session.tokenFor('FIRMA', value);
	const bare = t.slice(1, -1);
	for (const token of [t, bare]) {
		const json = JSON.stringify({ an: token, text: `Hallo ${token}` });
		const expected = { an: value, text: `Hallo ${value}` };
		assert.deepEqual(JSON.parse(restoreText(json, session).text), expected);
		const block = restoreText(`Hier für "${bare}":\n\`\`\`json\n${json}\n\`\`\``, session).text;
		assert.ok(block.startsWith(`Hier für ${value}:`));
		assert.deepEqual(JSON.parse(block.split('```json')[1].split('```')[0]), expected);
	}
});
