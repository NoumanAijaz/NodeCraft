import { create } from 'zustand';
import type {
  Connection,
  Edge,
  EdgeChange,
  Node,
  NodeChange,
} from '@xyflow/react';
import {
  addEdge,
  applyNodeChanges,
  applyEdgeChanges,
  reconnectEdge,
  MarkerType,
} from '@xyflow/react';
import { v4 as uuidv4 } from 'uuid';
import type { ShapeNodeData, ShapeType, FileSystemFileHandle } from '../types/diagram';
import { getDefaultNodeDimensions } from '../utils/diagram';
import { getDefaultFillColor } from '../constants/colors';
import { templates } from '../constants/templates';
import { persist } from 'zustand/middleware';
import { temporal } from 'zundo';

/**
 * Deep-clone a node's `data` payload so duplicate/pasted nodes don't share
 * array/object references (tags, reactions, ideaOrbits) with the original.
 */
function deepCloneNodeData(data: unknown): ShapeNodeData {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(data) as ShapeNodeData;
    } catch {}
  }
  try {
    return JSON.parse(JSON.stringify(data)) as ShapeNodeData;
  } catch {
    // Fallback: manual deep clone of known mutable fields to avoid shared refs
    const src = data as ShapeNodeData;
    return {
      ...(src as object),
      tags: src.tags ? [...src.tags] : undefined,
      reactions: src.reactions ? { ...src.reactions } : undefined,
      ideaOrbits: src.ideaOrbits ? [...src.ideaOrbits] : undefined,
    } as ShapeNodeData;
  }
}

/**
 * Compute the absolute (canvas) position of a node by walking its `parentId`
 * chain. Grouped/child nodes have positions relative to their parent, so this
 * is needed for bounding-box calculations, export, camera centering, etc.
 */
export function getAbsolutePosition(node: Node, allNodes: Node[]): { x: number; y: number } {
  let x = node.position.x;
  let y = node.position.y;
  let current = node;
  // Guard against cycles in parentId chain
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

const NODE_STYLE_FIELDS = [
  'color',
  'borderColor',
  'borderWidth',
  'textColor',
  'fontSize',
  'fontFamily',
  'bold',
  'italic',
  'align',
  'opacity',
] as const;

const OPPOSITE_HANDLE_MAP: Record<string, string> = {
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left',
};

export function isPortalMatch(node: Node, activeCanvasId: string | null): boolean {
  const portalId = (node.data as ShapeNodeData | undefined)?.portalId;
  return activeCanvasId ? portalId === activeCanvasId : !portalId;
}

function extractNodeStyle(data: unknown): Partial<ShapeNodeData> {
  const src = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const captured: Record<string, unknown> = {};
  for (const key of NODE_STYLE_FIELDS) {
    if (src[key] !== undefined) {
      captured[key] = src[key];
    }
  }
  return captured as Partial<ShapeNodeData>;
}

function buildShapeNodeData(
  shapeType: ShapeType,
  portalId: string | undefined,
  overrides?: Partial<ShapeNodeData>
): ShapeNodeData {
  return {
    label: shapeType === 'text' ? 'Double click to edit' : shapeType === 'image' ? '' : shapeType === 'frame' ? 'Frame Area' : shapeType === 'card' ? 'New Task Card' : 'New Node',
    shapeType,
    color: getDefaultFillColor(shapeType),
    borderColor: shapeType === 'sticky' ? '#eab308' : '#94a3b8',
    borderWidth: shapeType === 'frame' ? 4 : 2,
    fontSize: shapeType === 'frame' ? 18 : shapeType === 'sticker' ? undefined : 14,
    align: shapeType === 'frame' ? 'left' : 'center',
    bold: shapeType === 'frame',
    status: shapeType === 'card' ? 'todo' : undefined,
    assignee: shapeType === 'card' ? 'Unassigned' : shapeType === 'sticky' ? 'Anonymous' : undefined,
    dueDate: shapeType === 'card' ? '' : undefined,
    portalId,
    ...overrides,
  } as ShapeNodeData;
}

function applyEdgePatch(edge: Edge, patch: Partial<Edge>): Edge {
  return {
    ...edge,
    ...patch,
    data: patch.data !== undefined
      ? { ...((edge.data as Record<string, unknown>) || {}), ...(patch.data as Record<string, unknown>) }
      : edge.data,
  };
}

function applyEdgeStylePatch(edge: Edge, stylePatch: Record<string, unknown>): Edge {
  const updatedStyle = {
    ...((edge.style as Record<string, unknown>) || {}),
    ...stylePatch,
  };
  const strokeColor = typeof updatedStyle.stroke === 'string' ? updatedStyle.stroke : undefined;
  const markerEnd = edge.markerEnd && typeof edge.markerEnd === 'object'
    ? { ...edge.markerEnd, color: strokeColor || edge.markerEnd.color }
    : edge.markerEnd;
  const markerStart = edge.markerStart && typeof edge.markerStart === 'object'
    ? { ...edge.markerStart, color: strokeColor || edge.markerStart.color }
    : edge.markerStart;
  return {
    ...edge,
    style: updatedStyle as Edge['style'],
    markerEnd,
    markerStart,
  };
}

function firstPositiveFinite(values: unknown[], fallback: number): number {
  for (const raw of values) {
    if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  }
  return fallback;
}

function getNodeWidth(n: Node): number {
  return firstPositiveFinite([n.measured?.width, n.width, n.style?.width], 150);
}

function getNodeHeight(n: Node): number {
  return firstPositiveFinite([n.measured?.height, n.height, n.style?.height], 50);
}

interface DiagramStore {
  nodes: Node[];
  edges: Edge[];
  onNodesChange: (changes: NodeChange[]) => void;
  onEdgesChange: (changes: EdgeChange[]) => void;
  onConnect: (connection: Connection) => void;
  onReconnect: (oldEdge: Edge, newConnection: Connection) => void;
  addNode: (type: ShapeType, position: { x: number; y: number }, dataOverrides?: Partial<ShapeNodeData> & { width?: number; height?: number }) => void;
  updateNodeData: (nodeId: string, data: Partial<ShapeNodeData>) => void;
  updateEdgeType: (edgeId: string, type: string) => void;
  updateEdge: (edgeId: string, data: Partial<Edge>) => void;
  updateEdgeStyle: (edgeId: string, style: Record<string, any>) => void;
  addChildNode: (parentId: string) => void;
  addSiblingNode: (nodeId: string) => void;
  theme: 'light' | 'dark';
  toggleTheme: () => void;
  clearCanvas: () => void;
  bringToFront: (nodeId: string) => void;
  sendToBack: (nodeId: string) => void;
  // Grid settings
  snapToGrid: boolean;
  gridSize: number;
  toggleSnapToGrid: () => void;
  setGridSize: (size: number) => void;
  clipboard: { nodes: Node[]; edges: Edge[] } | null;
  copySelection: () => void;
  pasteSelection: () => void;
  pasteImage: (imageUrl: string, position: { x: number; y: number }) => void;
  duplicateSelectedNodes: () => void;
  alignSelectedNodes: (alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => void;
  groupNodes: () => void;
  ungroupNodes: (groupId: string) => void;
  layoutDiagram: () => void;
  loadTemplate: (templateName: 'mindmap' | 'flowchart' | 'database') => void;
  showHelpModal: boolean;
  setShowHelpModal: (show: boolean) => void;
  reactFlowInstance: any | null;
  setReactFlowInstance: (instance: any) => void;
  gridType: 'dots' | 'lines' | 'cross';
  setGridType: (type: 'dots' | 'lines' | 'cross') => void;
  updateNodesData: (nodeIds: string[], data: Partial<ShapeNodeData>) => void;
  deleteNodes: (nodeIds: string[]) => void;
  deleteNode: (nodeId: string) => void;
  presentationMode: boolean;
  setPresentationMode: (active: boolean) => void;
  canvasColor: string | null;
  setCanvasColor: (color: string | null) => void;
  fileHandle: FileSystemFileHandle | null;
  fileName: string | null;
  setFileDetails: (handle: FileSystemFileHandle | null, name: string | null) => void;
  projectId: string | null;
  projectName: string | null;
  setProjectDetails: (id: string | null, name: string | null) => void;
  loadProject: (state: Partial<DiagramStore>) => void;
  boardNotes: string;
  setBoardNotes: (notes: string) => void;
  distributeSelectedNodes: (direction: 'horizontal' | 'vertical') => void;
  arrangeSelectedNodesAsTree: () => void;
  activeFilterTag: string | null;
  setActiveFilterTag: (tag: string | null) => void;
  selectNode: (nodeId: string | null) => void;
  zoom: number;
  setZoom: (zoom: number) => void;
  activeCanvasId: string | null;
  setActiveCanvasId: (id: string | null) => void;
  isAnimatingLayout: boolean;
  triggerShakeToAlign: () => void;
  moveToPortal: (nodeIds: string[], portalId: string | null) => void;
  isLocked: boolean;
  setIsLocked: (locked: boolean) => void;
  lastSavedSnapshot: string | null;
  markSaved: (precomputedSnapshot?: string) => void;
  copiedStyle: Partial<ShapeNodeData> | null;
  recentColors: string[];
  addRecentColor: (color: string) => void;
  nudgeSelectedNodes: (dx: number, dy: number) => void;
  addConnectedNodeAt: (sourceId: string, sourceHandleId: string | null, position: { x: number; y: number }, shapeType?: ShapeType) => string | null;
  reverseEdges: (edgeIds: string[]) => void;
  updateEdges: (edgeIds: string[], patch: Partial<Edge>) => void;
  updateEdgesStyle: (edgeIds: string[], stylePatch: Record<string, unknown>) => void;
  copyNodeStyle: (nodeId: string) => boolean;
  pasteNodeStyle: (nodeIds: string[]) => number;
  matchSelectedSize: (dimension: 'width' | 'height' | 'both') => void;
}

export function getDiagramData({
  nodes, edges, theme, snapToGrid, gridSize, boardNotes, gridType, canvasColor,
}: Pick<DiagramStore, 'nodes' | 'edges' | 'theme' | 'snapToGrid' | 'gridSize' | 'boardNotes' | 'gridType' | 'canvasColor'>) {
  return { nodes, edges, theme, snapToGrid, gridSize, boardNotes, gridType, canvasColor };
}

let shakeTimeoutId: ReturnType<typeof setTimeout> | null = null;
let historyTimer: ReturnType<typeof setTimeout> | undefined;
let pendingHistory: (() => void) | undefined;

function cancelPendingHistory() {
  clearTimeout(historyTimer);
  historyTimer = undefined;
  pendingHistory = undefined;
}

function flushPendingHistory() {
  const save = pendingHistory;
  cancelPendingHistory();
  save?.();
}

function runWithoutHistory(fn: () => void) {
  const temporal = useDiagramStore.temporal.getState();
  const wasTracking = temporal.isTracking;
  if (wasTracking) temporal.pause();
  try {
    fn();
  } finally {
    if (wasTracking) temporal.resume();
  }
}

/**
 * Resolves the absolute (canvas) position of a node while honoring any
 * updated absolute positions already computed in `absOverrides` for ancestor nodes.
 */
function getResolvedAbsolutePosition(
  node: Node,
  allNodes: Node[],
  absOverrides: Map<string, { x: number; y: number }>
): { x: number; y: number } {
  const overridden = absOverrides.get(node.id);
  if (overridden) return overridden;
  let x = node.position.x;
  let y = node.position.y;
  let current = node;
  const visited = new Set<string>([node.id]);
  while (current.parentId) {
    if (visited.has(current.parentId)) break;
    visited.add(current.parentId);
    const parentOverride = absOverrides.get(current.parentId);
    if (parentOverride) {
      x += parentOverride.x;
      y += parentOverride.y;
      break;
    }
    const parent = allNodes.find(n => n.id === current.parentId);
    if (!parent) break;
    x += parent.position.x;
    y += parent.position.y;
    current = parent;
  }
  return { x, y };
}

/**
 * Converts a target absolute position into `node`'s local coordinate space,
 * using updated ancestor positions from `absOverrides` if ancestors also moved.
 */
function toRelativePosition(
  node: Node,
  targetAbs: { x: number; y: number },
  allNodes: Node[],
  absOverrides: Map<string, { x: number; y: number }>
): { x: number; y: number } {
  if (!node.parentId) return { ...targetAbs };
  const parent = allNodes.find(p => p.id === node.parentId);
  if (!parent) return { ...targetAbs };
  const parentAbs = getResolvedAbsolutePosition(parent, allNodes, absOverrides);
  return {
    x: targetAbs.x - parentAbs.x,
    y: targetAbs.y - parentAbs.y,
  };
}

export const useDiagramStore = create<DiagramStore>()(
  persist(
    temporal(
      (set, get) => ({
      nodes: [
        {
          id: uuidv4(),
          type: 'shape',
          position: { x: 250, y: 250 },
          width: 160,
          height: 80,
          data: { label: 'Start Here', shapeType: 'rectangle', color: '#e2e8f0', borderColor: '#94a3b8', borderWidth: 2, fontSize: 16, align: 'center' },
        },
      ],
      edges: [],
      theme: 'light',
      snapToGrid: true,
      gridSize: 20,
      gridType: 'dots',
      presentationMode: false,
      canvasColor: null,
      activeFilterTag: null,
      zoom: 1,
      activeCanvasId: null,
      isAnimatingLayout: false,
      isLocked: false,
      lastSavedSnapshot: null,
      markSaved: (precomputedSnapshot?: string) => {
        if (precomputedSnapshot !== undefined) {
          set({ lastSavedSnapshot: precomputedSnapshot });
          return;
        }
        set({ lastSavedSnapshot: JSON.stringify(getDiagramData(get())) });
      },
      setZoom: (zoom) => set({ zoom }),
      setIsLocked: (locked) => set({ isLocked: locked }),
      
      setActiveCanvasId: (id) => set({ activeCanvasId: id }),
      
      triggerShakeToAlign: () => {
        set({ isAnimatingLayout: true });
        get().layoutDiagram();
        if (shakeTimeoutId) clearTimeout(shakeTimeoutId);
        shakeTimeoutId = setTimeout(() => {
          set({ isAnimatingLayout: false });
          shakeTimeoutId = null;
        }, 600);
      },
      
      moveToPortal: (nodeIds: string[], portalId: string | null) => {
        const ids = new Set(nodeIds);
        const nodes = get().nodes;
        if (portalId) {
          // Guard against creating a portalId cycle (self or descendant portal).
          const byId = new Map(nodes.map((n) => [n.id, n]));
          const visited = new Set<string>();
          let cur: string | undefined = portalId;
          while (cur) {
            if (ids.has(cur) || visited.has(cur)) return;
            visited.add(cur);
            cur = (byId.get(cur)?.data as ShapeNodeData | undefined)?.portalId;
          }
        }
        set({
          nodes: nodes.map(n => {
            if (ids.has(n.id)) {
              return { ...n, data: { ...n.data, portalId } };
            }
            return n;
          })
        });
      },
      clipboard: null,
      copiedStyle: null,
      recentColors: [],
      fileHandle: null,
      fileName: null,
      showHelpModal: false,
      reactFlowInstance: null,
      boardNotes: '',
      
      toggleTheme: () => {
        set({ theme: get().theme === 'light' ? 'dark' : 'light' });
      },

      onNodesChange: (changes: NodeChange[]) => {
        const skipHistory = changes.every(
          (c) => c.type === 'select' || (c.type === 'dimensions' && !c.setAttributes)
        );
        const apply = () => {
          set({
            nodes: applyNodeChanges(changes, get().nodes),
          });
        };
        if (skipHistory) {
          runWithoutHistory(apply);
        } else {
          apply();
        }
      },

      onEdgesChange: (changes: EdgeChange[]) => {
        const skipHistory = changes.every((c) => c.type === 'select');
        const apply = () => {
          set({
            edges: applyEdgeChanges(changes, get().edges),
          });
        };
        if (skipHistory) {
          runWithoutHistory(apply);
        } else {
          apply();
        }
      },
      
      onConnect: (connection: Connection) => {
        const { nodes, edges } = get();
        const sourceNode = nodes.find(n => n.id === connection.source);
        const targetNode = nodes.find(n => n.id === connection.target);
        
        let animated = false;
        let style: any = { strokeWidth: 2, stroke: '#94a3b8' };
        
        if (sourceNode && targetNode) {
          const sourceType = (sourceNode.data as ShapeNodeData).shapeType;
          const targetType = (targetNode.data as ShapeNodeData).shapeType;
          
          if (sourceType === 'cylinder' && targetType === 'rectangle') {
            animated = true;
            style = { strokeWidth: 4, stroke: '#3b82f6', filter: 'drop-shadow(0 0 6px rgba(59, 130, 246, 0.6))' };
          } else if (sourceType === 'sticky' && targetType === 'sticky') {
            animated = true;
            style = { strokeWidth: 3, stroke: '#eab308', strokeDasharray: '5,5' };
          }
        }

        set({
          edges: addEdge({ 
            ...connection, 
            type: 'default', 
            animated, 
            style,
            markerEnd: { type: MarkerType.ArrowClosed, width: 20, height: 20, color: style.stroke }
          }, edges),
        });
      },

      onReconnect: (oldEdge: Edge, newConnection: Connection) => {
        set({
          edges: reconnectEdge(oldEdge, newConnection, get().edges),
        });
      },
      
      addNode: (shapeType: ShapeType, position: { x: number; y: number }, dataOverrides?: Partial<ShapeNodeData> & { width?: number; height?: number }) => {
        if (get().isLocked) return;
        const { width: defaultW, height: defaultH } = getDefaultNodeDimensions(shapeType);
        const overrideWidth = dataOverrides?.width;
        const overrideHeight = dataOverrides?.height;
        // Strip width/height from dataOverrides so they don't leak into ShapeNodeData
        const { width: _w, height: _h, ...cleanDataOverrides } = dataOverrides || {};

        const newNode: Node = {
          id: uuidv4(),
          type: 'shape',
          position,
          width: overrideWidth || defaultW,
          height: overrideHeight || defaultH,
          zIndex: shapeType === 'frame' ? -1 : 0,
          selected: true,
          data: buildShapeNodeData(shapeType, get().activeCanvasId || undefined, cleanDataOverrides),
        };
        
        const updatedNodes = get().nodes.map(n => ({ ...n, selected: false }));
        set({ nodes: [...updatedNodes, newNode] });
      },
      
      updateNodeData: (nodeId: string, data: Partial<ShapeNodeData>) => {
        set({
          nodes: get().nodes.map((node) => {
            if (node.id === nodeId) {
              const updatedData = { ...node.data, ...data };
              return {
                ...node,
                data: updatedData,
                draggable: updatedData.locked ? false : undefined,
              };
            }
            return node;
          }),
        });
      },

      updateEdgeType: (edgeId: string, type: string) => {
        set({
          edges: get().edges.map((edge) => {
            if (edge.id === edgeId) {
              return { ...edge, type };
            }
            return edge;
          }),
        });
      },

      updateEdge: (edgeId: string, patch: Partial<Edge>) => {
        get().updateEdges([edgeId], patch);
      },

      updateEdges: (edgeIds: string[], patch: Partial<Edge>) => {
        if (!edgeIds || edgeIds.length === 0) return;
        const ids = new Set(edgeIds);
        let changed = false;
        const nextEdges = get().edges.map((edge) => {
          if (!ids.has(edge.id)) return edge;
          changed = true;
          return applyEdgePatch(edge, patch);
        });
        if (changed) {
          set({ edges: nextEdges });
        }
      },

      updateEdgeStyle: (edgeId: string, style: Record<string, any>) => {
        get().updateEdgesStyle([edgeId], style);
      },

      updateEdgesStyle: (edgeIds: string[], stylePatch: Record<string, unknown>) => {
        if (!edgeIds || edgeIds.length === 0) return;
        const ids = new Set(edgeIds);
        let changed = false;
        const nextEdges = get().edges.map((edge) => {
          if (!ids.has(edge.id)) return edge;
          changed = true;
          return applyEdgeStylePatch(edge, stylePatch);
        });
        if (changed) {
          set({ edges: nextEdges });
        }
      },

      reverseEdges: (edgeIds: string[]) => {
        if (!edgeIds || edgeIds.length === 0) return;
        const ids = new Set(edgeIds);
        let changed = false;
        const nextEdges = get().edges.map((edge) => {
          if (!ids.has(edge.id)) return edge;
          changed = true;
          const prevData = edge.data as Record<string, unknown> | undefined;
          let nextData = edge.data;
          if (prevData && ('sourceRatio' in prevData || 'targetRatio' in prevData)) {
            const rest = { ...prevData };
            const oldSourceRatio = prevData.sourceRatio;
            const oldTargetRatio = prevData.targetRatio;
            if (oldTargetRatio !== undefined) {
              rest.sourceRatio = oldTargetRatio;
            } else {
              delete rest.sourceRatio;
            }
            if (oldSourceRatio !== undefined) {
              rest.targetRatio = oldSourceRatio;
            } else {
              delete rest.targetRatio;
            }
            nextData = rest;
          }
          return {
            ...edge,
            source: edge.target,
            target: edge.source,
            sourceHandle: edge.targetHandle,
            targetHandle: edge.sourceHandle,
            markerStart: edge.markerEnd,
            markerEnd: edge.markerStart,
            data: nextData,
          };
        });
        if (changed) {
          set({ edges: nextEdges });
        }
      },

      addConnectedNodeAt: (
        sourceId: string,
        sourceHandleId: string | null,
        position: { x: number; y: number },
        shapeType: ShapeType = 'rectangle'
      ) => {
        if (get().isLocked) return null;
        if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return null;
        const { nodes, edges } = get();
        const sourceNode = nodes.find((n) => n.id === sourceId);
        if (!sourceNode) return null;

        const newId = uuidv4();
        const { width, height } = getDefaultNodeDimensions(shapeType);
        const sourcePortalId = (sourceNode.data as ShapeNodeData | undefined)?.portalId || undefined;
        const targetHandle = sourceHandleId ? OPPOSITE_HANDLE_MAP[sourceHandleId] : undefined;

        const newNode: Node = {
          id: newId,
          type: 'shape',
          position,
          width,
          height,
          zIndex: shapeType === 'frame' ? -1 : 0,
          selected: true,
          data: buildShapeNodeData(shapeType, sourcePortalId),
        };

        const newEdge: Edge = {
          id: `e-${sourceId}-${newId}-${uuidv4()}`,
          source: sourceId,
          target: newId,
          sourceHandle: sourceHandleId || undefined,
          targetHandle,
          type: 'default',
          style: { strokeWidth: 2, stroke: '#94a3b8' },
          markerEnd: { type: MarkerType.ArrowClosed, width: 20, height: 20, color: '#94a3b8' },
        };

        const deselectedNodes = nodes.map((n) => ({ ...n, selected: false }));
        const deselectedEdges = edges.map((e) => ({ ...e, selected: false }));
        set({
          nodes: [...deselectedNodes, newNode],
          edges: [...deselectedEdges, newEdge],
        });
        return newId;
      },

      addChildNode: (parentId: string) => {
        if (get().isLocked) return;
        const { nodes, edges } = get();
        const parentNode = nodes.find((n) => n.id === parentId);
        if (!parentNode) return;

        const newId = uuidv4();
        const shapeType = (parentNode.data as ShapeNodeData).shapeType || 'rectangle';
        const { width, height } = getDefaultNodeDimensions(shapeType);

        const newNode: Node = {
          id: newId,
          type: 'shape',
          parentId: parentNode.parentId, // Keep same parent group if child is nested
          extent: parentNode.parentId ? 'parent' : undefined,
          position: { x: parentNode.position.x + 250, y: parentNode.position.y },
          width: parentNode.width || width,
          height: parentNode.height || height,
          selected: true,
          data: {
            label: shapeType === 'image' ? '' : 'Child Node',
            shapeType,
            color: getDefaultFillColor(shapeType),
            borderColor: '#94a3b8',
            borderWidth: 2,
            fontSize: 14,
            align: 'center',
            portalId: (parentNode.data as ShapeNodeData)?.portalId || get().activeCanvasId || undefined,
          } as ShapeNodeData,
        };

        const newEdge: Edge = {
          id: `e-${parentId}-${newId}`,
          source: parentId,
          target: newId,
          type: 'default',
          style: { strokeWidth: 2, stroke: '#94a3b8' },
          markerEnd: { type: MarkerType.ArrowClosed, width: 20, height: 20, color: '#94a3b8' }
        };

        const deselectedNodes = nodes.map(n => ({ ...n, selected: false }));
        set({ nodes: [...deselectedNodes, newNode], edges: [...edges, newEdge] });
      },

      addSiblingNode: (nodeId: string) => {
        if (get().isLocked) return;
        const { nodes, edges } = get();
        const node = nodes.find((n) => n.id === nodeId);
        if (!node) return;

        // Find parent edge, ignoring group nodes as parent connections
        const parentEdge = edges.find((e) => e.target === nodeId && !e.source.startsWith('group-'));
        
        const newId = uuidv4();
        const shapeType = (node.data as ShapeNodeData).shapeType || 'rectangle';
        const { width, height } = getDefaultNodeDimensions(shapeType);

        const newNode: Node = {
          id: newId,
          type: 'shape',
          parentId: node.parentId, // Keep sibling node inside the same group
          extent: node.parentId ? 'parent' : undefined,
          position: { x: node.position.x, y: node.position.y + 120 },
          width: node.width || width,
          height: node.height || height,
          selected: true,
          data: {
            label: shapeType === 'image' ? '' : 'Sibling Node',
            shapeType,
            color: getDefaultFillColor(shapeType),
            borderColor: '#94a3b8',
            borderWidth: 2,
            fontSize: 14,
            align: 'center',
            portalId: (node.data as ShapeNodeData)?.portalId || get().activeCanvasId || undefined,
          } as ShapeNodeData,
        };

        const newEdges = [...edges];
        if (parentEdge) {
          newEdges.push({
            id: `e-${parentEdge.source}-${newId}`,
            source: parentEdge.source,
            target: newId,
            type: parentEdge.type || 'default',
            style: { strokeWidth: 2, stroke: '#94a3b8' },
            markerEnd: { type: MarkerType.ArrowClosed, width: 20, height: 20, color: '#94a3b8' }
          });
        }

        const deselectedNodes = nodes.map(n => ({ ...n, selected: false }));
        set({ nodes: [...deselectedNodes, newNode], edges: newEdges });
      },

      deleteNodes: (nodeIds: string[]) => {
        if (get().isLocked || !nodeIds || nodeIds.length === 0) return;
        const targetIds = new Set(nodeIds);
        const { activeCanvasId, edges, nodes } = get();

        // Cascade-delete grouped children (parentId) and portal subcanvas nodes (portalId)
        let added = true;
        while (added) {
          added = false;
          nodes.forEach((n) => {
            if (targetIds.has(n.id)) return;
            const portalId = (n.data as ShapeNodeData | undefined)?.portalId;
            if ((n.parentId && targetIds.has(n.parentId)) || (portalId && targetIds.has(portalId))) {
              targetIds.add(n.id);
              added = true;
            }
          });
        }

        // 1. Reset active portal canvas if the active portal node is being deleted
        if (activeCanvasId && targetIds.has(activeCanvasId)) {
          get().setActiveCanvasId(null);
        }

        // 2. Identify and prune all incoming and outgoing edges
        const edgesToRemove = edges.filter(
          (e) => targetIds.has(e.source) || targetIds.has(e.target)
        );

        // 3. Remove nodes via onNodesChange (supports undo/redo & external listeners)
        get().onNodesChange(Array.from(targetIds).map((id) => ({ type: 'remove', id })));

        // 4. Remove connected edges via onEdgesChange
        if (edgesToRemove.length > 0) {
          get().onEdgesChange(edgesToRemove.map((e) => ({ type: 'remove', id: e.id })));
        }
      },

      deleteNode: (nodeId: string) => {
        if (!nodeId) return;
        get().deleteNodes([nodeId]);
      },

      clearCanvas: () => {
        set({
          nodes: [],
          edges: [],
          activeCanvasId: null,
          activeFilterTag: null,
          isLocked: false,
          presentationMode: false,
          isAnimatingLayout: false,
          zoom: 1,
          boardNotes: '',
          lastSavedSnapshot: null,
        });
        useDiagramStore.temporal.getState().clear();
      },

      bringToFront: (nodeId: string) => {
        const nodes = get().nodes;
        const maxZ = nodes.reduce((max, n) => {
          const z = typeof n.zIndex === 'number' ? n.zIndex : 0;
          return Math.max(max, z);
        }, 0);
        set({
          nodes: nodes.map(n =>
            n.id === nodeId
              ? { ...n, zIndex: maxZ + 1 }
              : n
          ),
        });
      },

      sendToBack: (nodeId: string) => {
        const nodes = get().nodes;
        const minZ = nodes.reduce((min, n) => {
          const z = typeof n.zIndex === 'number' ? n.zIndex : 0;
          return Math.min(min, z);
        }, 0);
        set({
          nodes: nodes.map(n =>
            n.id === nodeId
              ? { ...n, zIndex: minZ - 1 }
              : n
          ),
        });
      },

      toggleSnapToGrid: () => {
        set({ snapToGrid: !get().snapToGrid });
      },

      setGridSize: (size: number) => {
        set({ gridSize: size });
      },


      copySelection: () => {
        const { nodes, edges, activeCanvasId } = get();
        const selectedNodes = nodes.filter(n => n.selected && isPortalMatch(n, activeCanvasId));
        const selectedNodeIds = new Set(selectedNodes.map(n => n.id));
        const visibleNodeIds = new Set(nodes.filter(n => isPortalMatch(n, activeCanvasId)).map(n => n.id));
        const selectedEdges = edges.filter(
          e => (e.selected && visibleNodeIds.has(e.source) && visibleNodeIds.has(e.target)) ||
            (selectedNodeIds.has(e.source) && selectedNodeIds.has(e.target))
        );
        
        if (selectedNodes.length > 0 || selectedEdges.length > 0) {
          // Deep-clone data so later edits to originals don't mutate the clipboard
          const clonedNodes = selectedNodes.map(n => {
            let parentId = n.parentId;
            let position = { ...n.position };
            let extent = n.extent;
            if (parentId && !selectedNodeIds.has(parentId)) {
              position = getAbsolutePosition(n, nodes);
              parentId = undefined;
              extent = undefined;
            }
            return {
              ...n,
              parentId,
              position,
              extent,
              data: deepCloneNodeData(n.data),
            };
          });
          const clonedEdges = selectedEdges.map(e => ({ ...e }));
          set({ clipboard: { nodes: clonedNodes, edges: clonedEdges } });
        }
      },

      pasteSelection: () => {
        const { clipboard, nodes, edges } = get();
        if (!clipboard) return;
        const activeCanvasId = get().activeCanvasId;

        const newNodes: Node[] = [];
        const newEdges: Edge[] = [];
        const idMap = new Map<string, string>();

        // First pass: generate all new IDs
        clipboard.nodes.forEach(node => {
          idMap.set(node.id, uuidv4());
        });

        // Second pass: construct new nodes with resolved parentIds
        clipboard.nodes.forEach(node => {
          const newId = idMap.get(node.id)!;
          // Only preserve parentId if the parent is also in the clipboard (avoids dangling refs)
          const newParentId = node.parentId && idMap.has(node.parentId) ? idMap.get(node.parentId) : undefined;
          const clonedData = deepCloneNodeData(node.data);
          // Always re-home to the active canvas — an inherited portalId would be
          // invisible when pasting outside the portal the node came from.
          clonedData.portalId = activeCanvasId || undefined;
          newNodes.push({
            ...node,
            id: newId,
            parentId: newParentId,
            extent: newParentId ? 'parent' : undefined,
            selected: true,
            // Clone data so the pasted node doesn't share references with the clipboard
            data: clonedData,
            // When pasting both parent and child, keep child's relative position unchanged to prevent double-offset drift
            position: newParentId ? { ...node.position } : { x: node.position.x + 30, y: node.position.y + 30 }
          });
        });

        clipboard.edges.forEach(edge => {
          const newSource = idMap.get(edge.source);
          const newTarget = idMap.get(edge.target);
          
          // Only paste edge if both endpoints exist in the pasted selection
          if (newSource && newTarget) {
            newEdges.push({
              ...edge,
              id: uuidv4(),
              selected: true,
              source: newSource,
              target: newTarget
            });
          }
        });

        const currentNodes = nodes.map(n => ({ ...n, selected: false }));
        const currentEdges = edges.map(e => ({ ...e, selected: false }));

        set({
          nodes: [...currentNodes, ...newNodes],
          edges: [...currentEdges, ...newEdges],
        });
      },

      pasteImage: (imageUrl: string, position: { x: number; y: number }) => {
        if (get().isLocked) return;
        const newId = uuidv4();
        const newNode: Node = {
          id: newId,
          type: 'shape',
          position,
          width: 200,
          height: 200,
          selected: true,
          data: {
            label: '',
            imageUrl,
            shapeType: 'image',
            color: '#ffffff',
            borderColor: '#94a3b8',
            borderWidth: 2,
            align: 'center',
            portalId: get().activeCanvasId || undefined,
          } as ShapeNodeData,
        };
        const updatedNodes = get().nodes.map(n => ({ ...n, selected: false }));
        set({ nodes: [...updatedNodes, newNode] });
      },

      duplicateSelectedNodes: () => {
        const { nodes, edges, activeCanvasId } = get();
        const selectedNodes = nodes.filter(n => n.selected && isPortalMatch(n, activeCanvasId));
        if (selectedNodes.length === 0) return;

        const idMap = new Map<string, string>();
        const offset = 30;

        // First pass: generate all new IDs
        selectedNodes.forEach(n => {
          idMap.set(n.id, uuidv4());
        });

        // Second pass: construct new nodes with resolved parentIds
        const newNodes = selectedNodes.map(n => {
          const newId = idMap.get(n.id)!;
          // Only preserve parentId if the parent is also selected (avoids dangling refs)
          const newParentId = n.parentId && idMap.has(n.parentId) ? idMap.get(n.parentId) : undefined;
          
          let position = { ...n.position };
          let extent = newParentId ? ('parent' as const) : undefined;
          if (n.parentId && !newParentId) {
            position = getAbsolutePosition(n, nodes);
          }
          
          return {
            ...n,
            id: newId,
            parentId: newParentId,
            extent,
            // When duplicating both parent and child, keep child's relative position unchanged to prevent double-offset drift
            position: newParentId ? position : { x: position.x + offset, y: position.y + offset },
            selected: true,
            data: { ...deepCloneNodeData(n.data), portalId: activeCanvasId || undefined },
          };
        });

        const selectedIds = new Set(selectedNodes.map(n => n.id));
        const newEdges = edges
          .filter(e => selectedIds.has(e.source) && selectedIds.has(e.target))
          .map(e => ({
            ...e,
            id: uuidv4(),
            source: idMap.get(e.source)!,
            target: idMap.get(e.target)!,
            selected: true,
          }));

        set({
          nodes: [...nodes.map(n => ({ ...n, selected: false })), ...newNodes],
          edges: [...edges.map(e => ({ ...e, selected: false })), ...newEdges],
        });
      },

      nudgeSelectedNodes: (dx: number, dy: number) => {
        if (get().isLocked || !Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
        const { nodes, activeCanvasId } = get();
        const byId = new Map(nodes.map((n) => [n.id, n]));
        const movableSelectedIds = new Set(
          nodes
            .filter(
              (n) =>
                n.selected &&
                isPortalMatch(n, activeCanvasId) &&
                !(n.data as ShapeNodeData | undefined)?.locked
            )
            .map((n) => n.id)
        );
        if (movableSelectedIds.size === 0) return;

        // Skip children whose ancestor is also moving so grouped selections don't double-move.
        const hasSelectedMovingAncestor = (node: Node): boolean => {
          let current: Node | undefined = node;
          const visited = new Set<string>([node.id]);
          while (current?.parentId) {
            if (visited.has(current.parentId)) break;
            visited.add(current.parentId);
            if (movableSelectedIds.has(current.parentId)) return true;
            current = byId.get(current.parentId);
          }
          return false;
        };

        let moved = false;
        const nextNodes = nodes.map((n) => {
          if (!movableSelectedIds.has(n.id) || hasSelectedMovingAncestor(n)) return n;
          if (!Number.isFinite(n.position.x) || !Number.isFinite(n.position.y)) return n;
          moved = true;
          return {
            ...n,
            position: {
              x: n.position.x + dx,
              y: n.position.y + dy,
            },
          };
        });
        if (moved) {
          set({ nodes: nextNodes });
        }
      },

      matchSelectedSize: (dimension: 'width' | 'height' | 'both') => {
        if (get().isLocked) return;
        const { nodes, activeCanvasId } = get();
        const selectedActive = nodes.filter((n) => n.selected && isPortalMatch(n, activeCanvasId));
        if (selectedActive.length < 2) return;

        const reference = selectedActive[0];
        const refWidth = getNodeWidth(reference);
        const refHeight = getNodeHeight(reference);
        const updateW = dimension === 'width' || dimension === 'both';
        const updateH = dimension === 'height' || dimension === 'both';
        const targetIds = new Set(
          selectedActive
            .filter((n) => !(n.data as ShapeNodeData | undefined)?.locked)
            .map((n) => n.id)
        );
        if (targetIds.size === 0) return;

        let changed = false;
        const nextNodes = nodes.map((n) => {
          if (!targetIds.has(n.id)) return n;
          const nextW = updateW ? refWidth : n.width;
          const nextH = updateH ? refHeight : n.height;
          const styleChanged =
            !!n.style &&
            ((updateW && n.style.width !== refWidth) || (updateH && n.style.height !== refHeight));
          const measuredChanged =
            !!n.measured &&
            ((updateW && n.measured.width !== refWidth) || (updateH && n.measured.height !== refHeight));
          if (n.width === nextW && n.height === nextH && !styleChanged && !measuredChanged) {
            return n;
          }
          changed = true;
          return {
            ...n,
            width: nextW,
            height: nextH,
            ...(n.style
              ? {
                  style: {
                    ...n.style,
                    ...(updateW ? { width: refWidth } : {}),
                    ...(updateH ? { height: refHeight } : {}),
                  },
                }
              : {}),
            ...(n.measured
              ? {
                  measured: {
                    ...n.measured,
                    ...(updateW ? { width: refWidth } : {}),
                    ...(updateH ? { height: refHeight } : {}),
                  },
                }
              : {}),
          };
        });
        if (changed) {
          set({ nodes: nextNodes });
        }
      },

      alignSelectedNodes: (alignment) => {
        const { nodes, activeCanvasId } = get();
        const selectedNodes = nodes.filter(n => n.selected && isPortalMatch(n, activeCanvasId));
        if (selectedNodes.length < 2) return;
        if (selectedNodes.some(n => !Number.isFinite(n.position.x) || !Number.isFinite(n.position.y))) return;

        const getDims = (n: Node) => ({
          w: n.measured?.width ?? n.width ?? 150,
          h: n.measured?.height ?? n.height ?? 50
        });

        const absPositions = new Map<string, {x: number, y: number}>();
        for (const sn of selectedNodes) {
          const abs = getAbsolutePosition(sn, nodes);
          if (!Number.isFinite(abs.x) || !Number.isFinite(abs.y)) return;
          absPositions.set(sn.id, abs);
        }

        const minX = Math.min(...selectedNodes.map(sn => absPositions.get(sn.id)!.x));
        const maxRight = Math.max(...selectedNodes.map(sn => absPositions.get(sn.id)!.x + getDims(sn).w));
        const avgCenter = selectedNodes.reduce((sum, sn) => sum + absPositions.get(sn.id)!.x + getDims(sn).w / 2, 0) / selectedNodes.length;
        const minY = Math.min(...selectedNodes.map(sn => absPositions.get(sn.id)!.y));
        const maxBottom = Math.max(...selectedNodes.map(sn => absPositions.get(sn.id)!.y + getDims(sn).h));
        const avgMiddle = selectedNodes.reduce((sum, sn) => sum + absPositions.get(sn.id)!.y + getDims(sn).h / 2, 0) / selectedNodes.length;

        const newAbsPositions = new Map<string, { x: number; y: number }>();
        selectedNodes.forEach(n => {
          const absPos = absPositions.get(n.id)!;
          const newAbsPos = { ...absPos };
          const dims = getDims(n);
          if (alignment === 'left') newAbsPos.x = minX;
          else if (alignment === 'right') newAbsPos.x = maxRight - dims.w;
          else if (alignment === 'center') newAbsPos.x = avgCenter - dims.w / 2;
          else if (alignment === 'top') newAbsPos.y = minY;
          else if (alignment === 'bottom') newAbsPos.y = maxBottom - dims.h;
          else if (alignment === 'middle') newAbsPos.y = avgMiddle - dims.h / 2;
          newAbsPositions.set(n.id, newAbsPos);
        });

        const updatedNodes = nodes.map(n => {
          const newAbsPos = newAbsPositions.get(n.id);
          if (!newAbsPos) return n;
          return {
            ...n,
            position: toRelativePosition(n, newAbsPos, nodes, newAbsPositions),
          };
        });

        set({ nodes: updatedNodes });
      },

      groupNodes: () => {
        const { nodes, activeCanvasId } = get();
        // Allow grouping any selected nodes on the active canvas
        const selectedNodes = nodes.filter(n => n.selected && isPortalMatch(n, activeCanvasId));
        if (selectedNodes.length < 2) return;
        if (selectedNodes.some(n => !Number.isFinite(n.position.x) || !Number.isFinite(n.position.y))) return;

        const padding = 20;
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

        for (const n of selectedNodes) {
          const w = n.measured?.width ?? n.width ?? 150;
          const h = n.measured?.height ?? n.height ?? 50;
          if (!Number.isFinite(w) || !Number.isFinite(h)) return;
          const absPos = getAbsolutePosition(n, nodes);
          if (!Number.isFinite(absPos.x) || !Number.isFinite(absPos.y)) return;
          if (absPos.x < minX) minX = absPos.x;
          if (absPos.y < minY) minY = absPos.y;
          if (absPos.x + w > maxX) maxX = absPos.x + w;
          if (absPos.y + h > maxY) maxY = absPos.y + h;
        }
        if (!Number.isFinite(minX) || !Number.isFinite(minY) || !Number.isFinite(maxX) || !Number.isFinite(maxY)) return;

        const groupId = `group-${uuidv4()}`;
        let groupWidth = maxX - minX + padding * 2;
        let groupHeight = maxY - minY + padding * 2;
        // Clamp to reasonable bounds
        groupWidth = Math.min(Math.max(groupWidth, 50), 5000);
        groupHeight = Math.min(Math.max(groupHeight, 50), 5000);
        if (!Number.isFinite(groupWidth) || !Number.isFinite(groupHeight)) return;

        const portalId = (selectedNodes[0].data as ShapeNodeData)?.portalId || get().activeCanvasId || undefined;
        const groupNode: Node = {
          id: groupId,
          type: 'shape',
          position: { x: minX - padding, y: minY - padding },
          width: groupWidth,
          height: groupHeight,
          selected: true,
          style: { width: groupWidth, height: groupHeight, zIndex: -1 },
          data: {
            label: '',
            shapeType: 'rectangle',
            color: 'transparent',
            borderColor: '#94a3b8',
            borderWidth: 2,
            portalId,
          } as ShapeNodeData,
        };

        const updatedNodes = nodes.map(n => {
          if (selectedNodes.find(sn => sn.id === n.id)) {
            const absPos = getAbsolutePosition(n, nodes);
            return {
              ...n,
              selected: false,
              parentId: groupId,
              extent: 'parent' as const,
              position: {
                x: absPos.x - (minX - padding),
                y: absPos.y - (minY - padding)
              }
            };
          }
          return n;
        });

        set({ nodes: [groupNode, ...updatedNodes] });
      },

      ungroupNodes: (groupId: string) => {
        const { nodes, edges } = get();
        const groupNode = nodes.find(n => n.id === groupId);
        if (!groupNode) return;

        // For nested groups: re-parent direct children to the group's grandparent
        // (or detach to top-level if no grandparent). Children's positions are
        // converted from group-relative to the new parent's coordinate space by
        // adding the group's own relative position.
        const groupParentId = groupNode.parentId;

        const updatedNodes = nodes.filter(n => n.id !== groupId).map(n => {
          if (n.parentId === groupId) {
            return {
              ...n,
              parentId: groupParentId,
              extent: groupParentId ? ('parent' as const) : undefined,
              position: {
                x: n.position.x + groupNode.position.x,
                y: n.position.y + groupNode.position.y
              }
            };
          }
          return n;
        });

        const updatedEdges = edges.filter(e => e.source !== groupId && e.target !== groupId);

        set({ nodes: updatedNodes, edges: updatedEdges });
      },

      layoutDiagram: () => {
        const { nodes, edges, activeCanvasId } = get();
        if (nodes.length === 0) return;

        // Scope layout to top-level nodes on the active canvas (grouped children
        // stay fixed relative to their parent, and hidden portals are untouched).
        const isOnActiveCanvas = (n: Node) => {
          const pId = (n.data as ShapeNodeData | undefined)?.portalId;
          return activeCanvasId ? pId === activeCanvasId : !pId;
        };
        const activeTopNodes = nodes.filter((node) => !node.parentId && isOnActiveCanvas(node));
        if (activeTopNodes.length === 0) return;

        const activeTopIds = new Set(activeTopNodes.map((n) => n.id));
        const rawChildrenMap = new Map<string, string[]>();
        const hasIncoming = new Set<string>();
        edges.forEach((edge) => {
          if (edge.source === edge.target) return;
          if (!activeTopIds.has(edge.source) || !activeTopIds.has(edge.target)) return;
          const list = rawChildrenMap.get(edge.source) ?? [];
          if (!list.includes(edge.target)) {
            list.push(edge.target);
            rawChildrenMap.set(edge.source, list);
          }
          hasIncoming.add(edge.target);
        });

        // Build an acyclic spanning forest so diamonds, parallel edges, and
        // disconnected cyclic components are all laid out exactly once.
        const rootNodes: Node[] = activeTopNodes.filter((node) => !hasIncoming.has(node.id));
        const childrenMap = new Map<string, string[]>();
        const claimed = new Set<string>(rootNodes.map((n) => n.id));

        const buildSpanningTree = (nodeId: string) => {
          const children: string[] = [];
          for (const childId of rawChildrenMap.get(nodeId) || []) {
            if (!claimed.has(childId)) {
              claimed.add(childId);
              children.push(childId);
            }
          }
          if (children.length > 0) {
            childrenMap.set(nodeId, children);
            children.forEach(buildSpanningTree);
          }
        };

        rootNodes.forEach((r) => buildSpanningTree(r.id));
        for (const n of activeTopNodes) {
          if (!claimed.has(n.id)) {
            claimed.add(n.id);
            rootNodes.push(n);
            buildSpanningTree(n.id);
          }
        }

        // 3. Subtree height calculation
        const subtreeHeight = new Map<string, number>();
        const nodeHeightMap = new Map<string, number>();

        activeTopNodes.forEach(n => {
          const h = n.measured?.height ?? n.height ?? 80;
          nodeHeightMap.set(n.id, Number.isFinite(h) ? h : 80);
        });

        const getSubtreeHeight = (nodeId: string): number => {
          if (subtreeHeight.has(nodeId)) return subtreeHeight.get(nodeId)!;
          const children = childrenMap.get(nodeId) || [];
          const selfHeight = nodeHeightMap.get(nodeId) || 80;
          if (children.length === 0) {
            subtreeHeight.set(nodeId, selfHeight);
            return selfHeight;
          }
          const childrenHeight = children.reduce((sum, childId) => sum + getSubtreeHeight(childId), 0) + (children.length - 1) * 40;
          const totalHeight = Math.max(selfHeight, childrenHeight);
          subtreeHeight.set(nodeId, totalHeight);
          return totalHeight;
        };

        rootNodes.forEach(root => getSubtreeHeight(root.id));

        // 4. Position nodes recursively
        const updatedNodes = [...nodes];
        const nodeIndexById = new Map(updatedNodes.map((n, idx) => [n.id, idx]));

        const layoutNode = (nodeId: string, x: number, yCenter: number) => {
          const nodeIdx = nodeIndexById.get(nodeId);
          if (nodeIdx === undefined) return;

          const node = updatedNodes[nodeIdx];
          if (node.parentId) return;
          const w = node.measured?.width ?? node.width ?? 160;
          const h = node.measured?.height ?? node.height ?? 80;
          if (!Number.isFinite(w) || !Number.isFinite(h) || !Number.isFinite(x) || !Number.isFinite(yCenter)) return;

          updatedNodes[nodeIdx] = {
            ...node,
            position: { x, y: yCenter - h / 2 }
          };

          const children = childrenMap.get(nodeId) || [];
          if (children.length === 0) return;

          const totalSubtreeH = getSubtreeHeight(nodeId);
          let startY = yCenter - totalSubtreeH / 2;

          children.forEach((childId) => {
            const childH = getSubtreeHeight(childId);
            const childCenterY = startY + childH / 2;
            layoutNode(childId, x + w + 100, childCenterY);
            startY += childH + 40; // 40px spacing between siblings
          });
        };

        // Position all root nodes horizontally aligned, vertically stacked
        let rootY = 100;
        rootNodes.forEach((root) => {
          const rHeight = getSubtreeHeight(root.id);
          layoutNode(root.id, 100, rootY + rHeight / 2);
          rootY += rHeight + 120; // 120px spacing between independent trees
        });

        set({ nodes: updatedNodes });
      },

      loadTemplate: (templateName) => {
        const template = templates[templateName];
        if (!template) return;

        const idMap = new Map<string, string>();
        
        // 1. Generate new UUIDs for all nodes
        template.nodes.forEach(n => {
          idMap.set(n.id, uuidv4());
        });

        // 2. Create the Node objects
        const newNodes: Node[] = template.nodes.map(n => {
          const newId = idMap.get(n.id)!;
          const { width, height } = getDefaultNodeDimensions(n.shapeType);
          
          return {
            id: newId,
            type: 'shape',
            position: { x: n.x, y: n.y },
            width: n.width || width,
            height: n.height || height,
            data: {
              label: n.label,
              shapeType: n.shapeType,
              color: n.color || getDefaultFillColor(n.shapeType),
              borderColor: n.borderColor || (n.shapeType === 'sticky' ? '#eab308' : '#94a3b8'),
              borderWidth: n.borderWidth || 2,
              fontSize: n.fontSize || 14,
              align: 'center',
              bold: n.bold || false,
            } as ShapeNodeData
          };
        });

        // 3. Create the Edge objects
        const newEdges: Edge[] = template.edges
          .filter(e => idMap.has(e.source) && idMap.has(e.target))
          .map(e => {
          const newSource = idMap.get(e.source)!;
          const newTarget = idMap.get(e.target)!;
          const stroke = e.style?.stroke || '#94a3b8';
          const strokeWidth = e.style?.strokeWidth || 2;
          
          let markerEnd = undefined;
          let markerStart = undefined;
          
          if (e.markerType === 'directed' || !e.markerType) {
            markerEnd = { type: MarkerType.ArrowClosed, width: 20, height: 20, color: stroke };
          } else if (e.markerType === 'bidirectional') {
            markerEnd = { type: MarkerType.ArrowClosed, width: 20, height: 20, color: stroke };
            markerStart = { type: MarkerType.ArrowClosed, width: 20, height: 20, color: stroke };
          }

          return {
            id: `e-${newSource}-${newTarget}-${uuidv4()}`,
            source: newSource,
            target: newTarget,
            type: 'default',
            label: e.label,
            animated: e.animated || false,
            style: { stroke, strokeWidth },
            markerEnd,
            markerStart
          };
        });

        set({
          nodes: newNodes,
          edges: newEdges,
          activeCanvasId: null,
          activeFilterTag: null,
          isLocked: false,
          presentationMode: false,
          isAnimatingLayout: false,
          zoom: 1,
          fileHandle: null,
          fileName: null,
          canvasColor: null,
          boardNotes: '',
          gridType: 'dots',
          lastSavedSnapshot: null,
        });
        useDiagramStore.temporal.getState().clear();
      },

      setShowHelpModal: (show) => {
        set({ showHelpModal: show });
      },

      setReactFlowInstance: (instance) => {
        set({ reactFlowInstance: instance });
      },

      setGridType: (type) => {
        set({ gridType: type });
      },

      setPresentationMode: (active) => {
        if (active) {
          const { nodes, edges } = get();
          set({
            presentationMode: active,
            nodes: nodes.map(n => ({ ...n, selected: false })),
            edges: edges.map(e => ({ ...e, selected: false }))
          });
        } else {
          set({ presentationMode: active });
        }
      },

      setCanvasColor: (color) => {
        set({ canvasColor: color });
      },

      updateNodesData: (nodeIds, data) => {
        set({
          nodes: get().nodes.map((node) => {
            if (nodeIds.includes(node.id)) {
              const updatedData = { ...node.data, ...data };
              return {
                ...node,
                data: updatedData,
                draggable: updatedData.locked ? false : undefined,
              };
            }
            return node;
          }),
        });
      },

      projectId: null,
      projectName: null,

      setFileDetails: (handle, name) => {
        set({ fileHandle: handle, fileName: name });
      },

      setProjectDetails: (id, name) => {
        set({ projectId: id, projectName: name });
      },

      loadProject: (state) => {
        const rawNodes = Array.isArray(state.nodes) ? state.nodes : [];
        const rawEdges = Array.isArray(state.edges) ? state.edges : [];
        // Basic sanity: ensure nodes have finite positions if present, else reset to empty
        const nodes = rawNodes
          .filter(n => n && typeof n.id === 'string' && n.position && Number.isFinite(n.position.x) && Number.isFinite(n.position.y))
          .map(n => n.data && typeof n.data === 'object' && !Array.isArray(n.data) ? n : { ...n, data: {} });
        const edges = rawEdges.filter(e => e && typeof e.id === 'string' && typeof e.source === 'string' && typeof e.target === 'string');
        const data = getDiagramData({
          nodes,
          edges,
          theme: state.theme || 'light',
          snapToGrid: state.snapToGrid ?? true,
          gridSize: state.gridSize || 20,
          boardNotes: typeof state.boardNotes === 'string' ? state.boardNotes : '',
          gridType: state.gridType || 'dots',
          canvasColor: typeof state.canvasColor === 'string' || state.canvasColor === null ? state.canvasColor : null,
        });
        set({
          ...data,
          // Reset transient state to avoid getting trapped in presentation mode,
          // locked canvas, or a now-deleted portal after loading a project.
          activeCanvasId: null,
          activeFilterTag: null,
          isLocked: false,
          presentationMode: false,
          isAnimatingLayout: false,
          zoom: 1,
          fileHandle: null,
          fileName: null,
          lastSavedSnapshot: JSON.stringify(data),
        });
        useDiagramStore.temporal.getState().clear();
      },

      setBoardNotes: (notes) => {
        set({ boardNotes: notes });
      },

      distributeSelectedNodes: (direction) => {
        const { nodes, activeCanvasId } = get();
        const selectedNodes = nodes.filter(n => n.selected && isPortalMatch(n, activeCanvasId));
        if (selectedNodes.length < 3) return;
        if (selectedNodes.some(n => !Number.isFinite(n.position.x) || !Number.isFinite(n.position.y))) return;

        const getDims = (n: Node) => ({
          w: n.measured?.width ?? n.width ?? 150,
          h: n.measured?.height ?? n.height ?? 50,
        });

        const absPositions = new Map<string, {x: number, y: number}>();
        for (const sn of selectedNodes) {
          const abs = getAbsolutePosition(sn, nodes);
          if (!Number.isFinite(abs.x) || !Number.isFinite(abs.y)) return;
          absPositions.set(sn.id, abs);
        }

        const newAbsPositions = new Map<string, { x: number; y: number }>();

        if (direction === 'horizontal') {
          const sorted = [...selectedNodes].sort((a, b) => absPositions.get(a.id)!.x - absPositions.get(b.id)!.x);
          const first = sorted[0];
          const last = sorted[sorted.length - 1];
          const firstAbs = absPositions.get(first.id)!.x;
          const lastAbs = absPositions.get(last.id)!.x;

          // Gap based on right-edge of first -> left-edge of last, minus total node widths
          const totalWidths = sorted.reduce((sum, n) => sum + getDims(n).w, 0);
          const rawAvailable = (lastAbs + getDims(last).w) - firstAbs - totalWidths;
          const availableSpace = Math.max(0, rawAvailable);
          const gapSize = sorted.length > 1 ? availableSpace / (sorted.length - 1) : 0;

          let xPos = firstAbs;
          sorted.forEach((sn) => {
            newAbsPositions.set(sn.id, { x: xPos, y: absPositions.get(sn.id)!.y });
            xPos += getDims(sn).w + gapSize;
          });
        } else {
          const sorted = [...selectedNodes].sort((a, b) => absPositions.get(a.id)!.y - absPositions.get(b.id)!.y);
          const first = sorted[0];
          const last = sorted[sorted.length - 1];
          const firstAbs = absPositions.get(first.id)!.y;
          const lastAbs = absPositions.get(last.id)!.y;

          const totalHeights = sorted.reduce((sum, n) => sum + getDims(n).h, 0);
          const rawAvailable = (lastAbs + getDims(last).h) - firstAbs - totalHeights;
          const availableSpace = Math.max(0, rawAvailable);
          const gapSize = sorted.length > 1 ? availableSpace / (sorted.length - 1) : 0;

          let yPos = firstAbs;
          sorted.forEach((sn) => {
            newAbsPositions.set(sn.id, { x: absPositions.get(sn.id)!.x, y: yPos });
            yPos += getDims(sn).h + gapSize;
          });
        }

        const updatedNodes = nodes.map(n => {
          const newAbsPos = newAbsPositions.get(n.id);
          if (!newAbsPos) return n;
          return {
            ...n,
            position: toRelativePosition(n, newAbsPos, nodes, newAbsPositions),
          };
        });
        set({ nodes: updatedNodes });
      },

      arrangeSelectedNodesAsTree: () => {
        const { nodes, edges, activeCanvasId } = get();
        const selectedNodes = nodes.filter(n => n.selected && isPortalMatch(n, activeCanvasId));
        if (selectedNodes.length === 0) return;

        const selectedIds = new Set(selectedNodes.map(n => n.id));
        const selectedEdges = edges.filter(
          e => e.source !== e.target && selectedIds.has(e.source) && selectedIds.has(e.target)
        );

        const hasIncoming = new Set<string>();
        const rawChildrenMap = new Map<string, string[]>();
        selectedEdges.forEach(e => {
          hasIncoming.add(e.target);
          const list = rawChildrenMap.get(e.source) ?? [];
          if (!list.includes(e.target)) {
            list.push(e.target);
            rawChildrenMap.set(e.source, list);
          }
        });

        // Build an acyclic spanning forest so cycles, diamonds, and disconnected
        // cyclic components cannot corrupt ancestor positions or get skipped.
        const roots = selectedNodes.filter(n => !hasIncoming.has(n.id));
        const childrenMap = new Map<string, string[]>();
        const claimed = new Set<string>(roots.map(r => r.id));

        const buildSpanningTree = (nodeId: string) => {
          const children: string[] = [];
          for (const childId of rawChildrenMap.get(nodeId) || []) {
            if (!claimed.has(childId)) {
              claimed.add(childId);
              children.push(childId);
            }
          }
          if (children.length > 0) {
            childrenMap.set(nodeId, children);
            children.forEach(buildSpanningTree);
          }
        };

        roots.forEach(r => buildSpanningTree(r.id));
        for (const n of selectedNodes) {
          if (!claimed.has(n.id)) {
            claimed.add(n.id);
            roots.push(n);
            buildSpanningTree(n.id);
          }
        }

        const rootAbs = getAbsolutePosition(roots[0], nodes);
        if (!Number.isFinite(rootAbs.x) || !Number.isFinite(rootAbs.y)) return;
        const startX = rootAbs.x;
        const startY = rootAbs.y;
        const updatedPositions = new Map<string, { x: number; y: number }>();

        const offsetSubtree = (nodeId: string, dx: number) => {
          const children = childrenMap.get(nodeId) || [];
          children.forEach(c => {
            const pos = updatedPositions.get(c);
            if (pos) {
              updatedPositions.set(c, { x: pos.x + dx, y: pos.y });
              offsetSubtree(c, dx);
            }
          });
        };

        const layoutSubtree = (nodeId: string, x: number, y: number): number => {
          updatedPositions.set(nodeId, { x, y });
          const children = childrenMap.get(nodeId) || [];
          if (children.length === 0) return 180;

          let totalWidth = 0;
          const childWidths = children.map(c => {
            const w = layoutSubtree(c, 0, y + 150);
            totalWidth += w;
            return w;
          });

          let curX = x - totalWidth / 2;
          children.forEach((c, idx) => {
            const childW = childWidths[idx] || 180;
            const targetX = curX + childW / 2;
            const pos = updatedPositions.get(c);
            if (pos) {
              const dx = targetX - pos.x;
              updatedPositions.set(c, { x: targetX, y: pos.y });
              offsetSubtree(c, dx);
            }
            curX += childW;
          });

          return totalWidth;
        };

        const getTreeWidth = (nodeId: string): number => {
          const children = childrenMap.get(nodeId) || [];
          if (children.length === 0) return 180;
          return children.reduce((sum, c) => sum + getTreeWidth(c), 0);
        };
        const rootWidths = roots.map((r) => getTreeWidth(r.id));
        let currentRootX = startX;
        roots.forEach((r, idx) => {
          const subtreeW = layoutSubtree(r.id, currentRootX, startY);
          const nextW = rootWidths[idx + 1] ?? 0;
          // Preserve 400px minimum pitch and clear adjacent wide subtrees
          currentRootX += Math.max(400, subtreeW / 2 + nextW / 2 + 100);
        });

        const updatedNodes = nodes.map(n => {
          const absPos = updatedPositions.get(n.id);
          if (!absPos) return n;
          return {
            ...n,
            position: toRelativePosition(n, absPos, nodes, updatedPositions),
          };
        });

        set({ nodes: updatedNodes });
      },
      setActiveFilterTag: (tag) => {
        set({ activeFilterTag: tag });
      },

      selectNode: (nodeId) => {
        runWithoutHistory(() => {
          set({
            nodes: get().nodes.map(n => ({ ...n, selected: nodeId ? n.id === nodeId : false })),
          });
        });
      },

      addRecentColor: (color: string) => {
        const trimmed = typeof color === 'string' ? color.trim() : '';
        if (!/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(trimmed)) return;
        const lower = trimmed.toLowerCase();
        runWithoutHistory(() => {
          const existing = Array.isArray(get().recentColors) ? get().recentColors : [];
          const next = [trimmed, ...existing.filter((c) => typeof c === 'string' && c.toLowerCase() !== lower)].slice(0, 6);
          set({ recentColors: next });
        });
      },

      copyNodeStyle: (nodeId: string) => {
        const target = get().nodes.find((n) => n.id === nodeId);
        if (!target) return false;
        const captured = extractNodeStyle(target.data);
        runWithoutHistory(() => {
          set({ copiedStyle: captured });
        });
        return true;
      },

      pasteNodeStyle: (nodeIds: string[]) => {
        if (get().isLocked || !nodeIds || nodeIds.length === 0) return 0;
        const { copiedStyle, nodes } = get();
        if (!copiedStyle) return 0;
        const safeStylePatch = extractNodeStyle(copiedStyle);
        if (Object.keys(safeStylePatch).length === 0) return 0;

        const targetIds = new Set(nodeIds);
        let updatedCount = 0;
        const nextNodes = nodes.map((node) => {
          if (!targetIds.has(node.id)) return node;
          const nodeData = node.data as ShapeNodeData | undefined;
          if (nodeData?.locked) return node;
          updatedCount++;
          return {
            ...node,
            data: {
              ...nodeData,
              ...safeStylePatch,
            },
          };
        });
        if (updatedCount > 0) {
          set({ nodes: nextNodes });
        }
        return updatedCount;
      },
    }),
    {
      partialize: (state) => ({ nodes: state.nodes, edges: state.edges }),
      equality: (before, after) => before.nodes === after.nodes && before.edges === after.edges,
      limit: 100,
      wrapTemporal: (initialize) => (...args) => {
        const history = initialize(...args);
        return {
          ...history,
          clear: () => {
            cancelPendingHistory();
            history.clear();
          },
          undo: (steps) => {
            flushPendingHistory();
            history.undo(steps);
          },
          redo: (steps) => {
            flushPendingHistory();
            history.redo(steps);
          },
        };
      },
      handleSet: (handleSet) => {
        return (state) => {
          // An undo step should restore the state from before the entire burst.
          pendingHistory ??= () => handleSet(state);
          clearTimeout(historyTimer);
          historyTimer = setTimeout(flushPendingHistory, 250);
        };
      }
    }
  ),
  {
    name: 'nodecraft-storage',
    partialize: (state) => {
      // Exclude ALL transient UI/session state — only persist document + settings.
      // If you forget to exclude something here, the app can reload trapped in
      // presentation mode, locked canvas, or a now-deleted portal.
      const {
        fileHandle: _fileHandle,
        fileName: _fileName,
        projectId: _projectId,
        projectName: _projectName,
        clipboard: _clipboard,
        reactFlowInstance: _reactFlowInstance,
        showHelpModal: _showHelpModal,
        isAnimatingLayout: _isAnimatingLayout,
        zoom: _zoom,
        activeCanvasId: _activeCanvasId,
        isLocked: _isLocked,
        presentationMode: _presentationMode,
        activeFilterTag: _activeFilterTag,
        lastSavedSnapshot: _lastSavedSnapshot,
        copiedStyle: _copiedStyle,
        ...rest
      } = state;
      return rest;
    }
  }
)
);
