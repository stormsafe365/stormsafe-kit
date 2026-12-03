import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * 12-03a - lean-to "Starts At" from the front OR the back (owner 12/3/26, Kevin Marks 30x85x16 GCH: 60' enclosed at the
 * back + 25' open at the front, a 12x60 Left Eave lean-to that has to line up with the enclosed part - she had to work out
 * 85-60=25 herself). The row = typed number (.ltoff-in) + pick (.ltoff-ref: front / back). The hidden .ltoff stays THE
 * number every reader uses (from the front / from your-left corner); "from the back" re-derives it on every pass.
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
type F = { value: string };
type Sel = F & { options: { text: string }[] };
type LT = { inp: F; off: F; ref: Sel; lts: F; ltl2: F; querySelector: (q: string) => unknown };
function lean(side: string, ll: string, ref: 'front' | 'back', typed: string, off = ''): LT {
  const o: LT = {
    inp: { value: typed }, off: { value: off }, lts: { value: side }, ltl2: { value: ll },
    ref: { value: ref, options: [{ text: 'from the front' }, { text: 'from the back' }] },
    querySelector(q: string) {
      return ({ '.ltoff-in': o.inp, '.ltoff': o.off, '.ltoff-ref': o.ref, '.lts': o.lts, '.ltl2': o.ltl2 } as Record<string, unknown>)[q] ?? null;
    },
  };
  return o;
}
function make(W: string, L: string) {
  const dims: Record<string, F> = { bw: { value: W }, bl: { value: L } };
  const ctx: Record<string, unknown> = { G: (id: string) => dims[id] ?? null, __dims: dims };
  vm.createContext(ctx);
  vm.runInContext(grabFn('ltOffSync'), ctx);
  return { sync: (el: LT) => (ctx.ltOffSync as (e: LT) => void)(el), dims };
}

describe('12-03a ltOffSync: "from the back" re-derives the from-front number', () => {
  it("Kevin: 85' building, 12x60 Left Eave lean-to, from the back 0 -> starts 25' from the front (25'-85')", () => {
    const k = make('30', '85');
    const el = lean('Left Eave', '60', 'back', '0');
    k.sync(el);
    expect(el.off.value).toBe('25');
    el.inp.value = ''; k.sync(el); expect(el.off.value).toBe('25'); // blank = 0 = at the back corner
    el.inp.value = '5'; k.sync(el); expect(el.off.value).toBe('20');
  });
  it('stays at the back when the building or the lean-to length changes', () => {
    const k = make('30', '85');
    const el = lean('Right Eave', '60', 'back', '0');
    k.sync(el); expect(el.off.value).toBe('25');
    k.dims.bl.value = '100'; k.sync(el); expect(el.off.value).toBe('40');
    el.ltl2.value = '40'; k.sync(el); expect(el.off.value).toBe('60');
  });
  it('never below 0: a lean-to as long as the wall, or typed past the front', () => {
    const k = make('30', '85');
    const full = lean('Left Eave', '85', 'back', '0'); k.sync(full); expect(full.off.value).toBe('0');
    const longer = lean('Left Eave', '90', 'back', '0'); k.sync(longer); expect(longer.off.value).toBe('0');
    const past = lean('Left Eave', '60', 'back', '40'); k.sync(past); expect(past.off.value).toBe('0');
  });
  it('"from the front" copies the typed number exactly as typed (older saves reopen identical)', () => {
    const k = make('30', '85');
    for (const t of ['', '0', '25', '7.5', '12.3333']) {
      const el = lean('Left Eave', '60', 'front', t, 'stale');
      k.sync(el);
      expect(el.off.value).toBe(t);
    }
  });
  it('gable lean-to: from your right corner, measured across the width; labels follow the side', () => {
    const k = make('30', '85');
    const g = lean('Back Gable', '20', 'back', '0');
    k.sync(g);
    expect(g.off.value).toBe('10');
    expect(g.ref.options.map((o) => o.text)).toEqual(['from your left corner', 'from your right corner']);
    g.lts.value = 'Left Eave'; k.sync(g);
    expect(g.off.value).toBe('65'); // the side changed to an eave: 85 - 20
    expect(g.ref.options.map((o) => o.text)).toEqual(['from the front', 'from the back']);
  });
});

describe('12-03a wiring', () => {
  it('rc() re-derives first (before Input mode returns)', () => {
    const rc = grabFn('rc');
    const at = rc.indexOf('ltOffSyncAll()');
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(rc.indexOf('if(INPUT_MODE)'));
  });
  it('the row: typed number + front/back pick + the hidden canonical .ltoff', () => {
    expect(html).toContain('<label>Starts At (ft)</label>');
    expect(html).toContain('<option value="front">from the front</option><option value="back">from the back</option>');
    expect(html).toContain('<input type="number" class="ltoff" min="0" step="1" tabindex="-1" aria-hidden="true" style="display:none">');
    expect(html.split('class="ltoff-in"').length - 1).toBe(1);
  });
  it('every reader still reads .ltoff', () => {
    expect(html.split("querySelector('.ltoff')").length - 1).toBe(5); // wraps, _dimLeanTos, floor plan + the sync + restore
    expect(html).toContain("var SIZE=['.lt-type','.ltw','.ltl2','.ltoff','.lth','.lt-tall-h','.ltp'];");
    expect(html).toContain("set('.ltoff',0); set('.ltoff-in',0);");
  });
  it('save: the pick + typed number only when "from the back"; restore: no pick = from the front', () => {
    expect(html).toContain("if(_lrS&&_lrS.value==='back'){ d['ltoff-ref']='back'; d['ltoff-in']=(el.querySelector('.ltoff-in')||{}).value||''; }");
    expect(html).toContain("var _lrB=(d['ltoff-ref']==='back' && d['ltoff-in']!==undefined)");
    expect(html).toContain("if(_lrR) _lrR.value=_lrB?'back':'front';");
  });
  it('the wrap undo puts the typed number + pick back, and re-places before its check', () => {
    expect(html).toContain("var LT_WRAP_SNAP=['.lts','.lt-type','.ltw','.ltl2','.ltoff','.lth','.ltp','.ltoff-in','.ltoff-ref'];");
    const g = grabFn('ltWrapGuard');
    expect(g.indexOf('ltOffSync(el)')).toBeGreaterThan(0);
    expect(g.indexOf('ltOffSync(el)')).toBeLessThan(g.indexOf('ltWraps()'));
  });
});
