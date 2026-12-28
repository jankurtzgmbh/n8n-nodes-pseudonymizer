import { createHmac, randomInt } from 'crypto';

/**
 * Alphabet ohne verwechselbare Zeichen (kein 0/O, 1/I/L).
 * Nur Großbuchstaben + Ziffern: robust, falls die KI Groß-/Kleinschreibung ändert.
 * 32 Zeichen, 5 Stellen => ~33,5 Mio. Kombinationen pro Typ.
 */
export const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const SUFFIX_LENGTH = 5;

export interface Delimiters {
	open: string;
	close: string;
}

export const DEFAULT_DELIMITERS: Delimiters = { open: '«', close: '»' };

/** Typnamen: nur A-Z und Ziffern, damit `TYP_SUFFIX` eindeutig zerlegbar bleibt. */
export function normalizeType(type: string): string {
	const t = type
		.toUpperCase()
		.replace(/Ä/g, 'AE')
		.replace(/Ö/g, 'OE')
		.replace(/Ü/g, 'UE')
		.replace(/[^A-Z0-9]/g, '');
	if (!t || !/^[A-Z]/.test(t)) throw new Error(`Ungültiger Typname: "${type}"`);
	return t;
}

export function randomSuffix(length = SUFFIX_LENGTH): string {
	let s = '';
	for (let i = 0; i < length; i++) s += ALPHABET[randomInt(ALPHABET.length)];
	return s;
}

/** Fester Suffix per HMAC-SHA256 — gleicher Wert + gleiches Secret => gleiches Kürzel. */
export function hmacSuffix(secret: string, type: string, normalizedValue: string, length = SUFFIX_LENGTH, salt = 0): string {
	const digest = createHmac('sha256', secret)
		.update(`${type}\u0000${normalizedValue}\u0000${salt}`)
		.digest();
	let s = '';
	for (let i = 0; i < length; i++) s += ALPHABET[digest[i] & 31];
	return s;
}

export function formatToken(type: string, suffix: string, d: Delimiters = DEFAULT_DELIMITERS): string {
	return `${d.open}${type}_${suffix}${d.close}`;
}

/** Kern eines Kürzels ohne Begrenzer, z.B. PERSON_K7Q2M */
export function tokenCore(type: string, suffix: string): string {
	return `${type}_${suffix}`;
}

function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Findet Kürzel im KI-Output. Tolerant gegenüber:
 *  - fehlenden/geänderten Begrenzern («», [], "", oder gar keine)
 *  - Kleinschreibung (wird hochgestuft)
 */
export function buildTokenRegex(d: Delimiters = DEFAULT_DELIMITERS): RegExp {
	const chars = escapeRe(ALPHABET);
	const open = `(?:${escapeRe(d.open)}|\\[|")?`;
	const close = `(?:${escapeRe(d.close)}|\\]|")?`;
	return new RegExp(`${open}\\b([A-Za-z][A-Za-z0-9]*)_([${chars}${chars.toLowerCase()}]{${SUFFIX_LENGTH}})\\b${close}`, 'g');
}
