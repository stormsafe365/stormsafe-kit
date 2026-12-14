import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { BARE_GALVALUME_HEX, COLOR_SWATCHES, GALVALUME_HEXES, isMetallic, swatchHex } from "@/config/colors";
import { resolvePaint } from "@/three/enhanced/materials";

/**
 * 12-14a (owner 12/14/26, a CCI Quaker Gray building that read olive / brown: "match the CCI chart- ALL COLORS NEED TO
 * MATCH / ours are off. not good"). Every building + roll-up door color hex = the manufacturer's own chart:
 *   CCI: COLOR CHART.png (a photo) - each chip: the brightest + darkest 20% of its pixels dropped (rib highlights /
 *        shadows), then the median per channel. Sandstone and Pebble Beige are the same color there (one blue step apart).
 *   CA:  Master Price Book 7/16/26 p23 (building) / p22 (doors), flat swatches, interior median.
 * Names, codes and prices unchanged. Saved quotes store the hex: COLOR_LEGACY_HEX turns every older hex into today's
 * hex of the SAME color, per manufacturer (CA's old Galvalume / Black hexes were also CCI's pre-8/25 ones).
 * 12-14b (owner: "GALVALUME ... IS SHINY AND REFLECTIVE SILVER"): Galvalume is NOT sampled (no photo or print shows bare
 * metal): one silver for every maker (CCI, CA, CA AG door) = #B8BDC2, and the 3D draws every Galvalume hex as metal.
 */
const html = readFileSync(fileURLToPath(new URL("../../../public/quote-builder.html", import.meta.url)), "utf8");
// [name, hex before 12-14a, hex now]
const CCI = [
  ["White", "#F2F1EA", "#D8D7D5"], // 12-14b owner pick: between the chip median and its bright band
  ["Galvalume", "#B9BCBB", "#B8BDC2"],
  ["Black", "#1D1E20", "#1A1917"],
  ["Quaker Gray", "#57534A", "#4E4943"],
  ["Pewter Gray", "#8A8A88", "#8B837C"],
  ["Earth Brown", "#74472A", "#614434"],
  ["Evergreen", "#2C5745", "#374B3C"],
  ["Slate Blue", "#4A7191", "#4A6273"],
  ["King Blue", "#2591CE", "#3A82AF"],
  ["Cardinal Red", "#D8291D", "#C62B1D"],
  ["Barn Red", "#A63A20", "#91351E"],
  ["Merlot", "#5C2320", "#711C1E"],
  ["Burgundy", "#46201F", "#3B1D1A"],
  ["Tan", "#B18F6C", "#A18467"],
  ["Clay", "#A8977E", "#9B8974"],
  ["Sandstone", "#D2C4A0", "#CCBC9E"],
  ["Pebble Beige", "#DBD1B0", "#CCBC9F"],
];
const CA = [
  ["Charcoal", "#6B6360", "#615B5D"],
  ["Light Gray", "#9EA5A8", "#9997A0"],
  ["Black", "#1A1A1A", "#0E0F10"],
  ["Cocoa Brown", "#5C3A2E", "#61443F"],
  ["Light Stone", "#C9B99A", "#C9B6AA"],
  ["Ivory", "#EDD5C0", "#E7CCBD"],
  ["Sahara Tan", "#B8956A", "#B59480"],
  ["Clay", "#9E8880", "#968883"],
  ["Hawaiian Blue", "#3A6B8A", "#496D83"],
  ["Barn Red", "#7D3030", "#873F39"],
  ["Bright White", "#DDDDE8", "#D5D0D7"],
  ["Arctic White", "#CFD0C6", "#CFD0C6"],
  ["Ivy Green", "#1E4D3A", "#1A4339"],
  ["Bright Red", "#BC1E2D", "#9E282A"],
  ["Burnished Slate", "#555A4A", "#5A534D"],
  ["Galvalume", "#B8BDC2", "#B8BDC2"],
  ["Burgundy", "#4A1E2A", "#58353B"],
  ["Copper Penny", "#C47F2A", "#B87333"],
];
const CA_DOOR = [
  ["white", "#F2F1EA", "#F2F1EA"],
  ["satinWhite", "#CDD2CD", "#EBEAE0"],
  ["bronze", "#71685E", "#575046"],
  ["cedarRed", "#84433A", "#7C4133"],
  ["continentalBrown", "#54231C", "#4B3C30"],
  ["desertSand", "#A98F6C", "#CBB994"],
  ["desertTan", "#D1C9AD", "#B39D75"],
  ["highGlossWhite", "#F7F7F2", "#F4F3EE"],
  ["forestGreen", "#11492B", "#2E4438"],
  ["lightStone", "#C2BFAD", "#CAC0A6"],
  ["sandstone", "#B8B0A1", "#D3C7A9"],
  ["silhouetteGray", "#85857D", "#7C7F82"],
  ["agGalvalume", "#B8BDC2", "#B8BDC2"],
  ["coalBlack", "#15171A", "#1A1B1D"],
];
const CCI_DOOR = [
  ["white", "#F4F1EC", "#D8D7D6"],
  ["earthBrown", "#4F3A2E", "#614435"],
  ["evergreen", "#1F4231", "#374B3D"],
  ["pewterGray", "#7A7D7F", "#8B837D"],
  ["barnRed", "#A2392B", "#91351F"],
  ["pebbleBeige", "#D6C8A5", "#CCBCA0"],
  ["black", "#1A1A1A", "#1A1918"],
  ["kingBlue", "#1B7AB4", "#3A82B0"],
  ["cardinalRed", "#D62A1F", "#C62B1E"],
  ["burgundy", "#4B1A23", "#3B1D1B"],
  ["clay", "#A99172", "#9B8975"],
  ["tan", "#B7986A", "#A18468"],
  ["sandstone", "#CCBC9D", "#CCBC9C"],
  ["slateBlue", "#3A5E7A", "#4A6274"],
  ["quakerGray", "#52524F", "#4E4944"],
  ["merlot", "#5D2A2E", "#711C1F"],
];
// [name, CCI hex before 8/25/26]
const CCI_PRE825 = [
  ["White", "#F4F1EC"],
  ["Galvalume", "#B8BDC2"],
  ["Black", "#1A1A1A"],
  ["Quaker Gray", "#52524F"],
  ["Pewter Gray", "#7A7D7F"],
  ["Earth Brown", "#4F3A2E"],
  ["Evergreen", "#1F4231"],
  ["Slate Blue", "#3A5E7A"],
  ["King Blue", "#1B7AB4"],
  ["Cardinal Red", "#D62A1F"],
  ["Barn Red", "#A2392B"],
  ["Merlot", "#5D2A2E"],
  ["Burgundy", "#4B1A23"],
  ["Tan", "#B7986A"],
  ["Clay", "#A99172"],
  ["Sandstone", "#CCBC9D"],
  ["Pebble Beige", "#D6C8A5"],
];
const blockAfter = (mark: string, open: string, from = 0) => { const i = html.indexOf(mark, from); expect(i).toBeGreaterThan(-1); const a = html.indexOf(open, i); return html.slice(a, html.indexOf("]", a)); };
const hexOf = (b: string, n: string) => { const m = new RegExp("n:'" + n.replace(/[()]/g, "\\$&") + "'[^}]*h:'(#[0-9A-F]{6})'").exec(b); return m && m[1]; };
const doorHex = (b: string, v: string) => { const m = new RegExp("v:'" + v + "'[^}]*hex:'(#[0-9A-F]{6})'").exec(b); return m && m[1]; };

describe("the program palettes = the manufacturer charts", () => {
  const ca = blockAfter("Building color palette (CA codes)", "colors: [");
  const cci = blockAfter("Building color palette (per CCI color chart)", "colors: [");
  const fb = blockAfter("var COLORS = [", "[");
  const r1 = html.indexOf("rudColors: ["), r2 = html.indexOf("rudColors: [", r1 + 5);
  const caD = html.slice(r1, html.indexOf("],", r1)), cciD = html.slice(r2, html.indexOf("],", r2));
  it("CCI building colors", () => { for (const [n, , h] of CCI) expect(hexOf(cci, n), n).toBe(h); });
  it("CA building colors (+ the fallback list)", () => { for (const [n, , h] of CA) { expect(hexOf(ca, n), n).toBe(h); if (n !== "Arctic White") expect(hexOf(fb, n), n).toBe(h); } });
  it("roll-up door colors (CA chart p22; CCI = its building chart, one blue step off)", () => {
    for (const [v, , h] of CA_DOOR) expect(doorHex(caD, v), v).toBe(h);
    for (const [v, , h] of CCI_DOOR) expect(doorHex(cciD, v), v).toBe(h);
  });
  it("no older hex is left in a palette (the CA door White is on no chart: kept)", () => {
    const pal = [ca, cci, fb].join("\n").toUpperCase(), door = [caD, cciD].join("\n").toUpperCase();
    for (const [n, o, h] of [...CCI, ...CA]) if (o !== h) expect(pal.includes("'" + o + "'"), n + " " + o).toBe(false);
    for (const [v, o, h] of [...CA_DOOR, ...CCI_DOOR]) if (o !== h) expect(door.includes("'" + o + "'"), v + " " + o).toBe(false);
  });
  it("every hex is unique across the building palettes, door palettes and print panels (Galvalume: ONE hex for all)", () => {
    const rows = [...CCI, ...CA, ...CA_DOOR, ...CCI_DOOR], isG = (r: string[]) => /galvalume/i.test(r[0]);
    const galv = new Set(rows.filter(isG).map((r) => r[2]));
    expect([...galv]).toEqual(["#B8BDC2"]);
    expect(rows.filter(isG)).toHaveLength(3); // CCI, CA, CA AG door
    const all = rows.filter((r) => !isG(r)).map((r) => r[2]).concat(["#46443F", "#B0A183", "#7A6046", "#A8A69E", "#B8BDC2"]);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("saved quotes keep their color name (COLOR_LEGACY_HEX)", () => {
  const a = html.indexOf("var COLOR_LEGACY_HEX = {"), b = html.indexOf("var COLOR_SWITCH_KEEP", a);
  const code = html.slice(a, html.indexOf("\n", b));
  const ctx: Record<string, unknown> = {};
  vm.createContext(ctx);
  vm.runInContext(code + "\nthis.legacyColorHex = legacyColorHex; this.M = COLOR_LEGACY_HEX; this.K = COLOR_SWITCH_KEEP; this.C = CCI_LEGACY_HEX;", ctx);
  const L = (mfr: string, h: string) => { ctx.ACTIVE_MFR = mfr; return (ctx.legacyColorHex as (h: string) => string | null)(h); };
  it("CCI: before 12/14 and before 8/25 -> today's hex of the same name", () => {
    for (const [n, o, h] of CCI) { expect(L("CCI", o), n).toBe(h); expect(L("CCI", o.toLowerCase()), n).toBe(h); expect(L("CCI", h), n).toBe(null); }
    for (const [n, o] of CCI_PRE825) { const h = CCI.find((r) => r[0] === n)![2]; expect(L("CCI", o), n).toBe(o === h ? null : h); } // Galvalume: today's hex again
  });
  it("CA: before 12/14 -> today's hex of the same name; the CCI map never moves a CA color", () => {
    for (const [n, o, h] of CA) { if (o === h) { expect(L("CA", o)).toBe(null); continue; } expect(L("CA", o), n).toBe(h); expect(L("CA", h), n).toBe(null); }
    expect(L("CA", "#B8BDC2")).toBe(null); // Galvalume: unchanged (12-14b)
    expect(L("CCI", "#B9BCBB")).toBe("#B8BDC2"); // CCI Galvalume 8/25 -> the one silver
    expect(L("CA", "#1A1A1A")).toBe(CA.find((r) => r[0] === "Black")![2]);
  });
  it("CCI_LEGACY_HEX (the old name) is the CCI map; TBD / blank are no colors", () => {
    expect(ctx.C).toBe((ctx.M as Record<string, unknown>).CCI);
    expect(L("CCI", "TBD")).toBe(null); expect(L("CA", "")).toBe(null);
  });
  it("a CA -> CCI switch keeps Black (by the map) and Galvalume (the same hex for both makers)", () => {
    expect(CA.find((r) => r[0] === "Galvalume")![2]).toBe(CCI.find((r) => r[0] === "Galvalume")![2]);
    expect((ctx.K as Record<string, Record<string, string>>).CCI).toEqual({ [CA.find((r) => r[0] === "Black")![2]]: CCI.find((r) => r[0] === "Black")![2] });
  });
  it("the readers use it: the restore, the dropdown rebuild, the price-lock tripwire", () => {
    expect(html).toContain("if(el.tagName==='SELECT' && el.value!==String(f[id]) && legacyColorHex(f[id])) el.value=legacyColorHex(f[id]);");
    expect(html).toContain("var _lh=(typeof legacyColorHex==='function' && legacyColorHex(prevVal)) || ((typeof COLOR_SWITCH_KEEP!=='undefined' && COLOR_SWITCH_KEEP[ACTIVE_MFR])||{})[prevVal]; if(_lh) prevVal=_lh; }");
    expect(html).toContain("function hexOK(a,b){ return typeof root.legacyColorHex==='function' && root.legacyColorHex(a)===b; }");
  });
});

describe("the 3D reads the same hexes", () => {
  it("config/colors.ts = the program's CA palette, code by code", () => {
    const ca = blockAfter("Building color palette (CA codes)", "colors: [");
    for (const s of COLOR_SWATCHES) { const m = new RegExp("c:'" + s.code + "',\\s*h:'(#[0-9A-F]{6})'").exec(ca); expect(m && m[1], s.code).toBe(s.hex); }
    expect(COLOR_SWATCHES).toHaveLength(17);
  });
  it("Galvalume stays metallic; the unpainted roof underside / frame keep the bare-Galvalume look", () => {
    expect(isMetallic("GALVALUME")).toBe(true);
    expect(swatchHex("GALVALUME")).toBe(CA.find((r) => r[0] === "Galvalume")![2]);
    expect(BARE_GALVALUME_HEX).toBe("#B8BDC2");
  });
  it("12-14b: EVERY Galvalume renders as metal - CA by code, CCI by its raw hex, older CCI saves too; no paint color does", () => {
    for (const h of ["#B8BDC2", "#b8bdc2", "#B9BCBB", "#b9bcbb", CCI.find((r) => r[0] === "Galvalume")![2], CA_DOOR.find((r) => r[0] === "agGalvalume")![2]]) {
      expect(isMetallic(h), h).toBe(true);
      expect(resolvePaint(h).galvalume, h).toBe(true);
    }
    expect(isMetallic("GALVALUME")).toBe(true);
    expect(resolvePaint("GALVALUME").galvalume).toBe(true);
    expect([...GALVALUME_HEXES].sort()).toEqual(["#B8BDC2", "#B9BCBB"]);
    const paints = [...CCI, ...CA, ...CA_DOOR, ...CCI_DOOR].filter((r) => !/galvalume/i.test(r[0])).flatMap((r) => [r[1], r[2]]).concat(CCI_PRE825.filter((r) => r[0] !== "Galvalume").map((r) => r[1]));
    for (const h of paints) { expect(isMetallic(h), h).toBe(false); expect(resolvePaint(h).galvalume, h).toBe(false); }
    for (const s of COLOR_SWATCHES) expect(isMetallic(s.code), s.code).toBe(s.code === "GALVALUME");
  });
});
