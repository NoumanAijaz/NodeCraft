import { expect, test, type Page } from '@playwright/test';

function shape(
  id: string,
  label: string,
  x = 0,
  y = 0,
  extra: Record<string, unknown> = {},
  nodeExtra: Record<string, unknown> = {}
) {
  return {
    id,
    type: 'shape',
    position: { x, y },
    width: 160,
    height: 80,
    ...nodeExtra,
    data: {
      label,
      shapeType: 'rectangle',
      color: '#ffffff',
      borderColor: '#94a3b8',
      borderWidth: 2,
      ...extra,
    },
  };
}

async function openCanvasFixture(
  page: Page,
  nodes: object[],
  edges: object[] = [],
  dataExtra: Record<string, unknown> = {}
) {
  await page.addInitScript(() => {
    localStorage.setItem('nodecraft_token', 'canvas-test');
    localStorage.removeItem('nodecraft_votes');
    localStorage.removeItem('nodecraft_reactions');
  });
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ json: { user: { id: 1, username: 'canvas' } } })
  );
  const project = {
    id: 'canvas-test',
    name: 'Canvas test',
    revision: '1',
    data: { nodes, edges, ...dataExtra },
  };
  await page.route('**/api/projects/canvas-test', (route) =>
    route.fulfill({
      json: route.request().method() === 'GET' ? { project } : { revision: '2' },
    })
  );
  await page.goto('/project/canvas-test');
}

test('Ctrl+Shift+Z redoes an undone action', async ({ page }) => {
  await openCanvasFixture(page, [shape('a', 'Alpha', 100, 100)]);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('n');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);

  // Allow zundo's 250ms history debounce to commit
  await page.waitForTimeout(350);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  await page.keyboard.press('Control+Shift+Z');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
});

test('magnetic snap persists on drop and ignores hidden portal nodes', async ({ page }) => {
  const nodes = [
    shape('a', 'Anchor', 100, 100),
    shape('b', 'Mover', 100, 260),
    shape('portal', 'Portal', -200, -200, { shapeType: 'portal' }, { width: 120, height: 120 }),
    shape('hidden', 'Hidden', 350, 100, { portalId: 'portal' }),
    shape('c', 'Isolated', 300, 420),
  ];
  await openCanvasFixture(page, nodes, [], { snapToGrid: false });

  const nodeA = page.locator('.react-flow__node[data-id="a"]');
  const nodeB = page.locator('.react-flow__node[data-id="b"]');
  const nodeC = page.locator('.react-flow__node[data-id="c"]');
  await expect(nodeA).toBeVisible();

  // Set zoom to 100% so screen pixels == flow units cleanly
  await page.getByTitle('Click to set zoom').click();
  const zoomInput = page.locator('nav input').last();
  await zoomInput.fill('100');
  await zoomInput.press('Enter');
  await page.waitForTimeout(350);

  const aBox = (await nodeA.boundingBox())!;
  const bBox = (await nodeB.boundingBox())!;
  const scale = bBox.width / 160;

  // Drag nodeB away then back within 3 flow units of nodeA.x, and release
  const startX = bBox.x + bBox.width / 2;
  const startY = bBox.y + bBox.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 40 * scale, startY, { steps: 6 });
  await page.mouse.move(startX + 3 * scale, startY, { steps: 6 });
  await expect(page.locator('.bg-pink-500\\/80')).toHaveCount(1);
  await page.mouse.up();

  const bBoxAfter = (await nodeB.boundingBox())!;
  expect(Math.abs(bBoxAfter.x - aBox.x)).toBeLessThan(1.5);

  // Drag nodeC near hidden portal node's x=350 (delta = +53 flow px -> x=353)
  const cBox = (await nodeC.boundingBox())!;
  const cScale = cBox.width / 160;
  const cStartX = cBox.x + cBox.width / 2;
  const cStartY = cBox.y + cBox.height / 2;
  await page.mouse.move(cStartX, cStartY);
  await page.mouse.down();
  await page.mouse.move(cStartX + 53 * cScale, cStartY, { steps: 8 });
  await expect(page.locator('.bg-pink-500\\/80')).toHaveCount(0);
  await page.mouse.up();
});

test('entering a portal clears parent selection so Delete inside portal does not delete the portal', async ({ page }) => {
  const nodes = [
    shape('portal', 'Portal', 0, 0, { shapeType: 'portal' }, { width: 120, height: 120 }),
    shape('main', 'Main', 300, 0),
    shape('child', 'Inside Child', 100, 100, { portalId: 'portal' }),
  ];
  await openCanvasFixture(page, nodes);

  await page.locator('.react-flow__node[data-id="portal"]').getByText('Portal', { exact: true }).dblclick();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();
  // Hidden portal must not still drive ContextToolbar
  await expect(page.getByTitle('Delete Shape')).toHaveCount(0);

  const child = page.locator('.react-flow__node[data-id="child"]');
  await expect(child).toBeVisible();
  await child.click();

  // Only 1 node (child) should be selected — MultiSelectToolbar must not appear
  await expect(page.getByTitle('Delete selection')).toHaveCount(0);
  await expect(page.getByTitle('Delete Shape')).toHaveCount(1);

  await page.keyboard.press('Delete');
  await expect(child).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();

  await page.getByRole('button', { name: /Back to Main Canvas/ }).click();
  await expect(page.locator('.react-flow__node[data-id="portal"]')).toHaveCount(1);

  // Also verify MultiSelectToolbar "Suck in" clears selection on portal entry
  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('Control+a');
  await page.getByTitle('Move selected nodes into portal').click();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();
  await page.keyboard.press('Delete');
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();
});

test('pen and eraser tools do not fire inside Notepad UI and clicking canvas closes Grid Settings', async ({ page }) => {
  await openCanvasFixture(page, [shape('a', 'Alpha', 100, 100)]);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  await page.getByRole('button', { name: 'Board Notepad' }).click();
  const textarea = page.getByPlaceholder(/Jot down notes/);
  await expect(textarea).toBeVisible();

  await page.getByRole('button', { name: 'Pen Tool' }).click();
  const box = (await textarea.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + 120, box.y + 60, { steps: 5 });
  await page.mouse.up();

  // Dragging inside Notepad must not create a Pen Sketch node
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  // Grid Settings dropdown should close when clicking canvas in Pen mode
  await page.getByRole('button', { name: 'Grid Settings' }).click();
  await expect(page.getByText('Grid Size')).toBeVisible();
  await page.locator('.react-flow__pane').click({ position: { x: 80, y: 80 } });
  await expect(page.getByText('Grid Size')).toHaveCount(0);
});

test('typing in Shape Notes inside Board Notepad preserves full text without dropping keystrokes', async ({ page }) => {
  await openCanvasFixture(page, [shape('a', 'Alpha', 100, 100)]);
  await page.locator('.react-flow__node[data-id="a"]').click();

  await page.getByRole('button', { name: 'Board Notepad' }).click();
  await page.getByRole('button', { name: 'Shape Notes' }).click();
  const shapeNotes = page.getByPlaceholder(/Add shape-specific documentation/);
  await expect(shapeNotes).toBeVisible();
  await shapeNotes.click();
  await page.keyboard.type('Hello World');
  await expect(shapeNotes).toHaveValue('Hello World');
});

test('text blocks and rectangles can be dragged by their label text', async ({ page }) => {
  await openCanvasFixture(page, [
    shape('txt', 'Drag Me Here', 100, 100, { shapeType: 'text' }, { width: 120, height: 44 }),
  ]);

  const label = page.locator('.react-flow__node[data-id="txt"]').getByText('Drag Me Here', { exact: true });
  await expect(label).toBeVisible();
  const before = (await label.boundingBox())!;

  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 120, before.y + before.height / 2 + 80, { steps: 6 });
  await page.mouse.up();

  const after = (await label.boundingBox())!;
  expect(after.x - before.x).toBeGreaterThan(80);
  expect(after.y - before.y).toBeGreaterThan(50);
});

test('VoteBadge and ReactionsBar stay synchronized with ContextToolbar mutations', async ({ page }) => {
  await openCanvasFixture(page, [
    shape('a', 'Alpha', 100, 100, { votes: 1, reactions: { '👍': 1 } }),
  ]);
  const node = page.locator('.react-flow__node[data-id="a"]');
  await node.click();

  await page.getByTitle('Vote (+1)').click();
  const voteBadge = node.locator('button[aria-label="Remove vote"], button[aria-label="Click to vote"]');
  await expect(voteBadge).toHaveAttribute('aria-pressed', 'true');
  await expect(voteBadge).toContainText('2');

  await page.getByRole('button', { name: '😀 React' }).hover();
  await page.locator('.group\\/emojis button', { hasText: '❤️' }).click();
  const heartBadge = node.getByRole('button', { name: 'React with ❤️' });
  await expect(heartBadge).toHaveAttribute('aria-pressed', 'true');
});

test('borderWidth 0 renders zero border on rectangle, diamond, and frame', async ({ page }) => {
  await openCanvasFixture(page, [
    shape('rect', 'Rect', 0, 0, { shapeType: 'rectangle', borderWidth: 0 }),
    shape('dia', 'Dia', 240, 0, { shapeType: 'diamond', borderWidth: 0 }),
    shape('frm', 'Frm', 480, 0, { shapeType: 'frame', borderWidth: 0 }),
  ]);

  const rectSurface = page.locator('.react-flow__node[data-id="rect"] > div > div').filter({ hasText: 'Rect' });
  await expect(rectSurface).toHaveCSS('border-top-width', '0px');

  const diaPoly = page.locator('.react-flow__node[data-id="dia"] polygon');
  await expect(diaPoly).toHaveAttribute('stroke-width', '0');

  const frmSurface = page.locator('.react-flow__node[data-id="frm"] > div > div').filter({ hasText: 'Frm' });
  await expect(frmSurface).toHaveCSS('border-top-width', '0px');
});

test('presentation mode blocks editing shortcuts and hides Notepad', async ({ page }) => {
  const nodes = [
    shape('a', 'Slide One', 100, 100),
    shape('b', 'Slide Two', 400, 100),
  ];
  const edges = [{ id: 'e1', source: 'a', target: 'b', type: 'default' }];
  await openCanvasFixture(page, nodes, edges);

  await page.getByRole('button', { name: 'Board Notepad' }).click();
  await expect(page.getByText('Notepad & Outline')).toBeVisible();

  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('p');
  await expect(page.getByText('1 of 2', { exact: true })).toBeVisible();
  await expect(page.getByText('Notepad & Outline')).toHaveCount(0);

  await page.keyboard.press('Space');
  await expect(page.getByText('2 of 2', { exact: true })).toBeVisible();
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  await page.keyboard.press('n');
  await page.keyboard.press('p');

  await expect(page.locator('.react-flow__node[data-id="a"]')).toHaveCount(1);
  await expect(page.locator('.react-flow__node[data-id="b"]')).toHaveCount(1);
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.locator('.react-flow__edge[data-id="e1"]')).toHaveCount(1);
});

test('canvas lock blocks destructive shortcuts, context menu deletes, and SmartEdge handles', async ({ page }) => {
  const nodes = [
    shape('a', 'Node A', 100, 100),
    shape('b', 'Node B', 400, 140),
  ];
  const edges = [{ id: 'e1', source: 'a', target: 'b', type: 'default' }];
  await openCanvasFixture(page, nodes, edges);

  const edgePath = page.locator('.react-flow__edge-path[id="e1"]');
  await expect(edgePath).toBeVisible();
  const edgeBox = (await edgePath.boundingBox())!;
  await page.mouse.click(edgeBox.x + edgeBox.width / 2, edgeBox.y + edgeBox.height / 2);
  await expect(page.locator('.smart-edge-handles')).toHaveCount(1);
  await page.getByTitle('Lock Canvas').click();
  await expect(page.locator('.smart-edge-handles')).toHaveCount(0);

  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);

  // Right-click edge in locked mode must open edge context menu with Delete Connection disabled
  await page.mouse.click(edgeBox.x + edgeBox.width / 2, edgeBox.y + edgeBox.height / 2, { button: 'right' });
  const deleteConn = page.getByRole('button', { name: /Delete Connection/ });
  await expect(deleteConn).toBeVisible();
  await expect(deleteConn).toBeDisabled();
  await deleteConn.click({ force: true });
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);

  // Right-click node in locked mode must open node context menu with Delete disabled
  await page.locator('.react-flow__node[data-id="a"]').click({ button: 'right' });
  const deleteNodeBtn = page.getByRole('button', { name: /Delete/ });
  await expect(deleteNodeBtn).toBeVisible();
  await expect(deleteNodeBtn).toBeDisabled();
  await deleteNodeBtn.click({ force: true });
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
});

test('uploaded images up to 2MB render instead of falling back to upload placeholder', async ({ page }) => {
  await openCanvasFixture(page, [
    shape('img', '', 100, 100, { shapeType: 'image' }, { width: 150, height: 150 }),
  ]);

  const imgNode = page.locator('.react-flow__node[data-id="img"]');
  const fileInput = imgNode.locator('input[type="file"]');
  // 450 KB PNG-header buffer -> base64 ~600 KB (exceeded old 500,000 char cap)
  const payload = Buffer.alloc(450 * 1024, 0x41);
  payload.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  await fileInput.setInputFiles({
    name: 'big.png',
    mimeType: 'image/png',
    buffer: payload,
  });

  await expect(imgNode.locator('img')).toHaveCount(1);
});

test('ContextToolbar preserves portalId when converting a nested portal and displays Portal option', async ({ page }) => {
  const nodes = [
    shape('outer', 'Outer', 0, 0, { shapeType: 'portal' }, { width: 120, height: 120 }),
    shape('inner', 'Inner', 100, 100, { shapeType: 'portal', portalId: 'outer' }, { width: 120, height: 120 }),
  ];
  await openCanvasFixture(page, nodes);

  await page.locator('.react-flow__node[data-id="outer"]').getByText('Outer', { exact: true }).dblclick();
  const inner = page.locator('.react-flow__node[data-id="inner"]');
  await expect(inner).toBeVisible();
  await inner.click();

  const select = page.getByTitle('Convert Shape Type');
  await expect(select).toHaveValue('portal');
  await select.selectOption('rectangle');
  await expect(inner).toBeVisible();
});

test('arrow nudging, F2 rename without breaking Enter sibling, and tool hotkeys', async ({ page }) => {
  await openCanvasFixture(page, [shape('a', 'Alpha', 100, 100)], [], { gridSize: 20 });

  await page.getByTitle('Click to set zoom').click();
  const zoomInput = page.locator('nav input').last();
  await zoomInput.fill('100');
  await zoomInput.press('Enter');
  await page.waitForTimeout(350);

  const nodeA = page.locator('.react-flow__node[data-id="a"]');
  await nodeA.click();
  const before = (await nodeA.boundingBox())!;

  await page.keyboard.press('ArrowRight');
  const afterSmall = (await nodeA.boundingBox())!;
  expect(afterSmall.x - before.x).toBeGreaterThan(0.5);
  expect(afterSmall.x - before.x).toBeLessThan(1.5);

  await page.keyboard.press('Shift+ArrowDown');
  const afterGrid = (await nodeA.boundingBox())!;
  expect(afterGrid.y - afterSmall.y).toBeGreaterThan(18);
  expect(afterGrid.y - afterSmall.y).toBeLessThan(22);

  // F2 opens inline label edit without triggering sibling creation on Enter commit
  await page.keyboard.press('F2');
  const textarea = nodeA.locator('textarea');
  await expect(textarea).toBeFocused();
  await textarea.fill('Beta');
  await textarea.press('Enter');
  await expect(textarea).toHaveCount(0);
  await expect(nodeA.getByText('Beta', { exact: true })).toBeVisible();
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  // Enter when not editing still adds a sibling node
  await page.keyboard.press('Enter');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);

  // Single-key tool switches: b -> Pen, h -> Pan
  await page.keyboard.press('b');
  await expect(page.getByRole('toolbar', { name: 'Pen Tool Options' })).toBeVisible();
  await page.keyboard.press('h');
  await expect(page.getByRole('toolbar', { name: 'Pen Tool Options' })).toHaveCount(0);
});

test('dragging a handle onto empty pane spawns a connected rectangle', async ({ page }) => {
  await openCanvasFixture(page, [shape('src', 'Start', 100, 160)]);
  const srcNode = page.locator('.react-flow__node[data-id="src"]');
  await srcNode.click();

  const rightHandle = srcNode.locator('.react-flow__handle[data-handleid="right"]');
  const handleBox = (await rightHandle.boundingBox())!;
  const startX = handleBox.x + handleBox.width / 2;
  const startY = handleBox.y + handleBox.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 180, startY + 10, { steps: 10 });
  await page.mouse.up();

  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);
});

test('edge double-click inline label edit, reverse direction, and multi-edge toolbar', async ({ page }) => {
  const nodes = [
    shape('a', 'Node A', 100, 100),
    shape('b', 'Node B', 380, 180),
    shape('c', 'Node C', 660, 260),
  ];
  const edges = [
    { id: 'e1', source: 'a', target: 'b', type: 'default', markerEnd: { type: 'arrowclosed' } },
    { id: 'e2', source: 'b', target: 'c', type: 'default', markerEnd: { type: 'arrowclosed' } },
  ];
  await openCanvasFixture(page, nodes, edges);

  const edge1Path = page.locator('.react-flow__edge-path[id="e1"]');
  await expect(edge1Path).toBeVisible();
  const e1Box = (await edge1Path.boundingBox())!;

  // Double-click edge path -> inline input opens, Enter saves
  await page.mouse.dblclick(e1Box.x + e1Box.width / 2, e1Box.y + e1Box.height / 2);
  const edgeInput = page.getByLabel('Edit edge label');
  await expect(edgeInput).toBeFocused();
  await edgeInput.fill('Approved');
  await edgeInput.press('Enter');
  await expect(edgeInput).toHaveCount(0);
  await expect(page.locator('.react-flow__edge[data-id="e1"]').getByText('Approved')).toBeVisible();

  // Escape cancels edit without overwriting saved label
  await page.mouse.dblclick(e1Box.x + e1Box.width / 2, e1Box.y + e1Box.height / 2);
  await expect(edgeInput).toBeFocused();
  await edgeInput.fill('Discarded');
  await edgeInput.press('Escape');
  await expect(edgeInput).toHaveCount(0);
  await expect(page.locator('.react-flow__edge[data-id="e1"]').getByText('Approved')).toBeVisible();

  // Reverse direction flips path start/end direction
  await page.mouse.click(e1Box.x + e1Box.width / 2, e1Box.y + e1Box.height / 2);
  const beforeEndpoints = await edge1Path.evaluate((el) => {
    const p = el as SVGPathElement;
    const len = p.getTotalLength();
    return { startX: p.getPointAtLength(0).x, endX: p.getPointAtLength(len).x };
  });
  expect(beforeEndpoints.startX).toBeLessThan(beforeEndpoints.endX);

  await page.getByRole('button', { name: 'Reverse Direction' }).click();
  const afterEndpoints = await edge1Path.evaluate((el) => {
    const p = el as SVGPathElement;
    const len = p.getTotalLength();
    return { startX: p.getPointAtLength(0).x, endX: p.getPointAtLength(len).x };
  });
  expect(afterEndpoints.startX).toBeGreaterThan(afterEndpoints.endX);

  // Multi-edge selection opens bulk edge toolbar
  const edge2Path = page.locator('.react-flow__edge-path[id="e2"]');
  await expect(edge2Path).toBeVisible();
  const e2Box = (await edge2Path.boundingBox())!;
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.click(e2Box.x + e2Box.width / 2, e2Box.y + e2Box.height / 2);
  await page.keyboard.up('ControlOrMeta');

  await expect(page.getByText('2 edges', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Delete Edges' }).click();
  await expect(page.locator('.react-flow__edge')).toHaveCount(0);
});

test('portal rename input and nested portal breadcrumb navigation', async ({ page }) => {
  const nodes = [
    shape('outer', 'Outer', 100, 100, { shapeType: 'portal' }, { width: 120, height: 120 }),
    shape('inner', 'Inner', 120, 120, { shapeType: 'portal', portalId: 'outer' }, { width: 120, height: 120 }),
    shape('leaf', 'Leaf Node', 150, 150, { portalId: 'inner' }),
  ];
  await openCanvasFixture(page, nodes);

  const outerNode = page.locator('.react-flow__node[data-id="outer"]');
  await outerNode.click();
  const portalNameInput = page.getByLabel('Portal Name');
  await expect(portalNameInput).toHaveValue('Outer');
  await portalNameInput.fill('Architecture');
  await expect(outerNode.getByText('Architecture', { exact: true })).toBeVisible();

  // Double-click enters outer portal -> shows breadcrumb and count
  await outerNode.getByText('Architecture', { exact: true }).dblclick();
  const breadcrumbs = page.getByLabel('Portal breadcrumbs');
  await expect(breadcrumbs).toBeVisible();
  await expect(breadcrumbs.getByText('Architecture', { exact: true })).toBeVisible();
  await expect(breadcrumbs.getByText('1 shape', { exact: true })).toBeVisible();

  // Enter inner portal -> ancestor breadcrumb button navigates back to outer portal
  await page.locator('.react-flow__node[data-id="inner"]').getByText('Inner', { exact: true }).dblclick();
  await expect(page.locator('.react-flow__node[data-id="leaf"]')).toBeVisible();
  await expect(breadcrumbs.getByRole('button', { name: 'Architecture' })).toBeVisible();

  await breadcrumbs.getByRole('button', { name: 'Architecture' }).click();
  await expect(page.locator('.react-flow__node[data-id="inner"]')).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="leaf"]')).toHaveCount(0);
});

test('format painter copy/paste style, match width, pen ink/width, minimap, and timelapse toggle', async ({ page }) => {
  const nodes = [
    shape('a', 'Styled', 80, 140, { color: '#ef4444', borderWidth: 6 }),
    shape('b', 'Target', 340, 140, { color: '#ffffff', borderWidth: 2 }, { width: 240, height: 120 }),
  ];
  await openCanvasFixture(page, nodes);

  const nodeA = page.locator('.react-flow__node[data-id="a"]');
  const nodeB = page.locator('.react-flow__node[data-id="b"]');

  // Copy style from A and paste onto B
  await nodeA.click();
  await page.keyboard.press('Alt+Shift+C');
  await nodeB.click();
  await page.keyboard.press('Alt+Shift+V');

  const bSurface = nodeB.locator('> div > div').filter({ hasText: 'Target' });
  await expect(bSurface).toHaveCSS('background-color', 'rgb(239, 68, 68)');
  await expect(bSurface).toHaveCSS('border-top-width', '6px');

  // Match Width aligns B's width to A's width
  await page.keyboard.down('ControlOrMeta');
  await nodeA.click();
  await page.keyboard.up('ControlOrMeta');
  await page.getByRole('button', { name: 'Match Width' }).click();
  const aBox = (await nodeA.boundingBox())!;
  const bBox = (await nodeB.boundingBox())!;
  expect(Math.abs(bBox.width - aBox.width)).toBeLessThan(2);

  // Pen ink + width controls sit outside .react-flow__renderer and style created drawings
  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } });
  await page.getByRole('button', { name: 'Pen Tool' }).click();
  const penToolbar = page.getByRole('toolbar', { name: 'Pen Tool Options' });
  await expect(penToolbar).toBeVisible();
  await penToolbar.getByRole('button', { name: 'Pen color #ef4444' }).click();
  await penToolbar.getByLabel('Pen Stroke Width').fill('8');

  // Clicking controls must not spawn a drawing node
  await expect(page.locator('.react-flow__node')).toHaveCount(2);

  const paneBox = (await page.locator('.react-flow__pane').boundingBox())!;
  await page.mouse.move(paneBox.x + 80, paneBox.y + 320);
  await page.mouse.down();
  await page.mouse.move(paneBox.x + 180, paneBox.y + 360, { steps: 6 });
  await page.mouse.up();

  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  const drawingPath = page.locator('.react-flow__node svg path').last();
  await expect(drawingPath).toHaveAttribute('stroke', '#ef4444');
  await expect(drawingPath).toHaveAttribute('stroke-width', '8');

  // MiniMap is rendered and interactive (pannable)
  const minimap = page.locator('.react-flow__minimap');
  await expect(minimap).toBeVisible();

  // Toggle Timelapse Player via custom window event and ensure it clears bottom-left bar & minimap
  await page.evaluate(() => window.dispatchEvent(new Event('nodecraft-toggle-timelapse')));
  const playerTitle = page.getByText('Timelapse Player', { exact: true });
  await expect(playerTitle).toBeVisible();
  const playerCard = playerTitle.locator('..').locator('..');
  const playerBox = (await playerCard.boundingBox())!;
  const presentBox = (await page.getByTitle('Enter Presentation Mode (Slideshow)').boundingBox())!;
  const minimapBox = (await minimap.boundingBox())!;
  expect(playerBox.y + playerBox.height).toBeLessThan(presentBox.y);
  expect(playerBox.x + playerBox.width).toBeLessThan(minimapBox.x);
  await page.getByRole('button', { name: 'Close Timelapse Player' }).click();
  await expect(playerTitle).toHaveCount(0);
});

test('selection changes, Escape on context menu, and cancelled/no-op edits preserve redo stack', async ({ page }) => {
  await openCanvasFixture(page, [
    shape('a', 'Alpha', 100, 100),
    shape('portal', 'Portal', 340, 100, { shapeType: 'portal' }, { width: 120, height: 120 }),
  ]);
  const nodeA = page.locator('.react-flow__node[data-id="a"]');
  await expect(nodeA).toBeVisible();

  // Create 1 real undo step: spawn a sticky note (1 -> 2), wait for debounce, undo (2 -> 1)
  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('n');
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  await page.waitForTimeout(350);
  await page.keyboard.press('Control+z');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);

  // Select nodeA, open context menu, press Escape: closes menu WITHOUT deselecting or wiping redo
  await nodeA.click();
  await nodeA.click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Canvas context menu' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: 'Canvas context menu' })).toHaveCount(0);
  await expect(page.getByTitle('Delete Shape')).toHaveCount(1);

  // Press Escape again (deselect), Ctrl+A, Escape, F2+Escape, F2+Enter (no-op), and enter/exit portal
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+a');
  await expect(page.getByTitle('Delete selection')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await nodeA.click();
  await page.keyboard.press('F2');
  const textarea = nodeA.locator('textarea');
  await expect(textarea).toBeFocused();
  await textarea.fill('Cancelled');
  await textarea.press('Escape');
  await expect(nodeA.getByText('Alpha', { exact: true })).toBeVisible();

  await page.keyboard.press('F2');
  await expect(textarea).toBeFocused();
  await textarea.press('Enter');

  await page.locator('.react-flow__node[data-id="portal"]').getByText('Portal', { exact: true }).dblclick();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();
  await page.getByRole('button', { name: /Back to Main Canvas/ }).click();
  await page.waitForTimeout(350);

  // Redo stack must still be intact -> brings back the sticky note
  await page.keyboard.press('Control+Shift+Z');
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
});

test('Enter and Space on focused toolbar buttons do not hijack into sibling creation or pan', async ({ page }) => {
  await openCanvasFixture(page, [shape('a', 'Alpha', 100, 100)]);
  const nodeA = page.locator('.react-flow__node[data-id="a"]');
  await nodeA.click();

  const boldBtn = page.getByTitle('Bold', { exact: true });
  await boldBtn.focus();
  await expect(boldBtn).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  const notepadBtn = page.getByRole('button', { name: 'Board Notepad' });
  await notepadBtn.focus();
  await page.keyboard.press('Space');
  await expect(page.getByText('Notepad & Outline')).toBeVisible();
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
});

test('presentation mode blocks ShapeNode editing, voting, reactions, and portal entry', async ({ page }) => {
  const nodes = [
    shape('a', 'Slide A', 100, 100, { votes: 1, reactions: { '👍': 1 } }),
    shape('portal', 'Portal B', 360, 100, { shapeType: 'portal' }, { width: 120, height: 120 }),
  ];
  await openCanvasFixture(page, nodes);
  await page.getByTitle('Enter Presentation Mode (Slideshow)').click();
  await expect(page.getByText('1 of 2', { exact: true })).toBeVisible();

  const nodeA = page.locator('.react-flow__node[data-id="a"]');
  await nodeA.dblclick();
  await expect(nodeA.locator('textarea')).toHaveCount(0);

  const voteBtn = nodeA.locator('button[aria-label="Click to vote"], button[aria-label="Remove vote"]');
  await voteBtn.click();
  await expect(voteBtn).toContainText('1');

  const reactBtn = nodeA.getByRole('button', { name: 'React with 👍' });
  await reactBtn.click();
  await expect(reactBtn).toContainText('1');

  await page.locator('.react-flow__node[data-id="portal"]').dblclick();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toHaveCount(0);
});

test('AuthorInput does not bleed across stickies and multi-edge arrows keep per-edge colors', async ({ page }) => {
  const nodes = [
    shape('s1', 'Sticky 1', 100, 100, { shapeType: 'sticky', assignee: 'Anonymous' }),
    shape('s2', 'Sticky 2', 320, 100, { shapeType: 'sticky', assignee: 'Anonymous' }),
    shape('r1', 'R1', 100, 300),
    shape('r2', 'R2', 360, 300),
    shape('r3', 'R3', 620, 300),
  ];
  const edges = [
    { id: 'e1', source: 'r1', target: 'r2', type: 'default', style: { stroke: '#ef4444', strokeWidth: 2 } },
    { id: 'e2', source: 'r2', target: 'r3', type: 'default', style: { stroke: '#3b82f6', strokeWidth: 2 } },
  ];
  await openCanvasFixture(page, nodes, edges);

  // Switch between stickies while typing in AuthorInput
  const s1 = page.locator('.react-flow__node[data-id="s1"]');
  const s2 = page.locator('.react-flow__node[data-id="s2"]');
  await s1.click();
  const authorInput = page.getByTitle('Edit Sticky Note Author');
  await authorInput.fill('Alice');
  // Click directly on s2 without pressing Enter
  await s2.click();
  await expect(authorInput).toHaveValue('Anonymous');
  await expect(s1.getByText('Alice', { exact: true })).toBeVisible();
  await expect(s2.getByText('Anonymous', { exact: true })).toBeVisible();

  // Multi-select red e1 and blue e2 -> apply one-way arrow -> each keeps its own stroke color
  const e1Path = page.locator('.react-flow__edge-path[id="e1"]');
  const e2Path = page.locator('.react-flow__edge-path[id="e2"]');
  const e1Box = (await e1Path.boundingBox())!;
  const e2Box = (await e2Path.boundingBox())!;
  await page.mouse.click(e1Box.x + e1Box.width / 2, e1Box.y + e1Box.height / 2);
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.click(e2Box.x + e2Box.width / 2, e2Box.y + e2Box.height / 2);
  await page.keyboard.up('ControlOrMeta');
  await expect(page.getByText('2 edges', { exact: true })).toBeVisible();
  await page.getByTitle('One-way arrow').click();

  const e2Marker = await e2Path.getAttribute('marker-end');
  expect(e2Marker).toContain('#3b82f6');
});

test('Suck in detaches portal node when portal sits inside a moved group', async ({ page }) => {
  const nodes = [
    shape('group-1', '', 200, 160, { color: 'transparent' }, { width: 320, height: 180 }),
    shape('portal', 'Portal', 20, 30, { shapeType: 'portal' }, { parentId: 'group-1', extent: 'parent', width: 100, height: 100 }),
    shape('other', 'Other', 160, 40, {}, { parentId: 'group-1', extent: 'parent', width: 120, height: 80 }),
  ];
  await openCanvasFixture(page, nodes);
  await page.getByTitle('Click to set zoom').click();
  const zoomInput = page.locator('nav input').last();
  await zoomInput.fill('100');
  await zoomInput.press('Enter');
  await page.waitForTimeout(350);

  const portal = page.locator('.react-flow__node[data-id="portal"]');
  const beforePortalBox = (await portal.boundingBox())!;

  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('Control+a');
  await page.getByTitle('Move selected nodes into portal').click();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();

  await page.getByRole('button', { name: /Back to Main Canvas/ }).click();
  await expect(portal).toBeVisible();
  const afterPortalBox = (await portal.boundingBox())!;
  expect(Math.abs(afterPortalBox.x - beforePortalBox.x)).toBeLessThan(2);
  expect(Math.abs(afterPortalBox.y - beforePortalBox.y)).toBeLessThan(2);
});

test('TimeTravelPlayer scrub to 0 within 250ms of an edit lands cleanly at 0', async ({ page }) => {
  await openCanvasFixture(page, [shape('a', 'Alpha', 100, 100)]);
  await expect(page.locator('.react-flow__node')).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new Event('nodecraft-toggle-timelapse')));
  await expect(page.getByText('Timelapse Player', { exact: true })).toBeVisible();

  // Step 1 (committed)
  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('n');
  await page.waitForTimeout(350);
  await expect(page.getByText('1 / 1', { exact: true })).toBeVisible();

  // Step 2 (pending within 250ms debounce) -> immediately scrub slider to 0
  await page.keyboard.press('n');
  const slider = page.getByLabel('History timeline');
  await slider.evaluate((el) => {
    const input = el as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, '0');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.getByText(/^0 \/ /)).toBeVisible();
});
