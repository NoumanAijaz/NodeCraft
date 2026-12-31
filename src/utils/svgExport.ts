import { getSmoothStepPath, getStraightPath } from '@xyflow/react';
import type { Node, Edge } from '@xyflow/react';
import type { ShapeNodeData } from '../types/diagram';
import { colorGradients, getContrastingTextColor, getDefaultFillColor, sanitizeColor } from '../constants/colors';
import {
  computeAvoidancePath,
  getMarkerArrowLength,
  getSmartBezierPath,
  getSmartEdgeRouting,
} from './edgeRouting';

export type SvgBackgroundMode = 'transparent' | 'white';

export interface SVGExportOptions {
  padding?: number;
  includeBackground?: boolean;
  backgroundColor?: string;
}

export function buildSvgExportOptions(background: SvgBackgroundMode = 'transparent'): SVGExportOptions {
  return background === 'white'
    ? { padding: 50, includeBackground: true, backgroundColor: '#ffffff' }
    : { padding: 50, includeBackground: false };
}

export function filterDiagramForCanvas(
  nodes: Node[],
  edges: Edge[],
  activeCanvasId: string | null
): { nodes: Node[]; edges: Edge[] } {
  const filteredNodes = nodes.filter((n) => {
    const portalId = (n.data as ShapeNodeData | undefined)?.portalId;
    return activeCanvasId ? portalId === activeCanvasId : !portalId;
  });
  const visibleIds = new Set(filteredNodes.map((n) => n.id));
  const filteredEdges = edges.filter(
    (e) => visibleIds.has(e.source) && visibleIds.has(e.target)
  );
  return { nodes: filteredNodes, edges: filteredEdges };
}

// ---------- helpers ----------

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeNumeric(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'string' ? Number(value.trim()) : typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function sanitizeRotation(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  const r = Math.max(-360, Math.min(360, value));
  return String(r);
}

function sanitizeSvgPath(value: unknown): string {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (v.length > 250000) return '';
  if (!/^[\sMLHVCSQTAZmlhvcsqtaz0-9.,eE\-/]+$/.test(v)) return '';
  return escapeXml(v);
}

function sanitizeImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (/^https:\/\//i.test(v)) return v.length <= 500000 ? escapeXml(v) : null;
  if (/^http:\/\/localhost(?::\d+)?(?:\/|$)/i.test(v)) return v.length <= 500000 ? escapeXml(v) : null;
  if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,/i.test(v)) {
    // Match ShapeNode.tsx's 3,000,000-char cap so valid uploads up to 2 MB (~2.8M base64 chars) export cleanly.
    if (v.length >= 3_000_000) return null;
    const b64 = v.slice(v.indexOf(',') + 1);
    if (!b64.trim() || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) return null;
    return escapeXml(v);
  }
  return null;
}

function sanitizeStrokeDasharray(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (v.length > 30) return null;
  if (!/^[\d\s.,]+$/.test(v)) return null;
  return escapeXml(v);
}

function sanitizeBackgroundColor(value: unknown, fallback: string): string {
  return sanitizeColor(value, fallback);
}

function getAbsolutePosition(node: Node, allNodes: Node[]): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let current = node;
  const visited = new Set<string>([node.id]);
  while (current.parentId) {
    if (visited.has(current.parentId)) break;
    visited.add(current.parentId);
    const parent = allNodes.find(n => n.id === current.parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    current = parent;
  }
  return { x, y };
}

/** True when a node has usable geometry for export (finite pos + dims). */
function isRenderable(node: Node, allNodes: Node[]): boolean {
  const w = node.measured?.width ?? node.width ?? 150;
  const h = node.measured?.height ?? node.height ?? 50;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return false;
  const p = getAbsolutePosition(node, allNodes);
  return Number.isFinite(p.x) && Number.isFinite(p.y);
}

// ---------- bounding box ----------

function getNodeBounds(nodes: Node[]): { x: number; y: number; width: number; height: number } {
  if (nodes.length === 0) {
    return { x: 0, y: 0, width: 800, height: 600 };
  }

  let minX = Infinity, minY = Infinity;
  let maxX = -Infinity, maxY = -Infinity;
  for (const node of nodes) {
    if (!isRenderable(node, nodes)) continue;
    const w = node.measured?.width ?? node.width ?? 150;
    const h = node.measured?.height ?? node.height ?? 50;
    const p = getAbsolutePosition(node, nodes);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + w);
    maxY = Math.max(maxY, p.y + h);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return { x: 0, y: 0, width: 800, height: 600 };
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

// ---------- shape rendering ----------

function renderShape(
  node: Node,
  offsetX: number,
  offsetY: number,
  allNodes: Node[]
): string {
  const data = node.data as unknown as ShapeNodeData;
  const shapeType = data.shapeType || 'rectangle';
  if (!isRenderable(node, allNodes)) return '';
  const p = getAbsolutePosition(node, allNodes);
  const x = p.x - offsetX;
  const y = p.y - offsetY;
  const w = node.measured?.width || node.width || 150;
  const h = node.measured?.height || node.height || 50;
  const color = sanitizeColor(data.color, getDefaultFillColor(shapeType));
  const borderColor = sanitizeColor(data.borderColor, '#94a3b8');
  const borderWidth = sanitizeNumeric(data.borderWidth, 2, 0, 20);
  const imageUrl = data.imageUrl;

  const hexId = color.replace(/[^a-zA-Z0-9_-]/g, '');
  const hasPreset = !!colorGradients[color as keyof typeof colorGradients];
  const fillValue = color === 'transparent'
    ? 'transparent'
    : hasPreset ? `url(#grad-${hexId})` : escapeXml(color);
  const cylFillValue = color === 'transparent'
    ? 'transparent'
    : hasPreset ? `url(#cyl-grad-${hexId})` : escapeXml(color);
  const cylTopFillValue = color === 'transparent'
    ? 'transparent'
    : hasPreset ? `url(#cyl-top-grad-${hexId})` : escapeXml(color);

  switch (shapeType) {
    case 'circle': {
      const cx = x + w / 2;
      const cy = y + h / 2;
      return `<ellipse cx="${cx}" cy="${cy}" rx="${w / 2}" ry="${h / 2}"
          fill="${fillValue}" stroke="${escapeXml(borderColor)}" stroke-width="${borderWidth}" />`;
    }

    case 'diamond': {
      const pts = `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`;
      return `<polygon points="${pts}"
          fill="${fillValue}" stroke="${escapeXml(borderColor)}" stroke-width="${borderWidth}" stroke-linejoin="round" />`;
    }

    case 'cylinder': {
      const rx = w / 2;
      const ry = h * 0.15;
      const cx = x + rx;
      const topCy = y + ry;
      const bottomCy = y + h - ry;
      const safeBorder = escapeXml(borderColor);
      return `
        <path d="M ${x} ${topCy} L ${x} ${bottomCy} A ${rx} ${ry} 0 0 0 ${x + w} ${bottomCy} L ${x + w} ${topCy} A ${rx} ${ry} 0 0 0 ${x} ${topCy} Z"
          fill="${cylFillValue}" stroke="${safeBorder}" stroke-width="${borderWidth}" />
        <ellipse cx="${cx}" cy="${topCy}" rx="${rx}" ry="${ry}"
          fill="${cylTopFillValue}" stroke="${safeBorder}" stroke-width="${borderWidth}" />
        <path d="M ${x} ${y + h * 0.4} A ${rx} ${ry} 0 0 0 ${x + w} ${y + h * 0.4}"
          fill="none" stroke="${safeBorder}" stroke-width="${borderWidth}" stroke-opacity="0.4" />
        <path d="M ${x} ${y + h * 0.7} A ${rx} ${ry} 0 0 0 ${x + w} ${y + h * 0.7}"
          fill="none" stroke="${safeBorder}" stroke-width="${borderWidth}" stroke-opacity="0.4" />`;
    }

    case 'sticky': {
      const fs = 20;
      const safeBorder = escapeXml(borderColor);
      const pts = `${x + fs},${y} ${x + w},${y} ${x + w},${y + h - fs} ${x + w - fs},${y + h - fs} ${x},${y + h} ${x},${y}`;
      return `
        <polygon points="${pts}"
          fill="${fillValue}" stroke="${safeBorder}" stroke-width="${borderWidth}" stroke-linejoin="round" />
        <polygon points="${x + fs},${y} ${x + fs + 10},${y} ${x + fs + 10},${y + 10}"
          fill="${safeBorder}" opacity="0.3" />`;
    }

    case 'image': {
      const r = 8;
      const safeBorder = escapeXml(borderColor);
      let svg = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"
          fill="${fillValue}" stroke="${safeBorder}" stroke-width="${borderWidth}" />`;

      const sanitizedUrl = sanitizeImageUrl(imageUrl);
      if (sanitizedUrl) {
        // Use clipPath for rounded corners on image
        const clipId = `clip-img-${node.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
        svg += `
        <clipPath id="${escapeXml(clipId)}">
          <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" />
        </clipPath>
        <image href="${sanitizedUrl}" xlink:href="${sanitizedUrl}" x="${x}" y="${y}" width="${w}" height="${h}"
          preserveAspectRatio="xMidYMid slice" clip-path="url(#${escapeXml(clipId)})" />`;
      } else {
        // Placeholder icon for "Double-click to upload"
        const iconX = x + w / 2;
        const iconY = y + h / 2 - 10;
        svg += `
        <g opacity="0.4">
          <rect x="${iconX - 14}" y="${iconY - 14}" width="28" height="28" rx="4"
            fill="none" stroke="${safeBorder}" stroke-width="1.5" />
          <path d="M ${iconX - 6} ${iconY + 6} L ${iconX - 2} ${iconY} L ${iconX + 2} ${iconY + 4} L ${iconX + 6} ${iconY - 2}"
            fill="none" stroke="${safeBorder}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
        </g>
        <text x="${iconX}" y="${iconY + 28}"
          text-anchor="middle" dominant-baseline="middle"
          font-family="system-ui, -apple-system, sans-serif" font-size="10"
          fill="#94a3b8">Double-click to upload</text>`;
      }
      return svg;
    }

    case 'text':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}" stroke="none" />`;

    case 'sticker': {
      // Emoji sticker — render large emoji centered in an invisible box.
      const emoji = data.stickerEmoji || (data.label && data.label !== 'New Node' ? data.label : '⭐');
      const cx = x + w / 2;
      const cy = y + h / 2;
      const rotVal = sanitizeRotation(data.rotation);
      const rot = rotVal ? ` transform="rotate(${escapeXml(rotVal)} ${cx} ${cy})"` : '';
      const fontSize = sanitizeNumeric(Math.min(w, h) * 0.78, 40, 4, 2000);
      return `<text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central"${rot} font-size="${fontSize}" font-family="system-ui, 'Apple Color Emoji', 'Segoe UI Emoji', sans-serif">${escapeXml(emoji)}</text>`;
    }

    case 'frame': {
      // Dashed border frame with a title tab in the top-left.
      const title = typeof data.label === 'string' ? data.label.slice(0, 120) : '';
      const stroke = sanitizeColor(data.borderColor, '#94a3b8');
      const bw = sanitizeNumeric(data.borderWidth, 4, 0, 20);
      const safeStroke = escapeXml(stroke);
      let svg = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" ry="12" fill="${color}" stroke="${safeStroke}" stroke-width="${bw}" stroke-dasharray="8 4" />`;
      if (title) {
        const safeTitle = escapeXml(title);
        const titleWidth = Math.max(40, Math.min(200, title.length * 9 + 16));
        svg += `<rect x="${x}" y="${y}" width="${titleWidth}" height="22" rx="6" fill="${safeStroke}" />`;
        svg += `<text x="${x + 8}" y="${y + 15}" font-family="system-ui, -apple-system, sans-serif" font-size="13" font-weight="700" fill="#ffffff">${safeTitle}</text>`;
      }
      return svg;
    }

    case 'card': {
      // Jira-style task card: rounded rect with colored left border, header status, and footer info
      const statusColors: Record<string, string> = {
        todo: '#ef4444',
        'in-progress': '#f59e0b',
        done: '#10b981',
      };
      const statusLabels: Record<string, string> = {
        todo: 'TO DO',
        'in-progress': 'IN PROGRESS',
        done: 'DONE',
      };
      const statusKey = typeof data.status === 'string' && statusColors[data.status] ? data.status : 'todo';
      const accent = statusColors[statusKey] || '#cbd5e1';
      const statusText = statusLabels[statusKey] || 'TO DO';
      const fill = sanitizeColor(data.color, '#ffffff');
      
      let svg = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" ry="8" fill="${escapeXml(fill)}" stroke="#e2e8f0" stroke-width="1" />`;
      svg += `<rect x="${x}" y="${y}" width="5" height="${h}" fill="${escapeXml(accent)}" />`;
      
      // Header: Status badge
      const badgeWidth = Math.max(45, statusText.length * 6 + 10);
      svg += `<rect x="${x + w - badgeWidth - 8}" y="${y + 6}" width="${badgeWidth}" height="14" rx="3" fill="${escapeXml(accent)}" fill-opacity="0.15" stroke="${escapeXml(accent)}" stroke-width="0.5" />`;
      svg += `<text x="${x + w - badgeWidth / 2 - 8}" y="${y + 13}" text-anchor="middle" dominant-baseline="middle" font-family="system-ui, -apple-system, sans-serif" font-size="8" font-weight="700" fill="${escapeXml(accent)}">${escapeXml(statusText)}</text>`;
      
      // Divider
      svg += `<line x1="${x + 8}" y1="${y + h - 22}" x2="${x + w - 8}" y2="${y + h - 22}" stroke="#f1f5f9" stroke-width="1" />`;
      
      // Footer metadata
      const assignee = typeof data.assignee === 'string' ? data.assignee.slice(0, 80) : 'Unassigned';
      svg += `<text x="${x + 10}" y="${y + h - 10}" dominant-baseline="middle" font-family="system-ui, -apple-system, sans-serif" font-size="9" fill="#64748b">👤 ${escapeXml(assignee)}</text>`;
      if (typeof data.dueDate === 'string' && data.dueDate) {
        const due = data.dueDate.slice(0, 30);
        svg += `<text x="${x + w - 10}" y="${y + h - 10}" text-anchor="end" dominant-baseline="middle" font-family="system-ui, -apple-system, sans-serif" font-size="9" fill="#64748b">📅 ${escapeXml(due)}</text>`;
      }
      return svg;
    }

    case 'portal': {
      // Radial gradient circle for portals.
      const cx = x + w / 2;
      const cy = y + h / 2;
      const r = Math.min(w, h) / 2;
      if (color !== getDefaultFillColor('portal')) {
        return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}" stroke="#60a5fa" stroke-width="2" />`;
      }
      const gradId = `portal-${node.id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
      return `<defs><radialGradient id="${escapeXml(gradId)}" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stop-color="#3b82f6" />
          <stop offset="50%" stop-color="#1e3a8a" />
          <stop offset="100%" stop-color="#0f172a" />
        </radialGradient></defs>
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${escapeXml(gradId)})" stroke="#60a5fa" stroke-width="2" />`;
    }

    case 'drawing': {
      // Freehand pen sketch — render the stored SVG path inside a translated box.
      const path = sanitizeSvgPath(data.svgPath);
      const colorSafe = sanitizeColor(data.color, '#3b82f6');
      const strokeW = sanitizeNumeric(data.borderWidth, 3, 1, 20);
      return `<g transform="translate(${x} ${y})"><path d="${path}" fill="none" stroke="${escapeXml(colorSafe)}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round" /></g>`;
    }

    default: // rectangle
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" ry="8"
          fill="${fillValue}" stroke="${escapeXml(borderColor)}" stroke-width="${borderWidth}" />`;
  }
}

// ---------- text rendering ----------

function renderText(
  node: Node,
  offsetX: number,
  offsetY: number,
  allNodes: Node[]
): string {
  const data = node.data as unknown as ShapeNodeData;
  const shapeType = data.shapeType || 'rectangle';
  if (!isRenderable(node, allNodes)) return '';
  const label = (shapeType === 'sticker' ? data.stickerEmoji : data.label) || '';
  // Mirror the ShapeNode auto-size logic for stickies so exports match.
  const stickyAutoFontSize = (text: string) => {
    const len = text.length;
    if (len < 20) return 18;
    if (len < 60) return 14;
    if (len < 120) return 11;
    return 9;
  };
  const rawFontSize = shapeType === 'sticky' ? (data.fontSize || stickyAutoFontSize(label as string)) : (data.fontSize || 14);
  const fontSize = sanitizeNumeric(rawFontSize, 14, 6, 72);
  const align = data.align || 'center';
  const defaultPortal = shapeType === 'portal' && sanitizeColor(data.color, getDefaultFillColor('portal')) === getDefaultFillColor('portal');
  const defaultTextColor = defaultPortal
    ? '#ffffff'
    : shapeType === 'text' && sanitizeColor(data.color, getDefaultFillColor('text')) === 'transparent'
      ? '#1e293b'
      : getContrastingTextColor(data.color);
  const textColor = sanitizeColor(data.textColor, defaultTextColor);
  const bold = data.bold === true;
  const italic = data.italic === true;
  const fontFamily = data.fontFamily || 'sans';

  const fontMap: Record<string, string> = {
    sans: 'system-ui, -apple-system, sans-serif',
    serif: 'Georgia, Cambria, "Times New Roman", Times, serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    handwriting: '"Kalam", "Caveat", cursive',
  };
  const fontFam = fontMap[typeof fontFamily === 'string' ? fontFamily : 'sans'] || fontMap.sans;
  // Use absolute position for grouped nodes (mirrors renderShape).
  const absPos = (n: Node): { x: number; y: number } => {
    let x = n.position.x;
    let y = n.position.y;
    let current = n;
    const visited = new Set<string>([n.id]);
    while (current.parentId) {
      if (visited.has(current.parentId)) break;
      visited.add(current.parentId);
      const parent = allNodes.find(p => p.id === current.parentId);
      if (!parent) break;
      x += parent.position.x;
      y += parent.position.y;
      current = parent;
    }
    return { x, y };
  };
  const p = absPos(node);
  const x = p.x - offsetX;
  const y = p.y - offsetY;
  const w = node.measured?.width || node.width || 150;
  const h = node.measured?.height || node.height || 50;

  const textX = x + w / 2;
  const textY = y + h / 2;
  const textAnchor = align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle';
  const textAnchorX = align === 'left' ? x + 12 : align === 'right' ? x + w - 12 : textX;

  if (shapeType === 'image') {
    if (!label) return '';
    const caption = String(label).slice(0, 120);
    const captionH = 24;
    const captionY = y + h - captionH;
    const captionTextY = captionY + captionH / 2;
    const fontWeight = bold ? '700' : '500';
    const fontStyle = italic ? 'italic' : 'normal';
    return `
      <rect x="${x + 2}" y="${captionY - 2}" width="${w - 4}" height="${captionH}"
        fill="#0f172a" fill-opacity="0.6" rx="6" ry="6" />
      <text x="${textX}" y="${captionTextY}"
        text-anchor="middle" dominant-baseline="middle"
        font-family="${escapeXml(fontFam)}" font-size="11"
        fill="#ffffff" font-weight="${fontWeight}" font-style="${fontStyle}">${escapeXml(caption)}</text>`;
  }

  // Skip text rendering for sticker (emoji is in renderShape), drawing, frame title (already in shape).
  if (shapeType === 'sticker' || shapeType === 'drawing' || shapeType === 'frame') return '';

  if (!label) return '';

  const labelStr = String(label).slice(0, 2000);
  const lines = labelStr.split('\n').slice(0, 50);
  const lineSpacing = fontSize * 1.2;
  const textCenterY = shapeType === 'cylinder' ? textY + (h * 0.08) : textY;
  const startY = textCenterY - ((lines.length - 1) * lineSpacing) / 2;

  let tspans = '';
  lines.forEach((line, i) => {
    const safeLine = escapeXml(line.slice(0, 500));
    tspans += `<tspan x="${textAnchorX}" dy="${i === 0 ? 0 : lineSpacing}" text-anchor="${textAnchor}">${safeLine}</tspan>`;
  });

  const fontWeight = bold ? '700' : '400';
  const fontStyle = italic ? 'italic' : 'normal';

  return `
    <text x="${textAnchorX}" y="${startY}"
      dominant-baseline="middle"
      font-family="${escapeXml(fontFam)}" font-size="${fontSize}"
      fill="${escapeXml(textColor)}" font-weight="${fontWeight}" font-style="${fontStyle}">${tspans}</text>`;
}

// ---------- main export ----------

export function exportToSVG(
  nodes: Node[],
  edges: Edge[],
  options: SVGExportOptions = {}
): string {
  const { padding = 50, includeBackground, backgroundColor: rawBg } = options;
  const trimmedBg = typeof rawBg === 'string' ? rawBg.trim() : undefined;
  const isExplicitTransparent =
    trimmedBg !== undefined &&
    (trimmedBg.toLowerCase() === 'transparent' || trimmedBg.toLowerCase() === 'none');
  const shouldRenderBackground =
    includeBackground === false || isExplicitTransparent
      ? false
      : includeBackground === true || trimmedBg !== undefined;
  const backgroundColor = isExplicitTransparent
    ? '#ffffff'
    : sanitizeBackgroundColor(trimmedBg ?? '#ffffff', '#ffffff');

  const bounds = getNodeBounds(nodes);
  // Guard against non-finite/absurd values but allow large real diagrams
  const safeW = Number.isFinite(bounds.width + padding * 2) ? bounds.width + padding * 2 : 800;
  const safeH = Number.isFinite(bounds.height + padding * 2) ? bounds.height + padding * 2 : 600;
  const svgWidth = Math.min(Math.max(safeW, 100), 100000);
  const svgHeight = Math.min(Math.max(safeH, 100), 100000);

  const offsetX = bounds.x - padding;
  const offsetY = bounds.y - padding;

  // ===== Build <defs> =====
  let defs = '';

  // Color gradient definitions
  Object.entries(colorGradients).forEach(([hex, grad]) => {
    const hexId = hex.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeHexId = escapeXml(hexId);
    const safeGrad0 = escapeXml(String(grad[0]));
    const safeGrad1 = escapeXml(String(grad[1]));
    defs += `
    <linearGradient id="grad-${safeHexId}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${safeGrad0}" />
      <stop offset="100%" stop-color="${safeGrad1}" />
    </linearGradient>
    <linearGradient id="cyl-grad-${safeHexId}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="${safeGrad0}" />
      <stop offset="100%" stop-color="${safeGrad1 === '#ffffff' ? '#e2e8f0' : safeGrad1}" />
    </linearGradient>
    <linearGradient id="cyl-top-grad-${safeHexId}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.6" />
      <stop offset="100%" stop-color="${safeGrad0}" />
    </linearGradient>`;
  });

  // Drop shadow filters & Dash flow animation keyframes & web fonts
  defs += `
    <style>
      @import url('https://fonts.googleapis.com/css2?family=Caveat:wght@400;700&amp;family=Kalam:wght@400;700&amp;display=swap');
      @keyframes edge-flow {
        from {
          stroke-dashoffset: 20;
        }
        to {
          stroke-dashoffset: 0;
        }
      }
      .animated-flow {
        stroke-dasharray: 6, 6;
        animation: edge-flow 1.2s linear infinite;
      }
    </style>
    <filter id="drop-shadow" x="-10%" y="-10%" width="130%" height="130%">
      <feDropShadow dx="0" dy="2" stdDeviation="3" flood-color="#000000" flood-opacity="0.1" />
    </filter>`;

  // Arrow marker — collect all unique edge colors
  const markerColors = new Set<string>();
  for (const edge of edges) {
    const style = edge.style as { stroke?: string } | undefined;
    const raw = style?.stroke || '#94a3b8';
    markerColors.add(sanitizeColor(raw, '#94a3b8'));
  }
  if (markerColors.size === 0) markerColors.add('#94a3b8');

  for (const color of markerColors) {
    const safeColor = escapeXml(sanitizeColor(color, '#94a3b8'));
    const markerId = `arrow-${safeColor.replace(/[^a-zA-Z0-9]/g, '')}`;
    defs += `
    <marker id="${escapeXml(markerId)}" viewBox="-10 -10 20 20" refX="0" refY="0"
      markerWidth="20" markerHeight="20" markerUnits="strokeWidth" orient="auto-start-reverse">
      <polyline points="-5,-4 0,0 -5,4 -5,-4" fill="${safeColor}" stroke="${safeColor}" stroke-width="1" stroke-linecap="round" stroke-linejoin="round" />
    </marker>`;
  }

  // ===== Assemble SVG =====
  let svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     xmlns:xlink="http://www.w3.org/1999/xlink"
     width="${svgWidth}" height="${svgHeight}"
     viewBox="0 0 ${svgWidth} ${svgHeight}">
  <defs>${defs}
  </defs>`;

  if (shouldRenderBackground) {
    svg += `\n  <rect width="${svgWidth}" height="${svgHeight}" fill="${escapeXml(backgroundColor)}" />`;
  }

  svg += '\n  <g>';

  // ---- Draw edges (behind nodes) ----
  for (const edge of edges) {
    const sourceNode = nodes.find((n) => n.id === edge.source);
    const targetNode = nodes.find((n) => n.id === edge.target);
    if (!sourceNode || !targetNode) continue;
    if (!isRenderable(sourceNode, nodes) || !isRenderable(targetNode, nodes)) continue;

    const edgeType = typeof edge.type === 'string' ? edge.type : 'default';
    const style = edge.style as { strokeWidth?: unknown; stroke?: unknown; strokeDasharray?: unknown } | undefined;
    const strokeWidth = sanitizeNumeric(style?.strokeWidth, 2, 0, 20);
    const stroke = sanitizeColor(style?.stroke, '#94a3b8');
    const dashRaw = sanitizeStrokeDasharray(style?.strokeDasharray);
    const dashAttr = dashRaw ? `stroke-dasharray="${dashRaw}"` : '';
    const safeStroke = escapeXml(stroke);
    const markerId = `arrow-${safeStroke.replace(/[^a-zA-Z0-9]/g, '')}`;

    // IMPORTANT: compute path in *offset* coordinate space so it matches node rendering
    const sRatio = typeof (edge.data as any)?.sourceRatio === 'number' ? (edge.data as any).sourceRatio : 0.5;
    const tRatio = typeof (edge.data as any)?.targetRatio === 'number' ? (edge.data as any).targetRatio : 0.5;
    const markerStartLength = edge.markerStart ? getMarkerArrowLength({ width: 20 }, strokeWidth) : 0;
    const markerEndLength = edge.markerEnd ? getMarkerArrowLength({ width: 20 }, strokeWidth) : 0;

    const routing = getSmartEdgeRouting(
      sourceNode,
      targetNode,
      edge.sourceHandle,
      edge.targetHandle,
      nodes,
      sRatio,
      tRatio,
      edgeType,
      { markerStartLength, markerEndLength }
    );
    const sx = routing.sourceX - offsetX;
    const sy = routing.sourceY - offsetY;
    const tx = routing.targetX - offsetX;
    const ty = routing.targetY - offsetY;

    let pathD = '';
    let lx = (sx + tx) / 2;
    let ly = (sy + ty) / 2;

    if (routing.avoidancePath) {
      const cornerRadius = edgeType === 'step' ? 0 : edgeType === 'smoothstep' ? 12 : 24;
      const sBox = {
        x: ((sourceNode as any).internals?.positionAbsolute?.x ?? getAbsolutePosition(sourceNode, nodes).x) - offsetX,
        y: ((sourceNode as any).internals?.positionAbsolute?.y ?? getAbsolutePosition(sourceNode, nodes).y) - offsetY,
        width: sourceNode.measured?.width ?? sourceNode.width ?? 150,
        height: sourceNode.measured?.height ?? sourceNode.height ?? 50,
      };
      const tBox = {
        x: ((targetNode as any).internals?.positionAbsolute?.x ?? getAbsolutePosition(targetNode, nodes).x) - offsetX,
        y: ((targetNode as any).internals?.positionAbsolute?.y ?? getAbsolutePosition(targetNode, nodes).y) - offsetY,
        width: targetNode.measured?.width ?? targetNode.width ?? 150,
        height: targetNode.measured?.height ?? targetNode.height ?? 50,
      };
      const shiftedAvoidance = computeAvoidancePath(
        sBox,
        { x: sx, y: sy },
        routing.sourceHandleId,
        tBox,
        { x: tx, y: ty },
        routing.targetHandleId,
        32,
        cornerRadius,
        edgeType,
        { markerStartLength, markerEndLength }
      );
      if (shiftedAvoidance) {
        pathD = shiftedAvoidance.path;
        lx = shiftedAvoidance.labelX;
        ly = shiftedAvoidance.labelY;
      }
    }

    if (!pathD) {
      if (edgeType === 'straight') {
        const [p, x, y] = getStraightPath({ sourceX: sx, sourceY: sy, targetX: tx, targetY: ty });
        pathD = p;
        lx = x;
        ly = y;
      } else if (edgeType === 'step') {
        const [p, x, y] = getSmoothStepPath({
          sourceX: sx,
          sourceY: sy,
          sourcePosition: routing.sourcePos,
          targetX: tx,
          targetY: ty,
          targetPosition: routing.targetPos,
          borderRadius: 0,
        });
        pathD = p;
        lx = x;
        ly = y;
      } else if (edgeType === 'smoothstep') {
        const [p, x, y] = getSmoothStepPath({
          sourceX: sx,
          sourceY: sy,
          sourcePosition: routing.sourcePos,
          targetX: tx,
          targetY: ty,
          targetPosition: routing.targetPos,
          borderRadius: 12,
        });
        pathD = p;
        lx = x;
        ly = y;
      } else {
        const [p, x, y] = getSmartBezierPath({
          sourceX: sx,
          sourceY: sy,
          sourcePosition: routing.sourcePos,
          targetX: tx,
          targetY: ty,
          targetPosition: routing.targetPos,
          markerStartLength,
          markerEndLength,
        });
        pathD = p;
        lx = x;
        ly = y;
      }
    }

    const hasMarkerStart = !!edge.markerStart;
    const hasMarkerEnd = !!edge.markerEnd;
    const markerStartAttr = hasMarkerStart ? `marker-start="url(#${escapeXml(markerId)})"` : '';
    const markerEndAttr = hasMarkerEnd ? `marker-end="url(#${escapeXml(markerId)})"` : '';

    svg += `
    <path d="${escapeXml(pathD)}"
      fill="none" stroke="${safeStroke}" stroke-width="${strokeWidth}" ${dashAttr}
      ${markerStartAttr} ${markerEndAttr} />`;

    if (edge.animated) {
      svg += `
    <path d="${escapeXml(pathD)}"
      fill="none" stroke="${safeStroke}" stroke-width="${strokeWidth}"
      class="animated-flow" />`;
    }

    // Edge Label rendering
    if (edge.label && typeof edge.label === 'string') {
      const safeLabel = escapeXml(String(edge.label).slice(0, 200));
      const labelLength = safeLabel.length;
      const rectWidth = Math.max(60, Math.min(300, labelLength * 6 + 10));

      svg += `
      <g>
        <rect x="${lx - rectWidth / 2}" y="${ly - 9}" width="${rectWidth}" height="18" rx="4" fill="${escapeXml(backgroundColor)}" fill-opacity="0.95" stroke="${safeStroke}" stroke-width="0.5" />
        <text x="${lx}" y="${ly}" text-anchor="middle" dominant-baseline="middle"
          font-family="system-ui, -apple-system, sans-serif" font-size="9" font-weight="600" fill="${safeStroke}">${safeLabel}</text>
      </g>`;
    }
  }

  // ---- Draw nodes ----
  const getNodeZ = (n: Node) => {
    if (typeof n.zIndex === 'number' && Number.isFinite(n.zIndex)) return n.zIndex;
    const styleZ = (n.style as { zIndex?: unknown } | undefined)?.zIndex;
    return typeof styleZ === 'number' && Number.isFinite(styleZ) ? styleZ : 0;
  };
  const orderedNodes = [...nodes].sort((a, b) => getNodeZ(a) - getNodeZ(b));
  for (const node of orderedNodes) {
    svg += `
    <g filter="url(#drop-shadow)">`;
    svg += renderShape(node, offsetX, offsetY, nodes);
    svg += renderText(node, offsetX, offsetY, nodes);
    svg += `
    </g>`;
  }

  svg += `
  </g>
</svg>`;

  return svg;
}

export function downloadSVG(svgContent: string, filename: string = 'diagram.svg'): void {
  const blob = new Blob([svgContent], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Revoke async — immediate revoke can abort the download in Firefox/Safari
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copySvgToClipboard(svgContent: string): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
    throw new Error('Clipboard API is not available');
  }
  await navigator.clipboard.writeText(svgContent);
}
