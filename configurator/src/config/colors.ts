/**
 * StormSafe panel color palette (from the official color chart).
 * `code` is the manufacturer SKU printed on the quote; `hex` is the on-screen
 * approximation for the 3D preview. `metallic` flags Galvalume.
 */
export interface ColorSwatch {
  code: string;
  name: string;
  hex: string;
  metallic?: boolean;
}

export const COLOR_SWATCHES: ColorSwatch[] = [
  // Hexes mirror the program's COLORS array (quote-builder.html) so the 3D
  // swatch matches exactly what the customer picks in the pricing program.
  // 12-14a: = the CA Master Price Book 7/16/26 p23 chart (owner: "ALL COLORS NEED TO MATCH").
  { code: 'WXA0090L', name: 'Charcoal', hex: '#615B5D' },
  { code: 'WXA0095L', name: 'Light Gray', hex: '#9997A0' },
  { code: 'WXA0107L', name: 'Black', hex: '#0E0F10' },
  { code: 'WXB1008L', name: 'Cocoa Brown', hex: '#61443F' },
  { code: 'WXD0038L', name: 'Light Stone', hex: '#C9B6AA' },
  { code: 'WXD0045L', name: 'Ivory', hex: '#E7CCBD' },
  { code: 'WXD0046L', name: 'Sahara Tan', hex: '#B59480' },
  { code: 'WXD0047L', name: 'Clay', hex: '#968883' },
  { code: 'WXL0027L', name: 'Hawaiian Blue', hex: '#496D83' },
  { code: 'WXR0077L', name: 'Barn Red', hex: '#873F39' },
  { code: 'WXD0049L', name: 'Bright White', hex: '#D5D0D7' },
  { code: 'WXG0020L', name: 'Ivy Green', hex: '#1A4339' },
  { code: 'WXR0084', name: 'Bright Red', hex: '#9E282A' },
  { code: 'WXB107L', name: 'Burnished Slate', hex: '#5A534D' },
  { code: 'GALVALUME', name: 'Galvalume', hex: '#CACACA', metallic: true },
  { code: 'WXR0081L', name: 'Burgundy', hex: '#58353B' },
  { code: 'KM2Y49352', name: 'Copper Penny', hex: '#B87333' },
];

/**
 * Bare (unpainted) Galvalume for the surfaces that are NOT a color pick: the roof underside / soffit and the steel frame.
 * The look before 12-14a; the Galvalume COLOR pick (roof / walls / trim) is the chart hex above.
 */
export const BARE_GALVALUME_HEX = '#B8BDC2';

const BY_CODE: Record<string, ColorSwatch> = Object.fromEntries(
  COLOR_SWATCHES.map((s) => [s.code, s]),
);

/**
 * CCI print-panel wainscot (CCI "New Product" memo 3/9/26) — wood/brick/stone
 * printed steel, wainscot-only. The pricing program marks its four print
 * options with data-code="PRINT-<KEY>", which the bridge forwards as the
 * wainscot color code. `hex` is the representative tone (mirrors the program's
 * option value); the 3D renders a drawn pattern, not the flat hex.
 */
export type PrintPanelKey = 'blackwood' | 'richwood' | 'rusticbrick' | 'stonewall';
export const PRINT_PANELS: Record<PrintPanelKey, { name: string; hex: string }> = {
  blackwood: { name: 'Black Wood Print', hex: '#46443F' },
  richwood: { name: 'Rich Wood Print', hex: '#B0A183' },
  rusticbrick: { name: 'Rustic Brick Print', hex: '#7A6046' },
  stonewall: { name: 'Stone Wall Print', hex: '#A8A69E' },
};

/** 'PRINT-BLACKWOOD' → 'blackwood'; null for every non-print color code. */
export function printPanelKey(code: string): PrintPanelKey | null {
  const m = /^PRINT-([A-Z]+)$/.exec(String(code || ''));
  const k = m ? m[1].toLowerCase() : '';
  return k in PRINT_PANELS ? (k as PrintPanelKey) : null;
}

export function swatch(code: string): ColorSwatch {
  if (BY_CODE[code]) return BY_CODE[code];
  const pk = printPanelKey(code);
  if (pk) return { code, name: PRINT_PANELS[pk].name, hex: PRINT_PANELS[pk].hex };
  // Tolerate a raw hex (e.g. a color forwarded straight from the pricing
  // program for a manufacturer palette we don't have a code for). Galvalume
  // can't be detected from a bare hex, so it renders non-metallic — acceptable.
  if (/^#[0-9a-fA-F]{3,8}$/.test(code)) {
    return { code, name: code, hex: code };
  }
  return COLOR_SWATCHES[0];
}

export function swatchHex(code: string): string {
  return swatch(code).hex;
}

export function isMetallic(code: string): boolean {
  return !!swatch(code).metallic;
}
