import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';
import { api, type ProjectMeta } from '../utils/api';
import {
  LayoutGrid,
  Plus,
  Search,
  LogOut,
  FolderKanban,
  Trash2,
  Edit2,
  ExternalLink,
  Sparkles,
  GitBranch,
  Network,
  Database,
  Clock,
  Check,
  X,
  FileText,
  Copy,
  List,
  ArrowUpDown
} from 'lucide-react';

type SortOption = 'updated' | 'created' | 'name';
type ViewMode = 'grid' | 'list';

export const DashboardPage: React.FC = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const [projects, setProjects] = useState<ProjectMeta[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<SortOption>('updated');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>('');
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [creating, setCreating] = useState<boolean>(false);

  useEffect(() => {
    if (!deleteConfirmId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDeleteConfirmId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteConfirmId]);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const creatingRef = useRef(false);
  const renamingRef = useRef(false);
  const deletingRef = useRef(false);
  const duplicatingRef = useRef(false);

  const fetchProjects = useCallback(async () => {
    try {
      setLoading(true);
      setFetchError(null);
      const data = await api.get('/projects');
      if (!mountedRef.current) return;
      setProjects(data.projects || []);
    } catch (err: any) {
      console.error('Failed to fetch projects:', err);
      if (!mountedRef.current) return;
      const msg = err?.message || 'Failed to load documents';
      setFetchError(msg);
      showToast(msg, 'error');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    mountedRef.current = true;
    fetchProjects();
    return () => { mountedRef.current = false; };
  }, [fetchProjects]);

  const handleCreateProject = async (template?: string) => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    try {
      setCreating(true);
      const templateName = template ? `${template.charAt(0).toUpperCase() + template.slice(1)} Diagram` : 'Untitled Diagram';
      const res = await api.post('/projects', {
        name: templateName,
        template,
      });
      if (!mountedRef.current) return;

      if (res.project && res.project.id) {
        showToast(`Created ${templateName}`, 'success');
        navigate(`/project/${res.project.id}`);
      }
    } catch (err: any) {
      console.error('Failed to create project:', err);
      if (mountedRef.current) {
        showToast(err?.message || 'Failed to create project', 'error');
      }
    } finally {
      creatingRef.current = false;
      if (mountedRef.current) setCreating(false);
    }
  };

  const handleDuplicateProject = async (e: React.MouseEvent, proj: ProjectMeta) => {
    e.stopPropagation();
    if (duplicatingRef.current) return;
    duplicatingRef.current = true;
    setDuplicatingId(proj.id);
    try {
      const res = await api.post<{ project: ProjectMeta }>(`/projects/${proj.id}/duplicate`, {});
      if (!mountedRef.current) return;
      if (res.project && res.project.id) {
        setProjects((prev) => [res.project, ...prev]);
        showToast(`Duplicated "${proj.name}"`, 'success');
      }
    } catch (err: any) {
      console.error('Failed to duplicate project:', err);
      if (mountedRef.current) {
        showToast(err?.message || 'Failed to duplicate project', 'error');
      }
    } finally {
      duplicatingRef.current = false;
      if (mountedRef.current) setDuplicatingId(null);
    }
  };

  const handleStartRename = (e: React.MouseEvent, proj: ProjectMeta) => {
    e.stopPropagation();
    setDeleteConfirmId(null);
    setEditingId(proj.id);
    setEditingName(proj.name);
  };

  const handleSaveRename = async (e: React.SyntheticEvent, id: string) => {
    e.stopPropagation();
    e.preventDefault();
    if (renamingRef.current || !editingName.trim()) return;

    renamingRef.current = true;
    try {
      const { name, updatedAt } = await api.put<{ name: string; updatedAt: string }>(`/projects/${id}/rename`, { name: editingName.trim() });
      if (!mountedRef.current) return;
      setProjects((prev) =>
        prev.map((p) => (p.id === id ? { ...p, name, updated_at: updatedAt } : p))
      );
      setEditingId((cur) => (cur === id ? null : cur));
      showToast('Renamed successfully', 'success');
    } catch (err: any) {
      console.error('Failed to rename project:', err);
      if (mountedRef.current) {
        showToast(err?.message || 'Failed to rename project', 'error');
      }
    } finally {
      renamingRef.current = false;
    }
  };

  const handleDeleteProject = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeletingId(id);
    try {
      await api.delete(`/projects/${id}`);
      if (!mountedRef.current) return;
      setProjects((prev) => prev.filter((p) => p.id !== id));
      setDeleteConfirmId((cur) => (cur === id ? null : cur));
      showToast('Document deleted', 'success');
    } catch (err: any) {
      console.error('Failed to delete project:', err);
      if (mountedRef.current) {
        showToast(err?.message || 'Failed to delete project', 'error');
      }
    } finally {
      deletingRef.current = false;
      if (mountedRef.current) setDeletingId(null);
    }
  };

  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, proj: ProjectMeta) => {
    if (e.target !== e.currentTarget) return;
    if (editingId === proj.id || deleteConfirmId === proj.id) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      navigate(`/project/${proj.id}`);
    }
  };

  const visibleProjects = useMemo(() => {
    const query = (searchQuery || '').trim().toLowerCase();
    const filtered = query
      ? projects.filter((p) => (p.name || '').toLowerCase().includes(query))
      : projects;

    const parseTime = (value: string) => {
      const ts = Date.parse(value);
      return Number.isFinite(ts) ? ts : 0;
    };

    return [...filtered].sort((a, b) => {
      if (sortBy === 'name') {
        const cmp = (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
        return cmp !== 0 ? cmp : parseTime(b.updated_at) - parseTime(a.updated_at);
      }
      if (sortBy === 'created') {
        const diff = parseTime(b.created_at) - parseTime(a.created_at);
        return diff !== 0 ? diff : parseTime(b.updated_at) - parseTime(a.updated_at);
      }
      const diff = parseTime(b.updated_at) - parseTime(a.updated_at);
      return diff !== 0 ? diff : parseTime(b.created_at) - parseTime(a.created_at);
    });
  }, [projects, searchQuery, sortBy]);

  const formatDate = (dateStr: string) => {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return 'Invalid date';
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    if (diffMs < 0) {
      return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    }
    const diffMins = Math.floor(diffMs / (1000 * 60));
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  };

  const renderRenameInput = (proj: ProjectMeta) => (
    <div className="flex items-center gap-1 flex-1 min-w-0" onClick={(e) => e.stopPropagation()}>
      <input
        type="text"
        aria-label="Project name"
        value={editingName}
        onChange={(e) => setEditingName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') handleSaveRename(e, proj.id);
          if (e.key === 'Escape') {
            e.stopPropagation();
            setEditingId(null);
            setEditingName('');
          }
        }}
        className="bg-slate-950 border border-blue-500 text-xs text-white rounded px-2 py-1 w-full focus:outline-none"
        autoFocus
      />
      <button
        type="button"
        onClick={(e) => handleSaveRename(e, proj.id)}
        className="p-1 text-emerald-400 hover:bg-emerald-500/10 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        aria-label="Save name"
        title="Save"
      >
        <Check size={14} />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setEditingId(null);
          setEditingName('');
        }}
        className="p-1 text-slate-400 hover:bg-slate-700 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        aria-label="Cancel rename"
        title="Cancel"
      >
        <X size={14} />
      </button>
    </div>
  );

  const renderActionButtons = (proj: ProjectMeta) => (
    <div
      className="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 transition-opacity shrink-0"
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={(e) => handleDuplicateProject(e, proj)}
        disabled={duplicatingId === proj.id}
        className="p-1 text-slate-400 hover:text-indigo-400 hover:bg-indigo-500/10 disabled:opacity-50 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        title="Duplicate"
        aria-label="Duplicate"
      >
        <Copy size={12} />
      </button>
      <button
        type="button"
        onClick={(e) => handleStartRename(e, proj)}
        className="p-1 text-slate-400 hover:text-blue-400 hover:bg-blue-500/10 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        title="Rename"
        aria-label="Rename"
      >
        <Edit2 size={12} />
      </button>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setDeleteConfirmId(proj.id);
        }}
        className="p-1 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        title="Delete"
        aria-label="Delete"
      >
        <Trash2 size={12} />
      </button>
    </div>
  );

  const renderDeleteOverlay = (proj: ProjectMeta, isList: boolean) => {
    if (deleteConfirmId !== proj.id) return null;
    if (isList) {
      return (
        <div
          className="absolute inset-0 bg-slate-950/95 backdrop-blur-sm rounded-xl px-4 flex items-center justify-between gap-3 z-20 animate-fade-in"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              setDeleteConfirmId(null);
            }
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Trash2 className="w-4 h-4 text-rose-500 shrink-0" />
            <p className="text-xs font-bold text-slate-200 truncate">Delete document? This action cannot be undone.</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={(e) => handleDeleteProject(e, proj.id)}
              disabled={deletingId === proj.id}
              className="bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-semibold text-[11px] py-1 px-3 rounded-lg shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
            >
              {deletingId === proj.id ? 'Deleting...' : 'Delete'}
            </button>
            <button
              type="button"
              autoFocus
              onClick={(e) => {
                e.stopPropagation();
                setDeleteConfirmId(null);
              }}
              className="bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-[11px] py-1 px-3 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              Cancel
            </button>
          </div>
        </div>
      );
    }

    return (
      <div
        className="absolute inset-0 bg-slate-950/95 backdrop-blur-sm rounded-2xl p-4 flex flex-col justify-center items-center text-center z-20 animate-fade-in"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            setDeleteConfirmId(null);
          }
        }}
      >
        <Trash2 className="w-8 h-8 text-rose-500 mb-2" />
        <p className="text-xs font-bold text-slate-200">Delete document?</p>
        <p className="text-[10px] text-slate-400 mb-3">This action cannot be undone.</p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={(e) => handleDeleteProject(e, proj.id)}
            disabled={deletingId === proj.id}
            className="bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-semibold text-[11px] py-1 px-3 rounded-lg shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-400"
          >
            {deletingId === proj.id ? 'Deleting...' : 'Delete'}
          </button>
          <button
            type="button"
            autoFocus
            onClick={(e) => {
              e.stopPropagation();
              setDeleteConfirmId(null);
            }}
            className="bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold text-[11px] py-1 px-3 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            Cancel
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-blue-500 selection:text-white">
      {/* Top Navigation Bar */}
      <header className="min-h-16 border-b border-slate-800 bg-slate-900/80 backdrop-blur-md px-4 sm:px-6 py-2.5 sm:py-0 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 sm:gap-4 sticky top-0 z-30">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-blue-600 to-indigo-500 flex items-center justify-center shadow-md shadow-blue-500/20 shrink-0">
            <LayoutGrid className="w-6 h-6 text-white" />
          </div>
          <div className="flex items-center">
            <span className="font-bold text-lg text-white tracking-tight">NodeCraft</span>
            <span className="hidden sm:inline-block ml-2 text-[10px] font-semibold uppercase tracking-wider text-blue-400 bg-blue-500/10 px-2 py-0.5 rounded-full border border-blue-500/20">
              Cloud Workspace
            </span>
          </div>
        </div>

        {/* Search Bar */}
        <div className="order-3 w-full sm:order-none sm:w-64 md:w-72 relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" size={16} />
          <input
            type="text"
            aria-label="Search documents"
            placeholder="Search documents..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-slate-950/60 border border-slate-800 rounded-xl pl-9 pr-8 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-blue-500 transition-all"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-200 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              aria-label="Clear search"
              title="Clear search"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* User Profile & Actions */}
        <div className="flex items-center gap-2 sm:gap-4">
          <div className="flex items-center gap-2 bg-slate-800/60 border border-slate-700/60 rounded-xl px-3 py-1.5">
            <div className="w-6 h-6 rounded-full bg-indigo-600 flex items-center justify-center font-bold text-xs text-white uppercase">
              {user?.username?.[0] || 'U'}
            </div>
            <span className="text-xs font-semibold text-slate-200 max-w-[110px] sm:max-w-none truncate">{user?.username}</span>
          </div>

          <button
            type="button"
            onClick={logout}
            className="p-2 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-xl transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            title="Sign Out"
            aria-label="Sign Out"
          >
            <LogOut size={18} />
          </button>
        </div>
      </header>

      {/* Main Body */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-6 md:p-8 space-y-8">
        {/* Create / Templates Section */}
        <section>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
              <Sparkles size={16} className="text-blue-400" />
              <span>Create New Document</span>
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Blank Canvas Card */}
            <button
              type="button"
              onClick={() => handleCreateProject()}
              disabled={creating}
              className="h-36 bg-gradient-to-br from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 rounded-2xl p-5 text-left flex flex-col justify-between shadow-lg shadow-blue-600/20 group transition-all transform hover:-translate-y-0.5 active:scale-[0.98] border border-blue-400/20 relative overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
            >
              <div className="w-10 h-10 rounded-xl bg-white/10 backdrop-blur-md flex items-center justify-center text-white group-hover:scale-110 transition-transform">
                <Plus size={24} />
              </div>
              <div>
                <h3 className="font-bold text-white text-base">Blank Diagram</h3>
                <p className="text-xs text-blue-100/80">Start with a clean canvas</p>
              </div>
            </button>

            {/* Mind Map Template */}
            <button
              type="button"
              onClick={() => handleCreateProject('mindmap')}
              disabled={creating}
              className="h-36 bg-slate-900/80 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-2xl p-5 text-left flex flex-col justify-between group transition-all transform hover:-translate-y-0.5 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <div className="w-10 h-10 rounded-xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400 group-hover:scale-110 transition-transform">
                <GitBranch size={20} />
              </div>
              <div>
                <h3 className="font-semibold text-slate-200 text-sm">Mind Map</h3>
                <p className="text-xs text-slate-400">Brainstorm ideas & concepts</p>
              </div>
            </button>

            {/* Flowchart Template */}
            <button
              type="button"
              onClick={() => handleCreateProject('flowchart')}
              disabled={creating}
              className="h-36 bg-slate-900/80 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-2xl p-5 text-left flex flex-col justify-between group transition-all transform hover:-translate-y-0.5 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <div className="w-10 h-10 rounded-xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-400 group-hover:scale-110 transition-transform">
                <Network size={20} />
              </div>
              <div>
                <h3 className="font-semibold text-slate-200 text-sm">Flowchart</h3>
                <p className="text-xs text-slate-400">Process & decision mapping</p>
              </div>
            </button>

            {/* Database Schema Template */}
            <button
              type="button"
              onClick={() => handleCreateProject('database')}
              disabled={creating}
              className="h-36 bg-slate-900/80 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-2xl p-5 text-left flex flex-col justify-between group transition-all transform hover:-translate-y-0.5 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <div className="w-10 h-10 rounded-xl bg-purple-500/10 border border-purple-500/20 flex items-center justify-center text-purple-400 group-hover:scale-110 transition-transform">
                <Database size={20} />
              </div>
              <div>
                <h3 className="font-semibold text-slate-200 text-sm">Database Schema</h3>
                <p className="text-xs text-slate-400">ER diagrams & tables</p>
              </div>
            </button>
          </div>
        </section>

        {/* Projects / Files Section */}
        <section>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400 flex items-center gap-2">
              <FolderKanban size={16} className="text-indigo-400" />
              <span>My Documents</span>
              <span className="text-xs font-normal text-slate-500">({visibleProjects.length})</span>
            </h2>

            {/* Sort & View Toggle Toolbar */}
            <div className="flex items-center gap-2 self-start sm:self-auto">
              <div className="relative flex items-center">
                <ArrowUpDown size={13} className="absolute left-2.5 text-slate-400 pointer-events-none" />
                <select
                  aria-label="Sort documents"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortOption)}
                  className="bg-slate-900/80 border border-slate-800 hover:border-slate-700 focus:border-blue-500 rounded-xl pl-8 pr-3 py-1.5 text-xs font-medium text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 transition-colors cursor-pointer"
                >
                  <option value="updated" className="bg-slate-900 text-slate-200">Recently Updated</option>
                  <option value="created" className="bg-slate-900 text-slate-200">Newest Created</option>
                  <option value="name" className="bg-slate-900 text-slate-200">Name (A–Z)</option>
                </select>
              </div>

              <div
                role="group"
                aria-label="View mode"
                className="flex items-center bg-slate-900/80 border border-slate-800 rounded-xl p-0.5"
              >
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  aria-pressed={viewMode === 'grid'}
                  aria-label="Grid view"
                  title="Grid view"
                  className={`p-1.5 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    viewMode === 'grid'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                  }`}
                >
                  <LayoutGrid size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-pressed={viewMode === 'list'}
                  aria-label="List view"
                  title="List view"
                  className={`p-1.5 rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    viewMode === 'list'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                  }`}
                >
                  <List size={14} />
                </button>
              </div>
            </div>
          </div>

          {fetchError && !loading && (
            <div className="mb-4 bg-rose-950/40 border border-rose-800/50 rounded-xl p-3 flex items-center justify-between">
              <p className="text-xs text-rose-300">{fetchError}</p>
              <button type="button" onClick={fetchProjects} className="text-xs font-semibold text-rose-300 hover:text-white underline">Retry</button>
            </div>
          )}

          {loading ? (
            <div className="py-20 flex flex-col items-center justify-center text-slate-500">
              <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mb-3" />
              <p className="text-xs">Loading your documents...</p>
            </div>
          ) : visibleProjects.length === 0 ? (
            <div className="py-16 bg-slate-900/40 border border-dashed border-slate-800 rounded-2xl flex flex-col items-center justify-center text-center p-6">
              <div className="w-12 h-12 rounded-2xl bg-slate-800/80 flex items-center justify-center text-slate-500 mb-3">
                <FileText size={24} />
              </div>
              <h3 className="font-bold text-slate-300 text-sm">No documents found</h3>
              <p className="text-xs text-slate-500 mt-1 max-w-sm mb-4">
                {searchQuery ? 'No documents match your search query.' : 'Create your first diagram using the options above.'}
              </p>
              {!searchQuery && (
                <button
                  type="button"
                  onClick={() => handleCreateProject()}
                  className="bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs py-2 px-4 rounded-xl shadow-md transition-all flex items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                >
                  <Plus size={14} />
                  <span>Create Document</span>
                </button>
              )}
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
              {visibleProjects.map((proj) => (
                <div
                  key={proj.id}
                  tabIndex={0}
                  onClick={() => navigate(`/project/${proj.id}`)}
                  onKeyDown={(e) => handleCardKeyDown(e, proj)}
                  className="bg-slate-900/80 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-2xl p-4 flex flex-col justify-between group transition-all transform hover:-translate-y-1 hover:shadow-xl cursor-pointer relative focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                >
                  {/* Document Card Header / Thumbnail Mock */}
                  <div className="h-28 bg-slate-950/60 rounded-xl border border-slate-800/80 p-3 mb-3 relative overflow-hidden flex items-center justify-center group-hover:border-blue-500/30 transition-colors">
                    <LayoutGrid className="w-10 h-10 text-slate-700 group-hover:text-blue-500/60 transition-colors" />

                    {/* Open badge */}
                    <div className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity bg-blue-600 text-white p-1 rounded-lg shadow-md">
                      <ExternalLink size={12} />
                    </div>
                  </div>

                  {/* Document Info */}
                  <div>
                    {editingId === proj.id ? (
                      <div className="mb-1">{renderRenameInput(proj)}</div>
                    ) : (
                      <div className="flex items-center justify-between group/title mb-1 gap-1">
                        <h3 className="font-bold text-slate-200 text-sm truncate pr-1 group-hover/title:text-blue-400 transition-colors">
                          {proj.name}
                        </h3>
                        {renderActionButtons(proj)}
                      </div>
                    )}

                    <div className="flex items-center gap-1.5 text-[11px] text-slate-500 font-medium">
                      <Clock size={12} />
                      <span>Updated {formatDate(proj.updated_at)}</span>
                    </div>
                  </div>

                  {renderDeleteOverlay(proj, false)}
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {visibleProjects.map((proj) => (
                <div
                  key={proj.id}
                  tabIndex={0}
                  onClick={() => navigate(`/project/${proj.id}`)}
                  onKeyDown={(e) => handleCardKeyDown(e, proj)}
                  className="bg-slate-900/80 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 rounded-xl px-4 py-3 flex items-center justify-between gap-4 group transition-all hover:shadow-lg cursor-pointer relative focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                >
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-lg bg-slate-950/60 border border-slate-800/80 flex items-center justify-center shrink-0 group-hover:border-blue-500/30 transition-colors">
                      <LayoutGrid className="w-4 h-4 text-slate-600 group-hover:text-blue-400 transition-colors" />
                    </div>

                    {editingId === proj.id ? (
                      renderRenameInput(proj)
                    ) : (
                      <div className="min-w-0 flex-1">
                        <h3 className="font-bold text-slate-200 text-sm truncate group-hover:text-blue-400 transition-colors">
                          {proj.name}
                        </h3>
                        <div className="flex sm:hidden items-center gap-1 text-[11px] text-slate-500 mt-0.5">
                          <Clock size={11} />
                          <span>Updated {formatDate(proj.updated_at)}</span>
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="hidden sm:flex items-center gap-6 text-[11px] text-slate-500 font-medium shrink-0">
                    <span className="flex items-center gap-1.5">
                      <Clock size={12} />
                      <span>Updated {formatDate(proj.updated_at)}</span>
                    </span>
                    <span className="hidden md:inline text-slate-600">
                      Created {formatDate(proj.created_at)}
                    </span>
                  </div>

                  {editingId !== proj.id && renderActionButtons(proj)}
                  {renderDeleteOverlay(proj, true)}
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
};
