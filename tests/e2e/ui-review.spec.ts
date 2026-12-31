import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function createSession(page: Page) {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
  const registered = await page.request.post('/api/auth/register', {
    data: {
      username: `ui_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      password: 'Test-password-123',
    },
  });
  expect(registered.status()).toBe(201);
  const { token, user } = await registered.json();
  await page.addInitScript(
    ({ t, u }) => {
      localStorage.setItem('nodecraft_token', t);
      localStorage.setItem('nodecraft_user', JSON.stringify(u));
    },
    { t: token, u: user }
  );
  return { Authorization: `Bearer ${token}` };
}

async function createProject(page: Page, headers: Record<string, string>, name: string) {
  const response = await page.request.post('/api/projects', { headers, data: { name } });
  expect(response.status()).toBe(201);
  const { project } = await response.json();
  return project.id as string;
}

function shape(id: string, label: string, x = 0, y = 0, extraData: Record<string, unknown> = {}) {
  return {
    id,
    type: 'shape',
    position: { x, y },
    width: 160,
    height: 80,
    data: { label, shapeType: 'rectangle', ...extraData },
  };
}

async function openMockedEditor(
  page: Page,
  nodes: object[],
  edges: object[] = [],
  options: { onPut?: (body: any) => void; versions?: object[] } = {}
) {
  await page.addInitScript(() => {
    localStorage.setItem('nodecraft_token', 'ui-review-token');
    localStorage.setItem('nodecraft_user', JSON.stringify({ id: 1, username: 'reviewer' }));
  });
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ json: { user: { id: 1, username: 'reviewer' } } })
  );
  await page.route('**/api/projects/ui-fixture/versions**', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { versions: options.versions ?? [] } });
    }
    return route.fulfill({ status: 201, json: { message: 'Version saved', version: { seq: 1 } } });
  });
  const project = {
    id: 'ui-fixture',
    name: 'UI Review Fixture',
    revision: 'rev-1',
    data: { nodes, edges },
  };
  await page.route('**/api/projects/ui-fixture', async (route) => {
    if (route.request().method() === 'PUT') {
      options.onPut?.(route.request().postDataJSON());
      return route.fulfill({ json: { revision: 'rev-2' } });
    }
    return route.fulfill({ json: { project } });
  });
  await page.goto('/project/ui-fixture');
}

test('CommandPalette refreshes renamed and moved nodes without stale cache', async ({ page }) => {
  await openMockedEditor(page, [shape('n1', 'Initial Node', 100, 100)]);
  const node = page.locator('.react-flow__node[data-id="n1"]');
  await expect(node).toBeVisible();

  // Rename node while nodeCount stays 1
  await node.getByText('Initial Node', { exact: true }).dblclick();
  const textarea = node.locator('textarea');
  await expect(textarea).toBeFocused();
  await textarea.fill('Auth Gateway');
  await textarea.press('Enter');
  await expect(node.getByText('Auth Gateway', { exact: true })).toBeVisible();

  // Drag node far away so its position changes while nodeCount stays 1
  const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 650, box.y + box.height / 2 + 300, { steps: 8 });
  await page.mouse.up();

  // Pan viewport away so the node is off-screen
  const pane = page.locator('.react-flow__pane');
  const paneBox = (await pane.boundingBox())!;
  await page.mouse.move(paneBox.x + 80, paneBox.y + 80);
  await page.mouse.down();
  await page.mouse.move(paneBox.x + 80 + 1200, paneBox.y + 80 + 800, { steps: 5 });
  await page.mouse.up();

  // Open CommandPalette and search for the new label
  await page.keyboard.press('Control+k');
  const paletteInput = page.getByPlaceholder('Type a command or search nodes…');
  await expect(paletteInput).toBeFocused();
  await paletteInput.fill('Auth Gateway');
  const item = page.getByRole('button', { name: /Go to: Auth Gateway/ });
  await expect(item).toBeVisible();
  await item.click();

  // Camera should center on the node's updated post-drag position
  await expect.poll(async () => {
    const vp = (await page.locator('.react-flow').boundingBox())!;
    const nb = (await node.boundingBox())!;
    return Math.abs(vp.x + vp.width / 2 - (nb.x + nb.width / 2));
  }).toBeLessThan(80);
});

test('Modals close on Escape and prevent Delete/Tab shortcuts from reaching Canvas', async ({ page }) => {
  await openMockedEditor(page, [shape('keep', 'Keep Me', 100, 100)]);
  const keepNode = page.locator('.react-flow__node[data-id="keep"]');
  await keepNode.click();
  await expect(keepNode).toHaveClass(/selected/);

  // 1. MermaidImportModal: focus button, press Tab & Delete, then Escape
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Import Mermaid...' }).click();
  await expect(page.getByRole('heading', { name: 'Import from Mermaid' })).toBeVisible();
  await page.getByRole('button', { name: 'Insert example' }).click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Delete');
  await expect(keepNode).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Import from Mermaid' })).toHaveCount(0);
  await expect(keepNode).toHaveClass(/selected/);

  // 2. VersionHistoryModal: focus button, press Delete, then Escape
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Version History...' }).click();
  await expect(page.getByRole('heading', { name: 'Version History' })).toBeVisible();
  await page.getByRole('button', { name: 'Snapshot now' }).focus();
  await page.keyboard.press('Delete');
  await expect(keepNode).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Version History' })).toHaveCount(0);
  await expect(keepNode).toHaveClass(/selected/);

  // 3. CommandPalette: Tab onto a result button, press ArrowDown & Delete, then Escape
  await page.keyboard.press('Control+k');
  await expect(page.getByPlaceholder('Type a command or search nodes…')).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Delete');
  await expect(keepNode).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByPlaceholder('Type a command or search nodes…')).toHaveCount(0);
  await expect(keepNode).toHaveClass(/selected/);

  // 4. ShortcutsModal: open with '?', focus Close button, press Delete & Escape
  await page.keyboard.press('?');
  const shortcutsHeading = page.getByRole('heading', { name: 'Keyboard Shortcuts', level: 2 });
  await expect(shortcutsHeading).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).focus();
  await page.keyboard.press('Delete');
  await expect(keepNode).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(shortcutsHeading).toHaveCount(0);
  await expect(keepNode).toHaveClass(/selected/);
});

test('File Open rejects invalid JSON without wiping canvas and Import JSON marks cloud project Unsaved until saved', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'showOpenFilePicker');
    Reflect.deleteProperty(Window.prototype, 'showOpenFilePicker');
  });
  const savedBodies: any[] = [];
  await openMockedEditor(page, [shape('orig', 'Original Node', 100, 100)], [], {
    onPut: (body) => savedBodies.push(body),
  });
  await expect(page.getByText('Original Node', { exact: true })).toBeVisible();

  // File -> Open... with non-diagram JSON `{ hello: 'world' }`
  const invalidChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: /^Open\.\.\./ }).click();
  await (await invalidChooser).setFiles({
    name: 'not-a-diagram.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ hello: 'world' })),
  });
  await expect(page.getByText(/Invalid project file format/)).toBeVisible();
  await expect(page.getByText('Original Node', { exact: true })).toBeVisible();

  // File -> Import JSON... with valid diagram must show Unsaved (not Cloud Saved) and autosave
  const validChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Import JSON...' }).click();
  await (await validChooser).setFiles({
    name: 'imported.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ nodes: [shape('imp', 'Imported Node', 120, 120)], edges: [] })),
  });
  await expect(page.getByText('Imported Node', { exact: true })).toBeVisible();
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
  await expect.poll(() => savedBodies.some((b) => b?.data?.nodes?.[0]?.id === 'imp'), { timeout: 6000 }).toBe(true);
});

test('Mermaid import exits active portal so imported nodes are immediately visible', async ({ page }) => {
  await openMockedEditor(page, [
    { ...shape('portal-1', 'My Portal', 100, 100), data: { label: 'My Portal', shapeType: 'portal' } },
  ]);
  await page.locator('.react-flow__node[data-id="portal-1"]').getByText('My Portal', { exact: true }).dblclick();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();

  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Import Mermaid...' }).click();
  await page.getByRole('button', { name: 'Insert example' }).click();
  await page.getByRole('button', { name: 'Import to canvas' }).click();

  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toHaveCount(0);
  await expect(page.getByText('Is it working?', { exact: true })).toBeVisible();
});

test('TopNav search, Sidebar Outline, and CommandPalette switch portals when jumping to a portal node', async ({ page }) => {
  await openMockedEditor(page, [
    { ...shape('p1', 'SubPortal', 50, 50), data: { label: 'SubPortal', shapeType: 'portal' } },
    shape('inner', 'Secret Node', 200, 200, { portalId: 'p1' }),
    { ...shape('frame1', 'Portal Frame', 150, 150, { portalId: 'p1', shapeType: 'frame' }), width: 400, height: 300 },
  ]);

  // 1. TopNav Search -> jumps into portal p1
  const searchInput = page.getByPlaceholder('Search nodes...');
  await searchInput.fill('Secret Node');
  await page.getByRole('button', { name: /Secret Node/ }).click();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="inner"]')).toBeVisible();

  // Return to Main Canvas
  await page.getByRole('button', { name: /Back to Main Canvas/ }).click();
  await expect(page.locator('.react-flow__node[data-id="inner"]')).toHaveCount(0);

  // 2. Sidebar Outline -> clicking Portal Frame switches into portal p1
  await page.getByRole('button', { name: 'Outline' }).click();
  await page.getByRole('button', { name: /1\. Portal Frame/ }).click();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="frame1"]')).toBeVisible();

  // Return to Main Canvas
  await page.getByRole('button', { name: /Back to Main Canvas/ }).click();
  await expect(page.locator('.react-flow__node[data-id="inner"]')).toHaveCount(0);

  // 3. CommandPalette Go to -> switches into portal p1
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Type a command or search nodes…').fill('Secret Node');
  await page.getByRole('button', { name: /Go to: Secret Node/ }).click();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="inner"]')).toBeVisible();
});

test('Clicking Dashboard flushes pending unsaved edits before leaving the editor', async ({ page }) => {
  const headers = await createSession(page);
  const id = await createProject(page, headers, 'Flush Before Dashboard');
  await page.goto(`/project/${id}`);

  await page.getByRole('button', { name: 'Board Notepad' }).click();
  const note = page.getByPlaceholder(/Jot down notes/);
  await note.fill('Edited right before clicking Dashboard');
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();

  // Immediately click Dashboard before the 3s debounce autosave fires
  await page.getByRole('button', { name: /Dashboard/ }).click();
  await expect(page).toHaveURL(/\/dashboard/);

  // Reopen the project and verify the note survived on the server
  await page.getByText('Flush Before Dashboard', { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/project/${id}$`));
  await page.getByRole('button', { name: 'Board Notepad' }).click();
  await expect(page.getByPlaceholder(/Jot down notes/)).toHaveValue('Edited right before clicking Dashboard');
});

test('VersionHistoryModal prevents duplicate snapshots on rapid Enter presses', async ({ page }) => {
  let postCount = 0;
  let releasePost!: () => void;
  const gate = new Promise<void>((resolve) => { releasePost = resolve; });

  await openMockedEditor(page, [shape('n1', 'One', 100, 100)]);
  await page.unroute('**/api/projects/ui-fixture/versions**');
  await page.route('**/api/projects/ui-fixture/versions**', async (route) => {
    if (route.request().method() === 'POST') {
      postCount += 1;
      await gate;
      return route.fulfill({ status: 201, json: { message: 'Version saved', version: { seq: postCount } } });
    }
    return route.fulfill({ json: { versions: [] } });
  });

  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Version History...' }).click();
  const labelInput = page.getByPlaceholder(/Optional label/);
  await labelInput.fill('Milestone');
  await labelInput.press('Enter');
  await labelInput.press('Enter');
  expect(postCount).toBe(1);
  releasePost();
  await expect(page.getByText('Version snapshot saved', { exact: true })).toBeVisible();
});

test('DashboardPage prevents duplicate DELETE requests on rapid delete clicks', async ({ page }) => {
  const headers = await createSession(page);
  const id = await createProject(page, headers, 'Delete Once');

  let deleteCalls = 0;
  let releaseDelete!: () => void;
  const deleteGate = new Promise<void>((resolve) => { releaseDelete = resolve; });
  await page.route(`**/api/projects/${id}`, async (route) => {
    if (route.request().method() === 'DELETE') {
      deleteCalls += 1;
      await deleteGate;
    }
    await route.continue();
  });

  await page.goto('/dashboard');
  await page.getByText('Delete Once', { exact: true }).hover();
  await page.getByTitle('Delete').click();
  const confirmDelete = page.locator('button', { hasText: /^Delete$/ });
  await confirmDelete.evaluate((btn: HTMLButtonElement) => {
    btn.click();
    btn.click();
  });
  expect(deleteCalls).toBe(1);
  releaseDelete();

  await expect(page.getByText('Document deleted', { exact: true })).toBeVisible();
  await expect(page.getByText('Delete Once', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Project not found')).toHaveCount(0);
});

test('ProjectEditor handles load errors cleanly and CommandPalette respects canvas lock', async ({ page }) => {
  await openMockedEditor(page, [shape('n1', 'Initial', 100, 100)]);

  // Make canvas dirty, then lock it and try CommandPalette -> Add Rectangle
  const node = page.locator('.react-flow__node[data-id="n1"]');
  await node.getByText('Initial', { exact: true }).dblclick();
  const textarea = node.locator('textarea');
  await textarea.fill('Dirty Label');
  await textarea.press('Enter');

  await page.getByTitle('Lock Canvas').click();
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Type a command or search nodes…').fill('Add Rectangle');
  await page.getByRole('button', { name: /Add Rectangle/ }).click();
  await expect(page.getByText('Canvas is locked', { exact: true })).toBeVisible();
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  // Route to a failing project ID and ensure beforeunload does not warn on Error screen
  await page.route('**/api/projects/missing-doc', (route) =>
    route.fulfill({ status: 404, json: { error: 'Project not found' } })
  );
  await page.evaluate(() => {
    history.pushState({}, '', '/project/missing-doc');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('heading', { name: 'Error Loading Document' })).toBeVisible();

  const beforeUnloadCancelled = await page.evaluate(() => {
    const evt = new Event('beforeunload', { cancelable: true });
    return !window.dispatchEvent(evt);
  });
  expect(beforeUnloadCancelled).toBe(false);
});

test('TopNav and CommandPalette export SVG with transparent default or white background option', async ({ page }) => {
  await openMockedEditor(page, [shape('n1', 'Vector Box', 100, 100)]);

  // TopNav Export -> Transparent (should not emit full-canvas background rect even if theme/canvas changes)
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const transparentDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /Export as SVG \(Transparent\)/ }).click();
  const transparentDownload = await transparentDownloadPromise;
  expect(transparentDownload.suggestedFilename()).toBe('UI_Review_Fixture.svg');
  const transparentSvg = await readFile((await transparentDownload.path())!, 'utf8');
  expect(transparentSvg).toContain('<svg');
  expect(transparentSvg).not.toMatch(/<\/defs>\s*<rect width="\d+" height="\d+"/);

  // TopNav Export -> White background
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const whiteDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /Export as SVG \(White\)/ }).click();
  const whiteDownload = await whiteDownloadPromise;
  expect(whiteDownload.suggestedFilename()).toBe('UI_Review_Fixture.svg');
  const whiteSvg = await readFile((await whiteDownload.path())!, 'utf8');
  expect(whiteSvg).toMatch(/<\/defs>\s*<rect width="\d+" height="\d+" fill="#ffffff" \/>/);

  // Command Palette offers both Transparent (first/default) and White SVG export
  await page.keyboard.press('Control+k');
  const input = page.getByPlaceholder('Type a command or search nodes…');
  await input.fill('Export SVG');
  const paletteTransparentPromise = page.waitForEvent('download');
  await input.press('Enter');
  const paletteTransparentSvg = await readFile((await (await paletteTransparentPromise).path())!, 'utf8');
  expect(paletteTransparentSvg).not.toMatch(/<\/defs>\s*<rect width="\d+" height="\d+"/);

  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Type a command or search nodes…').fill('Export SVG');
  const paletteWhiteDownloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /Export SVG \(White Background\)/ }).click();
  const paletteWhiteSvg = await readFile((await (await paletteWhiteDownloadPromise).path())!, 'utf8');
  expect(paletteWhiteSvg).toMatch(/<\/defs>\s*<rect width="\d+" height="\d+" fill="#ffffff" \/>/);
});

test('CommandPalette searches >100-node diagrams without truncating later nodes', async ({ page }) => {
  const manyNodes = Array.from({ length: 125 }, (_, idx) => {
    const num = idx + 1;
    const label = num === 125 ? 'Zeta Target 125' : `Catalog Item ${num}`;
    return shape(`n-${num}`, label, (idx % 10) * 220, Math.floor(idx / 10) * 140);
  });
  await openMockedEditor(page, manyNodes);
  await expect(page.locator('.react-flow__node[data-id="n-1"]')).toBeVisible();

  await page.keyboard.press('Control+k');
  const paletteInput = page.getByPlaceholder('Type a command or search nodes…');
  await paletteInput.fill('Zeta Target 125');
  const targetItem = page.getByRole('button', { name: /Go to: Zeta Target 125/ });
  await expect(targetItem).toBeVisible();
  await targetItem.click();

  await expect(page.locator('.react-flow__node[data-id="n-125"]')).toHaveClass(/selected/);
});

test('TopNav inline project rename syncs revision and preserves dirty cloud edits', async ({ page }) => {
  const headers = await createSession(page);
  const id = await createProject(page, headers, 'Original Cloud Title');
  await page.goto(`/project/${id}`);

  const titleText = page.getByText('Original Cloud Title', { exact: true });
  await expect(titleText).toBeVisible();
  await expect(page.getByText('Cloud Saved', { exact: true })).toBeVisible();

  // Make an unsaved dirty edit before renaming
  await page.getByRole('button', { name: 'Board Notepad' }).click();
  const note = page.getByPlaceholder(/Jot down notes/);
  await note.fill('Dirty note kept across rename');
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();

  // Pressing Escape cancels inline rename without mutating the title
  await titleText.click();
  const titleInput = page.getByLabel('Project name');
  await expect(titleInput).toBeFocused();
  await titleInput.fill('Aborted Rename');
  await titleInput.press('Escape');
  await expect(page.getByText('Original Cloud Title', { exact: true })).toBeVisible();

  // Commit inline rename with Enter, then save dirty edits with zero 409 conflicts
  await page.getByText('Original Cloud Title', { exact: true }).click();
  await expect(titleInput).toBeFocused();
  const renameResponsePromise = page.waitForResponse(
    (res) => res.url().endsWith(`/api/projects/${id}/rename`) && res.request().method() === 'PUT'
  );
  await titleInput.fill('Renamed Cloud Title');
  await titleInput.press('Enter');
  const renameRes = await renameResponsePromise;
  expect(renameRes.status()).toBe(200);
  const renameJson = await renameRes.json();
  expect(typeof renameJson.revision).toBe('string');

  await expect(page.getByText('Renamed Cloud Title', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Cloud Saved', { exact: true })).toBeVisible();
  await expect(page.getByText(/cloud changed/i)).toHaveCount(0);

  // Reload to confirm both the new title and dirty note survived on the server
  await page.reload();
  await expect(page.getByText('Renamed Cloud Title', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Board Notepad' }).click();
  await expect(page.getByPlaceholder(/Jot down notes/)).toHaveValue('Dirty note kept across rename');
});

test('TopNav zoom presets, enriched search keyboard nav, Timelapse trigger, and ShortcutsModal accuracy', async ({ page }) => {
  await openMockedEditor(page, [
    shape('n1', 'Alpha Gateway', 100, 100, { tags: ['edge-auth'], assignee: 'Alice', notes: 'Handles JWT rotation' }),
    shape('n2', 'Beta Queue', 600, 300, { tags: ['async'], assignee: 'Bob', notes: 'Processes jobs' }),
  ]);

  await page.evaluate(() => {
    (window as any).__timelapseEvents = 0;
    window.addEventListener('nodecraft-toggle-timelapse', () => {
      (window as any).__timelapseEvents += 1;
    });
  });

  // Zoom presets menu
  const presetsTrigger = page.getByRole('button', { name: 'Zoom presets' });
  await expect(presetsTrigger).toHaveAttribute('aria-expanded', 'false');
  await presetsTrigger.click();
  await expect(presetsTrigger).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('button', { name: '150%' }).click();
  await expect(page.getByTitle('Click to set zoom')).toHaveText('150%');

  await presetsTrigger.click();
  await page.getByRole('button', { name: '50%', exact: true }).click();
  await expect(page.getByTitle('Click to set zoom')).toHaveText('50%');

  // Custom zoom click-to-type remains functional
  await page.getByTitle('Click to set zoom').click();
  const zoomInput = page.locator('nav input').last();
  await zoomInput.fill('125');
  await zoomInput.press('Enter');
  await expect(page.getByTitle('Click to set zoom')).toHaveText('125%');

  // Enriched TopNav search (notes + assignee) & ArrowDown + Enter navigation
  const searchInput = page.getByPlaceholder('Search nodes...');
  await searchInput.fill('JWT rotation');
  await expect(page.getByRole('button', { name: /Alpha Gateway/ })).toBeVisible();

  await searchInput.fill('Bob');
  await expect(page.getByRole('button', { name: /Beta Queue/ })).toBeVisible();

  await searchInput.fill('a');
  await searchInput.press('ArrowDown');
  await searchInput.press('Enter');
  await expect(page.locator('.react-flow__node[data-id="n2"]')).toHaveClass(/selected/);

  // Timelapse History trigger in TopNav & CommandPalette
  await page.getByRole('button', { name: 'Timelapse History' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__timelapseEvents)).toBe(1);

  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Type a command or search nodes…').fill('Toggle Timelapse History');
  await page.getByRole('button', { name: /Toggle Timelapse History/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__timelapseEvents)).toBe(2);

  // ShortcutsModal reflects updated shortcuts
  await page.keyboard.press('?');
  await expect(page.getByRole('heading', { name: 'Keyboard Shortcuts', level: 2 })).toBeVisible();
  await expect(page.getByText('F2 / Double-click')).toBeVisible();
  await expect(page.getByText('Shift + Arrow')).toBeVisible();
  await expect(page.getByText('Alt + Shift + C')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('Sidebar click and Enter place shapes at viewport center and respect canvas lock', async ({ page }) => {
  await openMockedEditor(page, []);
  const sidebar = page.locator('aside');

  await sidebar.getByRole('button', { name: 'Rectangle' }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(1);

  // Focus Circle button while Rectangle is selected and press Enter (must add Circle, not a sibling node)
  const circleBtn = sidebar.getByRole('button', { name: 'Circle' });
  await circleBtn.focus();
  await circleBtn.press('Enter');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);

  // Newly added Circle should be near the viewport center
  const rfBox = (await page.locator('.react-flow').boundingBox())!;
  const circleBox = (await page.locator('.react-flow__node').last().boundingBox())!;
  expect(Math.abs(rfBox.x + rfBox.width / 2 - (circleBox.x + circleBox.width / 2))).toBeLessThan(80);
  expect(Math.abs(rfBox.y + rfBox.height / 2 - (circleBox.y + circleBox.height / 2))).toBeLessThan(80);

  // Locked canvas prevents Sidebar click placement
  await page.getByTitle('Lock Canvas').click();
  const diamondBtn = sidebar.getByRole('button', { name: 'Diamond' });
  await expect(diamondBtn).toBeDisabled();
  await diamondBtn.click({ force: true });
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
});

test('Copy as Mermaid and SVG exports are scoped to the active canvas or portal', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__copiedClipboard = '';
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as any).__copiedClipboard = text;
        },
        readText: async () => (window as any).__copiedClipboard,
        write: async () => {},
      },
    });
  });

  await openMockedEditor(
    page,
    [
      shape('m1', 'Main Alpha', 100, 100),
      shape('m2', 'Main Beta', 400, 100),
      { ...shape('p1', 'SubPortal', 100, 300), data: { label: 'SubPortal', shapeType: 'portal' } },
      shape('in1', 'Portal Secret', 5000, 5000, { portalId: 'p1' }),
    ],
    [{ id: 'e-main', source: 'm1', target: 'm2', label: 'calls' }]
  );

  // Main canvas SVG export excludes hidden portal node
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const mainSvgPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /Export as SVG \(Transparent\)/ }).click();
  const mainSvg = await readFile((await (await mainSvgPromise).path())!, 'utf8');
  expect(mainSvg).toContain('Main Alpha');
  expect(mainSvg).not.toContain('Portal Secret');

  // Main canvas Copy as Mermaid excludes hidden portal node
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByRole('button', { name: /Copy as Mermaid/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__copiedClipboard)).toContain('Main Alpha');
  const mainMermaid = await page.evaluate(() => (window as any).__copiedClipboard as string);
  expect(mainMermaid).toContain('calls');
  expect(mainMermaid).not.toContain('Portal Secret');

  // Enter SubPortal -> active portal badge appears & exports are scoped to SubPortal
  await page.locator('.react-flow__node[data-id="p1"]').getByText('SubPortal', { exact: true }).dblclick();
  await expect(page.getByTestId('active-portal-badge')).toHaveText('SubPortal');

  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Type a command or search nodes…').fill('Copy as Mermaid');
  await page.getByRole('button', { name: /Copy as Mermaid/ }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__copiedClipboard)).toContain('Portal Secret');
  const portalMermaid = await page.evaluate(() => (window as any).__copiedClipboard as string);
  expect(portalMermaid).not.toContain('Main Alpha');

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const portalSvgPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /Export as SVG \(Transparent\)/ }).click();
  const portalSvg = await readFile((await (await portalSvgPromise).path())!, 'utf8');
  expect(portalSvg).toContain('Portal Secret');
  expect(portalSvg).not.toContain('Main Alpha');
});

test('TopNav fits cleanly without horizontal overflow at 1280px and 1440px', async ({ page }) => {
  await openMockedEditor(page, [
    shape('n1', 'Node One', 100, 100, { tags: ['backend', 'critical'] }),
    { ...shape('p1', 'Portal Alpha Workspace', 300, 100), data: { label: 'Portal Alpha Workspace', shapeType: 'portal' } },
    shape('in1', 'Inner Node', 100, 100, { portalId: 'p1' }),
  ]);
  await page.locator('.react-flow__node[data-id="p1"]').getByText('Portal Alpha Workspace', { exact: true }).dblclick();
  await expect(page.getByTestId('active-portal-badge')).toBeVisible();

  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(() => {
      const nav = document.querySelector('nav');
      return nav ? { scrollWidth: nav.scrollWidth, innerWidth: window.innerWidth } : null;
    });
    expect(overflow).not.toBeNull();
    expect(overflow!.scrollWidth).toBeLessThanOrEqual(overflow!.innerWidth);

    for (const btn of [
      page.getByRole('button', { name: 'Export', exact: true }),
      page.getByRole('button', { name: 'Clear Canvas', exact: true }),
      page.getByRole('button', { name: 'Help & Shortcuts', exact: true }),
      page.getByRole('button', { name: 'Share', exact: true }),
    ]) {
      await expect(btn).toBeVisible();
      const box = (await btn.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    }
  }
});

test('CommandPalette searches beyond 60-char labels and TopNav handles empty labels matched by tag', async ({ page }) => {
  const longLabel = 'Architecture diagram node with detailed subsystem overview — TailMarker99';
  await openMockedEditor(page, [
    shape('long', longLabel, 100, 100),
    shape('tagOnly', '', 400, 100, { tags: ['weird-tag'] }),
  ]);
  await expect(page.locator('.react-flow__node[data-id="long"]')).toBeVisible();

  await page.keyboard.press('Control+k');
  const paletteInput = page.getByPlaceholder('Type a command or search nodes…');
  await paletteInput.fill('TailMarker99');
  const longItem = page.getByRole('button', { name: /Go to: Architecture diagram node/ });
  await expect(longItem).toBeVisible();
  await longItem.click();
  await expect(page.locator('.react-flow__node[data-id="long"]')).toHaveClass(/selected/);

  // TopNav search handles empty label matched by tag without crashing
  const topSearch = page.getByPlaceholder('Search nodes...');
  await topSearch.fill('weird-tag');
  await expect(page.getByRole('button', { name: /Unnamed shape/ })).toBeVisible();
});

test('TopNav search jump does not push a spurious undo snapshot', async ({ page }) => {
  await openMockedEditor(page, [
    shape('n1', 'First Box', 100, 100),
    shape('n2', 'Second Box', 400, 100),
  ]);
  await expect(page.locator('.react-flow__node')).toHaveCount(2);

  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('n');
  await expect(page.locator('.react-flow__node')).toHaveCount(3);
  await page.waitForTimeout(350);

  const searchInput = page.getByPlaceholder('Search nodes...');
  await searchInput.fill('First Box');
  await searchInput.press('Enter');
  await expect(page.locator('.react-flow__node[data-id="n1"]')).toHaveClass(/selected/);

  await page.keyboard.press('Control+z');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
});

test('TopNav clears activeFilterTag when the filtered tag disappears', async ({ page }) => {
  await openMockedEditor(page, [
    shape('tagged', 'Tagged Node', 100, 100, { tags: ['only-tag'] }),
    shape('plain', 'Plain Node', 400, 100),
  ]);

  const filterSelect = page.locator('nav select');
  await expect(filterSelect).toBeVisible();
  await filterSelect.selectOption('only-tag');

  const plainNode = page.locator('.react-flow__node[data-id="plain"] > div');
  await expect(plainNode).toHaveCSS('opacity', '0.15');

  // Delete the only node carrying 'only-tag'
  await page.locator('.react-flow__node[data-id="tagged"]').click();
  await page.keyboard.press('Delete');
  await expect(page.locator('.react-flow__node[data-id="tagged"]')).toHaveCount(0);
  await expect(filterSelect).toHaveCount(0);
  await expect(plainNode).toHaveCSS('opacity', '1');
});

test('Sidebar Outline portal switch clears prior selection and locked state disables Bulk Add and Stickers', async ({ page }) => {
  await openMockedEditor(page, [
    shape('main', 'Main Keep', 100, 100),
    { ...shape('p1', 'SubPortal', 350, 100), data: { label: 'SubPortal', shapeType: 'portal' } },
    { ...shape('f1', 'Portal Frame', 150, 150, { portalId: 'p1', shapeType: 'frame' }), width: 400, height: 300 },
  ]);

  const mainNode = page.locator('.react-flow__node[data-id="main"]');
  await mainNode.click();
  await expect(mainNode).toHaveClass(/selected/);

  const sidebar = page.locator('aside');
  await sidebar.getByRole('button', { name: 'Outline' }).click();
  await sidebar.getByRole('button', { name: /1\. Portal Frame/ }).click();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();

  await page.keyboard.press('Delete');
  await page.getByRole('button', { name: /Back to Main Canvas/ }).click();
  await expect(mainNode).toHaveCount(1);

  await sidebar.getByRole('button', { name: 'Tools' }).click();
  await page.getByTitle('Lock Canvas').click();
  await expect(sidebar.getByRole('button', { name: 'Bulk Add Notes' })).toBeDisabled();
  await expect(sidebar.getByTitle('Canvas is locked').filter({ hasText: '👍' })).toBeDisabled();
});

test('TopNav and CommandPalette block Undo, Redo, Align, and Clear when canvas is locked', async ({ page }) => {
  await openMockedEditor(page, [shape('n1', 'Anchor', 100, 100)]);
  await page.locator('.react-flow__pane').click({ position: { x: 40, y: 40 } });
  await page.keyboard.press('n');
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
  await page.waitForTimeout(350);

  await page.getByTitle('Lock Canvas').click();
  await expect(page.getByTitle('Undo (Ctrl+Z)')).toBeDisabled();
  await expect(page.getByTitle('Redo (Ctrl+Shift+Z)')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Auto-arrange nodes' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Clear Canvas' })).toBeDisabled();

  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Type a command or search nodes…').fill('Undo');
  await page.getByRole('button', { name: '↩ Undo' }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);

  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Type a command or search nodes…').fill('Clear Canvas');
  await page.getByRole('button', { name: /Clear Canvas…/ }).click();
  await expect(page.locator('.react-flow__node')).toHaveCount(2);
});

test('TopNav inline rename sends revision and reverts to last server name on chained failures', async ({ page }) => {
  const renameBodies: any[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });

  await openMockedEditor(page, [shape('n1', 'Box', 100, 100)]);
  await page.unroute('**/api/projects/ui-fixture');
  await page.route('**/api/projects/ui-fixture', async (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({
        json: {
          project: { id: 'ui-fixture', name: 'Alpha', revision: 'rev-1', data: { nodes: [shape('n1', 'Box', 100, 100)], edges: [] } },
        },
      });
    }
    return route.fulfill({ json: { revision: 'rev-2' } });
  });
  await page.route('**/api/projects/ui-fixture/rename', async (route) => {
    const body = route.request().postDataJSON();
    renameBodies.push(body);
    if (body.name === 'Beta') await firstGate;
    return route.fulfill({ status: 500, json: { error: 'Server error' } });
  });

  await page.goto('/project/ui-fixture');
  await expect(page.getByText('Alpha', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Rename project' }).click();
  const input = page.getByLabel('Project name');
  await input.fill('Beta');
  await input.press('Enter');

  // Chain a second rename before the first completes
  await page.getByRole('button', { name: 'Rename project' }).click();
  await input.fill('Gamma');
  await input.press('Enter');

  releaseFirst();
  await expect.poll(() => renameBodies.length).toBe(2);
  expect(renameBodies[0].revision).toBe('rev-1');
  expect(renameBodies[1].revision).toBe('rev-1');
  await expect(page.getByRole('button', { name: 'Rename project' })).toHaveText('Alpha');
});

test('TopNav inline rename surfaces 409 conflict without clobbering server state', async ({ page }) => {
  await openMockedEditor(page, [shape('n1', 'Box', 100, 100)]);
  await page.route('**/api/projects/ui-fixture/rename', (route) =>
    route.fulfill({ status: 409, json: { error: 'The cloud project changed. Save As to keep a local copy, then reload the project.' } })
  );

  await page.getByRole('button', { name: 'Rename project' }).click();
  const input = page.getByLabel('Project name');
  await input.fill('Conflicting Title');
  await input.press('Enter');

  await expect(page.getByText('Cloud changed', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rename project' })).toHaveText('UI Review Fixture');
});

test('TopNav custom zoom rejects values above maxZoom (400%) and trailing garbage', async ({ page }) => {
  await openMockedEditor(page, [shape('n1', 'Box', 100, 100)]);

  const zoomBtn = page.getByTitle('Click to set zoom');
  await zoomBtn.click();
  const input = page.locator('nav input').last();
  await input.fill('100');
  await input.press('Enter');
  await expect(zoomBtn).toHaveText('100%');

  await zoomBtn.click();
  await input.fill('500');
  await input.press('Enter');
  await page.waitForTimeout(450);
  await expect(zoomBtn).toHaveText('100%');

  await zoomBtn.click();
  await input.fill('125abc');
  await input.press('Enter');
  await page.waitForTimeout(450);
  await expect(zoomBtn).toHaveText('100%');
});

test('CommandPalette portal jump clears previously selected edges', async ({ page }) => {
  await openMockedEditor(
    page,
    [
      shape('m1', 'Main A', 100, 100),
      shape('m2', 'Main B', 400, 180),
      { ...shape('p1', 'SubPortal', 100, 300), data: { label: 'SubPortal', shapeType: 'portal' } },
      shape('in1', 'Inner Node', 200, 200, { portalId: 'p1' }),
    ],
    [{ id: 'e-main', source: 'm1', target: 'm2', type: 'default' }]
  );

  const edgePath = page.locator('.react-flow__edge-path[id="e-main"]');
  await expect(edgePath).toBeVisible();
  const box = (await edgePath.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.react-flow__edge[data-id="e-main"]')).toHaveClass(/selected/);

  await page.keyboard.press('Control+k');
  await page.getByPlaceholder('Type a command or search nodes…').fill('Inner Node');
  await page.getByRole('button', { name: /Go to: Inner Node/ }).click();
  await expect(page.getByRole('button', { name: /Back to Main Canvas/ })).toBeVisible();

  await page.getByRole('button', { name: /Back to Main Canvas/ }).click();
  await expect(page.locator('.react-flow__edge[data-id="e-main"]')).not.toHaveClass(/selected/);
});

test('DashboardPage trims search input and closes delete overlay on immediate Escape', async ({ page }) => {
  const headers = await createSession(page);
  await createProject(page, headers, 'Trim Match Doc');

  await page.goto('/dashboard');
  const search = page.getByLabel('Search documents');
  await search.fill('  Trim Match  ');
  await expect(page.getByText('Trim Match Doc', { exact: true })).toBeVisible();

  await search.fill('');
  await page.getByText('Trim Match Doc', { exact: true }).hover();
  await page.getByTitle('Delete').click();
  await expect(page.getByText('Delete document?')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Delete document?')).toHaveCount(0);
});

test('LoginPage and RegisterPage ignore synchronous double-submits', async ({ page }) => {
  let loginCalls = 0;
  let releaseLogin!: () => void;
  const loginGate = new Promise<void>((resolve) => { releaseLogin = resolve; });

  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.abort());
  await page.route('**/api/auth/login', async (route) => {
    loginCalls += 1;
    await loginGate;
    return route.fulfill({ status: 401, json: { error: 'Invalid credentials' } });
  });

  await page.goto('/login');
  await page.getByPlaceholder('Enter your username').fill('alice');
  await page.getByPlaceholder('Enter your password').fill('password123');
  await page.locator('form').evaluate((form: HTMLFormElement) => {
    form.requestSubmit();
    form.requestSubmit();
  });
  expect(loginCalls).toBe(1);
  releaseLogin();
  await expect(page.getByText('Invalid credentials')).toBeVisible();

  let registerCalls = 0;
  let releaseRegister!: () => void;
  const registerGate = new Promise<void>((resolve) => { releaseRegister = resolve; });
  await page.route('**/api/auth/register', async (route) => {
    registerCalls += 1;
    await registerGate;
    return route.fulfill({ status: 409, json: { error: 'Username already taken' } });
  });

  await page.goto('/register');
  await page.getByPlaceholder('e.g. alex_dev').fill('alice_new');
  await page.getByPlaceholder('Create a password').fill('password123');
  await page.getByPlaceholder('Confirm password').fill('password123');
  await page.locator('form').evaluate((form: HTMLFormElement) => {
    form.requestSubmit();
    form.requestSubmit();
  });
  expect(registerCalls).toBe(1);
  releaseRegister();
  await expect(page.getByText('Username already taken')).toBeVisible();
});

test('TopNav does not clobber a newly opened project if an earlier version restore resolves late', async ({ page }) => {
  let releaseRestore!: () => void;
  const restoreGate = new Promise<void>((resolve) => { releaseRestore = resolve; });

  await openMockedEditor(page, [shape('p1-node', 'Project One', 100, 100)], [], {
    versions: [{ seq: 1, createdAt: new Date().toISOString(), label: 'Snap 1', name: 'UI Review Fixture', size: 100 }],
  });
  await page.route('**/api/projects/ui-fixture/versions/1/restore', async (route) => {
    await restoreGate;
    return route.fulfill({
      json: { name: 'UI Review Fixture', revision: 'rev-restored', data: { nodes: [shape('old-snap', 'Stale Restore', 100, 100)], edges: [] } },
    });
  });
  await page.route('**/api/projects/other-proj', (route) =>
    route.fulfill({
      json: { project: { id: 'other-proj', name: 'Other Project', revision: 'rev-o1', data: { nodes: [shape('p2-node', 'Project Two', 100, 100)], edges: [] } } },
    })
  );

  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('button', { name: 'Version History...' }).click();
  await page.getByTitle('Restore this version').click();

  await page.evaluate(() => {
    history.pushState({}, '', '/project/other-proj');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByText('Project Two', { exact: true })).toBeVisible();

  releaseRestore();
  await page.waitForTimeout(300);
  await expect(page.getByText('Project Two', { exact: true })).toBeVisible();
  await expect(page.getByText('Stale Restore', { exact: true })).toHaveCount(0);
});
