import { useEffect, useRef } from 'react';
import {
  Copy,
  CopyPlus,
  Lock,
  Unlock,
  BringToFront,
  SendToBack,
  Trash2,
  Clipboard,
  CheckSquare,
  Maximize,
  RotateCcw,
  Paintbrush,
  ClipboardPaste,
  ArrowRightLeft,
} from 'lucide-react';
import { useDiagramStore, isPortalMatch } from '../../store/useDiagramStore';
import { useReactFlow } from '@xyflow/react';

interface CanvasContextMenuProps {
  x: number;
  y: number;
  type: 'node' | 'edge' | 'pane';
  targetId?: string;
  isLocked?: boolean;
  onClose: () => void;
}

export function CanvasContextMenu({
  x,
  y,
  type,
  targetId,
  isLocked,
  onClose,
}: CanvasContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const reactFlow = useReactFlow();

  const copySelection = useDiagramStore((s) => s.copySelection);
  const pasteSelection = useDiagramStore((s) => s.pasteSelection);
  const duplicateSelectedNodes = useDiagramStore((s) => s.duplicateSelectedNodes);
  const bringToFront = useDiagramStore((s) => s.bringToFront);
  const sendToBack = useDiagramStore((s) => s.sendToBack);
  const updateNodeData = useDiagramStore((s) => s.updateNodeData);
  const onNodesChange = useDiagramStore((s) => s.onNodesChange);
  const onEdgesChange = useDiagramStore((s) => s.onEdgesChange);
  const clearCanvas = useDiagramStore((s) => s.clearCanvas);
  const clipboard = useDiagramStore((s) => s.clipboard);
  const copiedStyle = useDiagramStore((s) => s.copiedStyle);
  const copyNodeStyle = useDiagramStore((s) => s.copyNodeStyle);
  const pasteNodeStyle = useDiagramStore((s) => s.pasteNodeStyle);
  const reverseEdges = useDiagramStore((s) => s.reverseEdges);
  const nodes = useDiagramStore((s) => s.nodes);
  const canvasLocked = useDiagramStore((s) => s.isLocked);
  const presentationMode = useDiagramStore((s) => s.presentationMode);

  const hasClipboard = Boolean(clipboard?.nodes && clipboard.nodes.length > 0);
  const hasCopiedStyle = Boolean(copiedStyle);

  // Close on outside click or Escape
  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  if (presentationMode) return null;

  // Clamp position within viewport
  const menuWidth = 220;
  const menuHeight = type === 'node' ? 300 : type === 'pane' ? 180 : 110;
  const clampedX = Math.max(10, Math.min(x, window.innerWidth - menuWidth - 10));
  const clampedY = Math.max(10, Math.min(y, window.innerHeight - menuHeight - 10));

  const getActiveSelectedNodeIds = () => {
    const store = useDiagramStore.getState();
    return store.nodes
      .filter((n) => n.selected && isPortalMatch(n, store.activeCanvasId))
      .map((n) => n.id);
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Canvas context menu"
      className="fixed z-[9999] bg-white/95 dark:bg-slate-800/95 backdrop-blur-md border border-gray-200 dark:border-gray-700/80 rounded-xl shadow-2xl py-1.5 w-[220px] text-xs text-gray-700 dark:text-gray-200 select-none animate-dropdown-in"
      style={{ left: `${clampedX}px`, top: `${clampedY}px` }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {type === 'node' && targetId && (
        <>
          <button
            onClick={() => {
              copySelection();
              onClose();
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400 flex items-center justify-between transition-colors"
          >
            <span className="flex items-center gap-2">
              <Copy size={13} className="text-gray-400 dark:text-gray-500" />
              Copy
            </span>
            <kbd className="text-[10px] text-gray-400 font-mono">Ctrl+C</kbd>
          </button>

          <button
            onClick={() => {
              if (canvasLocked) return;
              duplicateSelectedNodes();
              onClose();
            }}
            disabled={canvasLocked}
            className={`w-full text-left px-3 py-1.5 flex items-center justify-between transition-colors ${
              canvasLocked
                ? 'opacity-40 cursor-not-allowed'
                : 'hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400'
            }`}
          >
            <span className="flex items-center gap-2">
              <CopyPlus size={13} className="text-gray-400 dark:text-gray-500" />
              Duplicate
            </span>
            <kbd className="text-[10px] text-gray-400 font-mono">Ctrl+D</kbd>
          </button>

          <button
            onClick={() => {
              copyNodeStyle(targetId);
              onClose();
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400 flex items-center justify-between transition-colors"
          >
            <span className="flex items-center gap-2">
              <Paintbrush size={13} className="text-gray-400 dark:text-gray-500" />
              Copy Style
            </span>
            <kbd className="text-[10px] text-gray-400 font-mono">Alt+Shift+C</kbd>
          </button>

          <button
            onClick={() => {
              if (canvasLocked || !hasCopiedStyle) return;
              const selected = getActiveSelectedNodeIds();
              const targetIds = selected.includes(targetId) && selected.length > 0 ? selected : [targetId];
              pasteNodeStyle(targetIds);
              onClose();
            }}
            disabled={canvasLocked || !hasCopiedStyle}
            className={`w-full text-left px-3 py-1.5 flex items-center justify-between transition-colors ${
              canvasLocked || !hasCopiedStyle
                ? 'opacity-40 cursor-not-allowed'
                : 'hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400'
            }`}
          >
            <span className="flex items-center gap-2">
              <ClipboardPaste size={13} className="text-gray-400 dark:text-gray-500" />
              Paste Style
            </span>
            <kbd className="text-[10px] text-gray-400 font-mono">Alt+Shift+V</kbd>
          </button>

          <div className="h-px bg-gray-200 dark:bg-gray-700/60 my-1" />

          <button
            onClick={() => {
              if (canvasLocked) return;
              bringToFront(targetId);
              onClose();
            }}
            disabled={canvasLocked}
            className={`w-full text-left px-3 py-1.5 flex items-center justify-between transition-colors ${
              canvasLocked
                ? 'opacity-40 cursor-not-allowed'
                : 'hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400'
            }`}
          >
            <span className="flex items-center gap-2">
              <BringToFront size={13} className="text-gray-400 dark:text-gray-500" />
              Bring to Front
            </span>
            <kbd className="text-[10px] text-gray-400 font-mono">Ctrl+]</kbd>
          </button>

          <button
            onClick={() => {
              if (canvasLocked) return;
              sendToBack(targetId);
              onClose();
            }}
            disabled={canvasLocked}
            className={`w-full text-left px-3 py-1.5 flex items-center justify-between transition-colors ${
              canvasLocked
                ? 'opacity-40 cursor-not-allowed'
                : 'hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400'
            }`}
          >
            <span className="flex items-center gap-2">
              <SendToBack size={13} className="text-gray-400 dark:text-gray-500" />
              Send to Back
            </span>
            <kbd className="text-[10px] text-gray-400 font-mono">Ctrl+[</kbd>
          </button>

          <button
            onClick={() => {
              if (canvasLocked) return;
              const store = useDiagramStore.getState();
              const selected = getActiveSelectedNodeIds();
              if (targetId && selected.includes(targetId) && selected.length > 1) {
                store.updateNodesData(selected, { locked: !isLocked });
              } else {
                updateNodeData(targetId, { locked: !isLocked });
              }
              onClose();
            }}
            disabled={canvasLocked}
            className={`w-full text-left px-3 py-1.5 flex items-center justify-between transition-colors ${
              canvasLocked
                ? 'opacity-40 cursor-not-allowed'
                : 'hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400'
            }`}
          >
            <span className="flex items-center gap-2">
              {isLocked ? (
                <Unlock size={13} className="text-amber-500" />
              ) : (
                <Lock size={13} className="text-gray-400 dark:text-gray-500" />
              )}
              {isLocked ? 'Unlock' : 'Lock'}
            </span>
          </button>

          <div className="h-px bg-gray-200 dark:bg-gray-700/60 my-1" />

          <button
            onClick={() => {
              if (canvasLocked) return;
              if (targetId) {
                const store = useDiagramStore.getState();
                const selected = getActiveSelectedNodeIds();
                if (selected.includes(targetId) && selected.length > 1) {
                  store.deleteNodes(selected);
                } else {
                  store.deleteNode(targetId);
                }
              }
              onClose();
            }}
            disabled={canvasLocked}
            className={`w-full text-left px-3 py-1.5 text-red-600 dark:text-red-400 flex items-center justify-between transition-colors ${
              canvasLocked ? 'opacity-40 cursor-not-allowed' : 'hover:bg-red-50 dark:hover:bg-red-950/40'
            }`}
          >
            <span className="flex items-center gap-2">
              <Trash2 size={13} />
              Delete
            </span>
            <kbd className="text-[10px] text-red-400 font-mono">Del</kbd>
          </button>
        </>
      )}

      {type === 'edge' && targetId && (
        <>
          <button
            onClick={() => {
              if (canvasLocked) return;
              reverseEdges([targetId]);
              onClose();
            }}
            disabled={canvasLocked}
            className={`w-full text-left px-3 py-1.5 flex items-center justify-between transition-colors ${
              canvasLocked
                ? 'opacity-40 cursor-not-allowed'
                : 'hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400'
            }`}
          >
            <span className="flex items-center gap-2">
              <ArrowRightLeft size={13} className="text-gray-400 dark:text-gray-500" />
              Reverse Direction
            </span>
          </button>

          <div className="h-px bg-gray-200 dark:bg-gray-700/60 my-1" />

          <button
            onClick={() => {
              if (canvasLocked) return;
              onEdgesChange([{ id: targetId, type: 'remove' }]);
              onClose();
            }}
            disabled={canvasLocked}
            className={`w-full text-left px-3 py-1.5 text-red-600 dark:text-red-400 flex items-center justify-between transition-colors ${
              canvasLocked ? 'opacity-40 cursor-not-allowed' : 'hover:bg-red-50 dark:hover:bg-red-950/40'
            }`}
          >
            <span className="flex items-center gap-2">
              <Trash2 size={13} />
              Delete Connection
            </span>
            <kbd className="text-[10px] text-red-400 font-mono">Del</kbd>
          </button>
        </>
      )}

      {type === 'pane' && (
        <>
          <button
            onClick={() => {
              if (hasClipboard && !canvasLocked) {
                pasteSelection();
                onClose();
              }
            }}
            disabled={!hasClipboard || canvasLocked}
            className={`w-full text-left px-3 py-1.5 flex items-center justify-between transition-colors ${
              hasClipboard && !canvasLocked
                ? 'hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer'
                : 'opacity-40 cursor-not-allowed'
            }`}
          >
            <span className="flex items-center gap-2">
              <Clipboard size={13} className="text-gray-400 dark:text-gray-500" />
              Paste
            </span>
            <kbd className="text-[10px] text-gray-400 font-mono">Ctrl+V</kbd>
          </button>

          <button
            onClick={() => {
              if (canvasLocked) return;
              // Mirror the Ctrl+A handler in Canvas.tsx: only nodes on the active
              // canvas are selectable, otherwise Delete wipes every other canvas.
              const activeCanvasId = useDiagramStore.getState().activeCanvasId;
              const visibleIds = new Set(
                nodes.filter((n) => isPortalMatch(n, activeCanvasId)).map((n) => n.id)
              );
              onNodesChange(
                nodes.map((n) => ({ id: n.id, type: 'select', selected: visibleIds.has(n.id) }))
              );
              onClose();
            }}
            disabled={canvasLocked}
            className={`w-full text-left px-3 py-1.5 flex items-center justify-between transition-colors ${
              canvasLocked
                ? 'opacity-40 cursor-not-allowed'
                : 'hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400'
            }`}
          >
            <span className="flex items-center gap-2">
              <CheckSquare size={13} className="text-gray-400 dark:text-gray-500" />
              Select All
            </span>
            <kbd className="text-[10px] text-gray-400 font-mono">Ctrl+A</kbd>
          </button>

          <button
            onClick={() => {
              reactFlow.fitView({ padding: 0.2, duration: 400 });
              onClose();
            }}
            className="w-full text-left px-3 py-1.5 hover:bg-blue-50 dark:hover:bg-slate-700/70 hover:text-blue-600 dark:hover:text-blue-400 flex items-center justify-between transition-colors"
          >
            <span className="flex items-center gap-2">
              <Maximize size={13} className="text-gray-400 dark:text-gray-500" />
              Zoom to Fit
            </span>
            <kbd className="text-[10px] text-gray-400 font-mono">Shift+1</kbd>
          </button>

          <div className="h-px bg-gray-200 dark:bg-gray-700/60 my-1" />

          <button
            onClick={() => {
              if (canvasLocked) return;
              if (window.confirm('Clear all elements on the canvas? You can undo this with Ctrl+Z.')) {
                clearCanvas();
              }
              onClose();
            }}
            disabled={canvasLocked}
            className={`w-full text-left px-3 py-1.5 text-red-600 dark:text-red-400 flex items-center justify-between transition-colors ${
              canvasLocked ? 'opacity-40 cursor-not-allowed' : 'hover:bg-red-50 dark:hover:bg-red-950/40'
            }`}
          >
            <span className="flex items-center gap-2">
              <RotateCcw size={13} />
              Clear Canvas
            </span>
          </button>
        </>
      )}
    </div>
  );
}
