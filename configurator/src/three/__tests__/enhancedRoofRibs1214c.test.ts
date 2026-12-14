import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ENHANCED_MATERIAL_PARAMS as P,
  RE_DIRECT_CALL,
  ROOF_RIB_LIGHT,
  ROOF_RIB_PROGRAM_KEY,
  ROOF_RIB_RE_DIRECT_CALL,
  disposeEnhancedMaterials,
  getEnhancedMaterial,
  litFromRight,
  roofLitFromRight,
  roofRibLightsChunk,
  type V3,
} from '../enhanced/materials';
import { ENHANCED_LOOK } from '../enhanced/look';
import { disposeEnhancedTextures, profileSlopes } from '../enhanced/normalMaps';
import { installFakeCanvas } from './fakeCanvas';

// 12-14c (owner 12/14/26: "the ribs are too faint and flat on the roof"):
// roof normalScale 1.2 + the roof rib light on PAINTED roofs (every direct light
// shades the roof ribs from the key's side; Galvalume: deeper ribs only).
// Lights, rib profile and walls unchanged.

beforeAll(() => {
  installFakeCanvas();
});
afterAll(() => {
  disposeEnhancedMaterials();
  disposeEnhancedTextures();
});

const count = (s: string, sub: string) => s.split(sub).length - 1;
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('roof rib light: the shader chunk', () => {
  const stock = THREE.ShaderChunk.lights_fragment_begin;
  const patched = roofRibLightsChunk(stock);

  it("matches three's lights_fragment_begin (fails loudly if a three upgrade changes it)", () => {
    expect(patched).not.toBeNull();
    // exactly ONE stock call replaced (the directional loop); point / spot / rect-area stay stock
    expect(count(stock, RE_DIRECT_CALL)).toBeGreaterThanOrEqual(2);
    expect(count(patched!, RE_DIRECT_CALL)).toBe(count(stock, RE_DIRECT_CALL) - 1);
    expect(count(patched!, ROOF_RIB_RE_DIRECT_CALL)).toBe(1);
    expect(count(patched!, 'RE_Direct_RectArea(')).toBe(count(stock, 'RE_Direct_RectArea('));
  });

  it('the replaced call sits inside the DIRECTIONAL loop, the setup just before it', () => {
    const dir = patched!.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )');
    const end = patched!.indexOf('#pragma unroll_loop_end', dir);
    const call = patched!.indexOf(ROOF_RIB_RE_DIRECT_CALL);
    expect(dir).toBeGreaterThan(0);
    expect(call).toBeGreaterThan(dir);
    expect(call).toBeLessThan(end);
    const setup = patched!.indexOf('#define SS_RIB_N( L ) normalize( tbn * vec3(');
    expect(setup).toBeGreaterThan(0);
    expect(setup).toBeLessThan(dir);
    // without a tangent-space normal map the macro is the stock normal
    expect(patched).toContain('#define SS_RIB_N( L ) geometryNormal');
  });

  it('an unexpected chunk shape returns null (the caller keeps the stock shading)', () => {
    expect(roofRibLightsChunk('void main() {}')).toBeNull();
    expect(roofRibLightsChunk(stock.replace(RE_DIRECT_CALL, '').split(RE_DIRECT_CALL).join(''))).toBeNull();
  });
});

describe('roof rib light: the materials', () => {
  const shaderOf = (m: THREE.Material) => {
    const sh = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    m.onBeforeCompile(sh as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as unknown as THREE.WebGLRenderer);
    return sh;
  };

  it('every PAINTED roof material (vertical + horizontal, flipped or not) gets it', () => {
    for (const color of ['#D8D7D5', '#4E4943', '#1A1917', '#91351E', '#615B5D']) {
      for (const orientation of ['vertical', 'horizontal'] as const) {
        for (const flipX of [false, true]) {
          const m = getEnhancedMaterial({ surface: 'roof', color, orientation, flipX });
          expect(m.customProgramCacheKey()).toBe(ROOF_RIB_PROGRAM_KEY);
          const sh = shaderOf(m);
          expect(sh.fragmentShader.startsWith('uniform vec3 ssRibKeyDir;\n')).toBe(true);
          expect(sh.fragmentShader).not.toContain('#include <lights_fragment_begin>');
          expect(count(sh.fragmentShader, ROOF_RIB_RE_DIRECT_CALL)).toBe(1);
          const d = sh.uniforms.ssRibKeyDir.value as THREE.Vector3;
          const k = unit(ENHANCED_LOOK.key.position);
          expect([d.x, d.y, d.z].map((v) => +v.toFixed(12))).toEqual(k.map((v) => +v.toFixed(12)));
          expect(Math.abs(m.normalScale.x)).toBeCloseTo(1.2, 12);
          expect(m.normalScale.x < 0).toBe(flipX);
          expect(m.normalScale.y).toBeCloseTo(1.2, 12);
        }
      }
    }
  });

  it('Galvalume roofs (every Galvalume hex + the code) keep the stock shading: deeper ribs only, metal finish', () => {
    for (const color of ['#B8BDC2', '#B9BCBB', 'GALVALUME']) {
      for (const orientation of ['vertical', 'horizontal'] as const) {
        for (const flipX of [false, true]) {
          const m = getEnhancedMaterial({ surface: 'roof', color, orientation, flipX }) as THREE.MeshStandardMaterial;
          expect(m.name).toContain('|galv|');
          expect(m.customProgramCacheKey()).not.toBe(ROOF_RIB_PROGRAM_KEY);
          expect(shaderOf(m).fragmentShader).toContain('#include <lights_fragment_begin>');
          expect([m.metalness, m.roughness, m.envMapIntensity]).toEqual([0.85, 0.3, 0.9]);
          expect(Math.abs(m.normalScale.x)).toBeCloseTo(1.2, 12);
          expect(m.normalScale.x < 0).toBe(flipX);
        }
      }
    }
  });

  it('the rib light is the key; Galvalume keeps its metal finish, painted roofs their satin', () => {
    expect(ROOF_RIB_LIGHT).toBe(ENHANCED_LOOK.key);
    expect(P.roof.normalScale).toBe(1.2);
    expect(P.roof.painted).toEqual({ metalness: 0.04, roughness: 0.82, envMapIntensity: 0.08 });
    expect(P.roof.galvalume).toEqual({ metalness: 0.85, roughness: 0.3, envMapIntensity: 0.9 });
    expect(P.roof.paintedColorScale).toBe(0.8);
    const g = getEnhancedMaterial({ surface: 'roof', color: '#B8BDC2', orientation: 'vertical' });
    expect([g.metalness, g.roughness, g.envMapIntensity]).toEqual([0.85, 0.3, 0.9]);
  });

  it('walls, wainscot, trim and the roof underside are NOT touched (stock shader, wall scales as before)', () => {
    const w = getEnhancedMaterial({ surface: 'wall', color: '#D8D7D5', orientation: 'vertical' });
    const lap = getEnhancedMaterial({ surface: 'wall', color: '#D8D7D5', orientation: 'lap' });
    const t = getEnhancedMaterial({ surface: 'trim', color: '#D8D7D5' });
    const back = getEnhancedMaterial({ surface: 'panelBack', part: 'roof', ribs: 'roof-vertical' });
    for (const m of [w, lap, t, back]) {
      expect(m.customProgramCacheKey()).not.toBe(ROOF_RIB_PROGRAM_KEY);
      expect(shaderOf(m).fragmentShader).toContain('#include <lights_fragment_begin>');
    }
    expect(w.normalScale.x).toBeCloseTo(0.9, 12);
    expect(lap.normalScale.x).toBeCloseTo(0.7, 12);
    expect(P.wall.normalScale).toBe(0.9);
  });
});

describe('roof rib light: the shading math (key + fill, Lambert, 3:12 - 6:12, both roof planes)', () => {
  const lights = [ENHANCED_LOOK.key, ENHANCED_LOOK.fill];
  const K = unit(ROOF_RIB_LIGHT.position);
  // The sheet's real slopes x the roof normalScale; u-map for vertical ribs, v-map for horizontal.
  const slopesOf = (kind: 'roof-vertical' | 'roof-horizontal') => Array.from(profileSlopes(kind, 512), (s) => s * P.roof.normalScale);
  /** Diffuse light on one texel: tilt the plane normal by slope s along axis A (mirrored per light when `mirror`). */
  const shade = (n: V3, A: V3, s: number, mirror: boolean) => {
    let total = 0;
    for (const l of lights) {
      const L = unit(l.position);
      const sign = mirror && dot(L, A) * dot(K, A) < 0 ? -1 : 1;
      const N = unit([n[0] - s * sign * A[0], n[1] - s * sign * A[1], n[2] - s * sign * A[2]]);
      total += l.intensity * Math.max(0, dot(N, L));
    }
    return total;
  };
  const planes = [3, 4, 5, 6].flatMap((rise) => {
    const p = Math.atan(rise / 12);
    return [1, -1].map((side) => {
      const n: V3 = [side * Math.sin(p), Math.cos(p), 0];
      return { rise, side, n, along: [0, 0, 1] as V3, down: [side * Math.cos(p), -Math.sin(p), 0] as V3 };
    });
  });

  it("the mirrored relief has the same slopes, so the roof's average brightness (its color) does not change", () => {
    for (const kind of ['roof-vertical', 'roof-horizontal'] as const) {
      const s = slopesOf(kind);
      const a = [...s].sort((x, y) => x - y);
      const b = s.map((x) => -x).sort((x, y) => x - y);
      for (let i = 0; i < a.length; i++) expect(a[i]).toBeCloseTo(b[i], 9);
      for (const pl of planes) {
        const A = kind === 'roof-vertical' ? pl.along : pl.down;
        const avg = (mirror: boolean) => s.reduce((t, x) => t + shade(pl.n, A, x, mirror), 0) / s.length;
        expect(avg(true)).toBeCloseTo(avg(false), 9);
      }
    }
  });

  it('vertical ribs: the stock key + fill nearly cancel; with the rib light they read at least 3x stronger', () => {
    const s = slopesOf('roof-vertical');
    for (const pl of planes) {
      const contrast = (mirror: boolean) => s.reduce((t, x) => t + Math.abs(shade(pl.n, pl.along, x, mirror) - shade(pl.n, pl.along, -x, mirror)), 0) / s.length;
      expect(contrast(true)).toBeGreaterThan(3 * contrast(false));
    }
  });

  it('horizontal ribs: never weaker than before', () => {
    const s = slopesOf('roof-horizontal');
    for (const pl of planes) {
      const contrast = (mirror: boolean) => s.reduce((t, x) => t + Math.abs(shade(pl.n, pl.down, x, mirror) - shade(pl.n, pl.down, -x, mirror)), 0) / s.length;
      expect(contrast(true)).toBeGreaterThanOrEqual(contrast(false) - 1e-12);
    }
  });
});

describe('roof vertical-rib flip (roofLitFromRight)', () => {
  const PAINT = '#4E4943';
  it('painted: decided by the key alone; same answer as before on 3:12 - 5:12, both roof planes', () => {
    for (const rise of [3, 4, 5, 6]) {
      const p = Math.atan(rise / 12);
      for (const side of [1, -1]) {
        const n: V3 = [side * Math.sin(p), Math.cos(p), 0];
        for (const u of [[0, 0, 1], [0, 0, -1]] as V3[]) {
          expect(roofLitFromRight(n, u, PAINT)).toBe(litFromRight(n, u, [ENHANCED_LOOK.key]));
          if (rise <= 5) expect(roofLitFromRight(n, u, PAINT)).toBe(litFromRight(n, u));
        }
      }
    }
  });

  it('6:12, the plane that faces the fill: the key now decides (was the fill), so key + fill light the same flank', () => {
    const p = Math.atan(6 / 12);
    const n: V3 = [-Math.sin(p), Math.cos(p), 0];
    const u: V3 = [0, 0, 1];
    expect(roofLitFromRight(n, u, PAINT)).toBe(!litFromRight(n, u));
  });

  it('Galvalume: both lights decide, exactly as before 12-14c (3:12 - 6:12, both planes)', () => {
    for (const color of ['#B8BDC2', '#B9BCBB', 'GALVALUME']) {
      for (const rise of [3, 4, 5, 6]) {
        const p = Math.atan(rise / 12);
        for (const side of [1, -1]) {
          const n: V3 = [side * Math.sin(p), Math.cos(p), 0];
          for (const u of [[0, 0, 1], [0, 0, -1]] as V3[]) expect(roofLitFromRight(n, u, color)).toBe(litFromRight(n, u));
        }
      }
    }
  });
});
