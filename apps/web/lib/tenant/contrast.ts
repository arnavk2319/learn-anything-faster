// WCAG contrast against white for the tenant accent (T-152 design 4). Pure; shared by the schema and the form preview.
export const MIN_ACCENT_CONTRAST = 4.5;

const HEX6 = /^#[0-9a-f]{6}$/i;

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Contrast ratio of a six-digit hex colour against white (1 to 21). Invalid input gives 1. */
export function accentContrast(hex: string): number {
  if (!HEX6.test(hex)) return 1;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const lum = 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  return 1.05 / (lum + 0.05);
}

export const hasAccentContrast = (hex: string): boolean =>
  accentContrast(hex) >= MIN_ACCENT_CONTRAST;

/** Ratio for display: floored to two decimals so "4.50" is never shown for a failing 4.499. */
export const formatContrast = (ratio: number): string => (Math.floor(ratio * 100) / 100).toFixed(2);
