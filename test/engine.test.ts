import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ibanValid, luhnValid, parseDictionary, steuerIdValid } from '../lib/detectors';
import { DEFAULT_PSEUDONYMIZE_OPTIONS, Session, pseudonymizeText, restoreText, tokensIn } from '../lib/engine';
import { ALPHABET } from '../lib/token';
import { getOrCreateSession, getSession, deleteSession, vaultKey } from '../lib/vault';

const MAIL = `Sehr geehrte Frau Sabine Brenner,

vielen Dank für Ihre Bestellung (Kunde 51234). Bitte überweisen Sie auf
DE89 3704 0044 0532 0130 00. Rückfragen gern an s.brenner@gartenlust.example
oder telefonisch unter 030 23125-045 bzw. +49 (0)171 2345678.

Lieferanschrift: Gartenlust GmbH, Musterstraße 13, 12345 Musterstadt.
USt-IdNr. DE123456789. Frau Brenner bittet um Avis.

Artikel 512567, Lieferschein 100-LIS001234 vom 01.10.2026.`;

const dict = parseDictionary({ FIRMA: ['Gartenlust GmbH'] });

function run(text: string, s = new Session({ mode: 'random' })) {
	const r = pseudonymizeText(text, s, { ...DEFAULT_PSEUDONYMIZE_OPTIONS, dictionary: dict });
	return { ...r, session: s };
}

test('Alphabet: 32 Zeichen, keine verwechselbaren', () => {
	assert.equal(ALPHABET.length, 32);
	assert.equal(new Set(ALPHABET).size, 32);
	for (const c of '01IO') assert.ok(!ALPHABET.includes(c), c);
});

test('Prüfsummen', () => {
	assert.ok(ibanValid('DE89 3704 0044 0532 0130 00'));
	assert.ok(!ibanValid('DE89 3704 0044 0532 0130 01'));
	assert.ok(luhnValid('4111 1111 1111 1111'));
	assert.ok(!luhnValid('4111 1111 1111 1112'));
	assert.ok(steuerIdValid('86095742719'));
	assert.ok(!steuerIdValid('86095742718'));
});

test('Mail: alles Sensible weg, Geschäftsnummern bleiben', () => {
	const { text, byType } = run(MAIL);
	for (const leak of [
		'Sabine',
		'Brenner',
		'DE89',
		'gartenlust.example',
		'23125',
		'2345678',
		'Musterstraße',
		'Musterstadt',
		'DE123456789',
		'Gartenlust GmbH',
	]) {
		assert.ok(!text.includes(leak), `Leck: ${leak}\n${text}`);
	}
	for (const keep of ['51234', '512567', '100-LIS001234', '01.10.2026', 'Sehr geehrte Frau']) {
		assert.ok(text.includes(keep), `fehlt: ${keep}\n${text}`);
	}
	assert.ok(byType.PERSON >= 2, JSON.stringify(byType));
	assert.equal(byType.FIRMA, 1);
	assert.equal(byType.IBAN, 1);
	assert.equal(byType.TELEFON, 2);
});

test('Roundtrip ergibt exakt den Originaltext', () => {
	const { text, session } = run(MAIL);
	const back = restoreText(text, session);
	assert.equal(back.text, MAIL);
	assert.deepEqual(back.unknown, []);
});

test('Gleicher Wert -> gleiches Kürzel innerhalb einer Session (auch über Items)', () => {
	const s = new Session({ mode: 'random' });
	const a = run('Mail an max@firma.example', s).text;
	const b = run('Nochmal: MAX@firma.example!', s).text;
	assert.equal(a.match(/«EMAIL_\w+»/)![0], b.match(/«EMAIL_\w+»/)![0]);
});

test('Zufallsmodus: verschiedene Ausführungen -> verschiedene Kürzel', () => {
	const a = run('max@firma.example').text;
	const b = run('max@firma.example').text;
	assert.notEqual(a, b);
});

test('HMAC-Modus: stabil über Sessions, abhängig vom Secret', () => {
	const mk = (secret: string) => run('max@firma.example', new Session({ mode: 'hmac', secret })).text;
	assert.equal(mk('x'.repeat(32)), mk('x'.repeat(32)));
	assert.notEqual(mk('x'.repeat(32)), mk('y'.repeat(32)));
	assert.throws(() => new Session({ mode: 'hmac', secret: 'kurz' }));
});

test('Restore ist tolerant gegenüber verstümmelten Begrenzern und Kleinschreibung', () => {
	const { text, session } = run('Kontakt: max@firma.example');
	const core = text.match(/«(EMAIL_\w+)»/)![1];
	for (const variant of [core, `[${core}]`, `"${core}"`, core.toLowerCase()]) {
		assert.equal(restoreText(`Bitte an ${variant} schreiben`, session).text, 'Bitte an max@firma.example schreiben');
	}
});

test('Restore meldet erfundene Kürzel, ignoriert normalen Text', () => {
	const { session } = run('max@firma.example');
	const r = restoreText('An «EMAIL_ZZZZZ» und my_value sowie FOO_ABCDE', session);
	assert.deepEqual(r.unknown, ['«EMAIL_ZZZZZ»']);
});

test('Idempotent: zweimal pseudonymisieren ändert nichts mehr', () => {
	const s = new Session({ mode: 'random' });
	const once = run(MAIL, s).text;
	const twice = run(once, s);
	assert.equal(twice.text, once);
	assert.equal(twice.replacements, 0);
});

test('Wörterbuch-Formate', () => {
	assert.equal(parseDictionary(['A GmbH']).length, 1);
	assert.equal(parseDictionary('[{"value":"A GmbH","type":"FIRMA"}]')[0].type, 'FIRMA');
	assert.equal(parseDictionary({ PERSON: ['Hans Meier', 'X'] }).length, 1); // < 2 Zeichen raus
});

test('tokensIn findet nur bekannte Kürzel', () => {
	const { text, session } = run(MAIL);
	assert.ok(tokensIn(text, session).size >= 8);
});

test('Vault: pro Ausführung + Scope getrennt', () => {
	const k1 = vaultKey('exec1', 'default');
	const s1 = getOrCreateSession(k1, { mode: 'random' }, 1);
	assert.equal(getOrCreateSession(k1, { mode: 'random' }, 1), s1);
	assert.notEqual(getOrCreateSession(vaultKey('exec2', 'default'), { mode: 'random' }, 1), s1);
	assert.throws(() => getOrCreateSession(k1, { mode: 'hmac', secret: 'z'.repeat(20) }, 1));
	deleteSession(k1);
	assert.equal(getSession(k1), undefined);
});
