import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

interface ShortcutItem {
  key: string;
  description: string;
  shortcut: string;
}

interface Shortcut {
  category: string;
  items: ShortcutItem[];
}

interface ShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ isOpen, onClose }: ShortcutsModalProps) {
  const isMac = typeof window !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const modKey = isMac ? '⌘' : 'Ctrl';

  const shortcuts: Shortcut[] = [
    {
      category: 'Tools',
      items: [
        { key: 'tool-select', description: 'Select tool', shortcut: 'V' },
        { key: 'tool-pan', description: 'Pan / Hand tool', shortcut: 'H' },
        { key: 'tool-pen', description: 'Pen / Draw tool', shortcut: 'B' },
        { key: 'tool-eraser', description: 'Eraser tool', shortcut: 'E' },
        { key: 'tool-laser', description: 'Laser pointer tool', shortcut: 'L' },
        { key: 'quick-sticky', description: 'Spawn a sticky note at center', shortcut: 'N' },
      ],
    },
    {
      category: 'Node Operations',
      items: [
        { key: 'edit', description: 'Edit / rename node label', shortcut: 'F2 / Double-click' },
        { key: 'nudge', description: 'Nudge selected node(s) by 1px', shortcut: 'Arrow' },
        { key: 'nudge-grid', description: 'Nudge selected node(s) by grid size', shortcut: 'Shift + Arrow' },
        { key: 'delete', description: 'Remove selected element(s)', shortcut: 'Delete / Backspace' },
        { key: 'select-all', description: 'Select all elements', shortcut: `${modKey} + A` },
        { key: 'copy', description: 'Copy selected node(s)', shortcut: `${modKey} + C` },
        { key: 'paste', description: 'Paste copied selection or clipboard image', shortcut: `${modKey} + V` },
        { key: 'duplicate', description: 'Duplicate selection', shortcut: `${modKey} + D` },
        { key: 'copy-style', description: 'Copy node style', shortcut: 'Alt + Shift + C' },
        { key: 'paste-style', description: 'Paste node style', shortcut: 'Alt + Shift + V' },
        { key: 'group', description: 'Group selected nodes', shortcut: `${modKey} + G` },
        { key: 'ungroup', description: 'Ungroup selected group', shortcut: `${modKey} + Shift + G` },
        { key: 'bring-front', description: 'Bring to front', shortcut: `${modKey} + ]` },
        { key: 'send-back', description: 'Send to back', shortcut: `${modKey} + [` },
        { key: 'deselect-all', description: 'Deselect all', shortcut: 'Esc' },
      ],
    },
    {
      category: 'Mind Mapping',
      items: [
        { key: 'child', description: 'Add child to selected node', shortcut: 'Tab' },
        { key: 'sibling', description: 'Add sibling to selected node', shortcut: 'Enter' },
      ],
    },
    {
      category: 'Undo / Redo & File',
      items: [
        { key: 'undo', description: 'Undo last action', shortcut: `${modKey} + Z` },
        { key: 'redo', description: 'Redo last action', shortcut: `${modKey} + Shift + Z / ${modKey} + Y` },
        { key: 'save', description: 'Save project', shortcut: `${modKey} + S` },
        { key: 'save-as', description: 'Save project as...', shortcut: `${modKey} + Shift + S` },
        { key: 'open', description: 'Open project file', shortcut: `${modKey} + O` },
        { key: 'new', description: 'Create new diagram', shortcut: `${modKey} + N` },
      ],
    },
    {
      category: 'Canvas & Navigation',
      items: [
        { key: 'lasso', description: 'Lasso select multiple items', shortcut: 'Shift + Drag' },
        { key: 'pan', description: 'Pan canvas (when in Select mode)', shortcut: 'Space + Drag' },
        { key: 'fit-view', description: 'Fit all nodes in view', shortcut: 'F / Shift + 1' },
        { key: 'zoom-selection', description: 'Zoom to selection', shortcut: 'Shift + 2' },
        { key: 'zoom-reset', description: 'Reset zoom to 100%', shortcut: `${modKey} + 0` },
        { key: 'present', description: 'Toggle presentation mode', shortcut: 'P' },
        { key: 'toggle-grid', description: 'Toggle snap to grid', shortcut: 'G' },
        { key: 'help', description: 'Open this shortcuts menu', shortcut: '?' },
        { key: 'palette', description: 'Open command palette (search & run anything)', shortcut: `${modKey} + K` },
      ],
    },
  ];

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Self-contained Escape handler & modal shortcut isolation from Canvas/TopNav window listeners.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    const stopWindowShortcuts = (e: KeyboardEvent) => {
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true); // capture so we beat Canvas's listener
    document.addEventListener('keydown', stopWindowShortcuts);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('keydown', stopWindowShortcuts);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div 
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/50 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
    >
      <div 
        className="bg-white dark:bg-gray-800 rounded-lucid-lg shadow-lucid-xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between p-5 border-b border-gray-200 dark:border-gray-700">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">Keyboard Shortcuts</h2>
          <button
            onClick={onClose}
            className="p-2 text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md transition-colors"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5">
          {shortcuts.map((section) => (
            <div key={section.category} className="mb-6 last:mb-0">
              <h3 className="text-sm font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider mb-3">
                {section.category}
              </h3>
              <div className="bg-gray-50 dark:bg-gray-900/50 rounded-lucid divide-y divide-gray-100 dark:divide-gray-700/50">
                {section.items.map((item) => (
                  <div 
                    key={item.key} 
                    className="flex items-center justify-between px-4 py-3"
                  >
                    <span className="text-sm text-gray-700 dark:text-gray-300">{item.description}</span>
                    <kbd className="px-2.5 py-0.5 text-xs font-mono bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded shadow-sm text-gray-600 dark:text-gray-400">
                      {item.shortcut}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="border-t border-gray-200 dark:border-gray-700 p-4 text-center">
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Press <kbd className="px-1.5 py-0.5 text-xs font-mono bg-gray-100 dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded">Esc</kbd> to close
          </p>
        </div>
      </div>
    </div>
  );
}