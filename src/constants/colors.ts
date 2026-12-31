import type { ShapeType } from '../types/diagram';

export function getDefaultFillColor(shapeType: ShapeType): string {
  switch (shapeType) {
    case 'text':
    case 'frame': return 'transparent';
    case 'portal': return '#3b82f6';
    case 'sticky': return '#fef08a';
    default: return '#ffffff';
  }
}

export function sanitizeColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const v = value.trim();
  if (v === 'transparent') return v;
  if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v)) return v;
  return fallback;
}

export const colorGradients: Record<string, [string, string]> = {
  '#ffffff': ['#ffffff', '#f1f5f9'],
  '#fef08a': ['#fef08a', '#fde047'], // Yellow
  '#fed7aa': ['#fed7aa', '#fdba74'], // Orange
  '#fecaca': ['#fecaca', '#fca5a5'], // Red
  '#fbcfe8': ['#fbcfe8', '#f9a8d4'], // Pink
  '#e9d5ff': ['#e9d5ff', '#d8b4fe'], // Purple
  '#c7d2fe': ['#c7d2fe', '#a5b4fc'], // Indigo
  '#bfdbfe': ['#bfdbfe', '#93c5fd'], // Blue
  '#bbf7d0': ['#bbf7d0', '#86efac'], // Green
  '#e5e7eb': ['#e5e7eb', '#d1d5db'], // Gray
  'transparent': ['transparent', 'transparent'],
};

export function getColorGradient(color?: string): [string, string] {
  if (!color) return colorGradients['#ffffff'];
  const normalized = color.trim().toLowerCase();
  if (normalized === 'transparent') return ['transparent', 'transparent'];
  if (colorGradients[normalized]) return colorGradients[normalized];
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(normalized)) {
    return [normalized, normalized];
  }
  return colorGradients['#ffffff'];
}

export function getContrastingTextColor(bgColor?: string): string {
  if (!bgColor || bgColor === 'transparent') return '#1e293b';
  const hex = bgColor.trim().replace('#', '');
  let r: number, g: number, b: number;
  if (hex.length === 3 && /^[0-9a-f]{3}$/i.test(hex)) {
    r = parseInt(hex[0] + hex[0], 16);
    g = parseInt(hex[1] + hex[1], 16);
    b = parseInt(hex[2] + hex[2], 16);
  } else if (hex.length === 6 && /^[0-9a-f]{6}$/i.test(hex)) {
    r = parseInt(hex.slice(0, 2), 16);
    g = parseInt(hex.slice(2, 4), 16);
    b = parseInt(hex.slice(4, 6), 16);
  } else {
    return '#1e293b';
  }
  // Perceived luminance (WCAG relative luminance approximation)
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance < 0.45 ? '#f8fafc' : '#1e293b';
}
