/**
 * BuildHost — the side-by-side "price + 3D" shell for the merge.
 *
 * LEFT:  your validated quote-builder program, untouched, in an iframe. It stays
 *        the single source of truth for price, notes, rules, and PDFs.
 * RIGHT: the live 3D model, driven from what you configure on the left.
 *
 * The bridge READS the program's input fields (same-origin, same approach the
 * CRM already uses) and drives the 3D store. It does NOT modify the program or
 * its pricing — it only listens. We hook the program's `rc()` recalc so the 3D
 * updates the instant anything changes, with a slow poll as a safety net.
 *
 * A fresh quote starts with a BARE building (no doors/windows) — components are
 * drawn in as you add them on the left.
 */

import { useEffect, useRef } from 'react';
import { Viewport } from '@/components/Viewport';
import { useBuildingStore } from '@/store/useBuildingStore';
import { useEditorStore } from '@/store/useEditorStore';
import type { BuildingType, EndSheeting, FoundationType, LeanToWrapCorner, OpeningType, WallOverrides, WallSide } from '@/types/building';
import { leanToWalkDoorLook, leanToWindowLook, readLeanToStorage, type ProgramTypeRow } from './leanToAccessory';
import { NO_STORAGE, partitionLocationAllowed, readMainStorage } from './mainStorage';
import { gableLeanToOffset3D, offset3DToProgramX, programXTo3DOffset, programXToTyped, typedValueText } from './positionMap';
import { dimQ } from '@/three/dimLabels';
import { spreadAutoOverlaps } from '@/engine/autoSpread';
import { resolveBuilding } from '@/engine/ruleEngine';
import { deriveStructure } from '@/engine/geometry';
import { selectConfig } from '@/engine/useResolvedBuilding';
import { useProgramBridge } from './programBridge';
import { SummaryWindow, hookProgramTotal } from './SummaryWindow';

// Cache-bust the pricing iframe on the WEB (CRM embed) so a redeploy shows up
// without a hard refresh. Skipped for the packaged desktop app, where the page
// loads over file:// and a query string on the path would 404 the file.
const QB_SRC =
  typeof window !== 'undefined' && window.location.protocol !== 'file:'
    ? `quote-builder.html?v=${Date.now()}`
    : 'quote-builder.html';

/** Map the program's btype → the 3D building family. */
const TYPE_MAP: Record<string, BuildingType> = {
  carport: 'carport',
  gch: 'utility',
  standard: 'garage',
  widespan: 'garage',
  // Free-standing single-slope: garage family (per-wall overrides) + monoDropFt.
  fslean: 'garage',
};

/**
 * Program's location dropdown → 3D wall side.
 * Left/Right are defined as viewed from the FRONT of the building. The 3D
 * convention renders the internal 'left' wall on screen-RIGHT (-X) and 'right'
 * on screen-LEFT (+X) in the front view, so a program "Left Eave Side" must map
 * to the internal 'right' wall to actually appear on the viewer's left — and
 * vice versa. (This matches the Left/Right-eave lean-to convention.)
 */
const SIDE_MAP: Record<string, WallSide> = {
  'Front Gable End': 'front',
  'Back Gable End': 'back',
  'Left Eave Side': 'right',
  'Right Eave Side': 'left',
  'Partition Wall': 'partition',
};

// A moved select's change handler re-runs rc() → sync → ensurePartitionOption
// (nested). Moves are counted across the nesting and told once, at the top.
const partitionMoves = { depth: 0, n: 0, to: '' };

/**
 * Inject a "Partition Wall" location option into the component dropdowns for GCH
 * builds — and (10/1/26) any build with End Storage on — done at runtime from the
 * bridge. A partition door prices like a gable-end door (the program adds no eave
 * header / side frame for a non-eave location), and the 3D renders it on the
 * divider / storage partition. Removed (and any selection reset) otherwise; the
 * program's restore twin is _ensureLocOpt (same rule: partitionLocationAllowed).
 * Openings moved off a removed partition are announced (toast) — 10/2/26.
 */
function ensurePartitionOption(win: BuilderWindow) {
  const G = win.G;
  if (typeof G !== 'function') return;
  partitionMoves.depth++;
  try {
    ensurePartitionOptionPass(win, G);
  } finally {
    partitionMoves.depth--;
  }
  // The partition is gone (storage / GCH turned off): say where its openings
  // went instead of moving them silently. Same price — a non-eave location.
  if (partitionMoves.depth === 0 && partitionMoves.n) {
    const n = partitionMoves.n;
    const to = partitionMoves.to;
    partitionMoves.n = 0;
    if (typeof win.toast === 'function') {
      win.toast(`No partition wall now — ${n} opening${n > 1 ? 's' : ''} moved from Partition Wall to ${to}. Check ${n > 1 ? 'their' : 'its'} wall.`, 'err');
    }
  }
}
function ensurePartitionOptionPass(win: BuilderWindow, G: NonNullable<BuilderWindow['G']>) {
  const allowed = partitionLocationAllowed(G('btype')?.value || '', G('add-end-wall')?.value || '');
  win.document.querySelectorAll('.rloc, .wloc, .nloc, .fo-loc').forEach((node) => {
    const sel = node as HTMLSelectElement;
    const existing = Array.from(sel.options).find((o) => o.value === 'Partition Wall');
    if (allowed && !existing) {
      const opt = win.document.createElement('option');
      opt.value = 'Partition Wall';
      opt.textContent = 'Partition Wall';
      sel.appendChild(opt);
    } else if (!allowed && existing) {
      const wasSelected = sel.value === 'Partition Wall';
      existing.remove();
      if (wasSelected) {
        sel.value = sel.options[0]?.value || 'Front Gable End';
        partitionMoves.n++;
        partitionMoves.to = sel.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
  });
}

/** getPosItems item.type → 3D opening type. */
const OTYPE_MAP: Record<string, OpeningType> = {
  rollup: 'rollUpDoor',
  wtd: 'walkDoor',
  win: 'window',
  fo: 'frameOut',
};

interface DesiredOpening {
  type: OpeningType;
  side: WallSide;
  offset: number;
  width: number;
  height: number;
  sillHeight: number;
  /** Panel color (hex) for the unit — e.g. a CCI colored roll-up door / black door. */
  color?: string;
  /** Walk-through door face style (std / 6-panel / 9-lite / diamond). */
  doorStyle?: 'std' | '6panel' | '9lite' | 'diamond';
  /** Roll-up door top corners cut at 45° (program ".r45" = Yes). */
  cut45?: boolean;
  /** Hi-impact / hi-wind walk door (CA "hi", CCI "hiwind") — swings OUT; standard swings IN. */
  impact?: boolean;
  /** Source program entry + item index — lets a 3D drag write back to the program. */
  entry: Element;
  itemIndex: number;
  /** Program location + wall length (ft): the drag write-back's inverse mapping (positionMap). */
  loc: string;
  face: number;
}

/** A program item's spot is "typed" when its position row has a value (getPosItems' own test). */
function hasTypedPos(entry: Element, i: number): boolean {
  const row = entry.querySelectorAll('.pos-section .pos-row')[i];
  const inp = row ? (row.querySelector('input') as HTMLInputElement | null) : null;
  return !!inp && inp.value !== '';
}

/**
 * VIEW-ONLY: auto-placed items that the program put on top of (or within 1'
 * of) another row's opening on the same wall are drawn at the nearest free
 * spot instead (engine/autoSpread). Typed spots never move, and neither does
 * an auto walk door / window / framed opening on an EAVE wall — the program
 * auto-sets its side frames from that auto spot (runTrussChecks), so the 3D
 * keeps drawing it exactly where it was priced. The program is not touched.
 */
function spreadAutoPlaced(out: DesiredOpening[], faceOf: Map<DesiredOpening, number>, autoOf: Map<DesiredOpening, boolean>, unsized: Set<DesiredOpening>) {
  const bySide = new Map<WallSide, DesiredOpening[]>();
  for (const d of out) {
    const l = bySide.get(d.side);
    if (l) l.push(d);
    else bySide.set(d.side, [d]);
  }
  bySide.forEach((list, side) => {
    if (list.length < 2) return;
    const eave = side === 'left' || side === 'right';
    const offs = spreadAutoOverlaps(
      list.map((d) => ({
        offset: d.offset,
        width: d.width,
        group: d.entry,
        movable: !!autoOf.get(d) && !(eave && (d.type === 'walkDoor' || d.type === 'window' || d.type === 'frameOut')),
        // a custom frame-out with a blank size keeps its 10x8 default footprint but has NO known height (the program's rule: shares height with everything)
        sill: unsized.has(d) ? undefined : d.sillHeight,
        height: unsized.has(d) ? undefined : d.height,
      })),
      faceOf.get(list[0]) ?? 0,
    );
    list.forEach((d, i) => {
      d.offset = offs[i];
    });
  });
}

/**
 * Read the program's doors/windows and compute their 3D placement by calling
 * the program's OWN positioning function (getPosItems) — so the 3D mirrors
 * exactly where the program puts them. Eave sides use building length as the
 * face width; gable ends use building width.
 */
function readOpenings(
  win: Window & {
    G?: (id: string) => HTMLInputElement | null;
    getPosItems?: (el: Element, qty: number, itemW: number, faceW: number, itemH: number, type: string, extraH?: number) => Array<{ x: number; w: number; h: number; yo?: number; style?: string; color?: string }>;
    /** Active manufacturer config — used to resolve a roll-up door color key → hex. */
    MFR?: () => { rudColors?: Array<{ v: string; hex: string }> };
    document: Document;
  },
  W: number,
  L: number,
): DesiredOpening[] {
  const getPos = win.getPosItems;
  if (typeof getPos !== 'function' || !W || !L) return [];
  const out: DesiredOpening[] = [];
  const faceFor = (loc: string) => (loc === 'Left Eave Side' || loc === 'Right Eave Side' ? L : W);
  const qv = (el: Element, sel: string, d: number) => {
    const e = el.querySelector(sel) as HTMLInputElement | null;
    const n = e ? parseInt(e.value, 10) : NaN;
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  const lv = (el: Element, sel: string) => {
    const e = el.querySelector(sel) as HTMLInputElement | null;
    return e ? String(e.value || '') : '';
  };

  // Resolve a roll-up door's color KEY (.rco value, e.g. 'earthBrown') to its hex
  // via the program's own MFR().rudColors table — so the 3D matches the quote.
  const rudColorHex = (key?: string): string | undefined => {
    if (!key) return undefined;
    const table = win.MFR ? win.MFR().rudColors : undefined;
    return table?.find((c) => c.v === key)?.hex;
  };
  // Black hex shared by black walk doors and black window frames (mirrors the 2D).
  const BLACK = '#1f1f1f';
  // Per item: its wall's face width and whether the program auto-placed it (for spreadAutoPlaced).
  const faceOf = new Map<DesiredOpening, number>();
  const autoOf = new Map<DesiredOpening, boolean>();
  const unsized = new Set<DesiredOpening>(); // custom frame-outs with a blank width or height
  let nextUnsized = false;

  const push = (el: Element, loc: string, qty: number, itemW: number, itemH: number, type: string, extraH?: number) => {
    const side = SIDE_MAP[loc];
    if (!side) return;
    const face = faceFor(loc);
    const items = getPos(el, qty, itemW, face, itemH, type, extraH);
    items.forEach((it, i) => {
      // ONE definition (positionMap, owner 10/5/26): the program's x
      // (getPosItems) → the 3D centerline. Every wall but the Right Eave runs
      // the opposite way in the 3D — Left Eave x from the back gable; front
      // gable / partition x from the LEFT eave corner (3D +X); back gable x
      // from the RIGHT eave corner (3D −X). Keyed off the program LOCATION,
      // not `side` (swapped above for the screen left/right convention).
      const offset = programXTo3DOffset(loc, it.x, it.w, face);
      // getPosItems attaches style/color per item: wtd has style + white/black
      // color; win has white/black color; rollup's color is the .rco key.
      let color: string | undefined;
      let doorStyle: 'std' | '6panel' | '9lite' | 'diamond' | undefined;
      let cut45: boolean | undefined;
      let impact: boolean | undefined;
      if (type === 'rollup') {
        color = rudColorHex(it.color);
        cut45 = lv(el, '.r45') === 'yes'; // program "45° Angle Cut: Yes"
      } else if (type === 'wtd') {
        doorStyle = (it.style as typeof doorStyle) || 'std';
        color = it.color === 'black' ? BLACK : undefined;
        impact = /^(hi|hiwind)$/.test(lv(el, '.whi'));
      } else if (type === 'win') color = it.color === 'black' ? BLACK : undefined;
      const d: DesiredOpening = {
        type: OTYPE_MAP[type] ?? 'frameOut',
        side,
        offset,
        width: it.w,
        height: it.h,
        sillHeight: it.yo ?? 0,
        color,
        doorStyle,
        cut45,
        impact,
        entry: el,
        itemIndex: i,
        loc,
        face,
      };
      out.push(d);
      faceOf.set(d, face);
      autoOf.set(d, !hasTypedPos(el, i));
      if (nextUnsized) unsized.add(d);
    });
  };

  win.document.querySelectorAll('.re').forEach((el) => {
    const sz = (lv(el, '.rsz') || '10x8').split('x');
    push(el, lv(el, '.rloc'), qv(el, '.rqt', 1), parseFloat(sz[0]) || 10, parseFloat(sz[1]) || 8, 'rollup');
  });
  win.document.querySelectorAll('.we').forEach((el) => {
    push(el, lv(el, '.wloc'), qv(el, '.wqt', 1), 3, 6.67, 'wtd');
  });
  win.document.querySelectorAll('.ne').forEach((el) => {
    // Adjustable per-row sill (.nsill, CA & CCI) — standard 4'2" when blank.
    const sillRaw = parseFloat((el.querySelector('.nsill') as HTMLInputElement | null)?.value ?? '');
    const sill = Number.isFinite(sillRaw) && sillRaw >= 0 ? sillRaw : 4.16667;
    push(el, lv(el, '.nloc'), qv(el, '.nqt', 1), 2.5, 2.5, 'win', sill);
  });

  // Framed openings (in "Additional Components" / .ace): only entries whose
  // component is a "Framed Opening" with a visible wall-location row. Size +
  // sill mirror the program's own logic (builder lines 6075–6096).
  const fnum = (el: Element, sel: string) => {
    const e = el.querySelector(sel) as HTMLInputElement | null;
    const n = e ? parseFloat(e.value) : NaN;
    return Number.isFinite(n) ? n : NaN;
  };
  win.document.querySelectorAll('.ace').forEach((el) => {
    const comp = lv(el, '.act');
    if (comp.indexOf('Framed Opening') < 0) return;
    // The program's wall-first UI hides the old .fo-loc-row but keeps .fo-loc in
    // sync, so the row's visibility says nothing about whether a wall is picked.
    if (!el.querySelector('.fo-loc')) return;
    const loc = lv(el, '.fo-loc');
    if (!loc) return;
    const qty = qv(el, '.acq', 1);
    // Window frame-outs have an adjustable sill (.fo-sill); standard 4'2".
    const sillIn = fnum(el, '.fo-sill');
    const winSill = Number.isFinite(sillIn) && sillIn >= 0 ? sillIn : 4.16667;
    let foW = 2.5;
    let foH = 2.5;
    let foYo = winSill;
    if (comp.indexOf('(Custom Size)') >= 0) {
      // Custom frame-out dimensions can be entered in ft or inches (.fo-unit).
      const foUnit = (el.querySelector('.fo-unit') as HTMLSelectElement | null)?.value;
      const foK = foUnit === 'in' ? 1 / 12 : 1;
      const cwRaw = fnum(el, '.fo-cw');
      const chRaw = fnum(el, '.fo-ch');
      foW = cwRaw ? cwRaw * foK : 10;
      foH = chRaw ? chRaw * foK : 8;
      foYo = comp.indexOf('Window') >= 0 ? winSill : 0;
    } else if (comp.indexOf('Garage Door') >= 0 || comp.indexOf('Side Opening') >= 0) {
      const m = comp.match(/(\d+)' Wide/);
      foW = m ? parseInt(m[1], 10) : 10;
      foH = 8;
      foYo = 0;
    } else if (comp.indexOf('Double Door') >= 0) {
      foW = 6;
      foH = 6.67;
      foYo = 0;
    } else if (comp.indexOf('Walk-Through') >= 0) {
      foW = 3;
      foH = 6.67;
      foYo = 0;
    }
    nextUnsized = comp.indexOf('(Custom Size)') >= 0 && !(fnum(el, '.fo-cw') > 0 && fnum(el, '.fo-ch') > 0);
    push(el, loc, qty, foW, foH, 'fo', foYo);
    nextUnsized = false;
  });

  spreadAutoPlaced(out, faceOf, autoOf, unsized);
  return out;
}

const TYPE_LABEL: Record<BuildingType, string> = {
  garage: 'Garage',
  carport: 'Carport',
  utility: 'Garage-Carport Hybrid',
};

type BuilderWindow = Window & {
  G?: (id: string) => HTMLInputElement | null;
  getPosItems?: (el: Element, qty: number, itemW: number, faceW: number, itemH: number, type: string, extraH?: number) => Array<{ x: number; w: number; h: number; yo?: number }>;
  /** Program's authoritative truss spacing/count (so the 3D mirrors the quote exactly). */
  getTrussInfo?: () => { spacing: number; count: number } | null;
  rc?: (...a: unknown[]) => unknown;
  /** Program's bottom-right notice (3 s). */
  toast?: (msg: string, type?: string) => void;
  updatePosSection?: (entry: Element, qty: number, label?: string) => void;
  /**
   * Program's storage-PARTITION layout (quote-builder ltPartLayout): the left
   * edges (ft from the partition's left end) of an entry's openings — the same
   * spots its gable-end fit rules check, so the 3D draws them exactly there.
   */
  ltPartLayout?: (entry: Element, widthFt: number, qty?: number) => number[];
  /**
   * Program's lean-to accessory spots (quote-builder ltAccXs — its no-overlap
   * model, 10/2/26): left edges (ft from the wall's left end) of an entry's
   * openings on the outer / end walls, exactly where the program places and
   * prices them (no two overlapping). null = not an opening on a wall.
   */
  ltAccXs?: (entry: Element) => number[] | null;
  __ssWrapped?: boolean;
  __ssViewHooked?: boolean;
  __ssOpenSig?: string;
  __ssOpenMap?: Record<string, { entry: Element; itemIndex: number; side: WallSide; width: number; loc: string; face: number }>;
  __ssLeanToSig?: string;
  /** Lean-to opening id → its source accessory entry + item index, for drag writeback. */
  __ssLeanToOpenMap?: Record<string, { entry: Element; itemIndex: number; width: number }>;
};

/**
 * Write a 3D drag back into the program: convert the opening's 3D centerline to
 * the program's "from-edge" position and set the entry's position inputs + side
 * toggles. The exact inverse of readOpenings' mapping (positionMap): 3D
 * centerline → the program's x → the number for the button the rep picked on
 * that row (its reference is never switched; an Auto row uses its first button).
 *
 * To keep multi-quantity rows stable, ALL items in the dragged entry are frozen
 * to their current 3D positions (written explicitly) — so moving one no longer
 * re-auto-spaces its siblings. The drag itself put the opening a whole-inch gap
 * from its nearest neighbour (wallFit snapGapInto); the number written is that
 * exact spot on the 1/8" grid, so every printout shows what the drag showed.
 */
function writeBackDrag(win: BuilderWindow, id: string | null) {
  const map = win.__ssOpenMap;
  if (!id || !map || !map[id]) return;
  const { entry } = map[id];

  // Every opening sourced from this same entry (one row may hold several items).
  const siblings = Object.keys(map)
    .map((oid) => ({ oid, ...map[oid] }))
    .filter((m) => m.entry === entry)
    .sort((a, b) => a.itemIndex - b.itemIndex);
  if (!siblings.length) return;

  let rows = entry.querySelectorAll('.pos-section .pos-row');
  if (rows.length < siblings.length && typeof win.updatePosSection === 'function') {
    win.updatePosSection(entry, siblings.length);
    rows = entry.querySelectorAll('.pos-section .pos-row');
  }

  const openings = useBuildingStore.getState().openings;
  let wrote = false;
  for (const sib of siblings) {
    const op = openings.find((o) => o.id === sib.oid);
    const row = rows[sib.itemIndex];
    if (!op || !row) continue;
    // The 3D spot → the program's x (positionMap inverse) → the number for the
    // button the rep picked on this row (an Auto row keeps its first button).
    // A drag never switches "From Back Gable" to "From Front Gable" any more.
    const active = row.querySelector('.pos-toggle button.active') as HTMLElement | null;
    const keep: 'left' | 'right' = active?.dataset.side === 'right' ? 'right' : 'left';
    const x = offset3DToProgramX(sib.loc, op.offset, op.width, sib.face);
    const input = row.querySelector('input') as HTMLInputElement | null;
    if (input) input.value = typedValueText(programXToTyped(sib.loc, x, op.width, sib.face, keep)); // 1/8" grid, tidy "4.3333"
    row.querySelectorAll('.pos-toggle button').forEach((b) => {
      const btn = b as HTMLElement;
      btn.classList.toggle('active', btn.dataset.side === keep);
    });
    wrote = true;
  }
  if (wrote && typeof win.rc === 'function') win.rc();
}

/**
 * Write a lean-to opening 3D drag back into the program. Switches the source
 * accessory row to explicit "Custom offset" mode and freezes ALL its items to
 * their current 3D positions (so a multi-qty row doesn't re-auto-space), then
 * reprices. Program offset = centerline − width/2 (round-trips readLeanTos).
 */
function writeBackLeanToOpening(win: BuilderWindow, id: string | null) {
  const map = win.__ssLeanToOpenMap;
  if (!id || !map || !map[id]) return;
  const { entry } = map[id];

  const siblings = Object.keys(map)
    .map((oid) => ({ oid, ...map[oid] }))
    .filter((m) => m.entry === entry)
    .sort((a, b) => a.itemIndex - b.itemIndex);
  if (!siblings.length) return;

  const allOpenings = useBuildingStore.getState().leanTos.flatMap((lt) => lt.openings ?? []);
  const fns = win as unknown as { updLTAccPos?: (el: Element) => void; rebuildLTAccOffsets?: (el: Element) => void };

  // Storage partition: the items NOT dragged keep the program's own spots
  // (ltPartLayout, read before the row switches to Custom offset) — not the
  // 3D's keep-on-the-wall display spot, which differs for an item that
  // doesn't fit (flagged) and would otherwise be written back as its position.
  let partXs: number[] | null = null;
  const locEl = entry.querySelector('.lt-acc-loc') as HTMLSelectElement | null;
  if (locEl?.value === 'partition' && typeof win.ltPartLayout === 'function') {
    try {
      const xs = win.ltPartLayout(entry, siblings[0].width, siblings.length);
      if (Array.isArray(xs) && xs.length === siblings.length && xs.every((x) => Number.isFinite(x))) partXs = xs;
    } catch {
      partXs = null;
    }
  }

  // Switch the row to explicit custom offsets and (re)build the per-item inputs.
  const posEl = entry.querySelector('.lt-acc-pos') as HTMLSelectElement | null;
  if (posEl && posEl.value !== 'offset') {
    posEl.value = 'offset';
    if (typeof fns.updLTAccPos === 'function') fns.updLTAccPos(posEl);
  }
  if (typeof fns.rebuildLTAccOffsets === 'function') fns.rebuildLTAccOffsets(entry);
  const offEls = Array.from(entry.querySelectorAll('.lt-acc-off')) as HTMLInputElement[];

  let wrote = false;
  for (const sib of siblings) {
    const op = allOpenings.find((o) => o.id === sib.oid);
    const input = offEls[sib.itemIndex];
    if (!op || !input) continue;
    const pos =
      partXs && sib.oid !== id && Number.isFinite(partXs[sib.itemIndex])
        ? partXs[sib.itemIndex] // not dragged: where the program has it
        : op.offsetFt - op.widthFt / 2; // the 3D drag already put it a whole-inch gap from its neighbour (snapGapInto)
    input.value = typedValueText(pos); // 1/8" grid, read back exactly
    input.dispatchEvent(new Event('input', { bubbles: true }));
    wrote = true;
  }
  if (wrote && typeof win.rc === 'function') win.rc();
}

/**
 * Read the program's lean-to entries and sync them to the 3D store.
 * Lean-to entries have class `.lte` and contain:
 *   - `.lt-type` = type (attached/freestanding)
 *   - `.lt-side` = attached side (Left Eave, Right Eave, Front Gable, Back Gable)
 *   - `.ltw` = width (ft)
 *   - `.ltl2` = length (ft)
 *   - `.ltoff` = placement offset (ft from the wall's start; partial-length only)
 *   - `.lth` = low leg height (ft, for attached)
 *   - `.lt-tall-h` = tall leg height (ft, for attached slope)
 *   - `.ltp` = roof pitch (e.g., "2:12", "3:12")
 *   - `.lt-wm` = wall mode / enclosure (open/enclosed/custom)
 *   - `.lt-stor` / `.lt-stor-len` = storage section (none/front/back) + its
 *     length (ft). VIEW-ONLY: drawn only when the program itself prices it
 *     (its own ltStorage(el).valid — a pure read), so the 3D never shows a
 *     storage room the quote doesn't charge for.
 */
/** A lean-to accessory as the 3D reads it (doorStyle / impact / color: VIEW-ONLY look fields). */
interface LeanToOpeningRead {
  id: string;
  type: string;
  wall: string;
  widthFt: number;
  heightFt: number;
  sillFt: number;
  offsetFt: number;
  color?: string;
  doorStyle?: 'std' | '6panel' | '9lite' | 'diamond';
  impact?: boolean;
}

/** A lean-to as the 3D reads it from the program. */
interface LeanToRead {
  type: 'attached' | 'freestanding';
  attachedSide?: 'Left Eave' | 'Right Eave' | 'Front Gable' | 'Back Gable';
  widthFt: number;
  lengthFt: number;
  offsetFt?: number;
  lowLegHeightFt: number;
  tallLegHeightFt?: number;
  roofPitch: string;
  enclosure: 'open' | 'enclosed' | 'custom';
  customWalls?: { front: string; back: string; side: string };
  openings?: Array<LeanToOpeningRead>;
  /** VIEW-ONLY storage section (only present when the program prices one). */
  storage?: { end: 'front' | 'back'; lengthFt: number };
  /** VIEW-ONLY wrap-around corners (only present when the program prices one). */
  wrapCorners?: LeanToWrapCorner[];
}

/** The wrap-around corners the program prices for one lean-to entry (its ltWrapOf), in FL/FR/BL/BR order. */
function readLeanToWrap(win: Window, el: Element): LeanToWrapCorner[] {
  const fn = (win as unknown as { ltWrapOf?: (e: Element) => { len?: number; meets?: Array<{ k?: string }> } }).ltWrapOf;
  if (typeof fn !== 'function') return [];
  try {
    const w = fn(el);
    if (!w || !(Number(w.len) > 0)) return [];
    const ks = (w.meets ?? []).map((m) => m.k);
    return (['FL', 'FR', 'BL', 'BR'] as const).filter((k) => ks.includes(k));
  } catch {
    return [];
  }
}

function readLeanTos(win: Window & { document: Document }): LeanToRead[] {
  const out: LeanToRead[] = [];

  const strVal = (el: Element, sel: string) => {
    const e = el.querySelector(sel) as HTMLInputElement | null;
    return e ? String(e.value || '') : '';
  };
  const numVal = (el: Element, sel: string, d = 0) => {
    const e = el.querySelector(sel) as HTMLInputElement | null;
    const n = e ? parseFloat(e.value) : NaN;
    return Number.isFinite(n) ? n : d;
  };
  // Resolve a roll-up door color KEY (.lt-acc-color value) to its hex via the
  // program's MFR().rudColors table — same mapping the main-building doors use.
  const rudColorHex = (key?: string): string | undefined => {
    if (!key) return undefined;
    const mfr = (win as unknown as { MFR?: () => { rudColors?: Array<{ v: string; hex: string }> } }).MFR;
    return mfr ? mfr().rudColors?.find((c) => c.v === key)?.hex : undefined;
  };
  // The active manufacturer's walk-door / window type tables (VIEW-ONLY look:
  // door face, black color, hi-impact swing, window size). Read-only.
  const mfrTypes = (): { wtd?: ProgramTypeRow[]; win?: ProgramTypeRow[] } => {
    try {
      const mfr = (win as unknown as { MFR?: () => { wtdTypes?: ProgramTypeRow[]; winTypes?: ProgramTypeRow[] } }).MFR;
      const m = mfr ? mfr() : undefined;
      return { wtd: m?.wtdTypes, win: m?.winTypes };
    } catch {
      return {};
    }
  };

  const ltOpenMap: NonNullable<BuilderWindow['__ssLeanToOpenMap']> = {};

  win.document.querySelectorAll('.lte').forEach((el, ltIndex) => {
    const typeStr = strVal(el, '.lt-type');
    const type = (typeStr === 'freestanding' ? 'freestanding' : 'attached') as 'attached' | 'freestanding';

    const widthFt = numVal(el, '.ltw');
    const lengthFt = numVal(el, '.ltl2');
    const offsetFt = numVal(el, '.ltoff', 0);
    const lowHeightFt = numVal(el, '.lth', 8);
    const tallHeightFt = numVal(el, '.lt-tall-h', 10);
    const roofPitchStr = strVal(el, '.ltp') || '2:12';
    const enclosureStr = strVal(el, '.lt-wm') || 'open'; // .lt-wm = lean-to wall mode (open/enclosed/custom)
    const enclosure = (['open', 'enclosed', 'custom'].includes(enclosureStr) ? enclosureStr : 'open') as 'open' | 'enclosed' | 'custom';

    // Only add if it has dimensions
    if (!widthFt || !lengthFt) return;

    const sideStr = strVal(el, '.lts') || 'Left Eave'; // .lts = Attached Side selector
    const validSides = ['Left Eave', 'Right Eave', 'Front Gable', 'Back Gable'];
    const attachedSide = (validSides.includes(sideStr) ? sideStr : 'Left Eave') as 'Left Eave' | 'Right Eave' | 'Front Gable' | 'Back Gable';

    // Read custom wall settings (only when enclosure === 'custom')
    const customFront = strVal(el, '.lt-wall-front') || 'open';
    const customBack = strVal(el, '.lt-wall-back') || 'open';
    const customSide = strVal(el, '.lt-wall-side') || 'open';
    const customWalls = enclosure === 'custom' ? { front: customFront, back: customBack, side: customSide } : undefined;
    // Storage section (attached only; the program's own validity + length).
    const storage = type === 'attached' ? readLeanToStorage(win, el) : undefined;
    // Wrap-around corners the program PRICES for this lean-to (ltWrapOf: both lean-tos
    // run to the corner, same width / height / pitch). Older programs: none.
    const wrapCorners = type === 'attached' ? readLeanToWrap(win, el) : [];

    // ── Lean-to accessories (doors / windows / roll-ups) → openings ──
    // Each `.lt-acc-e` entry: type + size + which wall + position + quantity.
    const ltOpenings: LeanToOpeningRead[] = [];
    el.querySelectorAll('.lt-acc-e').forEach((ae, accIndex) => {
      const t = strVal(ae, '.lt-acc-type');
      const oType = t === 'wtd' ? 'walkDoor' : t === 'win' ? 'window' : t === 'frameout' ? 'frameOut' : 'rollUpDoor';
      const locStr = strVal(ae, '.lt-acc-loc');
      // Lean-to storage PARTITION openings sit on the storage section's
      // partition wall. With no (priced) storage section there is no wall to
      // hang them on — skip them rather than mis-drawing them on the outer
      // wall (the fallback below); the program flags + blocks printing that
      // orphan. accIndex stays the DOM index.
      if (locStr === 'partition' && !storage) return;
      const wall = ['outer', 'front', 'back', 'partition'].includes(locStr) ? locStr : 'outer';
      // Qty is fit-based in the program now (as many as fit the wall) — mirror
      // its sanity ceiling instead of the old hardcoded 3.
      const qty = Math.max(1, Math.min(24, parseInt(strVal(ae, '.lt-acc-qty'), 10) || 1));
      const pos = strVal(ae, '.lt-acc-pos') || 'auto';
      let w = 9, h = 8, sill = 0;
      let accColor: string | undefined;
      let doorStyle: LeanToOpeningRead['doorStyle'];
      let impact: boolean | undefined;
      if (oType === 'rollUpDoor') {
        // Storage partition roll-up with NO size (no priced size fits where it
        // sits — the program flags it and blocks printing): nothing to draw,
        // rather than a made-up 9x8 the quote doesn't have.
        if (wall === 'partition' && !strVal(ae, '.lt-acc-size')) return;
        const sz = (strVal(ae, '.lt-acc-size') || '9x8').toLowerCase().split('x');
        w = parseFloat(sz[0]) || 9;
        h = parseFloat(sz[1]) || 8;
        // Door color (CA % / CCI flat palette) → hex so the 3D matches the quote
        accColor = rudColorHex(strVal(ae, '.lt-acc-color') || undefined);
      } else if (oType === 'walkDoor') {
        w = 3; h = 6.67; sill = 0;
        // Walk-door type (VIEW-ONLY): hi-impact swings OUT (same rule as the
        // main building), face style + black from the program's type table.
        const look = leanToWalkDoorLook(strVal(ae, '.lt-acc-wtd-hi') || undefined, mfrTypes().wtd);
        impact = look.impact;
        doorStyle = look.doorStyle;
        accColor = look.color;
      } else if (oType === 'window') {
        sill = 4.16667; // window sill 4'-2"
        // Window type (VIEW-ONLY): its real size (e.g. CCI 30x36) + black frame; default 30x30.
        const look = leanToWindowLook(strVal(ae, '.lt-acc-win-hi') || undefined, mfrTypes().win);
        w = look.widthFt;
        h = look.heightFt;
        accColor = look.color;
      } else {
        // frameOut — typed now (same list as Section 10). W×H from the entry;
        // a real cut you can see through. Window-type frame-outs sit at the
        // standard 4'2" sill; the 45° angle cut is a charge, not an opening.
        const foType = strVal(ae, '.lt-acc-fo-type') || '';
        if (foType.includes('45')) return;
        w = parseFloat(strVal(ae, '.lt-acc-fo-w')) || 10;
        h = parseFloat(strVal(ae, '.lt-acc-fo-h')) || 10;
        // Window frame-outs: adjustable sill (.lt-acc-fo-sill); standard 4'2"
        const ltSill = parseFloat(strVal(ae, '.lt-acc-fo-sill'));
        sill = foType.includes('Window') ? (Number.isFinite(ltSill) && ltSill >= 0 ? ltSill : 4.16667) : 0;
      }
      // The 1/8" grid the program draws and prints on (its ltPartDims / dimQ,
      // owner 10/6/26): 6.67 ft is 80", 4.16667 ft is 50", a 3.02 ft frame-out 36¼".
      w = dimQ(w);
      h = dimQ(h);
      sill = dimQ(sill);
      // Wall the opening sits on determines the run length it's positioned along
      // (the partition runs across the lean-to like an end wall: its width —
      // the program's ltAccWallLen).
      const wallLen = wall === 'outer' ? lengthFt : widthFt;
      const offEls = Array.from(ae.querySelectorAll('.lt-acc-off')) as HTMLInputElement[];
      // Storage partition: the program's own layout (its gable-end fit rules
      // check exactly these spots). Outer / end walls keep the mapping below.
      let partXs: number[] | null = null;
      if (wall === 'partition' && typeof (win as BuilderWindow).ltPartLayout === 'function') {
        try {
          const xs = (win as BuilderWindow).ltPartLayout!(ae, w, qty);
          if (Array.isArray(xs) && xs.length === qty && xs.every((x) => Number.isFinite(x))) partXs = xs;
        } catch {
          partXs = null;
        }
      }
      // Outer / end walls: the program's own spots (ltAccXs — its no-overlap
      // model: the layout it prices side frames from, re-spaced off any clash).
      // Older programs without it keep the mapping below.
      let progXs: number[] | null = null;
      if (wall !== 'partition' && typeof (win as BuilderWindow).ltAccXs === 'function') {
        try {
          const xs = (win as BuilderWindow).ltAccXs!(ae);
          if (Array.isArray(xs) && xs.length === qty && xs.every((x) => Number.isFinite(x))) progXs = xs;
        } catch {
          progXs = null;
        }
      }
      for (let i = 0; i < qty; i++) {
        let center: number;
        if (partXs) center = partXs[i] + w / 2;
        else if (progXs) center = progXs[i] + w / 2;
        else if (pos === 'offset' && offEls[i]) center = (parseFloat(offEls[i].value) || 0) + w / 2;
        else if (pos === 'center' && qty === 1) center = wallLen / 2;
        else if (pos === 'left') center = w / 2 + 1 + i * (w + 1.5);
        else if (pos === 'right') center = wallLen - (w / 2 + 1) - i * (w + 1.5);
        else center = (wallLen * (i + 1)) / (qty + 1); // auto / centered-multi: even spacing
        center = Math.max(w / 2 + 0.2, Math.min(wallLen - w / 2 - 0.2, center)); // keep on the wall
        const id = `lt${ltIndex}:acc${accIndex}:item${i}`; // deterministic + stable across polls
        ltOpenMap[id] = { entry: ae, itemIndex: i, width: w };
        ltOpenings.push({ id, type: oType, wall, widthFt: w, heightFt: h, sillFt: sill, offsetFt: center, color: accColor, doorStyle, impact });
      }
    });

    out.push({
      type,
      attachedSide: type === 'attached' ? attachedSide : undefined,
      widthFt,
      lengthFt,
      // Gable lean-to "Starts At": from your-left corner facing that gable (front:
      // the left eave corner, mirrored onto the engine's −X start; back: the
      // right eave corner = −X). Eave lean-tos run from the front, unchanged.
      offsetFt:
        type !== 'attached'
          ? undefined
          : attachedSide === 'Front Gable' || attachedSide === 'Back Gable'
            ? gableLeanToOffset3D(attachedSide, offsetFt, lengthFt, useBuildingStore.getState().width)
            : offsetFt,
      lowLegHeightFt: lowHeightFt,
      tallLegHeightFt: type === 'attached' ? tallHeightFt : undefined,
      roofPitch: roofPitchStr,
      enclosure,
      customWalls,
      openings: ltOpenings,
      // Only a lean-to with a priced storage section gets the key (no-storage
      // signature + store entry unchanged).
      ...(storage ? { storage } : {}),
      // Same for a wrap-around corner: no key = drawn exactly as before.
      ...(wrapCorners.length ? { wrapCorners } : {}),
    });
  });

  (win as BuilderWindow).__ssLeanToOpenMap = ltOpenMap;
  return out;
}

/** Read the program's current building config and push it into the 3D store. */
function syncFromBuilder(win: BuilderWindow) {
  const G = win.G;
  if (typeof G !== 'function') return;
  const num = (id: string, d = 0) => {
    const el = G(id);
    const v = el ? parseFloat(el.value) : NaN;
    return Number.isFinite(v) ? v : d;
  };
  const val = (id: string) => {
    const el = G(id);
    return el ? String(el.value || '') : '';
  };

  const st = useBuildingStore.getState();
  const w = num('bw');
  const l = num('bl');
  const h = num('bh', 6);
  const bt = val('btype');
  const rs = val('rs');
  const ws = val('ws');

  if (w && w !== st.width) st.setWidth(w);
  if (l && l !== st.length) st.setLength(l);
  if (h && h !== st.legHeight) st.setLegHeight(h);
  // Main roof pitch: mirror the pitch the program DISPLAYS (standard 3:12,
  // 2:12 on buildings over 31' wide, or an upgrade like 4:12). The 3D model
  // used to sit at its 3:12 default no matter what the quote said.
  const pitchEl = G('pitch') as HTMLElement | null;
  const pRise = pitchEl ? parseFloat(String(pitchEl.textContent || '').split(':')[0]) : NaN;
  if (Number.isFinite(pRise) && pRise > 0 && pRise !== st.roofPitch) st.setRoofPitch(pRise);

  // Truss spacing: mirror the program EXACTLY by calling its own getTrussInfo()
  // (e.g. 24-wide standard = 5' OC, 4' OC upgrade, wide-span = 4'). Without this
  // the 3D recomputed its own spacing from wind load and could show 4' OC where
  // the quote — and its collision warnings — use 5', so doors looked clear in 3D
  // but the panel flagged a truss hit. 0 → let the load engine decide (standalone).
  // Only override when the program returns a real value (it returns null mid-edit
  // when bw/bl read empty) so we never flicker back to the load-engine spacing.
  const ti = typeof win.getTrussInfo === 'function' ? win.getTrussInfo() : null;
  if (ti && ti.spacing > 0 && ti.spacing !== (st.trussSpacingFt ?? 0)) st.setTrussSpacing(ti.spacing);

  const mapped = TYPE_MAP[bt];
  if (mapped && mapped !== st.buildingType) st.setBuildingType(mapped);

  // Free-standing single-slope: bh is the TALL side; low = tall − round(W×pitch/12).
  // The program's tall side is the internal LEFT (−X) eave in the 3D.
  const isFs = bt === 'fslean';
  const fsPitch = isFs ? (val('fs-pitch') === '3' ? 3 : 2) : 0;
  const fsDrop = isFs && w ? Math.min(Math.max(0, Math.round((w * fsPitch) / 12)), Math.max(0, h - 1)) : 0;
  if (fsDrop !== (st.monoDropFt ?? 0)) st.setMonoDrop(fsDrop);

  const panel = ws === 'Vertical' ? 'Vertical' : 'Horizontal';
  if (ws && panel !== st.panelOrientation) st.setPanelOrientation(panel);

  const roof = rs === 'Vertical' ? 'Vertical' : 'Horizontal';
  if (rs && roof !== st.roofOrientation) st.setRoofOrientation(roof);
  // VIEW-ONLY roof style for the Spacing overlay's CCI center-clearance chart.
  const roofStyle = rs === 'Regular' ? 'Regular' : rs === 'Vertical' ? 'Vertical' : 'Boxed Eave';
  if (rs && roofStyle !== st.roofStyle) st.setRoofStyle(roofStyle);

  // Roof overhang: 6" standard, upgradeable to 12" via the program's "1' Overhang"
  // option (overhang-sel: none/eaves/gables/both). Any non-none selection → 12".
  const ohSel = val('overhang-sel');
  const ohFt = ohSel && ohSel !== 'none' ? 1 : 0.5;
  if (ohFt !== st.roofOverhangFt) st.setRoofOverhang(ohFt);

  // Manufacturer (VIEW-ONLY): framing looks differ by manufacturer (wide-span
  // legs). Read from the program; the 3D never prices anything with it.
  const mfr = (win as unknown as { ACTIVE_MFR?: string }).ACTIVE_MFR === 'CCI' ? 'CCI' : 'CA';
  if (mfr !== st.manufacturer) st.setManufacturer(mfr);

  // Foundation Type (VIEW-ONLY): the 3D DRAWS the slab / footings / anchors the
  // quote's foundation calls for (CCI FL foundation & anchoring details) and
  // never prices anything with it. '' (— select —) = concrete, the default.
  const fv = val('foundation');
  const foundation: FoundationType =
    fv === 'footers' || fv === 'gravel' || fv === 'asphalt' || fv === 'ground' ? fv : 'concrete';
  if (foundation !== (st.foundation ?? 'concrete')) st.setFoundation(foundation);

  if (bt === 'gch') {
    const enc = num('gch-enc');
    if (enc && enc !== st.enclosedLengthFt) st.setEnclosedLength(enc);
  }

  // Interior storage room (End / Left / Right Storage) from the program's own
  // aewSpec() — VIEW-ONLY. Not on a GCH: its divider is the gch-enc split above.
  const stor = bt === 'gch' ? NO_STORAGE : readMainStorage(win);
  if (stor.mode !== st.walls.storage.mode || stor.lengthFt !== st.walls.storage.lengthFt) st.setStorage(stor.mode, stor.lengthFt);

  // Gable-only sheeting on the OPEN end (carport / GCH open bay): the 3D needs
  // openEndGableSheeting=true to draw the sheeted gable triangle over an open end.
  const fg = val('wfg');
  const bg = val('wbg');
  const gableOnly =
    bt === 'gch'
      ? fg === 'Gable Only' // GCH open bay is the front
      : bt === 'carport'
        ? fg === 'Gable Only' || bg === 'Gable Only'
        : false;
  if (gableOnly !== st.openEndGableSheeting) st.setOpenEndGableSheeting(gableOnly);

  // Eave-side closures (carport + GCH) — Left and Right are INDEPENDENT. Each
  // dropdown value maps to a closed-band height (ft) measured from the eave DOWN
  // (must mirror sideClosureFeet() in quote-builder.html):
  //   open=0 · 1/1.5/2/2.5/3/3.5 panel = N×3(+1.5) ft · q1/q2/q3 = 25/50/75% of H
  //   closed = full wall. All clamped to wall height so a tall panel never
  //   overshoots the eave.
  const closureFeet = (v: string): number => {
    if (!v || v === 'open') return 0;
    if (v === 'closed') return h;
    if (v === 'q1') return h * 0.25;
    if (v === 'q2') return h * 0.5;
    if (v === 'q3') return h * 0.75;
    const m = /^(\d)(_5)?panel$/.exec(v);
    if (m) return Math.min(parseInt(m[1], 10) * 3 + (m[2] ? 1.5 : 0), h);
    return 0;
  };
  // NOTE the swap: the program's Left/Right (viewed from the FRONT) render on
  // the opposite internal X-side — program "Right" is the internal 'left'
  // (-X) wall and vice versa, exactly like SIDE_MAP for openings and the
  // wle/wre wall overrides below. This feed previously mapped straight
  // through, so carport/GCH side panels drew on the mirrored side (user
  // report 2026-08-25).
  let leftFt = 0;
  let rightFt = 0;
  if (bt === 'gch') {
    leftFt = closureFeet(val('gch-right'));
    rightFt = closureFeet(val('gch-left'));
  } else if (bt === 'carport') {
    leftFt = closureFeet(val('sp-right'));
    rightFt = closureFeet(val('sp-left'));
  }
  if (leftFt !== st.eavePanelFt.left || rightFt !== st.eavePanelFt.right) {
    st.setEavePanels({ left: leftFt, right: rightFt });
  }

  // Per-wall sheeting overrides (section 4 Wall Options) → 3D enclosure.
  // Ends: Open / Closed / Gable Only / Half Closed (6' band below the eave).
  // Eave sides (garage only): Open fully removes that side's sheeting. NOTE
  // the swap: program "Right Eave Side" is the internal 'left' (-X) wall and
  // vice versa — same convention as component placement (SIDE_MAP).
  const endMap = (v: string): EndSheeting | undefined =>
    v === 'Open' ? 'open' : v === 'Closed' ? 'closed' : v === 'Gable Only' ? 'gableOnly' : v === 'Half End' ? 'halfEnd'
      : v === 'Half Closed' || v === '1/4 Closed' || v === '1/2 Closed' || v === '3/4 Closed' || v === 'Extended Gable' ? 'halfClosed' : undefined;
  // 1/4 / 3/4 Closed ends (11-20a): the halfClosed band at that fraction of the wall height; Half Closed keeps its 6'.
  // 11-20b: 1/2 Closed = half the wall; Extended Gable = ONE 3' panel below the gable (CCI Dealer Handbook p14: "one panel down on
  // each side and ... the gable to meet those side panels").
  const endBand = (v: string): number | undefined =>
    v === '1/4 Closed' ? h * 0.25 : v === '1/2 Closed' ? h * 0.5 : v === '3/4 Closed' ? h * 0.75 : v === 'Extended Gable' ? Math.min(3, h) : undefined;
  const isGarage = bt === 'standard' || bt === 'widespan';
  // Partial eave-side closure ("1panel"/"q2"/…) → band ft via the same rule as
  // the GCH/carport sides; 'Closed'/'Open' are NOT bands.
  const sideBand = (v: string): number | undefined => {
    if (v === 'Closed' || v === 'Open' || !v) return undefined;
    const ft = closureFeet(v);
    return ft > 0 ? ft : undefined;
  };
  // Free-standing single-slope walls come from the fs-section selects, not the
  // standard Wall Options rows (the program parks those Open for fslean).
  // Tall side (fs-wt) = internal LEFT (−X); low side (fs-wl2) = internal RIGHT.
  const fsEnd = (v: string): EndSheeting => {
    if (v === 'open') return 'open';
    if (v === 'gable' || v === 'extgable') return 'gableOnly';
    if (v === 'quarter' || v === 'half') return 'halfClosed';
    return 'closed'; // threequarter / closed
  };
  const fsSideBand = (v: string, wallH: number): { open: boolean; band?: number } => {
    if (v === 'open') return { open: true };
    if (v === 'quarter') return { open: false, band: wallH * 0.25 };
    if (v === 'half') return { open: false, band: wallH * 0.5 };
    if (v === 'threequarter') return { open: false, band: wallH * 0.75 };
    return { open: false }; // closed = full sheeting
  };
  const ov: WallOverrides = (() => {
    if (isFs) {
      const mode = val('fs-walls-mode') || 'open';
      const pick = (id: string) => (mode === 'enclosed' ? 'closed' : mode === 'open' ? 'open' : val(id) || 'closed');
      const tall = fsSideBand(pick('fs-wt'), h);
      const low = fsSideBand(pick('fs-wl2'), Math.max(1, h - fsDrop));
      return {
        front: fsEnd(pick('fs-wf')),
        back: fsEnd(pick('fs-wb')),
        leftOpen: tall.open,
        rightOpen: low.open,
        leftBandFt: tall.band,
        rightBandFt: low.band,
      };
    }
    // A GCH's ends follow the same rows (owner 10/19/26): its enclosed bay's end
    // can be open / gable-only / half-closed and its open bay's end closed; the
    // program prices each end by that choice already, the drawing used to ignore
    // the back one.
    const endsFromRows = bt === 'carport' || bt === 'gch';
    return {
      front: isGarage ? (endMap(fg) ?? 'closed') : endsFromRows ? endMap(fg) : undefined,
      back: isGarage ? (endMap(bg) ?? 'closed') : endsFromRows ? endMap(bg) : undefined,
      leftOpen: isGarage && val('wre') === 'Open',
      rightOpen: isGarage && val('wle') === 'Open',
      leftBandFt: isGarage ? sideBand(val('wre')) : undefined,
      rightBandFt: isGarage ? sideBand(val('wle')) : undefined,
      frontBandFt: isGarage || endsFromRows ? endBand(fg) : undefined,
      backBandFt: isGarage || endsFromRows ? endBand(bg) : undefined,
    };
  })();
  const curOv = st.wallOverrides;
  if (
    curOv.front !== ov.front ||
    curOv.back !== ov.back ||
    curOv.leftOpen !== ov.leftOpen ||
    curOv.rightOpen !== ov.rightOpen ||
    curOv.leftBandFt !== ov.leftBandFt ||
    curOv.rightBandFt !== ov.rightBandFt ||
    curOv.frontBandFt !== ov.frontBandFt ||
    curOv.backBandFt !== ov.backBandFt
  ) {
    st.setWallOverrides(ov);
  }

  // Wainscot (base accent band) on/off from the program's #wain select.
  const wainOn = val('wain') === 'yes';
  if (wainOn !== st.wainscot.enabled) st.setWainscotEnabled(wainOn);

  // ── Colors (roof / wall / trim / wainscot) → 3D ──
  // Program selects: cr=roof, cw=wall, ct=trim, cwn=wainscot. Each option's
  // .value is the on-screen hex and its text is "Name (CODE)". A data-code
  // attribute wins outright (CCI print-panel wainscot options carry
  // data-code="PRINT-<KEY>" → the 3D draws the printed texture); else prefer
  // the text CODE (so Galvalume reads metallic); fall back to the raw hex.
  // 'TBD' = leave as-is.
  const colorOf = (id: string): string | null => {
    const el = G(id) as HTMLSelectElement | null;
    if (!el) return null;
    const v = String(el.value || '');
    if (!v || v === 'TBD') return null;
    const opt = el.options ? el.options[el.selectedIndex] : null;
    const ds = opt ? (opt as HTMLOptionElement).getAttribute('data-code') : null;
    if (ds) return ds;
    const m = opt && opt.textContent ? opt.textContent.match(/\(([^)]+)\)\s*$/) : null;
    return m ? m[1] : v;
  };
  const COLOR_FIELDS = [
    ['roof', 'cr'],
    ['walls', 'cw'],
    ['trim', 'ct'],
    ['wainscot', 'cwn'],
  ] as const;
  for (const [target, id] of COLOR_FIELDS) {
    const c = colorOf(id);
    if (c && c !== st.colors[target]) st.setColor(target, c);
  }

  // ── Doors / windows → 3D openings ──
  // Source the wall sizes from the store (authoritative + snapped) rather than
  // the program's bw/bl, which can read empty mid-update. Only rebuild when the
  // set actually changes (cheap signature compare) so the poll/rc hook don't thrash.
  const live = useBuildingStore.getState();
  const desired = readOpenings(win as Parameters<typeof readOpenings>[0], live.width, live.length);
  const sig = JSON.stringify(desired);
  if (sig !== win.__ssOpenSig) {
    win.__ssOpenSig = sig;
    const cur = useBuildingStore.getState();
    cur.openings.slice().forEach((o) => cur.removeOpening(o.id));
    const map: NonNullable<BuilderWindow['__ssOpenMap']> = {};
    for (const d of desired) {
      const id = cur.addOpening(d.type, d.side);
      cur.updateOpening(id, { offset: d.offset, width: d.width, height: d.height, sillHeight: d.sillHeight, color: d.color, doorStyle: d.doorStyle, cut45: d.cut45, impact: d.impact });
      map[id] = { entry: d.entry, itemIndex: d.itemIndex, side: d.side, width: d.width, loc: d.loc, face: d.face };
    }
    win.__ssOpenMap = map;
  }

  // ── Lean-tos → 3D model ──
  // Read lean-to entries from the pricing program and sync to the store.
  const desiredLeanTos = readLeanTos(win);
  const leanToSig = JSON.stringify(desiredLeanTos);
  if (leanToSig !== win.__ssLeanToSig) {
    win.__ssLeanToSig = leanToSig;
    const cur = useBuildingStore.getState();
    // Remove all existing lean-tos
    cur.leanTos.slice().forEach((lt) => cur.removeLeanTo(lt.id));
    // Add lean-tos from the program
    for (const lt of desiredLeanTos) {
      const id = cur.addLeanTo();
      cur.updateLeanTo(id, {
        type: lt.type,
        attachedSide: lt.attachedSide,
        widthFt: lt.widthFt,
        lengthFt: lt.lengthFt,
        offsetFt: lt.offsetFt,
        lowLegHeightFt: lt.lowLegHeightFt,
        tallLegHeightFt: lt.tallLegHeightFt,
        roofPitch: lt.roofPitch,
        enclosure: lt.enclosure,
        customWalls: lt.customWalls as any, // per-wall settings (front/back/side)
        openings: lt.openings as any, // lean-to doors/windows/roll-ups
        ...(lt.storage ? { storage: lt.storage } : {}), // VIEW-ONLY storage section
        ...(lt.wrapCorners ? { wrapCorners: lt.wrapCorners } : {}), // VIEW-ONLY wrap-around corners
      });
    }
  }
}

export default function BuildHost() {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const width = useBuildingStore((s) => s.width);
  const length = useBuildingStore((s) => s.length);
  const legHeight = useBuildingStore((s) => s.legHeight);
  const buildingType = useBuildingStore((s) => s.buildingType);
  const monoDropFt = useBuildingStore((s) => s.monoDropFt ?? 0);

  useEffect(() => {
    // Start a fresh quote with a BARE building — strip the demo openings.
    const store = useBuildingStore.getState();
    store.openings.slice().forEach((o) => store.removeOpening(o.id));

    const iframe = iframeRef.current;
    if (!iframe) return;
    let poll: number | undefined;
    let unsubDrag: (() => void) | undefined;

    function onLoad() {
      const win = iframe!.contentWindow as BuilderWindow | null;
      if (!win) return;
      const sync = () => {
        try {
          ensurePartitionOption(win);
          syncFromBuilder(win);
        } catch {
          /* ignore transient reads while the program is still booting */
        }
        useProgramBridge.getState().bump(); // the view box re-reads the program (its wall tools / colours / client info)
      };
      if (typeof win.rc === 'function' && !win.__ssWrapped) {
        const orig = win.rc;
        win.rc = function wrappedRc(...args: unknown[]) {
          const r = orig.apply(this, args);
          sync();
          return r;
        };
        win.__ssWrapped = true;
      }
      sync();
      poll = window.setInterval(sync, 800);
      // The view box works the program through its own controls (programBridge).
      useProgramBridge.getState().setWin(win as unknown as Window);
      // The program's TOTAL button opens the quote summary as a window you can move anywhere on this page (SummaryWindow).
      hookProgramTotal(win as unknown as Window);
      (window as unknown as Record<string, unknown>).__ssStore = useBuildingStore;
      (window as unknown as Record<string, unknown>).__ssEditor = useEditorStore;
      (window as unknown as Record<string, unknown>).__ssSync = sync;
      // Frame facts for the program's Dimensioned Layout & Spacing page (owner
      // 10/30/26): the main bents' knee brace exactly as the 3D draws it (the
      // knee-brace chip's figures), the leg / peak heights and the single-slope
      // drop. Synced first, so a print reads the quote as it stands.
      (window as unknown as Record<string, unknown>).__ssFrameInfo = () => {
        sync();
        const s = deriveStructure(resolveBuilding(selectConfig(useBuildingStore.getState())));
        return { legFt: s.legHeight, peakFt: s.peakHeight, monoDropFt: s.monoDropFt, kneeBrace: s.kneeBrace ?? null };
      };

      // Auto-rotate the 3D to whatever wall you're working on: any time you focus
      // or change a field inside a door/window row, snap the camera to that wall.
      if (!win.__ssViewHooked) {
        win.__ssViewHooked = true;
        const snapToEntryWall = (target: EventTarget | null) => {
          const el = target as Element | null;
          if (!el || typeof el.closest !== 'function') return;
          // Never move the camera while you're focusing/typing a text or number
          // field (e.g. the position/offset input) — it's disruptive and can pull
          // focus off the field. Only snap when the location DROPDOWN changes.
          if ((el as HTMLElement).tagName === 'INPUT' || (el as HTMLElement).tagName === 'TEXTAREA') return;
          const entry = el.closest('.re, .we, .ne');
          if (!entry) return;
          const loc = entry.querySelector('.rloc, .wloc, .nloc') as HTMLInputElement | null;
          const wall = loc ? SIDE_MAP[loc.value] : undefined;
          if (wall && wall !== 'partition') {
            useEditorStore.getState().goToView(wall);
          }
        };
        win.document.addEventListener('focusin', (e) => snapToEntryWall(e.target));
        win.document.addEventListener('change', (e) => snapToEntryWall(e.target));
      }

      // Two-way: when a 3D drag ends, write the new position back into the program.
      if (!unsubDrag) {
        unsubDrag = useEditorStore.subscribe((s, prev) => {
          // Only after a REAL drag (moved >= 5px). A plain click used to write the
          // 3D position back too, which could flip a lean-to side-frame charge.
          if (prev.dragging && !s.dragging && prev.dragMoved) {
            // Whichever id matches its map writes back; the other no-ops.
            writeBackDrag(win, prev.selectedOpeningId ?? s.selectedOpeningId);
            writeBackLeanToOpening(win, prev.selectedLeanToOpeningId ?? s.selectedLeanToOpeningId);
          }
        });
      }
    }

    iframe.addEventListener('load', onLoad);
    return () => {
      iframe.removeEventListener('load', onLoad);
      if (poll) clearInterval(poll);
      if (unsubDrag) unsubDrag();
      useProgramBridge.getState().setWin(null);
    };
  }, []);

  const fmt = (n: number) => (Number.isFinite(n) ? `${n}′` : '—');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '100vw', background: '#08121d', overflow: 'hidden', fontFamily: 'Inter, system-ui, sans-serif' }}>
      {/* ── Unified top bar ── */}
      <header
        style={{
          height: 52,
          flex: '0 0 52px',
          display: 'flex',
          alignItems: 'center',
          gap: 18,
          padding: '0 18px',
          background: 'rgba(8,18,29,.97)',
          borderBottom: '1px solid #1e2d42',
        }}
      >
        <div style={{ fontFamily: 'Orbitron, sans-serif', fontWeight: 800, fontSize: 16, letterSpacing: '.04em', textTransform: 'uppercase', color: '#e2e8f0' }}>
          Storm<span style={{ color: '#22d3c8' }}>Safe</span> Steel
        </div>
        <div style={{ width: 1, height: 22, background: '#1e2d42' }} />
        <div style={{ fontSize: 11, letterSpacing: '.14em', textTransform: 'uppercase', color: '#1ab5ab' }}>Quote + Live 3D</div>
        <div style={{ flex: 1 }} />
        <div style={{ fontSize: 12.5, color: '#94a3b8', fontVariantNumeric: 'tabular-nums' }}>
          <span style={{ color: '#e2e8f0', fontWeight: 600 }}>
            {fmt(width)} × {fmt(length)} × {monoDropFt > 0 ? `${fmt(legHeight)}/${fmt(legHeight - monoDropFt)}` : fmt(legHeight)}
          </span>
          <span style={{ margin: '0 8px', color: '#1e2d42' }}>|</span>
          {monoDropFt > 0 ? 'Free-Standing Lean-To (Single Slope)' : TYPE_LABEL[buildingType]}
        </div>
      </header>

      {/* ── Two panes ── */}
      {/* Pricing form pinned at ~560px (owner 10/19/26: "a tiny bit wider ... less condensed"; was 500); the 3D
          pane takes every remaining pixel so long buildings fit in the eave views without zooming out. */}
      <div style={{ flex: 1, display: 'grid', gridTemplateColumns: 'minmax(470px, 560px) 1fr', minHeight: 0 }}>
        {/* Left: the program (untouched) */}
        <div style={{ position: 'relative', minWidth: 0, background: '#fff' }}>
          {/* RELATIVE path (no leading slash) so it resolves next to build.html
              in BOTH the dev server (/quote-builder.html) and the packaged
              desktop app (file://…/dist/quote-builder.html). A leading-slash
              path would resolve to the filesystem root under file:// and 404. */}
          <iframe ref={iframeRef} src={QB_SRC} title="StormSafe Pricing" style={{ border: 'none', width: '100%', height: '100%', display: 'block' }} />
        </div>

        {/* Right: the 3D preview */}
        <div style={{ position: 'relative', minWidth: 0, borderLeft: '1px solid #22d3c8' }}>
          <Viewport />
        </div>
      </div>

      {/* The quote summary, movable over the whole page (owner 11/3/26) */}
      <SummaryWindow />
    </div>
  );
}
