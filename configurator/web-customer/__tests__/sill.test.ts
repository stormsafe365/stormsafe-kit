// Window height off the floor (owner 12/14/26): a window / window-type opening keeps its own sill (the quote's or
// the customer's pick) through the page's rules; a lean-to WINDOW stays at the standard 4′2″ (the program has no box).
import { describe, expect, it } from 'vitest';
import { cloneDesign, DEFAULT_DESIGN, type WebDesign, type WebOpening } from '../src/model/design';
import { WINDOW_SILL_FT } from '../src/model/catalog';
import { normalizeDesign } from '../src/model/normalize';
import { isStandardSill, nearestSill, settleSill, sillFits, sillOptions } from '../src/model/rules';
import { designToConfig } from '../src/model/toConfig';
import { mainOpeningLine } from '../src/model/spec';
import { addOnText } from '../src/panels/PartEditor';
import { sillLabel } from '../src/panels/PartSheet';

const bare = (o: Partial<WebDesign> = {}): WebDesign => ({
  ...cloneDesign(DEFAULT_DESIGN),
  type: 'garage',
  width: 30,
  length: 40,
  height: 12,
  walls: { ...DEFAULT_DESIGN.walls, front: 'closed', back: 'closed', left: 'closed', right: 'closed' },
  openings: [],
  ...o,
});
const win = (id: string, sill: number, extra: Partial<WebOpening> = {}): WebOpening => ({ id, kind: 'window', wall: 'left', w: 2.5, h: 2.5, sill, pos: 10, style: 'std', ...extra });
const fo = (id: string, sill: number, h = 3): WebOpening => ({ id, kind: 'frame', wall: 'left', w: 4, h, sill, pos: 20, frame: 'window' });

describe('the sill picks', () => {
  it('offer every half foot from 1′ up to what fits, plus the standard 4′2″', () => {
    expect(sillOptions(12, 2.5)).toEqual([1, 1.5, 2, 2.5, 3, 3.5, 4, WINDOW_SILL_FT, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9]);
    // a 7′ wall: 4′ is the last half foot (4.5 + 2.5 + 0.3 > 7); the standard still fits (4.17 + 2.5 + 0.3 = 6.97)
    expect(sillOptions(7, 2.5)).toEqual([1, 1.5, 2, 2.5, 3, 3.5, 4, WINDOW_SILL_FT]);
    expect(sillOptions(6, 2.5)).toEqual([1, 1.5, 2, 2.5, 3]);
    expect(sillOptions(3, 2.5)).toEqual([]);
    expect(sillFits(7, 2.5, WINDOW_SILL_FT)).toBe(true);
    expect(sillFits(7, 3, WINDOW_SILL_FT)).toBe(false);
  });

  it('snap a value to the nearest pick, and say which is the standard', () => {
    const o = sillOptions(12, 2.5);
    expect(nearestSill(o, 3)).toBe(3);
    expect(nearestSill(o, 4.2)).toBe(WINDOW_SILL_FT);
    expect(nearestSill(o, 4.17)).toBe(WINDOW_SILL_FT);
    expect(nearestSill(o, 40)).toBe(9);
    expect(nearestSill([], 3)).toBe(WINDOW_SILL_FT);
    expect(isStandardSill(50 / 12)).toBe(true);
    expect(isStandardSill(4.17)).toBe(true);
    expect(isStandardSill(4.25)).toBe(false);
    expect(sillLabel(WINDOW_SILL_FT)).toBe('4′2″ — standard');
    expect(sillLabel(3)).toBe('3′');
    expect(sillLabel(3.5)).toBe('3′6″');
  });

  it('settle a loaded value: the standard exactly, else a quarter-foot step that fits under the header', () => {
    expect(settleSill(undefined, 12, 2.5)).toBe(WINDOW_SILL_FT);
    expect(settleSill('3' as unknown, 12, 2.5)).toBe(WINDOW_SILL_FT);
    expect(settleSill(4.17, 12, 2.5)).toBe(WINDOW_SILL_FT);
    expect(settleSill(50 / 12, 12, 2.5)).toBe(WINDOW_SILL_FT);
    expect(settleSill(3, 12, 2.5)).toBe(3);
    expect(settleSill(3.1, 12, 2.5)).toBe(3);
    expect(settleSill(3.13, 12, 2.5)).toBe(3.25);
    expect(settleSill(-2, 12, 2.5)).toBe(0);
    // 8′ wall, 30″ window: at most 8 − 2.5 − 0.3 = 5.2 → 5.25 would not fit: 5
    expect(settleSill(7, 8, 2.5)).toBe(5);
    expect(settleSill(5.2, 8, 2.5)).toBe(5);
    // only the floor is left: 0; nothing fits at all: the standard (the page refuses such windows elsewhere)
    expect(settleSill(1, 3, 2.5)).toBe(0);
    expect(settleSill(1, 2, 2.5)).toBe(WINDOW_SILL_FT);
    // settling twice changes nothing
    for (const v of [0, 1, 2.25, 3.5, 5, 50 / 12]) expect(settleSill(settleSill(v, 12, 2.5), 12, 2.5)).toBe(settleSill(v, 12, 2.5));
  });
});

describe('normalizeDesign keeps a window height off the floor', () => {
  it('on a main-building window: the value, snapped to the quarter foot and the wall', () => {
    const d = bare({ openings: [win('w1', 3), win('w2', 6.1, { pos: 20 }), win('w3', 50 / 12, { pos: 30 }), win('w4', 11, { pos: 36 })] });
    const n = normalizeDesign(d, false);
    expect(n.openings.map((o) => o.sill)).toEqual([3, 6, WINDOW_SILL_FT, 9]);
    expect(normalizeDesign(n, false)).toEqual(n);
  });

  it('through the impact swap (the sill is not a style)', () => {
    const d = bare({ openings: [win('w1', 2.5)] });
    const n = normalizeDesign(d, true);
    expect(n.openings[0]).toMatchObject({ style: 'hi', chosen: 'std', sill: 2.5 });
    expect(normalizeDesign(n, false).openings[0]).toMatchObject({ style: 'std', sill: 2.5 });
  });

  it('a missing sill (an older saved design) is the standard', () => {
    const d = bare({ openings: [{ id: 'w1', kind: 'window', wall: 'left', w: 2.5, h: 2.5, pos: 10, style: 'std' } as WebOpening] });
    expect(normalizeDesign(d, false).openings[0].sill).toBe(WINDOW_SILL_FT);
  });

  it('on a window-type opening: the sill, then the height under it', () => {
    const d = bare({ openings: [fo('f1', 2), fo('f2', 10, 3), { ...fo('f3', 3), frame: 'door' }] });
    const n = normalizeDesign(d, false);
    expect(n.openings[0]).toMatchObject({ sill: 2, h: 3 });
    // 12′ wall: 12 − 3 − 0.3 = 8.7 → 8.5; the 3′ opening still fits under it
    expect(n.openings[1]).toMatchObject({ sill: 8.5, h: 3 });
    // an older link's door-type one: a walk-in door frame-out by its size (4′ × 3′), on the floor (12/23/26)
    expect(n.openings[2]).toMatchObject({ sill: 0, h: 3, frame: 'walk' });
    expect(normalizeDesign(n, false)).toEqual(n);
  });

  it('on a lean-to: a window-type opening keeps its sill; a WINDOW stays at the standard (no box in the program)', () => {
    const d = bare();
    d.leanTos = [
      {
        id: 'lt1',
        side: 'Left Eave',
        width: 12,
        length: 40,
        start: 0,
        lowLeg: 9,
        pitch: '2:12',
        enclosure: 'enclosed',
        walls: { front: 'closed', back: 'closed', side: 'closed' },
        openings: [
          { id: 'lo1', kind: 'window', wall: 'outer', w: 2.5, h: 2.5, sill: 3, pos: 5, style: 'std' },
          { id: 'lo2', kind: 'frame', wall: 'outer', w: 4, h: 3, sill: 2.5, pos: 15, frame: 'window' },
          { id: 'lo3', kind: 'frame', wall: 'outer', w: 4, h: 3, sill: 7, pos: 25, frame: 'window' },
        ],
      },
    ];
    const n = normalizeDesign(d, false);
    expect(n.leanTos[0].openings.map((o) => o.sill)).toEqual([WINDOW_SILL_FT, 2.5, 5.5]);
    expect(normalizeDesign(n, false)).toEqual(n);
  });
});

describe('the sill reaches the 3D, the spec and the lists', () => {
  it('3D: sillHeight is the window’s own', () => {
    const n = normalizeDesign(bare({ openings: [win('w1', 3), fo('f1', 2)] }), false);
    const c = designToConfig(n, { county: null });
    expect(c.openings.map((o) => [o.type, o.sillHeight])).toEqual([
      ['window', 3],
      ['frameOut', 2],
    ]);
  });

  it('spec: the line says the sill', () => {
    const n = normalizeDesign(bare({ openings: [win('w1', 3)] }), false);
    expect(mainOpeningLine(n, n.openings[0])).toMatch(/sill 3'/);
  });

  it('lists: " · 3′ off the floor" only when it is not the standard', () => {
    expect(addOnText(win('w1', 3))).toBe(' · 3′ off the floor');
    expect(addOnText(win('w1', WINDOW_SILL_FT))).toBe('');
    expect(addOnText(fo('f1', 2.5))).toBe(' · 2′6″ off the floor');
    expect(addOnText({ ...fo('f1', 0), frame: 'door' })).toBe('');
  });
});
