import { describe, expect, it } from 'vitest';
import { MarkerType, Position } from '@xyflow/react';
import {
  computeAvoidancePath,
  getMarkerArrowLength,
  getSmartBezierPath,
  getSmartEdgeRouting,
} from '../../src/utils/edgeRouting';
import { exportToSVG } from '../../src/utils/svgExport';

function parsePathSegments(path: string) {
  const tokens = path.trim().split(/\s+/);
  // Expect M x y (L x y)? C x1 y1 x2 y2 x y (L x y)?
  const nums = path.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  return { tokens, nums };
}

describe('getMarkerArrowLength', () => {
  it('returns 0 when marker is missing', () => {
    expect(getMarkerArrowLength(undefined, 2)).toBe(0);
    expect(getMarkerArrowLength('', 2)).toBe(0);
  });

  it('computes length from marker object and React Flow marker URL strings', () => {
    expect(getMarkerArrowLength({ type: MarkerType.ArrowClosed, width: 20, height: 20 }, 2)).toBe(10);
    expect(
      getMarkerArrowLength("url('#1__color=#94a3b8&height=20&type=arrowclosed&width=20')", 2)
    ).toBe(10);
    expect(
      getMarkerArrowLength({ type: MarkerType.ArrowClosed, width: 20, markerUnits: 'userSpaceOnUse' }, 4)
    ).toBe(5);
  });
});

describe('getSmartBezierPath', () => {
  it('keeps horizontal alignment when source and target are aligned', () => {
    const [path] = getSmartBezierPath({
      sourceX: 100,
      sourceY: 200,
      sourcePosition: Position.Right,
      targetX: 240,
      targetY: 200,
      targetPosition: Position.Left,
      markerEndLength: 10,
    });
    expect(path).toContain('L 240 200');
    const { nums } = parsePathSegments(path);
    // Final segment goes from (230, 200) -> (240, 200) horizontally
    expect(nums.slice(-4)).toEqual([230, 200, 240, 200]);
  });

  it('tilts the incoming tail and matches G1 tangent on tight vertical fanouts', () => {
    const [path] = getSmartBezierPath({
      sourceX: 40,
      sourceY: 500,
      sourcePosition: Position.Right,
      targetX: 170,
      targetY: 50,
      targetPosition: Position.Left,
      markerEndLength: 10,
    });

    // Should match: M sx sy C c1x c1y c2x c2y bx by L tx ty
    const match = path.match(
      /^M\s+([^\s]+)\s+([^\s]+)\s+C\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+L\s+([^\s]+)\s+([^\s]+)$/
    );
    expect(match).not.toBeNull();
    if (!match) return;

    const [, , , , , c2xStr, c2yStr, bxStr, byStr, txStr, tyStr] = match;
    const c2 = { x: Number(c2xStr), y: Number(c2yStr) };
    const b = { x: Number(bxStr), y: Number(byStr) };
    const t = { x: Number(txStr), y: Number(tyStr) };

    const tail = { x: t.x - b.x, y: t.y - b.y };
    const tailLen = Math.hypot(tail.x, tail.y);
    expect(tailLen).toBeCloseTo(10, 4);

    // Tail tilts noticeably upward (unlike a locked 0-degree horizontal arrow)
    const angleDeg = (Math.atan2(-tail.y, tail.x) * 180) / Math.PI;
    expect(angleDeg).toBeGreaterThan(20);
    expect(angleDeg).toBeLessThanOrEqual(38.01);

    // G1 continuity at B: tangent (B - C2) matches tail direction (T - B)
    const tang = { x: b.x - c2.x, y: b.y - c2.y };
    const tangLen = Math.hypot(tang.x, tang.y);
    const cosDiff = (tail.x * tang.x + tail.y * tang.y) / (tailLen * tangLen);
    expect(cosDiff).toBeCloseTo(1, 5);
  });

  it('tilts both ends cleanly when bidirectional markers are present on tight edges', () => {
    const [path] = getSmartBezierPath({
      sourceX: 100,
      sourceY: 400,
      sourcePosition: Position.Right,
      targetX: 140,
      targetY: 100,
      targetPosition: Position.Left,
      markerStartLength: 10,
      markerEndLength: 10,
    });

    const match = path.match(
      /^M\s+([^\s]+)\s+([^\s]+)\s+L\s+([^\s]+)\s+([^\s]+)\s+C\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+L\s+([^\s]+)\s+([^\s]+)$/
    );
    expect(match).not.toBeNull();
    if (!match) return;

    const [, sx, sy, ax, ay, c1x, c1y, c2x, c2y, bx, by, tx, ty] = match.map(Number);
    const startTail = { x: ax - sx, y: ay - sy };
    const startTang = { x: c1x - ax, y: c1y - ay };
    const startDot =
      (startTail.x * startTang.x + startTail.y * startTang.y) /
      (Math.hypot(startTail.x, startTail.y) * Math.hypot(startTang.x, startTang.y));
    expect(startDot).toBeCloseTo(1, 5);

    const endTail = { x: tx - bx, y: ty - by };
    const endTang = { x: bx - c2x, y: by - c2y };
    const endDot =
      (endTail.x * endTang.x + endTail.y * endTang.y) /
      (Math.hypot(endTail.x, endTail.y) * Math.hypot(endTang.x, endTang.y));
    expect(endDot).toBeCloseTo(1, 5);
  });

  it('keeps wide gentle S-curves and balanced C-curves nearly perpendicular', () => {
    const [wideS] = getSmartBezierPath({
      sourceX: 0,
      sourceY: 0,
      sourcePosition: Position.Right,
      targetX: 500,
      targetY: -100,
      targetPosition: Position.Left,
      markerEndLength: 10,
    });
    const wideNums = parsePathSegments(wideS).nums;
    const wideTailAngle = Math.abs(
      (Math.atan2(wideNums[7] - wideNums[5], wideNums[6] - wideNums[4]) * 180) / Math.PI
    );
    expect(wideTailAngle).toBeLessThan(3);

    const [balancedC] = getSmartBezierPath({
      sourceX: 0,
      sourceY: 0,
      sourcePosition: Position.Right,
      targetX: 160,
      targetY: 160,
      targetPosition: Position.Top,
      markerEndLength: 10,
    });
    const cNums = parsePathSegments(balancedC).nums;
    const cTailDx = cNums[6] - cNums[4];
    const cTailDy = cNums[7] - cNums[5];
    const cOffVertical = (Math.abs(Math.atan2(cTailDx, cTailDy)) * 180) / Math.PI;
    expect(cOffVertical).toBeLessThan(8);
  });

  it('aligns same-side curved avoidance paths when markers are present while preserving markerless paths', () => {
    const sBox = { x: 0, y: 0, width: 160, height: 80 };
    const tBox = { x: 0, y: 200, width: 160, height: 80 };
    const plain = computeAvoidancePath(sBox, { x: 160, y: 40 }, 'right', tBox, { x: 160, y: 240 }, 'right', 32, 24, 'default');
    expect(plain?.path).toBe('M 160 40 C 192 40 192 240 160 240');

    const withArrow = computeAvoidancePath(
      sBox,
      { x: 160, y: 40 },
      'right',
      tBox,
      { x: 160, y: 240 },
      'right',
      32,
      24,
      'default',
      { markerEndLength: 10 }
    );
    expect(withArrow?.path).toContain('L 160 240');
  });

  it('exports tilted G1 arrow paths in exportToSVG for tight connections', () => {
    const nodes = [
      { id: 'src', type: 'shape', position: { x: 0, y: 400 }, width: 120, height: 50, data: { label: 'Src' } },
      { id: 'dst', type: 'shape', position: { x: 250, y: 0 }, width: 120, height: 50, data: { label: 'Dst' } },
    ];
    const edges = [
      {
        id: 'e1',
        source: 'src',
        target: 'dst',
        sourceHandle: 'right',
        targetHandle: 'left',
        type: 'default',
        style: { strokeWidth: 2, stroke: '#94a3b8' },
        markerEnd: { type: MarkerType.ArrowClosed, width: 20, height: 20, color: '#94a3b8' },
      },
    ];
    const routing = getSmartEdgeRouting(nodes[0], nodes[1], 'right', 'left', nodes, 0.5, 0.5, 'default', {
      markerEndLength: 10,
    });
    expect(routing.avoidancePath).toBeNull();
    const svg = exportToSVG(nodes, edges);
    const pathMatch = svg.match(/<path d="(M [^"]+)"/);
    expect(pathMatch).not.toBeNull();
    // Ends with L tx ty where by != ty (tilted tail)
    const tailMatch = pathMatch![1].match(/C [^\s]+ [^\s]+ [^\s]+ [^\s]+ ([^\s]+) ([^\s]+) L ([^\s]+) ([^\s]+)$/);
    expect(tailMatch).not.toBeNull();
    expect(Number(tailMatch![2])).not.toBeCloseTo(Number(tailMatch![4]), 1);
  });
});
