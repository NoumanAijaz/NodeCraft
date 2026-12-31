import { afterEach, describe, expect, it, vi } from 'vitest';
import { Position } from '@xyflow/react';
import { toPng } from 'html-to-image';
import { useDiagramStore } from '../../src/store/useDiagramStore';
import { copyPngToClipboard, exportNodesToPng } from '../../src/utils/pngExport';
import { buildSvgExportOptions, copySvgToClipboard, exportToSVG, filterDiagramForCanvas } from '../../src/utils/svgExport';
import { computeAvoidancePath, getSmartBezierPath } from '../../src/utils/edgeRouting';
import { exportToMermaid, parseMermaid } from '../../src/utils/mermaid';
import { api, ApiError } from '../../src/utils/api';

vi.mock('html-to-image', () => ({ toPng: vi.fn(async () => 'data:image/png;base64,') }));

afterEach(() => {
  if (vi.isFakeTimers()) vi.runOnlyPendingTimers();
  useDiagramStore.getState().clearCanvas();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Store, portal, layout, and history regressions', () => {
  it('loadTemplate resets activeCanvasId and transient canvas state so templates are visible and editable', () => {
    const store = useDiagramStore.getState();
    store.addNode('portal', { x: 0, y: 0 });
    const portalId = useDiagramStore.getState().nodes[0].id;
    store.setActiveCanvasId(portalId);
    store.setIsLocked(true);
    store.setPresentationMode(true);
    store.setActiveFilterTag('urgent');

    store.loadTemplate('mindmap');

    const state = useDiagramStore.getState();
    expect(state.nodes.length).toBeGreaterThan(0);
    expect(state.nodes.every((n) => !n.data?.portalId)).toBe(true);
    expect(state.activeCanvasId).toBeNull();
    expect(state.isLocked).toBe(false);
    expect(state.presentationMode).toBe(false);
    expect(state.activeFilterTag).toBeNull();
    expect(state.lastSavedSnapshot).toBeNull();
  });

  it('deleteNodes cascade-deletes nodes and edges inside deleted portals (including nested portals)', () => {
    const store = useDiagramStore.getState();
    store.addNode('portal', { x: 0, y: 0 });
    const outerPortalId = useDiagramStore.getState().nodes[0].id;

    store.setActiveCanvasId(outerPortalId);
    store.addNode('portal', { x: 20, y: 20 });
    const innerPortalId = useDiagramStore.getState().nodes.find((n) => n.id !== outerPortalId)!.id;

    store.setActiveCanvasId(innerPortalId);
    store.addNode('rectangle', { x: 50, y: 50 });
    store.addNode('circle', { x: 250, y: 50 });
    const innerNodes = useDiagramStore.getState().nodes.filter(
      (n) => n.id !== outerPortalId && n.id !== innerPortalId
    );
    store.onConnect({
      source: innerNodes[0].id,
      target: innerNodes[1].id,
      sourceHandle: null,
      targetHandle: null,
    });

    // Delete outer portal while still inside inner portal
    store.deleteNode(outerPortalId);

    expect(useDiagramStore.getState().activeCanvasId).toBeNull();
    expect(useDiagramStore.getState().nodes).toHaveLength(0);
    expect(useDiagramStore.getState().edges).toHaveLength(0);
  });

  it('arrangeSelectedNodesAsTree handles cycles, disconnected cycles, diamonds, and moved parents cleanly', () => {
    useDiagramStore.setState({
      nodes: [
        { id: 'A', type: 'shape', position: { x: 500, y: 100 }, selected: true, data: { label: 'A' } },
        { id: 'B', type: 'shape', position: { x: 100, y: 100 }, selected: true, data: { label: 'B' } },
        { id: 'C', type: 'shape', position: { x: 200, y: 100 }, selected: true, data: { label: 'C' } },
      ] as any,
      edges: [
        { id: 'e1', source: 'A', target: 'B' },
        { id: 'e2', source: 'B', target: 'C' },
        { id: 'e3', source: 'C', target: 'A' },
      ],
    });

    useDiagramStore.getState().arrangeSelectedNodesAsTree();
    let byId = new Map(useDiagramStore.getState().nodes.map((n) => [n.id, n]));
    expect(byId.get('A')!.position).toEqual({ x: 500, y: 100 });
    expect(byId.get('B')!.position).toEqual({ x: 500, y: 250 });
    expect(byId.get('C')!.position).toEqual({ x: 500, y: 400 });

    // Acyclic node alongside disconnected cyclic component
    useDiagramStore.setState({
      nodes: [
        { id: 'R', type: 'shape', position: { x: 100, y: 100 }, selected: true, data: { label: 'R' } },
        { id: 'X', type: 'shape', position: { x: 100, y: 100 }, selected: true, data: { label: 'X' } },
        { id: 'Y', type: 'shape', position: { x: 100, y: 100 }, selected: true, data: { label: 'Y' } },
      ] as any,
      edges: [
        { id: 'e4', source: 'X', target: 'Y' },
        { id: 'e5', source: 'Y', target: 'X' },
      ],
    });
    useDiagramStore.getState().arrangeSelectedNodesAsTree();
    byId = new Map(useDiagramStore.getState().nodes.map((n) => [n.id, n]));
    expect(byId.get('X')!.position).toEqual({ x: 500, y: 100 });
    expect(byId.get('Y')!.position).toEqual({ x: 500, y: 250 });
  });

  it('layoutDiagram lays out disconnected cyclic components, avoids DAG double-layout, and scopes to activeCanvasId', () => {
    useDiagramStore.setState({
      nodes: [
        { id: 'X', type: 'shape', position: { x: 900, y: 900 }, width: 160, height: 80, data: { label: 'X' } },
        { id: 'A', type: 'shape', position: { x: 900, y: 900 }, width: 160, height: 80, data: { label: 'A' } },
        { id: 'B', type: 'shape', position: { x: 900, y: 900 }, width: 160, height: 80, data: { label: 'B' } },
        { id: 'P', type: 'shape', position: { x: 777, y: 888 }, width: 160, height: 80, data: { label: 'Portal Child', portalId: 'p1' } },
      ] as any,
      edges: [
        { id: 'e1', source: 'A', target: 'B' },
        { id: 'e2', source: 'B', target: 'A' },
      ],
      activeCanvasId: null,
    });

    useDiagramStore.getState().layoutDiagram();
    const byId = new Map(useDiagramStore.getState().nodes.map((n) => [n.id, n]));
    expect(byId.get('A')!.position.x).toBe(100);
    expect(byId.get('B')!.position.x).toBe(360);
    expect(byId.get('A')!.position.y).not.toBe(byId.get('X')!.position.y);
    // Node inside inactive portal must not be moved
    expect(byId.get('P')!.position).toEqual({ x: 777, y: 888 });
  });

  it('alignSelectedNodes, distributeSelectedNodes, and duplicateSelectedNodes handle parent-child selection and edge selection cleanly', () => {
    useDiagramStore.setState({
      nodes: [
        { id: 'other', type: 'shape', position: { x: 100, y: 100 }, width: 100, height: 50, selected: true, data: { label: 'Other' } },
        { id: 'grp', type: 'shape', position: { x: 300, y: 100 }, width: 200, height: 200, selected: true, data: { label: '' } },
        { id: 'child', type: 'shape', parentId: 'grp', position: { x: 40, y: 40 }, width: 80, height: 40, selected: true, data: { label: 'Child' } },
      ] as any,
      edges: [
        { id: 'old-edge', source: 'other', target: 'grp', selected: true },
      ],
    });

    useDiagramStore.getState().alignSelectedNodes('left');
    let byId = new Map(useDiagramStore.getState().nodes.map((n) => [n.id, n]));
    expect(byId.get('grp')!.position.x).toBe(100);
    expect(byId.get('child')!.position.x).toBe(0);

    useDiagramStore.getState().distributeSelectedNodes('horizontal');
    byId = new Map(useDiagramStore.getState().nodes.map((n) => [n.id, n]));
    expect(byId.get('other')!.position.x).toBe(100);
    expect(byId.get('grp')!.position.x).toBe(200);
    expect(byId.get('child')!.position.x).toBe(200); // abs 400 - grp 200 = 200

    useDiagramStore.getState().duplicateSelectedNodes();
    const oldEdge = useDiagramStore.getState().edges.find((e) => e.id === 'old-edge');
    expect(oldEdge?.selected).toBe(false);
  });

  it('persist hydrates cleanly on fresh store init and updates localStorage on undo/redo', async () => {
    vi.resetModules();
    localStorage.setItem('nodecraft-storage', JSON.stringify({
      state: { nodes: [{ id: 'saved-1', type: 'shape', position: { x: 10, y: 20 }, data: { label: 'Saved' } }], edges: [], theme: 'dark' },
      version: 0,
    }));
    const mod = await import('../../src/store/useDiagramStore');
    expect(mod.useDiagramStore.persist.hasHydrated()).toBe(true);
    expect(mod.useDiagramStore.getState().nodes[0]?.id).toBe('saved-1');
    expect(mod.useDiagramStore.temporal.getState().pastStates).toHaveLength(0);

    vi.useFakeTimers();
    mod.useDiagramStore.getState().addNode('rectangle', { x: 50, y: 50 });
    vi.advanceTimersByTime(300);
    expect(JSON.parse(localStorage.getItem('nodecraft-storage')!).state.nodes).toHaveLength(2);

    mod.useDiagramStore.temporal.getState().undo();
    expect(mod.useDiagramStore.getState().nodes).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem('nodecraft-storage')!).state.nodes).toHaveLength(1);

    mod.useDiagramStore.temporal.getState().redo();
    expect(mod.useDiagramStore.getState().nodes).toHaveLength(2);
    expect(JSON.parse(localStorage.getItem('nodecraft-storage')!).state.nodes).toHaveLength(2);

    mod.useDiagramStore.getState().clearCanvas();
    vi.resetModules();
  });

  it('React Flow internal dimensions and select changes do not record undo history or wipe futureStates before redo', () => {
    vi.useFakeTimers();
    const store = useDiagramStore.getState();
    store.loadProject({
      nodes: [{ id: 'a', type: 'shape', position: { x: 0, y: 0 }, width: 160, height: 80, data: { label: 'A' } }],
      edges: [],
    });

    // Initial React Flow measurement must not create a phantom undo step
    useDiagramStore.getState().onNodesChange([
      { id: 'a', type: 'dimensions', dimensions: { width: 160, height: 80 } },
    ]);
    vi.advanceTimersByTime(300);
    expect(useDiagramStore.temporal.getState().pastStates).toHaveLength(0);

    // User adds a node right after load, then undoes
    useDiagramStore.getState().addNode('sticky', { x: 200, y: 200 });
    vi.advanceTimersByTime(300);
    expect(useDiagramStore.getState().nodes).toHaveLength(2);

    useDiagramStore.temporal.getState().undo();
    expect(useDiagramStore.getState().nodes).toHaveLength(1);
    expect(useDiagramStore.temporal.getState().futureStates).toHaveLength(1);

    // Simulate React Flow re-measuring node 'a' and user clicking/selecting after undo()
    useDiagramStore.getState().onNodesChange([
      { id: 'a', type: 'dimensions', dimensions: { width: 160, height: 80 } },
      { id: 'a', type: 'select', selected: true },
    ]);
    useDiagramStore.getState().selectNode(null);

    // Redo must still restore the undone sticky both immediately (<250ms) and after debounce (>250ms)
    vi.advanceTimersByTime(300);
    expect(useDiagramStore.temporal.getState().futureStates).toHaveLength(1);
    useDiagramStore.temporal.getState().redo();
    expect(useDiagramStore.getState().nodes).toHaveLength(2);

    // Real user NodeResizer resize (setAttributes) still records undo history
    useDiagramStore.getState().onNodesChange([
      { id: 'a', type: 'dimensions', dimensions: { width: 220, height: 120 }, resizing: true, setAttributes: true },
    ]);
    vi.advanceTimersByTime(300);
    useDiagramStore.temporal.getState().undo();
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'a')?.width).toBe(160);
  });
});

describe('AuthContext lifecycle & session isolation', () => {
  it('registers auth-unauthorized listener even after clearing corrupted nodecraft_user and clears clipboard/project on unauthorized/logout', async () => {
    vi.resetModules();
    const listeners = new Map<string, Set<EventListener>>();
    const mockWin = {
      localStorage,
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent: (evt: Event) => {
        listeners.get(evt.type)?.forEach((fn) => fn(evt));
        return true;
      },
    };
    vi.stubGlobal('window', mockWin);

    let capturedCtx: any;
    const states: any[] = [];
    const effects: Array<() => void | (() => void)> = [];
    let stateIdx = 0;
    const fakeReact = {
      createContext: (def: any) => ({ _def: def, Provider: ({ value, children }: any) => { capturedCtx = value; return children; } }),
      useContext: () => capturedCtx,
      useState: (init: any) => {
        const i = stateIdx++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], (v: any) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }];
      },
      useEffect: (fn: () => void | (() => void)) => { effects.push(fn); },
    };
    vi.doMock('react', () => ({ default: fakeReact, ...fakeReact }));

    localStorage.setItem('nodecraft_user', '{corrupted-json');
    localStorage.setItem('nodecraft_token', 'bad-tok');

    const { AuthProvider } = await import('../../src/context/AuthContext');
    const storeMod = await import('../../src/store/useDiagramStore');
    const el: any = AuthProvider({ children: null });
    capturedCtx = el.props.value;

    const cleanups = effects.map((fn) => fn()).filter(Boolean) as Array<() => void>;
    expect(localStorage.getItem('nodecraft_user')).toBeNull();
    expect(localStorage.getItem('nodecraft_token')).toBeNull();

    // User subsequently logs in during same session, copies secret node, then token expires
    capturedCtx.login('new-tok', { id: 1, username: 'alice' });
    storeMod.useDiagramStore.getState().addNode('rectangle', { x: 10, y: 10 }, { label: 'Secret' });
    storeMod.useDiagramStore.getState().copySelection();
    storeMod.useDiagramStore.getState().setProjectDetails('proj-1', 'Secret Doc');

    expect(listeners.get('auth-unauthorized')?.size ?? 0).toBeGreaterThan(0);
    mockWin.dispatchEvent(new Event('auth-unauthorized'));

    expect(states[0]).toBeNull();
    expect(states[1]).toBeNull();
    expect(storeMod.useDiagramStore.getState().clipboard).toBeNull();
    expect(storeMod.useDiagramStore.getState().projectId).toBeNull();
    cleanups.forEach((c) => c());
    vi.doUnmock('react');
    vi.resetModules();
  });
});

describe('Export, routing, Mermaid, and API regressions', () => {
  it('exportNodesToPng resolves grouped parentId bounds and preserves 50px margin on small diagrams', async () => {
    vi.stubGlobal('document', { querySelector: () => ({}) });
    const groupedNodes = [
      { id: 'grp', type: 'shape', position: { x: 1000, y: 1000 }, width: 300, height: 200, data: { label: '' } },
      { id: 'child', type: 'shape', parentId: 'grp', position: { x: 20, y: 20 }, width: 100, height: 50, data: { label: 'C' } },
    ] as any;
    const groupedRes = await exportNodesToPng(groupedNodes, { backgroundColor: '#fff', maxPixelRatio: 1 });
    expect(groupedRes.ok).toBe(true);
    if (groupedRes.ok) {
      expect(groupedRes.width).toBe(400);
      expect(groupedRes.height).toBe(300);
    }

    const smallNodes = [
      { id: 's1', type: 'shape', position: { x: 0, y: 0 }, width: 160, height: 80, data: { label: 'Small' } },
    ] as any;
    await exportNodesToPng(smallNodes, { backgroundColor: '#fff', maxPixelRatio: 1 });
    expect(toPng).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        style: expect.objectContaining({
          transform: 'translate(50px, 50px) scale(1)',
        }),
      })
    );
  });

  it('exportToSVG preserves long pen drawings, respects zIndex order, and blocks localhost.evil.com', () => {
    const pts = Array.from({ length: 200 }, (_, i) => `L ${i * 1.123456789} ${i * 0.987654321}`).join(' ');
    const svgPath = `M 0 0 ${pts}`;
    expect(svgPath.length).toBeGreaterThan(5000);
    const drawNode = { id: 'd1', type: 'shape', position: { x: 0, y: 0 }, width: 300, height: 300, data: { shapeType: 'drawing', svgPath } } as any;
    expect(exportToSVG([drawNode], [])).toContain('M 0 0 L');

    const front = { id: 'n1', type: 'shape', position: { x: 10, y: 10 }, width: 100, height: 50, zIndex: 0, data: { shapeType: 'rectangle', label: 'FRONT_NODE' } } as any;
    const frame = { id: 'f1', type: 'shape', position: { x: 0, y: 0 }, width: 200, height: 200, zIndex: -1, data: { shapeType: 'frame', label: 'BACK_FRAME' } } as any;
    const svgOrder = exportToSVG([front, frame], []);
    expect(svgOrder.indexOf('BACK_FRAME')).toBeLessThan(svgOrder.indexOf('FRONT_NODE'));

    const evilImg = { id: 'img1', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 100, data: { shapeType: 'image', imageUrl: 'http://localhost.evil.com/x.png' } } as any;
    expect(exportToSVG([evilImg], [])).not.toContain('localhost.evil.com');

    const localImg = { id: 'img2', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 100, data: { shapeType: 'image', imageUrl: 'http://localhost:3456/img.png' } } as any;
    expect(exportToSVG([localImg], [])).toContain('http://localhost:3456/img.png');

    // Align with ShapeNode's 2 MB (~2.8M base64 char) image limit while still rejecting >= 3M payloads
    const mediumDataUrl = `data:image/png;base64,${'A'.repeat(650_000)}`;
    const mediumImg = { id: 'img3', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 100, data: { shapeType: 'image', imageUrl: mediumDataUrl } } as any;
    expect(exportToSVG([mediumImg], [])).toContain(mediumDataUrl);

    const largeValidDataUrl = `data:image/png;base64,${'A'.repeat(2_800_000)}`;
    const largeValidImg = { id: 'img4', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 100, data: { shapeType: 'image', imageUrl: largeValidDataUrl } } as any;
    expect(exportToSVG([largeValidImg], [])).toContain('href="data:image/png;base64,AAAA');

    const oversizedDataUrl = `data:image/png;base64,${'A'.repeat(3_000_000)}`;
    const oversizedImg = { id: 'img5', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 100, data: { shapeType: 'image', imageUrl: oversizedDataUrl } } as any;
    expect(exportToSVG([oversizedImg], [])).toContain('Double-click to upload');
  });

  it('exportToSVG defaults to transparent background and supports white and explicit transparent options', () => {
    const sampleNode = [
      { id: 'n1', type: 'shape', position: { x: 100, y: 100 }, width: 160, height: 80, data: { shapeType: 'rectangle', label: 'Node' } } as any,
    ];
    // Canvas size = 160 + 2*50 = 260 x 180
    const defaultSvg = exportToSVG(sampleNode, []);
    expect(defaultSvg).not.toContain('<rect width="260" height="180"');

    const explicitTransparentSvg = exportToSVG(sampleNode, [], { includeBackground: true, backgroundColor: 'transparent' });
    expect(explicitTransparentSvg).not.toContain('<rect width="260" height="180"');

    const helperTransparentSvg = exportToSVG(sampleNode, [], buildSvgExportOptions('transparent'));
    expect(helperTransparentSvg).not.toContain('<rect width="260" height="180"');

    const disabledWithWhiteSvg = exportToSVG(sampleNode, [], { includeBackground: false, backgroundColor: '#ffffff' });
    expect(disabledWithWhiteSvg).not.toContain('<rect width="260" height="180"');

    const whiteSvg = exportToSVG(sampleNode, [], { includeBackground: true });
    expect(whiteSvg).toContain('<rect width="260" height="180" fill="#ffffff" />');

    const helperWhiteSvg = exportToSVG(sampleNode, [], buildSvgExportOptions('white'));
    expect(helperWhiteSvg).toContain('<rect width="260" height="180" fill="#ffffff" />');
  });

  it('getSmartBezierPath keeps markerless tangents orthogonal and maintains G1 continuity when dx=0 with end marker', () => {
    const [noArrowPath] = getSmartBezierPath({
      sourceX: 40,
      sourceY: 500,
      sourcePosition: Position.Right,
      targetX: 170,
      targetY: 50,
      targetPosition: Position.Left,
      markerStartLength: 0,
      markerEndLength: 0,
    });
    const nums = noArrowPath.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    expect(nums[5]).toBe(50);

    const [tightPath] = getSmartBezierPath({
      sourceX: 100,
      sourceY: 200,
      sourcePosition: Position.Right,
      targetX: 100,
      targetY: 300,
      targetPosition: Position.Left,
      markerEndLength: 10,
    });
    const m = tightPath.match(/C\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)\s+L\s+([^\s]+)\s+([^\s]+)$/);
    expect(m).not.toBeNull();
    const [, , , c2x, c2y, bx, by, tx, ty] = m!.map(Number);
    const tang = { x: bx - c2x, y: by - c2y };
    const tail = { x: tx - bx, y: ty - by };
    const tangLen = Math.hypot(tang.x, tang.y);
    expect(tangLen).toBeGreaterThan(1);
    const cosDiff = (tang.x * tail.x + tang.y * tail.y) / (tangLen * Math.hypot(tail.x, tail.y));
    expect(cosDiff).toBeCloseTo(1, 5);
  });

  it('computeAvoidancePath collapses collinear backtracking reversals between close opposite-facing nodes', () => {
    const sBox = { x: 200, y: 100, width: 160, height: 80 };
    const tBox = { x: 0, y: 100, width: 160, height: 80 };
    const res = computeAvoidancePath(sBox, { x: 360, y: 140 }, 'right', tBox, { x: 0, y: 140 }, 'left', 32, 24);
    expect(res).not.toBeNull();
    expect(res!.path).not.toContain('168.0 212.0');
    expect(res!.path).not.toContain('192.0 212.0');
  });

  it('parseMermaid scales linearly on deep diamond DAGs without exponential freeze', () => {
    const lines = ['graph TD'];
    for (let i = 0; i < 30; i++) {
      lines.push(`A${i} --> B${i}`);
      lines.push(`A${i} --> C${i}`);
      lines.push(`B${i} --> A${i + 1}`);
      lines.push(`C${i} --> A${i + 1}`);
    }
    const t0 = performance.now();
    const res = parseMermaid(lines.join('\n'));
    const dt = performance.now() - t0;
    expect(res.errors).toEqual([]);
    expect(res.nodes).toHaveLength(91);
    expect(dt).toBeLessThan(200);
  });

  it('api.ts handles null JSON error bodies and preserves HTTP status via ApiError on non-JSON errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('null', { status: 500, headers: { 'Content-Type': 'application/json' } })));
    await expect(api.get('/test')).rejects.toBeInstanceOf(ApiError);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('Bad Gateway', { status: 502, headers: { 'Content-Type': 'text/plain' } })));
    await expect(api.get('/test')).rejects.toMatchObject({ status: 502 });
  });
});

describe('QoL store actions and utility exports', () => {
  afterEach(() => {
    useDiagramStore.setState({ copiedStyle: null, recentColors: [] });
  });

  it('copyNodeStyle and pasteNodeStyle capture only visual style fields, bypass history/persist, skip locked nodes, and preserve protected fields', () => {
    vi.useFakeTimers();
    const store = useDiagramStore.getState();
    store.loadProject({
      nodes: [
        {
          id: 'src',
          type: 'shape',
          position: { x: 0, y: 0 },
          width: 160,
          height: 80,
          data: {
            label: 'Source Label',
            shapeType: 'rectangle',
            color: '#fef08a',
            borderColor: '#eab308',
            borderWidth: 4,
            textColor: '#0f172a',
            fontSize: 18,
            fontFamily: 'mono',
            bold: true,
            italic: true,
            align: 'right',
            opacity: 0.75,
            portalId: 'portal-x',
            locked: false,
            imageUrl: 'https://example.com/a.png',
            svgPath: 'M 0 0 L 10 10',
            status: 'done',
            votes: 5,
            reactions: { '🔥': 2 },
            tags: ['core'],
            notes: 'keep me private',
          },
        },
        {
          id: 'unlocked',
          type: 'shape',
          position: { x: 200, y: 0 },
          width: 120,
          height: 120,
          data: {
            label: 'Target Label',
            shapeType: 'circle',
            color: '#ffffff',
            portalId: 'portal-y',
            locked: false,
            imageUrl: 'https://example.com/b.png',
            svgPath: 'M 1 1 L 2 2',
            status: 'todo',
            votes: 1,
            reactions: { '👍': 1 },
            tags: ['target'],
          },
        },
        {
          id: 'locked-node',
          type: 'shape',
          position: { x: 400, y: 0 },
          width: 120,
          height: 120,
          data: {
            label: 'Locked Label',
            shapeType: 'diamond',
            color: '#e5e7eb',
            locked: true,
          },
        },
      ] as any,
      edges: [],
    });

    expect(store.copyNodeStyle('missing-id')).toBe(false);

    // Create an undone step to ensure copyNodeStyle does not clear futureStates or record history
    store.addNode('sticky', { x: 50, y: 50 });
    vi.advanceTimersByTime(300);
    useDiagramStore.temporal.getState().undo();
    expect(useDiagramStore.temporal.getState().futureStates).toHaveLength(1);

    expect(store.copyNodeStyle('src')).toBe(true);
    vi.advanceTimersByTime(300);

    expect(useDiagramStore.temporal.getState().pastStates).toHaveLength(0);
    expect(useDiagramStore.temporal.getState().futureStates).toHaveLength(1);

    const copiedStyle = useDiagramStore.getState().copiedStyle;
    expect(copiedStyle).toEqual({
      color: '#fef08a',
      borderColor: '#eab308',
      borderWidth: 4,
      textColor: '#0f172a',
      fontSize: 18,
      fontFamily: 'mono',
      bold: true,
      italic: true,
      align: 'right',
      opacity: 0.75,
    });

    const persisted = JSON.parse(localStorage.getItem('nodecraft-storage') || '{}');
    expect(persisted.state?.copiedStyle).toBeUndefined();

    // Even if copiedStyle is manually polluted, protected fields must never be overwritten
    useDiagramStore.setState({
      copiedStyle: {
        ...copiedStyle,
        label: 'OVERWRITTEN',
        shapeType: 'diamond',
        portalId: 'hijacked',
        locked: true,
        imageUrl: 'https://evil.test/x.png',
        svgPath: 'M 9 9',
        status: 'in-progress',
        votes: 99,
        reactions: { '❌': 9 },
        tags: ['bad'],
      } as any,
    });

    const updatedCount = useDiagramStore.getState().pasteNodeStyle(['unlocked', 'locked-node', 'nonexistent']);
    expect(updatedCount).toBe(1);

    const unlockedAfter = useDiagramStore.getState().nodes.find((n) => n.id === 'unlocked')!;
    expect(unlockedAfter.data.color).toBe('#fef08a');
    expect(unlockedAfter.data.borderColor).toBe('#eab308');
    expect(unlockedAfter.data.borderWidth).toBe(4);
    expect(unlockedAfter.data.fontFamily).toBe('mono');
    expect(unlockedAfter.data.opacity).toBe(0.75);
    // Protected fields preserved
    expect(unlockedAfter.data.label).toBe('Target Label');
    expect(unlockedAfter.data.shapeType).toBe('circle');
    expect(unlockedAfter.data.portalId).toBe('portal-y');
    expect(unlockedAfter.data.locked).toBe(false);
    expect(unlockedAfter.data.imageUrl).toBe('https://example.com/b.png');
    expect(unlockedAfter.data.svgPath).toBe('M 1 1 L 2 2');
    expect(unlockedAfter.data.status).toBe('todo');
    expect(unlockedAfter.data.votes).toBe(1);
    expect(unlockedAfter.data.reactions).toEqual({ '👍': 1 });
    expect(unlockedAfter.data.tags).toEqual(['target']);

    const lockedAfter = useDiagramStore.getState().nodes.find((n) => n.id === 'locked-node')!;
    expect(lockedAfter.data.color).toBe('#e5e7eb');

    // Paste is undoable
    vi.advanceTimersByTime(300);
    useDiagramStore.temporal.getState().undo();
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'unlocked')!.data.color).toBe('#ffffff');
  });

  it('recentColors deduplicates, caps at 6, ignores non-hex, skips history, and persists', () => {
    vi.useFakeTimers();
    const store = useDiagramStore.getState();
    store.loadProject({ nodes: [], edges: [] });

    store.addRecentColor('transparent');
    store.addRecentColor('not-a-color');
    expect(useDiagramStore.getState().recentColors).toEqual([]);

    const palette = ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777'];
    for (const c of palette) {
      store.addRecentColor(c);
    }
    expect(useDiagramStore.getState().recentColors).toEqual([
      '#777777',
      '#666666',
      '#555555',
      '#444444',
      '#333333',
      '#222222',
    ]);

    // Case-insensitive deduplication moves color to front
    store.addRecentColor('#333333');
    store.addRecentColor('#333333'.toUpperCase());
    expect(useDiagramStore.getState().recentColors[0]).toBe('#333333');
    expect(useDiagramStore.getState().recentColors).toHaveLength(6);

    vi.advanceTimersByTime(300);
    expect(useDiagramStore.temporal.getState().pastStates).toHaveLength(0);

    const persisted = JSON.parse(localStorage.getItem('nodecraft-storage') || '{}');
    expect(persisted.state?.recentColors).toEqual(useDiagramStore.getState().recentColors);
  });

  it('nudgeSelectedNodes moves active unlocked nodes by exact dx/dy, skips locked/portal nodes and children of selected ancestors', () => {
    vi.useFakeTimers();
    useDiagramStore.getState().loadProject({
      snapToGrid: true,
      gridSize: 20,
      nodes: [
        { id: 'free', type: 'shape', position: { x: 100, y: 100 }, selected: true, data: { label: 'Free' } },
        { id: 'locked', type: 'shape', position: { x: 200, y: 200 }, selected: true, data: { label: 'Locked', locked: true } },
        { id: 'other-portal', type: 'shape', position: { x: 300, y: 300 }, selected: true, data: { label: 'Portal', portalId: 'p1' } },
        { id: 'grandparent', type: 'shape', position: { x: 400, y: 400 }, selected: true, data: { label: 'GP' } },
        { id: 'parent', type: 'shape', parentId: 'grandparent', position: { x: 20, y: 20 }, selected: false, data: { label: 'P' } },
        { id: 'grandchild', type: 'shape', parentId: 'parent', position: { x: 10, y: 10 }, selected: true, data: { label: 'GC' } },
      ] as any,
      edges: [],
    });

    useDiagramStore.getState().nudgeSelectedNodes(3, -7);
    const byId = new Map(useDiagramStore.getState().nodes.map((n) => [n.id, n]));
    expect(byId.get('free')!.position).toEqual({ x: 103, y: 93 });
    expect(byId.get('locked')!.position).toEqual({ x: 200, y: 200 });
    expect(byId.get('other-portal')!.position).toEqual({ x: 300, y: 300 });
    expect(byId.get('grandparent')!.position).toEqual({ x: 403, y: 393 });
    expect(byId.get('grandchild')!.position).toEqual({ x: 10, y: 10 });

    // Respects canvas-level lock
    useDiagramStore.getState().setIsLocked(true);
    useDiagramStore.getState().nudgeSelectedNodes(10, 10);
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'free')!.position).toEqual({ x: 103, y: 93 });
    useDiagramStore.getState().setIsLocked(false);

    // Undo restores in one step
    vi.advanceTimersByTime(300);
    useDiagramStore.temporal.getState().undo();
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'free')!.position).toEqual({ x: 100, y: 100 });
  });

  it('addConnectedNodeAt creates connected node with inherited portalId, opposite handle, and exclusive selection', () => {
    useDiagramStore.setState({
      activeCanvasId: 'portal-1',
      nodes: [
        {
          id: 'src-node',
          type: 'shape',
          position: { x: 100, y: 100 },
          width: 160,
          height: 80,
          selected: true,
          data: { label: 'Source', shapeType: 'rectangle', portalId: 'portal-1' },
        },
      ] as any,
      edges: [{ id: 'old-edge', source: 'src-node', target: 'src-node', selected: true }] as any,
    });

    expect(useDiagramStore.getState().addConnectedNodeAt('missing', 'right', { x: 400, y: 100 })).toBeNull();

    const createdId = useDiagramStore.getState().addConnectedNodeAt('src-node', 'right', { x: 420, y: 110 }, 'diamond');
    expect(createdId).toBeTruthy();

    const state = useDiagramStore.getState();
    const src = state.nodes.find((n) => n.id === 'src-node')!;
    const created = state.nodes.find((n) => n.id === createdId)!;
    const oldEdge = state.edges.find((e) => e.id === 'old-edge')!;
    const newEdge = state.edges.find((e) => e.target === createdId)!;

    expect(src.selected).toBe(false);
    expect(oldEdge.selected).toBe(false);
    expect(created.selected).toBe(true);
    expect(created.position).toEqual({ x: 420, y: 110 });
    expect(created.data.shapeType).toBe('diamond');
    expect(created.data.portalId).toBe('portal-1');

    expect(newEdge.source).toBe('src-node');
    expect(newEdge.sourceHandle).toBe('right');
    expect(newEdge.targetHandle).toBe('left');

    const nullHandleId = useDiagramStore.getState().addConnectedNodeAt('src-node', null, { x: 100, y: 300 });
    const nullEdge = useDiagramStore.getState().edges.find((e) => e.target === nullHandleId)!;
    expect(nullEdge.sourceHandle).toBeUndefined();
    expect(nullEdge.targetHandle).toBeUndefined();

    const bottomHandleId = useDiagramStore.getState().addConnectedNodeAt('src-node', 'bottom', { x: 100, y: 500 });
    const bottomEdge = useDiagramStore.getState().edges.find((e) => e.target === bottomHandleId)!;
    expect(bottomEdge.sourceHandle).toBe('bottom');
    expect(bottomEdge.targetHandle).toBe('top');
  });

  it('reverseEdges, updateEdges, and updateEdgesStyle mutate matching edges cleanly', () => {
    useDiagramStore.setState({
      nodes: [
        { id: 'a', type: 'shape', position: { x: 0, y: 0 }, data: { label: 'A' } },
        { id: 'b', type: 'shape', position: { x: 300, y: 0 }, data: { label: 'B' } },
      ] as any,
      edges: [
        {
          id: 'e1',
          source: 'a',
          target: 'b',
          sourceHandle: 'right',
          targetHandle: 'left',
          style: { stroke: '#94a3b8', strokeWidth: 2 },
          markerEnd: { type: 'arrowclosed' as never, width: 20, height: 20, color: '#94a3b8' },
          data: { sourceRatio: 0.2, targetRatio: 0.8 },
        },
        {
          id: 'e2',
          source: 'b',
          target: 'a',
          style: { stroke: '#64748b', strokeWidth: 2 },
          data: { sourceRatio: 0.3 },
        },
      ] as any,
    });

    const store = useDiagramStore.getState();
    store.reverseEdges(['e1', 'e2']);

    let e1 = useDiagramStore.getState().edges.find((e) => e.id === 'e1')!;
    expect(e1.source).toBe('b');
    expect(e1.target).toBe('a');
    expect(e1.sourceHandle).toBe('left');
    expect(e1.targetHandle).toBe('right');
    expect(e1.data).toEqual({ sourceRatio: 0.8, targetRatio: 0.2 });
    expect(e1.markerStart).toEqual({ type: 'arrowclosed', width: 20, height: 20, color: '#94a3b8' });
    expect(e1.markerEnd).toBeUndefined();

    const e2 = useDiagramStore.getState().edges.find((e) => e.id === 'e2')!;
    expect(e2.source).toBe('a');
    expect(e2.target).toBe('b');
    expect(e2.data).toEqual({ targetRatio: 0.3 });

    store.updateEdges(['e1', 'e2'], { type: 'smoothstep', animated: true });
    store.updateEdgesStyle(['e1'], { stroke: '#ef4444', strokeWidth: 5 });

    e1 = useDiagramStore.getState().edges.find((e) => e.id === 'e1')!;
    expect(e1.type).toBe('smoothstep');
    expect(e1.animated).toBe(true);
    expect((e1.style as any).stroke).toBe('#ef4444');
    expect((e1.style as any).strokeWidth).toBe(5);
    expect((e1.markerStart as any).color).toBe('#ef4444');
  });

  it('matchSelectedSize resizes active unlocked selected nodes to match the first selected active node', () => {
    useDiagramStore.setState({
      activeCanvasId: null,
      nodes: [
        {
          id: 'ref',
          type: 'shape',
          position: { x: 0, y: 0 },
          width: 160,
          height: 80,
          measured: { width: 240, height: 110 },
          selected: true,
          data: { label: 'Ref' },
        },
        {
          id: 'target-styled',
          type: 'shape',
          position: { x: 300, y: 0 },
          width: 120,
          height: 60,
          style: { width: 120, height: 60, zIndex: 2 },
          selected: true,
          data: { label: 'Target' },
        },
        {
          id: 'target-locked',
          type: 'shape',
          position: { x: 500, y: 0 },
          width: 100,
          height: 50,
          selected: true,
          data: { label: 'Locked', locked: true },
        },
        {
          id: 'other-portal',
          type: 'shape',
          position: { x: 700, y: 0 },
          width: 90,
          height: 40,
          selected: true,
          data: { label: 'Portal', portalId: 'p1' },
        },
      ] as any,
    });

    useDiagramStore.getState().matchSelectedSize('width');
    let byId = new Map(useDiagramStore.getState().nodes.map((n) => [n.id, n]));
    expect(byId.get('target-styled')!.width).toBe(240);
    expect(byId.get('target-styled')!.height).toBe(60);
    expect(byId.get('target-styled')!.style).toEqual({ width: 240, height: 60, zIndex: 2 });
    expect(byId.get('target-locked')!.width).toBe(100);
    expect(byId.get('other-portal')!.width).toBe(90);

    useDiagramStore.getState().matchSelectedSize('both');
    byId = new Map(useDiagramStore.getState().nodes.map((n) => [n.id, n]));
    expect(byId.get('target-styled')!.height).toBe(110);
    expect(byId.get('target-styled')!.style).toEqual({ width: 240, height: 110, zIndex: 2 });
  });

  it('filterDiagramForCanvas scopes nodes and edges to activeCanvasId and SVG drawing uses borderWidth', () => {
    const nodes = [
      { id: 'm1', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 50, data: { label: 'M1' } },
      { id: 'm2', type: 'shape', position: { x: 200, y: 0 }, width: 100, height: 50, data: { label: 'M2' } },
      { id: 'p1', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 50, data: { label: 'P1', portalId: 'portal-a' } },
      { id: 'p2', type: 'shape', position: { x: 200, y: 0 }, width: 100, height: 50, data: { label: 'P2', portalId: 'portal-a' } },
    ] as any;
    const edges = [
      { id: 'em', source: 'm1', target: 'm2' },
      { id: 'ep', source: 'p1', target: 'p2' },
      { id: 'ecross', source: 'm1', target: 'p1' },
    ] as any;

    const mainView = filterDiagramForCanvas(nodes, edges, null);
    expect(mainView.nodes.map((n) => n.id)).toEqual(['m1', 'm2']);
    expect(mainView.edges.map((e) => e.id)).toEqual(['em']);

    const portalView = filterDiagramForCanvas(nodes, edges, 'portal-a');
    expect(portalView.nodes.map((n) => n.id)).toEqual(['p1', 'p2']);
    expect(portalView.edges.map((e) => e.id)).toEqual(['ep']);

    const drawCustom = {
      id: 'd-custom',
      type: 'shape',
      position: { x: 0, y: 0 },
      width: 200,
      height: 200,
      data: { shapeType: 'drawing', svgPath: 'M 0 0 L 50 50', color: '#ef4444', borderWidth: 7 },
    } as any;
    expect(exportToSVG([drawCustom], [])).toContain('stroke="#ef4444" stroke-width="7"');

    const drawClamped = {
      id: 'd-clamp',
      type: 'shape',
      position: { x: 0, y: 0 },
      width: 200,
      height: 200,
      data: { shapeType: 'drawing', svgPath: 'M 0 0 L 50 50', borderWidth: 0 },
    } as any;
    expect(exportToSVG([drawClamped], [])).toContain('stroke-width="1"');
  });

  it('copySvgToClipboard and copyPngToClipboard write expected clipboard payloads', async () => {
    const writeText = vi.fn(async () => {});
    const write = vi.fn(async () => {});
    class MockClipboardItem {
      items: Record<string, Blob>;
      constructor(items: Record<string, Blob>) {
        this.items = items;
      }
    }
    vi.stubGlobal('ClipboardItem', MockClipboardItem);
    vi.stubGlobal('navigator', { clipboard: { writeText, write } });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Blob(['png-bytes'], { type: 'image/png' }), { status: 200 }))
    );

    await copySvgToClipboard('<svg></svg>');
    expect(writeText).toHaveBeenCalledWith('<svg></svg>');

    await copyPngToClipboard('data:image/png;base64,AAAA');
    expect(fetch).toHaveBeenCalledWith('data:image/png;base64,AAAA');
    expect(write).toHaveBeenCalledTimes(1);
    const writtenItems = (write.mock.calls[0] as unknown as [MockClipboardItem[]])[0];
    expect(writtenItems[0]).toBeInstanceOf(MockClipboardItem);
    expect(writtenItems[0].items['image/png']).toBeInstanceOf(Blob);
    expect(writtenItems[0].items['image/png'].type).toBe('image/png');
  });

  it('exportToMermaid scopes to activeCanvasId and round-trips shapes, quotes, newlines, and edge labels via parseMermaid', () => {
    const nodes = [
      { id: 'u1', type: 'shape', position: { x: 0, y: 0 }, data: { shapeType: 'rectangle', label: 'Say "Hi"\nLine 2' } },
      { id: 'u2', type: 'shape', position: { x: 0, y: 120 }, data: { shapeType: 'diamond', label: 'Valid?' } },
      { id: 'u3', type: 'shape', position: { x: 0, y: 240 }, data: { shapeType: 'circle', label: 'End' } },
      { id: 'u4', type: 'shape', position: { x: 200, y: 240 }, data: { shapeType: 'cylinder', label: 'Users DB' } },
      { id: 'u5', type: 'shape', position: { x: 400, y: 0 }, data: { shapeType: 'rectangle', label: 'Hidden Portal Node', portalId: 'p1' } },
    ] as any;
    const edges = [
      { id: 'e1', source: 'u1', target: 'u2', label: 'next' },
      { id: 'e2', source: 'u2', target: 'u3', label: 'Yes' },
      { id: 'e3', source: 'u2', target: 'u4', animated: true, label: 'store' },
      { id: 'e4', source: 'u1', target: 'u5', label: 'ignored' },
    ] as any;

    const mermaid = exportToMermaid(nodes, edges, null);
    expect(mermaid.startsWith('flowchart TD')).toBe(true);
    expect(mermaid).not.toContain('Hidden Portal Node');
    expect(mermaid).toContain('-->|next|');
    expect(mermaid).toContain('-.->|store|');

    const parsed = parseMermaid(mermaid);
    expect(parsed.errors).toEqual([]);
    expect(parsed.direction).toBe('TD');
    expect(parsed.nodes).toHaveLength(4);
    expect(parsed.edges).toHaveLength(3);

    const byLabel = new Map(parsed.nodes.map((n) => [n.data.label, n]));
    expect(byLabel.get('Say "Hi"\nLine 2')?.data.shapeType).toBe('rectangle');
    expect(byLabel.get('Valid?')?.data.shapeType).toBe('diamond');
    expect(byLabel.get('End')?.data.shapeType).toBe('circle');
    expect(byLabel.get('Users DB')?.data.shapeType).toBe('cylinder');
    expect(parsed.edges.map((e) => e.label)).toEqual(['next', 'Yes', 'store']);
    expect(parsed.edges[2].animated).toBe(true);

    // Portal-scoped Mermaid export
    const portalMermaid = exportToMermaid(nodes, edges, 'p1');
    const parsedPortal = parseMermaid(portalMermaid);
    expect(parsedPortal.errors).toEqual([]);
    expect(parsedPortal.nodes).toHaveLength(1);
    expect(parsedPortal.nodes[0].data.label).toBe('Hidden Portal Node');
    expect(parsedPortal.edges).toHaveLength(0);
  });
});

describe('Audit regression tests', () => {
  afterEach(() => {
    useDiagramStore.setState({ copiedStyle: null, recentColors: [] });
  });

  it('AuthContext clears copiedStyle and recentColors on logout and auth-unauthorized', async () => {
    vi.resetModules();
    const listeners = new Map<string, Set<EventListener>>();
    const mockWin = {
      localStorage,
      addEventListener: (type: string, fn: EventListener) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        listeners.get(type)?.delete(fn);
      },
      dispatchEvent: (evt: Event) => {
        listeners.get(evt.type)?.forEach((fn) => fn(evt));
        return true;
      },
    };
    vi.stubGlobal('window', mockWin);
    let capturedCtx: any;
    const states: any[] = [];
    const effects: Array<() => void | (() => void)> = [];
    let stateIdx = 0;
    const fakeReact = {
      createContext: (def: any) => ({ _def: def, Provider: ({ value, children }: any) => { capturedCtx = value; return children; } }),
      useContext: () => capturedCtx,
      useState: (init: any) => {
        const i = stateIdx++;
        if (!(i in states)) states[i] = typeof init === 'function' ? init() : init;
        return [states[i], (v: any) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }];
      },
      useEffect: (fn: () => void | (() => void)) => { effects.push(fn); },
    };
    vi.doMock('react', () => ({ default: fakeReact, ...fakeReact }));

    const { AuthProvider } = await import('../../src/context/AuthContext');
    const storeMod = await import('../../src/store/useDiagramStore');
    const el: any = AuthProvider({ children: null });
    capturedCtx = el.props.value;
    const cleanups = effects.map((fn) => fn()).filter(Boolean) as Array<() => void>;

    capturedCtx.login('tok-a', { id: 1, username: 'alice' });
    storeMod.useDiagramStore.getState().addNode('rectangle', { x: 10, y: 10 }, { color: '#ff00aa' });
    const srcId = storeMod.useDiagramStore.getState().nodes[0].id;
    storeMod.useDiagramStore.getState().copyNodeStyle(srcId);
    storeMod.useDiagramStore.getState().addRecentColor('#ff00aa');

    capturedCtx.logout();
    expect(storeMod.useDiagramStore.getState().copiedStyle).toBeNull();
    expect(storeMod.useDiagramStore.getState().recentColors).toEqual([]);

    capturedCtx.login('tok-b', { id: 2, username: 'bob' });
    storeMod.useDiagramStore.getState().addNode('rectangle', { x: 20, y: 20 }, { color: '#00ffaa' });
    const bId = storeMod.useDiagramStore.getState().nodes[0].id;
    storeMod.useDiagramStore.getState().copyNodeStyle(bId);
    storeMod.useDiagramStore.getState().addRecentColor('#00ffaa');

    mockWin.dispatchEvent(new Event('auth-unauthorized'));
    expect(storeMod.useDiagramStore.getState().copiedStyle).toBeNull();
    expect(storeMod.useDiagramStore.getState().recentColors).toEqual([]);

    cleanups.forEach((c) => c());
    vi.doUnmock('react');
    vi.resetModules();
  });

  it('exportToSVG anchors left/right aligned text to box edges instead of box center', () => {
    const leftNode = { id: 'l', type: 'shape', position: { x: 100, y: 100 }, width: 200, height: 80, data: { shapeType: 'rectangle', label: 'Left', align: 'left' } } as any;
    const rightNode = { id: 'r', type: 'shape', position: { x: 100, y: 220 }, width: 200, height: 80, data: { shapeType: 'rectangle', label: 'Right', align: 'right' } } as any;
    // offsetX = 100 - 50 = 50 -> node x in SVG = 50, width = 200 -> left edge+12 = 62, right edge-12 = 238
    const svg = exportToSVG([leftNode, rightNode], []);
    expect(svg).toContain('<tspan x="62" dy="0" text-anchor="start">Left</tspan>');
    expect(svg).toContain('<tspan x="238" dy="0" text-anchor="end">Right</tspan>');
  });

  it('exportToSVG expands frame title badge past 120px, rejects empty/multi-comma base64 images, and keeps edge label pills opaque on explicit transparent bg', () => {
    const frameNode = {
      id: 'f1',
      type: 'shape',
      position: { x: 0, y: 0 },
      width: 400,
      height: 300,
      data: { shapeType: 'frame', label: 'Authentication Flow' },
    } as any;
    const frameSvg = exportToSVG([frameNode], []);
    const badgeMatch = frameSvg.match(/<rect x="50" y="50" width="(\d+)" height="22" rx="6"/);
    expect(badgeMatch).not.toBeNull();
    expect(Number(badgeMatch![1])).toBeGreaterThan(120);

    const emptyB64 = { id: 'i1', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 100, data: { shapeType: 'image', imageUrl: 'data:image/png;base64,' } } as any;
    expect(exportToSVG([emptyB64], [])).toContain('Double-click to upload');

    const whitespaceB64 = { id: 'i1w', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 100, data: { shapeType: 'image', imageUrl: 'data:image/png;base64,   ' } } as any;
    expect(exportToSVG([whitespaceB64], [])).toContain('Double-click to upload');

    const commaB64 = { id: 'i2', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 100, data: { shapeType: 'image', imageUrl: 'data:image/png;base64,AAAA,bad!' } } as any;
    expect(exportToSVG([commaB64], [])).toContain('Double-click to upload');

    const n1 = { id: 'n1', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 50, data: { shapeType: 'rectangle', label: 'A' } } as any;
    const n2 = { id: 'n2', type: 'shape', position: { x: 250, y: 0 }, width: 100, height: 50, data: { shapeType: 'rectangle', label: 'B' } } as any;
    const labeledEdge = { id: 'e1', source: 'n1', target: 'n2', label: 'go' } as any;
    const transparentSvg = exportToSVG([n1, n2], [labeledEdge], { includeBackground: true, backgroundColor: 'transparent' });
    expect(transparentSvg).not.toContain('fill="transparent" fill-opacity="0.95"');
  });

  it('exportToSVG and getSmartEdgeRouting agree on default height for nodes without explicit height', () => {
    const a = { id: 'a', type: 'shape', position: { x: 0, y: 0 }, width: 160, data: { shapeType: 'rectangle', label: 'A' } } as any;
    const b = { id: 'b', type: 'shape', position: { x: 0, y: 200 }, width: 160, data: { shapeType: 'rectangle', label: 'B' } } as any;
    const edge = { id: 'e1', source: 'a', target: 'b', sourceHandle: 'bottom', targetHandle: 'top', type: 'straight' } as any;
    const svg = exportToSVG([a, b], [edge]);
    // Node A rect starts at y=50 with default height=50 -> bottom handle must be at y=100, not y=130
    expect(svg).toContain('M 130,100');
  });

  it('useDiagramStore guards zero measured dims in matchSelectedSize, canvas lock in pasteImage, portalId cycles in moveToPortal, and non-string recentColors', () => {
    const store = useDiagramStore.getState();
    store.loadProject({
      nodes: [
        { id: 'ref', type: 'shape', position: { x: 0, y: 0 }, width: 160, height: 80, measured: { width: 0, height: 0 }, selected: true, data: { label: 'Ref' } },
        { id: 'tgt', type: 'shape', position: { x: 200, y: 0 }, width: 120, height: 60, selected: true, data: { label: 'Tgt' } },
      ] as any,
      edges: [],
    });
    store.matchSelectedSize('both');
    const tgt = useDiagramStore.getState().nodes.find((n) => n.id === 'tgt')!;
    expect(tgt.width).toBe(160);
    expect(tgt.height).toBe(80);

    store.setIsLocked(true);
    const countBefore = useDiagramStore.getState().nodes.length;
    store.pasteImage('data:image/png;base64,AAAA', { x: 0, y: 0 });
    expect(useDiagramStore.getState().nodes).toHaveLength(countBefore);
    store.setIsLocked(false);

    // Portal cycle guard: moving outer portal into itself or its descendant portal must be ignored
    useDiagramStore.setState({
      nodes: [
        { id: 'p-outer', type: 'shape', position: { x: 0, y: 0 }, data: { shapeType: 'portal', label: 'Outer' } },
        { id: 'p-inner', type: 'shape', position: { x: 20, y: 20 }, data: { shapeType: 'portal', label: 'Inner', portalId: 'p-outer' } },
      ] as any,
    });
    useDiagramStore.getState().moveToPortal(['p-outer'], 'p-outer');
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'p-outer')!.data.portalId).toBeUndefined();
    useDiagramStore.getState().moveToPortal(['p-outer'], 'p-inner');
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'p-outer')!.data.portalId).toBeUndefined();

    // Corrupted non-string entry in recentColors must not crash addRecentColor
    useDiagramStore.setState({ recentColors: [null as any, '#112233'] });
    expect(() => useDiagramStore.getState().addRecentColor('#445566')).not.toThrow();
    expect(useDiagramStore.getState().recentColors).toEqual(['#445566', '#112233']);
  });

  it('store selection actions scope to activeCanvasId and arrangeSelectedNodesAsTree separates wide sibling roots', () => {
    useDiagramStore.setState({
      activeCanvasId: null,
      nodes: [
        { id: 'm1', type: 'shape', position: { x: 100, y: 100 }, width: 100, height: 50, selected: true, data: { label: 'M1' } },
        { id: 'm2', type: 'shape', position: { x: 300, y: 200 }, width: 100, height: 50, selected: true, data: { label: 'M2' } },
        { id: 'm3', type: 'shape', position: { x: 500, y: 150 }, width: 100, height: 50, selected: true, data: { label: 'M3' } },
        { id: 'hidden', type: 'shape', position: { x: 999, y: 888 }, width: 100, height: 50, selected: true, data: { label: 'Hidden', portalId: 'p1' } },
      ] as any,
      edges: [{ id: 'eh', source: 'hidden', target: 'hidden', selected: true }] as any,
    });

    const store = useDiagramStore.getState();
    store.alignSelectedNodes('left');
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'hidden')!.position).toEqual({ x: 999, y: 888 });

    store.distributeSelectedNodes('horizontal');
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'hidden')!.position).toEqual({ x: 999, y: 888 });

    store.arrangeSelectedNodesAsTree();
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'hidden')!.position).toEqual({ x: 999, y: 888 });

    store.copySelection();
    expect(useDiagramStore.getState().clipboard!.nodes.map((n) => n.id)).not.toContain('hidden');
    expect(useDiagramStore.getState().clipboard!.edges).toHaveLength(0);

    const beforeCount = useDiagramStore.getState().nodes.length;
    store.duplicateSelectedNodes();
    expect(useDiagramStore.getState().nodes).toHaveLength(beforeCount + 3);

    // Re-select main + hidden and verify groupNodes ignores hidden portal node
    useDiagramStore.setState({
      nodes: [
        { id: 'g1', type: 'shape', position: { x: 0, y: 0 }, width: 100, height: 50, selected: true, data: { label: 'G1' } },
        { id: 'g2', type: 'shape', position: { x: 200, y: 0 }, width: 100, height: 50, selected: true, data: { label: 'G2' } },
        { id: 'gh', type: 'shape', position: { x: 999, y: 888 }, width: 100, height: 50, selected: true, data: { label: 'GH', portalId: 'p1' } },
      ] as any,
      edges: [],
    });
    useDiagramStore.getState().groupNodes();
    expect(useDiagramStore.getState().nodes.find((n) => n.id === 'gh')!.parentId).toBeUndefined();

    // Wide second root must not overlap first root in arrangeSelectedNodesAsTree
    const wideNodes: any[] = [
      { id: 'r1', type: 'shape', position: { x: 0, y: 0 }, selected: true, data: { label: 'R1' } },
      { id: 'r1c1', type: 'shape', position: { x: 0, y: 0 }, selected: true, data: { label: 'C1' } },
      { id: 'r1c2', type: 'shape', position: { x: 0, y: 0 }, selected: true, data: { label: 'C2' } },
      { id: 'r2', type: 'shape', position: { x: 0, y: 0 }, selected: true, data: { label: 'R2' } },
    ];
    const wideEdges: any[] = [
      { id: 'w1', source: 'r1', target: 'r1c1' },
      { id: 'w2', source: 'r1', target: 'r1c2' },
    ];
    for (let i = 0; i < 8; i++) {
      wideNodes.push({ id: `r2c${i}`, type: 'shape', position: { x: 0, y: 0 }, selected: true, data: { label: `L${i}` } });
      wideEdges.push({ id: `we${i}`, source: 'r2', target: `r2c${i}` });
    }
    useDiagramStore.setState({ nodes: wideNodes, edges: wideEdges });
    useDiagramStore.getState().arrangeSelectedNodesAsTree();
    const byId = new Map(useDiagramStore.getState().nodes.map((n) => [n.id, n]));
    const r1RightmostChildX = Math.max(byId.get('r1c1')!.position.x, byId.get('r1c2')!.position.x);
    const r2LeftmostChildX = Math.min(...Array.from({ length: 8 }, (_, i) => byId.get(`r2c${i}`)!.position.x));
    expect(r2LeftmostChildX - r1RightmostChildX).toBeGreaterThanOrEqual(180);
  });

  it('parseMermaid handles single-line header with semicolon and quoted semicolons, and exportToMermaid falls back on empty stickerEmoji', () => {
    const singleLine = parseMermaid('graph LR; A --> B');
    expect(singleLine.errors).toEqual([]);
    expect(singleLine.nodes).toHaveLength(2);
    expect(singleLine.edges).toHaveLength(1);

    const headerComment = parseMermaid('flowchart TD; %% comment\nA --> B');
    expect(headerComment.errors).toEqual([]);
    expect(headerComment.nodes).toHaveLength(2);
    expect(headerComment.edges).toHaveLength(1);

    const quotedSemi = parseMermaid('flowchart TD\nA["foo;bar"] --> B');
    expect(quotedSemi.errors).toEqual([]);
    expect(quotedSemi.nodes.map((n) => n.data.label)).toEqual(['foo;bar', 'B']);
    expect(quotedSemi.edges).toHaveLength(1);

    const emptySticker = exportToMermaid(
      [{ id: 's1', type: 'shape', position: { x: 0, y: 0 }, data: { shapeType: 'sticker', stickerEmoji: '', label: 'Star' } }] as any,
      []
    );
    expect(emptySticker).toContain('N1["Star"]');
  });
});
