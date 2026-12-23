/**
 * Build rules for the customer page — copied by hand from the quote program
 * (public/quote-builder.html) so a web design never asks for something the
 * quote will refuse. No prices. The rep re-enters the design in the program,
 * which checks everything again; these only keep the customer inside the
 * lines.
 *
 *   getTrussInfo            5′ OC up to 24′ wide, 4′ OC wider (Palm Beach: 4′ OC always)
 *   cciPBRule / HW list     12-gauge framing: Palm Beach any size; hi-wind counties over 24′ wide
 *   stdPitch                3:12, 2:12 over 31′ wide; 4:12 / 5:12 upgrades
 *   rules.ts (qtepro)       vertical roof over 35′ long; wide span (≥ 32′) = vertical roof + walls
 *   getMaxDoorHeight/Width  eave door h ≤ H − 2; gable h ≤ H (H − 1 with 2+ doors); w ≤ wall − 2
 *   getValidRDPSizes        lean-to roll-up: outer h ≤ low leg − 2; ends w ≤ width − 2, h ≤ low leg − 1
 *   updateLTNote            lean-to connection (low leg + width × pitch/12) ≤ main eave height
 *   _ltWrapReach / ltWraps  wrap-around corner rules
 *   permitting lock         impact counties (Okaloosa / Okeechobee over 720 sq ft)
 */
import type { LeanToWrapCorner } from '@/types/building';
import { OPENING_CORNER_CLEAR_FT, OPENING_GAP_FT } from '@/config/constants';
import {
  HIGH_WIND_COUNTIES,
  IMPACT_LOCK_COUNTIES,
  IMPACT_LOCK_MIN_SQFT,
  IMPACT_LOCK_SIZE_COUNTIES,
  LEANTO_LOW_LEGS,
  ROLLUP_HEIGHTS,
  ROLLUP_WIDTHS,
  WINDOW_SILL_FT,
  WALK_DOOR_H_FT,
} from './catalog';
import type { FrameFor, LeanToSide, WebContext, WebDesign, WebLeanTo, WebWall, LeanToWall, WebBuildingType } from './design';

export const LENGTH_MIN = 20;
export const LENGTH_MAX = 200;
export const WIDE_SPAN_MIN = 32;
export const WIDTH_MAX_STANDARD = 30;
export const WIDTH_MAX_WIDE = 60;
export const ROOF_VERTICAL_OVER_LENGTH = 35;
export const COMBO_MIN_PART = 5;

/**
 * Widths offered for a building type (ft). Wide span (32′+) is the quote's own
 * building type and takes any walls, so a garage AND a carport (open or partly
 * closed in) go to 60′ (owner 10/19/26: "why with partially enclosed can i
 * only go 30' wide"). A garage + carport is the quote's GCH, 12′–30′ only.
 */
export function widthOptions(type: WebBuildingType): number[] {
  const out: number[] = [];
  for (let w = 12; w <= WIDTH_MAX_STANDARD; w++) out.push(w);
  if (type !== 'combo') for (let w = WIDE_SPAN_MIN; w <= WIDTH_MAX_WIDE; w++) out.push(w);
  return out;
}

/** Wall heights the quote offers on a 12′–30′ building (no 19′). */
export const HEIGHTS_STANDARD = [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 20] as const;

/** Eave heights offered for a width (ft): the quote's 6–18 and 20 on 12′–30′; 8–18 and 20 on wide span (32′+ starts at 8′). */
export function heightOptions(width: number): number[] {
  if (width < WIDE_SPAN_MIN) return [...HEIGHTS_STANDARD];
  return HEIGHTS_STANDARD.filter((h) => h >= 8);
}

export const isWideSpan = (width: number) => width >= WIDE_SPAN_MIN;
/** Boxed-eave / regular roofs only up to 35′ long and below wide span. */
export const roofStyleLocked = (d: Pick<WebDesign, 'width' | 'length'>) => d.length > ROOF_VERTICAL_OVER_LENGTH || isWideSpan(d.width);
export const panelsLocked = (d: Pick<WebDesign, 'width'>) => isWideSpan(d.width);

/** Roof rise per 12 the program shows. */
export function pitchRise(d: Pick<WebDesign, 'width' | 'pitch'>): number {
  if (d.pitch === '4:12') return 4;
  if (d.pitch === '5:12') return 5;
  if (d.pitch === '6:12') return 6;
  return d.width > 31 ? 2 : 3;
}

/**
 * A roll-up door size that comes WITH a chain hoist (CCI's chart, the quote program's cciCertHoistIncluded): 14′ and 16′
 * wide at any height, 12′ wide 12′ tall and up, every other width 13′ tall and up. The other sizes take one as an add-on.
 */
export function hoistIncluded(w: number, h: number): boolean {
  if (w > 12) return true;
  if (w === 12) return h >= 12;
  return h >= 13;
}

/** Truss spacing (ft on center) the quote will use. */
export function trussSpacingFt(d: Pick<WebDesign, 'width'>, county: string | null): number {
  return d.width <= 24 && county !== 'Palm Beach' ? 5 : 4;
}

/** Framing gauge the quote will use (drawing only here). */
export function framingGauge(d: Pick<WebDesign, 'width'>, county: string | null): '14-gauge' | '12-gauge' {
  if (county === 'Palm Beach') return '12-gauge';
  if (d.width > 24 && county && HIGH_WIND_COUNTIES.includes(county)) return '12-gauge';
  return '14-gauge';
}

/**
 * Impact-rated windows + walk doors. impact=1 / impact=0 in the URL decide;
 * without it, the county lock the quote applies (so the design never shows a
 * door the quote will swap out).
 */
export function impactRequired(ctx: WebContext, d: Pick<WebDesign, 'width' | 'length'>): boolean {
  if (ctx.impactParam !== null) return ctx.impactParam;
  const c = ctx.county;
  if (!c) return false;
  if (IMPACT_LOCK_COUNTIES.includes(c)) return true;
  return IMPACT_LOCK_SIZE_COUNTIES.includes(c) && d.width * d.length > IMPACT_LOCK_MIN_SQFT;
}

// ─── Main-building walls ────────────────────────────────────────────────────

export const isEave = (wall: WebWall) => wall === 'left' || wall === 'right';

/** Length of a main wall (ft): sides run the building length, ends + divider the width. */
export const wallLength = (d: Pick<WebDesign, 'width' | 'length'>, wall: WebWall) => (isEave(wall) ? d.length : d.width);

// ─── Framed openings on the main building (owner 12/23/26) ─────────────────────
// The quote program's "+ Add Frame Out" rules, so a design never asks for one the quote refuses: window / walk-in door /
// garage door / custom, any width × height up to 20′ wide ("there shouldnt even be an option ... to do a frame out more
// than 20' wide on the gable ends or eave sides"), 1′ from the corners and from each other (the no-overlap rule).
export const FRAME_MAX_W = 20;
export const FRAME_FOR: readonly FrameFor[] = ['window', 'walk', 'garage', 'custom'];
/** The widest framed opening this wall takes: 20′, and 1′ in from each corner. */
export const frameMaxW = (d: Pick<WebDesign, 'width' | 'length'>, wall: WebWall) => Math.max(0, Math.min(FRAME_MAX_W, wallLength(d, wall) - 2));
/**
 * How high the top of a framed opening can be: a window one under the wall's header room (as a window: sillFits); on a
 * side wall 1′ under the eave for the header, 2′ for a garage door one (its header and the door barrel); on an end or
 * the divider wall, the wall height.
 */
export function frameTop(d: Pick<WebDesign, 'height'>, wall: WebWall, f: FrameFor): number {
  if (f === 'window') return d.height - 0.3;
  return isEave(wall) ? d.height - (f === 'garage' ? 2 : 1) : d.height;
}
/** The tallest framed opening of this type the wall takes (a window one above a 1′ sill at the lowest), to the inch. */
export const frameMaxH = (d: Pick<WebDesign, 'height'>, wall: WebWall, f: FrameFor) =>
  Math.max(0, Math.floor((frameTop(d, wall, f) - (f === 'window' ? SILL_MIN : 0)) * 12 + 1e-9) / 12);
/**
 * A main-building framed opening's type: its own; an older link's door-type one (the page said "Door") by its size - a
 * walk-in door one up to 4′ × 7′6″ (as the quote read it), else custom (the page called it "Opening (no door)").
 */
export function frameFor(o: { frame?: unknown; w?: unknown; h?: unknown }): FrameFor {
  if (typeof o.frame === 'string' && (FRAME_FOR as readonly string[]).includes(o.frame)) return o.frame as FrameFor;
  return Number(o.w) <= 4 + 1e-9 && Number(o.h) <= 7.5 + 1e-9 ? 'walk' : 'custom';
}
/** The size a framed opening of this type starts at on that wall (the program's starting sizes), inside its limits. */
export function frameStart(d: Pick<WebDesign, 'width' | 'length' | 'height'>, wall: WebWall, f: FrameFor): { w: number; h: number } {
  const s = f === 'window' ? { w: 3, h: 3 } : f === 'walk' ? { w: 3, h: 80 / 12 } : f === 'garage' ? { w: 10, h: 10 } : { w: 10, h: 8 };
  const mw = frameMaxW(d, wall);
  const mh = frameMaxH(d, wall, f);
  return { w: Math.max(1, Math.min(s.w, Math.floor(mw))), h: Math.max(1, Math.min(s.h, Math.floor(mh * 2) / 2)) };
}

/**
 * Walls a door / window can go on. Every wall takes openings — the quote
 * program frames openings into open and partial walls too (frame-outs), so the
 * page must show a quoted building exactly, not only its fully sheeted walls
 * (owner 12/22/26: a link must always show the building as quoted). A combo's
 * front stays off-limits: that end is the open carport entrance.
 */
export function openingWalls(d: Pick<WebDesign, 'type' | 'walls'>): WebWall[] {
  if (d.type === 'combo') return ['back', 'left', 'right', 'partition'];
  return ['front', 'back', 'left', 'right'];
}

export const wallTakesOpenings = (d: Pick<WebDesign, 'type' | 'walls'>, wall: WebWall) => openingWalls(d).includes(wall);

/**
 * Garage + Carport side walls are sheeted only along the garage (the back
 * `enclosedLength`). Returns the blocked stretch [0, end) measured from the
 * FRONT, or null. Openings keep 1′ clear of the divider post, like a corner.
 */
export function comboBlockedFromFront(d: Pick<WebDesign, 'type' | 'length' | 'enclosedLength'>, wall: WebWall): number | null {
  if (d.type !== 'combo' || !isEave(wall)) return null;
  return Math.max(0, d.length - d.enclosedLength);
}

/** Roll-up sizes that fit a main wall (program getMaxDoorHeight / getMaxDoorWidth). */
export function rollupFits(d: Pick<WebDesign, 'width' | 'length' | 'height'>, wall: WebWall, w: number, h: number, doorsOnWall: number): boolean {
  const H = d.height;
  const maxH = isEave(wall) ? H - 2 : doorsOnWall > 1 ? H - 1 : H;
  const maxW = wallLength(d, wall) - 2;
  return h <= maxH + 1e-9 && w <= maxW + 1e-9;
}

export function rollupSizes(d: Pick<WebDesign, 'width' | 'length' | 'height'>, wall: WebWall, doorsOnWall: number): { widths: number[]; heights: number[] } {
  return {
    widths: ROLLUP_WIDTHS.filter((w) => rollupFits(d, wall, w, 6, doorsOnWall)),
    heights: ROLLUP_HEIGHTS.filter((h) => rollupFits(d, wall, 6, h, doorsOnWall)),
  };
}

/** A walk door (6′8″) or a window (sill 4′2″) needs at least this eave height. */
export const walkDoorFitsHeight = (wallH: number) => wallH >= Math.ceil(WALK_DOOR_H_FT + 0.3);
export const windowFitsHeight = (wallH: number, hFt: number) => wallH >= WINDOW_SILL_FT + hFt + 0.3;

// ─── Window height off the floor (the sill) ─────────────────────────────────
// Owner 12/14/26: a quote's windows sit where the rep put them (the program's "Sill height" box, ¼′ steps); the page
// used to pin every window at 4′2″ and reset the quote's heights. Now a window / window-type opening on the main
// building, and a window-type opening on a lean-to, carries its own height. A lean-to WINDOW stays at 4′2″: the
// program's lean-to window row has no sill box, so a pick there would have nowhere to land.
/** The sill picks offered: every ½′ from 1′ up to what fits (window + 0.3′ header), plus the standard 4′2″. */
export const SILL_MIN = 1;
export const SILL_STEP = 0.5;
export const isStandardSill = (sill: number) => Math.abs(sill - WINDOW_SILL_FT) < 1 / 96;
export const sillFits = (wallH: number, hFt: number, sill: number) => wallH >= sill + hFt + 0.3 - 1e-9;
export function sillOptions(wallH: number, hFt: number): number[] {
  const out: number[] = [];
  for (let s = SILL_MIN; sillFits(wallH, hFt, s); s += SILL_STEP) out.push(s);
  if (sillFits(wallH, hFt, WINDOW_SILL_FT)) out.push(WINDOW_SILL_FT);
  return out.sort((a, b) => a - b);
}
/** The option nearest a value (the value itself when it is one). */
export function nearestSill(options: number[], sill: number): number {
  if (!options.length) return WINDOW_SILL_FT;
  return options.reduce((b, x) => (Math.abs(x - sill) < Math.abs(b - sill) - 1e-9 ? x : b), options[0]);
}
/**
 * The sill a loaded / typed value settles to: the standard exactly (whatever the wall), else a ¼′ step (the program's
 * box) between the floor and what fits under the header. Missing or not a number = the standard.
 */
export function settleSill(raw: unknown, wallH: number, hFt: number): number {
  const v = typeof raw === 'number' && Number.isFinite(raw) ? raw : WINDOW_SILL_FT;
  if (isStandardSill(v)) return WINDOW_SILL_FT;
  const max = Math.floor((wallH - hFt - 0.3) * 4 + 1e-9) / 4;
  if (max < 0) return WINDOW_SILL_FT;
  return Math.min(Math.max(0, Math.round(v * 4) / 4), max);
}

// ─── Lean-tos ───────────────────────────────────────────────────────────────

export const leanToIsEave = (side: LeanToSide) => side === 'Left Eave' || side === 'Right Eave';
/** The main wall a lean-to runs along (ft). */
export const leanToHost = (d: Pick<WebDesign, 'width' | 'length'>, side: LeanToSide) => (leanToIsEave(side) ? d.length : d.width);
export const leanToPitchNum = (lt: Pick<WebLeanTo, 'pitch'>) => (lt.pitch === '3:12' ? 3 : 2);
/** Height where the lean-to roof meets the building. */
export const leanToConnH = (lt: Pick<WebLeanTo, 'lowLeg' | 'width' | 'pitch'>) => lt.lowLeg + (lt.width * leanToPitchNum(lt)) / 12;

/** Low-leg heights that keep the connection at or under the main eave. */
export function leanToLowLegOptions(d: Pick<WebDesign, 'height'>, lt: Pick<WebLeanTo, 'width' | 'pitch'>): number[] {
  return LEANTO_LOW_LEGS.filter((h) => leanToConnH({ lowLeg: h, width: lt.width, pitch: lt.pitch }) <= d.height + 1e-9);
}

/** Length of a lean-to wall (ft): outer = its run along the building, ends = its width. */
export function leanToWallLength(d: Pick<WebDesign, 'width' | 'length'>, lt: Pick<WebLeanTo, 'side' | 'length' | 'width'>, wall: LeanToWall): number {
  if (wall === 'outer') return Math.min(lt.length, leanToHost(d, lt.side));
  return lt.width;
}

/** Lean-to walls that take a door / window (fully closed walls). */
export function leanToOpeningWalls(lt: Pick<WebLeanTo, 'enclosure' | 'walls'>): LeanToWall[] {
  if (lt.enclosure === 'enclosed') return ['outer', 'front', 'back'];
  if (lt.enclosure !== 'custom') return [];
  const out: LeanToWall[] = [];
  if (lt.walls.side === 'closed') out.push('outer');
  if (lt.walls.front === 'closed') out.push('front');
  if (lt.walls.back === 'closed') out.push('back');
  return out;
}

export function leanToRollupFits(lt: Pick<WebLeanTo, 'width' | 'lowLeg'>, wall: LeanToWall, w: number, h: number): boolean {
  if (wall === 'outer') return h <= lt.lowLeg - 2 + 1e-9;
  return w <= lt.width - 2 + 1e-9 && h <= lt.lowLeg - 1 + 1e-9;
}

export function leanToRollupSizes(lt: Pick<WebLeanTo, 'width' | 'lowLeg'>, wall: LeanToWall, run: number): { widths: number[]; heights: number[] } {
  return {
    widths: ROLLUP_WIDTHS.filter((w) => leanToRollupFits(lt, wall, w, 6) && w <= run - 2 + 1e-9),
    heights: ROLLUP_HEIGHTS.filter((h) => leanToRollupFits(lt, wall, 6, h)),
  };
}

// ─── Wrap-around corners ────────────────────────────────────────────────────

export const WRAP_KEYS: LeanToWrapCorner[] = ['FL', 'FR', 'BL', 'BR'];
export const WRAP_SIDES: Record<LeanToWrapCorner, [LeanToSide, LeanToSide]> = {
  FL: ['Left Eave', 'Front Gable'],
  FR: ['Right Eave', 'Front Gable'],
  BL: ['Left Eave', 'Back Gable'],
  BR: ['Right Eave', 'Back Gable'],
};

/** Does lean-to `lt` run to corner k? (program _ltWrapReach, typed Starts At + length). */
export function leanToReaches(d: Pick<WebDesign, 'width' | 'length'>, lt: WebLeanTo, k: LeanToWrapCorner): boolean {
  const host = leanToHost(d, lt.side);
  if (!(host > 0) || lt.length > host) return false;
  const run = Math.min(lt.length, host);
  const start = Math.max(0, Math.min(lt.start, host - run));
  const front = k === 'FL' || k === 'FR';
  const left = k === 'FL' || k === 'BL';
  const atStart = start < 1e-6;
  const atEnd = Math.abs(start + run - host) < 1e-6;
  if (leanToIsEave(lt.side)) return front ? atStart : atEnd;
  if (lt.side === 'Front Gable') return left ? atStart : atEnd;
  return left ? atEnd : atStart; // back gable runs from the RIGHT eave corner
}

export interface WrapCornerStatus {
  /** Both lean-tos exist (the corner can be offered). */
  offered: boolean;
  /** Every rule holds. */
  ok: boolean;
  /** Why not, in customer words. */
  why?: string;
  eaveId?: string;
  gableId?: string;
}

/** Every corner's wrap status (program ltWraps, customer wording). */
export function wrapStatus(d: Pick<WebDesign, 'width' | 'length' | 'leanTos'>): Record<LeanToWrapCorner, WrapCornerStatus> {
  const out = {} as Record<LeanToWrapCorner, WrapCornerStatus>;
  for (const k of WRAP_KEYS) {
    const [sE, sG] = WRAP_SIDES[k];
    const e = d.leanTos.find((l) => l.side === sE);
    const g = d.leanTos.find((l) => l.side === sG);
    if (!e || !g) {
      out[k] = { offered: false, ok: false, why: 'needs a lean-to on both sides of this corner' };
      continue;
    }
    let why = '';
    if (!leanToReaches(d, e, k)) why = 'the side lean-to has to run all the way to this corner';
    else if (!leanToReaches(d, g, k)) why = 'the end lean-to has to run all the way to this corner';
    else if (e.width !== g.width || e.lowLeg !== g.lowLeg) why = 'both lean-tos must be the same width and low-leg height';
    else if (e.pitch !== g.pitch) why = 'both lean-tos must have the same roof pitch';
    out[k] = why ? { offered: true, ok: false, why, eaveId: e.id, gableId: g.id } : { offered: true, ok: true, eaveId: e.id, gableId: g.id };
  }
  return out;
}

/** The requested corners that are drawn (every rule holds). */
export function activeWraps(d: Pick<WebDesign, 'width' | 'length' | 'leanTos' | 'wraps'>): LeanToWrapCorner[] {
  const st = wrapStatus(d);
  return WRAP_KEYS.filter((k) => d.wraps.includes(k) && st[k].ok);
}

// ─── No-overlap (same numbers as engine/wallFit) ────────────────────────────

/** Near-edge positions must keep 1′ from each corner and 1′ between openings. */
export const CORNER_CLEAR = OPENING_CORNER_CLEAR_FT;
export const GAP = OPENING_GAP_FT;
