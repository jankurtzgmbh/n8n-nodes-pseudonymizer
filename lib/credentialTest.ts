import type { ICredentialTestFunctions, ICredentialsDecrypted, INodeCredentialTestResult } from 'n8n-workflow';

import { Session } from './engine';

/** The secret is used locally only, so the test checks whether it is usable. No request is sent. */
export async function pseudonymizerSecretTest(
	this: ICredentialTestFunctions,
	credential: ICredentialsDecrypted,
): Promise<INodeCredentialTestResult> {
	try {
		new Session({ mode: 'hmac', secret: credential.data?.secret as string | undefined });
		return { status: 'OK', message: 'The secret is long enough' };
	} catch (error) {
		return { status: 'Error', message: (error as Error).message };
	}
}
