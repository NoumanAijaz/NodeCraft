import { describe, it, expect } from 'vitest';
import type { Node } from '@xyflow/react';
import { getColorGradient, getContrastingTextColor } from '../../src/constants/colors';
import { exportToSVG } from '../../src/utils/svgExport';

describe('Custom colors and contrast helpers', () => {
  it('returns preset gradients for built-in palette colors (case-insensitive)', () => {
    expect(getColorGradient('#BFDBFE')).toEqual(['#bfdbfe', '#93c5fd']);
    expect(getColorGradient('transparent')).toEqual(['transparent', 'transparent']);
  });

  it('preserves arbitrary custom hex colors instead of falling back to white', () => {
    expect(getColorGradient('#123456')).toEqual(['#123456', '#123456']);
    expect(getColorGradient('#abc')).toEqual(['#abc', '#abc']);
  });

  it('picks high-contrast default text colors for dark vs light fills', () => {
    expect(getContrastingTextColor('#0f172a')).toBe('#f8fafc');
    expect(getContrastingTextColor('#1e3a8a')).toBe('#f8fafc');
    expect(getContrastingTextColor('#ffffff')).toBe('#1e293b');
    expect(getContrastingTextColor('#fef08a')).toBe('#1e293b');
    expect(getContrastingTextColor('transparent')).toBe('#1e293b');
  });
});

describe('SVG export polish fixes', () => {
  it('renders portal labels in white text inside exported SVG', () => {
    const nodes: Node[] = [
      {
        id: 'p1',
        type: 'shape',
        position: { x: 100, y: 100 },
        width: 140,
        height: 140,
        data: { label: 'Sub-Architecture', shapeType: 'portal' },
      },
    ];
    const svg = exportToSVG(nodes, []);
    expect(svg).toContain('Sub-Architecture');
    expect(svg).toContain('fill="#ffffff"');
  });

  it('aligns left- and right-aligned text near box edges instead of box center', () => {
    const nodes: Node[] = [
      {
        id: 'n1',
        type: 'shape',
        position: { x: 0, y: 0 },
        width: 200,
        height: 80,
        data: { label: 'Left Text', shapeType: 'rectangle', align: 'left' },
      },
      {
        id: 'n2',
        type: 'shape',
        position: { x: 0, y: 120 },
        width: 200,
        height: 80,
        data: { label: 'Right Text', shapeType: 'rectangle', align: 'right' },
      },
    ];
    const svg = exportToSVG(nodes, [], { padding: 50 });
    // Box starts at x = 50 (0 - (-50)); left align should be 50 + 12 = 62, right align 50 + 200 - 12 = 238
    expect(svg).toContain('x="62"');
    expect(svg).toContain('x="238"');
  });

  it('uses contrasting light text for custom dark node fill colors when textColor is unset', () => {
    const nodes: Node[] = [
      {
        id: 'dark1',
        type: 'shape',
        position: { x: 0, y: 0 },
        width: 160,
        height: 80,
        data: { label: 'Dark Node', shapeType: 'rectangle', color: '#0f172a' },
      },
    ];
    const svg = exportToSVG(nodes, []);
    expect(svg).toContain('fill="#0f172a"');
    expect(svg).toContain('fill="#f8fafc"');
  });
});
