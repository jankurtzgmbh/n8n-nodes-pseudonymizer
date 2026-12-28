import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
	NodeHelpers,
	type ICredentialTestFunctions,
	type ICredentialsDecrypted,
	type IDataObject,
	type IExecuteFunctions,
	type INodeParameters,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';

import { PseudonymizerSecretApi } from '../credentials/PseudonymizerSecretApi.credentials';
import { Pseudonymize } from '../nodes/Pseudonymize/Pseudonymize.node';
import { PseudonymizerChatModel } from '../nodes/PseudonymizerChatModel/PseudonymizerChatModel.node';

const NODE: INodeType = new Pseudonymize();
const SECRET = 'invented-secret-for-tests';

/** Fills in the defaults as n8n does when it loads a saved workflow, which stores changed parameters only. */
function load(saved: INodeParameters, description: INodeTypeDescription = NODE.description): IDataObject {
	const node = { typeVersion: 1 };
	return NodeHelpers.getNodeParameters(description.properties, saved, true, false, node, description) as IDataObject;
}

/** Runs the node with exactly the parameters that n8n would hand to it. */
async function run(saved: INodeParameters, json: IDataObject[], executionId: string, continueOnFail = false) {
	const parameters = load(saved);
	const context = {
		getInputData: () => json.map((j) => ({ json: j })),
		getNodeParameter: (name: string, _i: number, fallback?: unknown) =>
			name.split('.').reduce<unknown>((o, k) => (o as IDataObject | undefined)?.[k], parameters) ?? fallback,
		getCredentials: async () => ({ secret: SECRET }),
		getExecutionId: () => executionId,
		getNode: () => ({ name: 'test', type: 'test', typeVersion: 1, parameters: {} }),
		continueOnFail: () => continueOnFail,
	};
	const [items] = (await NODE.execute!.call(context as unknown as IExecuteFunctions)) as Array<Array<{ json: IDataObject }>>;
	return items.map((i) => i.json);
}

const MAIL = 'Frau Sabine Brenner, s.brenner@gartenlust.example';

test('Both operations: the text comes back unchanged', async () => {
	const [hidden] = await run({ operation: 'pseudonymize' }, [{ text: MAIL }], 'node-1');
	assert.match(hidden.text as string, /^Frau «PERSON_\w{5}», «EMAIL_\w{5}»$/);
	const [back] = await run({ operation: 'reidentify' }, [{ text: hidden.text }], 'node-1');
	assert.equal(back.text, MAIL);
});

test('A node "Pseudonymisieren" saved before version 0.3.0 has no operation and still pseudonymizes', async () => {
	const saved = { tokenMode: 'random', fields: 'text', dictionary: '{ "FIRMA": ["Gartenlust GmbH"] }', options: { scope: 'a' } };
	const loaded = load(saved);
	assert.equal(NODE.description.name, 'pseudonymize');
	assert.equal(loaded.operation, 'pseudonymize');
	assert.deepEqual({ ...loaded, ...saved }, loaded, 'saved settings are kept');

	const [out] = await run(saved, [{ text: `${MAIL}, Gartenlust GmbH`, other: MAIL }], 'node-2');
	assert.match(out.text as string, /^Frau «PERSON_\w{5}», «EMAIL_\w{5}», «FIRMA_\w{5}»$/);
	assert.equal(out.other, MAIL, 'the field selection is kept');
});

test('A saved node "Re-Identifizieren" works with its old parameters once the operation is set', async () => {
	const [hidden] = await run({}, [{ output: MAIL }], 'node-3');
	const old = { fields: 'output', mappingSource: 'vault', onUnknown: 'warn', options: {} };
	const [back] = await run({ ...old, operation: 'reidentify' }, [{ output: `${hidden.output} «PERSON_ZZZZZ»` }], 'node-3');
	assert.equal(back.output, `${MAIL} «PERSON_ZZZZZ»`);
	assert.deepEqual((back._pseudonymizer as IDataObject).unknown, ['«PERSON_ZZZZZ»']);
});

test('Mapping by expression, also from another execution', async () => {
	const [hidden] = await run({ options: { includeMapping: true } }, [{ text: MAIL }], 'node-4');
	const mapping = (hidden._pseudonymizer as IDataObject).mapping as IDataObject;
	const parameters = { operation: 'reidentify', mappingSource: 'expression', mappingJson: JSON.stringify(mapping) };
	const [back] = await run(parameters, [{ text: hidden.text }], 'node-5');
	assert.equal(back.text, MAIL);
	await assert.rejects(run({ ...parameters, mappingJson: '{}' }, [{ text: hidden.text }], 'node-5'), /mapping in the expression is missing/);
});

test('Fixed tokens are the same in two executions', async () => {
	const [a] = await run({ tokenMode: 'hmac' }, [{ text: MAIL }], 'node-6');
	const [b] = await run({ tokenMode: 'hmac' }, [{ text: MAIL }], 'node-7');
	assert.equal(a.text, b.text);
});

test('Errors: no mapping, unknown tokens, unknown operation', async () => {
	await assert.rejects(run({ operation: 'reidentify' }, [{ text: 'x' }], 'node-8'), /No mapping found in memory/);
	await run({}, [{ text: MAIL }], 'node-9');
	const invented = [{ text: '«PERSON_ZZZZZ»' }];
	await assert.rejects(run({ operation: 'reidentify' }, invented, 'node-9'), /Unknown tokens in the AI output: «PERSON_ZZZZZ»/);
	const [failed] = await run({ operation: 'reidentify' }, invented, 'node-9', true);
	assert.match(failed.error as string, /Unknown tokens/);
	// must not pass on the items, they could hold plain text
	await assert.rejects(run({ operation: 'other' }, [{ text: MAIL }], 'node-10'), /Unknown operation/);
});

test('Credential test: checks the length of the secret', async () => {
	for (const node of [NODE, new PseudonymizerChatModel() as INodeType]) {
		const name = node.description.credentials![0].testedBy as string;
		const check = (secret?: string) =>
			node.methods!.credentialTest![name].call(
				{} as ICredentialTestFunctions,
				{ id: '1', name: 'x', type: 'pseudonymizerSecretApi', data: { secret } } as unknown as ICredentialsDecrypted,
			);
		assert.equal((await check(SECRET)).status, 'OK');
		assert.equal((await check('short')).status, 'Error');
		assert.equal((await check()).status, 'Error');
	}
});

test('The chat model wrapper is not offered to agents as a tool', () => {
	assert.ok(!(new PseudonymizerChatModel() as INodeType).description.usableAsTool);
});

/** All texts of a description that n8n shows, without example data. */
function visibleTexts(value: unknown): string[] {
	if (Array.isArray(value)) return value.flatMap(visibleTexts);
	if (!value || typeof value !== 'object') return [];
	return Object.entries(value).flatMap(([key, v]) =>
		typeof v === 'string' ? (['displayName', 'description', 'subtitle', 'action', 'placeholder'].includes(key) || (key === 'name' && 'value' in value) ? [v] : []) : visibleTexts(v),
	);
}

test('The user interface is English', () => {
	const german = /\b(und|oder|der|die|das|für|mit|nicht|kein|keine|wird|werden|aus|Kürzel|Zuordnung|Feld|Felder|Muster|Optionen)\b/;
	const texts = visibleTexts([NODE.description, new PseudonymizerChatModel().description, new PseudonymizerSecretApi().properties]);
	assert.ok(texts.length > 60);
	assert.deepEqual(texts.filter((t) => german.test(t)), []);
});

test('Icons are there for both themes, also in the build', () => {
	for (const root of ['.', 'dist']) {
		for (const [file, icon] of [
			['nodes/Pseudonymize/Pseudonymize.node', NODE.description.icon],
			['nodes/PseudonymizerChatModel/PseudonymizerChatModel.node', new PseudonymizerChatModel().description.icon],
			['credentials/PseudonymizerSecretApi.credentials', new PseudonymizerSecretApi().icon],
		] as const) {
			for (const path of Object.values(icon as { light: string; dark: string })) {
				assert.ok(existsSync(join(root, dirname(file), path.replace('file:', ''))), `${root}/${file}: ${path}`);
			}
		}
	}
});

test('The example workflows use node types and operations that exist', () => {
	const { n8n } = JSON.parse(readFileSync('package.json', 'utf8')) as { n8n: { nodes: string[] } };
	assert.equal(n8n.nodes.length, 2);
	const known: Record<string, INodeTypeDescription> = {
		'n8n-nodes-pseudonymizer.pseudonymize': NODE.description,
		'n8n-nodes-pseudonymizer.pseudonymizerChatModel': new PseudonymizerChatModel().description,
	};
	for (const file of ['test-roundtrip', 'test-agent-wrapper']) {
		const { nodes } = JSON.parse(readFileSync(`examples/${file}.workflow.json`, 'utf8')) as {
			nodes: Array<{ type: string; parameters: INodeParameters }>;
		};
		const own = nodes.filter((n) => n.type.startsWith('n8n-nodes-pseudonymizer.'));
		assert.ok(own.length);
		for (const node of own) {
			assert.ok(known[node.type], node.type);
			const loaded = load(node.parameters, known[node.type]);
			for (const key of Object.keys(node.parameters)) assert.ok(key in loaded, `${file}: ${key}`);
		}
	}
});
