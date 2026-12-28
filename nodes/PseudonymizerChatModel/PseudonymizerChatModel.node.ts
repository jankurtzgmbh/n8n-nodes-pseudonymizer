import {
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type INodeType,
	type INodeTypeDescription,
	type ISupplyDataFunctions,
	type SupplyData,
} from 'n8n-workflow';

import { pseudonymizerSecretTest } from '../../lib/credentialTest';
import { wrapChatModel } from '../../lib/chatWrapper';
import type { TokenMode } from '../../lib/engine';
import {
	buildPseudonymizeOptions,
	delimiterOptions,
	detectionProperties,
	followUpNamesOption,
	mappingLifetimeOption,
	sessionDelimiters,
	tokenModeProperty,
} from '../../lib/params';
import { getOrCreateSession, vaultKey } from '../../lib/vault';

export class PseudonymizerChatModel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Pseudonymizer Chat Model',
		name: 'pseudonymizerChatModel',
		icon: { light: 'file:PseudonymizerChatModel.svg', dark: 'file:PseudonymizerChatModel.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{ $parameter["tokenMode"] === "hmac" ? "fixed tokens" : "random tokens" }}',
		description: 'Wraps a chat model: the model sees tokens only, tools and answers get the plain text back',
		defaults: { name: 'Pseudonymizer Chat Model' },
		codex: {
			categories: ['AI'],
			subcategories: { AI: ['Language Models', 'Root Nodes'] },
			resources: {},
		},
		inputs: [
			{
				displayName: 'Chat Model',
				type: NodeConnectionTypes.AiLanguageModel,
				required: true,
				maxConnections: 1,
			},
		],
		outputs: [NodeConnectionTypes.AiLanguageModel],
		outputNames: ['Model'],
		credentials: [
			{
				name: 'pseudonymizerSecretApi',
				required: true,
				testedBy: 'pseudonymizerSecretTest',
				displayOptions: { show: { tokenMode: ['hmac'] } },
			},
		],
		properties: [
			{
				displayName:
					'Connect this between the AI node and the chat model. Prompts, history and tool results go to the model pseudonymized; tool arguments and answers come back in plain text.',
				name: 'notice',
				type: 'notice',
				default: '',
			},
			tokenModeProperty,
			...detectionProperties,
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Add Hint to System Prompt',
						name: 'addHint',
						type: 'boolean',
						default: true,
						description: 'Whether to tell the model to keep the tokens unchanged',
					},
					...delimiterOptions,
					followUpNamesOption,
					mappingLifetimeOption,
					{
						displayName: 'On Unknown Tokens',
						name: 'onUnknown',
						type: 'options',
						options: [
							{ name: 'Error (Stop Execution)', value: 'error' },
							{ name: 'Warn (Log) and Leave Unchanged', value: 'warn' },
						],
						default: 'warn',
						description: 'What to do if the model damaged or invented a token',
					},
					{
						displayName: 'Scope',
						name: 'scope',
						type: 'string',
						default: 'default',
						description:
							'Same scope as in the node "Pseudonymizer": both share one mapping, and tokens from the main flow are recognised and resolved',
					},
				],
			},
		],
		// Not a tool: n8n would offer the wrapper to agents as a tool that does nothing.
		usableAsTool: undefined,
	};

	methods = { credentialTest: { pseudonymizerSecretTest } };

	async supplyData(this: ISupplyDataFunctions, itemIndex: number): Promise<SupplyData> {
		const inner = (await this.getInputConnectionData(NodeConnectionTypes.AiLanguageModel, itemIndex)) as unknown;
		const model = Array.isArray(inner) ? inner[0] : inner;
		if (!model || typeof model !== 'object') {
			throw new NodeOperationError(this.getNode(), 'No chat model connected');
		}

		const tokenMode = this.getNodeParameter('tokenMode', itemIndex) as TokenMode;
		const options = this.getNodeParameter('options', itemIndex, {}) as IDataObject;
		const scope = (options.scope as string) || 'default';
		const ttl = (options.ttlMinutes as number) ?? 60;
		const delimiters = sessionDelimiters(options);

		let secret: string | undefined;
		if (tokenMode === 'hmac') {
			const creds = await this.getCredentials('pseudonymizerSecretApi');
			secret = creds.secret as string;
		}

		let pseudonymize;
		try {
			pseudonymize = buildPseudonymizeOptions(
				(name, idx, fb) => this.getNodeParameter(name, idx, fb as never),
				itemIndex,
				options.learnNames !== false,
			);
		} catch (e) {
			throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex });
		}

		const key = vaultKey(this.getExecutionId(), scope);
		const node = this.getNode();
		const logger = this.logger;

		try {
			const wrapped = wrapChatModel(model as object, {
				// get it for each model call: extends the lifetime and shares the mapping
				// with the node "Pseudonymizer" of the same execution
				getSession: () => {
					try {
						return getOrCreateSession(key, { mode: tokenMode, secret, delimiters }, ttl);
					} catch (e) {
						throw new NodeOperationError(node, (e as Error).message);
					}
				},
				pseudonymize,
				addHint: options.addHint !== false,
				onUnknown: (options.onUnknown as 'warn' | 'error') ?? 'warn',
				warn: (msg) => logger.warn(msg),
			});
			return { response: wrapped };
		} catch (e) {
			throw new NodeOperationError(this.getNode(), (e as Error).message, { itemIndex });
		}
	}
}
