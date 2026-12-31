import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function runNodeScript(
  args: string[],
  envOverrides: Record<string, string>,
  stdinText?: string
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: process.cwd(),
      env: { ...process.env, ...envOverrides },
      stdio: [stdinText !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
    if (stdinText !== undefined) {
      child.stdin?.end(stdinText);
    }
  });
}

describe('Backend review regression suite', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-backend-review-'));
  const serverDbPath = path.join(tmpDir, 'server.db');
  const createdUserDirs: string[] = [];
  let serverProc: ReturnType<typeof spawn> | null = null;
  let baseUrl = '';
  let token = '';
  let testUsername = '';

  beforeAll(async () => {
    const port = await getFreePort();
    baseUrl = `http://127.0.0.1:${port}`;
    serverProc = spawn(process.execPath, ['server/index.js'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: String(port),
        DATABASE_PATH: serverDbPath,
        JWT_SECRET: 'backend-review-test-secret',
        NODECRAFT_LAUNCHER: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for test server')), 20000);
      serverProc?.stdout?.on('data', (chunk) => {
        if (String(chunk).includes('NodeCraft Server running')) {
          clearTimeout(timer);
          resolve();
        }
      });
      serverProc?.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Server exited early with code ${code}`));
      });
    });

    testUsername = `br_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    createdUserDirs.push(path.join(process.cwd(), 'server', 'projects', testUsername));
    const reg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: testUsername, password: 'ValidPassword123!' }),
    });
    expect(reg.status).toBe(201);
    const body = (await reg.json()) as { token: string };
    token = body.token;
  }, 30000);

  afterAll(async () => {
    if (serverProc && serverProc.exitCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          serverProc?.kill();
          resolve();
        }, 5000);
        serverProc?.once('close', () => {
          clearTimeout(timer);
          resolve();
        });
        serverProc?.stdin?.end();
      });
    }
    for (const dir of createdUserDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }, 15000);

  it('BUG-1: authLimiter handles non-primitive username values without 500 error', async () => {
    const jsonRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: { toString: null }, password: 'ValidPassword123!' }),
    });
    expect(jsonRes.status).toBe(400);
    const jsonBody = (await jsonRes.json()) as { error: string };
    expect(jsonBody.error).toBe('Username and password are required');

    const formRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'username[toString]=x&password=ValidPassword123!',
    });
    expect(formRes.status).toBe(400);
    const formBody = (await formRes.json()) as { error: string };
    expect(formBody.error).toBe('Username and password are required');
  });

  it('BUG-2: db wrapper does not re-invoke callback with error when callback throws after SQLite success', async () => {
    const dbPath = path.join(tmpDir, 'cb-test.db');
    const script = `
      import db from './server/db.js';
      let getCalls = 0, runCalls = 0, allCalls = 0;
      const errors = [];
      process.on('uncaughtException', (err) => {
        errors.push(err.message);
        if (errors.length === 3) {
          console.log(JSON.stringify({ getCalls, runCalls, allCalls, errors }));
          db.close();
          process.exit(0);
        }
      });
      db.get('SELECT 1 AS ok', [], (err) => {
        getCalls += 1;
        if (!err) throw new Error('get-boom');
      });
      db.all('SELECT 1 AS ok', [], (err) => {
        allCalls += 1;
        if (!err) throw new Error('all-boom');
      });
      db.run('CREATE TABLE IF NOT EXISTS t_cb (id INTEGER PRIMARY KEY)', [], (err) => {
        runCalls += 1;
        if (!err) throw new Error('run-boom');
      });
    `;
    const res = await runNodeScript(['--input-type=module', '-'], { DATABASE_PATH: dbPath }, script);
    const parsed = JSON.parse(res.stdout.trim()) as {
      getCalls: number;
      runCalls: number;
      allCalls: number;
      errors: string[];
    };
    expect(parsed.getCalls).toBe(1);
    expect(parsed.allCalls).toBe(1);
    expect(parsed.runCalls).toBe(1);
    expect(parsed.errors.sort()).toEqual(['all-boom', 'get-boom', 'run-boom']);
  });

  it('BUG-3: DATABASE_PATH isolation does not import default server/data JSON files', async () => {
    const isolatedDbPath = path.join(tmpDir, 'isolated-subdir', 'clean.db');
    const script = `
      import db from './server/db.js';
      const users = db.sqlite.prepare('SELECT count(*) AS count FROM users').get();
      const projects = db.sqlite.prepare('SELECT count(*) AS count FROM projects').get();
      console.log(JSON.stringify({ users: Number(users.count), projects: Number(projects.count) }));
      db.close();
    `;
    const res = await runNodeScript(['--input-type=module', '-'], { DATABASE_PATH: isolatedDbPath }, script);
    expect(res.code).toBe(0);
    const counts = JSON.parse(res.stdout.trim()) as { users: number; projects: number };
    expect(counts).toEqual({ users: 0, projects: 0 });
  });

  it('BUG-4: concurrent DELETE and PUT/rename never leaves orphan .ncraft files or returns 200 on deleted project', async () => {
    const raceDbPath = path.join(tmpDir, 'race.db');
    const origDbPath = process.env.DATABASE_PATH;
    const origJwt = process.env.JWT_SECRET;
    process.env.DATABASE_PATH = raceDbPath;
    process.env.JWT_SECRET = 'race-test-secret';
    vi.resetModules();

    const { default: db, projectsDir } = await import('../../server/db.js');
    const { default: authRoutes } = await import('../../server/auth.js');
    const { default: projectRoutes } = await import('../../server/projects.js');
    const express = (await import('express')).default;

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use('/api/projects', projectRoutes);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const localBase = `http://127.0.0.1:${port}`;
    const raceUser = `race_${Date.now().toString(36)}`;
    const raceUserDir = path.join(projectsDir, raceUser);
    createdUserDirs.push(raceUserDir);

    try {
      const reg = await (
        await fetch(`${localBase}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: raceUser, password: 'ValidPassword123!' }),
        })
      ).json();
      const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` };
      const created = await (
        await fetch(`${localBase}/api/projects`, {
          method: 'POST',
          headers: H,
          body: JSON.stringify({ name: 'race-target' }),
        })
      ).json();
      const projectId = created.project.id as string;

      const dispatch = (method: string, url: string, body?: unknown) =>
        new Promise<{ status: number; body: Record<string, unknown> }>((resolve) => {
          const req = {
            method,
            url,
            originalUrl: `/api/projects${url}`,
            baseUrl: '/api/projects',
            headers: { authorization: `Bearer ${reg.token}` },
            body,
          } as any;
          const res = {
            statusCode: 200,
            headers: {} as Record<string, string>,
            set(k: string, v: string) {
              this.headers[k] = v;
            },
            status(c: number) {
              this.statusCode = c;
              return this;
            },
            json(payload: Record<string, unknown>) {
              resolve({ status: this.statusCode, body: payload });
              return this;
            },
          } as any;
          projectRoutes(req, res, () => resolve({ status: 404, body: { error: 'Not found' } }));
        });

      const [delOut, putOut, renameOut] = await Promise.all([
        dispatch('DELETE', `/${projectId}`),
        dispatch('PUT', `/${projectId}`, { data: { nodes: [], edges: [] } }),
        dispatch('PUT', `/${projectId}/rename`, { name: 'ghost' }),
      ]);

      expect(delOut.status).toBe(200);
      expect(putOut.status).toBe(404);
      expect(renameOut.status).toBe(404);
      expect(fs.existsSync(path.join(raceUserDir, `${projectId}.ncraft`))).toBe(false);
    } finally {
      server.closeAllConnections?.();
      server.close();
      db.close();
      if (origDbPath === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = origDbPath;
      if (origJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = origJwt;
    }
  }, 20000);

  it('BUG-5: rejects falsy non-object node.position and returns 422 on null JSON snapshot restore', async () => {
    const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    const created = await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ name: 'validation-check' }),
      })
    ).json();
    const projectId = created.project.id as string;

    const badPosRes = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ data: { nodes: [{ id: 'n1', position: null }], edges: [] } }),
    });
    expect(badPosRes.status).toBe(400);

    const snapRes = await fetch(`${baseUrl}/api/projects/${projectId}/versions`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ label: 'v1' }),
    });
    expect(snapRes.status).toBe(201);

    const v1File = path.join(process.cwd(), 'server', 'projects', testUsername, `${projectId}.versions`, 'v1.ncraft');
    fs.writeFileSync(v1File, 'null', 'utf8');

    const restoreRes = await fetch(`${baseUrl}/api/projects/${projectId}/versions/1/restore`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({}),
    });
    expect(restoreRes.status).toBe(422);
  });

  it('BUG-6: reset-password.mjs enforces max password length 128 and valid username on --create', async () => {
    const cliDb = path.join(tmpDir, 'cli.db');
    const longPwRes = await runNodeScript(
      ['server/reset-password.mjs', 'alice', 'a'.repeat(129), '--create'],
      { DATABASE_PATH: cliDb }
    );
    expect(longPwRes.code).toBe(1);

    const traversalRes = await runNodeScript(
      ['server/reset-password.mjs', '../evil', 'ValidPassword123!', '--create'],
      { DATABASE_PATH: cliDb }
    );
    expect(traversalRes.code).toBe(1);
    expect(fs.existsSync(path.join(process.cwd(), 'server', 'evil'))).toBe(false);
  });

  it('BUG-7: clean shutdown checkpoints SQLite WAL and PORT=0 logs bound port', async () => {
    const shutdownDb = path.join(tmpDir, 'shutdown.db');
    const child = spawn(process.execPath, ['server/index.js'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        PORT: '0',
        DATABASE_PATH: shutdownDb,
        JWT_SECRET: 'shutdown-test-secret',
        NODECRAFT_LAUNCHER: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    try {
      const startupLine = await new Promise<string>((resolve, reject) => {
        let buf = '';
        const timer = setTimeout(() => reject(new Error('timeout')), 10000);
        child.stdout?.on('data', (chunk) => {
          buf += String(chunk);
          const match = buf.match(/NodeCraft Server running on http:\/\/127\.0\.0\.1:(\d+)/);
          if (match) {
            clearTimeout(timer);
            resolve(match[0]);
          }
        });
      });

      const portMatch = startupLine.match(/:(\d+)$/);
      expect(Number(portMatch?.[1])).toBeGreaterThan(0);

      // Perform a write so WAL is active
      const tempUser = `wal_${Date.now().toString(36)}`;
      createdUserDirs.push(path.join(process.cwd(), 'server', 'projects', tempUser));
      const reg = await fetch(`http://127.0.0.1:${portMatch?.[1]}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: tempUser, password: 'ValidPassword123!' }),
      });
      expect(reg.status).toBe(201);

      const exitCode = await new Promise<number | null>((resolve) => {
        child.once('close', resolve);
        child.stdin?.end();
      });
      expect(exitCode).toBe(0);
      expect(fs.existsSync(`${shutdownDb}-wal`)).toBe(false);
    } finally {
      if (child.exitCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            child.kill();
            resolve();
          }, 3000);
          child.once('close', () => {
            clearTimeout(timer);
            resolve();
          });
          child.stdin?.end();
        });
      }
    }
  });

  it('BUG-8: atomicWriteFileSync retries transient Windows EPERM on renameSync and cleans up .tmp on error', async () => {
    const retryDbPath = path.join(tmpDir, 'retry.db');
    const origDbPath = process.env.DATABASE_PATH;
    const origJwt = process.env.JWT_SECRET;
    process.env.DATABASE_PATH = retryDbPath;
    process.env.JWT_SECRET = 'retry-test-secret';
    vi.resetModules();

    const { default: db, projectsDir } = await import('../../server/db.js');
    const { default: authRoutes } = await import('../../server/auth.js');
    const { default: projectRoutes } = await import('../../server/projects.js');
    const express = (await import('express')).default;

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use('/api/projects', projectRoutes);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const localBase = `http://127.0.0.1:${port}`;
    const retryUser = `retry_${Date.now().toString(36)}`;
    const retryUserDir = path.join(projectsDir, retryUser);
    createdUserDirs.push(retryUserDir);

    try {
      const reg = await (
        await fetch(`${localBase}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: retryUser, password: 'ValidPassword123!' }),
        })
      ).json();
      const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` };
      const created = await (
        await fetch(`${localBase}/api/projects`, {
          method: 'POST',
          headers: H,
          body: JSON.stringify({ name: 'retry-proj' }),
        })
      ).json();
      const projectId = created.project.id as string;

      const origRename = fs.renameSync;
      let calls = 0;
      const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation((src, dest) => {
        calls += 1;
        if (calls <= 2) {
          const err = Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
          throw err;
        }
        return origRename(src, dest);
      });

      const saveRes = await fetch(`${localBase}/api/projects/${projectId}`, {
        method: 'PUT',
        headers: H,
        body: JSON.stringify({ data: { nodes: [{ id: '1', position: { x: 10, y: 20 } }], edges: [] } }),
      });
      expect(saveRes.status).toBe(200);
      expect(calls).toBe(3);

      // Permanent failure cleans up .tmp files
      renameSpy.mockImplementation(() => {
        throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      });
      const failRes = await fetch(`${localBase}/api/projects/${projectId}`, {
        method: 'PUT',
        headers: H,
        body: JSON.stringify({ data: { nodes: [{ id: '1', position: { x: 30, y: 40 } }], edges: [] } }),
      });
      expect(failRes.status).toBe(500);
      const leftoverTmps = fs.readdirSync(retryUserDir).filter((f) => f.endsWith('.tmp'));
      expect(leftoverTmps).toEqual([]);
      renameSpy.mockRestore();
    } finally {
      server.closeAllConnections?.();
      server.close();
      db.close();
      if (origDbPath === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = origDbPath;
      if (origJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = origJwt;
    }
  }, 20000);

  it('POST /api/projects/:id/duplicate clones diagram into isolated file, enforces auth/404, and cleans up on DB failure', async () => {
    const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    const created = await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ name: 'Architecture Plan' }),
      })
    ).json();
    const sourceId = created.project.id as string;

    const sourceData = {
      nodes: [
        { id: 'n1', type: 'shape', position: { x: 100, y: 120 }, data: { label: 'Gateway', shapeType: 'rectangle' } },
        { id: 'n2', type: 'shape', position: { x: 320, y: 120 }, data: { label: 'Worker', shapeType: 'rectangle' } },
      ],
      edges: [{ id: 'e1', source: 'n1', target: 'n2', label: 'RPC' }],
      theme: 'dark',
      boardNotes: 'Source notes',
    };
    const saveRes = await fetch(`${baseUrl}/api/projects/${sourceId}`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ data: sourceData }),
    });
    expect(saveRes.status).toBe(200);

    // Unauthenticated request rejected
    const unauthRes = await fetch(`${baseUrl}/api/projects/${sourceId}/duplicate`, { method: 'POST' });
    expect(unauthRes.status).toBe(401);

    // Duplicate succeeds with 201 and clones payload
    const dupRes = await fetch(`${baseUrl}/api/projects/${sourceId}/duplicate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(dupRes.status).toBe(201);
    const dupBody = (await dupRes.json()) as {
      project: { id: string; name: string; created_at: string; updated_at: string };
    };
    const dupId = dupBody.project.id;
    expect(dupId).toBeTruthy();
    expect(dupId).not.toBe(sourceId);
    expect(dupBody.project.name).toBe('Architecture Plan (Copy)');
    expect(Number.isFinite(Date.parse(dupBody.project.created_at))).toBe(true);
    expect(Number.isFinite(Date.parse(dupBody.project.updated_at))).toBe(true);

    const dupDetailRes = await fetch(`${baseUrl}/api/projects/${dupId}`, { headers: H });
    expect(dupDetailRes.status).toBe(200);
    const dupDetail = (await dupDetailRes.json()) as { project: { name: string; data: typeof sourceData } };
    expect(dupDetail.project.name).toBe('Architecture Plan (Copy)');
    expect(dupDetail.project.data.nodes).toEqual(sourceData.nodes);
    expect(dupDetail.project.data.edges).toEqual(sourceData.edges);
    expect(dupDetail.project.data.boardNotes).toBe('Source notes');
    expect(dupDetail.project.data.theme).toBe('dark');

    // File isolation: mutating & deleting copy leaves source intact
    const userDir = path.join(process.cwd(), 'server', 'projects', testUsername);
    const sourceFile = path.join(userDir, `${sourceId}.ncraft`);
    const dupFile = path.join(userDir, `${dupId}.ncraft`);
    expect(fs.existsSync(sourceFile)).toBe(true);
    expect(fs.existsSync(dupFile)).toBe(true);

    const mutRes = await fetch(`${baseUrl}/api/projects/${dupId}`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ data: { nodes: [], edges: [], boardNotes: 'Copy only' } }),
    });
    expect(mutRes.status).toBe(200);

    const sourceAfterMut = await (await fetch(`${baseUrl}/api/projects/${sourceId}`, { headers: H })).json();
    expect(sourceAfterMut.project.data.boardNotes).toBe('Source notes');
    expect(sourceAfterMut.project.data.nodes).toHaveLength(2);

    const delDupRes = await fetch(`${baseUrl}/api/projects/${dupId}`, { method: 'DELETE', headers: H });
    expect(delDupRes.status).toBe(200);
    expect(fs.existsSync(dupFile)).toBe(false);
    expect(fs.existsSync(sourceFile)).toBe(true);

    // 100-character name cap
    const longName = 'X'.repeat(98);
    const longCreated = await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ name: longName }),
      })
    ).json();
    const longDupRes = await fetch(`${baseUrl}/api/projects/${longCreated.project.id}/duplicate`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({}),
    });
    expect(longDupRes.status).toBe(201);
    const longDupBody = (await longDupRes.json()) as { project: { name: string } };
    expect(longDupBody.project.name).toBe(`${longName} (Copy)`.substring(0, 100));
    expect(longDupBody.project.name.length).toBe(100);

    // 404 on missing project ID & invalid ID
    expect((await fetch(`${baseUrl}/api/projects/non-existent-id/duplicate`, { method: 'POST', headers: H })).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/projects/$$$/duplicate`, { method: 'POST', headers: H })).status).toBe(404);

    // 404 when duplicating another user's project
    const otherUser = `dup_other_${Date.now().toString(36)}`;
    createdUserDirs.push(path.join(process.cwd(), 'server', 'projects', otherUser));
    const otherReg = await (
      await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: otherUser, password: 'ValidPassword123!' }),
      })
    ).json();
    const otherDupRes = await fetch(`${baseUrl}/api/projects/${sourceId}/duplicate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${otherReg.token}` },
    });
    expect(otherDupRes.status).toBe(404);

    // 404 when source .ncraft file is missing on disk, 422 when corrupt
    const missingProj = await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ name: 'Missing File' }),
      })
    ).json();
    const missingFilePath = path.join(userDir, `${missingProj.project.id}.ncraft`);
    fs.unlinkSync(missingFilePath);
    expect((await fetch(`${baseUrl}/api/projects/${missingProj.project.id}/duplicate`, { method: 'POST', headers: H })).status).toBe(404);

    fs.writeFileSync(missingFilePath, '{not-valid-json', 'utf8');
    expect((await fetch(`${baseUrl}/api/projects/${missingProj.project.id}/duplicate`, { method: 'POST', headers: H })).status).toBe(422);

    // Orphan .ncraft file cleanup when SQLite INSERT fails
    const failDbPath = path.join(tmpDir, 'dup-fail.db');
    const origDbPath = process.env.DATABASE_PATH;
    const origJwt = process.env.JWT_SECRET;
    process.env.DATABASE_PATH = failDbPath;
    process.env.JWT_SECRET = 'dup-fail-secret';
    vi.resetModules();

    const { default: failDb, projectsDir: failProjectsDir } = await import('../../server/db.js');
    const { default: failAuthRoutes } = await import('../../server/auth.js');
    const { default: failProjectRoutes } = await import('../../server/projects.js');
    const express = (await import('express')).default;

    const app = express();
    app.use(express.json());
    app.use('/api/auth', failAuthRoutes);
    app.use('/api/projects', failProjectRoutes);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const localBase = `http://127.0.0.1:${port}`;
    const failUser = `dupfail_${Date.now().toString(36)}`;
    const failUserDir = path.join(failProjectsDir, failUser);
    createdUserDirs.push(failUserDir);

    try {
      const reg = await (
        await fetch(`${localBase}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: failUser, password: 'ValidPassword123!' }),
        })
      ).json();
      const FH = { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` };
      const origProj = await (
        await fetch(`${localBase}/api/projects`, {
          method: 'POST',
          headers: FH,
          body: JSON.stringify({ name: 'Trigger Fail' }),
        })
      ).json();

      failDb.sqlite.exec(`
        CREATE TRIGGER fail_dup_insert BEFORE INSERT ON projects
        WHEN NEW.name = 'Trigger Fail (Copy)'
        BEGIN
          SELECT RAISE(ABORT, 'forced insert failure');
        END;
      `);

      const failedDup = await fetch(`${localBase}/api/projects/${origProj.project.id}/duplicate`, {
        method: 'POST',
        headers: FH,
      });
      expect(failedDup.status).toBe(500);
      const remainingFiles = fs.readdirSync(failUserDir);
      expect(remainingFiles).toEqual([`${origProj.project.id}.ncraft`]);
    } finally {
      server.closeAllConnections?.();
      server.close();
      failDb.close();
      if (origDbPath === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = origDbPath;
      if (origJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = origJwt;
    }
  }, 20000);

  it('PUT /api/projects/:id/rename returns synced revision accepted by subsequent PUT /api/projects/:id', async () => {
    const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    const created = await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ name: 'Before Rename' }),
      })
    ).json();
    const projectId = created.project.id as string;

    const initialDetail = (await (await fetch(`${baseUrl}/api/projects/${projectId}`, { headers: H })).json()) as {
      project: { revision: string; data: { nodes: unknown[]; edges: unknown[] } };
    };
    const oldRevision = initialDetail.project.revision;

    const renameRes = await fetch(`${baseUrl}/api/projects/${projectId}/rename`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ name: 'After Rename' }),
    });
    expect(renameRes.status).toBe(200);
    const renameBody = (await renameRes.json()) as {
      message: string;
      name: string;
      updatedAt: string;
      revision: string;
    };
    expect(renameBody.name).toBe('After Rename');
    expect(typeof renameBody.revision).toBe('string');
    expect(renameBody.revision.length).toBeGreaterThan(0);
    expect(renameBody.revision).not.toBe(oldRevision);

    // Pre-rename revision must now be rejected with 409
    const stalePutRes = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({
        revision: oldRevision,
        data: { nodes: [{ id: 'stale', position: { x: 0, y: 0 } }], edges: [] },
      }),
    });
    expect(stalePutRes.status).toBe(409);

    // Synced revision from rename must be accepted with 200
    const nextPutRes = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({
        revision: renameBody.revision,
        data: {
          nodes: [{ id: 'n1', type: 'shape', position: { x: 25, y: 50 }, data: { label: 'Saved post-rename' } }],
          edges: [],
        },
      }),
    });
    expect(nextPutRes.status).toBe(200);
    const nextPutBody = (await nextPutRes.json()) as { revision: string; name: string };
    expect(nextPutBody.name).toBe('After Rename');
    expect(typeof nextPutBody.revision).toBe('string');
    expect(nextPutBody.revision).not.toBe(renameBody.revision);

    const finalDetail = (await (await fetch(`${baseUrl}/api/projects/${projectId}`, { headers: H })).json()) as {
      project: { name: string; revision: string; data: { nodes: Array<{ id: string }> } };
    };
    expect(finalDetail.project.name).toBe('After Rename');
    expect(finalDetail.project.revision).toBe(nextPutBody.revision);
    expect(finalDetail.project.data.nodes.map((n) => n.id)).toEqual(['n1']);
  });

  it('SB-1: PUT /api/projects/:id/rename checks stale revision, handles non-object meta, and keeps revision on corrupt JSON', async () => {
    const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    const created = await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ name: 'Rev Rename Start' }),
      })
    ).json();
    const projectId = created.project.id as string;

    const initial = (await (await fetch(`${baseUrl}/api/projects/${projectId}`, { headers: H })).json()) as {
      project: { revision: string; name: string };
    };
    const rev1 = initial.project.revision;

    // Concurrent save advances revision to rev2
    const put2 = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({
        revision: rev1,
        data: { nodes: [{ id: 'n2', position: { x: 1, y: 2 } }], edges: [] },
      }),
    });
    expect(put2.status).toBe(200);
    const { revision: rev2 } = (await put2.json()) as { revision: string };
    expect(rev2).not.toBe(rev1);

    // Stale revision on rename must be rejected with 409 without modifying DB or file
    const staleRename = await fetch(`${baseUrl}/api/projects/${projectId}/rename`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ name: 'Should Fail', revision: rev1 }),
    });
    expect(staleRename.status).toBe(409);

    const afterStale = (await (await fetch(`${baseUrl}/api/projects/${projectId}`, { headers: H })).json()) as {
      project: { name: string; revision: string };
    };
    expect(afterStale.project.name).toBe('Rev Rename Start');
    expect(afterStale.project.revision).toBe(rev2);

    // Non-object truthy meta in project file must not throw or omit revision
    const userDir = path.join(process.cwd(), 'server', 'projects', testUsername);
    const filePath = path.join(userDir, `${projectId}.ncraft`);
    fs.writeFileSync(
      filePath,
      JSON.stringify({ meta: 'not-an-object', data: { nodes: [], edges: [] } }, null, 2),
      'utf8'
    );
    const nonObjMetaDetail = (await (await fetch(`${baseUrl}/api/projects/${projectId}`, { headers: H })).json()) as {
      project: { revision: string };
    };
    const nonObjRename = await fetch(`${baseUrl}/api/projects/${projectId}/rename`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ name: 'After NonObj Meta', revision: nonObjMetaDetail.project.revision }),
    });
    expect(nonObjRename.status).toBe(200);
    const nonObjRenameBody = (await nonObjRename.json()) as { name: string; revision?: string };
    expect(nonObjRenameBody.name).toBe('After NonObj Meta');
    expect(typeof nonObjRenameBody.revision).toBe('string');

    // Corrupt JSON still allows rename (legacy behavior) and returns synced raw-content revision
    fs.writeFileSync(filePath, '{broken-json', 'utf8');
    const corruptRename = await fetch(`${baseUrl}/api/projects/${projectId}/rename`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({ name: 'Renamed While Corrupt' }),
    });
    expect(corruptRename.status).toBe(200);
    const corruptBody = (await corruptRename.json()) as { name: string; revision?: string };
    expect(corruptBody.name).toBe('Renamed While Corrupt');
    expect(typeof corruptBody.revision).toBe('string');
    const repairPut = await fetch(`${baseUrl}/api/projects/${projectId}`, {
      method: 'PUT',
      headers: H,
      body: JSON.stringify({
        revision: corruptBody.revision,
        data: { nodes: [{ id: 'fixed', position: { x: 0, y: 0 } }], edges: [] },
      }),
    });
    expect(repairPut.status).toBe(200);
  });

  it('SB-1b/SB-2/SB-3: rename write error returns 500 without DB drift, isStaleRevision ENOENT returns 409, duplicate/restore distinguish read errors from bad JSON', async () => {
    const modDbPath = path.join(tmpDir, 'sb-fs-errors.db');
    const origDbPath = process.env.DATABASE_PATH;
    const origJwt = process.env.JWT_SECRET;
    process.env.DATABASE_PATH = modDbPath;
    process.env.JWT_SECRET = 'sb-fs-errors-secret';
    vi.resetModules();

    const { default: db, projectsDir } = await import('../../server/db.js');
    const { default: authRoutes } = await import('../../server/auth.js');
    const { default: projectRoutes } = await import('../../server/projects.js');
    const express = (await import('express')).default;

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use('/api/projects', projectRoutes);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const localBase = `http://127.0.0.1:${port}`;
    const u = `sbfs_${Date.now().toString(36)}`;
    const uDir = path.join(projectsDir, u);
    createdUserDirs.push(uDir);

    try {
      const reg = await (
        await fetch(`${localBase}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: u, password: 'ValidPassword123!' }),
        })
      ).json();
      const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${reg.token}` };
      const created = await (
        await fetch(`${localBase}/api/projects`, {
          method: 'POST',
          headers: H,
          body: JSON.stringify({ name: 'Original Name' }),
        })
      ).json();
      const projectId = created.project.id as string;
      const filePath = path.join(uDir, `${projectId}.ncraft`);
      const detail1 = (await (await fetch(`${localBase}/api/projects/${projectId}`, { headers: H })).json()) as {
        project: { revision: string };
      };

      // Rename write failure must return 500 and leave DB name & revision untouched
      const renameSpy = vi.spyOn(fs, 'renameSync').mockImplementation(() => {
        throw Object.assign(new Error('EACCES: locked'), { code: 'EACCES' });
      });
      try {
        const failedRename = await fetch(`${localBase}/api/projects/${projectId}/rename`, {
          method: 'PUT',
          headers: H,
          body: JSON.stringify({ name: 'Failed Rename', revision: detail1.project.revision }),
        });
        expect(failedRename.status).toBe(500);
      } finally {
        renameSpy.mockRestore();
      }
      const afterFailedRename = (await (await fetch(`${localBase}/api/projects/${projectId}`, { headers: H })).json()) as {
        project: { name: string; revision: string };
      };
      expect(afterFailedRename.project.name).toBe('Original Name');
      expect(afterFailedRename.project.revision).toBe(detail1.project.revision);

      // Snapshot v1 for restore read error test
      const snap = await fetch(`${localBase}/api/projects/${projectId}/versions`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ label: 'v1' }),
      });
      expect(snap.status).toBe(201);
      const v1Path = path.join(uDir, `${projectId}.versions`, 'v1.ncraft');

      // Duplicate & restore must return 404 on ENOENT during readFileSync (TOCTOU) and 500 on EACCES
      const origRead = fs.readFileSync;
      const origExists = fs.existsSync;
      const existsSpy = vi.spyOn(fs, 'existsSync').mockImplementation((p) => {
        if (String(p) === filePath || String(p) === v1Path) return true;
        return origExists(p);
      });
      const readSpy = vi.spyOn(fs, 'readFileSync').mockImplementation((p, enc) => {
        if (String(p) === filePath || String(p) === v1Path) {
          throw Object.assign(new Error('ENOENT: gone'), { code: 'ENOENT' });
        }
        return origRead(p, enc as any);
      });
      try {
        const putToctou = await fetch(`${localBase}/api/projects/${projectId}`, {
          method: 'PUT',
          headers: H,
          body: JSON.stringify({ revision: detail1.project.revision, data: { nodes: [], edges: [] } }),
        });
        expect(putToctou.status).toBe(409);

        const dupEnoent = await fetch(`${localBase}/api/projects/${projectId}/duplicate`, {
          method: 'POST',
          headers: H,
        });
        expect(dupEnoent.status).toBe(404);

        const restoreEnoent = await fetch(`${localBase}/api/projects/${projectId}/versions/1/restore`, {
          method: 'POST',
          headers: H,
          body: JSON.stringify({}),
        });
        expect(restoreEnoent.status).toBe(404);

        readSpy.mockImplementation((p, enc) => {
          if (String(p) === filePath || String(p) === v1Path) {
            throw Object.assign(new Error('EACCES: denied'), { code: 'EACCES' });
          }
          return origRead(p, enc as any);
        });
        const dupEacces = await fetch(`${localBase}/api/projects/${projectId}/duplicate`, {
          method: 'POST',
          headers: H,
        });
        expect(dupEacces.status).toBe(500);

        const restoreEacces = await fetch(`${localBase}/api/projects/${projectId}/versions/1/restore`, {
          method: 'POST',
          headers: H,
          body: JSON.stringify({}),
        });
        expect(restoreEacces.status).toBe(500);
      } finally {
        readSpy.mockRestore();
        existsSpy.mockRestore();
      }
    } finally {
      server.closeAllConnections?.();
      server.close();
      db.close();
      if (origDbPath === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = origDbPath;
      if (origJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = origJwt;
    }
  }, 20000);

  it('SB-4: version pruning blocks non-integer seq traversal, listing tolerates invalid seq, restore sanitizes meta', async () => {
    const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    const created = await (
      await fetch(`${baseUrl}/api/projects`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify({ name: 'Version Hardening' }),
      })
    ).json();
    const projectId = created.project.id as string;
    const userDir = path.join(process.cwd(), 'server', 'projects', testUsername);
    const versionsDir = path.join(userDir, `${projectId}.versions`);
    const victimFile = path.join(userDir, 'victim.ncraft');
    fs.writeFileSync(victimFile, '{"keep":true}', 'utf8');
    fs.mkdirSync(versionsDir, { recursive: true });

    const craftedIndex = [
      { seq: '/../../victim', createdAt: new Date().toISOString(), label: 'bad', name: 'x', size: 1 },
      ...Array.from({ length: 19 }, (_, idx) => ({
        seq: idx + 1,
        createdAt: new Date().toISOString(),
        label: `v${idx + 1}`,
        name: 'Version Hardening',
        size: 10,
      })),
    ];
    fs.writeFileSync(path.join(versionsDir, 'index.json'), JSON.stringify(craftedIndex, null, 2), 'utf8');

    // Listing should keep valid numeric versions sorted descending
    const listRes = await fetch(`${baseUrl}/api/projects/${projectId}/versions`, { headers: H });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { versions: Array<{ seq: unknown }> };
    const numericSeqs = listBody.versions.filter((v) => typeof v.seq === 'number').map((v) => v.seq);
    expect(numericSeqs).toEqual([...numericSeqs].sort((a, b) => (b as number) - (a as number)));

    // Taking the 21st snapshot shifts the crafted '/../../victim' entry and MUST NOT unlink victim.ncraft
    const snapRes = await fetch(`${baseUrl}/api/projects/${projectId}/versions`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ label: 'trigger-prune' }),
    });
    expect(snapRes.status).toBe(201);
    expect(fs.existsSync(victimFile)).toBe(true);

    // Restore with non-object meta must not spread string characters into meta
    const v20File = path.join(versionsDir, 'v20.ncraft');
    fs.writeFileSync(
      v20File,
      JSON.stringify({ meta: 'oops', data: { nodes: [{ id: 'a', position: { x: 0, y: 0 } }], edges: [] } }, null, 2),
      'utf8'
    );
    const restoreRes = await fetch(`${baseUrl}/api/projects/${projectId}/versions/20/restore`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({}),
    });
    expect(restoreRes.status).toBe(200);
    const liveContent = JSON.parse(fs.readFileSync(path.join(userDir, `${projectId}.ncraft`), 'utf8')) as {
      meta: Record<string, unknown>;
    };
    expect(liveContent.meta['0']).toBeUndefined();
    expect(liveContent.meta.id).toBe(projectId);
  });

  it('SB-5: register rolls back user row when ensureUserFolder fails so retry succeeds', async () => {
    const authFailDb = path.join(tmpDir, 'reg-rollback.db');
    const origDbPath = process.env.DATABASE_PATH;
    const origJwt = process.env.JWT_SECRET;
    process.env.DATABASE_PATH = authFailDb;
    process.env.JWT_SECRET = 'reg-rollback-secret';
    vi.resetModules();

    const { default: db, projectsDir } = await import('../../server/db.js');
    const { default: authRoutes } = await import('../../server/auth.js');
    const express = (await import('express')).default;

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);

    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const localBase = `http://127.0.0.1:${port}`;
    const u = `rb_${Date.now().toString(36)}`;
    const targetDir = path.join(projectsDir, u);
    createdUserDirs.push(targetDir);

    try {
      const origMkdir = fs.mkdirSync;
      const mkdirSpy = vi.spyOn(fs, 'mkdirSync').mockImplementation((p, opts) => {
        if (path.resolve(String(p)) === path.resolve(targetDir)) {
          throw Object.assign(new Error('EACCES: cannot create dir'), { code: 'EACCES' });
        }
        return origMkdir(p, opts);
      });
      try {
        const failReg = await fetch(`${localBase}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: u, password: 'ValidPassword123!' }),
        });
        expect(failReg.status).toBe(500);
      } finally {
        mkdirSpy.mockRestore();
      }

      const retryReg = await fetch(`${localBase}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: u, password: 'ValidPassword123!' }),
      });
      expect(retryReg.status).toBe(201);
    } finally {
      server.closeAllConnections?.();
      server.close();
      db.close();
      if (origDbPath === undefined) delete process.env.DATABASE_PATH;
      else process.env.DATABASE_PATH = origDbPath;
      if (origJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = origJwt;
    }
  }, 20000);

  it('SB-6: server/db.js sets SQLite busy_timeout so concurrent writes wait instead of failing immediately', async () => {
    const busyDb = path.join(tmpDir, 'busy-timeout.db');
    const script = `
      import db from './server/db.js';
      const row = db.sqlite.prepare('PRAGMA busy_timeout').get();
      console.log(JSON.stringify(row));
      db.close();
    `;
    const res = await runNodeScript(['--input-type=module', '-'], { DATABASE_PATH: busyDb }, script);
    expect(res.code).toBe(0);
    const pragma = JSON.parse(res.stdout.trim()) as { timeout: number };
    expect(pragma.timeout).toBeGreaterThanOrEqual(5000);
  });

  it('SB-7: reset-password.mjs supports passwords after --, rejects unknown flags, and rejects password with --generate', async () => {
    const cliDb = path.join(tmpDir, 'cli-flags.db');
    const dashPw = await runNodeScript(
      ['server/reset-password.mjs', 'dashuser', '--create', '--', '--SecretPass1!'],
      { DATABASE_PATH: cliDb }
    );
    expect(dashPw.code).toBe(0);

    const unknownFlag = await runNodeScript(
      ['server/reset-password.mjs', 'typo_user', '--genrate'],
      { DATABASE_PATH: cliDb }
    );
    expect(unknownFlag.code).toBe(1);
    expect(unknownFlag.stderr).toContain('Unknown flag');

    const conflictFlag = await runNodeScript(
      ['server/reset-password.mjs', 'dashuser', 'ValidPass123!', '--generate'],
      { DATABASE_PATH: cliDb }
    );
    expect(conflictFlag.code).toBe(1);
  });
});
