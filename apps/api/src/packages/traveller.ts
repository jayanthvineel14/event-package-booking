import { sha256Hex } from '../common/stable-json.js';
import type { TravellerInput } from './package.types.js';

function normalizeName(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Identifies a person independently of the account booking them: normalised name plus date of
 * birth. Used to stop the same traveller being booked twice for one event.
 */
export function travellerFingerprint(traveller: TravellerInput): string {
  return sha256Hex(
    `${normalizeName(traveller.firstName)}|${normalizeName(traveller.lastName)}|${traveller.dateOfBirth}`,
  );
}

export function travellerName(traveller: Pick<TravellerInput, 'firstName' | 'lastName'>): string {
  return `${traveller.firstName} ${traveller.lastName}`;
}
