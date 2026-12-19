import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

/**
 * 12-19a - the lean-to description line names its gauge (owner 12/19/26: "yes add 12 GA to the lean-to line").
 * " | 12 GA" is appended to the lean-to line on the quote PDF, the contract and the text quote EXACTLY when that lean-to's
 * 12-gauge framing is charged - the same test as the "Lean-To: 12-Gauge Framing" row printed under it. Text only.
 */
const html = readFileSync(fileURLToPath(new URL('../../../public/quote-builder.html', import.meta.url)), 'utf8');
const fnLine = /\nfunction _lt12GaTag\(T, el, free\)\{[^\n]*\n/.exec(html);
if (!fnLine) throw new Error('no _lt12GaTag');

const ctx: Record<string, unknown> = {};
vm.createContext(ctx);
// cci12GALeanOf stub: the lean-to's 12 gauge $ (0 = not charged), carried on the fake entry
vm.runInContext(fnLine[0] + 'function cci12GALeanOf(el){ return el.g12; }\n', ctx);
const tag = (T: unknown, g12: number, free: boolean) =>
  vm.runInContext(`_lt12GaTag(${JSON.stringify(T)}, { g12: ${g12} }, ${free})`, ctx) as string;

describe('12-19a lean-to 12 GA label', () => {
  it('CCI attached lean-to on a 12-gauge main (its 12 gauge charged) -> " | 12 GA"', () => {
    expect(tag({ ga12Lean: 210 }, 210, false)).toBe(' | 12 GA');
  });
  it('no tag when the lean-to 12 gauge is not charged', () => {
    expect(tag({ ga12Lean: 0 }, 210, false)).toBe(''); // 14-gauge main / CA: ga12Lean 0
    expect(tag({ ga12Lean: 210 }, 0, false)).toBe(''); // this lean-to not sized (its own 12 gauge 0) - 2 leans, only one charged
    expect(tag({ ga12Lean: 210 }, 210, true)).toBe(''); // free-standing lean-to card
    expect(tag(null, 210, false)).toBe(''); // no totals
  });
  it('the tag goes on the quote, contract and text-quote lean-to lines only - never into an amount', () => {
    const uses = html.split('_lt12GaTag(').length - 1;
    expect(uses).toBe(4); // the definition + 3 lines
    expect(html.split('+ltPitch3+" Pitch"+_lt12GaTag(T,el,ltIsFree),null,null,_luJ.bp);').length - 1).toBe(2);
    expect(html.includes("_ltWrapTxt(el).replace(/^, /,' \\u2014 ')+_lt12GaTag(T,el,ltFree));")).toBe(true);
  });
});
