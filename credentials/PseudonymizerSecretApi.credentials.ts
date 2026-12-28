import type { ICredentialType, INodeProperties } from 'n8n-workflow';

export class PseudonymizerSecretApi implements ICredentialType {
	name = 'pseudonymizerSecretApi';
	displayName = 'Pseudonymizer Secret';
	documentationUrl = 'https://github.com/jankurtzgmbh/n8n-nodes-pseudonymizer';
	properties: INodeProperties[] = [
		{
			displayName: 'HMAC-Secret',
			name: 'secret',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Geheimer Schlüssel für feste Kürzel (mind. 16 Zeichen, z.B. `openssl rand -base64 32`). Wer das Secret kennt, kann Kürzel durch Ausprobieren bekannter Werte zuordnen.',
		},
	];
}
