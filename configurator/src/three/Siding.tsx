import { useLayoutEffect, useMemo } from 'react';
import * as THREE from 'three';
import { ROOF_LIFT, SHEET_OUTSET, endBandFor, halfEndOpening, type StructureModel } from '@/engine/geometry';
import type { BuildingColors, Opening, PanelOrientation, Wainscot, WallSide } from '@/types/building';
import { BARE_GALVALUME_HEX, swatchHex, isMetallic, printPanelKey } from '@/config/colors';
import { createCorrugatedTexture, type RibDirection } from './textures';
import { useThree } from '@react-three/fiber';
import { PANEL_BACK_HEX, PANEL_BACK_USERDATA, clipRoofUnder, oneSided, sheetSides, type Dir3, type PlanRect } from './panelBack';

interface SidingProps {
  structure: StructureModel;
  openings: Opening[];
  wallOrientation: PanelOrientation;
  roofOrientation: PanelOrientation;
  colors: BuildingColors;
  wainscot: Wainscot;
}

/** A solid rectangle (center + size) in a wall's local 2D coords. */
export interface LocalRect {
  u: number;
  v: number;
  w: number;
  h: number;
}

/**
 * Partition a rectangular wall (centered, `width`×`height`) into the solid
 * strips left AFTER cutting out the hole rects. Column sweep: split the wall at
 * every hole edge, then within each column subtract the vertical ranges of the
 * holes covering it. Handles STACKED / overlapping openings (e.g. a window
 * frame-out directly above a doorway frame-out) — the old sweep assumed holes
 * never overlapped along the wall axis and left a strip of paneling across the
 * upper opening. Non-overlapping layouts produce the same strips as before.
 */
export function stripsAround(width: number, height: number, holes: LocalRect[]): LocalRect[] {
  const umin = -width / 2;
  const umax = width / 2;
  const vmin = -height / 2;
  const vmax = height / 2;
  const hs = holes
    .map((h) => ({
      uMin: Math.max(umin, h.u - h.w / 2),
      uMax: Math.min(umax, h.u + h.w / 2),
      vMin: Math.max(vmin, h.v - h.h / 2),
      vMax: Math.min(vmax, h.v + h.h / 2),
    }))
    .filter((h) => h.uMax > umin + 0.01 && h.uMin < umax - 0.01);

  const out: LocalRect[] = [];
  const add = (u0: number, u1: number, v0: number, v1: number) => {
    if (u1 - u0 > 0.02 && v1 - v0 > 0.02) out.push({ u: (u0 + u1) / 2, v: (v0 + v1) / 2, w: u1 - u0, h: v1 - v0 });
  };

  const cuts = Array.from(new Set([umin, umax, ...hs.flatMap((h) => [h.uMin, h.uMax])])).sort((a, b) => a - b);
  for (let i = 0; i < cuts.length - 1; i++) {
    const u0 = cuts[i];
    const u1 = cuts[i + 1];
    if (u1 - u0 <= 0.02) continue;
    const mid = (u0 + u1) / 2;
    const cover = hs.filter((h) => h.uMin <= mid && h.uMax >= mid).sort((a, b) => a.vMin - b.vMin);
    let v = vmin;
    for (const h of cover) {
      if (h.vMin > v) add(u0, u1, v, h.vMin);
      v = Math.max(v, h.vMax);
    }
    if (v < vmax) add(u0, u1, v, vmax);
  }
  return out;
}

/**
 * Vertical extent of an eave-down closure band of height `bh` on a wall of
 * height `H`. Sheeting ALWAYS starts at the eave and works downward, so the band
 * fills [H-h, H] and the lower wall stays open. `bh` is clamped to [0, H] so a
 * panel option taller than the wall never overshoots the eave.
 */
export function eaveDownBand(H: number, bh: number): { bottom: number; top: number; centerY: number; height: number } {
  const h = Math.max(0, Math.min(bh, H));
  return { bottom: H - h, top: H, centerY: H - h / 2, height: h };
}

/**
 * A main-building storage partition's wainscot band (classic Look), in world
 * coordinates. `u` runs along the wall: world X on an End Storage cross wall,
 * world Z on a Left / Right lengthwise wall.
 */
export interface PartitionWainscot {
  /** 'cross' = End Storage (an XY plane at z = `at`); 'side' = Left / Right lengthwise (a ZY plane at x = `at`). */
  plane: 'cross' | 'side';
  /**
   * The band's plane: SHEET_OUTSET + 0.02 off the framing line on the
   * partition's MAIN-ROOM face — proud of its sheet, exactly as the outside
   * walls' band sits off theirs. The cap bar is centred on it (WainscotCap o2).
   */
  at: number;
  /** Band height (ft): the outside walls' clamp, min(height, H − 0.5). */
  wH: number;
  /** Solid band strips, cut around the openings that reach down into the band (sill below wH), like the outside walls. */
  strips: { u0: number; u1: number; y0: number; y1: number }[];
  /** Cap (wainscot divider trim) runs along u at y = wH, broken where an opening crosses the line (WainscotCap ±0.08 rule). */
  cap: { u0: number; u1: number }[];
}

/**
 * One end piece of a storage partition's sheet (classic Look): from the
 * partition's framing line out to the inside face of the outside wall it
 * meets. `u` runs along the partition like PartitionWainscot's (world X on an
 * End Storage cross wall, world Z on a Left / Right lengthwise wall); `at` is
 * the partition SHEET's plane (z resp. x).
 */
export interface PartitionEdge {
  plane: 'cross' | 'side';
  at: number;
  u0: number;
  u1: number;
  y0: number;
  y1: number;
}

/** [lo, hi] pieces minus [a, b] (vertical extents). */
function cutSpans(spans: [number, number][], a: number, b: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [s, e] of spans) {
    if (b <= s || a >= e) {
      out.push([s, e]);
      continue;
    }
    if (a > s) out.push([s, a]);
    if (b < e) out.push([b, e]);
  }
  return out;
}

/**
 * Classic twin of the enhanced storagePartitionEdges (owner 10/24/26: "the
 * partition wall doesn't look connected to the eave side walls"). A storage
 * partition is sheeted framing line to framing line (End Storage: -W/2..W/2,
 * Left / Right lengthwise: -L/2..L/2), but the outside wall it butts against
 * is sheeted SHEET_OUTSET further out and an interior wall gets no corner
 * flashing, so a SHEET_OUTSET slit stood open at each end (the frame and the
 * storage room behind it showed through). Each end piece closes it wherever,
 * and as high as, that outside wall is sheeted on the partition's sheet line:
 *  - End Storage: the eave side (closed = slab to eave; partial = its
 *    eave-hung band; open = none; an open-bay band on a carport), minus any
 *    eave opening that crosses the partition (past its sheet AND framing
 *    lines — one whose jamb is the partition's bent leaves the piece whole);
 *  - Left / Right: the end wall (closed = slab to the roofline at the sheet;
 *    gable-only = the gable; half-closed = the 6' band + gable; open = none),
 *    minus any end-wall opening that crosses the partition the same way.
 * [] = no storage partition (the GCH divider keeps its corner flashing).
 */
export function storagePartitionEdges(structure: StructureModel, openings: Opening[]): PartitionEdge[] {
  const { width: W, length: L, legHeight: H, peakHeight, rise, enclosure: enc } = structure;
  const halfW = W / 2;
  const halfL = L / 2;
  const SO = SHEET_OUTSET;
  const mono = structure.monoDropFt > 0.01;
  const within = (v: number, r: { start: number; end: number }) => v >= Math.min(r.start, r.end) - 0.02 && v <= Math.max(r.start, r.end) + 0.02;
  // An opening cuts the piece only when it crosses the partition: its hole runs past the sheet line AND the
  // partition's framing line (one whose jamb is the partition's bent spans the sheet line only: the piece closes the corner there).
  const cutBy = (spans: [number, number][], ops: Opening[], center: (o: Opening) => number, at: number, framing: number) => {
    let out = spans;
    for (const o of ops) {
      const c = center(o);
      const across = (v: number) => c - o.width / 2 < v - 0.01 && c + o.width / 2 > v + 0.01;
      if (across(at) && across(framing)) out = cutSpans(out, o.sillHeight, o.sillHeight + o.height);
    }
    return out.filter(([a, b]) => b - a > 0.02);
  };
  const out: PartitionEdge[] = [];
  if (enc.partitionKind === 'storage' && enc.partitionZ !== null) {
    const at = enc.partitionZ + (enc.partitionFaces ?? -1) * SO;
    for (const sd of ['left', 'right'] as const) {
      const wallH = mono && sd === 'left' ? peakHeight : H;
      const spans: [number, number][] = [];
      if (enc.sideZ && !enc.sideOpen[sd] && within(at, enc.sideZ)) {
        const band = enc.sideBandFt[sd];
        spans.push([band > 0 ? wallH - Math.min(band, wallH) : 0, wallH]);
      }
      if (structure.openBayZ && within(at, structure.openBayZ)) {
        const bh = Math.min(structure.eavePanelFt[sd], H);
        if (bh > 0) spans.push([eaveDownBand(H, bh).bottom, H]);
      }
      const [u0, u1] = sd === 'left' ? [-(halfW + SO), -halfW] : [halfW, halfW + SO];
      for (const [y0, y1] of cutBy(spans, openings.filter((o) => o.side === sd), (o) => -halfL + o.offset, at, enc.partitionZ)) out.push({ plane: 'cross', at, u0, u1, y0, y1 });
    }
    return out;
  }
  if (enc.sidePartition) {
    const at = enc.sidePartition.x + enc.sidePartition.faces * SO;
    const topY = mono ? peakHeight - rise * ((at + halfW) / W) : peakHeight - Math.abs(at) * (rise / halfW);
    for (const end of ['front', 'back'] as const) {
      const mode = end === 'front' ? enc.front : enc.back;
      const y0 = mode === 'closed' || mode === 'halfEnd' ? 0 : mode === 'gableOnly' ? H : mode === 'halfClosed' ? H - endBandFor(enc, end, H) : null;
      if (y0 === null || !(topY - y0 > 0.02)) continue;
      const center = (o: Opening) => (end === 'back' ? halfW - o.offset : -halfW + o.offset);
      const [u0, u1] = end === 'front' ? [-(halfL + SO), -halfL] : [halfL, halfL + SO];
      for (const [a, b] of cutBy([[y0, topY]], openings.filter((o) => o.side === end), center, at, enc.sidePartition.x)) out.push({ plane: 'side', at, u0, u1, y0: a, y1: b });
    }
  }
  return out;
}

/** The along-wall run a storage partition's wainscot covers: its framing lines, out to an end piece that reaches from the slab over the band. */
function wainscotRun(edges: PartitionEdge[], lo: number, hi: number, wH: number): [number, number] {
  const full = (e: PartitionEdge) => e.y0 <= 0.01 && e.y1 >= wH - 0.01;
  const l = edges.find((e) => full(e) && e.u1 <= lo + 1e-6);
  const r = edges.find((e) => full(e) && e.u0 >= hi - 1e-6);
  return [l ? l.u0 : lo, r ? r.u1 : hi];
}

/** [lo, hi] minus the cut ranges; pieces of 0.05 ft or less are dropped (WainscotCap's bar split). */
function splitRun(lo: number, hi: number, cuts: { a: number; b: number }[]): { u0: number; u1: number }[] {
  let segs = [{ a: Math.min(lo, hi), b: Math.max(lo, hi) }];
  for (const c of cuts) {
    const next: typeof segs = [];
    for (const s of segs) {
      if (c.b <= s.a || c.a >= s.b) {
        next.push(s);
        continue;
      }
      if (c.a > s.a) next.push({ a: s.a, b: c.a });
      if (c.b < s.b) next.push({ a: c.b, b: s.b });
    }
    segs = next;
  }
  return segs.filter((s) => s.b - s.a > 0.05).map((s) => ({ u0: s.a, u1: s.b }));
}

/**
 * The building's wainscot on a garage / carport STORAGE partition (owner
 * 10/3/26, Sensei reference: "if I add wainscot to the building it would also
 * go on the partition wall"). The End Storage cross wall and the Left / Right
 * lengthwise wall are sheeted on their main-room face only, so that face gets
 * the same band + cap as the outside walls; an End Storage partition's
 * openings cut the band and break the cap exactly as on an outside wall (a
 * lengthwise partition has no openings). null = wainscot off, or no storage
 * partition (the GCH divider keeps its own band in Siding / WainscotCap).
 */
export function storagePartitionWainscot(structure: StructureModel, openings: Opening[], wainscot: Wainscot): PartitionWainscot | null {
  const { width: W, length: L, legHeight: H, peakHeight, rise, enclosure: enc } = structure;
  const wH = wainscot.enabled ? Math.min(wainscot.heightFt, H - 0.5) : 0;
  if (!(wH > 0)) return null;
  const halfW = W / 2;
  const halfL = L / 2;
  const o2 = SHEET_OUTSET + 0.02;
  // The band runs on over the sheet's end pieces to the outside walls (storagePartitionEdges).
  const edges = storagePartitionEdges(structure, openings);
  if (enc.partitionKind === 'storage' && enc.partitionZ !== null) {
    const f = enc.partitionFaces ?? -1;
    const ops = openings.filter((o) => o.side === 'partition');
    const [lo, hi] = wainscotRun(edges, -halfW, halfW, wH);
    const cm = (lo + hi) / 2;
    const holes: LocalRect[] = ops
      .filter((o) => o.sillHeight < wH - 0.01)
      .map((o) => ({ u: -halfW + o.offset - cm, v: o.sillHeight + o.height / 2 - wH / 2, w: o.width, h: o.height }));
    const strips = stripsAround(hi - lo, wH, holes).map((st) => ({
      u0: cm + st.u - st.w / 2,
      u1: cm + st.u + st.w / 2,
      y0: wH / 2 + st.v - st.h / 2,
      y1: wH / 2 + st.v + st.h / 2,
    }));
    const cuts = ops
      .filter((o) => o.sillHeight < wH + 0.08 && o.sillHeight + o.height > wH - 0.08)
      .map((o) => ({ a: -halfW + o.offset - o.width / 2, b: -halfW + o.offset + o.width / 2 }));
    return { plane: 'cross', at: enc.partitionZ + f * o2, wH, strips, cap: splitRun(lo, hi, cuts) };
  }
  if (enc.sidePartition) {
    const { x, faces } = enc.sidePartition;
    // Its sheet's top (the roofline at the sheet x — Siding's lengthwise panel).
    const xs = x + faces * SHEET_OUTSET;
    const topY = structure.monoDropFt > 0.01 ? peakHeight - rise * ((xs + halfW) / W) : peakHeight - Math.abs(xs) * (rise / halfW);
    if (wH >= topY - 0.02) return null;
    const [lo, hi] = wainscotRun(edges, -halfL, halfL, wH);
    return { plane: 'side', at: x + faces * o2, wH, strips: [{ u0: lo, u1: hi, y0: 0, y1: wH }], cap: [{ u0: lo, u1: hi }] };
  }
  return null;
}

/**
 * userData for the storage partition's wainscot meshes (band here, cap bar in
 * Trim): the PDF capture (CaptureHook) skips them when it frames the building.
 */
export const CAPTURE_IGNORE: Record<string, unknown> = { captureIgnore: true };

/**
 * A storage partition end piece's sheet material: pushed back by ~1 px of its
 * own depth slope (nothing face-on, decisive edge-on), like the enhanced
 * look's interior sheet — the piece touches the outside wall's sheet from
 * inside, so edge-on from outside it must never win a pixel through it.
 */
function withDepthOffset<M extends THREE.Material>(m: M): M {
  m.polygonOffset = true;
  m.polygonOffsetFactor = 1;
  m.polygonOffsetUnits = 1;
  return m;
}

const TILE = 3; // feet per texture tile (≈2 ribs/ft)
const NO_USERDATA: Record<string, unknown> = {};
/** Painted-face directions of the eave side walls (outward). */
const LEFT: Dir3 = [-1, 0, 0];
const UP: Dir3 = [0, 1, 0];
const DOWN: Dir3 = [0, -1, 0];
const RIGHT: Dir3 = [1, 0, 0];
// Vertical gap between the colored top roof skin and the galvalume underside —
// just enough that each is nearest the camera from its own side (no z-fight).
const ROOF_UNDER_GAP = 0.06;

/**
 * Sheet-metal skin. Panels sit OUTSIDE the framing (SHEET_OUTSET) so steel
 * never pokes through; rib direction is baked per orientation (walls follow
 * the chosen orientation, roof ribs always run up the slope).
 */
export function Siding({ structure, openings, wallOrientation, roofOrientation, colors, wainscot }: SidingProps) {
  const { width: W, length: L, legHeight: H, peakHeight, rise, rafterLength, enclosure } = structure;
  const halfW = W / 2;
  const halfL = L / 2;

  const wallDir: RibDirection = wallOrientation === 'Vertical' ? 'vertical' : 'horizontal';
  const roofDir: RibDirection = roofOrientation === 'Vertical' ? 'vertical' : 'horizontal';

  const tex = useMemo(
    () => ({
      roof: createCorrugatedTexture(swatchHex(colors.roof), roofDir),
      // Underside of the roof is ALWAYS unpainted, regardless of the chosen
      // top-side roof color: bare Galvalume under the overhang (the soffit, as
      // LIVE) and the light panel back over the room (underBack, panelBack.ts).
      underRoof: createCorrugatedTexture(BARE_GALVALUME_HEX, roofDir),
      underBack: createCorrugatedTexture(PANEL_BACK_HEX, roofDir),
      walls: createCorrugatedTexture(swatchHex(colors.walls), wallDir),
      wainscot: createCorrugatedTexture(swatchHex(colors.wainscot), wallDir, printPanelKey(colors.wainscot) ?? undefined),
      // The inside (unpainted) face of every wall sheet.
      back: createCorrugatedTexture(PANEL_BACK_HEX, wallDir),
    }),
    [colors.roof, colors.walls, colors.wainscot, wallDir, roofDir],
  );

  // base: which texture set; rx/ry: repeat (caller computes by geometry UVs)
  const makeMat = useMemo(
    () =>
      (
        base: { map: THREE.CanvasTexture; bump: THREE.CanvasTexture },
        rx: number,
        ry: number,
        metallic: boolean,
        bumped = true,
        ox = 0,
        oy = 0,
      ): THREE.MeshStandardMaterial => {
        const map = base.map.clone();
        map.needsUpdate = true;
        map.repeat.set(rx, ry);
        // World-anchored phase: offset ties the rib grid to world position so
        // panels cut around an opening keep their ribs lined up with the strips
        // beside them (RepeatWrapping handles the wrap).
        map.offset.set(ox, oy);
        // WALLS use bumped=false: a bumpMap reacts to light direction, and on a
        // back-facing wall panel (e.g. the right eave) the tangent handedness
        // flips, so the relief catches the overhead light slightly differently
        // → that wall reads as a different shade. Walls keep their rib LOOK from
        // the baked color map instead, so every side renders identically (this
        // matters for client PDFs). The roof keeps its bump (no opposite-face).
        // No bump map = leave the key out (three.js warns on `bumpMap: undefined`
        // and ignores it: the material is the same, default null bumpMap).
        const bump: { bumpMap?: THREE.CanvasTexture } = {};
        if (bumped) {
          const bumpMap = base.bump.clone();
          bumpMap.needsUpdate = true;
          bumpMap.repeat.set(rx, ry);
          bumpMap.offset.set(ox, oy);
          bump.bumpMap = bumpMap;
        }
        // Powder-coated steel = painted DIELECTRIC, not bare mirror metal.
        // NOTE: no roughnessMap — a mid-gray map would halve roughness → gloss.
        return new THREE.MeshStandardMaterial({
          map,
          ...bump,
          // Roof is the only bumped surface — stronger relief so the vertical
          // ribs read as pronounced ridges (like IdeaRoom), not faint lines.
          bumpScale: bumped ? 0.05 : 0,
          metalness: metallic ? 0.25 : 0.0,
          roughness: metallic ? 0.6 : 0.9,
          // ZERO env on matte walls: the HDRI is directional and would tint one
          // wall vs another. Walls must be uniform across all sides (PDFs).
          envMapIntensity: metallic ? 0.12 : 0.0,
          side: THREE.DoubleSide,
        });
      },
    [],
  );

  // Repeat = one 3' sheet module per tile, so 36" seams land correctly.
  const M = TILE; // 3 ft
  const roofMetal = isMetallic(colors.roof);
  const wallMetal = isMetallic(colors.walls);
  const wainMetal = isMetallic(colors.wainscot);

  // anchorU / anchorV = the WORLD coordinate of the panel's U=0 / V=0 edge
  // (along-wall start / bottom). The texture phase is locked to that world grid
  // so a strip above/below an opening lines its ribs up with the strips beside
  // it. Repeat is the exact size/M (no clamp) so the tiling is truly world-scale.
  const planeMat = (
    base: typeof tex.walls,
    w: number,
    h: number,
    dir: RibDirection,
    metallic: boolean,
    bumped = false,
    anchorU = 0,
    anchorV = 0,
  ) =>
    dir === 'horizontal'
      ? makeMat(base, 1, h / M, metallic, bumped, 0, anchorV / M) // horizontal ribs — phase by world Y
      : makeMat(base, w / M, 1, metallic, bumped, anchorU / M, 0); // vertical ribs — phase by world along-wall
  const shapeMat = (base: typeof tex.walls, _dir: RibDirection, metallic: boolean, bumped = false) =>
    makeMat(base, 1 / M, 1 / M, metallic, bumped); // gable UVs are in feet → one module per 3 ft
  // The unpainted back of a wall sheet (light unpainted Galvalume, matte like the painted classic sheets so it reads bright inside, ribs
  // phased like the painted face): same anchors as the strip it backs.
  const backMat = (w: number, h: number, anchorU = 0, anchorV = 0) => planeMat(tex.back, w, h, wallDir, false, false, anchorU, anchorV);
  const backShapeMat = () => shapeMat(tex.back, wallDir, false);

  // Roof underside split at the wall sheet lines (panelBack.ts roofUnderClip):
  // the soffit keeps its LIVE material, the room sees the panel back.
  const roomRect: PlanRect = { x0: -(halfW + SHEET_OUTSET), x1: halfW + SHEET_OUTSET, z0: -(halfL + SHEET_OUTSET), z1: halfL + SHEET_OUTSET };
  /**
   * One roof slope's underside skin, three ways on the LIVE panel: its upward
   * face (seen from above only through gaps, e.g. at the ridge) exactly as
   * LIVE; its downward face the LIVE Galvalume under the overhang (soffit) and
   * the light panel back over the room. Only the LIVE mesh feeds the PDF
   * capture framing; all three cast the LIVE shadow (same plane).
   */
  const RoofUnder = ({ center, vVec, w, h }: { center: [number, number, number]; vVec: [number, number, number]; w: number; h: number }) => (
    <>
      <BasisPanel center={center} uVec={[0, 0, 1]} vVec={vVec} w={w} h={h} material={planeMat(tex.underRoof, w, h, roofDir, true, true)} paint={UP} />
      <BasisPanel center={center} uVec={[0, 0, 1]} vVec={vVec} w={w} h={h} material={clipRoofUnder(planeMat(tex.underRoof, w, h, roofDir, true, true), roomRect, 'soffit')} paint={DOWN} userData={PANEL_BACK_USERDATA} />
      <BasisPanel center={center} uVec={[0, 0, 1]} vVec={vVec} w={w} h={h} material={clipRoofUnder(planeMat(tex.underBack, w, h, roofDir, false, true), roomRect, 'inside')} paint={DOWN} userData={PANEL_BACK_USERDATA} />
    </>
  );
  // Clipping planes (soffit split, wainscot cap) need the renderer's local
  // clipping, as the enhanced rig turns it on; restored on unmount.
  const gl = useThree((s) => s.gl);
  useLayoutEffect(() => {
    const prev = gl.localClippingEnabled;
    gl.localClippingEnabled = true;
    return () => {
      gl.localClippingEnabled = prev;
    };
  }, [gl]);

  // Lift the roof just enough to clear the rafters (small → eave sits right on
  // the wall top so the eave trim closes the joint with no floating gap).
  const nL = new THREE.Vector3(-rise, halfW, 0).normalize().multiplyScalar(ROOF_LIFT);
  const nR = new THREE.Vector3(rise, halfW, 0).normalize().multiplyScalar(ROOF_LIFT);
  // Roof overhang `oh` ft horizontal past the wall on every side.
  const oh = structure.roofOverhangFt;
  const slopeExt = oh * (rafterLength / Math.max(halfW, 0.001)); // eave overhang along the slope
  const roofLen = L + 2 * oh; // gable-end overhang
  const vL = new THREE.Vector3(halfW, rise, 0).normalize(); // up-slope, left
  const vR = new THREE.Vector3(-halfW, rise, 0).normalize(); // up-slope, right
  const roofH = rafterLength + slopeExt;
  const roofCL: [number, number, number] = [-halfW / 2 + nL.x - (vL.x * slopeExt) / 2, (H + peakHeight) / 2 + nL.y - (vL.y * slopeExt) / 2, 0];
  const roofCR: [number, number, number] = [halfW / 2 + nR.x - (vR.x * slopeExt) / 2, (H + peakHeight) / 2 + nR.y - (vR.y * slopeExt) / 2, 0];

  // Free-standing single-slope: ONE roof plane, tall (−X) eave → low (+X) eave.
  // legHeight is the LOW eave, peakHeight the tall one (see StructureModel).
  const mono = structure.monoDropFt > 0.01;
  const monoN = new THREE.Vector3(rise, W, 0).normalize().multiplyScalar(ROOF_LIFT); // plane normal (up)
  const monoV: [number, number, number] = [-W, rise, 0]; // up-slope direction (low → tall)
  const monoExt = oh * (rafterLength / Math.max(W, 0.001)); // per-eave overhang along the slope
  const monoH = rafterLength + 2 * monoExt;
  const monoC: [number, number, number] = [monoN.x, (H + peakHeight) / 2 + monoN.y, 0];
  /** Full sheeted height of an eave side wall (tall −X side reaches the peak). */
  const sideWallH = (sd: 'left' | 'right'): number => (mono && sd === 'left' ? peakHeight : H);

  const side = enclosure.sideZ;
  const sideSpan = side ? side.end - side.start : 0;
  const sideMidZ = side ? (side.start + side.end) / 2 : 0;
  const wH = wainscot.enabled ? Math.min(wainscot.heightFt, H - 0.5) : 0;
  const wOut = SHEET_OUTSET + 0.02;
  // Storage partition (End Storage / Left-Right) wainscot band — null when off.
  const storageBand = storagePartitionWainscot(structure, openings, wainscot);
  // ...and its sheet's end pieces out to the outside walls ([] = none).
  const partEdges = storagePartitionEdges(structure, openings);
  // Partition wainscot faces the open carport bay — offset its band toward that
  // side so it sits in front of the divider's visible (open-bay) face.
  const partWainZ =
    enclosure.partitionZ !== null
      ? enclosure.partitionZ +
        (structure.openBayZ && (structure.openBayZ.start + structure.openBayZ.end) / 2 < enclosure.partitionZ ? -wOut : wOut)
      : 0;

  // Openings projected onto a gable end wall (front/back/partition), in the
  // wall's centered local coords (u = X across the wall, v = up from mid-height).
  // Back-gable offsets mirror (measured from the wall's own left edge).
  const gableHoles = (sd: WallSide, bandH: number, onlyBelow = false): LocalRect[] =>
    openings
      .filter((o) => o.side === sd && (!onlyBelow || o.sillHeight < bandH - 0.01))
      .map((o) => ({
        u: sd === 'back' ? halfW - o.offset : -halfW + o.offset,
        v: o.sillHeight + o.height / 2 - bandH / 2,
        w: o.width,
        h: o.height,
      }));

  return (
    <group>
      {/* Roof slopes — overhang on eaves + gable ends. Each slope is a colored
          TOP panel plus a bare-galvalume UNDER panel sitting a hair below it, so
          the top reads the chosen color and the underside is always galvalume
          (the offset means whichever face you view, the right panel is nearest).*/}
      {mono ? (
        <>
          <BasisPanel center={monoC} uVec={[0, 0, 1]} vVec={monoV} w={roofLen} h={monoH} material={planeMat(tex.roof, roofLen, monoH, roofDir, roofMetal, true)} />
          {RoofUnder({ center: [monoC[0], monoC[1] - ROOF_UNDER_GAP, monoC[2]], vVec: monoV, w: roofLen, h: monoH })}
        </>
      ) : (
        <>
          <BasisPanel center={roofCL} uVec={[0, 0, 1]} vVec={[halfW, rise, 0]} w={roofLen} h={roofH} material={planeMat(tex.roof, roofLen, roofH, roofDir, roofMetal, true)} />
          <BasisPanel center={roofCR} uVec={[0, 0, 1]} vVec={[-halfW, rise, 0]} w={roofLen} h={roofH} material={planeMat(tex.roof, roofLen, roofH, roofDir, roofMetal, true)} />
          {RoofUnder({ center: [roofCL[0], roofCL[1] - ROOF_UNDER_GAP, roofCL[2]], vVec: [halfW, rise, 0], w: roofLen, h: roofH })}
          {RoofUnder({ center: [roofCR[0], roofCR[1] - ROOF_UNDER_GAP, roofCR[2]], vVec: [-halfW, rise, 0], w: roofLen, h: roofH })}
        </>
      )}

      {/* Side walls (cut around openings so frame-outs/doors are real holes) + wainscot */}
      {side &&
        ([
          { sx: -(halfW + SHEET_OUTSET), sd: 'left' as const },
          { sx: halfW + SHEET_OUTSET, sd: 'right' as const },
        ]).map(({ sx, sd }) => {
          if (enclosure.sideOpen[sd]) return null; // program "Eave Side: Open"
          // Partial closure ("1 Panel / 2 Panels / ¼ Closed…"): the band hangs
          // from the eave DOWN; the wall below stays open. Full closed = band
          // spanning the whole height. (Mono-slope tall side reaches the peak.)
          const wallH = sideWallH(sd);
          const band = enclosure.sideBandFt[sd];
          const bandH = band > 0 ? Math.min(band, wallH) : wallH;
          const yBot = wallH - bandH;
          const holes = openings
            .filter((o) => o.side === sd && (band <= 0 || o.sillHeight + o.height > yBot + 0.01))
            .map((o) => ({ u: -halfL + o.offset - sideMidZ, v: o.sillHeight + o.height / 2 - (yBot + bandH / 2), w: o.width, h: o.height }));
          return stripsAround(sideSpan, bandH, holes).map((st, i) => (
            <BasisPanel
              key={`${sd}-${i}`}
              center={[sx, yBot + bandH / 2 + st.v, sideMidZ + st.u]}
              uVec={[0, 0, 1]}
              vVec={[0, 1, 0]}
              w={st.w}
              h={st.h}
              material={planeMat(tex.walls, st.w, st.h, wallDir, wallMetal, false, sideMidZ + st.u - st.w / 2, yBot + bandH / 2 + st.v - st.h / 2)}
              paint={sd === 'left' ? LEFT : RIGHT}
              back={backMat(st.w, st.h, sideMidZ + st.u - st.w / 2, yBot + bandH / 2 + st.v - st.h / 2)}
            />
          ));
        })}
      {side &&
        wH > 0 &&
        ([
          { sx: -(halfW + wOut), sd: 'left' as const },
          { sx: halfW + wOut, sd: 'right' as const },
        ]).map(({ sx, sd }) => {
          // No wainscot on an open OR partially-closed (eave-down band) side —
          // the slab-level wall area is open framing there.
          if (enclosure.sideOpen[sd] || enclosure.sideBandFt[sd] > 0) return null;
          // Cut the wainscot band the same way as the wall sheeting — a floor
          // door / base-sitting frame-out leaves NO base band across it. Only
          // openings that actually reach DOWN into the band (sill below wH) cut
          // it; a high window above the wainscot leaves it intact.
          const holes = openings
            .filter((o) => o.side === sd && o.sillHeight < wH - 0.01)
            .map((o) => ({ u: -halfL + o.offset - sideMidZ, v: o.sillHeight + o.height / 2 - wH / 2, w: o.width, h: o.height }));
          return stripsAround(sideSpan, wH, holes).map((st, i) => (
            <BasisPanel
              key={`wain-${sd}-${i}`}
              center={[sx, wH / 2 + st.v, sideMidZ + st.u]}
              uVec={[0, 0, 1]}
              vVec={[0, 1, 0]}
              w={st.w}
              h={st.h}
              material={planeMat(tex.wainscot, st.w, st.h, wallDir, wainMetal, false, sideMidZ + st.u - st.w / 2, wH / 2 + st.v - st.h / 2)}
              paint={sd === 'left' ? LEFT : RIGHT}
            />
          ));
        })}

      {/* Open-bay partial side panels (carport / GCH open eaves): a sheeting
          band of `eavePanelFt` height from the slab on the OPEN portion — CUT
          around openings so a frame-out on the extended carport eave reads as a
          real see-through hole, not solid sheeting behind the framed opening. */}
      {structure.openBayZ &&
        (() => {
          const ob = structure.openBayZ!;
          const span = ob.end - ob.start;
          const midZ = (ob.start + ob.end) / 2;
          if (span <= 0) return null;
          return ([
            { sx: -(halfW + SHEET_OUTSET), sd: 'left' as const, bh: Math.min(structure.eavePanelFt.left, H) },
            { sx: halfW + SHEET_OUTSET, sd: 'right' as const, bh: Math.min(structure.eavePanelFt.right, H) },
          ]).map(({ sx, sd, bh }) => {
            if (bh <= 0) return null;
            // Sheeting hangs from the EAVE downward (band fills [H-bh, H]).
            // Openings only cut the band where they reach UP into it; anything in
            // the still-open lower portion is left as see-through framing.
            const band = eaveDownBand(H, bh);
            const holes = openings
              .filter((o) => o.side === sd && o.sillHeight + o.height > band.bottom + 0.01)
              .map((o) => ({ u: -halfL + o.offset - midZ, v: o.sillHeight + o.height / 2 - band.centerY, w: o.width, h: o.height }));
            return stripsAround(span, band.height, holes).map((st, i) => (
              <BasisPanel
                key={`obp-${sd}-${i}`}
                center={[sx, band.centerY + st.v, midZ + st.u]}
                uVec={[0, 0, 1]}
                vVec={[0, 1, 0]}
                w={st.w}
                h={st.h}
                material={planeMat(tex.walls, st.w, st.h, wallDir, wallMetal, false, midZ + st.u - st.w / 2, band.centerY + st.v - st.h / 2)}
                paint={sd === 'left' ? LEFT : RIGHT}
                back={backMat(st.w, st.h, midZ + st.u - st.w / 2, band.centerY + st.v - st.h / 2)}
              />
            ));
          });
        })()}

      {/* Wainscot band overlaid on the open-bay partial side panels — same band
          as the enclosed sides, but capped at the eave-panel height so it never
          floats above the open-bay sheeting. */}
      {structure.openBayZ &&
        wH > 0 &&
        (() => {
          const ob = structure.openBayZ!;
          const span = ob.end - ob.start;
          const midZ = (ob.start + ob.end) / 2;
          if (span <= 0) return null;
          return ([
            { sx: -(halfW + wOut), sd: 'left' as const, bh: Math.min(structure.eavePanelFt.left, H) },
            { sx: halfW + wOut, sd: 'right' as const, bh: Math.min(structure.eavePanelFt.right, H) },
          ]).map(({ sx, sd, bh }) => {
            // Wainscot only sits where the sheeting reaches the ground (fully
            // closed). On a partial closure the lower wall is open air, so the
            // base band would float in space — suppress it on that side.
            const bandH = bh >= H - 0.01 ? Math.min(wH, bh) : 0;
            if (bandH <= 0) return null;
            const holes = openings
              .filter((o) => o.side === sd && o.sillHeight < bandH - 0.01)
              .map((o) => ({ u: -halfL + o.offset - midZ, v: o.sillHeight + o.height / 2 - bandH / 2, w: o.width, h: o.height }));
            return stripsAround(span, bandH, holes).map((st, i) => (
              <BasisPanel
                key={`obw-${sd}-${i}`}
                center={[sx, bandH / 2 + st.v, midZ + st.u]}
                uVec={[0, 0, 1]}
                vVec={[0, 1, 0]}
                w={st.w}
                h={st.h}
                material={planeMat(tex.wainscot, st.w, st.h, wallDir, wainMetal, false, midZ + st.u - st.w / 2, bandH / 2 + st.v - st.h / 2)}
                paint={sd === 'left' ? LEFT : RIGHT}
              />
            ));
          });
        })()}

      {/* Gable end walls (+ wainscot) — closed = full (cut around openings),
          gableOnly = triangle, open = none */}
      {enclosure.front !== 'open' && (
        <EndWall
          z={-(halfL + SHEET_OUTSET)}
          paintZ={-1}
          W={W}
          H={H}
          peak={peakHeight}
          apexX={mono ? -halfW : 0}
          mode={enclosure.front}
          bandFt={endBandFor(enclosure, 'front', H)}
          holes={gableHoles('front', H)}
          wallStripMat={(w, h, au, av) => planeMat(tex.walls, w, h, wallDir, wallMetal, false, au, av)}
          gableMat={shapeMat(tex.walls, wallDir, wallMetal)}
          backStripMat={backMat}
          backGableMat={backShapeMat()}
          wH={enclosure.front === 'closed' ? wH : 0}
          wainZ={-(halfL + wOut)}
          wainHoles={gableHoles('front', wH, true)}
          wainStripMat={(w, h, au, av) => planeMat(tex.wainscot, w, h, wallDir, wainMetal, false, au, av)}
        />
      )}
      {enclosure.back !== 'open' && (
        <EndWall
          z={halfL + SHEET_OUTSET}
          paintZ={1}
          W={W}
          H={H}
          peak={peakHeight}
          apexX={mono ? -halfW : 0}
          mode={enclosure.back}
          bandFt={endBandFor(enclosure, 'back', H)}
          holes={gableHoles('back', H)}
          wallStripMat={(w, h, au, av) => planeMat(tex.walls, w, h, wallDir, wallMetal, false, au, av)}
          gableMat={shapeMat(tex.walls, wallDir, wallMetal)}
          backStripMat={backMat}
          backGableMat={backShapeMat()}
          wH={enclosure.back === 'closed' ? wH : 0}
          wainZ={halfL + wOut}
          wainHoles={gableHoles('back', wH, true)}
          wainStripMat={(w, h, au, av) => planeMat(tex.wainscot, w, h, wallDir, wainMetal, false, au, av)}
        />
      )}
      {enclosure.partitionZ !== null && enclosure.partitionKind === 'storage' && (
        // End Storage partition: an interior end wall sheeted on its MAIN-ROOM
        // face, off its framing line like an end wall. Its wainscot band is
        // drawn below (storageBand), not by this EndWall.
        <EndWall
          z={enclosure.partitionZ + (enclosure.partitionFaces ?? -1) * SHEET_OUTSET}
          paintZ={enclosure.partitionFaces ?? -1}
          W={W}
          H={H}
          peak={peakHeight}
          apexX={mono ? -halfW : 0}
          mode="closed"
          holes={gableHoles('partition', H)}
          wallStripMat={(w, h, au, av) => planeMat(tex.walls, w, h, wallDir, wallMetal, false, au, av)}
          gableMat={shapeMat(tex.walls, wallDir, wallMetal)}
          backStripMat={backMat}
          backGableMat={backShapeMat()}
          wH={0}
          wainZ={0}
          wainHoles={[]}
          wainStripMat={(w, h, au, av) => planeMat(tex.wainscot, w, h, wallDir, wainMetal, false, au, av)}
        />
      )}
      {enclosure.sidePartition &&
        (() => {
          // Left/Right lengthwise storage partition: full length, slab to the
          // roofline at its sheet x (under the lifted roof skin), main-room face.
          const xs = enclosure.sidePartition.x + enclosure.sidePartition.faces * SHEET_OUTSET;
          const topY = mono ? peakHeight - rise * ((xs + halfW) / W) : peakHeight - Math.abs(xs) * (rise / halfW);
          return (
            <BasisPanel
              center={[xs, topY / 2, 0]}
              uVec={[0, 0, 1]}
              vVec={[0, 1, 0]}
              w={L}
              h={topY}
              material={planeMat(tex.walls, L, topY, wallDir, wallMetal, false, -halfL, 0)}
              paint={[enclosure.sidePartition.faces, 0, 0]}
              back={backMat(L, topY, -halfL, 0)}
            />
          );
        })()}
      {/* Storage partition end pieces: its sheet runs on from the framing line
          to the inside face of the outside wall it meets (no slit at the
          corner). Depth-offset so, edge-on from outside, the piece touching
          the outside sheet never rasterizes through it. */}
      {partEdges.map((e, i) => {
        const w = e.u1 - e.u0;
        const h = e.y1 - e.y0;
        const paint = withDepthOffset(planeMat(tex.walls, w, h, wallDir, wallMetal, false, e.u0, e.y0));
        const back = withDepthOffset(backMat(w, h, e.u0, e.y0));
        if (e.plane === 'cross') {
          const sides = sheetSides([0, 0, 1], [0, 0, enclosure.partitionFaces ?? -1]);
          return <SheetPlane key={`pedge-${i}`} position={[(e.u0 + e.u1) / 2, (e.y0 + e.y1) / 2, e.at]} w={w} h={h} material={oneSided(paint, sides.paint)} back={oneSided(back, sides.back)} />;
        }
        return (
          <BasisPanel
            key={`pedge-${i}`}
            center={[e.at, (e.y0 + e.y1) / 2, (e.u0 + e.u1) / 2]}
            uVec={[0, 0, 1]}
            vVec={[0, 1, 0]}
            w={w}
            h={h}
            material={paint}
            paint={[enclosure.sidePartition?.faces ?? 1, 0, 0]}
            back={back}
          />
        );
      })}
      {enclosure.partitionZ !== null && enclosure.partitionKind !== 'storage' && (
        <EndWall
          z={enclosure.partitionZ}
          paintZ={partWainZ < enclosure.partitionZ ? -1 : 1}
          W={W}
          H={H}
          peak={peakHeight}
          mode="closed"
          holes={gableHoles('partition', H)}
          wallStripMat={(w, h, au, av) => planeMat(tex.walls, w, h, wallDir, wallMetal, false, au, av)}
          gableMat={shapeMat(tex.walls, wallDir, wallMetal)}
          backStripMat={backMat}
          backGableMat={backShapeMat()}
          wH={wH}
          wainZ={partWainZ}
          wainHoles={gableHoles('partition', wH, true)}
          wainStripMat={(w, h, au, av) => planeMat(tex.wainscot, w, h, wallDir, wainMetal, false, au, av)}
        />
      )}
      {/* Storage partition wainscot (End Storage cross wall / Left-Right
          lengthwise wall): the outside walls' band on its main-room face, proud
          of the sheet, cut around the partition's openings. Last in the group,
          and nothing at all when wainscot is off, so a build without it draws
          exactly as before. captureIgnore: it lies inside the partition sheet's
          own box, so it must not move the PDF capture framing (CaptureHook
          seeds its camera from the average of every mesh box). */}
      {storageBand && (
        <group userData={CAPTURE_IGNORE}>
          {storageBand.strips.map((st, i) => {
            const w = st.u1 - st.u0;
            const h = st.y1 - st.y0;
            const uc = (st.u0 + st.u1) / 2;
            const yc = (st.y0 + st.y1) / 2;
            const material = planeMat(tex.wainscot, w, h, wallDir, wainMetal, false, st.u0, st.y0);
            // Painted on the main-room face only (the band is paint on that face).
            return storageBand.plane === 'cross' ? (
              <mesh
                key={`swain-${i}`}
                position={[uc, yc, storageBand.at]}
                material={oneSided(material, sheetSides([0, 0, 1], [0, 0, enclosure.partitionFaces ?? -1]).paint)}
                castShadow
                receiveShadow
              >
                <planeGeometry args={[w, h]} />
              </mesh>
            ) : (
              <BasisPanel
                key={`swain-${i}`}
                center={[storageBand.at, yc, uc]}
                uVec={[0, 0, 1]}
                vVec={[0, 1, 0]}
                w={w}
                h={h}
                material={material}
                paint={[enclosure.sidePartition?.faces ?? 1, 0, 0]}
              />
            );
          })}
        </group>
      )}
    </group>
  );
}

function EndWall({
  z,
  W,
  H,
  peak,
  apexX = 0,
  mode,
  bandFt,
  holes,
  wallStripMat,
  gableMat,
  wH,
  wainZ,
  wainHoles,
  wainStripMat,
  paintZ,
  backStripMat,
  backGableMat,
}: {
  z: number;
  W: number;
  H: number;
  peak: number;
  /** X of the roof peak — 0 for a gable; −W/2 for a single-slope end wall. */
  apexX?: number;
  mode: 'closed' | 'gableOnly' | 'open' | 'halfClosed' | 'halfEnd';
  /** 'halfClosed' band, ft from the eave down (default the classic 6'; 1/4 / 3/4 Closed ends, 11-20a). */
  bandFt?: number;
  /** Openings on this wall (centered local coords) to cut from the rect 0..H. */
  holes: LocalRect[];
  /** Fresh material per cut strip; (w, h, anchorU, anchorV) world-anchors ribs. */
  wallStripMat: (w: number, h: number, anchorU: number, anchorV: number) => THREE.Material;
  gableMat: THREE.Material;
  wH: number;
  wainZ: number;
  wainHoles: LocalRect[];
  wainStripMat: (w: number, h: number, anchorU: number, anchorV: number) => THREE.Material;
  /** World Z the painted face looks (outward on an end wall; the main room / open bay on a partition). */
  paintZ: 1 | -1;
  /** The unpainted back face of a strip (same anchors) / of the gable triangle. */
  backStripMat: (w: number, h: number, anchorU: number, anchorV: number) => THREE.Material;
  backGableMat: THREE.Material;
}) {
  if (mode === 'open') return null;
  // Planes / the gable ShapeGeometry face +Z: paint on the face looking paintZ.
  const sides = sheetSides([0, 0, 1], [0, 0, paintZ]);
  return (
    <group>
      {(mode === 'closed' || mode === 'halfEnd') && (
        // Rectangular wall 0..H, cut into strips around openings so doors and
        // framed openings are REAL holes (you see through a frame-out, a door
        // sits in a void) instead of sheeting covering the opening.
        // Half End (11-20b): the same wall with its open middle as one more hole (corner strips + header stay).
        <>
          {stripsAround(
            W,
            H,
            mode === 'halfEnd' && halfEndOpening(W, H).w > 0 && halfEndOpening(W, H).h > 0
              ? [...holes, { u: 0, v: -H / 2 + halfEndOpening(W, H).h / 2, w: halfEndOpening(W, H).w, h: halfEndOpening(W, H).h }]
              : holes,
          ).map((st, i) => (
            <SheetPlane
              key={`r-${i}`}
              position={[st.u, H / 2 + st.v, z]}
              w={st.w}
              h={st.h}
              material={oneSided(wallStripMat(st.w, st.h, st.u - st.w / 2, H / 2 + st.v - st.h / 2), sides.paint)}
              back={oneSided(backStripMat(st.w, st.h, st.u - st.w / 2, H / 2 + st.v - st.h / 2), sides.back)}
            />
          ))}
        </>
      )}
      {mode === 'halfClosed' &&
        // "Half Closed (6' Panel)": a 6-ft sheeting band hanging from the eave
        // DOWN, open below — cut around any opening that reaches up into it.
        // 1/4 / 3/4 Closed (11-20a): the same band at that fraction of the wall height (bandFt).
        (() => {
          const B = Math.min(bandFt && bandFt > 0 ? bandFt : 6, H);
          const bandHoles = holes
            .filter((ho) => H / 2 + ho.v + ho.h / 2 > H - B + 0.01)
            .map((ho) => ({ ...ho, v: ho.v - (H - B) / 2 }));
          return stripsAround(W, B, bandHoles).map((st, i) => (
            <SheetPlane
              key={`hc-${i}`}
              position={[st.u, H - B + B / 2 + st.v, z]}
              w={st.w}
              h={st.h}
              material={oneSided(wallStripMat(st.w, st.h, st.u - st.w / 2, H - B + B / 2 + st.v - st.h / 2), sides.paint)}
              back={oneSided(backStripMat(st.w, st.h, st.u - st.w / 2, H - B + B / 2 + st.v - st.h / 2), sides.back)}
            />
          ));
        })()}
      {/* Gable triangle above the eave is never crossed by an opening → keep solid. */}
      <GableTriangle z={z} halfW={W / 2} H={H} peak={peak} apexX={apexX} material={oneSided(gableMat, sides.paint)} back={oneSided(backGableMat, sides.back)} />
      {wH > 0 &&
        stripsAround(W, wH, wainHoles).map((st, i) => (
          <mesh
            key={`w-${i}`}
            position={[st.u, wH / 2 + st.v, wainZ]}
            material={oneSided(wainStripMat(st.w, st.h, st.u - st.w / 2, wH / 2 + st.v - st.h / 2), sides.paint)}
            castShadow
            receiveShadow
          >
            <planeGeometry args={[st.w, st.h]} />
          </mesh>
        ))}
    </group>
  );
}

function GableTriangle({
  z,
  halfW,
  H,
  peak,
  apexX = 0,
  material,
  back,
}: {
  z: number;
  halfW: number;
  H: number;
  peak: number;
  /** X of the roof peak — 0 for a gable; −halfW for a single-slope (tall −X eave). */
  apexX?: number;
  material: THREE.Material;
  /** The unpainted back face (drawn on the same triangle, other side). */
  back: THREE.Material;
}) {
  const geometry = useMemo(() => {
    const shape = new THREE.Shape();
    shape.moveTo(-halfW, H);
    shape.lineTo(halfW, H);
    shape.lineTo(apexX, peak);
    shape.closePath();
    return new THREE.ShapeGeometry(shape);
  }, [halfW, H, peak, apexX]);
  return (
    <>
      <mesh position={[0, 0, z]} geometry={geometry} material={material} castShadow receiveShadow />
      <mesh position={[0, 0, z]} geometry={geometry} material={back} userData={PANEL_BACK_USERDATA} />
    </>
  );
}

/**
 * One cut strip of an end wall: the painted face (the classic strip mesh,
 * unchanged) + its unpainted back on the same plane (no shadows, capture-
 * ignored). Each material is already one-sided (EndWall's sheetSides).
 */
function SheetPlane({ position, w, h, material, back }: { position: [number, number, number]; w: number; h: number; material: THREE.Material; back: THREE.Material }) {
  return (
    <>
      <mesh position={position} material={material} castShadow receiveShadow>
        <planeGeometry args={[w, h]} />
      </mesh>
      <mesh position={position} material={back} userData={PANEL_BACK_USERDATA}>
        <planeGeometry args={[w, h]} />
      </mesh>
    </>
  );
}

function BasisPanel({
  center,
  uVec,
  vVec,
  w,
  h,
  material,
  paint,
  back,
  userData,
}: {
  center: [number, number, number];
  uVec: [number, number, number];
  vVec: [number, number, number];
  w: number;
  h: number;
  material: THREE.Material;
  /**
   * World direction the painted face looks. Set = a one-sided wall sheet: the
   * paint on that face only, and `back` (when given) on the other face. Unset =
   * the DoubleSide panel as before (the roof skins).
   */
  paint?: Dir3;
  back?: THREE.Material;
  /** userData of the (painted / only) mesh — e.g. the capture-ignored roof panel back. */
  userData?: Record<string, unknown>;
}) {
  const quaternion = useMemo(() => {
    const u = new THREE.Vector3(...uVec).normalize();
    const v = new THREE.Vector3(...vVec).normalize();
    const n = new THREE.Vector3().crossVectors(u, v).normalize();
    const m = new THREE.Matrix4().makeBasis(u, v, n);
    return new THREE.Quaternion().setFromRotationMatrix(m);
  }, [uVec, vVec]);

  if (!paint)
    return (
      <mesh position={center} quaternion={quaternion} material={material} receiveShadow castShadow userData={userData ?? NO_USERDATA}>
        <planeGeometry args={[w, h]} />
      </mesh>
    );
  const u = new THREE.Vector3(...uVec);
  const n = u.cross(new THREE.Vector3(...vVec));
  const sides = sheetSides([n.x, n.y, n.z], paint);
  return (
    <>
      <mesh position={center} quaternion={quaternion} material={oneSided(material, sides.paint)} receiveShadow castShadow userData={userData ?? NO_USERDATA}>
        <planeGeometry args={[w, h]} />
      </mesh>
      {back && (
        <mesh position={center} quaternion={quaternion} material={oneSided(back, sides.back)} userData={PANEL_BACK_USERDATA}>
          <planeGeometry args={[w, h]} />
        </mesh>
      )}
    </>
  );
}

