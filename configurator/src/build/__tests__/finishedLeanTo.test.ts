import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * 12-16a - lean-to Sides & Ends "Finished - Framed Openings" (owner 12/16/26): front + back Gable Only, outer side wall
 * Closed, N equal framed openings along the outer side wall, 2' before / between / after, 2' header. It is a shortcut over
 * what exists: a CUSTOM lean-to with one managed Custom Frame Out row sized W = (L - 2(N+1)) / N, H = low leg - 2, qty N,
 * Auto-spaced (the program's equal gaps = exactly 2'). No price rule of its own. This test pins the sizing / validation.
 */
const html = readFileSync(fileURLToPath(new URL('../../../public/quote-builder.html', import.meta.url)), 'utf8');
function matchEnd(from: number): number {
  let depth = 0;
  let inStr: string | null = null;
  let j = html.indexOf('{', from);
  for (; j < html.length; j++) {
    const c = html[j];
    if (inStr) {
      if (c === '\\') { j++; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'") { inStr = c; continue; }
    if (c === '/' && html[j + 1] === '/') { j = html.indexOf('\n', j); continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) break; }
  }
  return j;
}
function grabFn(name: string): string {
  const m = new RegExp('\\nfunction ' + name + '\\s*\\(').exec(html);
  if (!m) throw new Error('no function ' + name);
  return html.slice(m.index + 1, matchEnd(m.index + 1) + 1) + '\n';
}
const constLine = /\nvar LT_FIN_GAP=[^\n]*\n/.exec(html);
if (!constLine) throw new Error('no LT_FIN constants');

const ctx: Record<string, unknown> = {};
vm.createContext(ctx);
vm.runInContext(
  constLine[0] + ['_dimFtIn', '_dim8', 'ltFinCalc'].map(grabFn).join('') +
    // a lean-to entry: length + low leg (getLTDims reads .ltw / .ltst / .lth)
    'function getLTDims(el){ return { w: 12, h: parseFloat(el.low) }; }\n' +
    'function lt(len, low){ return { low: low, querySelector: function (s) { return s === ".ltl2" ? { value: String(len) } : null; } }; }\n' +
    'function calc(len, low, n){ var c = ltFinCalc(lt(len, low), n); return { w: c.w, h: c.h, fits: c.fits, issue: c.issue }; }\n',
  ctx,
);
const calc = (len: number | string, low: number, n: number) => vm.runInContext(`calc(${JSON.stringify(len)}, ${low}, ${n})`, ctx) as { w: number; h: number; fits: boolean; issue: string };

describe('12-16a Finished - Framed Openings sizing', () => {
  it("the owner's example: 12x50 lean-to, 10' low leg, 4 openings = four 10' x 8'", () => {
    expect(calc(50, 10, 4)).toEqual({ w: 10, h: 8, fits: true, issue: '' });
  });
  it('W = (L - 2(N+1)) / N, H = low leg - 2, on the 1/8" grid rounded down', () => {
    expect(calc(50, 10, 3)).toMatchObject({ w: 14, h: 8 }); // (50 - 8) / 3
    expect(calc(40, 10, 4)).toMatchObject({ w: 7.5, h: 8 }); // (40 - 10) / 4
    expect(calc(45, 10, 4)).toMatchObject({ w: 8.75, h: 8 }); // on the 1/8" grid as is
    expect(calc(50, 10, 7)).toMatchObject({ w: 4.75, h: 8 }); // (50 - 16) / 7 = 4.857 -> 4' 9" (down)
    expect(calc(50, 12, 4)).toMatchObject({ w: 10, h: 10 });
    expect(calc(30, 9, 2)).toMatchObject({ w: 12, h: 7 });
  });
  it('the 2 ft gaps never shrink: width is floored to the grid', () => {
    const c = calc(50, 10, 7);
    expect(c.w * 7 + 2 * 8).toBeLessThanOrEqual(50);
  });
  it("too many openings (under 3' each) does not fit and says so", () => {
    const c = calc(12, 10, 3);
    expect(c.fits).toBe(false);
    expect(c.issue).toMatch(/smallest framed opening is 3'/);
    expect(calc(50, 10, 10).fits).toBe(false); // 2'10" each
  });
  it("too few openings (over 20' each, the widest the program prices) does not fit", () => {
    const c = calc(50, 10, 2);
    expect(c.fits).toBe(false);
    expect(c.issue).toMatch(/widest framed opening the program prices is 20'/);
    expect(calc(50, 10, 1).fits).toBe(false);
  });
  it('no length yet / a low leg with no room under the header', () => {
    expect(calc('', 10, 2).issue).toMatch(/length first/);
    expect(calc(30, 2, 2).issue).toMatch(/low leg/i);
  });
  it('the counts that fit a 50 ft lean-to are 3..9', () => {
    const fits = [];
    for (let n = 1; n <= 24; n++) if (calc(50, 10, n).fits) fits.push(n);
    expect(fits).toEqual([3, 4, 5, 6, 7, 8, 9]);
  });
});
