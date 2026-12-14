import * as THREE from 'three';
import { BARE_GALVALUME_HEX, isMetallic, printPanelKey, swatchHex, type PrintPanelKey } from '@/config/colors';
import type { PanelOrientation } from '@/types/building';
import { ENHANCED_LOOK } from './look';
import { PANEL_BACK_HEX, clipRoofUnder, type PlanRect } from '../panelBack';
import type { DoorStyle } from '../textures';
import {
  doorFaceTexture,
  lapShadeTexture,
  normalMapTexture,
  printPanelTexture,
  releaseTextureClone,
  slatColorTexture,
  textureClone,
  type NormalMapKind,
} from './normalMaps';

/**
 * ENHANCED look — MATERIAL LIBRARY (render-upgrade Phase 4, HANDOFF Step 3).
 * Not used by the classic look. Mounted by the enhanced main shell (Phase 5:
 * EnhancedSiding / EnhancedRoof / EnhancedTrim through ShellMeshes).
 *
 * Every material is an imperative THREE.MeshStandardMaterial, cached by key
 * (surface, color, galvalume, orientation, flipX, ...). Never hand these
 * textures to a JSX material prop: R3F 8 re-tags any RGBA8 texture passed as
 * a JSX prop as sRGB, which corrupts a normal map. Attach the material object
 * itself: <mesh material={mat}>.
 *
 * Parameters come from the lab CODE (render-lab-v20.html panelMat / roofMat /
 * flatMat / build() M L443-469, L850, L877-885, L1053-1067), which differs from
 * the HANDOFF table in a few places (Galvalume roughness per part, lap
 * normalScale 0.7). They are all in ENHANCED_MATERIAL_PARAMS.
 *
 * COLOR: a palette code ('WXA0090L', 'GALVALUME', 'PRINT-...') or a raw hex
 * ('#6B6360'); both resolve through config/colors.ts (unchanged). Galvalume is
 * recognized from its code AND from every Galvalume hex (config/colors.ts GALVALUME_HEXES, 12-14b: CCI colors come
 * over as a raw hex), because
 * BuildingModel hands the trim over as a hex only; `galvalume` in a spec
 * forces it either way. Paint hexes are sRGB and are decoded to linear like
 * every other color in the builder (ColorManagement on) — the Phase-3
 * exposure was calibrated on exactly that.
 *
 * ENVIRONMENT: in three r169 a MeshStandardMaterial WITHOUT its own envMap
 * takes scene.environmentIntensity (0.25 in the enhanced rig) and IGNORES its
 * envMapIntensity. The per-surface values below (roof 0.08, Galvalume 0.9,
 * glass 1.25, ...) only apply once setEnhancedMaterialEnvironment(tex) binds
 * the rig's PMREM texture to them. Bind it where the rig creates the
 * environment, and bind null before that texture is disposed.
 *
 * LIFETIME: getEnhancedMaterial(spec) returns the cached material (building it
 * on first use). A component that shows a material retains it
 * (retainEnhancedMaterial) and releases it when its key changes or it
 * unmounts (releaseEnhancedMaterial); the last release disposes the material
 * and any texture clone it owns. The shared normal / color maps are never
 * disposed by a material (normalMaps.ts owns them).
 *
 * SHARING: cached materials are shared by every mesh with the same key.
 * ShellGroup (BuildingModel) sets opacity / transparent / depthWrite on shell
 * materials, so a key must only be used by shell meshes or only by
 * non-shell meshes: 'frame' is the one surface meant for outside the shell.
 * Anything a single mesh needs to change goes on a material.clone() owned by
 * that mesh: the clone shares the textures, the owner disposes it, and it is
 * NOT in the cache (releasing it is a no-op and setEnhancedMaterialEnvironment
 * does not reach it).
 *
 * CLIPPING (Phase 7 roll-ups): 'slat' / 'opening' / 'hardware' take an
 * optional clipTopY (world Y). The material then clips everything ABOVE that
 * horizontal plane (a rolling curtain never shows above its opening). The
 * plane is world-horizontal, so every door with the same top shares one
 * cached, environment-bound material; it is part of the key.
 */

// ── Parameters (lab code) ──────────────────────────────────────────────────

interface MetalParams {
  metalness: number;
  roughness: number;
  envMapIntensity: number;
}

export const ENHANCED_MATERIAL_PARAMS = {
  /**
   * Wall / wainscot sheet (lab panelMat). The PAINTED face only (FrontSide,
   * 10/5/26): every wall face is emitted toward the side its paint looks, and
   * its other face is a separate 'panelBack' face. shadowSide stays DoubleSide,
   * so the sheet casts exactly the shadow the old DoubleSide sheet cast.
   */
  wall: {
    painted: { metalness: 0.22, roughness: 0.55, envMapIntensity: 0.35 },
    galvalume: { metalness: 0.8, roughness: 0.32, envMapIntensity: 0.9 },
    normalScale: 0.9,
    lapNormalScale: 0.7,
  },
  /**
   * Roof top skin (lab roofMat): satin, almost no sky mirror (HANDOFF pitfall
   * 5). Painted base color x 0.8 because a roof faces the whole sky. FrontSide:
   * the Galvalume underside skin is what shows from below.
   */
  roof: {
    painted: { metalness: 0.04, roughness: 0.82, envMapIntensity: 0.08 },
    galvalume: { metalness: 0.85, roughness: 0.3, envMapIntensity: 0.9 },
    /**
     * 12-14c (owner 12/14/26: "the ribs are too faint and flat on the roof"):
     * 1.2 (was the lab's 0.8), together with the roof rib light below
     * (roofRibLightsChunk). Same sheet profile and 9" spacing as the walls.
     */
    normalScale: 1.2,
    paintedColorScale: 0.8,
  },
  /** Bare Galvalume roof underside, seen under the overhang (lab M.roofUnder). */
  roofUnder: { metalness: 0.85, roughness: 0.55, envMapIntensity: 0.4 },
  /**
   * The unpainted BACK of a steel sheet (owner 10/5/26: "the inside panels
   * almost look white"): near-white silver Galvalume, slightly metallic, the
   * ribs still reading through the sheet's own normal map. Inside faces of
   * walls / gables / lean-to walls, the storage-room face of a storage
   * partition, and the roof underside (panelBack.ts). Bright and even (owner
   * rule: no dramatic lighting).
   */
  panelBack: { metalness: 0.3, roughness: 0.5, envMapIntensity: 0.6, normalScale: 0.6 },
  /** Trim, ridge cap, corner / base / Z trim, opening trim (lab flatMat). */
  trim: {
    painted: { metalness: 0.35, roughness: 0.42, envMapIntensity: 0.5 },
    galvalume: { metalness: 0.85, roughness: 0.32, envMapIntensity: 0.9 },
  },
  /** Opening reveal, in the WALL color (lab M.reveal = flatMat(wall, {roughness 0.7, env 0.2})). */
  reveal: {
    painted: { metalness: 0.35, roughness: 0.7, envMapIntensity: 0.2 },
    galvalume: { metalness: 0.85, roughness: 0.7, envMapIntensity: 0.2 },
  },
  /** Door leaf / roll-up bottom rail + drum, in the opening color (lab L850; same for Galvalume). */
  opening: {
    painted: { metalness: 0.18, roughness: 0.55, envMapIntensity: 0.35 },
    galvalume: { metalness: 0.18, roughness: 0.55, envMapIntensity: 0.35 },
  },
  /** Roll-up curtain (lab slatMat): slat color map + slat normal map, 1 tile = 1 ft of door height. */
  slat: {
    painted: { metalness: 0.12, roughness: 0.5, envMapIntensity: 0.4 },
    galvalume: { metalness: 0.8, roughness: 0.5, envMapIntensity: 0.4 },
    normalScale: 0.35,
  },
  /**
   * Window glass: warm tan like the Sensei windows the owner sent 11/9/26
   * (was the lab's pale blue-grey #aab4ba, metal 0.35, env 1.25, 78%), a soft
   * sheen and mostly opaque so it reads as glass in front of a dim room.
   */
  glass: { color: '#a88d63', metalness: 0.1, roughness: 0.25, envMapIntensity: 0.5, opacity: 0.94 },
  /**
   * Structural frame, bare Galvalume (HANDOFF Step 8: metalness ~0.85,
   * roughness ~0.45; lab M.frame). The lab's env 0.6 washes the thin tubes out
   * to a flat pale blue under the builder's bright, even sky (legs vanish
   * against the slab / light background in the Phase-8 screenshots); a gentler
   * 0.3 keeps every face readable as steel.
   */
  frame: { metalness: 0.85, roughness: 0.45, envMapIntensity: 0.3 },
  /**
   * Door hardware (lab L877-885 + the roll-up lift handle). The lab left these
   * at envMapIntensity 1 (its applyMode gave every material the env map).
   */
  hardware: {
    knobRose: { color: '#6b7077', metalness: 0.85, roughness: 0.28, envMapIntensity: 1 },
    knob: { color: '#8b9097', metalness: 0.9, roughness: 0.22, envMapIntensity: 1 },
    hinge: { color: '#9aa0a7', metalness: 0.7, roughness: 0.4, envMapIntensity: 1 },
    /** flatMat('Light Gray', {metalness 0.6, roughness 0.4}) — painted trim env. */
    handle: { color: '#9EA5A8', metalness: 0.6, roughness: 0.4, envMapIntensity: 0.5 }, // fixed (was the Light Gray code)
  },
} as const;

// ── Specs + keys ───────────────────────────────────────────────────────────

/** Rib direction of a sheet: 'vertical' = ribs run up the wall / ridge -> eave on a roof. */
export type SheetOrientation = 'vertical' | 'horizontal';
/** Wall sheeting adds lap siding (a separate profile, not the sheet run sideways). */
export type WallOrientation = SheetOrientation | 'lap';
export type HardwarePart = keyof typeof ENHANCED_MATERIAL_PARAMS.hardware;

/** The builder's 'Vertical' | 'Horizontal' (types/building.ts) -> a sheet orientation. */
export const sheetOrientation = (o: PanelOrientation): SheetOrientation => (o === 'Horizontal' ? 'horizontal' : 'vertical');

interface Paintable {
  /** Palette code or '#hex'. */
  color: string;
  /** Force Galvalume (metal) on / off; default = recognized from the color. */
  galvalume?: boolean;
}

export type EnhancedMaterialSpec =
  | (Paintable & {
      surface: 'wall';
      orientation: WallOrientation;
      flipX?: boolean;
      /**
       * CCI print-panel wainscot: the printed pattern is the color map (the
       * paint color is ignored, like classic). Default = recognized from a
       * 'PRINT-<KEY>' color code.
       */
      print?: PrintPanelKey | null;
      /**
       * An interior storage partition's sheet (10/1/26): drawn with a
       * slope-scaled depth offset. Seen edge-on from outside it sits only 0.18'
       * behind the closed exterior sheet, and at 1x-1.5x screen scale its
       * extreme depth slope let a 1-px line rasterize through that sheet
       * (visual verifier 10/2/26). Absent = every other wall, unchanged.
       */
      interior?: boolean;
      /**
       * The wall's CRACK SEAL (shellGeometry emitSeal, 10/5/26): the same paint,
       * pushed back in depth so the painted face always wins; it only shows
       * through T-junction cracks between strips.
       */
      seal?: boolean;
    })
  | (Paintable & { surface: 'roof'; orientation: SheetOrientation; flipX?: boolean })
  /**
   * Bare Galvalume roof underside. `room` set (10/5/26): drawn only OUTSIDE
   * that plan rectangle (the soffit under the overhang, exactly as LIVE); the
   * room inside it sees the panel back (panelBack.ts roofUnderClip).
   */
  | { surface: 'roofUnder'; room?: PlanRect }
  /**
   * The unpainted back of a sheet (panelBack.ts). `ribs` = the sheet's own
   * rib normal map; `part` = wall (incl. gables / partitions) or roof
   * underside; `interior` = a storage partition's back (the same depth offset
   * as its painted face, see 'wall').
   */
  | { surface: 'panelBack'; part: 'wall' | 'roof'; ribs: NormalMapKind; flipX?: boolean; interior?: boolean; room?: PlanRect }
  | (Paintable & { surface: 'trim' | 'reveal' })
  | (Paintable & { surface: 'opening'; clipTopY?: number })
  | (Paintable & { surface: 'slat'; heightFt: number; clipTopY?: number })
  | { surface: 'glass' }
  | { surface: 'frame'; color?: string }
  | { surface: 'hardware'; part: HardwarePart; clipTopY?: number }
  /** Walk-door leaf: the style's face drawing (white / black) as the color map. */
  | { surface: 'door'; style: DoorStyle; dark: boolean };

const GALVALUME_CODE = 'GALVALUME';

/** '#abc' / '#aabbcc' / '#aabbccdd' (alpha dropped) -> 'aabbcc'; null when not a hex. */
function normHex(s: string): string | null {
  const m = /^#?([0-9a-f]{3,8})$/i.exec(s.trim());
  if (!m) return null;
  let h = m[1].toLowerCase();
  if (h.length === 3 || h.length === 4) h = h.slice(0, 3).replace(/(.)/g, '$1$1');
  else if (h.length === 6 || h.length === 8) h = h.slice(0, 6);
  else return null;
  return h;
}

const GALVALUME_HEX = normHex(swatchHex(GALVALUME_CODE))!;

/**
 * Resolve a palette code or hex to the paint to render: its sRGB hex
 * ('rrggbb') and whether it is Galvalume. Unknown codes fall back the same way
 * classic does (swatchHex -> Charcoal).
 */
export function resolvePaint(color: string, galvalume?: boolean): { hex: string; galvalume: boolean } {
  const hex = normHex(swatchHex(color)) ?? normHex(swatchHex('')) ?? '6b6360';
  const galv = galvalume ?? (isMetallic(color) || hex === GALVALUME_HEX);
  return { hex, galvalume: galv };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Cache-key suffix of a roof-underside room rectangle ('' = none: the whole underside, as before). */
const roomSuffix = (r?: PlanRect) => (r ? `|room${r3(r.x0)},${r3(r.x1)},${r3(r.z0)},${r3(r.z1)}` : '');
const r3room = (r: PlanRect): PlanRect => ({ x0: r3(r.x0), x1: r3(r.x1), z0: r3(r.z0), z1: r3(r.z1) });

/** A valid roll-up clip height, or undefined (no clipping). */
const clipY = (spec: { clipTopY?: number }): number | undefined =>
  spec.clipTopY !== undefined && Number.isFinite(spec.clipTopY) ? r3(spec.clipTopY) : undefined;
const clipSuffix = (spec: { clipTopY?: number }) => {
  const y = clipY(spec);
  return y === undefined ? '' : `|clip${y}`;
};

/** The cache key of a spec. Specs that render identically share a key (e.g. 'GALVALUME' and its palette hex). */
export function materialKey(spec: EnhancedMaterialSpec): string {
  switch (spec.surface) {
    case 'wall':
    case 'roof': {
      const p = resolvePaint(spec.color, spec.galvalume);
      const print = spec.surface === 'wall' ? wallPrint(spec) : null;
      const base = `${spec.surface}|${p.hex}|${p.galvalume ? 'galv' : 'paint'}|${spec.orientation}|${spec.flipX ? 'flipX' : 'std'}`;
      const keyed = print ? base + '|print-' + print : base;
      const k2 = spec.surface === 'wall' && spec.interior ? keyed + '|interior' : keyed;
      return spec.surface === 'wall' && spec.seal ? k2 + '|seal' : k2;
    }
    case 'trim':
    case 'reveal': {
      const p = resolvePaint(spec.color, spec.galvalume);
      return `${spec.surface}|${p.hex}|${p.galvalume ? 'galv' : 'paint'}`;
    }
    case 'opening': {
      const p = resolvePaint(spec.color, spec.galvalume);
      return `opening|${p.hex}|${p.galvalume ? 'galv' : 'paint'}${clipSuffix(spec)}`;
    }
    case 'slat': {
      const p = resolvePaint(spec.color, spec.galvalume);
      return `slat|${p.hex}|${p.galvalume ? 'galv' : 'paint'}|h${r3(slatHeight(spec.heightFt))}${clipSuffix(spec)}`;
    }
    case 'frame':
      return `frame|${resolvePaint(spec.color ?? BARE_GALVALUME_HEX).hex}`;
    case 'panelBack':
      return `panelBack|${spec.part}|${spec.ribs}|${spec.flipX ? 'flipX' : 'std'}${spec.interior ? '|interior' : ''}${roomSuffix(spec.room)}`;
    case 'roofUnder':
      return `roofUnder${roomSuffix(spec.room)}`;
    case 'hardware':
      return `hardware|${spec.part}${clipSuffix(spec)}`;
    case 'door':
      return `door|${spec.style}|${spec.dark ? 'blk' : 'wht'}`;
    default:
      return spec.surface;
  }
}

/** A wall spec's print-panel pattern: explicit, else from a 'PRINT-<KEY>' color code; null = plain paint. */
const wallPrint = (spec: { color: string; print?: PrintPanelKey | null }): PrintPanelKey | null =>
  spec.print !== undefined ? spec.print : printPanelKey(spec.color);

/** Roll-up curtain height used for the slat repeat (guards 0 / NaN). */
const slatHeight = (h: number) => (Number.isFinite(h) && h > 0.25 ? h : 1);

// ── Factory ────────────────────────────────────────────────────────────────

/** sRGB hex -> THREE.Color in the working (linear) color space. */
const paintColor = (hex: string) => new THREE.Color('#' + hex);

let environment: THREE.Texture | null = null;

interface Entry {
  material: THREE.MeshStandardMaterial;
  /** Textures this material owns (per-material repeat clones) — disposed with it. */
  owned: THREE.Texture[];
  refs: number;
}
const cache = new Map<string, Entry>();

function std(params: MetalParams & { color: THREE.Color; side?: THREE.Side }): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: params.color,
    metalness: params.metalness,
    roughness: params.roughness,
    envMapIntensity: params.envMapIntensity,
    side: params.side ?? THREE.FrontSide,
  });
}

function build(spec: EnhancedMaterialSpec): { material: THREE.MeshStandardMaterial; owned: THREE.Texture[] } {
  const P = ENHANCED_MATERIAL_PARAMS;
  const owned: THREE.Texture[] = [];
  let m: THREE.MeshStandardMaterial;
  switch (spec.surface) {
    case 'wall': {
      const p = resolvePaint(spec.color, spec.galvalume);
      const lap = spec.orientation === 'lap';
      m = std({ ...(p.galvalume ? P.wall.galvalume : P.wall.painted), color: paintColor(p.hex), side: THREE.FrontSide });
      m.shadowSide = THREE.DoubleSide;
      const kind: NormalMapKind = lap ? 'lap' : spec.orientation === 'horizontal' ? 'wall-horizontal' : 'wall-vertical';
      m.normalMap = normalMapTexture(kind);
      const ns = lap ? P.wall.lapNormalScale : P.wall.normalScale;
      m.normalScale.set(spec.flipX ? -ns : ns, ns);
      // Lap siding only: the under-board shadow band. Sheet panels carry NO color detail (HANDOFF pitfall 4).
      m.map = lap ? lapShadeTexture() : null;
      // Print-panel wainscot: the print IS the color (white base so the map shows as drawn).
      const print = wallPrint(spec);
      if (print && !lap) {
        m.color.set(0xffffff);
        m.map = printPanelTexture(print);
      }
      // Interior storage partition: pushed back by ~1 px of its own depth slope
      // (nothing face-on, decisive edge-on) so it never shows through the outer sheet.
      // ShellMeshes switches it on per frame only while the camera is outside the building.
      if (spec.interior) {
        m.polygonOffset = true;
        m.polygonOffsetFactor = 1;
        m.polygonOffsetUnits = 1;
      }
      if (spec.seal) {
        // Behind its painted face (and an interior sheet's own offset) at every angle.
        m.polygonOffset = true;
        m.polygonOffsetFactor = spec.interior ? 2 : 1;
        m.polygonOffsetUnits = spec.interior ? 8 : 4;
      }
      break;
    }
    case 'roof': {
      const p = resolvePaint(spec.color, spec.galvalume);
      const color = paintColor(p.hex);
      if (!p.galvalume) color.multiplyScalar(P.roof.paintedColorScale);
      m = std({ ...(p.galvalume ? P.roof.galvalume : P.roof.painted), color });
      m.normalMap = normalMapTexture(spec.orientation === 'horizontal' ? 'roof-horizontal' : 'roof-vertical');
      const ns = P.roof.normalScale;
      m.normalScale.set(spec.flipX ? -ns : ns, ns);
      if (!p.galvalume) applyRoofRibLight(m);
      break;
    }
    case 'roofUnder':
      m = std({ ...P.roofUnder, color: paintColor(normHex(BARE_GALVALUME_HEX)!) });
      if (spec.room) clipRoofUnder(m, r3room(spec.room), 'soffit');
      break;
    case 'panelBack': {
      const pb = P.panelBack;
      m = std({ metalness: pb.metalness, roughness: pb.roughness, envMapIntensity: pb.envMapIntensity, color: paintColor(PANEL_BACK_HEX.slice(1).toLowerCase()) });
      m.normalMap = normalMapTexture(spec.ribs);
      m.normalScale.set(spec.flipX ? -pb.normalScale : pb.normalScale, pb.normalScale);
      if (spec.interior) {
        m.polygonOffset = true;
        m.polygonOffsetFactor = 1;
        m.polygonOffsetUnits = 1;
      }
      if (spec.room) clipRoofUnder(m, r3room(spec.room), 'inside');
      break;
    }
    case 'trim':
    case 'reveal':
    case 'opening': {
      const p = resolvePaint(spec.color, spec.galvalume);
      const t = P[spec.surface];
      m = std({ ...(p.galvalume ? t.galvalume : t.painted), color: paintColor(p.hex) });
      break;
    }
    case 'door': {
      // The face drawing carries the color (white or black slab); white base so it shows as drawn.
      m = std({ ...P.opening.painted, color: new THREE.Color(0xffffff) });
      m.map = doorFaceTexture(spec.style, spec.dark);
      break;
    }
    case 'slat': {
      const p = resolvePaint(spec.color, spec.galvalume);
      m = std({ ...(p.galvalume ? P.slat.galvalume : P.slat.painted), color: paintColor(p.hex) });
      // The curtain face has 0..1 UVs, so repeat.y = door height gives 1 tile (4 slats) per foot.
      const h = slatHeight(spec.heightFt);
      const map = textureClone(slatColorTexture(), 1, h);
      const nm = textureClone(normalMapTexture('slat'), 1, h);
      owned.push(map, nm);
      m.map = map;
      m.normalMap = nm;
      m.normalScale.set(P.slat.normalScale, P.slat.normalScale);
      break;
    }
    case 'glass': {
      const g = P.glass;
      m = std({ ...g, color: new THREE.Color(g.color) });
      m.transparent = true;
      m.opacity = g.opacity;
      // ShellGroup must never force glass opaque.
      m.userData.keepTransparent = true;
      break;
    }
    case 'frame':
      m = std({ ...P.frame, color: paintColor(resolvePaint(spec.color ?? BARE_GALVALUME_HEX).hex) });
      break;
    case 'hardware': {
      const h = P.hardware[spec.part];
      m = std({ ...h, color: paintColor(resolvePaint(h.color).hex) });
      break;
    }
  }
  const clip = 'clipTopY' in spec ? clipY(spec) : undefined;
  if (clip !== undefined) {
    // Keep y <= clip (three clips where n . p + constant < 0).
    m.clippingPlanes = [new THREE.Plane(new THREE.Vector3(0, -1, 0), clip)];
  }
  m.envMap = environment;
  return { material: m, owned };
}

/** The cached material for `spec` (built on first use). Does not change its reference count. */
export function getEnhancedMaterial(spec: EnhancedMaterialSpec): THREE.MeshStandardMaterial {
  const key = materialKey(spec);
  let e = cache.get(key);
  if (!e) {
    const { material, owned } = build(spec);
    material.name = 'enhanced:' + key;
    material.userData.enhancedKey = key;
    e = { material, owned, refs: 0 };
    cache.set(key, e);
  }
  return e.material;
}

/** getEnhancedMaterial + one reference (pair every retain with a release). */
export function retainEnhancedMaterial(spec: EnhancedMaterialSpec): THREE.MeshStandardMaterial {
  const m = getEnhancedMaterial(spec);
  cache.get(materialKey(spec))!.refs++;
  return m;
}

function evict(key: string, e: Entry) {
  cache.delete(key);
  e.material.dispose();
  for (const t of e.owned) releaseTextureClone(t);
}

/**
 * Drop one reference (by spec, key or the material itself). The last release
 * evicts the key and disposes the material and its owned texture clones.
 */
export function releaseEnhancedMaterial(ref: EnhancedMaterialSpec | string | THREE.Material): void {
  const byMaterial = ref instanceof THREE.Material;
  const key = typeof ref === 'string' ? ref : byMaterial ? (ref.userData.enhancedKey as string | undefined) : materialKey(ref);
  if (!key) return;
  const e = cache.get(key);
  // material.clone() copies userData (incl. the key): a caller-owned clone never releases the cached original.
  if (!e || (byMaterial && e.material !== ref)) return;
  e.refs--;
  if (e.refs <= 0) evict(key, e);
}

/** Dispose cached materials nobody retains (e.g. built by a render that never committed). */
export function pruneEnhancedMaterials(): void {
  for (const [key, e] of [...cache]) if (e.refs <= 0) evict(key, e);
}

/** Dispose EVERY cached material (the enhanced look unmounting, tests, HMR). */
export function disposeEnhancedMaterials(): void {
  for (const [key, e] of [...cache]) evict(key, e);
}

/** Number of cached materials (diagnostics / tests). */
export const enhancedMaterialCount = () => cache.size;

/**
 * Bind the enhanced environment map (the rig's PMREM texture) to every cached
 * and future material so their own envMapIntensity applies (see header).
 * Pass null before that texture is disposed.
 */
export function setEnhancedMaterialEnvironment(tex: THREE.Texture | null): void {
  if (environment === tex) return;
  environment = tex;
  for (const e of cache.values()) {
    e.material.envMap = tex;
    e.material.needsUpdate = true;
  }
}

// ── Per-wall rib flip (HANDOFF Step 3; lab litFromRight / wallMats L613-635) ──

export type V3 = readonly [number, number, number];

/** A directional light as the rib flip sees it: position (target at the origin) + intensity. */
export interface RibLight {
  position: V3;
  intensity: number;
}

/** The enhanced rig's direct lights (key + fill, look.ts). */
export const ENHANCED_RIB_LIGHTS: readonly RibLight[] = [ENHANCED_LOOK.key, ENHANCED_LOOK.fill];

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/**
 * Should this wall use the flipX material (normalScale.x negated)?
 *
 * One light hits the two walls at a corner from opposite sides, and ribs lit
 * from the viewer's right read as grooves. For the wall's strongest direct
 * light (weight = intensity * max(0, L.n)), if that light points along the
 * wall's +u direction, the rib x-shading is negated so every wall shows its
 * ribs lit from the viewer's left. Shadows are unaffected.
 *
 * - outwardNormal: the wall's OUTWARD normal (world).
 * - uDir: the world direction in which the wall's texture u INCREASES — take
 *   it from the actual mesh, not from assumptions (the lab's u always ran
 *   left -> right seen from outside; builder panels may run the other way,
 *   which correctly inverts the answer).
 * - The panel must be seen from its FRONT face from outside. A back face (an
 *   inward-facing DoubleSide panel) inverts the whole relief; build outward
 *   faces instead.
 *
 * Only u-varying maps (vertical ribs) change; horizontal / lap maps have no x
 * relief. With the enhanced key (front-right) and fill (back-left) both eave
 * walls flip and neither gable does, as in the lab.
 */
export function litFromRight(outwardNormal: V3, uDir: V3, lights: readonly RibLight[] = ENHANCED_RIB_LIGHTS): boolean {
  const n = unit(outwardNormal);
  let best: V3 | null = null;
  let bestW = -1;
  for (const l of lights) {
    const L = unit(l.position);
    const w = l.intensity * Math.max(0, dot(L, n));
    if (w > bestW) {
      bestW = w;
      best = L;
    }
  }
  return best !== null && dot(best, uDir) > 0;
}

// ── Roof rib light (12-14c) ────────────────────────────────────────────────

/**
 * The ONE light every roof rib is shaded from (12-14c; owner 12/14/26 next to
 * CCI's chart photo: "the ribs are too faint and flat on the roof").
 *
 * Why the roof read flat: the key (front-right) and the fill (back-left) sit
 * on opposite 45-degree diagonals, balanced so every WALL reads the same
 * (look.ts WALL BALANCE). A wall faces one of them, so its ribs get one light.
 * A roof faces UP and gets both, and their pulls across the ribs are almost
 * equal and opposite (along the eave: key 1.0 x 0.457, fill 0.766 x 0.633):
 * one lights the left flank of every rib, the other the right flank, and the
 * two cancel.
 *
 * The lights and the sheet profile stay exactly as they are. On the ROOF only,
 * each direct light shades the ribs from the key's side: its normal-map relief
 * is mirrored along whichever panel axis (u = across vertical ribs, v = across
 * horizontal ribs) it pulls against the key, so the key and the fill ADD.
 * The rib profile is symmetric (normalMaps ribProfile), so the mirrored relief
 * has the same slopes and the roof's average brightness — its color — does not
 * move; only the rib contrast comes back. Hemisphere + environment light are
 * untouched. Vertical-rib roofs work out their flip from this light too
 * (roofLitFromRight), so every light lights the ribs from the viewer's left.
 *
 * PAINTED roofs only. A Galvalume roof's ribs read through its metal
 * reflections (env + specular), and mirroring the fill's highlight softened
 * them in the 12-14c proof (horizontal ribs 0.9x): Galvalume gets the deeper
 * roof normalScale only, the stock shading, and its flip from both lights
 * (litFromRight) as before.
 */
export const ROOF_RIB_LIGHT: RibLight = ENHANCED_LOOK.key;

/**
 * The vertical-rib flip of a ROOF plane in `color`: a painted roof by the roof
 * rib light alone (see ROOF_RIB_LIGHT); a Galvalume roof (no rib light) by both
 * lights, as before 12-14c.
 */
export const roofLitFromRight = (outwardNormal: V3, uDir: V3, color: string): boolean =>
  resolvePaint(color).galvalume ? litFromRight(outwardNormal, uDir) : litFromRight(outwardNormal, uDir, [ROOF_RIB_LIGHT]);

/** three's stock directional-light call in lights_fragment_begin, and the roof's. */
export const RE_DIRECT_CALL = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
export const ROOF_RIB_RE_DIRECT_CALL = 'RE_Direct( directLight, geometryPosition, SS_RIB_N( directLight.direction ), geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';

/**
 * three's lights_fragment_begin chunk with the roof rib light: inside the
 * DIRECTIONAL-light loop only, each light uses the normal-mapped normal with
 * its relief (mapN, already x normalScale) mirrored along the tangent and / or
 * bitangent where that light lies on the other side from the rib light
 * (uniform ssRibKeyDir, world). The key itself gets the stock normal. Null
 * when three's chunk no longer has the expected shape (the caller then keeps
 * the stock shading; enhancedMaterials.test.ts fails loudly).
 */
export function roofRibLightsChunk(chunk: string): string | null {
  const start = chunk.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )');
  if (start < 0) return null;
  const call = chunk.indexOf(RE_DIRECT_CALL, start);
  const loopEnd = chunk.indexOf('#pragma unroll_loop_end', start);
  if (call < 0 || loopEnd < 0 || call > loopEnd) return null;
  const pre = [
    '// 12-14c roof rib light (enhanced/materials.ts roofRibLightsChunk)',
    'vec3 ssRibKeyView = normalize( ( viewMatrix * vec4( ssRibKeyDir, 0.0 ) ).xyz );',
    '#ifdef USE_NORMALMAP_TANGENTSPACE',
    'vec2 ssRibKeySide = vec2( dot( ssRibKeyView, tbn[ 0 ] ), dot( ssRibKeyView, tbn[ 1 ] ) );',
    '#define SS_RIB_N( L ) normalize( tbn * vec3( mapN.x * ( dot( L, tbn[ 0 ] ) * ssRibKeySide.x < 0.0 ? - 1.0 : 1.0 ), mapN.y * ( dot( L, tbn[ 1 ] ) * ssRibKeySide.y < 0.0 ? - 1.0 : 1.0 ), mapN.z ) )',
    '#else',
    '#define SS_RIB_N( L ) geometryNormal',
    '#endif',
    '',
  ].join('\n');
  return chunk.slice(0, start) + pre + chunk.slice(start, call) + ROOF_RIB_RE_DIRECT_CALL + chunk.slice(call + RE_DIRECT_CALL.length);
}

/** World direction toward the roof rib light (a directional light shines from its position toward its target, the origin). */
const roofRibDir = () => new THREE.Vector3(...ROOF_RIB_LIGHT.position).normalize();

/** Program cache key of the roof materials (one shared program variant). */
export const ROOF_RIB_PROGRAM_KEY = 'enhanced-roof-rib-light';

/** Hook the roof rib light into a roof material's shader (painted + Galvalume). */
function applyRoofRibLight(m: THREE.MeshStandardMaterial): void {
  m.onBeforeCompile = (shader) => {
    const chunk = roofRibLightsChunk(THREE.ShaderChunk.lights_fragment_begin);
    const inc = '#include <lights_fragment_begin>';
    if (!chunk || !shader.fragmentShader.includes(inc)) return;
    shader.uniforms.ssRibKeyDir = { value: roofRibDir() };
    // function replacer: the chunk text is inserted as-is (no $-pattern expansion)
    shader.fragmentShader = 'uniform vec3 ssRibKeyDir;\n' + shader.fragmentShader.replace(inc, () => chunk);
  };
  m.customProgramCacheKey = () => ROOF_RIB_PROGRAM_KEY;
}
