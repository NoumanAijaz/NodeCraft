import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { useReactFlow } from '@xyflow/react';
import type { Node } from '@xyflow/react';
import { useDiagramStore, getAbsolutePosition } from '../../store/useDiagramStore';
import { useToast } from '../../context/ToastContext';
import { exportToSVG, downloadSVG, buildSvgExportOptions, filterDiagramForCanvas, copySvgToClipboard, type SvgBackgroundMode } from '../../utils/svgExport';
import { exportNodesToPng, downloadDataUrl, copyPngToClipboard } from '../../utils/pngExport';
import { exportToMermaid } from '../../utils/mermaid';
import { Search, CornerDownLeft } from 'lucide-react';

const EMPTY_NODES: Node[] = [];

interface Command {
  id: string;
  group: 'Actions' | 'Nodes' | 'Templates';
  title: string;
  subtitle?: string;
  icon: string;
  keywords?: string;
  run: () => void;
}

/** Subsequence fuzzy match. Returns score (higher = better) or null. */
function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  let qi = 0;
  let score = 0;
  let streak = 0;
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      streak++;
      score += 2 + streak + (ti === 0 ? 3 : 0);
      qi++;
    } else {
      streak = 0;
    }
  }
  return qi === q.length ? score : null;
}

export function CommandPalette() {
  const { showToast } = useToast();

  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { screenToFlowPosition, fitView, zoomTo } = useReactFlow();
  // Only subscribe to nodes while open — avoids re-renders during node drags when closed,
  // while keeping labels, positions, and node IDs fresh whenever the palette is open.
  const openNodes = useDiagramStore((s) => (isOpen ? s.nodes : EMPTY_NODES));

  const open = useCallback(() => {
    if (useDiagramStore.getState().presentationMode) return;
    setQuery('');
    setActiveIndex(0);
    setIsOpen(true);
  }, []);

  // Global Ctrl+K / Cmd+K listener
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        if (isOpen) setIsOpen(false);
        else open();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, open]);

  useEffect(() => {
    if (isOpen) requestAnimationFrame(() => inputRef.current?.focus());
  }, [isOpen]);

  const centerPosition = useCallback(() => {
    try {
      return screenToFlowPosition({ x: window.innerWidth / 2, y: window.innerHeight / 2 });
    } catch {
      return { x: 300, y: 300 };
    }
  }, [screenToFlowPosition]);

  const closePalette = useCallback(() => {
    setIsOpen(false);
    inputRef.current?.blur();
  }, []);

  // ---------- action implementations ----------
  const addShape = useCallback((shapeType: any, dataOverrides?: Record<string, unknown>) => {
    const store = useDiagramStore.getState();
    if (store.isLocked) {
      showToast('Canvas is locked', 'warning');
      return;
    }
    const pos = centerPosition();
    store.addNode(shapeType, { x: pos.x - 80, y: pos.y - 40 }, dataOverrides as never);
    showToast(`${shapeType} added`, 'success');
  }, [centerPosition, showToast]);

  const jumpToNode = useCallback((nodeId: string) => {
    const store = useDiagramStore.getState();
    const rfInst = store.reactFlowInstance;
    if (!rfInst) return;
    const allNodes = store.nodes;
    const node = allNodes.find((n) => n.id === nodeId);
    if (!node) return;
    const targetPortalId = (node.data as any)?.portalId || null;
    const switchingPortal = store.activeCanvasId !== targetPortalId;
    const abs = getAbsolutePosition(node, allNodes);
    rfInst.setCenter(
      abs.x + (node.measured?.width || node.width || 150) / 2,
      abs.y + (node.measured?.height || node.height || 80) / 2,
      { zoom: 1.4, duration: 600 }
    );
    if (switchingPortal) {
      const temporal = useDiagramStore.temporal.getState();
      const wasTracking = temporal.isTracking;
      if (wasTracking) temporal.pause();
      try {
        useDiagramStore.setState({
          activeCanvasId: targetPortalId,
          nodes: allNodes.map((n) => ({ ...n, selected: n.id === node.id })),
          edges: store.edges.map((e) => (e.selected ? { ...e, selected: false } : e)),
        });
      } finally {
        if (wasTracking) temporal.resume();
      }
    } else {
      store.selectNode(node.id);
    }
  }, []);

  const exportSvgAction = useCallback((svgBackground: SvgBackgroundMode = 'transparent') => {
    const { nodes, edges, activeCanvasId } = useDiagramStore.getState();
    const scoped = filterDiagramForCanvas(nodes, edges, activeCanvasId);
    if (scoped.nodes.length === 0) return showToast('Nothing to export', 'warning');
    downloadSVG(exportToSVG(scoped.nodes, scoped.edges, buildSvgExportOptions(svgBackground)), 'nodecraft-diagram.svg');
    showToast(svgBackground === 'white' ? 'Exported SVG (white background)' : 'Exported SVG (transparent)', 'success');
  }, [showToast]);

  const exportPngAction = useCallback(async () => {
    const { nodes, edges, activeCanvasId, theme, canvasColor } = useDiagramStore.getState();
    const scoped = filterDiagramForCanvas(nodes, edges, activeCanvasId);
    if (scoped.nodes.length === 0) return showToast('Nothing to export', 'warning');
    const bg = canvasColor || (theme === 'dark' ? '#0f172a' : '#f8fafc');
    const result = await exportNodesToPng(scoped.nodes, { backgroundColor: bg });
    if (result.ok) {
      downloadDataUrl(result.dataUrl, 'nodecraft-diagram.png');
      showToast(result.pixelRatio < 1 ? 'Exported PNG (downscaled)' : 'Exported PNG', 'success');
    } else {
      showToast('PNG export failed', 'error');
    }
  }, [showToast]);

  const copySvgAction = useCallback(async () => {
    const { nodes, edges, activeCanvasId } = useDiagramStore.getState();
    const scoped = filterDiagramForCanvas(nodes, edges, activeCanvasId);
    if (scoped.nodes.length === 0) return showToast('Nothing to copy', 'warning');
    try {
      const svg = exportToSVG(scoped.nodes, scoped.edges, buildSvgExportOptions('transparent'));
      await copySvgToClipboard(svg);
      showToast('Copied SVG to clipboard', 'success');
    } catch {
      showToast('Failed to copy SVG to clipboard', 'error');
    }
  }, [showToast]);

  const copyPngAction = useCallback(async () => {
    const { nodes, edges, activeCanvasId, theme, canvasColor } = useDiagramStore.getState();
    const scoped = filterDiagramForCanvas(nodes, edges, activeCanvasId);
    if (scoped.nodes.length === 0) return showToast('Nothing to copy', 'warning');
    const bg = canvasColor || (theme === 'dark' ? '#0f172a' : '#f8fafc');
    const result = await exportNodesToPng(scoped.nodes, { backgroundColor: bg });
    if (!result.ok) {
      showToast('PNG export failed', 'error');
      return;
    }
    try {
      await copyPngToClipboard(result.dataUrl);
      showToast('Copied PNG to clipboard', 'success');
    } catch {
      showToast('Failed to copy PNG to clipboard', 'error');
    }
  }, [showToast]);

  const copyMermaidAction = useCallback(async () => {
    const { nodes, edges, activeCanvasId } = useDiagramStore.getState();
    const scoped = filterDiagramForCanvas(nodes, edges, activeCanvasId);
    if (scoped.nodes.length === 0) return showToast('Nothing to copy', 'warning');
    try {
      const mermaidText = exportToMermaid(nodes, edges, activeCanvasId);
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(mermaidText);
      showToast('Copied Mermaid syntax to clipboard', 'success');
    } catch {
      showToast('Failed to copy Mermaid syntax', 'error');
    }
  }, [showToast]);

  const exportJsonAction = useCallback(() => {
    const state = useDiagramStore.getState();
    const blob = new Blob([JSON.stringify({
      version: '1.0.0', nodes: state.nodes, edges: state.edges, theme: state.theme,
      snapToGrid: state.snapToGrid, gridSize: state.gridSize, boardNotes: state.boardNotes,
      gridType: state.gridType, canvasColor: state.canvasColor,
    }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${state.projectName || state.fileName || 'nodecraft-project'}.json`.replace(/[^a-zA-Z0-9._-]/g, '_');
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Exported JSON backup', 'success');
  }, [showToast]);

  const loadTemplateAction = useCallback((name: 'mindmap' | 'flowchart' | 'database') => {
    const { nodes, isLocked } = useDiagramStore.getState();
    if (isLocked) return showToast('Canvas is locked', 'warning');
    if (nodes.length > 0 && !window.confirm(`Replace current canvas with the ${name} template?`)) return;
    useDiagramStore.getState().loadTemplate(name);
    setTimeout(() => fitView({ duration: 400, padding: 0.15 }), 60);
    showToast(`${name} template loaded`, 'success');
  }, [fitView, showToast]);

  // ---------- command registry ----------
  const getActiveSelectedNodes = useCallback((state: ReturnType<typeof useDiagramStore.getState>) => (
    state.nodes.filter((n) => {
      if (!n.selected) return false;
      const pid = (n.data as { portalId?: string } | undefined)?.portalId;
      return state.activeCanvasId ? pid === state.activeCanvasId : !pid;
    })
  ), []);

  const staticCommands = useMemo<Command[]>(() => {
    const actions: Command[] = [
      { id: 'act-rect', group: 'Actions', title: 'Add Rectangle', icon: '▭', run: () => addShape('rectangle') },
      { id: 'act-circle', group: 'Actions', title: 'Add Circle', icon: '◯', run: () => addShape('circle') },
      { id: 'act-diamond', group: 'Actions', title: 'Add Diamond', icon: '◇', run: () => addShape('diamond') },
      { id: 'act-sticky', group: 'Actions', title: 'Add Sticky Note', icon: '🗒', keywords: 'note postit memo', run: () => addShape('sticky', { label: 'Double click to edit', color: '#fef08a', borderColor: '#eab308' }) },
      { id: 'act-text', group: 'Actions', title: 'Add Text Block', icon: 'T', run: () => addShape('text', { label: 'Double click to edit' }) },
      { id: 'act-cylinder', group: 'Actions', title: 'Add Database Cylinder', icon: '🛢', keywords: 'db storage table', run: () => addShape('cylinder') },
      { id: 'act-card', group: 'Actions', title: 'Add Task Card', icon: '📋', keywords: 'jira todo ticket task', run: () => addShape('card') },
      { id: 'act-frame', group: 'Actions', title: 'Add Frame', icon: '🖼', keywords: 'section container area', run: () => addShape('frame') },
      { id: 'act-portal', group: 'Actions', title: 'Add Portal', icon: '🌀', keywords: 'subcanvas link', run: () => addShape('portal') },
      { id: 'act-fit', group: 'Actions', title: 'Fit View', icon: '⤢', keywords: 'zoom all overview shift+1', run: () => { fitView({ duration: 400, padding: 0.2 }); } },
      {
        id: 'act-zoom-selection',
        group: 'Actions',
        title: 'Zoom to Selection',
        icon: '🔍',
        keywords: 'fit selected focus shift+2',
        run: () => {
          const state = useDiagramStore.getState();
          const selected = getActiveSelectedNodes(state);
          if (selected.length === 0) {
            showToast('Select at least one node first', 'warning');
            return;
          }
          fitView({ nodes: selected, duration: 350, padding: 0.25 });
        },
      },
      {
        id: 'act-zoom-100',
        group: 'Actions',
        title: 'Zoom to 100%',
        icon: '1:1',
        keywords: 'reset zoom actual size 100 ctrl+0',
        run: () => { zoomTo(1, { duration: 300 }); },
      },
      {
        id: 'act-copy-style',
        group: 'Actions',
        title: 'Copy Style',
        icon: '🖌',
        keywords: 'format painter copy appearance alt+shift+c',
        run: () => {
          const state = useDiagramStore.getState();
          const selected = getActiveSelectedNodes(state);
          if (selected.length === 0) {
            showToast('Select a node to copy style from', 'warning');
            return;
          }
          if (state.copyNodeStyle(selected[0].id)) {
            showToast('Style copied', 'success');
          } else {
            showToast('Nothing to copy from selection', 'warning');
          }
        },
      },
      {
        id: 'act-paste-style',
        group: 'Actions',
        title: 'Paste Style',
        icon: '🎨',
        keywords: 'format painter apply appearance alt+shift+v',
        run: () => {
          const state = useDiagramStore.getState();
          if (state.isLocked) {
            showToast('Canvas is locked', 'warning');
            return;
          }
          if (!state.copiedStyle) {
            showToast('No copied style yet — copy a node style first', 'warning');
            return;
          }
          const selectedIds = getActiveSelectedNodes(state).map((n) => n.id);
          if (selectedIds.length === 0) {
            showToast('Select node(s) to paste style to', 'warning');
            return;
          }
          const updated = state.pasteNodeStyle(selectedIds);
          showToast(
            updated > 0 ? `Pasted style to ${updated} node${updated === 1 ? '' : 's'}` : 'Selected nodes are locked',
            updated > 0 ? 'success' : 'warning'
          );
        },
      },
      {
        id: 'act-reverse-edges',
        group: 'Actions',
        title: 'Reverse Selected Edges',
        icon: '⇄',
        keywords: 'swap flip direction connector arrow',
        run: () => {
          const state = useDiagramStore.getState();
          if (state.isLocked) {
            showToast('Canvas is locked', 'warning');
            return;
          }
          const visibleIds = new Set(
            state.nodes
              .filter((n) => {
                const pid = (n.data as { portalId?: string } | undefined)?.portalId;
                return state.activeCanvasId ? pid === state.activeCanvasId : !pid;
              })
              .map((n) => n.id)
          );
          const selectedEdgeIds = state.edges
            .filter((e) => e.selected && visibleIds.has(e.source) && visibleIds.has(e.target))
            .map((e) => e.id);
          if (selectedEdgeIds.length === 0) {
            showToast('Select at least one edge to reverse', 'warning');
            return;
          }
          state.reverseEdges(selectedEdgeIds);
          showToast(`Reversed ${selectedEdgeIds.length} edge${selectedEdgeIds.length === 1 ? '' : 's'}`, 'success');
        },
      },
      { id: 'act-theme', group: 'Actions', title: 'Toggle Dark/Light Theme', icon: '🌓', keywords: 'dark light mode appearance', run: () => useDiagramStore.getState().toggleTheme() },
      { id: 'act-snap', group: 'Actions', title: 'Toggle Snap to Grid', icon: '#', keywords: 'grid magnetic align', run: () => useDiagramStore.getState().toggleSnapToGrid() },
      { id: 'act-lock', group: 'Actions', title: 'Toggle Canvas Lock', icon: '🔒', keywords: 'readonly freeze protect', run: () => { const s = useDiagramStore.getState(); s.setIsLocked(!s.isLocked); showToast(s.isLocked ? 'Canvas unlocked' : 'Canvas locked'); } },
      { id: 'act-present', group: 'Actions', title: 'Enter Presentation Mode', icon: '🎬', keywords: 'slides present show', run: () => { useDiagramStore.getState().setPresentationMode(true); showToast('Presenting — press P to exit', 'info'); } },
      { id: 'act-help', group: 'Actions', title: 'Keyboard Shortcuts', icon: '?', keywords: 'help keys documentation', run: () => useDiagramStore.getState().setShowHelpModal(true) },
      {
        id: 'act-undo',
        group: 'Actions',
        title: 'Undo',
        icon: '↩',
        keywords: 'revert step back',
        run: () => {
          if (useDiagramStore.getState().isLocked) { showToast('Canvas is locked', 'warning'); return; }
          useDiagramStore.temporal.getState().undo();
        },
      },
      {
        id: 'act-redo',
        group: 'Actions',
        title: 'Redo',
        icon: '↪',
        keywords: 'repeat step forward',
        run: () => {
          if (useDiagramStore.getState().isLocked) { showToast('Canvas is locked', 'warning'); return; }
          useDiagramStore.temporal.getState().redo();
        },
      },
      { id: 'act-save', group: 'Actions', title: 'Save to Cloud', icon: '☁', keywords: 'sync persist upload save', run: () => window.dispatchEvent(new Event('nodecraft-save-cloud')) },
      { id: 'act-mermaid', group: 'Actions', title: 'Import from Mermaid…', icon: '🧩', keywords: 'mermaid flowchart paste convert import diagram', run: () => window.dispatchEvent(new Event('nodecraft-open-mermaid')) },
      { id: 'act-versions', group: 'Actions', title: 'Version History…', icon: '🕓', keywords: 'snapshot restore backup revisions history versions', run: () => window.dispatchEvent(new Event('nodecraft-open-versions')) },
      { id: 'act-timelapse', group: 'Actions', title: 'Toggle Timelapse History', icon: '⏱', keywords: 'history playback scrubber player timeline', run: () => window.dispatchEvent(new Event('nodecraft-toggle-timelapse')) },
      { id: 'act-exp-png', group: 'Actions', title: 'Export PNG', icon: '🖼', keywords: 'image raster download', run: () => { void exportPngAction(); } },
      { id: 'act-exp-svg', group: 'Actions', title: 'Export SVG (Transparent)', icon: '</>', keywords: 'vector download transparent', run: () => exportSvgAction('transparent') },
      { id: 'act-exp-svg-white', group: 'Actions', title: 'Export SVG (White Background)', icon: '</>', keywords: 'vector download white background', run: () => exportSvgAction('white') },
      { id: 'act-copy-svg', group: 'Actions', title: 'Copy as SVG', icon: '📋', keywords: 'clipboard vector copy svg', run: () => { void copySvgAction(); } },
      { id: 'act-copy-png', group: 'Actions', title: 'Copy as PNG', icon: '📋', keywords: 'clipboard image raster copy png', run: () => { void copyPngAction(); } },
      { id: 'act-copy-mermaid', group: 'Actions', title: 'Copy as Mermaid', icon: '🧬', keywords: 'clipboard flowchart markdown syntax copy mermaid', run: () => { void copyMermaidAction(); } },
      { id: 'act-exp-json', group: 'Actions', title: 'Export JSON Backup', icon: '{ }', keywords: 'backup download save', run: exportJsonAction },
      { id: 'act-dashboard', group: 'Actions', title: 'Back to Dashboard', icon: '🏠', keywords: 'home documents exit leave close project', run: () => window.dispatchEvent(new Event('nodecraft-go-dashboard')) },
      {
        id: 'act-clear',
        group: 'Actions',
        title: 'Clear Canvas…',
        icon: '🗑',
        keywords: 'delete everything reset empty wipe',
        run: () => {
          const store = useDiagramStore.getState();
          if (store.isLocked) { showToast('Canvas is locked', 'warning'); return; }
          if (!window.confirm('Clear the entire canvas? This cannot be undone.')) return;
          store.clearCanvas();
          store.setFileDetails(null, null);
          showToast('Canvas cleared', 'success');
        },
      },
    ];

    const templates: Command[] = [
      { id: 'tpl-mindmap', group: 'Templates', title: 'Mind Map Template', icon: '🧠', keywords: 'brainstorm branches', run: () => loadTemplateAction('mindmap') },
      { id: 'tpl-flowchart', group: 'Templates', title: 'Flowchart Template', icon: '⚡', keywords: 'process decision steps', run: () => loadTemplateAction('flowchart') },
      { id: 'tpl-database', group: 'Templates', title: 'Database Schema Template', icon: '🗄', keywords: 'er entities sql tables', run: () => loadTemplateAction('database') },
    ];

    return [...actions, ...templates];
  }, [
    addShape,
    getActiveSelectedNodes,
    exportSvgAction,
    exportPngAction,
    copySvgAction,
    copyPngAction,
    copyMermaidAction,
    exportJsonAction,
    loadTemplateAction,
    fitView,
    zoomTo,
    showToast,
  ]);

  const toNodeCommand = useCallback((n: Node): Command => {
    const data = (n.data || {}) as { label?: unknown; shapeType?: unknown; tags?: unknown[]; assignee?: unknown };
    const fullLabel = typeof data.label === 'string' ? data.label : '';
    const extraKeywords = [
      'jump goto find locate',
      fullLabel.length > 60 ? fullLabel : '',
      ...(Array.isArray(data.tags) ? data.tags.filter((t): t is string => typeof t === 'string') : []),
      typeof data.assignee === 'string' ? data.assignee : '',
    ]
      .filter(Boolean)
      .join(' ');
    return {
      id: `node-${n.id}`,
      group: 'Nodes',
      title: `Go to: ${fullLabel.slice(0, 60) || 'Untitled shape'}`,
      subtitle: typeof data.shapeType === 'string' ? data.shapeType : undefined,
      icon: '📍',
      keywords: extraKeywords,
      run: () => jumpToNode(n.id),
    };
  }, [jumpToNode]);

  const filtered = useMemo(() => {
    const shapeNodes = openNodes.filter((n) => n.type === 'shape');
    if (!query.trim()) {
      const remaining = Math.max(0, 50 - staticCommands.length);
      return [...staticCommands, ...shapeNodes.slice(0, remaining).map(toNodeCommand)].slice(0, 50);
    }

    const scoreCommand = (cmd: Command): number | null => {
      let s = fuzzyScore(query, cmd.title);
      if (s === null && cmd.keywords) s = fuzzyScore(query, `${cmd.title} ${cmd.keywords}`);
      if (s === null && cmd.subtitle) s = fuzzyScore(query, cmd.subtitle);
      return s;
    };

    const scoredStatic: Array<{ cmd: Command; s: number }> = [];
    for (const cmd of staticCommands) {
      const s = scoreCommand(cmd);
      if (s !== null) scoredStatic.push({ cmd, s });
    }

    const scoredNodes: Array<{ cmd: Command; s: number }> = [];
    for (const node of shapeNodes) {
      const cmd = toNodeCommand(node);
      const s = scoreCommand(cmd);
      if (s !== null) scoredNodes.push({ cmd, s });
    }

    return [...scoredStatic, ...scoredNodes]
      .sort((a, b) => b.s - a.s)
      .slice(0, 50)
      .map((x) => x.cmd);
  }, [query, staticCommands, openNodes, toNodeCommand]);

  useEffect(() => {
    setActiveIndex(i => Math.min(i, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const execute = useCallback((cmd: Command | undefined) => {
    if (!cmd) return;
    closePalette();
    cmd.run();
  }, [closePalette]);

  const filteredRef = useRef(filtered);
  filteredRef.current = filtered;
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;

  // Handle palette navigation/Escape regardless of which element has focus (input, button, or body),
  // and prevent keystrokes from reaching Canvas/TopNav window listeners behind the modal.
  useEffect(() => {
    if (!isOpen) return;
    const onCaptureKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closePalette();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((i) => (i + 1) % Math.max(1, filteredRef.current.length));
        if (document.activeElement !== inputRef.current) inputRef.current?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        const len = filteredRef.current.length;
        setActiveIndex((i) => (len > 0 ? (i - 1 + len) % len : 0));
        if (document.activeElement !== inputRef.current) inputRef.current?.focus();
      } else if (e.key === 'Enter') {
        const target = e.target as HTMLElement | null;
        if (target?.tagName === 'BUTTON') return;
        e.preventDefault();
        e.stopPropagation();
        execute(filteredRef.current[activeIndexRef.current]);
      }
    };
    const stopWindowShortcuts = (e: KeyboardEvent) => {
      e.stopPropagation();
    };
    window.addEventListener('keydown', onCaptureKey, true);
    document.addEventListener('keydown', stopWindowShortcuts);
    return () => {
      window.removeEventListener('keydown', onCaptureKey, true);
      document.removeEventListener('keydown', stopWindowShortcuts);
    };
  }, [isOpen, closePalette, execute]);

  if (!isOpen) return null;

  let lastGroup = '';

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-start justify-center pt-[12vh] bg-black/50 backdrop-blur-sm animate-fade-in"
      onMouseDown={closePalette}
    >
      <div
        className="w-full max-w-xl bg-white dark:bg-slate-800 rounded-2xl shadow-2xl border border-gray-200 dark:border-gray-700 overflow-hidden animate-scale-in"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {/* Input */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-gray-200 dark:border-gray-700">
          <Search size={16} className="text-gray-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActiveIndex(0); }}
            placeholder="Type a command or search nodes…"
            className="flex-1 text-sm bg-transparent outline-none text-gray-900 dark:text-white placeholder-gray-400"
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="px-1.5 py-0.5 text-[10px] font-mono bg-gray-100 dark:bg-slate-700 border border-gray-200 dark:border-gray-600 rounded text-gray-500">esc</kbd>
        </div>

        {/* Results */}
        <div ref={listRef} className="max-h-[50vh] overflow-y-auto py-2">
          {filtered.length === 0 && (
            <p className="px-4 py-8 text-center text-xs text-gray-400">No matching commands</p>
          )}
          {filtered.map((cmd, i) => {
            const showHeader = cmd.group !== lastGroup;
            lastGroup = cmd.group;
            const active = i === activeIndex;
            return (
              <div key={cmd.id}>
                {showHeader && (
                  <p className="px-4 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-gray-400 dark:text-gray-500">
                    {cmd.group}
                  </p>
                )}
                <button
                  data-active={active}
                  onMouseEnter={() => setActiveIndex(i)}
                  onFocus={() => setActiveIndex(i)}
                  onClick={() => execute(cmd)}
                  className={`w-full flex items-center gap-3 px-4 py-2 text-left transition-colors ${
                    active
                      ? 'bg-blue-50 dark:bg-blue-900/30'
                      : 'hover:bg-gray-50 dark:hover:bg-slate-700/50'
                  }`}
                >
                  <span className="w-6 h-6 flex items-center justify-center text-xs rounded-md bg-gray-100 dark:bg-slate-700 text-gray-500 dark:text-gray-300 shrink-0">
                    {cmd.icon}
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-xs font-medium text-gray-800 dark:text-gray-100 truncate">{cmd.title}</span>
                    {cmd.subtitle && (
                      <span className="block text-[10px] text-gray-400 capitalize">{cmd.subtitle}</span>
                    )}
                  </span>
                  {active && <CornerDownLeft size={13} className="text-blue-500 shrink-0" />}
                </button>
              </div>
            );
          })}
        </div>

        {/* Footer hints */}
        <div className="flex items-center gap-4 px-4 py-2 border-t border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-slate-900/50 text-[10px] text-gray-400">
          <span><kbd className="font-mono">↑↓</kbd> navigate</span>
          <span><kbd className="font-mono">↵</kbd> run</span>
          <span><kbd className="font-mono">esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}
