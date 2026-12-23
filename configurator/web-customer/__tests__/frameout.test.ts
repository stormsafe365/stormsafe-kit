// Framed openings on the main building (owner 12/23/26): window / walk-in door / garage door / custom, the customer's
// own width x height, never over 20' wide, the quote program's "+ Add Frame Out" height rules; older links' "door" ones.
import { describe, expect, it } from 'vitest';
import { cloneDesign, DEFAULT_DESIGN, type WebDesign, type WebOpening } from '../src/model/design';
import { normalizeDesign } from '../src/model/normalize';
import { FRAME_MAX_W, frameFor, frameMaxH, frameMaxW, frameStart, frameTop } from '../src/model/rules';
import { partText } from '../src/model/spec';
import { partTitle } from '../src/panels/PartEditor';

const bare = (o: Partial<WebDesign> = {}): WebDesign => ({
  ...cloneDesign(DEFAULT_DESIGN),
  type: 'garage',
  width: 30,
  length: 40,
  height: 14,
  walls: { ...DEFAULT_DESIGN.walls, front: 'closed', back: 'closed', left: 'closed', right: 'closed' },
  openings: [],
  ...o,
});
const fo = (id: string, extra: Partial<WebOpening>): WebOpening => ({ id, kind: 'frame', wall: 'left', w: 10, h: 8, sill: 0, pos: 2, frame: 'custom', ...extra });

describe('framed opening types', () => {
  it('keep their own type; an older link door-type one is a walk-in door one up to 4 x 7.5, else custom', () => {
    for (const f of ['window', 'walk', 'garage', 'custom'] as const) expect(frameFor({ frame: f, w: 18, h: 12 })).toBe(f);
    expect(frameFor({ frame: 'door', w: 3, h: 80 / 12 })).toBe('walk');
    expect(frameFor({ frame: 'door', w: 4, h: 7 })).toBe('walk');
    expect(frameFor({ frame: 'door', w: 4, h: 7.5 })).toBe('walk');
    expect(frameFor({ frame: 'door', w: 4.5, h: 7 })).toBe('custom');
    expect(frameFor({ frame: 'door', w: 18, h: 8 })).toBe('custom');
    expect(frameFor({ w: 10, h: 8 })).toBe('custom');
  });
});

describe('framed opening limits (the quote program rules)', () => {
  const d = bare();
  it('never over 20 wide, and 1 in from each corner', () => {
    expect(FRAME_MAX_W).toBe(20);
    expect(frameMaxW(d, 'left')).toBe(20); // 40' side
    expect(frameMaxW(d, 'front')).toBe(20); // 30' end
    expect(frameMaxW(bare({ width: 18 }), 'front')).toBe(16);
  });
  it('their top: a garage door one 2 under the eave, others 1 under; ends the wall height; a window one under its header room', () => {
    expect(frameTop(d, 'left', 'garage')).toBe(12);
    expect(frameTop(d, 'left', 'walk')).toBe(13);
    expect(frameTop(d, 'left', 'custom')).toBe(13);
    expect(frameTop(d, 'front', 'garage')).toBe(14);
    expect(frameTop(d, 'back', 'custom')).toBe(14);
    expect(frameTop(d, 'left', 'window')).toBeCloseTo(13.7);
    expect(frameMaxH(d, 'left', 'window')).toBeCloseTo(12 + 8 / 12); // above a 1' sill at the lowest, to the inch
  });
  it('start at the program sizes, inside the wall', () => {
    expect(frameStart(d, 'left', 'window')).toEqual({ w: 3, h: 3 });
    expect(frameStart(d, 'left', 'walk')).toEqual({ w: 3, h: 80 / 12 });
    expect(frameStart(d, 'left', 'garage')).toEqual({ w: 10, h: 10 });
    expect(frameStart(d, 'left', 'custom')).toEqual({ w: 10, h: 8 });
    const low = bare({ height: 9 });
    expect(frameStart(low, 'left', 'garage')).toEqual({ w: 10, h: 7 }); // 9' eave - 2'
    expect(frameStart(low, 'front', 'garage')).toEqual({ w: 10, h: 9 });
  });
});

describe('normalize keeps a framed opening inside those limits', () => {
  it('a 24 wide one (an older link) becomes 20 wide, on an end and on a side', () => {
    const n = normalizeDesign(bare({ length: 50, openings: [fo('f1', { wall: 'front', w: 24, h: 12 }), fo('f2', { wall: 'left', w: 24, h: 12, pos: 10 })] }), false);
    expect(n.openings.map((o) => o.w)).toEqual([20, 20]);
  });
  it('a garage door one on a side stays 2 under the eave; a custom one 1 under; on an end the wall height', () => {
    const n = normalizeDesign(
      bare({
        openings: [
          fo('f1', { frame: 'garage', w: 12, h: 13, pos: 2 }),
          fo('f2', { frame: 'custom', w: 12, h: 14, pos: 16 }),
          fo('f3', { frame: 'garage', wall: 'front', w: 12, h: 14, pos: 2 }),
        ],
      }),
      false,
    );
    expect(n.openings.map((o) => [o.frame, o.h])).toEqual([
      ['garage', 12],
      ['custom', 13],
      ['garage', 14],
    ]);
  });
  it('a window one can be taller than 3, its top under its header room', () => {
    const n = normalizeDesign(bare({ openings: [fo('f1', { frame: 'window', w: 4, h: 5, sill: 4 })] }), false);
    expect(n.openings[0]).toMatchObject({ frame: 'window', w: 4, h: 5, sill: 4 });
    const t = normalizeDesign(bare({ height: 9, openings: [fo('f1', { frame: 'window', w: 4, h: 8, sill: 1 })] }), false);
    expect(t.openings[0].sill + t.openings[0].h).toBeLessThanOrEqual(9 - 0.3 + 1e-9);
  });
  it('an older link door-type one gets its type and stays as it was in size', () => {
    const n = normalizeDesign(bare({ openings: [fo('f1', { frame: 'door', w: 4, h: 7 }), fo('f2', { frame: 'door', w: 18, h: 8, pos: 10 })] }), false);
    expect(n.openings.map((o) => [o.frame, o.w, o.h, o.sill])).toEqual([
      ['walk', 4, 7, 0],
      ['custom', 18, 8, 0],
    ]);
    expect(normalizeDesign(n, false)).toEqual(n);
  });
  it('a lean-to framed opening keeps door / window (its own program section)', () => {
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
        openings: [{ id: 'lo1', kind: 'frame', wall: 'outer', w: 6, h: 6, sill: 0, pos: 4, frame: 'door' }],
      } as WebDesign['leanTos'][number],
    ];
    const n = normalizeDesign(d, false);
    expect(n.leanTos[0].openings[0].frame).toBe('door');
  });
});

describe('the words', () => {
  it('say what each type is for', () => {
    expect(partTitle(fo('a', { frame: 'window', w: 3, h: 3 }))).toBe('Window opening 3′ × 3′');
    expect(partTitle(fo('a', { frame: 'walk', w: 3, h: 80 / 12 }))).toMatch(/^Walk-in door opening 3′ × 6′/);
    expect(partTitle(fo('a', { frame: 'garage', w: 12, h: 10 }))).toBe('Garage door opening 12′ × 10′');
    expect(partTitle(fo('a', { frame: 'custom', w: 18, h: 12 }))).toBe('Opening (no door) 18′ × 12′');
    expect(partText(fo('a', { frame: 'garage', w: 12, h: 10 }))).toBe("Framed opening (garage door) 12' W × 10' H, customer-supplied unit");
    expect(partText(fo('a', { frame: 'custom', w: 18, h: 12 }))).toBe("Framed opening (custom, no door) 18' W × 12' H");
    expect(partText(fo('a', { frame: 'walk', w: 4, h: 7 }))).toBe("Framed opening (walk-in door) 4' W × 7' H, customer-supplied unit");
  });
});
