import { useState } from 'react';
import { Panel } from '@xyflow/react';
import { useDiagramStore, getAbsolutePosition, isPortalMatch } from '../../store/useDiagramStore';
import {
  AlignLeft,
  AlignCenter,
  AlignRight,
  AlignStartVertical,
  AlignEndVertical,
  Trash2,
  LayoutGrid,
  Copy,
  AlignHorizontalSpaceAround,
  GripVertical,
  MoveHorizontal,
  MoveVertical,
  Square,
  Circle,
  ClipboardPaste,
} from 'lucide-react';

function toColorInputHex(color: unknown, fallback: string): string {
  if (typeof color !== 'string') return fallback;
  const v = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(v)) return v;
  if (/^#[0-9a-fA-F]{3}$/.test(v)) {
    return `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  }
  return fallback;
}

function finiteInRange(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function MultiSelectToolbar() {
  const nodes = useDiagramStore((state) => state.nodes);
  const activeCanvasId = useDiagramStore((state) => state.activeCanvasId);
  const isLocked = useDiagramStore((state) => state.isLocked);
  const presentationMode = useDiagramStore((state) => state.presentationMode);
  const recentColors = useDiagramStore((state) => state.recentColors);
  const addRecentColor = useDiagramStore((state) => state.addRecentColor);
  const copiedStyle = useDiagramStore((state) => state.copiedStyle);
  const matchSelectedSize = useDiagramStore((state) => state.matchSelectedSize);
  const pasteNodeStyle = useDiagramStore((state) => state.pasteNodeStyle);
  const [showAlignLabel, setShowAlignLabel] = useState(false);
  const [showDistLabel, setShowDistLabel] = useState(false);

  const selectedNodes = nodes.filter((n) => n.selected && isPortalMatch(n, activeCanvasId));

  const portalNodes = selectedNodes.filter(n => (n.data as any).shapeType === 'portal');
  const portalNode = portalNodes.length === 1 ? portalNodes[0] : undefined;
  const nodesToMove = selectedNodes.filter(n => n.id !== portalNode?.id);
  // Only allow when exactly one portal selected; also don't show if nodes already inside that portal
  const canMoveToPortal = !!portalNode && nodesToMove.length > 0 && portalNodes.length === 1 && nodesToMove.some(n => (n.data as any).portalId !== portalNode.id);

  if (presentationMode || isLocked || selectedNodes.length < 2) {
    return null;
  }

  const alignNodes = (alignment: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom') => {
    useDiagramStore.getState().alignSelectedNodes(alignment);
  };

  const duplicateSelected = () => {
    useDiagramStore.getState().duplicateSelectedNodes();
  };

  const presetFillColors = ['#ffffff', '#fef08a', '#fed7aa', '#fecaca', '#fbcfe8', '#bfdbfe', '#bbf7d0'];
  const presetSet = new Set(presetFillColors.map((c) => c.toLowerCase()));
  const extraRecentColors = (recentColors || []).filter((c) => !presetSet.has(c.toLowerCase()));
  const selectedIds = selectedNodes.map((n) => n.id);
  const firstBorderWidth = finiteInRange((selectedNodes[0]?.data as any)?.borderWidth, 2, 0, 8);
  const firstOpacity = finiteInRange((selectedNodes[0]?.data as any)?.opacity, 1, 0.1, 1);

  return (
    <Panel position="top-center" className="glass-panel border border-gray-200/60 dark:border-gray-700/40 rounded-2xl shadow-2xl p-1.5 flex items-center flex-wrap gap-0.5 z-50 animate-dropdown-in mt-4 select-none max-w-[92vw]">
      {/* Selection Count Badge */}
      <div className="flex items-center gap-1.5 px-2.5 py-1 mr-1 bg-blue-50 dark:bg-blue-900/30 rounded-lg border border-blue-100 dark:border-blue-800/50">
        <div className="flex -space-x-1">
          <div className="w-4 h-4 rounded-full bg-blue-400 border-2 border-white dark:border-slate-800" />
          <div className="w-4 h-4 rounded-full bg-emerald-400 border-2 border-white dark:border-slate-800" />
          <div className="w-4 h-4 rounded-full bg-amber-400 border-2 border-white dark:border-slate-800 flex items-center justify-center text-[8px] font-bold text-white">
            {selectedNodes.length > 2 ? '+' : ''}
          </div>
        </div>
        <span className="text-[11px] font-bold text-blue-700 dark:text-blue-300 tabular-nums">{selectedNodes.length}</span>
      </div>

      <div className="w-px h-7 bg-gray-200/80 dark:bg-gray-700/60 mx-0.5" />

      {/* Alignment Section */}
      <div 
        className="flex items-center gap-0.5 relative"
        onMouseEnter={() => setShowAlignLabel(true)}
        onMouseLeave={() => setShowAlignLabel(false)}
      >
        <span className={`absolute -top-5 left-1/2 -translate-x-1/2 text-[9px] font-bold text-gray-400 dark:text-gray-500 uppercase tracking-wider transition-opacity duration-150 pointer-events-none ${showAlignLabel ? 'opacity-100' : 'opacity-0'}`}>
          Align
        </span>
        <button 
          onClick={() => alignNodes('left')}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all"
          title="Align Left"
        >
          <AlignLeft size={16} />
        </button>
        <button 
          onClick={() => alignNodes('center')}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all"
          title="Align Center Horizontally"
        >
          <AlignCenter size={16} />
        </button>
        <button 
          onClick={() => alignNodes('right')}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all"
          title="Align Right"
        >
          <AlignRight size={16} />
        </button>
        <div className="w-px h-4 bg-gray-200/60 dark:bg-gray-700/40 mx-0.5" />
        <button 
          onClick={() => alignNodes('top')}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all"
          title="Align Top"
        >
          <AlignStartVertical size={16} />
        </button>
        <button 
          onClick={() => alignNodes('middle')}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all"
          title="Align Center Vertically"
        >
          <AlignHorizontalSpaceAround size={16} className="rotate-90" />
        </button>
        <button 
          onClick={() => alignNodes('bottom')}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all"
          title="Align Bottom"
        >
          <AlignEndVertical size={16} />
        </button>
      </div>

      <div className="w-px h-7 bg-gray-200/80 dark:bg-gray-700/60 mx-0.5" />

      {/* Distribution & Layout Section */}
      <div 
        className="flex items-center gap-0.5 relative"
        onMouseEnter={() => setShowDistLabel(true)}
        onMouseLeave={() => setShowDistLabel(false)}
      >
        <span className={`absolute -top-5 left-1/2 -translate-x-1/2 text-[9px] font-bold text-gray-400 dark:text-gray-500 uppercase tracking-wider transition-opacity duration-150 pointer-events-none ${showDistLabel ? 'opacity-100' : 'opacity-0'}`}>
          Layout
        </span>
        <button 
          onClick={() => useDiagramStore.getState().distributeSelectedNodes('horizontal')}
          disabled={selectedNodes.length < 3}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-gray-500 dark:disabled:hover:text-gray-400"
          title="Distribute Horizontally (needs 3+ nodes)"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="4" y1="21" x2="4" y2="3" />
            <line x1="20" y1="21" x2="20" y2="3" />
            <rect x="9" y="6" width="6" height="12" rx="1" />
          </svg>
        </button>
        <button 
          onClick={() => useDiagramStore.getState().distributeSelectedNodes('vertical')}
          disabled={selectedNodes.length < 3}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all disabled:opacity-30 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-gray-500 dark:disabled:hover:text-gray-400"
          title="Distribute Vertically (needs 3+ nodes)"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="3" y1="4" x2="21" y2="4" />
            <line x1="3" y1="20" x2="21" y2="20" />
            <rect x="6" y="9" width="12" height="6" rx="1" />
          </svg>
        </button>
        <button 
          onClick={() => useDiagramStore.getState().arrangeSelectedNodesAsTree()}
          className="toolbar-btn p-1.5 rounded-lg text-violet-600 dark:text-violet-400 hover:bg-violet-50 dark:hover:bg-violet-900/30 transition-all"
          title="Arrange as Parent-Child Tree"
        >
          <LayoutGrid size={16} />
        </button>
        <div className="w-px h-4 bg-gray-200/60 dark:bg-gray-700/40 mx-0.5" />
        <button
          onClick={() => matchSelectedSize('width')}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all"
          title="Match Width"
          aria-label="Match Width"
        >
          <MoveHorizontal size={16} />
        </button>
        <button
          onClick={() => matchSelectedSize('height')}
          className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-700 hover:text-gray-900 dark:hover:text-gray-100 transition-all"
          title="Match Height"
          aria-label="Match Height"
        >
          <MoveVertical size={16} />
        </button>
      </div>

      <div className="w-px h-7 bg-gray-200/80 dark:bg-gray-700/60 mx-0.5" />

      {/* Group Button */}
      <button 
        onClick={() => useDiagramStore.getState().groupNodes()}
        disabled={selectedNodes.some(n => n.parentId || n.id.startsWith('group-'))}
        className="toolbar-btn px-2.5 py-1.5 rounded-lg bg-blue-500 hover:bg-blue-600 text-white text-xs font-semibold transition-all shadow-sm hover:shadow-md disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-blue-500 disabled:hover:shadow-sm"
        title={selectedNodes.some(n => n.parentId || n.id.startsWith('group-')) ? "Cannot group already grouped nodes" : "Group selected nodes"}
      >
        <span className="flex items-center gap-1">
          <GripVertical size={12} />
          Group
        </span>
      </button>

      <div className="w-px h-7 bg-gray-200/80 dark:bg-gray-700/60 mx-0.5" />

      {/* Bulk Fill Colors */}
      <div className="flex items-center gap-1 px-1">
        {presetFillColors.map((color, i) => (
          <button
            key={color}
            onClick={() => {
              useDiagramStore.getState().updateNodesData(selectedIds, { color });
            }}
            className="w-5 h-5 rounded-full border border-gray-200 dark:border-gray-600 shadow-sm hover:scale-125 transition-all duration-150 hover:shadow-md"
            style={{ 
              backgroundColor: color,
              animationDelay: `${i * 30}ms`
            }}
            title={`Fill: ${color}`}
          />
        ))}
        {extraRecentColors.map((color) => (
          <button
            key={`recent-${color}`}
            onClick={() => {
              useDiagramStore.getState().updateNodesData(selectedIds, { color });
            }}
            className="w-4 h-4 rounded-full border border-blue-400/70 dark:border-blue-500/70 shadow-sm hover:scale-125 transition-all duration-150"
            style={{ backgroundColor: color }}
            title={`Recent fill: ${color}`}
            aria-label={`Recent color ${color}`}
          />
        ))}
        <input 
          type="color"
          value={
            selectedNodes.length > 0 && selectedNodes.every(n => (n.data as any).color === (selectedNodes[0].data as any).color)
              ? toColorInputHex((selectedNodes[0].data as any).color, '#ffffff')
              : '#3b82f6'
          }
          onChange={(e) => {
            const picked = e.target.value;
            addRecentColor(picked);
            useDiagramStore.getState().updateNodesData(selectedIds, { color: picked });
          }}
          className="w-5 h-5 p-0 border-0 rounded-full cursor-pointer bg-transparent overflow-hidden"
          title="Custom fill color"
          aria-label="Custom fill color"
        />
      </div>

      <div className="w-px h-7 bg-gray-200/80 dark:bg-gray-700/60 mx-0.5" />

      {/* Bulk Border Width & Opacity */}
      <div className="flex items-center gap-2 px-1">
        <div className="flex items-center gap-1">
          <Square size={12} className="text-gray-400" aria-hidden="true" />
          <input
            type="range"
            min="0"
            max="8"
            step="1"
            value={firstBorderWidth}
            onChange={(e) => {
              useDiagramStore.getState().updateNodesData(selectedIds, { borderWidth: parseInt(e.target.value, 10) });
            }}
            className="w-12 h-1.5 bg-gray-200 dark:bg-slate-600 rounded-full appearance-none cursor-pointer accent-blue-500"
            title={`Border width: ${firstBorderWidth}px`}
            aria-label="Border Width"
          />
        </div>
        <div className="flex items-center gap-1">
          <Circle size={12} className="text-gray-400" aria-hidden="true" />
          <input
            type="range"
            min="0.1"
            max="1"
            step="0.1"
            value={firstOpacity}
            onChange={(e) => {
              useDiagramStore.getState().updateNodesData(selectedIds, { opacity: parseFloat(e.target.value) });
            }}
            className="w-12 h-1.5 bg-gray-200 dark:bg-slate-600 rounded-full appearance-none cursor-pointer accent-blue-500"
            title={`Opacity: ${Math.round(firstOpacity * 100)}%`}
            aria-label="Opacity"
          />
        </div>
      </div>

      <div className="w-px h-7 bg-gray-200/80 dark:bg-gray-700/60 mx-0.5" />

      {/* Paste Style */}
      <button
        onClick={() => pasteNodeStyle(selectedIds)}
        disabled={!copiedStyle}
        className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-blue-50 dark:hover:bg-blue-900/30 hover:text-blue-600 dark:hover:text-blue-400 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
        title="Paste Style (Alt+Shift+V)"
        aria-label="Paste Style"
      >
        <ClipboardPaste size={16} />
      </button>

      <div className="w-px h-7 bg-gray-200/80 dark:bg-gray-700/60 mx-0.5" />

      {/* Portal Suck */}
      {canMoveToPortal && (
        <>
          <button 
            onClick={() => {
              const store = useDiagramStore.getState();
              const ids = new Set(nodesToMove.map(n => n.id));
              // Cascade to descendants of moved groups so parent/child don't split across canvases
              let added = true;
              while (added) {
                added = false;
                for (const n of store.nodes) {
                  if (n.parentId && ids.has(n.parentId) && !ids.has(n.id) && n.id !== portalNode!.id) {
                    ids.add(n.id);
                    added = true;
                  }
                }
              }
              useDiagramStore.setState({
                nodes: store.nodes.map(n => {
                  if (ids.has(n.id)) {
                    const keepParent = n.parentId && ids.has(n.parentId);
                    return {
                      ...n,
                      selected: false,
                      parentId: keepParent ? n.parentId : undefined,
                      extent: keepParent ? n.extent : undefined,
                      position: !keepParent && n.parentId ? getAbsolutePosition(n, store.nodes) : n.position,
                      data: { ...n.data, portalId: portalNode!.id },
                    };
                  }
                  if (n.parentId && ids.has(n.parentId)) {
                    return {
                      ...n,
                      selected: false,
                      parentId: undefined,
                      extent: undefined,
                      position: getAbsolutePosition(n, store.nodes),
                    };
                  }
                  return n.selected ? { ...n, selected: false } : n;
                }),
                edges: store.edges.map(e => (e.selected ? { ...e, selected: false } : e)),
                activeCanvasId: portalNode!.id
              });
            }}
            className="toolbar-btn px-2 py-1.5 flex items-center gap-1.5 rounded-lg bg-violet-500 hover:bg-violet-600 text-white text-xs font-semibold transition-all shadow-sm hover:shadow-md"
            title="Move selected nodes into portal"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 3h6v6" />
              <path d="M10 14 21 3" />
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
            </svg>
            <span>Move to Portal</span>
          </button>
          <div className="w-px h-7 bg-gray-200/80 dark:bg-gray-700/60 mx-0.5" />
        </>
      )}

      {/* Duplicate */}
      <button
        onClick={duplicateSelected}
        className="toolbar-btn p-1.5 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-emerald-50 dark:hover:bg-emerald-900/30 hover:text-emerald-600 dark:hover:text-emerald-400 transition-all"
        title="Duplicate selection (Ctrl+D)"
      >
        <Copy size={16} />
      </button>

      {/* Delete */}
      <button
        onClick={() => {
          useDiagramStore.getState().deleteNodes(selectedNodes.map(n => n.id));
        }}
        className="toolbar-btn p-1.5 rounded-lg text-gray-400 dark:text-gray-500 hover:bg-red-50 dark:hover:bg-red-900/30 hover:text-red-500 dark:hover:text-red-400 transition-all ml-0.5"
        title="Delete selection"
      >
        <Trash2 size={16} />
      </button>
    </Panel>
  );
}