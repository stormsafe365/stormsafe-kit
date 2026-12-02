import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * 12-02a - "26GA included — CA order placed before 8/10/26 (no charge)" (owner 12/2/26, James Woods SS-2026-62516: his CA
 * order of 6/3/26 had 26GA walls + roof included, before CA's 8/10/26 change made 26GA a 10% upgrade on every CA order;
 * every revision since printed "29GA / 26GA roof"). Sheeting choice 'caincl': 26GA at $0, printed like the free 26GA,
 * offered ONLY on a reopened saved CA quote while its price holds (PriceLock.on).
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
type Opt = { hidden: boolean; disabled: boolean };
type Ctx = { ACTIVE_MFR: string; PriceLock: { on: boolean }; window: { PriceLock: { on: boolean } }; __bt: string;
  __su: { value: string; querySelector: (q: string) => Opt | null }; __opt: Opt; G: (id: string) => unknown; caIncl26?: () => boolean };
function make(mfr: string, on: boolean, bt: string, value: string): Ctx {
  const PL = { on };
  const opt: Opt = { hidden: true, disabled: true };
  const su = { value, querySelector: (q: string) => (q === 'option[value="caincl"]' ? opt : null) };
  const ctx: Ctx = { ACTIVE_MFR: mfr, PriceLock: PL, window: { PriceLock: PL }, __bt: bt, __su: su, __opt: opt,
    G: (id: string) => (id === 'sheeting-upgrade' ? su : id === 'btype' ? { value: bt } : null) };
  vm.createContext(ctx);
  vm.runInContext(['caInclOK', 'caIncl26'].map(grabFn).join(''), ctx);
  return ctx;
}
const run = (c: Ctx) => vm.runInContext('caIncl26()', c) as boolean;

describe("12-02a 'caincl': offered only on a reopened saved CA quote while its price holds", () => {
  it('CA + price lock on: offered, and a pick stays', () => {
    const c = make('CA', true, 'standard', 'caincl');
    expect(run(c)).toBe(true);
    expect(c.__su.value).toBe('caincl');
    expect(c.__opt).toEqual({ hidden: false, disabled: false });
  });
  it('carport and GCH CA quotes too', () => {
    for (const bt of ['carport', 'gch']) expect(run(make('CA', true, bt, 'caincl'))).toBe(true);
  });
  it('a new quote / Duplicate / "today\'s pricing" (lock off): hidden, a saved pick falls back to Standard', () => {
    const c = make('CA', false, 'standard', 'caincl');
    expect(run(c)).toBe(false);
    expect(c.__su.value).toBe('standard');
    expect(c.__opt).toEqual({ hidden: true, disabled: true });
  });
  it('CCI, wide span, free-standing lean-to: never', () => {
    for (const [m, bt] of [['CCI', 'standard'], ['CA', 'widespan'], ['CA', 'fslean']]) {
      const c = make(m, true, bt, 'caincl');
      expect(run(c)).toBe(false);
      expect(c.__su.value).toBe('standard');
      expect(c.__opt.disabled).toBe(true);
    }
  });
  it('Standard and the paid upgrade are left alone', () => {
    for (const v of ['standard', 'upgrade']) {
      const c = make('CA', true, 'standard', v);
      expect(run(c)).toBe(false);
      expect(c.__su.value).toBe(v);
      expect(c.__opt.hidden).toBe(false); // offered (lock on), not picked
    }
  });
});

describe('wired into the program', () => {
  it('the sheeting select has the choice, hidden + disabled until offered', () => {
    expect(html.split('<option value="caincl" hidden disabled>26GA included — CA order placed before 8/10/26 (no charge)</option>').length - 1).toBe(1);
  });
  it('rc(): free 26GA (no 10% line), the CCI auto-free branch never touches it', () => {
    expect(html).toContain("  var caIncl=caIncl26(); // 12-02a");
    expect(html).toContain("  var sheetFree=caIncl || (ACTIVE_MFR!=='CA' && thrPre>=(window._freeThresh||10000) && bt3!=='widespan' && bt3!=='fslean');");
    expect(html).toContain('  if(sheetFree && !caIncl){');
    expect(html).toContain("var sheetUpgrade=(!sheetFree && G('sheeting-upgrade').value==='upgrade' && bt3!=='widespan') ? thrPre*0.10 : 0;");
  });
  it('INPUT mode prints it as 26GA included too', () => {
    expect(html).toContain('preSheetSub:null, sheetFree:_caInclI, sheetUpgrade:0,');
    expect(html).toContain("(G('sheeting-upgrade')&&G('sheeting-upgrade').value==='upgrade')||_caInclI),");
  });
  it('quote PDF + contract spec box: "26-Gauge (Included)"; the Free Upgrade row follows T.sheetFree', () => {
    expect(html.split("((G('sheeting-upgrade').value==='upgrade'||G('sheeting-upgrade').value==='caincl')?(sheetFreeGA?'26-Gauge (Included)':'26-Gauge'):'29GA / 26GA roof')").length - 1).toBe(2);
    expect(html).toContain("if(sheetFreeP) rows+=row('26-Gauge Full Sheeting Upgrade — Free Upgrade ✓',null,null,0);");
    expect(html).toContain("if(sheetFreeP) row('26-Gauge Full Sheeting Upgrade — Free Upgrade ✓',null,null,0);");
  });
  it('a save records the pick (key only when picked)', () => {
    expect(html).toContain("var _suC=G('sheeting-upgrade'); if(_suC && _suC.value==='caincl') data.overrides.ca26Incl=1;");
  });
});
