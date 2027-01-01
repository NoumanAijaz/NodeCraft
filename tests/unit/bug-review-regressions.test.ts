import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
import { parseMermaid } from '../../src/utils/mermaid';
import { useDiagramStore } from '../../src/store/useDiagramStore';

const showToastMock = vi.fn();

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (init: unknown) => [typeof init === 'function' ? (init as () => unknown)() : init, vi.fn()],
    useRef: (init: unknown) => ({ current: init }),
    useEffect: () => {},
    useLayoutEffect: () => {},
    useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useMemo: <T,>(fn: () => T) => fn(),
  };
});

vi.mock('../../src/store/useDiagramStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/store/useDiagramStore')>();
  const storeFn = ((selector?: (s: unknown) => unknown) => {
    const state = actual.useDiagramStore.getState();
    return selector ? selector(state) : state;
  }) as typeof actual.useDiagramStore;
  Object.assign(storeFn, actual.useDiagramStore);
  return {
    ...actual,
    useDiagramStore: storeFn,
  };
});

vi.mock('../../src/context/ToastContext', () => ({
  useToast: () => ({ showToast: showToastMock }),
}));

vi.mock('@xyflow/react', () => ({
  Handle: () => null,
  Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
  NodeResizer: () => null,
  useReactFlow: () => ({
    fitView: vi.fn(),
    getNodes: () => useDiagramStore.getState().nodes,
  }),
  useStore: () => false,
}));

function findElements(
  node: unknown,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
  acc: ReactElement<Record<string, unknown>>[] = []
): ReactElement<Record<string, unknown>>[] {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const item of node) findElements(item, predicate, acc);
    return acc;
  }
  const el = node as ReactElement<Record<string, unknown>>;
  if (el.props) {
    if (predicate(el)) acc.push(el);
    if (el.props.children) findElements(el.props.children, predicate, acc);
  }
  return acc;
}

function getTextContent(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(getTextContent).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return getTextContent((node as ReactElement<{ children?: unknown }>).props?.children);
  }
  return '';
}

afterEach(() => {
  showToastMock.mockReset();
  useDiagramStore.getState().clearCanvas();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Bug review regressions', () => {
  it('does not inflate Mermaid node height from newlines truncated past 300 characters', () => {
    const label = 'x'.repeat(305) + '<br>'.repeat(50);
    const result = parseMermaid(`graph TD\nA["${label}"]`);
    expect(result.nodes).toHaveLength(1);
    expect((result.nodes[0].data as { label: string }).label).toHaveLength(300);
    // Truncated label has only 1 line, so height should remain the default 70px (not 70 + 49*16 = 854px)
    expect(result.nodes[0].height).toBe(70);
  });

  it('rejects unsupported image MIME types (e.g. SVG) in ShapeNode upload without overwriting existing imageUrl', async () => {
    const existingPng = 'data:image/png;base64,iVBORw0KGgo=';
    useDiagramStore.setState({
      nodes: [
        {
          id: 'img-1',
          type: 'shape',
          position: { x: 0, y: 0 },
          width: 200,
          height: 200,
          data: {
            label: '',
            shapeType: 'image',
            imageUrl: existingPng,
          },
        },
      ],
      edges: [],
    });

    // Stub FileReader to simulate reading an SVG file if validation fails to block it early
    class FakeFileReader {
      result: string | null = null;
      onerror: (() => void) | null = null;
      onloadend: (() => void) | null = null;
      readAsDataURL() {
        this.result = 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=';
        this.onloadend?.();
      }
    }
    vi.stubGlobal('FileReader', FakeFileReader);

    const { ShapeNode } = await import('../../src/components/canvas/nodes/ShapeNode');
    const outerFn = (ShapeNode as unknown as { type: (props: Record<string, unknown>) => ReactElement<Record<string, unknown>> }).type;
    const outerTree = outerFn({
      id: 'img-1',
      selected: false,
      data: { label: '', shapeType: 'image', imageUrl: existingPng },
    });
    // ShapeNodeBase wraps ShapeNodeInner (React.memo)
    const innerEl = outerTree.props.children as ReactElement<Record<string, unknown>>;
    const innerFn = (typeof innerEl.type === "function" ? innerEl.type : (innerEl.type as unknown as { type: (props: Record<string, unknown>) => unknown }).type) as (props: Record<string, unknown>) => unknown;
    const tree = innerFn(innerEl.props);

    const fileInputs = findElements(
      tree,
      (el) => el.type === 'input' && el.props.type === 'file'
    );
    expect(fileInputs).toHaveLength(1);
    expect(fileInputs[0].props.accept).toBe('image/png,image/jpeg,image/gif,image/webp');

    const onChange = fileInputs[0].props.onChange as (e: unknown) => void;
    onChange({
      target: {
        files: [{ type: 'image/svg+xml', size: 128 }],
        value: 'bad.svg',
      },
    });

    // Existing valid PNG must NOT be overwritten with an unrenderable SVG data URL
    const storedUrl = (useDiagramStore.getState().nodes[0].data as { imageUrl?: string }).imageUrl;
    expect(storedUrl).toBe(existingPng);
    expect(showToastMock).toHaveBeenCalledWith(expect.stringMatching(/unsupported/i), 'error');
  });

  it('does not falsely claim Clear Canvas in CanvasContextMenu can be undone with Ctrl+Z', async () => {
    // Confirm clearCanvas actually clears undo history
    useDiagramStore.getState().addNode('rectangle', { x: 10, y: 10 });
    expect(useDiagramStore.getState().nodes).toHaveLength(1);

    const confirmMock = vi.fn(() => true);
    vi.stubGlobal('window', {
      confirm: confirmMock,
      innerWidth: 1280,
      innerHeight: 800,
    });

    const { CanvasContextMenu } = await import('../../src/components/canvas/CanvasContextMenu');
    const tree = CanvasContextMenu({
      x: 100,
      y: 100,
      type: 'pane',
      onClose: vi.fn(),
    });

    const buttons = findElements(
      tree,
      (el) => el.type === 'button' && getTextContent(el.props.children).includes('Clear Canvas')
    );
    expect(buttons).toHaveLength(1);

    const onClick = buttons[0].props.onClick as () => void;
    onClick();

    expect(confirmMock).toHaveBeenCalledTimes(1);
    const promptText = String(confirmMock.mock.calls[0][0]);
    expect(promptText).not.toMatch(/undo this|ctrl\+z/i);
    expect(promptText).toMatch(/cannot be undone/i);

    // And verify undo truly cannot restore the cleared node
    useDiagramStore.temporal.getState().undo();
    expect(useDiagramStore.getState().nodes).toHaveLength(0);
  });
});
