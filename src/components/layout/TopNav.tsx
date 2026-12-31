import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import { useDiagramStore, getAbsolutePosition, getDiagramData } from '../../store/useDiagramStore';
import type { FileSystemFileHandle, ShapeNodeData } from '../../types/diagram';
import { api, ApiError } from '../../utils/api';
import { 
  Download, 
  Image as ImageIcon, 
  Trash2, 
  Sun, 
  Moon, 
  ZoomIn, 
  ZoomOut, 
  Maximize,
  HelpCircle,
  Undo2,
  Redo2,
  Share2,
  ChevronDown,
  FolderOpen,
  Save,
  FilePlus,
  Sparkles,
  LayoutTemplate,
  Search,
  Lock,
  Unlock,
  FileJson,
  Printer,
  ArrowLeft,
  GitBranch,
  History,
  Copy,
  Clock,
  Locate
} from 'lucide-react';
import { exportNodesToPng, downloadDataUrl, copyPngToClipboard } from '../../utils/pngExport';
import { parseMermaid, exportToMermaid } from '../../utils/mermaid';
import { MermaidImportModal } from '../ui/MermaidImportModal';
import { VersionHistoryModal } from '../ui/VersionHistoryModal';
import type { Node as RFNode } from '@xyflow/react';
import {
  exportToSVG,
  downloadSVG,
  buildSvgExportOptions,
  filterDiagramForCanvas,
  copySvgToClipboard,
  type SvgBackgroundMode,
} from '../../utils/svgExport';
import { useToast } from '../../context/ToastContext';

function useClickOutside(ref: React.RefObject<HTMLElement | null>, handler: () => void) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  useEffect(() => {
    const listener = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        handlerRef.current();
      }
    };
    document.addEventListener('mousedown', listener);
    return () => document.removeEventListener('mousedown', listener);
  }, [ref]);
}

const isMac = typeof window !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const pendingCloudSaves = new Map<string, Promise<unknown>>();

function parseDiagramJson(text: string): Record<string, any> {
  const raw = JSON.parse(text);
  const payload =
    raw && typeof raw === 'object' && !Array.isArray(raw) && !Array.isArray(raw.nodes) &&
    raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data)
      ? raw.data
      : raw;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || !Array.isArray(payload.nodes)) {
    throw new Error('Invalid project file format (missing nodes)');
  }
  return payload;
}

export function TopNav({ initialRevision }: { initialRevision: string | null }) {
  const navigate = useNavigate();
  const clearCanvas = useDiagramStore((state) => state.clearCanvas);
  const nodes = useDiagramStore((state) => state.nodes);
  const edges = useDiagramStore((state) => state.edges);
  const theme = useDiagramStore((state) => state.theme);
  const toggleTheme = useDiagramStore((state) => state.toggleTheme);
  const fileHandle = useDiagramStore((state) => state.fileHandle);
  const fileName = useDiagramStore((state) => state.fileName);
  const projectId = useDiagramStore((state) => state.projectId);
  const projectName = useDiagramStore((state) => state.projectName);
  const setFileDetails = useDiagramStore((state) => state.setFileDetails);
  const setProjectDetails = useDiagramStore((state) => state.setProjectDetails);
  const loadProject = useDiagramStore((state) => state.loadProject);
  const triggerShakeToAlign = useDiagramStore((state) => state.triggerShakeToAlign);
  const loadTemplate = useDiagramStore((state) => state.loadTemplate);
  const setShowHelpModal = useDiagramStore((state) => state.setShowHelpModal);
  const activeFilterTag = useDiagramStore((state) => state.activeFilterTag);
  const setActiveFilterTag = useDiagramStore((state) => state.setActiveFilterTag);
  const reactFlowInstance = useDiagramStore((state) => state.reactFlowInstance);
  const zoom = useDiagramStore((state) => state.zoom);
  const activeCanvasId = useDiagramStore((state) => state.activeCanvasId);
  const isLocked = useDiagramStore((state) => state.isLocked);
  const setIsLocked = useDiagramStore((state) => state.setIsLocked);
  const lastSavedSnapshot = useDiagramStore((state) => state.lastSavedSnapshot);
  const markSaved = useDiagramStore((state) => state.markSaved);
  const presentationMode = useDiagramStore((state) => state.presentationMode);
  const diagramData = useDiagramStore(useShallow(getDiagramData));
  const currentSnapshot = useMemo(() => JSON.stringify(diagramData), [diagramData]);
  
  const { showToast } = useToast();
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'unsaved' | 'conflict'>('saved');
  const cloudSessionRef = useRef({ revision: initialRevision, conflict: '' });
  const [canUndo, setCanUndo] = useState(() => useDiagramStore.temporal.getState().pastStates.length > 0);
  const [canRedo, setCanRedo] = useState(() => useDiagramStore.temporal.getState().futureStates.length > 0);
  const serverNameRef = useRef(projectName || 'Untitled Diagram');
  const renameSeqRef = useRef(0);

  useEffect(() => {
    cloudSessionRef.current = { revision: initialRevision, conflict: '' };
    setSaveStatus('saved');
  }, [projectId, initialRevision]);

  useEffect(() => {
    const syncHistory = () => {
      const t = useDiagramStore.temporal.getState();
      setCanUndo(t.pastStates.length > 0);
      setCanRedo(t.futureStates.length > 0);
    };
    syncHistory();
    return useDiagramStore.temporal.subscribe(syncHistory);
  }, []);
  
  // Inline project rename state
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const isEditingTitleRef = useRef(false);
  const titleCancelledRef = useRef(false);
  const titleInputRef = useRef<HTMLInputElement>(null);

  // Dropdown states
  const [menuOpen, setMenuOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [zoomPresetsOpen, setZoomPresetsOpen] = useState(false);
  const [mermaidOpen, setMermaidOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const templateRef = useRef<HTMLDivElement>(null);
  const exportRef = useRef<HTMLDivElement>(null);
  const zoomPresetsRef = useRef<HTMLDivElement>(null);

  useClickOutside(menuRef, useCallback(() => setMenuOpen(false), []));
  useClickOutside(templateRef, useCallback(() => setTemplateOpen(false), []));
  useClickOutside(exportRef, useCallback(() => setExportOpen(false), []));
  useClickOutside(zoomPresetsRef, useCallback(() => setZoomPresetsOpen(false), []));

  // Search functionality
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<{ node: RFNode; matchHint: string | null }>>([]);
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchActiveIndex, setSearchActiveIndex] = useState(0);
  const [compactSearchOpen, setCompactSearchOpen] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchListRef = useRef<HTMLDivElement>(null);

  // Zoom input
  const [zoomEditing, setZoomEditing] = useState(false);
  const [zoomInput, setZoomInput] = useState('');

  const uniqueTags = useMemo(
    () =>
      Array.from(
        new Set(
          nodes
            .flatMap((node) => (node.data as any)?.tags || [])
            .filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
        )
      ),
    [nodes]
  );

  useEffect(() => {
    if (activeFilterTag && !uniqueTags.includes(activeFilterTag)) {
      setActiveFilterTag(null);
    }
  }, [activeFilterTag, uniqueTags, setActiveFilterTag]);

  useEffect(() => {
    isEditingTitleRef.current = false;
    titleCancelledRef.current = false;
    renameSeqRef.current += 1;
    serverNameRef.current = useDiagramStore.getState().projectName || 'Untitled Diagram';
    setIsEditingTitle(false);
  }, [projectId]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults([]);
      setSearchActiveIndex(0);
      return;
    }
    const query = trimmed.toLowerCase();
    const matches: Array<{ node: RFNode; matchHint: string | null }> = [];
    for (const node of nodes) {
      if (node.type !== 'shape') continue;
      const data = (node.data || {}) as Partial<ShapeNodeData>;
      const label = typeof data.label === 'string' ? data.label : '';
      const notes = typeof data.notes === 'string' ? data.notes : '';
      const assignee = typeof data.assignee === 'string' ? data.assignee : '';
      const tags = Array.isArray(data.tags) ? data.tags.filter((t): t is string => typeof t === 'string') : [];

      if (label.toLowerCase().includes(query)) {
        matches.push({ node, matchHint: null });
      } else if (tags.some((tag) => tag.toLowerCase().includes(query))) {
        const matchedTag = tags.find((tag) => tag.toLowerCase().includes(query));
        matches.push({ node, matchHint: matchedTag ? `#${matchedTag}` : 'Tag match' });
      } else if (assignee.toLowerCase().includes(query)) {
        matches.push({ node, matchHint: `Assignee: ${assignee}` });
      } else if (notes.toLowerCase().includes(query)) {
        matches.push({ node, matchHint: 'Notes match' });
      }
    }
    setSearchResults(matches);
    setSearchActiveIndex((prev) => Math.min(prev, Math.max(0, matches.length - 1)));
  }, [searchQuery, nodes]);

  useEffect(() => {
    searchListRef.current?.querySelector('[data-search-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [searchActiveIndex]);

  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (searchContainerRef.current && !searchContainerRef.current.contains(e.target as Node)) {
        setSearchFocused(false);
        setCompactSearchOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        setTemplateOpen(false);
        setExportOpen(false);
        setZoomPresetsOpen(false);
        setSearchFocused(false);
        setCompactSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleEscape);
    };
  }, []);

  // Listen for palette-triggered Mermaid import
  useEffect(() => {
    const openMermaid = () => setMermaidOpen(true);
    const openVersions = () => {
      if (useDiagramStore.getState().projectId) setVersionsOpen(true);
      else showToast('Version history is available for cloud projects', 'warning');
    };
    window.addEventListener('nodecraft-open-mermaid', openMermaid);
    window.addEventListener('nodecraft-open-versions', openVersions);
    return () => {
      window.removeEventListener('nodecraft-open-mermaid', openMermaid);
      window.removeEventListener('nodecraft-open-versions', openVersions);
    };
  }, [showToast]);

  const handleVersionRestored = (data: any, name: string, revision: string) => {
    if (!mountedRef.current || useDiagramStore.getState().projectId !== projectId) return;
    cloudSessionRef.current = { revision, conflict: '' };
    renameSeqRef.current += 1;
    const store = useDiagramStore.getState();
    store.loadProject({ ...data, nodes: data.nodes || [], edges: data.edges || [] });
    if (projectId && name) {
      serverNameRef.current = name;
      store.setProjectDetails(projectId, name);
    }
    setSaveStatus('saved');
    // loadProject snapshots restored state as saved — correct: server file IS this state now
    setTimeout(() => {
      if (!mountedRef.current || useDiagramStore.getState().projectId !== projectId) return;
      useDiagramStore.getState().reactFlowInstance?.fitView({ duration: 400, padding: 0.15 });
    }, 60);
  };

  const handleMermaidImport = (text: string) => {
    try {
      const result = parseMermaid(text);
      if (result.nodes.length === 0) {
        showToast('Nothing to import — check the diagram syntax', 'warning');
        return;
      }
      useDiagramStore.setState({
        nodes: result.nodes,
        edges: result.edges,
        lastSavedSnapshot: null,
        fileHandle: null,
        fileName: null,
        activeCanvasId: null,
        activeFilterTag: null,
        isLocked: false,
      });
      useDiagramStore.temporal.getState().clear();
      setMermaidOpen(false);
      setTimeout(() => reactFlowInstance?.fitView({ duration: 500, padding: 0.15 }), 80);
      showToast(`Imported ${result.nodes.length} nodes · ${result.edges.length} edges from Mermaid`, 'success');
    } catch (err: any) {
      console.error('Mermaid import failed:', err);
      showToast('Failed to import Mermaid diagram', 'error');
    }
  };

  const handleNavigate = (node: RFNode) => {
    if (reactFlowInstance && typeof reactFlowInstance.setCenter === 'function') {
      const store = useDiagramStore.getState();
      const allNodes = store.nodes;
      const liveNode = allNodes.find((n) => n.id === node.id) || node;
      const targetPortalId = (liveNode.data as any)?.portalId || null;
      const switchingPortal = store.activeCanvasId !== targetPortalId;
      const absPos = getAbsolutePosition(liveNode, allNodes);
      const x = absPos.x + (liveNode.measured?.width || liveNode.width || 100) / 2;
      const y = absPos.y + (liveNode.measured?.height || liveNode.height || 80) / 2;
      reactFlowInstance.setCenter(x, y, { zoom: 1.2, duration: 800 });

      const temporal = useDiagramStore.temporal.getState();
      const wasTracking = temporal.isTracking;
      if (wasTracking) temporal.pause();
      try {
        if (switchingPortal) {
          useDiagramStore.setState({
            activeCanvasId: targetPortalId,
            nodes: allNodes.map((n) => ({ ...n, selected: n.id === liveNode.id })),
            edges: store.edges.map((e) => (e.selected ? { ...e, selected: false } : e)),
          });
        } else {
          store.selectNode(liveNode.id);
        }
      } finally {
        if (wasTracking) temporal.resume();
      }

      setSearchFocused(false);
      setCompactSearchOpen(false);
      setSearchQuery('');
      setSearchActiveIndex(0);
      searchInputRef.current?.blur();
      const rawLabel = (liveNode.data as any)?.label;
      showToast(`Centered on: ${typeof rawLabel === 'string' && rawLabel ? rawLabel : 'Unnamed shape'}`, 'success');
    } else {
      showToast('Click nodes to navigate once loaded', 'warning');
    }
  };

  const creatingNewRef = useRef(false);

  const handleNew = async () => {
    // Dirtiness check: if state is already saved to snapshot, avoid false warning;
    // otherwise check for any non-default content (multiple nodes, custom label, or connected edges).
    const hasEdges = edges.length > 0;
    const hasNonDefaultNodes = nodes.length > 1 ||
      (nodes.length === 1 && (nodes[0].data as { label?: string })?.label !== 'Start Here');

    let isDirty = false;
    if (lastSavedSnapshot) {
      const current = currentSnapshot;
      isDirty = current !== lastSavedSnapshot;
    } else {
      isDirty = hasEdges || hasNonDefaultNodes;
    }

    if (isDirty) {
      if (!confirm('Create new diagram? Any unsaved changes will be lost.')) {
        return;
      }
    }
    setMenuOpen(false);

    if (projectId) {
      if (creatingNewRef.current) return;
      creatingNewRef.current = true;
      try {
        const res = await api.post('/projects', { name: 'Untitled Diagram' });
        if (res.project && res.project.id) {
          showToast('Created new project', 'success');
          navigate(`/project/${res.project.id}`);
          return;
        }
      } catch (err: any) {
        console.error('Failed to create project:', err);
        showToast(err?.message || 'Failed to create new project', 'error');
        return;
      } finally {
        creatingNewRef.current = false;
      }
    }

    clearCanvas();
    setFileDetails(null, null);
    setProjectDetails(null, null);
  };

  const handleOpen = async () => {
    setMenuOpen(false);
    
    if (!('showOpenFilePicker' in window)) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.ncraft,.json,application/json';
      input.onchange = async (e: any) => {
        const file = e.target.files[0];
        if (!file) return;
        try {
          const text = await file.text();
          const data = parseDiagramJson(text);
          loadProject(data);
          setFileDetails(null, file.name);
          if (useDiagramStore.getState().projectId) {
            useDiagramStore.setState({ lastSavedSnapshot: null });
          }
          showToast(`Loaded ${file.name}`, 'success');
        } catch (error: any) {
          console.error(error);
          showToast(error?.message?.includes('Invalid project file') ? error.message : 'Failed to parse file', 'error');
        }
      };
      input.click();
      return;
    }

    try {
      // @ts-ignore
      const [handle] = await window.showOpenFilePicker({
        types: [{
          description: 'NodeCraft Diagram',
          accept: { 'application/json': ['.ncraft', '.json'] },
        }],
      });
      const file = await handle.getFile();
      const text = await file.text();
      const data = parseDiagramJson(text);
      
      loadProject(data);
      setFileDetails(handle, file.name);
      if (useDiagramStore.getState().projectId) {
        useDiagramStore.setState({ lastSavedSnapshot: null });
      }
      showToast(`Loaded ${file.name}`, 'success');
    } catch (error: any) {
      if (error.name !== 'AbortError') {
        console.error(error);
        showToast(error?.message?.includes('Invalid project file') ? error.message : 'Failed to open file', 'error');
      }
    }
  };

  // Monotonic save revision: lets a stale save detect that a newer save
  // started after it, so it can skip settling the status (see below).
  const saveRevisionRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      saveRevisionRef.current += 1;
    };
  }, []);

  const handleCloudSave = useCallback(async (silent = false) => {
    const cloudSession = cloudSessionRef.current;
    if (!projectId || !cloudSession.revision) return;
    if (cloudSession.conflict) {
      if (!silent) showToast(cloudSession.conflict, 'warning');
      return;
    }
    // Monotonic revision so a stale save that resolves AFTER a newer save
    // started can't clobber the newer status/snapshot (out-of-order resolves).
    const revision = ++saveRevisionRef.current;
    let request: Promise<unknown> | undefined;
    try {
      setSaveStatus('saving');
      const state = useDiagramStore.getState();
      const diagramData = getDiagramData(state);
      // Snapshot the EXACT payload being uploaded — taking it after the await
      // would mark mid-save edits as saved without uploading them.
      const snapshot = JSON.stringify(diagramData);

      const send = async () => {
        if (cloudSession.conflict) throw new ApiError(cloudSession.conflict, 409);
        try {
          const latestState = useDiagramStore.getState();
          const freshName =
            (latestState.projectId === projectId ? latestState.projectName : state.projectName) ||
            'Untitled Diagram';
          const result = await api.put<{ revision: string; name?: string }>(`/projects/${projectId}`, {
            data: diagramData,
            name: freshName,
            revision: cloudSession.revision,
          });
          cloudSession.revision = result.revision;
          if (cloudSession === cloudSessionRef.current && useDiagramStore.getState().projectId === projectId) {
            serverNameRef.current = result.name || freshName;
          }
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) cloudSession.conflict = err.message;
          throw err;
        }
      };
      // Serialize writes even if the editor unmounts and reopens the same project.
      const previous = pendingCloudSaves.get(projectId);
      request = previous ? previous.then(send, send) : send();
      pendingCloudSaves.set(projectId, request);
      await request;

      // A newer save started after this one — its outcome (and its
      // markSaved/setSaveStatus) is authoritative; don't clobber it.
      if (revision !== saveRevisionRef.current || cloudSession !== cloudSessionRef.current ||
        useDiagramStore.getState().projectId !== projectId) return;
      markSaved(snapshot);
      setSaveStatus('saved');
      if (!silent) {
        showToast('Saved to cloud', 'success');
      }
    } catch (err) {
      if (revision !== saveRevisionRef.current || cloudSession !== cloudSessionRef.current ||
        useDiagramStore.getState().projectId !== projectId) return;
      if (cloudSession.conflict) {
        setSaveStatus('conflict');
        showToast(cloudSession.conflict, 'warning');
        return;
      }
      console.error('Failed to save project:', err);
      setSaveStatus('unsaved');
      if (!silent) {
        showToast('Failed to save to cloud', 'error');
      }
    } finally {
      if (pendingCloudSaves.get(projectId) === request) pendingCloudSaves.delete(projectId);
    }
  }, [projectId, showToast, markSaved]);

  const startTitleEdit = () => {
    if (projectId && cloudSessionRef.current.conflict) {
      showToast(cloudSessionRef.current.conflict, 'warning');
      return;
    }
    titleCancelledRef.current = false;
    isEditingTitleRef.current = true;
    setTitleDraft(projectName || fileName || 'Untitled Diagram');
    setIsEditingTitle(true);
    requestAnimationFrame(() => titleInputRef.current?.select());
  };

  const cancelTitleEdit = () => {
    titleCancelledRef.current = true;
    isEditingTitleRef.current = false;
    setIsEditingTitle(false);
  };

  const commitTitleEdit = async () => {
    if (!isEditingTitleRef.current) return;
    isEditingTitleRef.current = false;
    setIsEditingTitle(false);
    if (titleCancelledRef.current) {
      titleCancelledRef.current = false;
      return;
    }

    const cleanName = titleDraft.trim().slice(0, 100);
    const currentTitle = projectName || fileName || 'Untitled Diagram';
    if (!cleanName || cleanName === currentTitle) return;

    if (!projectId) {
      setProjectDetails(null, cleanName);
      showToast('Diagram renamed', 'success');
      return;
    }

    const cloudSession = cloudSessionRef.current;
    if (cloudSession.conflict) {
      showToast(cloudSession.conflict, 'warning');
      return;
    }

    const renameSeq = ++renameSeqRef.current;
    setProjectDetails(projectId, cleanName);

    let request: Promise<unknown> | undefined;
    const sendRename = async () => {
      if (cloudSession.conflict) throw new ApiError(cloudSession.conflict, 409);
      try {
        const result = await api.put<{ message?: string; name?: string; updatedAt?: string; revision?: string }>(
          `/projects/${projectId}/rename`,
          { name: cleanName, revision: cloudSession.revision }
        );
        if (result?.revision) {
          cloudSession.revision = result.revision;
        }
        if (cloudSession === cloudSessionRef.current && useDiagramStore.getState().projectId === projectId) {
          const confirmedName = result?.name || cleanName;
          serverNameRef.current = confirmedName;
          if (renameSeq === renameSeqRef.current && result?.name) {
            setProjectDetails(projectId, result.name);
          }
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          cloudSession.conflict = err.message;
        }
        throw err;
      }
    };

    const previous = pendingCloudSaves.get(projectId);
    request = previous ? previous.then(sendRename, sendRename) : sendRename();
    pendingCloudSaves.set(projectId, request);
    try {
      await request;
      if (cloudSession === cloudSessionRef.current && useDiagramStore.getState().projectId === projectId) {
        showToast('Project renamed', 'success');
      }
    } catch (err) {
      if (cloudSession === cloudSessionRef.current && useDiagramStore.getState().projectId === projectId) {
        if (renameSeq === renameSeqRef.current) {
          setProjectDetails(projectId, serverNameRef.current);
        }
        if (cloudSession.conflict) {
          setSaveStatus('conflict');
          showToast(cloudSession.conflict, 'warning');
        } else {
          showToast(err instanceof Error ? err.message : 'Failed to rename project', 'error');
        }
      }
    } finally {
      if (pendingCloudSaves.get(projectId) === request) pendingCloudSaves.delete(projectId);
    }
  };

  const navigatingDashboardRef = useRef(false);

  const handleBackToDashboard = useCallback(async () => {
    if (navigatingDashboardRef.current) return;
    if (!projectId) {
      navigate('/dashboard');
      return;
    }

    const cloudSession = cloudSessionRef.current;
    const isDirtyNow = () => {
      const state = useDiagramStore.getState();
      if (state.projectId !== projectId) return false;
      const snapshot = JSON.stringify(getDiagramData(state));
      return state.lastSavedSnapshot !== snapshot;
    };

    if (cloudSession.conflict) {
      if (!window.confirm('You have unsaved changes and a cloud conflict. Return to Dashboard anyway? Your unsaved edits will be lost.')) {
        return;
      }
      navigate('/dashboard');
      return;
    }

    if (!isDirtyNow() && !pendingCloudSaves.has(projectId)) {
      navigate('/dashboard');
      return;
    }

    navigatingDashboardRef.current = true;
    try {
      const inflight = pendingCloudSaves.get(projectId);
      if (inflight) {
        try { await inflight; } catch {}
      }
      if (!mountedRef.current || useDiagramStore.getState().projectId !== projectId) return;
      if (!cloudSession.conflict && isDirtyNow()) {
        await handleCloudSave(true);
      }
      if (!mountedRef.current || useDiagramStore.getState().projectId !== projectId) return;
      if (cloudSession.conflict || isDirtyNow()) {
        if (!window.confirm('Failed to save changes to cloud. Return to Dashboard anyway? Your unsaved edits will be lost.')) {
          return;
        }
      }
      navigate('/dashboard');
    } finally {
      navigatingDashboardRef.current = false;
    }
  }, [projectId, navigate, handleCloudSave]);

  useEffect(() => {
    const save = () => {
      if (projectId) void handleCloudSave();
      else showToast('No cloud project open', 'warning');
    };
    const goDashboard = () => { void handleBackToDashboard(); };
    window.addEventListener('nodecraft-save-cloud', save);
    window.addEventListener('nodecraft-go-dashboard', goDashboard);
    return () => {
      window.removeEventListener('nodecraft-save-cloud', save);
      window.removeEventListener('nodecraft-go-dashboard', goDashboard);
    };
  }, [projectId, handleCloudSave, handleBackToDashboard, showToast]);

  // 3-second debounced auto-save effect — skip when no actual edits since last save/load
  useEffect(() => {
    if (!projectId || cloudSessionRef.current.conflict) return;
    if (lastSavedSnapshot && currentSnapshot === lastSavedSnapshot) {
      setSaveStatus('saved');
      return;
    }
    setSaveStatus('unsaved');
    const timer = setTimeout(() => {
      handleCloudSave(true);
    }, 3000);

    return () => clearTimeout(timer);
  }, [currentSnapshot, projectId, handleCloudSave, lastSavedSnapshot]);

  const saveToFileHandle = async (handle: FileSystemFileHandle) => {
    let writable: FileSystemWritableFileStream | undefined;
    try {
      writable = await handle.createWritable();
      const { nodes, edges, theme, snapToGrid, gridSize, boardNotes, gridType, canvasColor } = useDiagramStore.getState();
      const data = { nodes, edges, theme, snapToGrid, gridSize, boardNotes, gridType, canvasColor };
      await writable.write(JSON.stringify(data, null, 2));
      await writable.close();
      return true;
    } catch (error) {
      console.error(error);
      if (writable && typeof writable.abort === 'function') {
        try { await writable.abort(); } catch {}
      }
      return false;
    }
  };

  const handleSave = async () => {
    setMenuOpen(false);
    if (projectId) {
      await handleCloudSave(false);
      return;
    }
    if (fileHandle && typeof fileHandle.createWritable === 'function') {
      const success = await saveToFileHandle(fileHandle);
      if (success) {
        showToast('Project saved', 'success');
      } else {
        handleSaveAs();
      }
    } else {
      handleSaveAs();
    }
  };

  const fallbackDownload = () => {
    // Read ALL state from the store at call time — closure values captured at
    // render time would be stale if the user changed settings (theme, gridSize, etc.)
    // after this component rendered but before clicking save.
    const state = useDiagramStore.getState();
    const data = {
      nodes: state.nodes,
      edges: state.edges,
      theme: state.theme,
      snapToGrid: state.snapToGrid,
      gridSize: state.gridSize,
      boardNotes: state.boardNotes,
      gridType: state.gridType,
      canvasColor: state.canvasColor,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName || 'Untitled Diagram.ncraft';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Project downloaded', 'success');
  };

  const handleSaveAs = async () => {
    setMenuOpen(false);
    
    if (!('showSaveFilePicker' in window)) {
      fallbackDownload();
      return;
    }

    try {
      // @ts-ignore
      const handle = await window.showSaveFilePicker({
        suggestedName: fileName || 'Untitled Diagram.ncraft',
        types: [{
          description: 'NodeCraft Diagram',
          accept: { 'application/json': ['.ncraft'] },
        }],
      });
      
      const success = await saveToFileHandle(handle);
      if (success) {
        const file = await handle.getFile();
        setFileDetails(handle, file.name);
        showToast(`Saved as ${file.name}`, 'success');
      } else {
        fallbackDownload();
      }
    } catch (error: any) {
      if (error.name !== 'AbortError') {
        console.error(error);
        fallbackDownload();
      }
    }
  };

  const handleExport = async (format: 'png' | 'svg', svgBackground: SvgBackgroundMode = 'transparent') => {
    const state = useDiagramStore.getState();
    const scoped = filterDiagramForCanvas(state.nodes, state.edges, state.activeCanvasId);
    if (scoped.nodes.length === 0) {
      showToast('No content to export', 'warning');
      return;
    }

    setExportOpen(false);

    const getFilename = (ext: string) => {
      const name = (state.projectName || state.fileName || 'nodecraft-diagram').replace(/[^a-zA-Z0-9_-]/g, '_').substring(0, 100) || 'nodecraft-diagram';
      return `${name}.${ext}`;
    };

    if (format === 'svg') {
      try {
        const svgContent = exportToSVG(scoped.nodes, scoped.edges, buildSvgExportOptions(svgBackground));
        downloadSVG(svgContent, getFilename('svg'));
        showToast(
          svgBackground === 'white'
            ? 'Diagram exported as SVG (white background)'
            : 'Diagram exported as SVG (transparent)',
          'success'
        );
      } catch (error) {
        console.error('Error exporting SVG:', error);
        showToast('Failed to export SVG', 'error');
      }
      return;
    }
    
    if (format === 'png') {
      try {
        const backgroundColor = state.canvasColor || (state.theme === 'dark' ? '#0f172a' : '#f8fafc');
        const result = await exportNodesToPng(scoped.nodes, { backgroundColor });
        if (!result.ok) {
          if (result.reason === 'no-viewport') {
            showToast('Canvas not ready — try again', 'warning');
          } else {
            console.error('Error exporting PNG:', result.error);
            showToast('Failed to export diagram', 'error');
          }
          return;
        }
        downloadDataUrl(result.dataUrl, getFilename('png'));
        showToast(
          result.pixelRatio < 1
            ? 'Exported PNG (downscaled to fit large diagram)'
            : 'Diagram exported as PNG',
          'success'
        );
      } catch (err) {
        console.error('Error exporting PNG:', err);
        showToast('Failed to export diagram', 'error');
      }
    }
  };

  const handleCopySvg = async () => {
    const state = useDiagramStore.getState();
    const scoped = filterDiagramForCanvas(state.nodes, state.edges, state.activeCanvasId);
    if (scoped.nodes.length === 0) {
      showToast('No content to copy', 'warning');
      return;
    }
    setExportOpen(false);
    try {
      const svgContent = exportToSVG(scoped.nodes, scoped.edges, buildSvgExportOptions('transparent'));
      await copySvgToClipboard(svgContent);
      showToast('Copied SVG to clipboard', 'success');
    } catch (error) {
      console.error('Error copying SVG:', error);
      showToast('Failed to copy SVG to clipboard', 'error');
    }
  };

  const handleCopyPng = async () => {
    const state = useDiagramStore.getState();
    const scoped = filterDiagramForCanvas(state.nodes, state.edges, state.activeCanvasId);
    if (scoped.nodes.length === 0) {
      showToast('No content to copy', 'warning');
      return;
    }
    setExportOpen(false);
    try {
      const backgroundColor = state.canvasColor || (state.theme === 'dark' ? '#0f172a' : '#f8fafc');
      const result = await exportNodesToPng(scoped.nodes, { backgroundColor });
      if (!result.ok) {
        showToast(result.reason === 'no-viewport' ? 'Canvas not ready — try again' : 'Failed to copy PNG', 'warning');
        return;
      }
      await copyPngToClipboard(result.dataUrl);
      showToast('Copied PNG to clipboard', 'success');
    } catch (error) {
      console.error('Error copying PNG:', error);
      showToast('Failed to copy PNG to clipboard', 'error');
    }
  };

  const handleCopyMermaid = async () => {
    const state = useDiagramStore.getState();
    const scoped = filterDiagramForCanvas(state.nodes, state.edges, state.activeCanvasId);
    if (scoped.nodes.length === 0) {
      showToast('No content to export', 'warning');
      return;
    }
    setExportOpen(false);
    try {
      const mermaidText = exportToMermaid(state.nodes, state.edges, state.activeCanvasId);
      if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard API unavailable');
      }
      await navigator.clipboard.writeText(mermaidText);
      showToast('Copied Mermaid syntax to clipboard', 'success');
    } catch (error) {
      console.error('Error copying Mermaid:', error);
      showToast('Failed to copy Mermaid syntax', 'error');
    }
  };

  const handleFitSelection = () => {
    const state = useDiagramStore.getState();
    const selectedActive = state.nodes.filter((n) => {
      if (!n.selected) return false;
      const portalId = (n.data as { portalId?: string } | undefined)?.portalId;
      return state.activeCanvasId ? portalId === state.activeCanvasId : !portalId;
    });
    if (selectedActive.length === 0) {
      showToast('Select at least one node to fit selection', 'info');
      return;
    }
    reactFlowInstance?.fitView({ nodes: selectedActive, duration: 350, padding: 0.25 });
  };

  const handleExportJSON = () => {
    try {
      const state = useDiagramStore.getState();
      const projectData = {
        version: '1.0.0',
        nodes: state.nodes,
        edges: state.edges,
        theme: state.theme,
        snapToGrid: state.snapToGrid,
        gridSize: state.gridSize,
        boardNotes: state.boardNotes,
        gridType: state.gridType,
        canvasColor: state.canvasColor,
      };
      
      const jsonString = JSON.stringify(projectData, null, 2);
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      
      const link = document.createElement('a');
      link.href = url;
      const baseName = (projectName || fileName || 'nodecraft-project').replace(/\.json$/, '');
      link.download = `${baseName}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('Project exported as JSON successfully', 'success');
      setExportOpen(false);
    } catch (error) {
      console.error('Error exporting JSON project:', error);
      showToast('Failed to export JSON project', 'error');
    }
  };

  const handleImportJSON = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const projectData = parseDiagramJson(text);
        loadProject(projectData);
        setFileDetails(null, file.name);
        useDiagramStore.setState({ lastSavedSnapshot: null });
        showToast(`Successfully imported project: ${file.name}`, 'success');
      } catch (error: any) {
        showToast(`Import failed: ${error.message || 'Invalid JSON'}`, 'error');
      }
    };
    input.click();
    setMenuOpen(false);
  };

  const handleClear = () => {
    if (useDiagramStore.getState().isLocked) {
      showToast('Canvas is locked', 'warning');
      return;
    }
    if (nodes.length === 0) {
      showToast('Canvas is already empty', 'info');
      return;
    }
    if (!window.confirm('Are you sure you want to clear the canvas? This will permanently delete all nodes and edges.')) {
      return;
    }
    clearCanvas();
    // clearCanvas already resets transient state (activeCanvasId, presentationMode, etc.)
    // but we also need to clear file details so the “Saved” badge disappears.
    setFileDetails(null, null);
    showToast('Canvas cleared', 'success');
  };

  const handleZoomClick = () => {
    setZoomEditing(true);
    setZoomInput(Math.round(zoom * 100).toString());
  };

  const handleZoomSubmit = () => {
    const match = /^\s*(\d+)\s*%?\s*$/.exec(zoomInput);
    const val = match ? Number(match[1]) : NaN;
    if (!isNaN(val) && val >= 10 && val <= 400) {
      if (reactFlowInstance) {
        reactFlowInstance.zoomTo(val / 100, { duration: 300 });
      }
    }
    setZoomEditing(false);
  };
  const handlersRef = useRef({ handleNew, handleOpen, handleSave, handleSaveAs });
  useEffect(() => {
    handlersRef.current = { handleNew, handleOpen, handleSave, handleSaveAs };
  });

  useEffect(() => {
    if (presentationMode) return;
    const handleFileShortcuts = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement) {
        if (
          e.target.tagName === 'INPUT' ||
          e.target.tagName === 'TEXTAREA' ||
          e.target.tagName === 'SELECT' ||
          e.target.isContentEditable
        ) {
          return;
        }
      }

      const isMod = e.ctrlKey || e.metaKey;

      if (isMod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (e.shiftKey) {
          handlersRef.current.handleSaveAs();
        } else {
          handlersRef.current.handleSave();
        }
      } else if (isMod && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        handlersRef.current.handleOpen();
      } else if (isMod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        handlersRef.current.handleNew();
      }
    };

    window.addEventListener('keydown', handleFileShortcuts);
    return () => window.removeEventListener('keydown', handleFileShortcuts);
  }, [presentationMode]);
  const btnClass = "p-1.5 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800 hover:text-gray-700 dark:hover:text-gray-200 rounded-md transition-all active:scale-95 shrink-0";
  const textBtnClass = "flex items-center gap-1 px-1.5 xl:px-2 py-1.5 text-xs font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-md transition-all active:scale-95 shrink-0";

  if (presentationMode) return null;

  const displayTitle = projectName || fileName || 'Untitled Diagram';
  const activePortalNode = activeCanvasId ? nodes.find((n) => n.id === activeCanvasId) : undefined;
  const activePortalName = activePortalNode
    ? (((activePortalNode.data as { label?: string } | undefined)?.label || '').trim() || 'Portal')
    : null;

  return (
    <nav className="h-11 border-b border-gray-200/80 dark:border-gray-800/80 bg-white/90 dark:bg-slate-900/90 backdrop-blur-sm flex items-center justify-between gap-2 px-2.5 z-50 relative">
      {/* Left Section */}
      <div className="flex items-center gap-1 min-w-0 flex-1">
        {/* Dashboard Navigation */}
        <button
          onClick={() => void handleBackToDashboard()}
          className="flex items-center gap-1 px-1.5 py-1 text-xs font-semibold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-slate-800 rounded-lg transition-colors shrink-0"
          title="Back to Dashboard"
          aria-label="Dashboard"
        >
          <ArrowLeft size={14} className="text-blue-500" />
          <span className="hidden 2xl:inline">Dashboard</span>
        </button>

        <div className="text-gray-300 dark:text-gray-600 text-xs hidden 2xl:block">/</div>

        {/* Project Title & Badge */}
        <div className="flex items-center gap-1.5 px-0.5 py-0.5 min-w-0">
          <div className="text-xs font-medium text-gray-700 dark:text-gray-300 flex items-center min-w-0">
            {isEditingTitle ? (
              <input
                ref={titleInputRef}
                type="text"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void commitTitleEdit()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    void commitTitleEdit();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    cancelTitleEdit();
                  }
                }}
                aria-label="Project name"
                maxLength={100}
                autoFocus
                className="text-xs font-semibold bg-white dark:bg-slate-800 border border-blue-400 dark:border-blue-500 rounded px-1.5 py-0.5 outline-none text-gray-900 dark:text-gray-100 w-28 xl:w-36 focus:ring-2 focus:ring-blue-500/20"
              />
            ) : (
              <button
                type="button"
                onClick={startTitleEdit}
                aria-label="Rename project"
                title={`Click to rename: ${displayTitle}`}
                className="truncate font-semibold text-left hover:text-blue-600 dark:hover:text-blue-400 hover:bg-gray-100 dark:hover:bg-slate-800 px-1.5 py-0.5 -mx-0.5 rounded transition-colors cursor-text min-w-0 max-w-[100px] xl:max-w-[140px] 2xl:max-w-[200px]"
              >
                <span className="truncate block">{displayTitle}</span>
              </button>
            )}
            {projectId ? (
              saveStatus === 'saving' ? (
                <span className="ml-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] bg-blue-50 dark:bg-blue-950/40 text-blue-600 dark:text-blue-400 border border-blue-100 dark:border-blue-800/40 font-semibold shrink-0">
                  <span className="w-1 h-1 bg-blue-500 rounded-full animate-ping" />
                  Saving...
                </span>
              ) : saveStatus === 'saved' ? (
                <span className="ml-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-400 border border-emerald-100 dark:border-emerald-800/40 font-semibold shrink-0">
                  <span className="w-1 h-1 bg-emerald-500 rounded-full animate-pulse" />
                  Cloud Saved
                </span>
              ) : (
                <span className="ml-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] bg-amber-50 dark:bg-amber-950/30 text-amber-600 dark:text-amber-400 border border-amber-100 dark:border-amber-800/40 font-semibold shrink-0">
                  <span className="w-1 h-1 bg-amber-500 rounded-full" />
                  {saveStatus === 'conflict' ? 'Cloud changed' : 'Unsaved'}
                </span>
              )
            ) : fileHandle ? (
              <span className="ml-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-400 border border-emerald-100 dark:border-emerald-800/40 font-semibold shrink-0">
                <span className="w-1 h-1 bg-emerald-500 rounded-full animate-pulse" />
                Saved
              </span>
            ) : (
              <span className="ml-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[9px] bg-amber-50 dark:bg-amber-950/30 text-amber-600 dark:text-amber-400 border border-amber-100 dark:border-amber-800/40 font-semibold shrink-0">
                <span className="w-1 h-1 bg-amber-500 rounded-full animate-pulse" />
                Local Draft
              </span>
            )}
          </div>
          {/* Node/Edge Counter */}
          <span className="hidden xl:inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-mono text-gray-400 dark:text-gray-500 bg-gray-50 dark:bg-slate-800 border border-gray-100 dark:border-gray-800 shrink-0">
            {nodes.length}N · {edges.length}E
          </span>
          {/* Active Portal Badge */}
          {activePortalName && (
            <span
              data-testid="active-portal-badge"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-orange-50 dark:bg-orange-950/30 text-orange-600 dark:text-orange-400 border border-orange-200/70 dark:border-orange-800/40 max-w-[84px] 2xl:max-w-[120px] min-w-0 shrink"
              title={`Active portal: ${activePortalName}`}
            >
              <Locate size={10} className="shrink-0" />
              <span className="truncate">{activePortalName}</span>
            </span>
          )}
        </div>

        <div className="w-px h-4 bg-gray-200 dark:bg-gray-700/50 mx-0.5 hidden 2xl:block shrink-0" />

        {/* File Menu */}
        <div className="relative shrink-0" ref={menuRef}>
          <button
            onClick={() => { setMenuOpen(!menuOpen); setTemplateOpen(false); setExportOpen(false); setZoomPresetsOpen(false); }}
            className={textBtnClass}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
          >
            File
            <ChevronDown size={11} className={`opacity-60 transition-transform ${menuOpen ? 'rotate-180' : ''}`} />
          </button>

          {menuOpen && (
            <div className="absolute top-full left-0 mt-1.5 w-56 bg-white dark:bg-slate-800 rounded-xl border border-gray-200/80 dark:border-gray-700/50 shadow-xl py-1 z-[100] animate-dropdown-in">
              <button onClick={handleNew} className="w-full text-left px-3 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700/50 flex items-center justify-between transition-colors rounded-lg mx-0">
                <span className="flex items-center gap-2.5"><FilePlus size={14} className="text-gray-400" />New</span>
                <kbd className="text-[10px] text-gray-400 dark:text-gray-500 font-mono bg-gray-100 dark:bg-slate-700 px-1.5 py-0.5 rounded">{isMac ? '⌘N' : 'Ctrl+N'}</kbd>
              </button>
              <button onClick={handleOpen} className="w-full text-left px-3 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700/50 flex items-center justify-between transition-colors rounded-lg mx-0">
                <span className="flex items-center gap-2.5"><FolderOpen size={14} className="text-gray-400" />Open...</span>
                <kbd className="text-[10px] text-gray-400 dark:text-gray-500 font-mono bg-gray-100 dark:bg-slate-700 px-1.5 py-0.5 rounded">{isMac ? '⌘O' : 'Ctrl+O'}</kbd>
              </button>
              <button onClick={handleImportJSON} className="w-full text-left px-3 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700/50 flex items-center gap-2.5 transition-colors rounded-lg mx-0">
                <FolderOpen size={14} className="text-blue-500" />Import JSON...
              </button>
              <button onClick={() => { setMermaidOpen(true); setMenuOpen(false); }} className="w-full text-left px-3 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700/50 flex items-center gap-2.5 transition-colors rounded-lg mx-0">
                <GitBranch size={14} className="text-violet-500" />Import Mermaid...
              </button>
              <div className="h-px bg-gray-100 dark:bg-gray-700/50 my-1 mx-2" />
              <button onClick={handleSave} className="w-full text-left px-3 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700/50 flex items-center justify-between transition-colors rounded-lg mx-0">
                <span className="flex items-center gap-2.5"><Save size={14} className="text-gray-400" />Save</span>
                <kbd className="text-[10px] text-gray-400 dark:text-gray-500 font-mono bg-gray-100 dark:bg-slate-700 px-1.5 py-0.5 rounded">{isMac ? '⌘S' : 'Ctrl+S'}</kbd>
              </button>
              <button onClick={handleSaveAs} className="w-full text-left px-3 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700/50 flex items-center justify-between transition-colors rounded-lg mx-0">
                <span className="flex items-center gap-2.5"><Save size={14} className="text-gray-400" />Save As...</span>
                <kbd className="text-[10px] text-gray-400 dark:text-gray-500 font-mono bg-gray-100 dark:bg-slate-700 px-1.5 py-0.5 rounded">{isMac ? '⇧⌘S' : 'Ctrl+Shift+S'}</kbd>
              </button>
              {projectId && (
                <button onClick={() => { setVersionsOpen(true); setMenuOpen(false); }} className="w-full text-left px-3 py-2 text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700/50 flex items-center gap-2.5 transition-colors rounded-lg mx-0">
                  <History size={14} className="text-blue-500" />Version History...
                </button>
              )}
            </div>
          )}
        </div>

        <div className="w-px h-4 bg-gray-200 dark:bg-gray-700/50 mx-0.5 hidden 2xl:block shrink-0" />

        {/* Save Quick */}
        <button onClick={handleSave} className={textBtnClass} title="Save (Ctrl+S)" aria-label="Save">
          <Save size={14} className="text-blue-500" />
          <span className="hidden 2xl:inline">Save</span>
        </button>

        <div className="w-px h-4 bg-gray-200 dark:bg-gray-700/50 mx-0.5 hidden 2xl:block shrink-0" />

        {/* Undo / Redo */}
        <button
          onClick={() => {
            if (!canUndo || useDiagramStore.getState().isLocked) {
              if (useDiagramStore.getState().isLocked) showToast('Canvas is locked', 'warning');
              return;
            }
            useDiagramStore.temporal.getState().undo();
            showToast('Undo', 'info');
          }}
          disabled={!canUndo || isLocked}
          className={`${btnClass} disabled:opacity-40 disabled:cursor-not-allowed`}
          title="Undo (Ctrl+Z)"
          aria-label="Undo"
        >
          <Undo2 size={14} />
        </button>
        <button
          onClick={() => {
            if (!canRedo || useDiagramStore.getState().isLocked) {
              if (useDiagramStore.getState().isLocked) showToast('Canvas is locked', 'warning');
              return;
            }
            useDiagramStore.temporal.getState().redo();
            showToast('Redo (Ctrl+Shift+Z)', 'info');
          }}
          disabled={!canRedo || isLocked}
          className={`${btnClass} disabled:opacity-40 disabled:cursor-not-allowed`}
          title="Redo (Ctrl+Shift+Z)"
          aria-label="Redo"
        >
          <Redo2 size={14} />
        </button>

        <div className="w-px h-4 bg-gray-200 dark:bg-gray-700/50 mx-0.5 hidden 2xl:block shrink-0" />

        {/* Shake to Align */}
        <button
          onClick={() => {
            if (useDiagramStore.getState().isLocked) { showToast('Canvas is locked', 'warning'); return; }
            triggerShakeToAlign();
            showToast('Shook nodes into alignment!', 'success');
          }}
          disabled={isLocked}
          className={`${textBtnClass} disabled:opacity-40 disabled:cursor-not-allowed`}
          title="Auto-arrange nodes"
          aria-label="Auto-arrange nodes"
        >
          <Sparkles size={14} className="text-amber-500" />
          <span className="hidden 2xl:inline">Align</span>
        </button>
      </div>

      {/* Center Section */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Tag Filter */}
        {uniqueTags.length > 0 && (
          <select
            value={activeFilterTag || ''}
            onChange={(e) => setActiveFilterTag(e.target.value || null)}
            className="text-[11px] max-w-[88px] xl:max-w-[110px] bg-gray-50 dark:bg-slate-800 border border-gray-200/80 dark:border-gray-700/50 rounded-lg px-1.5 py-1 outline-none text-gray-600 dark:text-gray-300 font-medium hover:border-gray-300 dark:hover:border-gray-600 transition-colors cursor-pointer"
          >
            <option value="">All Tags</option>
            {uniqueTags.map((tag) => (
              <option key={tag} value={tag}>🏷️ {tag}</option>
            ))}
          </select>
        )}

        {/* Compact Search Toggle */}
        {!compactSearchOpen && (
          <button
            type="button"
            onClick={() => {
              setCompactSearchOpen(true);
              setSearchFocused(true);
              requestAnimationFrame(() => searchInputRef.current?.focus());
            }}
            className={`md:hidden ${btnClass}`}
            title="Search nodes"
            aria-label="Search nodes"
          >
            <Search size={14} />
          </button>
        )}

        {/* Search */}
        <div
          className={
            compactSearchOpen
              ? 'fixed top-12 left-3 right-3 z-[60] bg-white dark:bg-slate-900 p-1.5 rounded-xl shadow-xl border border-gray-200 dark:border-gray-700 md:static md:block md:bg-transparent md:p-0 md:rounded-none md:shadow-none md:border-0'
              : 'relative hidden md:block'
          }
          ref={searchContainerRef}
        >
          <div className="relative">
            <div className={`relative flex items-center bg-gray-50 dark:bg-slate-800 border rounded-lg px-2 py-1 transition-all duration-200 ${compactSearchOpen ? 'w-full md:w-28 xl:w-36 2xl:w-48' : 'w-28 xl:w-36 2xl:w-48'} ${searchFocused ? 'xl:w-40 2xl:w-56 ring-2 ring-blue-500/20 border-blue-400 dark:border-blue-500' : 'border-gray-200/80 dark:border-gray-700/50 hover:border-gray-300 dark:hover:border-gray-600'}`}>
              <Search size={13} className="text-gray-400 dark:text-gray-500 mr-2 shrink-0" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchFocused(true);
                  setSearchActiveIndex(0);
                }}
                onFocus={() => setSearchFocused(true)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    if (searchResults.length > 0) {
                      e.preventDefault();
                      setSearchFocused(true);
                      setSearchActiveIndex((i) => (i + 1) % searchResults.length);
                    }
                  } else if (e.key === 'ArrowUp') {
                    if (searchResults.length > 0) {
                      e.preventDefault();
                      setSearchFocused(true);
                      setSearchActiveIndex((i) => (i - 1 + searchResults.length) % searchResults.length);
                    }
                  } else if (e.key === 'Enter') {
                    if (searchFocused && searchResults.length > 0) {
                      e.preventDefault();
                      const chosen = searchResults[searchActiveIndex] || searchResults[0];
                      if (chosen) handleNavigate(chosen.node);
                    }
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setSearchFocused(false);
                    setCompactSearchOpen(false);
                    e.currentTarget.blur();
                  }
                }}
                placeholder="Search nodes..."
                className="text-xs bg-transparent border-none outline-none text-gray-900 dark:text-gray-100 placeholder-gray-400 dark:placeholder-gray-500 w-full"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => { setSearchQuery(''); setSearchActiveIndex(0); }}
                  className="text-[10px] font-bold text-gray-400 hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300 ml-1.5 shrink-0"
                  aria-label="Clear search"
                >
                  ✕
                </button>
              )}
            </div>
            
            {searchFocused && searchResults.length > 0 && (
              <div ref={searchListRef} className="absolute top-full left-0 right-0 mt-1 max-h-56 overflow-y-auto bg-white dark:bg-slate-800 border border-gray-200/80 dark:border-gray-700/50 rounded-xl shadow-xl z-50 py-1 animate-dropdown-in">
                {searchResults.map(({ node, matchHint }, idx) => {
                  const rawLabel = (node.data as any)?.label;
                  const labelText = typeof rawLabel === 'string' && rawLabel ? rawLabel : 'Unnamed shape';
                  const shapeType = (node.data as any)?.shapeType || 'rectangle';
                  const isActive = idx === searchActiveIndex;
                  return (
                    <button
                      key={node.id}
                      type="button"
                      data-search-active={isActive}
                      onMouseEnter={() => setSearchActiveIndex(idx)}
                      onClick={() => handleNavigate(node)}
                      className={`w-full text-left px-3 py-1.5 transition-colors flex items-center gap-3 rounded-lg mx-0 ${
                        isActive ? 'bg-blue-50 dark:bg-blue-900/30' : 'hover:bg-gray-50 dark:hover:bg-slate-700/50'
                      }`}
                    >
                      <div className="w-2 h-2 rounded-full bg-blue-400 shrink-0" />
                      <div className="flex flex-col min-w-0 flex-1">
                        <span className="text-xs font-medium text-gray-800 dark:text-gray-200 truncate">{labelText}</span>
                        <span className="text-[10px] text-gray-400 dark:text-gray-500 capitalize truncate">
                          {shapeType}{matchHint ? ` · ${matchHint}` : ''}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {searchFocused && searchQuery.trim() && searchResults.length === 0 && (
              <div className="absolute top-full left-0 right-0 mt-1 bg-white dark:bg-slate-800 border border-gray-200/80 dark:border-gray-700/50 rounded-xl shadow-xl z-50 py-3 text-center text-xs text-gray-400 dark:text-gray-500 animate-dropdown-in">
                No matching shapes found
              </div>
            )}
          </div>
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center bg-gray-50 dark:bg-slate-800/80 rounded-lg border border-gray-200/80 dark:border-gray-700/50 p-0.5 gap-0.5">
          <button onClick={() => reactFlowInstance?.zoomOut({ duration: 300 })} className={btnClass} title="Zoom Out">
            <ZoomOut size={14} />
          </button>
          {zoomEditing ? (
            <input
              autoFocus
              value={zoomInput}
              onChange={(e) => setZoomInput(e.target.value)}
              onBlur={handleZoomSubmit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleZoomSubmit();
                else if (e.key === 'Escape') setZoomEditing(false);
              }}
              className="w-12 text-xs text-center font-mono font-semibold bg-white dark:bg-slate-700 border border-blue-300 dark:border-blue-600 rounded-md py-0.5 outline-none text-gray-700 dark:text-gray-200"
            />
          ) : (
            <button onClick={handleZoomClick} className="text-[11px] text-gray-500 dark:text-gray-400 min-w-[44px] text-center font-mono font-semibold hover:text-gray-700 dark:hover:text-gray-200 hover:bg-white dark:hover:bg-slate-700 rounded-md py-0.5 transition-colors" title="Click to set zoom">
              {Math.round(zoom * 100)}%
            </button>
          )}
          <div className="relative" ref={zoomPresetsRef}>
            <button
              type="button"
              onClick={() => {
                setZoomPresetsOpen(!zoomPresetsOpen);
                setMenuOpen(false);
                setTemplateOpen(false);
                setExportOpen(false);
              }}
              className="p-1 text-gray-400 dark:text-gray-500 hover:bg-white dark:hover:bg-slate-700 hover:text-gray-700 dark:hover:text-gray-200 rounded transition-colors"
              title="Zoom presets"
              aria-label="Zoom presets"
              aria-expanded={zoomPresetsOpen}
              aria-haspopup="menu"
            >
              <ChevronDown size={11} className={`transition-transform ${zoomPresetsOpen ? 'rotate-180' : ''}`} />
            </button>
            {zoomPresetsOpen && (
              <div className="absolute left-1/2 -translate-x-1/2 top-full mt-1.5 w-40 bg-white dark:bg-slate-800 rounded-xl border border-gray-200/80 dark:border-gray-700/50 shadow-xl py-1 z-50 animate-dropdown-in">
                {[50, 100, 150, 200].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => {
                      reactFlowInstance?.zoomTo(pct / 100, { duration: 300 });
                      setZoomPresetsOpen(false);
                    }}
                    className={`w-full text-left px-3 py-1.5 text-xs flex items-center justify-between hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors ${
                      Math.round(zoom * 100) === pct
                        ? 'text-blue-600 dark:text-blue-400 font-semibold'
                        : 'text-gray-700 dark:text-gray-200'
                    }`}
                  >
                    <span>{pct}%</span>
                    {pct === 100 && <kbd className="text-[10px] font-mono text-gray-400">{isMac ? '⌘0' : 'Ctrl+0'}</kbd>}
                  </button>
                ))}
                <div className="h-px bg-gray-100 dark:bg-gray-700/50 my-1 mx-2" />
                <button
                  type="button"
                  onClick={() => {
                    reactFlowInstance?.fitView({ duration: 400, padding: 0.2 });
                    setZoomPresetsOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 text-xs text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-slate-700/50 flex items-center justify-between transition-colors"
                >
                  <span>Fit to Screen</span>
                  <kbd className="text-[10px] font-mono text-gray-400">F</kbd>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleFitSelection();
                    setZoomPresetsOpen(false);
                  }}
                  className="w-full text-left px-3 py-1.5 text-xs text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-slate-700/50 flex items-center justify-between transition-colors"
                >
                  <span>Fit Selection</span>
                  <kbd className="text-[10px] font-mono text-gray-400">⇧2</kbd>
                </button>
              </div>
            )}
          </div>
          <button onClick={() => reactFlowInstance?.zoomIn({ duration: 300 })} className={btnClass} title="Zoom In">
            <ZoomIn size={14} />
          </button>
          <div className="w-px h-4 bg-gray-200 dark:bg-gray-700/50" />
          <button onClick={() => reactFlowInstance?.fitView({ duration: 400 })} className={btnClass} title="Fit to Screen">
            <Maximize size={13} />
          </button>
          <div className="w-px h-4 bg-gray-200 dark:bg-gray-700/50" />
          <button
            onClick={() => { setIsLocked(!isLocked); showToast(isLocked ? 'Canvas unlocked' : 'Canvas locked (read-only)', 'info'); }}
            className={`p-1.5 rounded-md transition-all active:scale-95 ${isLocked ? 'text-amber-500 bg-amber-50 dark:bg-amber-950/20' : 'text-gray-400 hover:bg-white dark:hover:bg-slate-700 hover:text-gray-600 dark:hover:text-gray-300'}`}
            title={isLocked ? "Unlock Canvas" : "Lock Canvas"}
          >
            {isLocked ? <Lock size={13} /> : <Unlock size={13} />}
          </button>
        </div>
      </div>

      {/* Right Section */}
      <div className="flex items-center gap-0.5 shrink-0">
        {/* Templates */}
        <div className="relative shrink-0" ref={templateRef}>
          <button
            onClick={() => { setTemplateOpen(!templateOpen); setMenuOpen(false); setExportOpen(false); setZoomPresetsOpen(false); }}
            className={textBtnClass}
            aria-expanded={templateOpen}
            aria-haspopup="menu"
            aria-label="Templates"
            title="Templates"
          >
            <LayoutTemplate size={14} className="text-violet-500" />
            <span className="hidden 2xl:inline">Templates</span>
            <ChevronDown size={11} className={`opacity-60 transition-transform ${templateOpen ? 'rotate-180' : ''}`} />
          </button>
          {templateOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-60 bg-white dark:bg-slate-800 rounded-xl border border-gray-200/80 dark:border-gray-700/50 shadow-xl z-50 py-1.5 animate-dropdown-in">
              <div className="px-3 pb-1.5 pt-0.5">
                <span className="text-[10px] font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">Start from a template</span>
              </div>
              <button onClick={() => { loadTemplate('mindmap'); setTemplateOpen(false); showToast('Loaded Mind Map template', 'success'); }} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2">
                  <span className="text-base">🧠</span>
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Mind Map Concept</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Brainstorm with radiating branches</div>
                  </div>
                </div>
              </button>
              <button onClick={() => { loadTemplate('flowchart'); setTemplateOpen(false); showToast('Loaded Flowchart template', 'success'); }} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2">
                  <span className="text-base">⚡</span>
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Interactive Flowchart</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Process flow with decision branches</div>
                  </div>
                </div>
              </button>
              <button onClick={() => { loadTemplate('database'); setTemplateOpen(false); showToast('Loaded DB Schema template', 'success'); }} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2">
                  <span className="text-base">🗄️</span>
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Database Schema</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Entity relationship diagram</div>
                  </div>
                </div>
              </button>
            </div>
          )}
        </div>

        <div className="w-px h-4 bg-gray-200 dark:bg-gray-700/50 mx-0.5 hidden 2xl:block shrink-0" />

        {/* Theme Toggle */}
        <button onClick={toggleTheme} className={btnClass} title="Toggle Theme">
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>

        {/* Timelapse History */}
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event('nodecraft-toggle-timelapse'))}
          className={btnClass}
          title="Timelapse History"
          aria-label="Timelapse History"
        >
          <Clock size={15} />
        </button>

        <div className="w-px h-4 bg-gray-200 dark:bg-gray-700/50 mx-0.5 hidden 2xl:block shrink-0" />

        {/* Export */}
        <div className="relative shrink-0" ref={exportRef}>
          <button
            onClick={() => { setExportOpen(!exportOpen); setMenuOpen(false); setTemplateOpen(false); setZoomPresetsOpen(false); }}
            className={textBtnClass}
            aria-expanded={exportOpen}
            aria-haspopup="menu"
            aria-label="Export"
            title="Export"
          >
            <Download size={14} />
            <span className="hidden xl:inline">Export</span>
            <ChevronDown size={11} className={`opacity-60 transition-transform ${exportOpen ? 'rotate-180' : ''}`} />
          </button>
          {exportOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-64 bg-white dark:bg-slate-800 rounded-xl border border-gray-200/80 dark:border-gray-700/50 shadow-xl z-50 py-1.5 animate-dropdown-in">
              <button onClick={() => handleExport('png')} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2.5">
                  <ImageIcon size={14} className="text-green-500" />
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Export as PNG</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">High-res raster image</div>
                  </div>
                </div>
              </button>
              <button onClick={() => handleExport('svg', 'transparent')} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2.5">
                  <Download size={14} className="text-violet-500" />
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Export as SVG (Transparent)</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Vector without background</div>
                  </div>
                </div>
              </button>
              <button onClick={() => handleExport('svg', 'white')} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2.5">
                  <Download size={14} className="text-violet-400" />
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Export as SVG (White)</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Vector with white background</div>
                  </div>
                </div>
              </button>
              <button onClick={() => { setExportOpen(false); showToast('Preparing print layout...', 'info'); setTimeout(() => window.print(), 350); }} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2.5">
                  <Printer size={14} className="text-orange-500" />
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Export as PDF</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Print to PDF layout</div>
                  </div>
                </div>
              </button>
              <button onClick={handleExportJSON} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2.5">
                  <FileJson size={14} className="text-blue-500" />
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Export Project (.json)</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Full project backup</div>
                  </div>
                </div>
              </button>
              <div className="h-px bg-gray-100 dark:bg-gray-700/50 my-1 mx-2" />
              <button type="button" onClick={() => void handleCopySvg()} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2.5">
                  <Copy size={14} className="text-violet-500" />
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Copy as SVG</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Copy vector markup to clipboard</div>
                  </div>
                </div>
              </button>
              <button type="button" onClick={() => void handleCopyPng()} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2.5">
                  <Copy size={14} className="text-emerald-500" />
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Copy as PNG</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Copy raster image to clipboard</div>
                  </div>
                </div>
              </button>
              <button type="button" onClick={() => void handleCopyMermaid()} className="w-full text-left px-3 py-2 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors rounded-lg mx-0">
                <div className="flex items-center gap-2.5">
                  <GitBranch size={14} className="text-indigo-500" />
                  <div>
                    <div className="text-xs font-medium text-gray-700 dark:text-gray-200">Copy as Mermaid</div>
                    <div className="text-[10px] text-gray-400 dark:text-gray-500">Copy flowchart syntax to clipboard</div>
                  </div>
                </div>
              </button>
            </div>
          )}
        </div>

        <div className="w-px h-4 bg-gray-200 dark:bg-gray-700/50 mx-0.5 hidden 2xl:block shrink-0" />

        {/* Clear */}
        <button
          onClick={handleClear}
          disabled={isLocked}
          className="p-1.5 text-gray-400 hover:text-red-500 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/20 rounded-md transition-all active:scale-95 shrink-0 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-gray-400"
          title="Clear Canvas"
          aria-label="Clear Canvas"
        >
          <Trash2 size={15} />
        </button>

        {/* Help */}
        <button onClick={() => setShowHelpModal(true)} className={btnClass} title="Help & Shortcuts" aria-label="Help & Shortcuts">
          <HelpCircle size={15} />
        </button>

        {/* Share */}
        <button onClick={() => showToast('Share feature coming soon', 'info')} className="flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-slate-800 rounded-lg transition-all active:scale-95 shrink-0" title="Share" aria-label="Share">
          <Share2 size={13} />
          <span className="hidden 2xl:inline">Share</span>
        </button>
      </div>

      <MermaidImportModal
        isOpen={mermaidOpen}
        onClose={() => setMermaidOpen(false)}
        onImport={handleMermaidImport}
      />
      <VersionHistoryModal
        isOpen={versionsOpen}
        projectId={projectId}
        onClose={() => setVersionsOpen(false)}
        onRestored={handleVersionRestored}
        getRevision={() => cloudSessionRef.current.revision}
        showToast={showToast}
      />
    </nav>
  );
}
