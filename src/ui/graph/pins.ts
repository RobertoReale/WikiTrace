// Subjects the owner dragged into place (PLAN.md task 5.2): a pinned subject stays where it was
// dropped, whatever the layout says, in this and every later visit to Explore. Kept in the `meta`
// store under `graphPins`, beside the settings, rather than in `derived`: derived data may be
// thrown away and built again, and a pin is the owner's word (PLAN.md section 2, invariant 7).
//
// A pin is a place in the layout's coordinates, those of the worker's positions. Positions are
// seeded from the previous build's, so the same coordinates keep meaning about the same place.

import { read, write, type ArchiveDb } from '../../db/index';

/** The `meta` record that holds the pins. */
export const PINS_META = 'graphPins';

export interface Pin {
  x: number;
  y: number;
}

export type Pins = ReadonlyMap<string, Pin>;

/** The pins in a stored value, whatever it holds: an entry that is not a pair of finite numbers is left out. */
export function parsePins(value: unknown): Map<string, Pin> {
  const pins = new Map<string, Pin>();
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return pins;
  for (const [id, place] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(place) || place.length !== 2) continue;
    const [x, y] = place as unknown[];
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) pins.set(id, { x, y });
  }
  return pins;
}

function stored(pins: Pins): Record<string, [number, number]> {
  const value: Record<string, [number, number]> = {};
  for (const [id, { x, y }] of pins) value[id] = [x, y];
  return value;
}

export async function loadPins(db: ArchiveDb): Promise<Map<string, Pin>> {
  const record = await read(db, ['meta'], (tx) => tx.objectStore('meta').get(PINS_META));
  return parsePins(record?.value);
}

/** Pins `id` at `pin`, or unpins it when `pin` is undefined, keeping every other pin as stored. Resolves with the pins as saved. */
export function savePin(db: ArchiveDb, id: string, pin: Pin | undefined): Promise<Map<string, Pin>> {
  return write(db, ['meta'], async (tx) => {
    const store = tx.objectStore('meta');
    const pins = parsePins((await store.get(PINS_META))?.value);
    if (pin) pins.set(id, { x: pin.x, y: pin.y });
    else pins.delete(id);
    await store.put({ name: PINS_META, value: stored(pins) });
    return pins;
  });
}
