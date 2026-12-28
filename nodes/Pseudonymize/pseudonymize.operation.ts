import { NodeOperationError, type IDataObject, type IExecuteFunctions, type INodeExecutionData } from 'n8n-workflow';

import { learnFromText, pseudonymizeField, pseudonymizeText, type TokenMode } from '../../lib/engine';
import { applyToItem, parseFieldList } from '../../lib/fields';
import { buildPseudonymizeOptions, sessionDelimiters } from '../../lib/params';
import { getOrCreateSession, vaultKey } from '../../lib/vault';

/** Replaces personal data in the items with tokens. */
export async function pseudonymizeItems(this: IExecuteFunctions): Promise<INodeExecutionData[]> {
	const items = this.getInputData();
	const out: INodeExecutionData[] = [];

	const tokenMode = this.getNodeParameter('tokenMode', 0) as TokenMode;
	const options = this.getNodeParameter('options', 0, {}) as IDataObject;
	const scope = (options.scope as string) || 'default';
	const delimiters = sessionDelimiters(options);

	let secret: string | undefined;
	if (tokenMode === 'hmac') {
		const creds = await this.getCredentials('pseudonymizerSecretApi');
		secret = creds.secret as string;
	}

	const key = vaultKey(this.getExecutionId(), scope);
	let session;
	try {
		session = getOrCreateSession(key, { mode: tokenMode, secret, delimiters }, (options.ttlMinutes as number) ?? 60);
	} catch (e) {
		throw new NodeOperationError(this.getNode(), (e as Error).message);
	}

	const settingsFor = (i: number) => ({
		fields: parseFieldList(this.getNodeParameter('fields', i, '') as string),
		pseudoOpts: buildPseudonymizeOptions(
			(name, idx, fb) => this.getNodeParameter(name, idx, fb as never),
			i,
			options.learnNames !== false,
		),
	});

	// First pass over all items: a name recognised in the last item is then hidden in the first one as well.
	const settings: Array<ReturnType<typeof settingsFor> | undefined> = [];
	for (let i = 0; i < items.length; i++) {
		try {
			const { fields, pseudoOpts } = (settings[i] = settingsFor(i));
			applyToItem(items[i].json, fields, (value, key) => {
				if (!pseudonymizeField(key, value, session, pseudoOpts)) learnFromText(typeof value === 'string' ? value : '', session, pseudoOpts);
				return value;
			});
		} catch {
			settings[i] = undefined; // reported in the second pass, with the error handling of the node
		}
	}

	for (let i = 0; i < items.length; i++) {
		try {
			const { fields, pseudoOpts } = settings[i] ?? settingsFor(i);

			const stats: Record<string, number> = {};
			let total = 0;
			const json = applyToItem(items[i].json, fields, (value, key) => {
				const field = pseudonymizeField(key, value, session, pseudoOpts);
				if (!field && typeof value !== 'string') return value;
				const r = field ?? pseudonymizeText(String(value), session, pseudoOpts);
				total += r.replacements;
				for (const [t, c] of Object.entries(r.byType)) stats[t] = (stats[t] ?? 0) + c;
				return r.text;
			});

			const meta: IDataObject = { scope, mode: tokenMode, replacements: total, byType: stats };
			if (options.includeMapping) {
				meta.mapping = { mode: tokenMode, delimiters, entries: session.toJSON() } as unknown as IDataObject;
			}
			json._pseudonymizer = meta;

			out.push({ json, pairedItem: { item: i } });
		} catch (error) {
			if (this.continueOnFail()) {
				out.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
				continue;
			}
			throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
		}
	}
	return out;
}
