import { Session, SessionOptions } from './engine';

/**
 * Volatile in-memory store for mappings.
 * Key: <executionId>:<scope>. Nothing of it is written to the n8n database.
 *
 * Limits (see README):
 *  - Sub-workflows have an execution ID of their own
 *  - Wait nodes or a restart of n8n: the mapping is gone
 *  - Queue mode: one execution runs on one worker, which is fine;
 *    if it is continued (Wait), maybe on another one, the mapping is gone
 *  The option "Include Mapping in Item" is there for these cases.
 */
interface VaultEntry {
	session: Session;
	expires: number;
}

const store = new Map<string, VaultEntry>();
let lastSweep = 0;

function sweep(now: number): void {
	if (now - lastSweep < 60_000) return;
	lastSweep = now;
	for (const [k, v] of store) if (v.expires < now) store.delete(k);
}

export function vaultKey(executionId: string, scope: string): string {
	return `${executionId}:${scope || 'default'}`;
}

export function getOrCreateSession(key: string, opts: SessionOptions, ttlMinutes: number): Session {
	const now = Date.now();
	sweep(now);
	const existing = store.get(key);
	if (existing && existing.expires >= now) {
		if (existing.session.mode !== opts.mode) {
			throw new Error(
				`This execution and scope already have a mapping in the mode "${existing.session.mode}"`,
			);
		}
		existing.expires = now + ttlMinutes * 60_000;
		return existing.session;
	}
	const session = new Session(opts);
	store.set(key, { session, expires: now + ttlMinutes * 60_000 });
	return session;
}

export function getSession(key: string): Session | undefined {
	const e = store.get(key);
	if (!e) return undefined;
	if (e.expires < Date.now()) {
		store.delete(key);
		return undefined;
	}
	return e.session;
}

export function deleteSession(key: string): void {
	store.delete(key);
}

/** for tests only */
export function _vaultSize(): number {
	return store.size;
}
