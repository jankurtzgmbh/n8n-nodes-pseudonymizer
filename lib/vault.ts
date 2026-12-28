import { Session, SessionOptions } from './engine';

/**
 * Flüchtiger In-Memory-Speicher für Zuordnungen.
 * Schlüssel: <executionId>:<scope>. Nichts davon landet in der n8n-Datenbank.
 *
 * Grenzen (siehe README):
 *  - Sub-Workflows haben eine eigene executionId
 *  - Wait-Nodes / Neustart von n8n => Zuordnung weg
 *  - Queue-Mode: eine Ausführung läuft auf einem Worker, das passt;
 *    wird sie fortgesetzt (Wait), ggf. auf einem anderen => Zuordnung weg
 *  Dafür gibt es die Option "Zuordnung im Item mitführen".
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
				`Für diese Ausführung/Scope existiert bereits eine Zuordnung im Modus "${existing.session.mode}"`,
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

/** nur für Tests */
export function _vaultSize(): number {
	return store.size;
}
