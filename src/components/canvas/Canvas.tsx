import React, { useCallback, useRef, useEffect, useState, useMemo } from 'react';
import {
  ReactFlow,
  Background,
  MiniMap,
  ReactFlowProvider,
  useReactFlow,
  SelectionMode,
  BackgroundVariant,
  Panel,
  ConnectionMode,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { useDiagramStore, getAbsolutePosition, isPortalMatch } from '../../store/useDiagramStore';
import { ShapeNode } from './nodes/ShapeNode';
import { SmartEdge } from './edges/SmartEdge';
import type { ShapeType, ShapeNodeData } from '../../types/diagram';
import { getDefaultFillColor } from '../../constants/colors';
import { ContextToolbar } from './ContextToolbar';
import { MultiSelectToolbar } from './MultiSelectToolbar';
import { CanvasContextMenu } from './CanvasContextMenu';
import { TimeTravelPlayer } from './TimeTravelPlayer';


import { TimerWidget } from './TimerWidget';
import { ShortcutsModal } from '../ui/ShortcutsModal';
import { CommandPalette } from '../ui/CommandPalette';
import { useToast } from '../../context/ToastContext';
import { Presentation, Notebook, Zap, ChevronLeft, ChevronRight, Pencil, Eraser } from 'lucide-react';

// Store reference to ReactFlow instance
let reactFlowInstance: ReturnType<typeof useReactFlow> | null = null;

function getReactFlowInstance() {
  return reactFlowInstance;
}

// Custom hook to store the ReactFlow instance
function useStoreReactFlowInstance() {
  const rf = useReactFlow();
  useEffect(() => {
    reactFlowInstance = rf;
    useDiagramStore.getState().setReactFlowInstance(rf);
  }, [rf]);
}

const renderMarkdown = (md: string) => {
  if (!md.trim()) return '<p class="text-gray-400 italic text-xs">No notes yet. Type something in the Edit tab!</p>';
  let html = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  // Use [^\n] instead of .* so the greedy match doesn't swallow the entire
  // string when `s` (dotall) is enabled by a future flag change — and more
  // importantly, so the match stays bounded to a single line.
  html = html.replace(/^# ([^\n]*)\s*$/gm, '<h1 class="text-base font-bold text-gray-900 dark:text-white border-b border-gray-200 dark:border-gray-700 pb-1 mt-3 mb-1.5">$1</h1>');
  html = html.replace(/^## ([^\n]*)\s*$/gm, '<h2 class="text-sm font-bold text-gray-800 dark:text-gray-200 mt-2.5 mb-1">$1</h2>');
  html = html.replace(/^### ([^\n]*)\s*$/gm, '<h3 class="text-xs font-bold text-gray-700 dark:text-gray-300 mt-2 mb-0.5">$1</h3>');
  html = html.replace(/\*\*([^\n]+?)\*\*/g, '<strong class="font-bold text-gray-900 dark:text-white">$1</strong>');
  html = html.replace(/\*([^\n*]+?)\*/g, '<em class="italic">$1</em>');
  html = html.replace(/^> ([^\n]*)\s*$/gm, '<blockquote class="border-l-4 border-blue-500 pl-2 text-gray-500 dark:text-gray-400 italic my-2">$1</blockquote>');
  html = html.replace(/^- ([^\n]*)\s*$/gm, '<li class="list-disc ml-4 text-xs text-gray-700 dark:text-gray-300 my-1">$1</li>');
  html = html.replace(/\n$/gim, '<br />');
  const lines = html.split('\n');
  const processed = lines.map(line => {
    if (!line.trim()) return '<div class="h-2"></div>';
    if (line.startsWith('<h') || line.startsWith('<li') || line.startsWith('<blockquote') || line.startsWith('<div')) return line;
    return `<p class="text-xs text-gray-600 dark:text-gray-300 leading-relaxed my-1.5">${line}</p>`;
  });
  return processed.join('');
};

const nodeTypes = {
  shape: ShapeNode,
};

const edgeTypes = {
  default: SmartEdge,
  bezier: SmartEdge,
  straight: SmartEdge,
  step: SmartEdge,
  smoothstep: SmartEdge,
};

function isNodeOnCanvas(node: { data: Record<string, unknown> }, canvasId: string | null) {
  return canvasId ? node.data.portalId === canvasId : !node.data.portalId;
}

function runSelectionWithoutHistory(fn: () => void) {
  const temporal = useDiagramStore.temporal.getState();
  const wasTracking = temporal.isTracking;
  if (wasTracking) temporal.pause();
  try {
    fn();
  } finally {
    if (wasTracking) temporal.resume();
  }
}

interface GuideLine {
  pos: number;
  start: number;
  end: number;
}

function computeMagneticSnap(
  node: { id: string; parentId?: string; position: { x: number; y: number }; measured?: { width?: number; height?: number }; width?: number; height?: number },
  allNodes: Array<{ id: string; parentId?: string; position: { x: number; y: number }; measured?: { width?: number; height?: number }; width?: number; height?: number; data: Record<string, unknown> }>,
  activeCanvasId: string | null,
  threshold = 6
): { dx: number; dy: number; guides: { v: GuideLine[]; h: GuideLine[] } } {
  const dragW = node.measured?.width ?? node.width ?? 150;
  const dragH = node.measured?.height ?? node.height ?? 80;

  type Cand = { delta: number; pos: number; start: number; end: number };
  let bestX: Cand | null = null;
  let bestY: Cand | null = null;

  for (const other of allNodes) {
    if (other.id === node.id || other.parentId || !isNodeOnCanvas(other, activeCanvasId)) continue;
    const ow: number = other.measured?.width ?? other.width ?? 150;
    const oh: number = other.measured?.height ?? other.height ?? 80;
    if (!Number.isFinite(other.position.x) || !Number.isFinite(ow)) continue;

    const oLeft = other.position.x, oCenter = oLeft + ow / 2, oRight = oLeft + ow;
    const dLeft = node.position.x, dCenter = dLeft + dragW / 2, dRight = dLeft + dragW;
    for (const [oVal, dVal] of [[oLeft, dLeft], [oCenter, dCenter], [oRight, dRight]] as const) {
      const delta = dVal - oVal;
      if (Math.abs(delta) <= threshold && (!bestX || Math.abs(delta) < Math.abs(bestX.delta))) {
        bestX = { delta, pos: oVal, start: other.position.y, end: other.position.y + oh };
      }
    }

    if (!Number.isFinite(other.position.y) || !Number.isFinite(oh)) continue;
    const oTop = other.position.y, oMid = oTop + oh / 2, oBot = oTop + oh;
    const dTop = node.position.y, dMid = dTop + dragH / 2, dBot = dTop + dragH;
    for (const [oVal, dVal] of [[oTop, dTop], [oMid, dMid], [oBot, dBot]] as const) {
      const delta = dVal - oVal;
      if (Math.abs(delta) <= threshold && (!bestY || Math.abs(delta) < Math.abs(bestY.delta))) {
        bestY = { delta, pos: oVal, start: other.position.x, end: other.position.x + ow };
      }
    }
  }

  return {
    dx: bestX ? -bestX.delta : 0,
    dy: bestY ? -bestY.delta : 0,
    guides: {
      v: bestX ? [{ pos: bestX.pos, start: bestX.start, end: bestX.end }] : [],
      h: bestY ? [{ pos: bestY.pos, start: bestY.start, end: bestY.end }] : [],
    },
  };
}

function CanvasContent() {
  // Use individual selectors (or useShallow) instead of destructuring the whole
  // store — destructuring the whole store causes Canvas to re-render on every
  // single state change (zoom, pan, theme toggle, notes typing, etc.).
  const nodes = useDiagramStore((s) => s.nodes);
  const edges = useDiagramStore((s) => s.edges);
  const onNodesChange = useDiagramStore((s) => s.onNodesChange);
  const onEdgesChange = useDiagramStore((s) => s.onEdgesChange);
  const onConnect = useDiagramStore((s) => s.onConnect);
  const onReconnect = useDiagramStore((s) => s.onReconnect);
  const [isConnecting, setIsConnecting] = useState(false);
  const connectingFromRef = useRef<{ nodeId: string; handleId: string | null } | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    type: 'node' | 'edge' | 'pane';
    targetId?: string;
    isLocked?: boolean;
  } | null>(null);

  const handleNodeContextMenu = useCallback((event: React.MouseEvent, node: any) => {
    event.preventDefault();
    event.stopPropagation();
    const store = useDiagramStore.getState();
    if (store.presentationMode) return;
    if (!node.selected) {
      runSelectionWithoutHistory(() => {
        const hasSelectedEdge = store.edges.some((e) => e.selected);
        useDiagramStore.setState({
          nodes: store.nodes.map((n) => ({ ...n, selected: n.id === node.id })),
          ...(hasSelectedEdge ? { edges: store.edges.map((e) => ({ ...e, selected: false })) } : {}),
        });
      });
    }
    const isNodeLocked = !!(node.data as ShapeNodeData)?.locked;
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      type: 'node',
      targetId: node.id,
      isLocked: isNodeLocked,
    });
  }, []);

  const handleEdgeContextMenu = useCallback((event: React.MouseEvent, edge: any) => {
    event.preventDefault();
    event.stopPropagation();
    const store = useDiagramStore.getState();
    if (store.presentationMode) return;
    runSelectionWithoutHistory(() => {
      const hasSelectedNode = store.nodes.some((n) => n.selected);
      const edgeSelectionDiffers = store.edges.some((e) => Boolean(e.selected) !== (e.id === edge.id));
      if (hasSelectedNode || edgeSelectionDiffers) {
        useDiagramStore.setState({
          ...(hasSelectedNode ? { nodes: store.nodes.map((n) => ({ ...n, selected: false })) } : {}),
          ...(edgeSelectionDiffers ? { edges: store.edges.map((e) => ({ ...e, selected: e.id === edge.id })) } : {}),
        });
      }
    });
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      type: 'edge',
      targetId: edge.id,
    });
  }, []);

  const handlePaneContextMenu = useCallback((event: MouseEvent | React.MouseEvent) => {
    event.preventDefault();
    if (useDiagramStore.getState().presentationMode) return;
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      type: 'pane',
    });
  }, []);
  const handleElementClick = useCallback(() => setContextMenu(null), []);
  const addNode = useDiagramStore((s) => s.addNode);
  const addChildNode = useDiagramStore((s) => s.addChildNode);
  const addSiblingNode = useDiagramStore((s) => s.addSiblingNode);
  const theme = useDiagramStore((s) => s.theme);
  const snapToGrid = useDiagramStore((s) => s.snapToGrid);
  const gridSize = useDiagramStore((s) => s.gridSize);
  const toggleSnapToGrid = useDiagramStore((s) => s.toggleSnapToGrid);
  const setGridSize = useDiagramStore((s) => s.setGridSize);
  const showHelpModal = useDiagramStore((s) => s.showHelpModal);
  const setShowHelpModal = useDiagramStore((s) => s.setShowHelpModal);
  const gridType = useDiagramStore((s) => s.gridType);
  const setGridType = useDiagramStore((s) => s.setGridType);
  const presentationMode = useDiagramStore((s) => s.presentationMode);
  const setPresentationMode = useDiagramStore((s) => s.setPresentationMode);
  const canvasColor = useDiagramStore((s) => s.canvasColor);
  const setCanvasColor = useDiagramStore((s) => s.setCanvasColor);
  const updateNodeData = useDiagramStore((s) => s.updateNodeData);
  const activeCanvasId = useDiagramStore((s) => s.activeCanvasId);
  const isAnimatingLayout = useDiagramStore((s) => s.isAnimatingLayout);
  const isLocked = useDiagramStore((s) => s.isLocked);
  const selectNode = useDiagramStore((s) => s.selectNode);
  const recentColors = useDiagramStore((s) => s.recentColors);
  const addRecentColor = useDiagramStore((s) => s.addRecentColor);

  const visibleNodes = useMemo(() => {
    return nodes.filter(n => isNodeOnCanvas(n, activeCanvasId));
  }, [nodes, activeCanvasId]);

  const portalChain = useMemo(() => {
    if (!activeCanvasId) return [];
    const chain: Array<{ id: string; label: string }> = [];
    const visited = new Set<string>();
    let curId: string | undefined = activeCanvasId;
    while (curId && !visited.has(curId)) {
      visited.add(curId);
      const portalNode = nodes.find((n) => n.id === curId);
      if (!portalNode) break;
      const portalData = portalNode.data as ShapeNodeData | undefined;
      chain.unshift({
        id: portalNode.id,
        label: portalData?.label?.trim() || 'Portal',
      });
      curId = portalData?.portalId || undefined;
    }
    return chain;
  }, [activeCanvasId, nodes]);

  const navigateToPortal = useCallback((targetPortalId: string | null) => {
    runSelectionWithoutHistory(() => {
      const state = useDiagramStore.getState();
      const hasSelectedNode = state.nodes.some((n) => n.selected);
      const hasSelectedEdge = state.edges.some((e) => e.selected);
      useDiagramStore.setState({
        activeCanvasId: targetPortalId,
        ...(hasSelectedNode ? { nodes: state.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)) } : {}),
        ...(hasSelectedEdge ? { edges: state.edges.map((e) => (e.selected ? { ...e, selected: false } : e)) } : {}),
      });
    });
  }, []);

  const visibleEdges = useMemo(() => {
    const visibleNodeIds = new Set(visibleNodes.map(n => n.id));
    return edges.filter(e => visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target));
  }, [edges, visibleNodes]);
  const reactFlowWrapper = useRef<HTMLDivElement>(null);
  const gridSettingsRef = useRef<HTMLDivElement>(null);
  const { screenToFlowPosition, getNodes } = useReactFlow();
  const [showGridSettings, setShowGridSettings] = useState(false);
  const [showTimeTravel, setShowTimeTravel] = useState(false);
  const [interactionMode, setInteractionMode] = useState<'pan' | 'select' | 'laser' | 'pen' | 'eraser'>('pan');
  const [penColor, setPenColor] = useState('#3b82f6');
  const [penWidth, setPenWidth] = useState(3);
  const penColorRef = useRef(penColor);
  const penWidthRef = useRef(penWidth);
  useEffect(() => { penColorRef.current = penColor; }, [penColor]);
  useEffect(() => { penWidthRef.current = penWidth; }, [penWidth]);

  useEffect(() => {
    const handleToggleTimelapse = () => {
      const state = useDiagramStore.getState();
      if (state.presentationMode || state.isLocked) return;
      setShowTimeTravel((prev) => !prev);
    };
    window.addEventListener('nodecraft-toggle-timelapse', handleToggleTimelapse);
    return () => window.removeEventListener('nodecraft-toggle-timelapse', handleToggleTimelapse);
  }, []);
  const [presentationLaser, setPresentationLaser] = useState(false);
  const [showNotepad, setShowNotepad] = useState(false);
  const [notepadSection, setNotepadSection] = useState<'board' | 'shape' | 'outline'>('board');
  const [notepadTab, setNotepadTab] = useState<'edit' | 'preview'>('edit');
  const [spacePressed, setSpacePressed] = useState(false);
  // Ref mirror so mouse handlers in the laser/pen effect don't need spacePressed
  // in their deps (avoids tearing down & re-attaching listeners mid-stroke).
  const spacePressedRef = useRef(false);
  useEffect(() => { spacePressedRef.current = spacePressed; }, [spacePressed]);

  const effectiveInteractionMode = presentationMode ? (presentationLaser ? 'laser' : 'pan') : interactionMode;
  // Ref mirror for the same reason — the laser/pen effect deps below.
  const effectiveModeRef = useRef(effectiveInteractionMode);
  useEffect(() => { effectiveModeRef.current = effectiveInteractionMode; }, [effectiveInteractionMode]);

  const boardNotes = useDiagramStore(state => state.boardNotes);
  const setBoardNotes = useDiagramStore(state => state.setBoardNotes);
  const { showToast } = useToast();

  // ---------- Drag alignment guides (magnetic snap) ----------
  const [snapGuides, setSnapGuides] = useState<{ v: GuideLine[]; h: GuideLine[] }>({ v: [], h: [] });

  const handleNodeDrag = useCallback((_: unknown, node: any, draggedNodes: any[]) => {
    if (!node || !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) return;
    const store = useDiagramStore.getState();
    if (store.isLocked || store.presentationMode) return;
    // Multi-drag and grouped children (relative coords) are skipped
    if ((draggedNodes?.length ?? 1) > 1 || node.parentId) return;

    const { dx, dy, guides } = computeMagneticSnap(node, store.nodes, store.activeCanvasId);
    if (dx !== 0 || dy !== 0) {
      // Nudge the dragged node to the snapped position (React Flow re-fires
      // onNodeDrag with raw positions on the next mousemove, so this stays live).
      useDiagramStore.setState({
        nodes: store.nodes.map(n =>
          n.id === node.id
            ? { ...n, position: { x: node.position.x + dx, y: node.position.y + dy } }
            : n
        ),
      });
    }
    setSnapGuides(guides);
  }, []);

  const handleNodeDragStop = useCallback((_: unknown, node?: any, draggedNodes?: any[]) => {
    setSnapGuides({ v: [], h: [] });
    if (!node || !Number.isFinite(node.position?.x) || !Number.isFinite(node.position?.y)) return;
    const store = useDiagramStore.getState();
    if (store.isLocked || store.presentationMode) return;
    if ((draggedNodes?.length ?? 1) > 1 || node.parentId) return;

    // XYDrag emits final dragItem.position (unsnapped) right before onNodeDragStop,
    // so re-apply the magnetic snap on drop so alignment actually sticks.
    const { dx, dy } = computeMagneticSnap(node, store.nodes, store.activeCanvasId);
    if (dx !== 0 || dy !== 0) {
      useDiagramStore.setState({
        nodes: store.nodes.map(n =>
          n.id === node.id
            ? { ...n, position: { x: node.position.x + dx, y: node.position.y + dy } }
            : n
        ),
      });
    }
  }, []);


  // Laser Pointer drawing state
  const laserCanvasRef = useRef<HTMLCanvasElement>(null);
  const laserPoints = useRef<{ x: number; y: number; age: number }[]>([]);

  // Freehand Pen & Laser Pointer drawing on parent wrapper
  useEffect(() => {
    if (effectiveInteractionMode !== 'laser' && effectiveInteractionMode !== 'pen' && effectiveInteractionMode !== 'eraser') return;
    const wrapper = reactFlowWrapper.current;
    const canvas = laserCanvasRef.current;
    if (!wrapper || !canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let isDrawing = false;
    let localPoints: { x: number; y: number }[] = [];

    // Redraw loop
    let animFrame: number;
    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      
      if (effectiveModeRef.current === 'laser') {
        const points = laserPoints.current;
        if (points.length > 1) {
          ctx.beginPath();
          ctx.moveTo(points[0].x, points[0].y);
          for (let i = 1; i < points.length; i++) {
            const xc = (points[i].x + points[i - 1].x) / 2;
            const yc = (points[i].y + points[i - 1].y) / 2;
            ctx.quadraticCurveTo(points[i - 1].x, points[i - 1].y, xc, yc);
          }
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 4;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.shadowColor = '#ef4444';
          ctx.shadowBlur = 10;
          ctx.stroke();
        }
        laserPoints.current = points
          .map(p => ({ ...p, age: p.age + 1 }))
          .filter(p => p.age < 25);
      } else if (effectiveModeRef.current === 'pen' || effectiveModeRef.current === 'eraser') {
        // Pen Mode: draw all captured path points
        if (localPoints.length > 1) {
          ctx.beginPath();
          ctx.moveTo(localPoints[0].x, localPoints[0].y);
          for (let i = 1; i < localPoints.length; i++) {
            const xc = (localPoints[i].x + localPoints[i - 1].x) / 2;
            const yc = (localPoints[i].y + localPoints[i - 1].y) / 2;
            ctx.quadraticCurveTo(localPoints[i - 1].x, localPoints[i - 1].y, xc, yc);
          }
          ctx.strokeStyle = effectiveModeRef.current === 'eraser' ? '#ec4899' : penColorRef.current;
          ctx.lineWidth = effectiveModeRef.current === 'eraser' ? 12 : penWidthRef.current;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.shadowBlur = 0;
          ctx.stroke();
        }
      }

      animFrame = requestAnimationFrame(render);
    };

    const resizeCanvas = () => {
      if (canvas && canvas.parentElement) {
        canvas.width = canvas.parentElement.clientWidth;
        canvas.height = canvas.parentElement.clientHeight;
      }
    };
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && wrapper) {
      ro = new ResizeObserver(resizeCanvas);
      ro.observe(wrapper);
    }
    render();

    const eraseAtPointer = (clientX: number, clientY: number) => {
      const rf = getReactFlowInstance();
      if (!rf) return;
      const flowP = rf.screenToFlowPosition({ x: clientX, y: clientY });
      const { nodes: currentNodes, activeCanvasId, isLocked } = useDiagramStore.getState();
      if (isLocked) return;
      const nodeToDelete = currentNodes.find(node => {
        if (!isNodeOnCanvas(node, activeCanvasId)) return false;
        const absPos = getAbsolutePosition(node, currentNodes);
        const w = node.measured?.width ?? node.width ?? (node.data as any)?.width ?? 100;
        const h = node.measured?.height ?? node.height ?? (node.data as any)?.height ?? 100;
        return flowP.x >= absPos.x && flowP.x <= absPos.x + w && flowP.y >= absPos.y && flowP.y <= absPos.y + h;
      });

      if (nodeToDelete) {
        useDiagramStore.getState().deleteNode(nodeToDelete.id);
      }

      // Re-fetch nodes after potential deletion for accurate edge hit-testing
      const freshNodes = useDiagramStore.getState().nodes;
      const currentEdges = useDiagramStore.getState().edges;
      // Hit tolerance is in flow space — scale it with the current zoom
      // so "20px on screen" feels consistent at any zoom level.
      const zoom = typeof rf.getZoom === 'function' ? rf.getZoom() : 1;
      const edgeTolerance = zoom > 0 ? 20 / zoom : 20;
      const edgeToDelete = currentEdges.find(edge => {
        const sourceNode = freshNodes.find(n => n.id === edge.source);
        const targetNode = freshNodes.find(n => n.id === edge.target);
        if (!sourceNode || !targetNode ||
          !isNodeOnCanvas(sourceNode, activeCanvasId) || !isNodeOnCanvas(targetNode, activeCanvasId)) return false;

        const sourceAbs = getAbsolutePosition(sourceNode, freshNodes);
        const targetAbs = getAbsolutePosition(targetNode, freshNodes);
        const x1 = sourceAbs.x + (sourceNode.measured?.width ?? sourceNode.width ?? (sourceNode.data as any)?.width ?? 100) / 2;
        const y1 = sourceAbs.y + (sourceNode.measured?.height ?? sourceNode.height ?? (sourceNode.data as any)?.height ?? 100) / 2;
        const x2 = targetAbs.x + (targetNode.measured?.width ?? targetNode.width ?? (targetNode.data as any)?.width ?? 100) / 2;
        const y2 = targetAbs.y + (targetNode.measured?.height ?? targetNode.height ?? (targetNode.data as any)?.height ?? 100) / 2;

        const A = flowP.x - x1;
        const B = flowP.y - y1;
        const C = x2 - x1;
        const D = y2 - y1;

        const dot = A * C + B * D;
        const len_sq = C * C + D * D;
        let param = -1;
        if (len_sq !== 0) param = dot / len_sq;

        let xx, yy;
        if (param < 0) {
          xx = x1; yy = y1;
        } else if (param > 1) {
          xx = x2; yy = y2;
        } else {
          xx = x1 + param * C;
          yy = y1 + param * D;
        }

        const dx = flowP.x - xx;
        const dy = flowP.y - yy;
        const distance = Math.sqrt(dx * dx + dy * dy);

        return distance < edgeTolerance;
      });

      if (edgeToDelete) {
        useDiagramStore.getState().onEdgesChange([{ type: 'remove', id: edgeToDelete.id }]);
      }
    };

    const handleMouseDown = (e: MouseEvent) => {
      if (e.button !== 0 || spacePressedRef.current) return;
      const targetEl = e.target as HTMLElement | null;
      // Ignore UI chrome inside wrapper (Notepad, toolbars, Grid Settings, context menu)
      // and active inline text editors rendered inside React Flow.
      if (!targetEl?.closest('.react-flow__renderer')) return;
      if (targetEl.closest('.react-flow__edgelabel-renderer input, .react-flow__node input, .react-flow__node textarea')) return;

      const mode = effectiveModeRef.current;
      if ((mode === 'pen' || mode === 'eraser') && useDiagramStore.getState().isLocked) return;

      if (mode === 'laser' || mode === 'pen' || mode === 'eraser') {
        e.stopPropagation();
      }
      isDrawing = true;
      const rect = wrapper.getBoundingClientRect();
      const p = { x: e.clientX - rect.left, y: e.clientY - rect.top };

      if (mode === 'laser') {
        laserPoints.current.push({ ...p, age: 0 });
      } else {
        localPoints = [p];
        if (mode === 'eraser') {
          eraseAtPointer(e.clientX, e.clientY);
        }
      }
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (isDrawing && !spacePressedRef.current) {
        if (effectiveModeRef.current === 'laser' || effectiveModeRef.current === 'pen' || effectiveModeRef.current === 'eraser') {
          e.stopPropagation();
        }
        const rect = wrapper.getBoundingClientRect();
        const p = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        
        if (effectiveModeRef.current === 'laser') {
          laserPoints.current.push({ ...p, age: 0 });
        } else {
          localPoints.push(p);
          // Cap pen stroke to avoid OOM on long draws
          if (localPoints.length > 2500) localPoints.shift();

          if (effectiveModeRef.current === 'eraser') {
            eraseAtPointer(e.clientX, e.clientY);
          }
        }
      }
    };

    const handleMouseUp = (e: MouseEvent) => {
      if (e.button === 0 && isDrawing) {
        isDrawing = false;
        
        // If in Pen Mode, save drawing path to store
        if (effectiveModeRef.current === 'pen' && localPoints.length > 2 && !useDiagramStore.getState().isLocked) {
          const rect = wrapper.getBoundingClientRect();
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          
          localPoints.forEach(p => {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
          });

          // Add padding
          minX -= 5;
          minY -= 5;
          maxX += 5;
          maxY += 5;


          // Get reactFlowWrapper coordinates
          const rf = getReactFlowInstance();
          if (rf) {
            const flowMin = rf.screenToFlowPosition({ x: minX + rect.left, y: minY + rect.top });
            const flowMax = rf.screenToFlowPosition({ x: maxX + rect.left, y: maxY + rect.top });
            // Clamp to ≥1 so perfectly horizontal/vertical strokes don't create
            // a zero-size node (which renders as an invisible, unselectable box).
            const flowW = Math.max(flowMax.x - flowMin.x, 1);
            const flowH = Math.max(flowMax.y - flowMin.y, 1);

            // Generate normalized SVG path relative to bounding box
            const flowPoints = localPoints.map(p => rf.screenToFlowPosition({ x: p.x + rect.left, y: p.y + rect.top }));
            let pathStr = `M ${flowPoints[0].x - flowMin.x} ${flowPoints[0].y - flowMin.y}`;
            for (let i = 1; i < flowPoints.length; i++) {
              pathStr += ` L ${flowPoints[i].x - flowMin.x} ${flowPoints[i].y - flowMin.y}`;
            }

            // Add persistent node!
            useDiagramStore.getState().addNode('drawing', flowMin, {
              svgPath: pathStr,
              color: penColorRef.current,
              borderWidth: penWidthRef.current,
              width: flowW,
              height: flowH,
              label: 'Pen Sketch'
            });
            showToast('Sketch saved to canvas', 'success');
          }
        }
        
        localPoints = [];
      }
    };

    const handleDrawingWindowBlur = () => {
      isDrawing = false;
      localPoints = [];
    };

    wrapper.addEventListener('mousedown', handleMouseDown, { capture: true });
    wrapper.addEventListener('mousemove', handleMouseMove, { capture: true });
    window.addEventListener('mouseup', handleMouseUp, { capture: true });
    window.addEventListener('blur', handleDrawingWindowBlur);

    return () => {
      cancelAnimationFrame(animFrame);
      laserPoints.current = [];
      window.removeEventListener('resize', resizeCanvas);
      if (ro) ro.disconnect();
      wrapper.removeEventListener('mousedown', handleMouseDown, { capture: true });
      wrapper.removeEventListener('mousemove', handleMouseMove, { capture: true });
      window.removeEventListener('mouseup', handleMouseUp, { capture: true });
      window.removeEventListener('blur', handleDrawingWindowBlur);
    };
  // deps: only `effectiveInteractionMode` (to (re)attach when entering/leaving a drawing mode) and `showToast`.
  // spacePressed is read from its ref mirror so the listener doesn't tear down mid-stroke.
  }, [effectiveInteractionMode, showToast]);

  // Spacebar pan listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        if (e.repeat) return; // don't toggle repeatedly while held
        if (useDiagramStore.getState().presentationMode) return;
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable || target.closest?.('button, a, summary, [role="button"], [role="menuitem"], [role="tab"]'))) {
          return;
        }
        e.preventDefault(); // otherwise Space activates focused buttons
        setSpacePressed(true);
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };
    const handleWindowBlur = () => setSpacePressed(false);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, []);



  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (gridSettingsRef.current && !gridSettingsRef.current.contains(event.target as Node)) {
        setShowGridSettings(false);
      }
    }
    // Capture phase so drawing tools stopping mousedown propagation on the canvas
    // still dismiss the grid settings popover.
    document.addEventListener('mousedown', handleClickOutside, { capture: true });
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, { capture: true });
    };
  }, []);

  // Store ReactFlow instance for paste image functionality
  useStoreReactFlowInstance();
  const reactFlowInstance = useDiagramStore((state) => state.reactFlowInstance);

  // Auto-zoom to the "Start Here" node on first load so users see it centered (run once)
  const hasAutoCenteredRef = React.useRef(false);
  useEffect(() => {
    if (hasAutoCenteredRef.current) return;
    if (!reactFlowInstance || nodes.length === 0) return;
    const startNode = nodes.find(
      (n) => (n.data as ShapeNodeData).label === 'Start Here' && n.type === 'shape'
    );
    if (!startNode) return;

    // Read the initial viewport first so fitView doesn't override our zoom.
    const rfInst = reactFlowInstance;
    let timer: ReturnType<typeof setTimeout>;
    try { timer = setTimeout(() => {
      // Mark as done only when the centering actually fires — setting it
      // synchronously would break under StrictMode's double-mount (cleanup
      // cancels the timer, second mount would skip forever).
      hasAutoCenteredRef.current = true;
      // Walk parentId chain for correct absolute position (child nodes are relative to parent)
      let absX = startNode.position.x, absY = startNode.position.y;
      let cur: typeof startNode = startNode;
      const visited = new Set<string>([startNode.id]);
      while (cur.parentId) {
        if (visited.has(cur.parentId)) break;
        visited.add(cur.parentId);
        const parent = nodes.find((n: any) => n.id === cur.parentId);
        if (!parent) break;
        absX += parent.position.x; absY += parent.position.y; cur = parent;
      }
      const w = startNode.measured?.width || startNode.width || 160;
      const h = startNode.measured?.height || startNode.height || 80;
      rfInst.setCenter(absX + w / 2, absY + h / 2, { zoom: 1.8, duration: 400 });
    }, 350); } catch {}

    return () => { if (timer) clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.length, reactFlowInstance]);

  // Presentation Mode Slide States & Effects
  const [currentSlideIndex, setCurrentSlideIndex] = useState(0);
  const [showMiniMap, setShowMiniMap] = useState(true);

  const presentationNodes = useMemo(() => {
    const allNodes = useDiagramStore.getState().nodes;
    return [...visibleNodes]
      .filter((n) => n.type === 'shape')
      .sort((a, b) => {
        const posA = getAbsolutePosition(a, allNodes);
        const posB = getAbsolutePosition(b, allNodes);
        if (Math.abs(posA.x - posB.x) < 50) {
          return posA.y - posB.y;
        }
        return posA.x - posB.x;
      });
  }, [visibleNodes]);

  const focusSlide = useCallback((index: number) => {
    const node = presentationNodes[index];
    if (node && reactFlowInstance) {
      // Use getAbsolutePosition so the camera centers correctly on grouped nodes
      // (whose `position` is relative to their parent).
      const allNodes = useDiagramStore.getState().nodes;
      const { x: absX, y: absY } = getAbsolutePosition(node, allNodes);
      const w = node.measured?.width || node.width || 150;
      const h = node.measured?.height || node.height || 100;
      reactFlowInstance.setCenter(absX + w / 2, absY + h / 2, { zoom: 1.4, duration: 800 });
      
      // Select the node so the user sees it is focused
      selectNode(node.id);
    }
  }, [presentationNodes, reactFlowInstance, selectNode]);

  // Stabilized refs to avoid tearing down the global keydown listener on every node move
  const presentationNodesRef = React.useRef(presentationNodes);
  const focusSlideRef = React.useRef(focusSlide);
  const currentSlideIndexRef = React.useRef(currentSlideIndex);
  React.useEffect(() => { presentationNodesRef.current = presentationNodes; }, [presentationNodes]);
  React.useEffect(() => { focusSlideRef.current = focusSlide; }, [focusSlide]);
  React.useEffect(() => { currentSlideIndexRef.current = currentSlideIndex; }, [currentSlideIndex]);

  useEffect(() => {
    // Clamp currentSlideIndex when nodes are deleted during presentation
    // (otherwise UI shows "Slide 6 of 3" and presentationNodes[idx] is undefined).
    setCurrentSlideIndex((i) => Math.min(i, Math.max(0, presentationNodes.length - 1)));
  }, [presentationNodes.length]);

  useEffect(() => {
    if (!presentationMode) {
      setPresentationLaser(false);
      return;
    }
    setSpacePressed(false);
    setContextMenu(null);
    if (useDiagramStore.getState().nodes.length > 0) {
      setCurrentSlideIndex(0);
      const t = setTimeout(() => {
        if (currentSlideIndexRef.current !== 0) return;
        const rf = getReactFlowInstance();
        const storeNodes = useDiagramStore.getState().nodes;
        const first = presentationNodesRef.current[0];
        if (!first || !rf) return;
        const { x: absX, y: absY } = getAbsolutePosition(first, storeNodes);
        rf.setCenter(absX + (first.measured?.width || first.width || 150) / 2, absY + (first.measured?.height || first.height || 100) / 2, { zoom: 1.4, duration: 800 });
      }, 300);
      return () => clearTimeout(t);
    }
  }, [presentationMode]);

  // Delete selected nodes and edges with Delete/Backspace key
  const deleteSelectedNodes = useCallback(() => {
    const { nodes, edges, activeCanvasId, isLocked, presentationMode: presenting } = useDiagramStore.getState();
    if (isLocked || presenting) return;
    const visibleNodeIds = new Set(nodes.filter(n => isNodeOnCanvas(n, activeCanvasId)).map(n => n.id));
    const selectedNodes = nodes.filter(n => n.selected && visibleNodeIds.has(n.id));
    const selectedEdges = edges.filter(
      e => e.selected && visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target)
    );
    const selectedNodeIds = new Set(selectedNodes.map(n => n.id));
    const selectedEdgeIds = new Set(selectedEdges.map(e => e.id));
    
    if (selectedNodeIds.size > 0 || selectedEdgeIds.size > 0) {
      if (selectedNodeIds.size > 0) {
        useDiagramStore.getState().deleteNodes(Array.from(selectedNodeIds));
      }
      // Any remaining selected edges that were not connected to deleted nodes
      const remainingEdges = useDiagramStore.getState().edges;
      const leftoverEdges = remainingEdges.filter(e => selectedEdgeIds.has(e.id));
      if (leftoverEdges.length > 0) {
        useDiagramStore.getState().onEdgesChange(
          leftoverEdges.map(e => ({ type: 'remove', id: e.id }))
        );
      }
      
      const parts = [];
      if (selectedNodeIds.size > 0) parts.push(`${selectedNodeIds.size} node(s)`);
      if (selectedEdgeIds.size > 0) parts.push(`${selectedEdgeIds.size} line(s)`);
      showToast(`Deleted ${parts.join(' and ')}`, 'info');
    }
  }, [showToast]);

  // Unified keyboard shortcuts listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const active = document.activeElement as HTMLElement | null;
      if (
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable ||
        active?.tagName === 'INPUT' ||
        active?.tagName === 'TEXTAREA' ||
        active?.tagName === 'SELECT' ||
        active?.isContentEditable
      ) {
        return;
      }

      // While the shortcuts modal is open, swallow canvas shortcuts so keys
      // like N/P/Tab don't mutate the board behind the modal. Escape and the
      // modal's own open/close keys still fall through below.
      const isModalToggleKey = e.key === '?' || (e.ctrlKey && e.key === '/');
      if (showHelpModal && e.key !== 'Escape' && !isModalToggleKey) {
        return;
      }

      // Toggle Presentation mode with P key
      if (e.key.toLowerCase() === 'p' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setPresentationMode(!presentationMode);
        showToast(!presentationMode ? 'Entered Presentation Mode (Press P to exit)' : 'Exited Presentation Mode', 'info');
        return;
      }

      // Slide navigation in Presentation Mode (uses refs to avoid deps storm)
      if (presentationMode) {
        const pNodes = presentationNodesRef.current;
        const curIdx = currentSlideIndexRef.current;
        const fSlide = focusSlideRef.current;
        if (e.key === 'ArrowRight' || e.code === 'Space' || e.key === ' ') {
          e.preventDefault();
          if (curIdx < pNodes.length - 1) {
            const nextIndex = curIdx + 1;
            setCurrentSlideIndex(nextIndex);
            fSlide(nextIndex);
          }
          return;
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (curIdx > 0) {
            const nextIndex = curIdx - 1;
            setCurrentSlideIndex(nextIndex);
            fSlide(nextIndex);
          }
          return;
        }
        if (e.key === '?' || (e.ctrlKey && e.key === '/')) {
          e.preventDefault();
          setShowHelpModal(true);
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          if (showHelpModal) {
            setShowHelpModal(false);
          } else {
            setPresentationMode(false);
            showToast('Exited Presentation Mode', 'info');
          }
          return;
        }
        // Block all editing/selection shortcuts while presenting
        return;
      }

      const canvasLocked = useDiagramStore.getState().isLocked;

      // Arrow nudging (1px, or gridSize || 10 with Shift)
      if (
        (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        if (canvasLocked) return;
        const store = useDiagramStore.getState();
        const hasActiveSelected = store.nodes.some((n) => n.selected && isPortalMatch(n, store.activeCanvasId));
        if (hasActiveSelected) {
          e.preventDefault();
          const step = e.shiftKey ? (store.gridSize || 10) : 1;
          const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
          const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
          store.nudgeSelectedNodes(dx, dy);
        }
        return;
      }

      // F2 inline label edit for single selected editable node
      if (e.key === 'F2' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        if (canvasLocked) return;
        const store = useDiagramStore.getState();
        const selectedActive = store.nodes.filter((n) => n.selected && isPortalMatch(n, store.activeCanvasId));
        if (selectedActive.length === 1) {
          const targetNode = selectedActive[0];
          const data = targetNode.data as ShapeNodeData | undefined;
          if (!data?.locked && data?.shapeType !== 'drawing' && data?.shapeType !== 'sticker') {
            window.dispatchEvent(new CustomEvent('nodecraft-edit-node', { detail: { id: targetNode.id } }));
          }
        }
        return;
      }

      // Z-order: Ctrl/Cmd+] (Bring to Front), Ctrl/Cmd+[ (Send to Back)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === ']' || (!e.shiftKey && e.code === 'BracketRight'))) {
        e.preventDefault();
        if (canvasLocked) return;
        const store = useDiagramStore.getState();
        const selectedActive = store.nodes.filter((n) => n.selected && isPortalMatch(n, store.activeCanvasId));
        selectedActive.forEach((n) => store.bringToFront(n.id));
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '[' || (!e.shiftKey && e.code === 'BracketLeft'))) {
        e.preventDefault();
        if (canvasLocked) return;
        const store = useDiagramStore.getState();
        const selectedActive = store.nodes.filter((n) => n.selected && isPortalMatch(n, store.activeCanvasId));
        selectedActive.forEach((n) => store.sendToBack(n.id));
        return;
      }

      // Viewport zoom shortcuts: Shift+1 (fitView), Shift+2 (fit selection), Ctrl/Cmd+0 (100%)
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'Digit1' || e.key === '1' || e.key === '!')) {
        e.preventDefault();
        reactFlowInstance?.fitView({ duration: 400, padding: 0.2 });
        showToast('Fit elements to view', 'info');
        return;
      }
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && (e.code === 'Digit2' || e.key === '2' || e.key === '@')) {
        e.preventDefault();
        const store = useDiagramStore.getState();
        const selectedActive = store.nodes.filter((n) => n.selected && isPortalMatch(n, store.activeCanvasId));
        if (selectedActive.length > 0) {
          reactFlowInstance?.fitView({ nodes: selectedActive, duration: 300, padding: 0.25 });
          showToast('Zoomed to selection', 'info');
        } else {
          showToast('Select a node to zoom to selection', 'info');
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === '0' || e.code === 'Digit0')) {
        e.preventDefault();
        reactFlowInstance?.zoomTo(1, { duration: 300 });
        showToast('Zoom reset to 100%', 'info');
        return;
      }

      // Group / Ungroup: Ctrl/Cmd+G and Ctrl/Cmd+Shift+G
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        if (canvasLocked) return;
        const store = useDiagramStore.getState();
        const selectedActive = store.nodes.filter((n) => n.selected && isPortalMatch(n, store.activeCanvasId));
        if (e.shiftKey) {
          const groups = selectedActive.filter((n) => n.id.startsWith('group-'));
          if (groups.length > 0) {
            groups.forEach((g) => store.ungroupNodes(g.id));
            showToast('Ungrouped selection', 'info');
          }
        } else if (
          selectedActive.length >= 2 &&
          !selectedActive.some((n) => n.parentId || n.id.startsWith('group-'))
        ) {
          store.groupNodes();
          showToast('Grouped selection', 'success');
        }
        return;
      }

      // Format painter: Alt+Shift+C (copy style) and Alt+Shift+V (paste style)
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyC' || e.key.toLowerCase() === 'c')) {
        e.preventDefault();
        const store = useDiagramStore.getState();
        const selectedActive = store.nodes.filter((n) => n.selected && isPortalMatch(n, store.activeCanvasId));
        if (selectedActive.length > 0 && store.copyNodeStyle(selectedActive[0].id)) {
          showToast('Copied style', 'info');
        }
        return;
      }
      if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyV' || e.key.toLowerCase() === 'v')) {
        e.preventDefault();
        if (canvasLocked) return;
        const store = useDiagramStore.getState();
        if (!store.copiedStyle) {
          showToast('No copied style to paste', 'info');
          return;
        }
        const selectedIds = store.nodes
          .filter((n) => n.selected && isPortalMatch(n, store.activeCanvasId))
          .map((n) => n.id);
        if (selectedIds.length > 0) {
          const updated = store.pasteNodeStyle(selectedIds);
          if (updated > 0) {
            showToast(`Pasted style to ${updated} node${updated > 1 ? 's' : ''}`, 'success');
          }
        }
        return;
      }

      // Single-key tool switches: V (select), H (pan), L (laser), B (pen), E (eraser)
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        const lower = e.key.toLowerCase();
        if (lower === 'v') {
          e.preventDefault();
          setInteractionMode('select');
          return;
        }
        if (lower === 'h') {
          e.preventDefault();
          setInteractionMode('pan');
          return;
        }
        if (lower === 'l') {
          e.preventDefault();
          setInteractionMode('laser');
          return;
        }
        if (lower === 'b') {
          e.preventDefault();
          setInteractionMode('pen');
          return;
        }
        if (lower === 'e') {
          e.preventDefault();
          setInteractionMode('eraser');
          return;
        }
      }

      // Spawn sticky note shortcut ('N' key)
      if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (canvasLocked) return;
        if (reactFlowInstance) {
          const position = reactFlowInstance.screenToFlowPosition({
            x: window.innerWidth / 2,
            y: window.innerHeight / 2
          });
          addNode('sticky', { x: position.x - 75, y: position.y - 75 }, {
            label: 'Double click to edit',
            color: '#fef08a',
            borderColor: '#eab308',
            fontFamily: 'handwriting',
            fontSize: 14,
            align: 'center',
          });
          showToast('Spawned a new sticky note! (Double-click to write)', 'success');
        }
        return;
      }

      // Mind-map shortcuts: Tab adds a child, Enter adds a sibling.
      if ((e.key === 'Tab' || e.key === 'Enter') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (
          target?.closest?.('button, a, summary, [role="button"], [role="menuitem"], [role="tab"]') ||
          active?.closest?.('button, a, summary, [role="button"], [role="menuitem"], [role="tab"]')
        ) {
          return;
        }
        if (canvasLocked) return;
        const selectedNodes = getNodes().filter((n) => n.selected);
        if (selectedNodes.length === 1) {
          e.preventDefault();
          if (e.key === 'Tab') {
            addChildNode(selectedNodes[0].id);
          } else {
            addSiblingNode(selectedNodes[0].id);
          }
          return;
        }
      }

      // Delete nodes
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (canvasLocked) return;
        e.preventDefault();
        deleteSelectedNodes();
        return;
      }

      // Help/Shortcuts modal
      if (e.key === '?' || (e.ctrlKey && e.key === '/')) {
        e.preventDefault();
        setShowHelpModal(true);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.altKey) {
        e.preventDefault();
        if (canvasLocked) return;
        const temporal = useDiagramStore.temporal.getState();
        if (e.shiftKey) {
          if (temporal.futureStates.length > 0) {
            temporal.redo();
            showToast('Redo', 'info');
          }
        } else {
          if (temporal.pastStates.length > 0) {
            temporal.undo();
            showToast('Undo', 'info');
          }
        }
        return;
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !e.altKey) {
        e.preventDefault();
        if (canvasLocked) return;
        const temporal = useDiagramStore.temporal.getState();
        if (temporal.futureStates.length > 0) {
          temporal.redo();
          showToast('Redo', 'info');
        }
        return;
      }

      // Select All with Ctrl+A / Cmd+A
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        if (canvasLocked) return;
        const { nodes, edges, activeCanvasId } = useDiagramStore.getState();
        const visibleNodeIds = new Set(
          activeCanvasId
            ? nodes.filter(n => (n.data as ShapeNodeData).portalId === activeCanvasId).map(n => n.id)
            : nodes.filter(n => !(n.data as ShapeNodeData).portalId).map(n => n.id)
        );
        runSelectionWithoutHistory(() => {
          useDiagramStore.setState({
            nodes: nodes.map(n => ({ ...n, selected: visibleNodeIds.has(n.id) })),
            edges: edges.map(edge => ({ ...edge, selected: visibleNodeIds.has(edge.source) && visibleNodeIds.has(edge.target) }))
          });
        });
        showToast('Selected all elements', 'info');
        return;
      }

      // Copy Selection with Ctrl+C / Cmd+C
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        useDiagramStore.getState().copySelection();
        showToast('Copied selection', 'info');
        return;
      }

      // Paste Selection with Ctrl+V / Cmd+V
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'v') {
        if (canvasLocked) return;
        const { clipboard } = useDiagramStore.getState();
        if (clipboard && (clipboard.nodes.length > 0 || clipboard.edges.length > 0)) {
          e.preventDefault();
          useDiagramStore.getState().pasteSelection();
          showToast('Pasted selection', 'info');
        }
        return;
      }

      // Duplicate Selection with Ctrl+D / Cmd+D
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        if (canvasLocked) return;
        const { nodes, activeCanvasId } = useDiagramStore.getState();
        if (nodes.some(n => n.selected && isNodeOnCanvas(n, activeCanvasId))) {
          useDiagramStore.getState().duplicateSelectedNodes();
          showToast('Duplicated selection', 'success');
        }
        return;
      }

      // Escape: close modals/drawers, exit drawing tools, or deselect active selection
      if (e.key === 'Escape') {
        e.preventDefault();
        if (showHelpModal) {
          setShowHelpModal(false);
        } else if (showGridSettings) {
          setShowGridSettings(false);
        } else if (showNotepad) {
          setShowNotepad(false);
        } else if (interactionMode === 'pen' || interactionMode === 'eraser' || interactionMode === 'laser') {
          setInteractionMode('select');
        } else {
          const { nodes, edges } = useDiagramStore.getState();
          const hadSelection = nodes.some((n) => n.selected) || edges.some((e2) => e2.selected);
          if (hadSelection) {
            selectNode(null);
            if (edges.some((e2) => e2.selected)) {
              runSelectionWithoutHistory(() => {
                useDiagramStore.setState({
                  edges: edges.map(e2 => (e2.selected ? { ...e2, selected: false } : e2))
                });
              });
            }
            showToast('Deselected all elements', 'info');
          }
        }
        return;
      }

      // Toggle grid snap with G key
      if (e.key.toLowerCase() === 'g' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        toggleSnapToGrid();
        showToast(`Snap to grid ${!snapToGrid ? 'enabled' : 'disabled'}`, 'info');
      }

      // Fit view with F key
      if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        reactFlowInstance?.fitView({ duration: 500, padding: 0.2 });
        showToast('Fit elements to view', 'info');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    showToast,
    snapToGrid,
    toggleSnapToGrid,
    deleteSelectedNodes,
    reactFlowInstance,
    presentationMode,
    setPresentationMode,
    showHelpModal,
    setShowHelpModal,
    showGridSettings,
    setShowGridSettings,
    showNotepad,
    interactionMode,
    addChildNode,
    addSiblingNode,
    addNode,
    getNodes,
    selectNode
  ]);

  useEffect(() => {
    const handleGlobalPaste = (event: ClipboardEvent) => {
      // Guard: don't intercept paste when the user is typing into a form field or contentEditable
      const active = document.activeElement as HTMLElement | null;
      if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.tagName === 'SELECT' || active.isContentEditable)) {
        return;
      }
      const target = event.target as HTMLElement | null;
      if (target instanceof HTMLElement) {
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable) {
          return;
        }
      }

      const { isLocked: canvasLocked, presentationMode: presenting } = useDiagramStore.getState();
      if (canvasLocked || presenting) return;

      const clipboardData = event.clipboardData;
      if (clipboardData) {
        const items = clipboardData.items;
        const allowedImageTypes = /^image\/(png|jpeg|jpg|gif|webp)$/i;
        const hasImage = Array.from(items).some((item: any) => allowedImageTypes.test(item.type));
        
        if (hasImage) {
          event.preventDefault();
          for (const item of Array.from(items)) {
            if (allowedImageTypes.test(item.type)) {
              const blob = item.getAsFile();
              if (blob) {
                if (blob.size > 2 * 1024 * 1024) {
                  showToast('Pasted image too large (max 2 MB)', 'error');
                  break;
                }
                 const reader = new FileReader();
                 reader.onerror = () => {
                   showToast('Failed to read image from clipboard', 'error');
                 };
                 reader.onload = (e) => {
                  const freshState = useDiagramStore.getState();
                  if (freshState.isLocked || freshState.presentationMode) return;
                  const imageUrl = e.target?.result as string;
                  const rect = reactFlowWrapper.current?.getBoundingClientRect();
                  const centerX = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
                  const centerY = rect ? rect.top + rect.height / 2 : window.innerHeight / 2;
                  const rfInstance = getReactFlowInstance();
                  const position = rfInstance ? rfInstance.screenToFlowPosition({ x: centerX, y: centerY }) : { x: centerX, y: centerY };
                  
                  freshState.pasteImage(imageUrl, position);
                  showToast('Image pasted', 'success');
                };
                reader.readAsDataURL(blob);
              }
              break;
            }
          }
        }
      }
    };

    window.addEventListener('paste', handleGlobalPaste);
    return () => window.removeEventListener('paste', handleGlobalPaste);
  }, [showToast]);

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
  }, []);

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();

      const type = event.dataTransfer.getData('application/reactflow') as ShapeType;
      
      const validTypes: ShapeType[] = ['rectangle', 'circle', 'diamond', 'sticky', 'text', 'cylinder', 'image', 'sticker', 'frame', 'card', 'portal', 'drawing'];
      if (!type || !validTypes.includes(type)) {
        return;
      }

      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });

      if (type === 'sticker') {
        const emoji = event.dataTransfer.getData('application/reactflow-emoji') || '⭐';
        addNode('sticker', position, { stickerEmoji: emoji, label: emoji });
        showToast('Sticker placed on canvas', 'success');
      } else {
        addNode(type, position);
      }
    },
    [screenToFlowPosition, addNode, showToast],
  );



  // NOTE: Tab (add child) and Enter (add sibling) mind-map shortcuts are now
  // handled in the global window 'keydown' listener further below. Previously
  // these were attached to the wrapper div via onKeyDown + tabIndex={0}, which
  // only fired when the wrapper itself had focus — i.e. after clicking empty
  // canvas, but NOT after clicking a node. That made the shortcuts feel flaky.

  const isDarkColor = (color: string | null): boolean => {
    if (!color) return theme === 'dark';
    if (color === 'transparent') return theme === 'dark';
    const hex = color.replace('#', '');
    if (hex.length === 3) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return (r * 0.299 + g * 0.587 + b * 0.114) < 128;
    } else if (hex.length === 6) {
      const r = parseInt(hex.substring(0, 2), 16);
      const g = parseInt(hex.substring(2, 4), 16);
      const b = parseInt(hex.substring(4, 6), 16);
      return (r * 0.299 + g * 0.587 + b * 0.114) < 128;
    }
    return theme === 'dark';
  };

  const isDarkBg = isDarkColor(canvasColor);
  const gridColor = isDarkBg ? '#475569' : '#cbd5e1';
  const isCanvasPointerActive =
    !presentationMode &&
    effectiveInteractionMode !== 'laser' &&
    effectiveInteractionMode !== 'pen' &&
    effectiveInteractionMode !== 'eraser';

  return (
    <>
      <div
        className={`flex-1 h-full w-full relative transition-all duration-300 ${canvasColor ? '' : 'bg-gray-50 dark:bg-slate-900'} ${effectiveInteractionMode === 'laser' || effectiveInteractionMode === 'pen' ? 'cursor-crosshair' : effectiveInteractionMode === 'eraser' ? 'cursor-cell' : ''} ${isConnecting ? 'is-connecting' : ''}`}
        style={{ backgroundColor: canvasColor || undefined }}
        onContextMenu={(e) => e.preventDefault()}
        ref={reactFlowWrapper}
      >
        <ReactFlow
          nodes={visibleNodes}
          edges={visibleEdges}
          className={`${isAnimatingLayout ? 'nodes-animating shake-canvas' : ''} transition-all duration-300`}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onDragOver={onDragOver}
          onDrop={onDrop}
          onNodeContextMenu={handleNodeContextMenu}
          onEdgeContextMenu={handleEdgeContextMenu}
          onPaneContextMenu={handlePaneContextMenu}
          onNodeClick={isCanvasPointerActive ? handleElementClick : undefined}
          onEdgeClick={isCanvasPointerActive ? handleElementClick : undefined}
          onPaneClick={() => setContextMenu(null)}
          onMoveStart={() => setContextMenu(null)}
          onNodeDrag={handleNodeDrag}
          onNodeDragStop={handleNodeDragStop}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          connectionMode={ConnectionMode.Loose}
          connectionRadius={35}
          onConnectStart={(_, params) => {
            setIsConnecting(true);
            if (params?.nodeId) {
              connectingFromRef.current = {
                nodeId: params.nodeId,
                handleId: params.handleId ?? null,
              };
            } else {
              connectingFromRef.current = null;
            }
          }}
          onConnectEnd={(event, connectionState) => {
            setIsConnecting(false);
            const from = connectingFromRef.current;
            connectingFromRef.current = null;
            const store = useDiagramStore.getState();
            if (!connectionState?.isValid && from && !store.isLocked && !store.presentationMode) {
              const targetEl = event.target as HTMLElement | null;
              const droppedOnPane =
                Boolean(targetEl?.closest?.('.react-flow__pane')) &&
                !targetEl?.closest?.(
                  '.react-flow__node, .react-flow__edge, .react-flow__panel, .react-flow__controls, .react-flow__minimap'
                );
              if (droppedOnPane) {
                const point =
                  'changedTouches' in event && event.changedTouches.length > 0
                    ? event.changedTouches[0]
                    : (event as MouseEvent);
                const flowPos = screenToFlowPosition({ x: point.clientX, y: point.clientY });
                const pos =
                  from.handleId === 'right'
                    ? { x: flowPos.x, y: flowPos.y - 40 }
                    : from.handleId === 'left'
                      ? { x: flowPos.x - 160, y: flowPos.y - 40 }
                      : from.handleId === 'bottom'
                        ? { x: flowPos.x - 80, y: flowPos.y }
                        : from.handleId === 'top'
                          ? { x: flowPos.x - 80, y: flowPos.y - 80 }
                          : { x: flowPos.x - 80, y: flowPos.y - 40 };
                store.addConnectedNodeAt(from.nodeId, from.handleId, pos, 'rectangle');
              }
            }
          }}
          onReconnect={onReconnect}
          onReconnectStart={() => setIsConnecting(true)}
          onReconnectEnd={() => setIsConnecting(false)}
          edgesReconnectable={!isLocked && effectiveInteractionMode !== 'laser' && effectiveInteractionMode !== 'pen' && effectiveInteractionMode !== 'eraser' && !presentationMode}
          connectionLineStyle={{ stroke: '#3b82f6', strokeWidth: 2 }}
          fitView
          fitViewOptions={{ padding: 2 }}
          minZoom={0.1}
          maxZoom={4}
          panOnScroll={true}
          // Deletion and arrow nudging are handled by the unified keyboard listener
          // (ReactFlow's built-in arrow mover conflicts with 1px/grid nudging).
          deleteKeyCode={null}
          disableKeyboardA11y
          nodesDraggable={!isLocked && effectiveInteractionMode !== 'laser' && effectiveInteractionMode !== 'pen' && effectiveInteractionMode !== 'eraser' && !presentationMode}
          nodesConnectable={!isLocked && effectiveInteractionMode !== 'laser' && effectiveInteractionMode !== 'pen' && effectiveInteractionMode !== 'eraser' && !presentationMode}
          elementsSelectable={!isLocked && effectiveInteractionMode !== 'laser' && effectiveInteractionMode !== 'pen' && effectiveInteractionMode !== 'eraser' && !presentationMode}
          selectionOnDrag={effectiveInteractionMode === 'select'}
          panOnDrag={effectiveInteractionMode === 'pan' || spacePressed ? [0, 1, 2] : [1, 2]}
          selectionMode={SelectionMode.Partial}
          snapToGrid={snapToGrid}
          snapGrid={[gridSize, gridSize]}
          colorMode={theme}
          // Throttle zoom updates: onMove fires dozens of times per second
          // during pan/zoom, and each setZoom() re-renders TopNav (which
          // subscribes to `zoom`). Use onMoveEnd for the final value, and a
          // lightweight rAF-coalesced update during continuous motion.
          onMoveEnd={(_, viewport) => useDiagramStore.getState().setZoom(viewport.zoom)}
        >
          <Background 
             color={gridColor} 
             gap={gridSize} 
             size={gridType === 'lines' ? 1 : gridType === 'cross' ? 6 : 1.5} 
             variant={gridType === 'lines' ? BackgroundVariant.Lines : gridType === 'cross' ? BackgroundVariant.Cross : BackgroundVariant.Dots} 
           />

          {showMiniMap && !presentationMode && (
            <MiniMap 
              pannable
              zoomable
              nodeColor={(n) => {
                if (n.type === 'shape') {
                  const data = n.data as ShapeNodeData;
                  return data.color || getDefaultFillColor(data.shapeType);
                }
                return '#eee';
              }}
            />
          )}

          {/* Bottom Right Floating Actions Panel */}
          {!presentationMode && (
            <div className="absolute flex flex-col gap-2 z-50 transition-all duration-200"
              style={{
                bottom: showMiniMap ? '138px' : '16px',
                right: '16px'
              }}
            >
              {/* Notepad Drawer Button */}
              <button
                onClick={() => setShowNotepad(!showNotepad)}
                className={`bg-white dark:bg-slate-800 border border-gray-200 dark:border-gray-700 rounded-md p-1.5 shadow-md transition-colors flex items-center justify-center ${showNotepad ? 'text-blue-600 dark:text-blue-400' : 'text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-slate-700 hover:text-blue-600 dark:hover:text-blue-400'}`}
                title="Board Notepad"
                aria-label="Board Notepad"
              >
                <Notebook size={14} aria-hidden="true" />
              </button>



              {/* Collapse/Expand Toggle Button */}
              <button
                onClick={() => setShowMiniMap(!showMiniMap)}
                className="bg-white dark:bg-slate-800 border border-gray-200 dark:border-gray-700 rounded-md p-1.5 shadow-md text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-slate-700 hover:text-gray-700 dark:hover:text-gray-200 transition-colors flex items-center justify-center"
                title={showMiniMap ? "Collapse minimap" : "Expand minimap"}
                aria-label={showMiniMap ? "Collapse minimap" : "Expand minimap"}
              >
                {showMiniMap ? (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                    <polyline points="15 3 21 3 21 9" />
                    <line x1="10" y1="14" x2="21" y2="3" />
                  </svg>
                ) : (
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                    <line x1="9" y1="3" x2="9" y2="21" />
                  </svg>
                )}
              </button>
            </div>
          )}
          <ContextToolbar />
          <MultiSelectToolbar />
          {showTimeTravel && !presentationMode && !isLocked && (
            <TimeTravelPlayer onClose={() => setShowTimeTravel(false)} />
          )}

          {activeCanvasId && !presentationMode && (
            <Panel position="top-left" className="m-4 z-50">
              <div
                className="bg-white/90 dark:bg-slate-800/90 backdrop-blur-md border border-gray-200 dark:border-gray-700 rounded-xl px-2.5 py-1.5 shadow-lg flex items-center gap-1.5 flex-wrap max-w-[440px]"
                aria-label="Portal breadcrumbs"
              >
                <button
                  onClick={() => navigateToPortal(null)}
                  className="px-2 py-1 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-200 flex items-center gap-1 hover:bg-gray-100 dark:hover:bg-slate-700 transition-colors shrink-0"
                >
                  <ChevronLeft size={15} /> Back to Main Canvas
                </button>
                {portalChain.length > 0 && (
                  <>
                    {portalChain.slice(0, -1).map((crumb) => (
                      <React.Fragment key={crumb.id}>
                        <ChevronRight size={13} className="text-gray-400 shrink-0" aria-hidden="true" />
                        <button
                          onClick={() => navigateToPortal(crumb.id)}
                          className="px-1.5 py-0.5 rounded text-xs font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-colors truncate max-w-[110px]"
                          title={crumb.label}
                        >
                          {crumb.label}
                        </button>
                      </React.Fragment>
                    ))}
                    <ChevronRight size={13} className="text-gray-400 shrink-0" aria-hidden="true" />
                    <span
                      className="px-1.5 py-0.5 text-xs font-bold text-gray-900 dark:text-gray-100 truncate max-w-[130px]"
                      title={portalChain[portalChain.length - 1].label}
                      aria-current="page"
                    >
                      {portalChain[portalChain.length - 1].label}
                    </span>
                  </>
                )}
                <span className="ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 border border-blue-200/70 dark:border-blue-800/50 tabular-nums shrink-0">
                  {visibleNodes.length} {visibleNodes.length === 1 ? 'shape' : 'shapes'}
                </span>
              </div>
            </Panel>
          )}

          {!presentationMode && <TimerWidget />}
        </ReactFlow>

        {/* Empty State Overlay */}
        {visibleNodes.length === 0 && !presentationMode && !activeCanvasId && (
          <div className="absolute inset-0 flex items-center justify-center z-30 pointer-events-none">
            <div className="text-center animate-fade-in-up">
              <div className="animate-float inline-flex items-center justify-center w-20 h-20 rounded-2xl bg-gradient-to-br from-blue-500 to-violet-600 shadow-2xl shadow-blue-500/25 mb-6">
                <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="7" height="7" rx="1.5" />
                  <rect x="14" y="3" width="7" height="7" rx="1.5" />
                  <rect x="3" y="14" width="7" height="7" rx="1.5" />
                  <rect x="14" y="14" width="7" height="7" rx="1.5" />
                </svg>
              </div>
              <h2 className="text-xl font-bold text-gray-800 dark:text-gray-100 mb-2">Start Creating</h2>
              <p className="text-sm text-gray-500 dark:text-gray-400 mb-6 max-w-xs mx-auto leading-relaxed">
                Drag shapes from the sidebar, press <kbd className="px-1.5 py-0.5 bg-gray-100 dark:bg-slate-700 border border-gray-200 dark:border-gray-600 rounded text-xs font-mono text-gray-700 dark:text-gray-300">N</kbd> for a note, or load a template
              </p>
              <div className="flex items-center justify-center gap-3 text-xs text-gray-400 dark:text-gray-500">
                <span className="flex items-center gap-1">
                  <kbd className="px-1 py-0.5 bg-gray-100 dark:bg-slate-700 border border-gray-200 dark:border-gray-600 rounded font-mono">Tab</kbd>
                  <span>Child</span>
                </span>
                <span className="w-1 h-1 rounded-full bg-gray-300 dark:bg-gray-600" />
                <span className="flex items-center gap-1">
                  <kbd className="px-1 py-0.5 bg-gray-100 dark:bg-slate-700 border border-gray-200 dark:border-gray-600 rounded font-mono">Enter</kbd>
                  <span>Sibling</span>
                </span>
                <span className="w-1 h-1 rounded-full bg-gray-300 dark:bg-gray-600" />
                <span className="flex items-center gap-1">
                  <kbd className="px-1 py-0.5 bg-gray-100 dark:bg-slate-700 border border-gray-200 dark:border-gray-600 rounded font-mono">Del</kbd>
                  <span>Delete</span>
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Drawing Canvas Overlay for Pen & Laser Pointer */}
        {(effectiveInteractionMode === 'laser' || effectiveInteractionMode === 'pen' || effectiveInteractionMode === 'eraser') && (
          <canvas
            ref={laserCanvasRef}
            className="absolute inset-0 w-full h-full z-40 pointer-events-none"
          />
        )}

        {/* Alignment guide lines (flow coords → screen via flowToScreenPosition) */}
        {(snapGuides.v.length > 0 || snapGuides.h.length > 0) && reactFlowInstance?.flowToScreenPosition && (() => {
          const rect = reactFlowWrapper.current?.getBoundingClientRect();
          if (!rect) return null;
          const toScreen = (p: { x: number; y: number }) => {
            const s = reactFlowInstance.flowToScreenPosition(p);
            return { x: s.x - rect.left, y: s.y - rect.top };
          };
          return (
            <div className="absolute inset-0 pointer-events-none z-30">
              {snapGuides.v.map((g, i) => {
                const a = toScreen({ x: g.pos, y: g.start });
                const b = toScreen({ x: g.pos, y: g.end });
                return (
                  <div
                    key={`v${i}`}
                    className="absolute bg-pink-500/80"
                    style={{ left: a.x - 0.5, top: a.y - 6, width: 1, height: Math.max(2, b.y - a.y + 12) }}
                  />
                );
              })}
              {snapGuides.h.map((g, i) => {
                const a = toScreen({ x: g.start, y: g.pos });
                const b = toScreen({ x: g.end, y: g.pos });
                return (
                  <div
                    key={`h${i}`}
                    className="absolute bg-pink-500/80"
                    style={{ top: a.y - 0.5, left: a.x - 6, height: 1, width: Math.max(2, b.x - a.x + 12) }}
                  />
                );
              })}
            </div>
          );
        })()}



        {!presentationMode && contextMenu && (
          <CanvasContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            type={contextMenu.type}
            targetId={contextMenu.targetId}
            isLocked={contextMenu.isLocked}
            onClose={() => setContextMenu(null)}
          />
        )}

        {/* Notepad Collapsible Drawer */}
        {!presentationMode && showNotepad && (() => {
          const selectedNode = visibleNodes.find(n => n.selected);
          return (
            <div className="absolute right-0 top-0 bottom-0 w-80 bg-white dark:bg-slate-800 border-l border-gray-200 dark:border-gray-700 shadow-xl z-50 flex flex-col p-4 animate-fade-in">
              <div className="flex justify-between items-center mb-3 shrink-0">
                <h3 className="text-sm font-bold text-gray-800 dark:text-gray-200 flex items-center gap-1.5">
                  <Notebook size={16} className="text-blue-500" />
                  Notepad & Outline
                </h3>
                <button 
                  onClick={() => setShowNotepad(false)}
                  className="text-xs text-gray-400 hover:text-gray-600 dark:hover:text-gray-200"
                >
                  Close
                </button>
              </div>

              {/* Section Selector Tabs */}
              <div className="flex bg-gray-100 dark:bg-slate-900/50 p-0.5 rounded-lg mb-3 shrink-0">
                <button
                  onClick={() => setNotepadSection('board')}
                  className={`flex-1 py-1 text-[10px] font-bold rounded-md transition-all ${notepadSection === 'board' ? 'bg-white dark:bg-slate-800 text-gray-800 dark:text-gray-100 shadow-sm' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
                >
                  Board Notes
                </button>
                <button
                  onClick={() => setNotepadSection('shape')}
                  className={`flex-1 py-1 text-[10px] font-bold rounded-md transition-all ${notepadSection === 'shape' ? 'bg-white dark:bg-slate-800 text-gray-800 dark:text-gray-100 shadow-sm' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
                >
                  Shape Notes
                </button>
                <button
                  onClick={() => setNotepadSection('outline')}
                  className={`flex-1 py-1 text-[10px] font-bold rounded-md transition-all ${notepadSection === 'outline' ? 'bg-white dark:bg-slate-800 text-gray-800 dark:text-gray-100 shadow-sm' : 'text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
                >
                  Outline
                </button>
              </div>

              {/* Tab Contents */}
              {notepadSection === 'board' && (
                <>
                  <div className="flex border-b border-gray-200 dark:border-gray-700 mb-3 shrink-0">
                    <button
                      onClick={() => setNotepadTab('edit')}
                      className={`flex-1 pb-1.5 text-xs font-semibold border-b-2 transition-all ${notepadTab === 'edit' ? 'border-blue-500 text-blue-600 dark:text-blue-400' : 'border-transparent text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => setNotepadTab('preview')}
                      className={`flex-1 pb-1.5 text-xs font-semibold border-b-2 transition-all ${notepadTab === 'preview' ? 'border-blue-500 text-blue-600 dark:text-blue-400' : 'border-transparent text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
                    >
                      Preview
                    </button>
                  </div>

                  {notepadTab === 'edit' ? (
                    <textarea
                      value={boardNotes}
                      onChange={(e) => setBoardNotes(e.target.value)}
                      placeholder="Jot down notes in Markdown format...&#10;# Header 1&#10;- Bullet point 1&#10;**Bold text**"
                      className="flex-1 text-xs bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg p-3 outline-none focus:ring-2 focus:ring-blue-500 text-gray-800 dark:text-gray-200 resize-none font-sans leading-relaxed"
                    />
                  ) : (
                    <div 
                      className="flex-1 overflow-y-auto bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg p-3 max-w-none text-left"
                      dangerouslySetInnerHTML={{ __html: renderMarkdown(boardNotes) }}
                    />
                  )}
                </>
              )}

              {notepadSection === 'shape' && (
                <>
                  {selectedNode ? (
                    <>
                      <div className="mb-2 px-1 text-[10px] text-gray-400 dark:text-gray-500 flex justify-between items-center shrink-0">
                        <span>Editing notes for: <strong className="text-gray-700 dark:text-gray-300">{(selectedNode.data as any)?.label || 'Selected Shape'}</strong></span>
                      </div>
                      <div className="flex border-b border-gray-200 dark:border-gray-700 mb-3 shrink-0">
                        <button
                          onClick={() => setNotepadTab('edit')}
                          className={`flex-1 pb-1.5 text-xs font-semibold border-b-2 transition-all ${notepadTab === 'edit' ? 'border-blue-500 text-blue-600 dark:text-blue-400' : 'border-transparent text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => setNotepadTab('preview')}
                          className={`flex-1 pb-1.5 text-xs font-semibold border-b-2 transition-all ${notepadTab === 'preview' ? 'border-blue-500 text-blue-600 dark:text-blue-400' : 'border-transparent text-gray-400 hover:text-gray-600 dark:hover:text-gray-300'}`}
                        >
                          Preview
                        </button>
                      </div>

                      {notepadTab === 'edit' ? (
                        <textarea
                          value={(selectedNode.data as any)?.notes || ''}
                          onChange={(e) => updateNodeData(selectedNode.id, { notes: e.target.value })}
                          placeholder="Add shape-specific documentation in Markdown format...&#10;Describe schemas, flows, or descriptions."
                          className="flex-1 text-xs bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg p-3 outline-none focus:ring-2 focus:ring-blue-500 text-gray-800 dark:text-gray-200 resize-none font-sans leading-relaxed"
                        />
                      ) : (
                        <div 
                          className="flex-1 overflow-y-auto bg-gray-50 dark:bg-slate-900 border border-gray-200 dark:border-gray-700 rounded-lg p-3 max-w-none text-left"
                          dangerouslySetInnerHTML={{ __html: renderMarkdown((selectedNode.data as any)?.notes || '') }}
                        />
                      )}
                    </>
                  ) : (
                    <div className="flex-1 flex flex-col items-center justify-center p-4 text-center text-gray-400 dark:text-gray-500">
                      <span className="text-xl mb-2">🏷️</span>
                      <p className="text-xs font-semibold text-gray-700 dark:text-gray-300">No shape selected</p>
                      <p className="text-[10px] mt-1">Select any shape or sticky note on the canvas to add shape-specific notes.</p>
                    </div>
                  )}
                </>
              )}

              {notepadSection === 'outline' && (
                <div className="flex-1 flex flex-col min-h-0 text-left">
                  <span className="text-[10px] font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider mb-2 shrink-0">Board Outline (Frames Index)</span>
                  {visibleNodes.filter(n => n.type === 'shape' && (n.data as any)?.shapeType === 'frame').length > 0 ? (
                    <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
                      {visibleNodes
                        .filter(n => n.type === 'shape' && (n.data as any)?.shapeType === 'frame')
                        .map(frame => (
                          <button
                            key={frame.id}
                            onClick={() => {
                              const rf = getReactFlowInstance();
                              if (rf && frame.position) {
                                const w = frame.measured?.width || frame.width || 200;
                                const h = frame.measured?.height || frame.height || 200;
                                const pos = getAbsolutePosition(frame, visibleNodes);
                                rf.setCenter(
                                  pos.x + w / 2,
                                  pos.y + h / 2,
                                  { zoom: 0.85, duration: 800 }
                                );
                                showToast(`Navigating to outline: ${(frame.data as any).label}`, 'info');
                              }
                            }}
                            className="w-full text-left p-2 rounded-lg bg-gray-50 hover:bg-blue-50 dark:bg-slate-900 dark:hover:bg-blue-900/20 border border-gray-200 dark:border-gray-700 hover:border-blue-300 dark:hover:border-blue-800 transition-all flex items-center justify-between group"
                          >
                            <span className="text-xs font-semibold text-gray-700 dark:text-gray-300 group-hover:text-blue-600 dark:group-hover:text-blue-400 truncate max-w-[180px]">
                              🖼️ {(frame.data as any).label || 'Untitled Frame'}
                            </span>
                            <span className="text-[9px] font-bold text-gray-400 uppercase tracking-wider group-hover:text-blue-400">
                              Jump &rarr;
                            </span>
                          </button>
                        ))}
                    </div>
                  ) : (
                    <div className="flex-1 flex flex-col items-center justify-center p-4 text-center text-gray-400 dark:text-gray-500">
                      <span className="text-xl mb-2">🖼️</span>
                      <p className="text-xs font-semibold text-gray-700 dark:text-gray-300">No Frames Created</p>
                      <p className="text-[10px] mt-1">Frames act as slides or board sections. Drag in a Frame from the sidebar to populate this outline.</p>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}
        
        {/* Floating Pen Ink & Width Controls (strictly outside .react-flow__renderer) */}
        {effectiveInteractionMode === 'pen' && !presentationMode && !isLocked && (
          <div
            className="absolute bottom-16 left-4 z-50 glass-panel border border-gray-200/60 dark:border-gray-700/40 rounded-xl shadow-lg px-3 py-2 flex items-center gap-2.5 animate-fade-in"
            role="toolbar"
            aria-label="Pen Tool Options"
          >
            <div className="flex items-center gap-1">
              <span className="text-[10px] font-bold text-gray-400 dark:text-gray-500 uppercase tracking-wider mr-0.5">Ink</span>
              {['#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#1e293b'].map((c) => (
                <button
                  key={c}
                  onClick={() => setPenColor(c)}
                  className={`w-4 h-4 rounded-full border transition-transform hover:scale-125 ${
                    penColor === c ? 'ring-2 ring-blue-500 ring-offset-1 dark:ring-offset-slate-800 scale-110' : 'border-gray-300 dark:border-gray-600'
                  }`}
                  style={{ backgroundColor: c }}
                  title={`Pen color ${c}`}
                  aria-label={`Pen color ${c}`}
                />
              ))}
              {(recentColors || [])
                .filter((c) => !['#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6', '#1e293b'].includes(c.toLowerCase()))
                .map((c) => (
                  <button
                    key={`pen-recent-${c}`}
                    onClick={() => setPenColor(c)}
                    className={`w-4 h-4 rounded-full border transition-transform hover:scale-125 ${
                      penColor.toLowerCase() === c.toLowerCase()
                        ? 'ring-2 ring-blue-500 ring-offset-1 dark:ring-offset-slate-800 scale-110'
                        : 'border-blue-400/70 dark:border-blue-500/70'
                    }`}
                    style={{ backgroundColor: c }}
                    title={`Recent pen color ${c}`}
                    aria-label={`Recent pen color ${c}`}
                  />
                ))}
              <input
                type="color"
                value={penColor}
                onChange={(e) => {
                  const picked = e.target.value;
                  setPenColor(picked);
                  addRecentColor(picked);
                }}
                className="w-4 h-4 p-0 border-0 rounded-full cursor-pointer bg-transparent overflow-hidden"
                title="Custom Pen Color"
                aria-label="Custom Pen Color"
              />
            </div>
            <div className="w-px h-4 bg-gray-200 dark:bg-gray-700" />
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-bold text-gray-400 dark:text-gray-500 uppercase tracking-wider">Size</span>
              <input
                type="range"
                min="1"
                max="16"
                step="1"
                value={penWidth}
                onChange={(e) => setPenWidth(parseInt(e.target.value, 10))}
                className="w-16 h-1.5 bg-gray-200 dark:bg-slate-600 rounded-full appearance-none cursor-pointer accent-blue-500"
                title={`Pen width: ${penWidth}px`}
                aria-label="Pen Stroke Width"
              />
              <span className="text-[10px] font-mono text-gray-500 dark:text-gray-400 w-6 text-right tabular-nums">
                {penWidth}px
              </span>
            </div>
          </div>
        )}

        {/* Bottom Left Controls */}
        <div className="absolute bottom-4 left-4 z-50 flex items-center gap-2">
          {/* Interaction Mode Toggle */}
          {!presentationMode && (
            <div className="flex glass-panel border border-gray-200/60 dark:border-gray-700/40 rounded-xl shadow-lg overflow-hidden">
              <button
                onClick={() => setInteractionMode('select')}
                className={`p-2.5 transition-all active:scale-95 ${interactionMode === 'select' ? 'bg-blue-500 text-white shadow-inner' : 'text-gray-500 hover:bg-white/60 dark:hover:bg-white/5'}`}
                title="Select Tool (Shift + Drag to lasso)"
                aria-label="Select Tool"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/></svg>
              </button>
              <div className="w-px bg-gray-200/60 dark:bg-gray-700/40" />
              <button
                onClick={() => setInteractionMode('pan')}
                className={`p-2.5 transition-all active:scale-95 ${interactionMode === 'pan' ? 'bg-blue-500 text-white shadow-inner' : 'text-gray-500 hover:bg-white/60 dark:hover:bg-white/5'}`}
                title="Pan Tool (Space + Drag)"
                aria-label="Pan Tool"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0"/><path d="M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v2"/><path d="M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/></svg>
              </button>
              <div className="w-px bg-gray-200/60 dark:bg-gray-700/40" />
              <button
                onClick={() => setInteractionMode('laser')}
                className={`p-2.5 transition-all active:scale-95 ${interactionMode === 'laser' ? 'bg-red-500 text-white shadow-inner' : 'text-gray-500 hover:bg-white/60 dark:hover:bg-white/5'}`}
                title="Laser Pointer"
                aria-label="Laser Pointer"
              >
                <Zap size={16} className={interactionMode === 'laser' ? 'fill-current' : ''} aria-hidden="true" />
              </button>
              <div className="w-px bg-gray-200/60 dark:bg-gray-700/40" />
              <button
                onClick={() => setInteractionMode('pen')}
                className={`p-2.5 transition-all active:scale-95 ${interactionMode === 'pen' ? 'bg-blue-500 text-white shadow-inner' : 'text-gray-500 hover:bg-white/60 dark:hover:bg-white/5'}`}
                title="Pen Tool"
                aria-label="Pen Tool"
              >
                <Pencil size={16} aria-hidden="true" />
              </button>
              <div className="w-px bg-gray-200/60 dark:bg-gray-700/40" />
              <button
                onClick={() => setInteractionMode('eraser')}
                className={`p-2.5 transition-all active:scale-95 ${interactionMode === 'eraser' ? 'bg-pink-500 text-white shadow-inner' : 'text-gray-500 hover:bg-white/60 dark:hover:bg-white/5'}`}
                title="Eraser Tool"
                aria-label="Eraser Tool"
              >
                <Eraser size={16} aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Grid Snap Toggle */}
          {!presentationMode && (
          <div className="relative flex items-center glass-panel border border-gray-200/60 dark:border-gray-700/40 rounded-xl shadow-lg" ref={gridSettingsRef}>
            {/* Toggle Snap Part */}
            <button
              onClick={() => {
                toggleSnapToGrid();
                showToast(`Snap to grid ${!snapToGrid ? 'enabled' : 'disabled'}`, 'info');
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs transition-colors rounded-l-xl ${
                snapToGrid 
                  ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/40' 
                  : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700'
              }`}
              title={`Toggle Snap to Grid (G)`}
              aria-label={`Toggle Snap to Grid ${snapToGrid ? '(on)' : '(off)'}`}
              aria-pressed={snapToGrid}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M1 1h5v5H1V1zm0 9h5v5H1v-5zm9-9h5v5h-5V1zm0 9h5v5h-5v-5z"/>
              </svg>
              <span className="font-medium">Grid</span>
              <kbd className="px-1.5 py-0.5 text-[10px] font-mono bg-gray-100 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded">G</kbd>
            </button>
            
            {/* Divider */}
            <div className="w-px h-5 bg-gray-200 dark:bg-gray-700" />
            
            {/* Dropdown Caret */}
            <button
              onClick={() => setShowGridSettings(!showGridSettings)}
              className={`px-2 py-1.5 text-xs transition-colors text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700 rounded-r-xl ${showGridSettings ? 'bg-gray-100 dark:bg-gray-700' : ''}`}
              title="Grid Settings"
              aria-label="Grid Settings"
              aria-expanded={showGridSettings}
            >
              <svg width="8" height="8" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                <path d="M2 4 L5 7 L8 4" />
              </svg>
            </button>

             {/* Grid Settings Dropdown */}
             {showGridSettings && (
               <div className="absolute bottom-full left-0 mb-2 w-44 bg-white dark:bg-gray-800 rounded-lucid border border-gray-200 dark:border-gray-700 shadow-lucid-lg p-3 animate-fade-in z-50 flex flex-col gap-3">
                 <div>
                   <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Grid Size</p>
                   <div className="grid grid-cols-2 gap-1.5">
                     {[10, 20, 30, 50].map((size) => (
                       <button
                         key={size}
                         onClick={() => {
                           setGridSize(size);
                           showToast(`Grid size: ${size}px`, 'info');
                         }}
                         className={`px-2 py-1 text-xs font-semibold rounded border transition-colors text-center ${
                           gridSize === size
                             ? 'bg-blue-50 dark:bg-blue-900/30 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800'
                             : 'text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700 border-gray-200 dark:border-gray-700 bg-gray-50/50 dark:bg-gray-900/30'
                         }`}
                       >
                         {size}px
                       </button>
                     ))}
                   </div>
                 </div>

                 <div className="border-t border-gray-100 dark:border-gray-700 pt-2">
                   <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Grid Style</p>
                   <div className="flex bg-gray-100 dark:bg-slate-700 rounded p-0.5 w-full">
                     {['dots', 'lines', 'cross'].map((type) => (
                       <button
                         key={type}
                         onClick={() => {
                           setGridType(type as any);
                           showToast(`Grid style: ${type}`, 'info');
                         }}
                         className={`flex-1 py-1 text-[10px] font-bold rounded capitalize transition-all ${
                           gridType === type
                             ? 'bg-white dark:bg-slate-600 shadow-sm text-blue-600 dark:text-blue-400'
                             : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
                         }`}
                       >
                         {type}
                       </button>
                     ))}
                   </div>
                 </div>

                 <div className="border-t border-gray-100 dark:border-gray-700 pt-2">
                    <p className="text-[10px] font-bold text-gray-400 uppercase tracking-wider mb-2">Canvas Color</p>
                    <div className="flex flex-wrap gap-1 mb-2">
                      {[
                        { name: 'Default', value: null },
                        { name: 'Cream', value: '#fafaf9' },
                        { name: 'Warm Gray', value: '#f4f4f5' },
                        { name: 'Ice Blue', value: '#f0f9ff' },
                        { name: 'Navy', value: '#0b1329' },
                        { name: 'Dark Slate', value: '#0f172a' },
                        { name: 'Forest', value: '#061a10' },
                      ].map((color) => (
                        <button
                          key={color.name}
                          onClick={() => {
                            setCanvasColor(color.value);
                            showToast(`Canvas theme: ${color.name}`, 'info');
                          }}
                          className={`w-5 h-5 rounded-full border shadow-sm transition-transform hover:scale-110 ${
                            canvasColor === color.value
                              ? 'ring-2 ring-blue-500 ring-offset-1 dark:ring-offset-slate-800 border-transparent'
                              : 'border-gray-300 dark:border-gray-600'
                          }`}
                          style={{ 
                            backgroundColor: color.value || (theme === 'dark' ? '#0f172a' : '#f9fafb'),
                            backgroundImage: color.value === null ? 'linear-gradient(45deg, #ccc 25%, transparent 25%, transparent 75%, #ccc 75%, #ccc), linear-gradient(45deg, #ccc 25%, #fff 25%, #fff 75%, #ccc 75%, #ccc)' : 'none',
                            backgroundSize: color.value === null ? '6px 6px' : 'auto'
                          }}
                           title={color.name}
                           aria-label={`Canvas color: ${color.name}`}
                         />
                       ))}
                    </div>
                    <div className="flex items-center gap-1.5 mt-2 bg-gray-50 dark:bg-slate-700 rounded px-1.5 py-0.5">
                      <span className="text-[9px] font-semibold text-gray-400">Custom</span>
                      <input
                        type="color"
                        value={canvasColor || (theme === 'dark' ? '#0f172a' : '#f9fafb')}
                        onChange={(e) => {
                          setCanvasColor(e.target.value);
                        }}
                        className="w-5 h-5 p-0 border-0 rounded cursor-pointer bg-transparent"
                        title="Custom Canvas Color"
                        aria-label="Custom Canvas Color"
                      />
                    </div>
                  </div>
               </div>
             )}
          </div>
          )}

          {!presentationMode && (
          <button
            onClick={() => setPresentationMode(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lucid shadow-lucid text-xs text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors"
            title="Enter Presentation Mode (Slideshow)"
          >
            <Presentation size={14} className="text-blue-500" />
            <span className="font-medium">Present</span>
            <kbd className="px-1.5 py-0.5 text-[10px] font-mono bg-gray-100 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded">P</kbd>
          </button>
          )}

        </div>
      </div>
      
      {presentationMode && (
        <div className="absolute bottom-6 left-1/2 transform -translate-x-1/2 bg-white dark:bg-slate-800 rounded-lg shadow-2xl border border-gray-200 dark:border-gray-700 px-4 py-2.5 flex items-center gap-4 z-[9999] animate-fade-in">
          <button
            onClick={() => {
              if (currentSlideIndex > 0) {
                const nextIndex = currentSlideIndex - 1;
                setCurrentSlideIndex(nextIndex);
                focusSlide(nextIndex);
              }
            }}
            disabled={currentSlideIndex === 0}
            className="px-2.5 py-1 text-xs font-semibold rounded hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-700 dark:text-gray-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-gray-200 dark:border-gray-600"
            title="Previous shape"
          >
            ← Prev
          </button>
          
          <span className="text-xs font-bold text-gray-600 dark:text-gray-400 min-w-[70px] text-center select-none">
            {presentationNodes.length > 0 ? `${currentSlideIndex + 1} of ${presentationNodes.length}` : '0 of 0'}
          </span>

          <button
            onClick={() => {
              if (currentSlideIndex < presentationNodes.length - 1) {
                const nextIndex = currentSlideIndex + 1;
                setCurrentSlideIndex(nextIndex);
                focusSlide(nextIndex);
              }
            }}
            disabled={currentSlideIndex === presentationNodes.length - 1 || presentationNodes.length === 0}
            className="px-2.5 py-1 text-xs font-semibold rounded hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-700 dark:text-gray-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-gray-200 dark:border-gray-600"
            title="Next shape"
          >
            Next →
          </button>

          <div className="w-px h-6 bg-gray-200 dark:bg-gray-700 mx-1" />

          {/* Separate Laser button in presentation mode */}
          <button
            onClick={() => setPresentationLaser(!presentationLaser)}
            className={`px-2.5 py-1 text-xs font-semibold rounded flex items-center gap-1.5 transition-colors border ${presentationLaser ? 'bg-red-50 dark:bg-red-900/30 text-red-600 dark:text-red-400 border-red-200 dark:border-red-800/30' : 'hover:bg-gray-100 dark:hover:bg-slate-700 text-gray-700 dark:text-gray-300 border-gray-200 dark:border-gray-600'}`}
            title="Laser Pointer"
          >
            <Zap size={14} className={presentationLaser ? 'fill-current' : ''} />
            Laser
          </button>

          <div className="w-px h-6 bg-gray-200 dark:bg-gray-700 mx-1" />

          <button
            onClick={() => setPresentationMode(false)}
            className="px-2.5 py-1 bg-red-500 hover:bg-red-600 text-white rounded text-xs font-bold transition-colors shadow-sm"
          >
            Exit Presentation
          </button>
        </div>
      )}

      <ShortcutsModal isOpen={showHelpModal} onClose={() => setShowHelpModal(false)} />
      <CommandPalette />
    </>
  );
}

export function Canvas() {
  return (
    <ReactFlowProvider>
      <CanvasContent />
    </ReactFlowProvider>
  );
}
