import { Position, getBezierEdgeCenter } from '@xyflow/react';
import type { Node } from '@xyflow/react';
import { getAbsolutePosition } from '../store/useDiagramStore';

export interface SmartBezierPathParams {
  sourceX: number;
  sourceY: number;
  sourcePosition?: Position;
  targetX: number;
  targetY: number;
  targetPosition?: Position;
  curvature?: number;
  markerStartLength?: number;
  markerEndLength?: number;
}

interface Vec2 {
  x: number;
  y: number;
}

const MAX_ARROW_TILT_RAD = (38 * Math.PI) / 180;
const ARROW_PROBE_DISTANCE = 26;

function positionOutwardNormal(pos: Position): Vec2 {
  switch (pos) {
    case Position.Left:
      return { x: -1, y: 0 };
    case Position.Right:
      return { x: 1, y: 0 };
    case Position.Top:
      return { x: 0, y: -1 };
    case Position.Bottom:
      return { x: 0, y: 1 };
    default:
      return { x: 1, y: 0 };
  }
}

function rfControlOffset(distance: number, curvature: number): number {
  if (distance >= 0) {
    return 0.5 * distance;
  }
  return curvature * 25 * Math.sqrt(-distance);
}

function evalCubicBezier(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, t: number): Vec2 {
  const mt = 1 - t;
  const mt2 = mt * mt;
  const t2 = t * t;
  const a = mt2 * mt;
  const b = 3 * mt2 * t;
  const c = 3 * mt * t2;
  const d = t2 * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

function clampTiltDirection(u: Vec2, refDir: Vec2, maxTiltRad: number): Vec2 {
  const dot = Math.max(-1, Math.min(1, u.x * refDir.x + u.y * refDir.y));
  const angle = Math.acos(dot);
  if (angle <= maxTiltRad || angle < 1e-6) {
    return u;
  }
  const px = u.x - dot * refDir.x;
  const py = u.y - dot * refDir.y;
  const pLen = Math.hypot(px, py);
  if (pLen < 1e-6) {
    return refDir;
  }
  const cosA = Math.cos(maxTiltRad);
  const sinA = Math.sin(maxTiltRad);
  return {
    x: cosA * refDir.x + sinA * (px / pLen),
    y: cosA * refDir.y + sinA * (py / pLen),
  };
}

/**
 * Probes a standard cubic Bezier near an endpoint to determine the natural
 * incoming/outgoing approach direction where an arrowhead base meets the curve.
 */
function probeCurveDirection(
  p0: Vec2,
  p1: Vec2,
  p2: Vec2,
  p3: Vec2,
  refDir: Vec2,
  fromEnd: boolean,
  probeDist: number = ARROW_PROBE_DISTANCE,
  maxTiltRad: number = MAX_ARROW_TILT_RAD
): Vec2 {
  const chordLen = Math.hypot(p3.x - p0.x, p3.y - p0.y);
  if (chordLen < 1e-3) {
    return refDir;
  }
  const targetDist = Math.min(0.45 * chordLen, probeDist);
  const anchor = fromEnd ? p3 : p0;
  const steps = 64;

  let prevPt = anchor;
  let prevDist = 0;
  let crossedPt: Vec2 | null = null;

  for (let i = 1; i <= steps; i++) {
    const t = fromEnd ? 1 - i / steps : i / steps;
    const pt = evalCubicBezier(p0, p1, p2, p3, t);
    const dist = Math.hypot(pt.x - anchor.x, pt.y - anchor.y);
    if (dist >= targetDist) {
      const span = dist - prevDist;
      const alpha = span > 1e-6 ? (targetDist - prevDist) / span : 1;
      crossedPt = {
        x: prevPt.x + alpha * (pt.x - prevPt.x),
        y: prevPt.y + alpha * (pt.y - prevPt.y),
      };
      break;
    }
    prevPt = pt;
    prevDist = dist;
  }

  if (!crossedPt) {
    crossedPt = fromEnd ? p0 : p3;
  }

  const vx = fromEnd ? p3.x - crossedPt.x : crossedPt.x - p0.x;
  const vy = fromEnd ? p3.y - crossedPt.y : crossedPt.y - p0.y;
  const vLen = Math.hypot(vx, vy);
  if (vLen < 1e-6) {
    return refDir;
  }
  return clampTiltDirection({ x: vx / vLen, y: vy / vLen }, refDir, maxTiltRad);
}

/**
 * Computes the physical arrowhead length (from base to tip) in flow/SVG units
 * matching React Flow's Marker (`viewBox="-10 -10 20 20"`, vertices at x=-5..0).
 */
export function getMarkerArrowLength(
  marker: unknown,
  strokeWidth: number = 2
): number {
  if (!marker) return 0;
  const sw = Number.isFinite(strokeWidth) && strokeWidth > 0 ? strokeWidth : 2;
  let width = 12.5;
  let markerUnits: string = 'strokeWidth';

  if (typeof marker === 'string') {
    const wMatch = marker.match(/(?:^|[?&#])width=([0-9.]+)/);
    if (wMatch) {
      const parsed = parseFloat(wMatch[1]);
      if (Number.isFinite(parsed) && parsed > 0) width = parsed;
    }
    const uMatch = marker.match(/(?:^|[?&#])markerUnits=([^&#'"]+)/);
    if (uMatch) {
      markerUnits = uMatch[1];
    }
  } else if (typeof marker === 'object') {
    const m = marker as { width?: unknown; markerUnits?: unknown };
    if (typeof m.width === 'number' && Number.isFinite(m.width) && m.width > 0) {
      width = m.width;
    }
    if (typeof m.markerUnits === 'string') {
      markerUnits = m.markerUnits;
    }
  }

  const unitScale = markerUnits === 'userSpaceOnUse' ? 1 : sw;
  return 5 * (width / 20) * unitScale;
}

/**
 * Aligns a cubic Bezier's endpoint tangents and adds G1-continuous straight
 * marker tails (`L`) so SVG `orient="auto-start-reverse"` arrowheads follow
 * tight incoming/outgoing curve angles without side-entry distortion.
 */
function alignCubicBezierToMarkers(
  p0: Vec2,
  p1Std: Vec2,
  p2Std: Vec2,
  p3: Vec2,
  nStart: Vec2,
  dTarget: Vec2,
  curvature: number,
  markerStartLength: number,
  markerEndLength: number,
  preserveUntrimmedControls: boolean = false
): [string, number, number, number, number] {
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;
  const chordLen = Math.hypot(dx, dy);

  if (chordLen < 1) {
    const lx = (p0.x + p3.x) / 2;
    const ly = (p0.y + p3.y) / 2;
    return [`M ${p0.x} ${p0.y} L ${p3.x} ${p3.y}`, lx, ly, Math.abs(dx) / 2, Math.abs(dy) / 2];
  }

  const ls = markerStartLength > 0 ? Math.min(markerStartLength, 0.35 * chordLen) : 0;
  const le = markerEndLength > 0 ? Math.min(markerEndLength, 0.35 * chordLen) : 0;

  if (preserveUntrimmedControls && ls === 0 && le === 0) {
    const [lx, ly, ox, oy] = getBezierEdgeCenter({
      sourceX: p0.x,
      sourceY: p0.y,
      targetX: p3.x,
      targetY: p3.y,
      sourceControlX: p1Std.x,
      sourceControlY: p1Std.y,
      targetControlX: p2Std.x,
      targetControlY: p2Std.y,
    });
    return [
      `M ${p0.x} ${p0.y} C ${p1Std.x} ${p1Std.y} ${p2Std.x} ${p2Std.y} ${p3.x} ${p3.y}`,
      lx,
      ly,
      ox,
      oy,
    ];
  }

  const uStart = ls > 0
    ? probeCurveDirection(p0, p1Std, p2Std, p3, nStart, false)
    : nStart;
  const uEnd = le > 0
    ? probeCurveDirection(p0, p1Std, p2Std, p3, dTarget, true)
    : dTarget;

  const a: Vec2 = { x: p0.x + ls * uStart.x, y: p0.y + ls * uStart.y };
  const b: Vec2 = { x: p3.x - le * uEnd.x, y: p3.y - le * uEnd.y };

  let p1: Vec2;
  let p2: Vec2;

  if (preserveUntrimmedControls) {
    const len1 = Math.hypot(p1Std.x - p0.x, p1Std.y - p0.y);
    const len2 = Math.hypot(p3.x - p2Std.x, p3.y - p2Std.y);
    const c1 = ls > 0 ? Math.max(8, len1 - ls) : len1;
    const c2 = le > 0 ? Math.max(8, len2 - le) : len2;
    p1 = { x: a.x + c1 * uStart.x, y: a.y + c1 * uStart.y };
    p2 = { x: b.x - c2 * uEnd.x, y: b.y - c2 * uEnd.y };
  } else {
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const dAb = Math.hypot(abx, aby);

    const fsAb = abx * nStart.x + aby * nStart.y;
    const ftAb = abx * dTarget.x + aby * dTarget.y;

    const csStd = fsAb >= 0 ? 0.5 * fsAb : rfControlOffset(fsAb, curvature);
    const ctStd = ftAb >= 0 ? 0.5 * ftAb : rfControlOffset(ftAb, curvature);

    const dotS = uStart.x * nStart.x + uStart.y * nStart.y;
    const dotE = uEnd.x * dTarget.x + uEnd.y * dTarget.y;

    const cs = dotS > 0.999 ? csStd : Math.min(0.45 * dAb, csStd / Math.max(0.35, dotS));
    const ct = dotE > 0.999 ? ctStd : Math.min(0.45 * dAb, ctStd / Math.max(0.35, dotE));

    p1 = { x: a.x + cs * uStart.x, y: a.y + cs * uStart.y };
    p2 = { x: b.x - ct * uEnd.x, y: b.y - ct * uEnd.y };
  }

  const [labelX, labelY] = getBezierEdgeCenter({
    sourceX: a.x,
    sourceY: a.y,
    targetX: b.x,
    targetY: b.y,
    sourceControlX: p1.x,
    sourceControlY: p1.y,
    targetControlX: p2.x,
    targetControlY: p2.y,
  });

  const segments: string[] = [`M ${p0.x} ${p0.y}`];
  if (ls > 0) {
    segments.push(`L ${a.x} ${a.y}`);
  }
  segments.push(`C ${p1.x} ${p1.y} ${p2.x} ${p2.y} ${b.x} ${b.y}`);
  if (le > 0) {
    segments.push(`L ${p3.x} ${p3.y}`);
  }

  return [
    segments.join(' '),
    labelX,
    labelY,
    Math.abs(labelX - p0.x),
    Math.abs(labelY - p0.y),
  ];
}

/**
 * Computes a smooth cubic Bezier path whose incoming/outgoing curves and
 * arrowheads bend naturally together on tight angles.
 */
export function getSmartBezierPath({
  sourceX,
  sourceY,
  sourcePosition = Position.Bottom,
  targetX,
  targetY,
  targetPosition = Position.Top,
  curvature = 0.25,
  markerStartLength = 0,
  markerEndLength = 0,
}: SmartBezierPathParams): [string, number, number, number, number] {
  const nStart = positionOutwardNormal(sourcePosition);
  const tOut = positionOutwardNormal(targetPosition);
  const dTarget: Vec2 = { x: -tOut.x, y: -tOut.y };

  const p0: Vec2 = { x: sourceX, y: sourceY };
  const p3: Vec2 = { x: targetX, y: targetY };
  const dx = p3.x - p0.x;
  const dy = p3.y - p0.y;

  const fs = dx * nStart.x + dy * nStart.y;
  const ft = dx * dTarget.x + dy * dTarget.y;
  const cs = rfControlOffset(fs, curvature);
  const ct = rfControlOffset(ft, curvature);

  const p1Std: Vec2 = { x: p0.x + cs * nStart.x, y: p0.y + cs * nStart.y };
  const p2Std: Vec2 = { x: p3.x - ct * dTarget.x, y: p3.y - ct * dTarget.y };

  return alignCubicBezierToMarkers(
    p0,
    p1Std,
    p2Std,
    p3,
    nStart,
    dTarget,
    curvature,
    markerStartLength,
    markerEndLength,
    false
  );
}

export interface SmartRoutingResult {
  sourceX: number;
  sourceY: number;
  sourcePos: Position;
  targetX: number;
  targetY: number;
  targetPos: Position;
  sourceHandleId: string;
  targetHandleId: string;
  avoidancePath?: string | null;
  labelX?: number;
  labelY?: number;
}

export interface NodeBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface HandlePoint {
  id: string;
  pos: Position;
  x: number;
  y: number;
  dir: { x: number; y: number };
}

/**
 * Projects a canvas point (e.g. from mouse drag) onto the closest face of a node box.
 * Returns the face name ('top' | 'right' | 'bottom' | 'left') and the normalized ratio
 * along that face (0 to 1), with middle-snapping near 0.5.
 */
export function projectPointToNodeBox(
  px: number,
  py: number,
  bx: number,
  by: number,
  bw: number,
  bh: number
): { face: 'top' | 'right' | 'bottom' | 'left'; ratio: number } {
  const safeW = Math.max(1, bw);
  const safeH = Math.max(1, bh);

  // Top edge
  const topX = Math.min(Math.max(px, bx), bx + safeW);
  const topY = by;
  const dTop = Math.hypot(px - topX, py - topY);
  const rTop = (topX - bx) / safeW;

  // Bottom edge
  const botX = Math.min(Math.max(px, bx), bx + safeW);
  const botY = by + safeH;
  const dBot = Math.hypot(px - botX, py - botY);
  const rBot = (botX - bx) / safeW;

  // Left edge
  const leftX = bx;
  const leftY = Math.min(Math.max(py, by), by + safeH);
  const dLeft = Math.hypot(px - leftX, py - leftY);
  const rLeft = (leftY - by) / safeH;

  // Right edge
  const rightX = bx + safeW;
  const rightY = Math.min(Math.max(py, by), by + safeH);
  const dRight = Math.hypot(px - rightX, py - rightY);
  const rRight = (rightY - by) / safeH;

  const candidates: Array<{ face: 'top' | 'right' | 'bottom' | 'left'; dist: number; ratio: number }> = [
    { face: 'top', dist: dTop, ratio: rTop },
    { face: 'bottom', dist: dBot, ratio: rBot },
    { face: 'left', dist: dLeft, ratio: rLeft },
    { face: 'right', dist: dRight, ratio: rRight },
  ];

  candidates.sort((a, b) => a.dist - b.dist);
  const best = candidates[0];

  // Snap to middle (0.5) within tolerance, otherwise clamp between 0.05 and 0.95
  let ratio = best.ratio;
  if (Math.abs(ratio - 0.5) < 0.08) {
    ratio = 0.5;
  } else {
    ratio = Math.max(0.05, Math.min(0.95, ratio));
  }

  return { face: best.face, ratio: Math.round(ratio * 1000) / 1000 };
}

/**
 * Computes a smooth obstacle avoidance curve when an edge connection
 * points backwards into or overlaps a connected node.
 */
export function computeAvoidancePath(
  sBox: NodeBox,
  sPt: { x: number; y: number },
  sFace: string,
  tBox: NodeBox,
  tPt: { x: number; y: number },
  tFace: string,
  pad: number = 32,
  cornerRadius: number = 24,
  edgeType: string = 'default',
  markerLengths: { markerStartLength?: number; markerEndLength?: number } = {}
): { path: string; labelX: number; labelY: number } | null {
  const sx = sBox.x;
  const sy = sBox.y;
  const sw = sBox.width;
  const sh = sBox.height;

  const tx = tBox.x;
  const ty = tBox.y;
  const tw = tBox.width;
  const th = tBox.height;

  const normals: Record<string, { x: number; y: number }> = {
    top: { x: 0, y: -1 },
    bottom: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 },
  };

  const sn = normals[sFace] || { x: 1, y: 0 };
  const tn = normals[tFace] || { x: -1, y: 0 };

  // Check if source exit or target entry points directly into/behind the node body
  let sNeeds = false;
  if (sFace === 'left' && tPt.x > sx) {
    sNeeds = true;
  } else if (sFace === 'right' && tPt.x < sx + sw) {
    sNeeds = true;
  } else if (sFace === 'top' && tPt.y > sy) {
    sNeeds = true;
  } else if (sFace === 'bottom' && tPt.y < sy + sh) {
    sNeeds = true;
  }

  let tNeeds = false;
  if (tFace === 'left' && sPt.x > tx) {
    tNeeds = true;
  } else if (tFace === 'right' && sPt.x < tx + tw) {
    tNeeds = true;
  } else if (tFace === 'top' && sPt.y > ty) {
    tNeeds = true;
  } else if (tFace === 'bottom' && sPt.y < ty + th) {
    tNeeds = true;
  }

  const sStub = { x: sPt.x + sn.x * pad, y: sPt.y + sn.y * pad };
  const tStub = { x: tPt.x + tn.x * pad, y: tPt.y + tn.y * pad };

  if (!sNeeds && !tNeeds) {
    // Aligned handles on the same face need room to leave and re-enter the nodes.
    if (sFace !== tFace || (sPt.x === tPt.x && sPt.y === tPt.y)) return null;
    const start = `M ${sPt.x} ${sPt.y}`;
    const end = `${tPt.x} ${tPt.y}`;
    const midX = (sPt.x + tPt.x) / 2;
    const midY = (sPt.y + tPt.y) / 2;
    if (edgeType === 'straight') {
      return {
        path: `${start} L ${sStub.x} ${sStub.y} L ${tStub.x} ${tStub.y} L ${end}`,
        labelX: midX + sn.x * pad, labelY: midY + sn.y * pad,
      };
    }
    if (edgeType === 'default' || edgeType === 'bezier') {
      const mStart = markerLengths.markerStartLength ?? 0;
      const mEnd = markerLengths.markerEndLength ?? 0;
      if (mStart > 0 || mEnd > 0) {
        const [alignedPath, lx, ly] = alignCubicBezierToMarkers(
          sPt,
          sStub,
          tStub,
          tPt,
          sn,
          { x: -tn.x, y: -tn.y },
          0.25,
          mStart,
          mEnd,
          true
        );
        return { path: alignedPath, labelX: lx, labelY: ly };
      }
      return {
        path: `${start} C ${sStub.x} ${sStub.y} ${tStub.x} ${tStub.y} ${end}`,
        // At t = 0.5 the two cubic control points have combined weight 3/4.
        labelX: midX + sn.x * pad * 0.75, labelY: midY + sn.y * pad * 0.75,
      };
    }
    return null;
  }

  const waypoints: Array<{ x: number; y: number }> = [sPt, sStub];

  if (sNeeds) {
    if (sFace === 'left' || sFace === 'right') {
      const goTop = tPt.y < (sy + sh / 2);
      const bypassY = goTop ? sy - pad : sy + sh + pad;
      waypoints.push({ x: sStub.x, y: bypassY });
      if (sFace === 'left' && tPt.x > sx + sw) {
        waypoints.push({ x: sx + sw + pad, y: bypassY });
      } else if (sFace === 'right' && tPt.x < sx) {
        waypoints.push({ x: sx - pad, y: bypassY });
      }
    } else {
      const goLeft = tPt.x < (sx + sw / 2);
      const bypassX = goLeft ? sx - pad : sx + sw + pad;
      waypoints.push({ x: bypassX, y: sStub.y });
      if (sFace === 'top' && tPt.y > sy + sh) {
        waypoints.push({ x: bypassX, y: sy + sh + pad });
      } else if (sFace === 'bottom' && tPt.y < sy) {
        waypoints.push({ x: bypassX, y: sy - pad });
      }
    }
  }

  if (tNeeds) {
    if (tFace === 'left' || tFace === 'right') {
      const goTop = sPt.y < (ty + th / 2);
      const bypassY = goTop ? ty - pad : ty + th + pad;
      if (tFace === 'left' && sPt.x > tx + tw) {
        waypoints.push({ x: tx + tw + pad, y: bypassY });
      } else if (tFace === 'right' && sPt.x < tx) {
        waypoints.push({ x: tx - pad, y: bypassY });
      }
      waypoints.push({ x: tStub.x, y: bypassY });
    } else {
      const goLeft = sPt.x < (tx + tw / 2);
      const bypassX = goLeft ? tx - pad : tx + tw + pad;
      if (tFace === 'top' && sPt.y > ty + th) {
        waypoints.push({ x: bypassX, y: ty + th + pad });
      } else if (tFace === 'bottom' && sPt.y < ty) {
        waypoints.push({ x: bypassX, y: ty - pad });
      }
      waypoints.push({ x: bypassX, y: tStub.y });
    }
  }

  waypoints.push(tStub);
  waypoints.push(tPt);

  // Remove consecutive duplicates and collinear intermediate/backtracking points
  const filtered: Array<{ x: number; y: number }> = [waypoints[0]];
  for (let i = 1; i < waypoints.length; i++) {
    const p = waypoints[i];
    let top = filtered[filtered.length - 1];
    if (Math.hypot(p.x - top.x, p.y - top.y) <= 2) continue;

    while (filtered.length >= 2) {
      const prev = filtered[filtered.length - 2];
      const curr = filtered[filtered.length - 1];
      const dx1 = curr.x - prev.x;
      const dy1 = curr.y - prev.y;
      const dx2 = p.x - curr.x;
      const dy2 = p.y - curr.y;
      const len1 = Math.hypot(dx1, dy1);
      const len2 = Math.hypot(dx2, dy2);
      const cross = Math.abs(dx1 * dy2 - dy1 * dx2);
      if (cross <= 1e-4 * len1 * len2) {
        filtered.pop();
      } else {
        break;
      }
    }

    top = filtered[filtered.length - 1];
    if (Math.hypot(p.x - top.x, p.y - top.y) > 2) {
      filtered.push(p);
    }
  }

  if (filtered.length < 2) return null;

  const midIdx = Math.floor(filtered.length / 2);
  const labelX = filtered[midIdx].x;
  const labelY = filtered[midIdx].y;

  if (cornerRadius <= 0) {
    const d = [`M ${filtered[0].x.toFixed(1)} ${filtered[0].y.toFixed(1)}`];
    for (let i = 1; i < filtered.length; i++) {
      d.push(`L ${filtered[i].x.toFixed(1)} ${filtered[i].y.toFixed(1)}`);
    }
    return { path: d.join(' '), labelX, labelY };
  }

  const d = [`M ${filtered[0].x.toFixed(1)} ${filtered[0].y.toFixed(1)}`];
  for (let i = 1; i < filtered.length - 1; i++) {
    const prev = filtered[i - 1];
    const curr = filtered[i];
    const nxt = filtered[i + 1];

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);

    const dx2 = nxt.x - curr.x;
    const dy2 = nxt.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);

    if (len1 < 0.1 || len2 < 0.1) continue;

    const r = Math.min(cornerRadius, len1 / 2, len2 / 2);
    const startX = curr.x - (dx1 / len1) * r;
    const startY = curr.y - (dy1 / len1) * r;
    const endX = curr.x + (dx2 / len2) * r;
    const endY = curr.y + (dy2 / len2) * r;

    d.push(`L ${startX.toFixed(1)} ${startY.toFixed(1)}`);
    d.push(`Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${endX.toFixed(1)} ${endY.toFixed(1)}`);
  }
  d.push(`L ${filtered[filtered.length - 1].x.toFixed(1)} ${filtered[filtered.length - 1].y.toFixed(1)}`);

  return { path: d.join(' '), labelX, labelY };
}

/**
 * Calculates the geometrically optimal connection points (handles) between two nodes
 * with sliding face ratios and obstacle avoidance routing.
 */
export function getSmartEdgeRouting(
  sourceNode: any,
  targetNode: any,
  sourceHandleId?: string | null,
  targetHandleId?: string | null,
  allNodes?: Node[],
  sourceRatio: number = 0.5,
  targetRatio: number = 0.5,
  edgeType: string = 'default',
  markerLengths: { markerStartLength?: number; markerEndLength?: number } = {}
): SmartRoutingResult {
  const sw: number = sourceNode.measured?.width ?? sourceNode.width ?? 150;
  const sh: number = sourceNode.measured?.height ?? sourceNode.height ?? 50;
  const tw: number = targetNode.measured?.width ?? targetNode.width ?? 150;
  const th: number = targetNode.measured?.height ?? targetNode.height ?? 50;

  // Resolve absolute positions (handles grouped/nested nodes)
  let sx: number, sy: number;
  if (sourceNode.internals?.positionAbsolute) {
    sx = sourceNode.internals.positionAbsolute.x;
    sy = sourceNode.internals.positionAbsolute.y;
  } else if (allNodes) {
    const abs = getAbsolutePosition(sourceNode, allNodes);
    sx = abs.x;
    sy = abs.y;
  } else {
    sx = sourceNode.position?.x ?? 0;
    sy = sourceNode.position?.y ?? 0;
  }

  let tx: number, ty: number;
  if (targetNode.internals?.positionAbsolute) {
    tx = targetNode.internals.positionAbsolute.x;
    ty = targetNode.internals.positionAbsolute.y;
  } else if (allNodes) {
    const abs = getAbsolutePosition(targetNode, allNodes);
    tx = abs.x;
    ty = abs.y;
  } else {
    tx = targetNode.position?.x ?? 0;
    ty = targetNode.position?.y ?? 0;
  }

  const sRatio = typeof sourceRatio === 'number' && Number.isFinite(sourceRatio)
    ? Math.max(0.05, Math.min(0.95, sourceRatio))
    : 0.5;
  const tRatio = typeof targetRatio === 'number' && Number.isFinite(targetRatio)
    ? Math.max(0.05, Math.min(0.95, targetRatio))
    : 0.5;

  // 4 Cardinal connection points on source node parameterized by sourceRatio
  const sHandles: HandlePoint[] = [
    { id: 'top', pos: Position.Top, x: sx + sw * sRatio, y: sy, dir: { x: 0, y: -1 } },
    { id: 'right', pos: Position.Right, x: sx + sw, y: sy + sh * sRatio, dir: { x: 1, y: 0 } },
    { id: 'bottom', pos: Position.Bottom, x: sx + sw * sRatio, y: sy + sh, dir: { x: 0, y: 1 } },
    { id: 'left', pos: Position.Left, x: sx, y: sy + sh * sRatio, dir: { x: -1, y: 0 } },
  ];

  // 4 Cardinal connection points on target node parameterized by targetRatio
  const tHandles: HandlePoint[] = [
    { id: 'top', pos: Position.Top, x: tx + tw * tRatio, y: ty, dir: { x: 0, y: 1 } },
    { id: 'right', pos: Position.Right, x: tx + tw, y: ty + th * tRatio, dir: { x: -1, y: 0 } },
    { id: 'bottom', pos: Position.Bottom, x: tx + tw * tRatio, y: ty + th, dir: { x: 0, y: -1 } },
    { id: 'left', pos: Position.Left, x: tx, y: ty + th * tRatio, dir: { x: 1, y: 0 } },
  ];

  const chosenS = sHandles.find(h => h.id === sourceHandleId);
  const chosenT = tHandles.find(h => h.id === targetHandleId);

  // If specific handles are explicitly constrained, respect the user's chosen faces
  if (chosenS && chosenT) {
    const cornerRadius = edgeType === 'step' ? 0 : edgeType === 'smoothstep' ? 12 : 24;
    const avoidance = computeAvoidancePath(
      { x: sx, y: sy, width: sw, height: sh },
      { x: chosenS.x, y: chosenS.y },
      chosenS.id,
      { x: tx, y: ty, width: tw, height: th },
      { x: chosenT.x, y: chosenT.y },
      chosenT.id,
      32,
      cornerRadius,
      edgeType,
      markerLengths
    );

    return {
      sourceX: chosenS.x,
      sourceY: chosenS.y,
      sourcePos: chosenS.pos,
      targetX: chosenT.x,
      targetY: chosenT.y,
      targetPos: chosenT.pos,
      sourceHandleId: chosenS.id,
      targetHandleId: chosenT.id,
      avoidancePath: avoidance?.path ?? null,
      labelX: avoidance?.labelX,
      labelY: avoidance?.labelY,
    };
  }

  // Automatic best face search if handles were not explicitly locked
  const candidateS = chosenS ? [chosenS] : sHandles;
  const candidateT = chosenT ? [chosenT] : tHandles;

  let bestS = candidateS[0];
  let bestT = candidateT[0];
  let bestScore = -Infinity;

  for (const s of candidateS) {
    for (const t of candidateT) {
      const vx = t.x - s.x;
      const vy = t.y - s.y;
      const dist = Math.hypot(vx, vy);
      if (dist < 1) continue;
      const ux = vx / dist;
      const uy = vy / dist;

      const sDot = s.dir.x * ux + s.dir.y * uy;
      const tDot = t.dir.x * ux + t.dir.y * uy;

      let score = sDot + tDot;
      // Severely penalize reverse/backward vector alignments
      if (sDot < 0) score -= 3 * Math.abs(sDot);
      if (tDot < 0) score -= 3 * Math.abs(tDot);
      score -= dist / 2000;

      if (score > bestScore) {
        bestScore = score;
        bestS = s;
        bestT = t;
      }
    }
  }

  const cornerRadius = edgeType === 'step' ? 0 : edgeType === 'smoothstep' ? 12 : 24;
  const avoidance = computeAvoidancePath(
    { x: sx, y: sy, width: sw, height: sh },
    { x: bestS.x, y: bestS.y },
    bestS.id,
    { x: tx, y: ty, width: tw, height: th },
    { x: bestT.x, y: bestT.y },
    bestT.id,
    32,
    cornerRadius,
    edgeType,
    markerLengths
  );

  return {
    sourceX: bestS.x,
    sourceY: bestS.y,
    sourcePos: bestS.pos,
    targetX: bestT.x,
    targetY: bestT.y,
    targetPos: bestT.pos,
    sourceHandleId: bestS.id,
    targetHandleId: bestT.id,
    avoidancePath: avoidance?.path ?? null,
    labelX: avoidance?.labelX,
    labelY: avoidance?.labelY,
  };
}
