import { createHmac, randomInt } from 'crypto';

/**
 * Alphabet without characters that are easily confused (no 0/O, 1/I).
 * Upper case and digits only: still readable if the model changes the case.
 * 32 characters, 5 places: about 33.5 million combinations per type.
 */
export const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const SUFFIX_LENGTH = 5;

export interface Delimiters {
	open: string;
	close: string;
}

export const DEFAULT_DELIMITERS: Delimiters = { open: '«', close: '»' };

/** Type names: A-Z and digits only, so that `TYPE_SUFFIX` can always be taken apart. */
export function normalizeType(type: string): string {
	const t = type
		.toUpperCase()
		.replace(/Ä/g, 'AE')
		.replace(/Ö/g, 'OE')
		.replace(/Ü/g, 'UE')
		.replace(/[^A-Z0-9]/g, '');
	if (!t || !/^[A-Z]/.test(t)) throw new Error(`Invalid type name: "${type}"`);
	return t;
}

export function randomSuffix(length = SUFFIX_LENGTH): string {
	let s = '';
	for (let i = 0; i < length; i++) s += ALPHABET[randomInt(ALPHABET.length)];
	return s;
}

/** Fixed suffix by HMAC-SHA256: same value and same secret give the same token. */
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

/** Core of a token without delimiters, for example PERSON_K7Q2M */
export function tokenCore(type: string, suffix: string): string {
	return `${type}_${suffix}`;
}

function escapeRe(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Finds tokens in the output of the model. Tolerates:
 *  - missing or changed delimiters («», [], "" or none at all)
 *  - lower case (is turned into upper case)
 */
export function buildTokenRegex(d: Delimiters = DEFAULT_DELIMITERS): RegExp {
	const chars = escapeRe(ALPHABET);
	const open = `(?:${escapeRe(d.open)}|\\[|")?`;
	const close = `(?:${escapeRe(d.close)}|\\]|")?`;
	return new RegExp(`${open}\\b([A-Za-z][A-Za-z0-9]*)_([${chars}${chars.toLowerCase()}]{${SUFFIX_LENGTH}})\\b${close}`, 'g');
}
