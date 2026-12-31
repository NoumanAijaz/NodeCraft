import express from 'express';
import fs from 'fs';
import path from 'path';
import { createHash } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import db, { projectsDir } from './db.js';
import { authenticateToken } from './auth.js';

const router = express.Router();

function projectRevision(name, content) {
  return createHash('sha256').update(name).update('\0').update(content).digest('hex');
}

function isStaleRevision(expected, name, filePath) {
  if (expected === undefined) return false;
  if (typeof expected !== 'string' || !fs.existsSync(filePath)) return true;
  let currentContent;
  try {
    currentContent = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return true;
    throw err;
  }
  return expected !== projectRevision(name, currentContent);
}

const revisionConflict = 'The cloud project changed. Save As to keep a local copy, then reload the project.';

const sanitizePath = (str) => String(str || '').toLowerCase().replace(/[^a-z0-9_-]/g, '');

const sleepSync = (ms) => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

// Atomic file write: write to temp file then rename (crash-safe, avoids corruption)
function atomicWriteFileSync(filePath, content) {
  const tmpPath = `${filePath}.${uuidv4()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    // On Windows, Defender/Indexer can briefly lock a newly created target file.
    const delays = [10, 20, 40, 80, 150];
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        const retryable = err && (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES');
        if (!retryable || attempt >= delays.length) throw err;
        sleepSync(delays[attempt]);
      }
    }
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

// Helper to get user project file path
const getProjectPath = (username, projectId) => {
  const cleanUser = sanitizePath(username);
  const cleanId = sanitizePath(projectId);
  if (!cleanUser || !cleanId) throw new Error('Invalid project path');
  // Defense-in-depth: ensure resolved path stays inside projectsDir
  const full = path.join(projectsDir, cleanUser, `${cleanId}.ncraft`);
  const resolved = path.resolve(full);
  const base = path.resolve(projectsDir);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) throw new Error('Invalid project path');
  return resolved;
};

function validateDiagramData(data) {
  if (!data || typeof data !== 'object') return 'Invalid diagram data';
  if (!Array.isArray(data.nodes) || !Array.isArray(data.edges)) return 'Invalid diagram data format';
  if (data.nodes.length > 800) return 'Too many nodes (max 800)';
  if (data.edges.length > 1500) return 'Too many edges (max 1500)';
  const payloadSize = Buffer.byteLength(JSON.stringify(data), 'utf8');
  if (payloadSize > 2_000_000) return 'Diagram too large (max 2MB)';
  for (const n of data.nodes) {
    if (!n || typeof n !== 'object') return 'Invalid node';
    if (typeof n.id !== 'string' || n.id.length < 1 || n.id.length > 100) return 'Invalid node id';
    if (n.position !== undefined && (!n.position || typeof n.position !== 'object' || typeof n.position.x !== 'number' || typeof n.position.y !== 'number' || !Number.isFinite(n.position.x) || !Number.isFinite(n.position.y))) return 'Invalid node position';
    if (n.data && typeof n.data.label !== 'undefined' && typeof n.data.label !== 'string') return 'Invalid label';
    if (n.data && typeof n.data.label === 'string' && n.data.label.length > 5000) return 'Label too long';
  }
  for (const e of data.edges) {
    if (!e || typeof e !== 'object') return 'Invalid edge';
    if (typeof e.id !== 'string' || typeof e.source !== 'string' || typeof e.target !== 'string') return 'Invalid edge';
    if (e.id.length < 1 || e.id.length > 100 || e.source.length < 1 || e.source.length > 100 || e.target.length < 1 || e.target.length > 100) return 'Invalid edge';
    if (typeof e.label !== 'undefined' && typeof e.label !== 'string') return 'Invalid edge label';
  }
  return null;
}

function parseVersionSeq(raw) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) return null;
  const seq = Number(raw);
  return Number.isSafeInteger(seq) ? seq : null;
}

// GET /api/projects — List all user projects
router.get('/', authenticateToken, (req, res) => {
  const { userId } = req.user;

  db.all(
    `SELECT id, name, created_at, updated_at FROM projects WHERE user_id = ? ORDER BY updated_at DESC`,
    [userId],
    (err, rows) => {
      if (err) {
        return res.status(500).json({ error: 'Failed to fetch projects' });
      }
      res.json({ projects: rows || [] });
    }
  );
});

// POST /api/projects — Create a new project
router.post('/', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const { name, template } = req.body ?? {};

  const projectId = uuidv4();
  const projectName = typeof name === 'string' && name.trim() ? name.trim().substring(0, 100) : 'Untitled Diagram';
  const now = new Date().toISOString();

  // Initial diagram data structure
  let initialDiagramData = {
    nodes: [
      {
        id: '1',
        type: 'shape',
        position: { x: 250, y: 250 },
        data: { label: 'Start Here', shapeType: 'rectangle' }
      }
    ],
    edges: [],
    theme: 'light',
    snapToGrid: true,
    gridSize: 20,
    gridType: 'dots',
    canvasColor: null,
    boardNotes: ''
  };

  // If a template was requested
  if (template === 'mindmap') {
    initialDiagramData.nodes = [
      { id: '1', type: 'shape', position: { x: 200, y: 200 }, width: 160, height: 80, data: { label: 'Central Idea', shapeType: 'rectangle', color: '#bfdbfe', borderColor: '#3b82f6', borderWidth: 3, fontSize: 16, bold: true, align: 'center' } },
      { id: '2', type: 'shape', position: { x: 450, y: 80 }, width: 150, height: 60, data: { label: 'Research & Planning', shapeType: 'rectangle', color: '#fef08a', borderColor: '#eab308', borderWidth: 2, fontSize: 14, align: 'center' } },
      { id: '3', type: 'shape', position: { x: 450, y: 210 }, width: 150, height: 60, data: { label: 'Design System', shapeType: 'rectangle', color: '#bbf7d0', borderColor: '#22c55e', borderWidth: 2, fontSize: 14, align: 'center' } },
      { id: '4', type: 'shape', position: { x: 450, y: 340 }, width: 150, height: 60, data: { label: 'Core Execution', shapeType: 'rectangle', color: '#c7d2fe', borderColor: '#6366f1', borderWidth: 2, fontSize: 14, align: 'center' } },
      { id: '5', type: 'shape', position: { x: 680, y: 50 }, width: 120, height: 50, data: { label: 'User Interviews', shapeType: 'sticky', color: '#ffffff', borderColor: '#cbd5e1', borderWidth: 2, fontSize: 14, align: 'center' } },
      { id: '6', type: 'shape', position: { x: 680, y: 180 }, width: 120, height: 50, data: { label: 'Color Palette', shapeType: 'sticky', color: '#ffffff', borderColor: '#cbd5e1', borderWidth: 2, fontSize: 14, align: 'center' } }
    ];
    initialDiagramData.edges = [
      { id: 'e1-2', source: '1', target: '2', type: 'default', style: { stroke: '#3b82f6', strokeWidth: 2 } },
      { id: 'e1-3', source: '1', target: '3', type: 'default', style: { stroke: '#3b82f6', strokeWidth: 2 } },
      { id: 'e1-4', source: '1', target: '4', type: 'default', style: { stroke: '#3b82f6', strokeWidth: 2 } },
      { id: 'e2-5', source: '2', target: '5', type: 'default', style: { stroke: '#eab308', strokeWidth: 2 } },
      { id: 'e3-6', source: '3', target: '6', type: 'default', style: { stroke: '#22c55e', strokeWidth: 2 } }
    ];
  } else if (template === 'flowchart') {
    initialDiagramData.nodes = [
      { id: '1', type: 'shape', position: { x: 250, y: 50 }, width: 100, height: 100, data: { label: 'Start Process', shapeType: 'circle', color: '#bbf7d0', borderColor: '#22c55e', borderWidth: 2, bold: true, fontSize: 14, align: 'center' } },
      { id: '2', type: 'shape', position: { x: 220, y: 200 }, width: 160, height: 70, data: { label: 'Enter Credentials', shapeType: 'rectangle', color: '#ffffff', borderColor: '#94a3b8', borderWidth: 2, fontSize: 14, align: 'center' } },
      { id: '3', type: 'shape', position: { x: 240, y: 320 }, width: 120, height: 120, data: { label: 'Is Valid?', shapeType: 'diamond', color: '#fef08a', borderColor: '#eab308', borderWidth: 2, fontSize: 14, align: 'center' } },
      { id: '4', type: 'shape', position: { x: 100, y: 500 }, width: 160, height: 75, data: { label: 'Access Granted\nRedirect to Home', shapeType: 'rectangle', color: '#bfdbfe', borderColor: '#3b82f6', borderWidth: 2, fontSize: 14, align: 'center' } },
      { id: '5', type: 'shape', position: { x: 380, y: 500 }, width: 160, height: 75, data: { label: 'Show Error Message\nRetry login', shapeType: 'rectangle', color: '#fecaca', borderColor: '#ef4444', borderWidth: 2, fontSize: 14, align: 'center' } }
    ];
    initialDiagramData.edges = [
      { id: 'e1-2', source: '1', target: '2', type: 'default' },
      { id: 'e2-3', source: '2', target: '3', type: 'default' },
      { id: 'e3-4', source: '3', target: '4', type: 'default', label: 'Yes', style: { stroke: '#22c55e' } },
      { id: 'e3-5', source: '3', target: '5', type: 'default', label: 'No', style: { stroke: '#ef4444' } }
    ];
  } else if (template === 'database') {
    initialDiagramData.nodes = [
      { id: '1', type: 'shape', position: { x: 100, y: 150 }, width: 150, height: 150, data: { label: 'users\n---\n+ id: uuid\n* email: string\n* name: string', shapeType: 'cylinder', color: '#ffffff', borderColor: '#3b82f6', borderWidth: 2, fontSize: 13, align: 'center' } },
      { id: '2', type: 'shape', position: { x: 380, y: 150 }, width: 150, height: 150, data: { label: 'posts\n---\n+ id: uuid\n# user_id: uuid\n* title: string\n* body: text', shapeType: 'cylinder', color: '#ffffff', borderColor: '#10b981', borderWidth: 2, fontSize: 13, align: 'center' } },
      { id: '3', type: 'shape', position: { x: 660, y: 150 }, width: 150, height: 150, data: { label: 'comments\n---\n+ id: uuid\n# post_id: uuid\n# user_id: uuid\n* content: string', shapeType: 'cylinder', color: '#ffffff', borderColor: '#8b5cf6', borderWidth: 2, fontSize: 13, align: 'center' } }
    ];
    initialDiagramData.edges = [
      { id: 'e1-2', source: '1', target: '2', type: 'default', label: '1 : N', style: { stroke: '#3b82f6' } },
      { id: 'e2-3', source: '2', target: '3', type: 'default', label: '1 : N', style: { stroke: '#10b981' } },
      { id: 'e1-3', source: '1', target: '3', type: 'default', label: '1 : N', style: { stroke: '#8b5cf6', strokeWidth: 1.5 }, animated: true }
    ];
  }

  const projectFileEnvelope = {
    meta: {
      id: projectId,
      name: projectName,
      owner: username,
      createdAt: now,
      updatedAt: now
    },
    data: initialDiagramData
  };

  // Write file to disk
  let createdFilePath = null;
  try {
    const filePath = getProjectPath(username, projectId);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    createdFilePath = filePath;
    atomicWriteFileSync(filePath, JSON.stringify(projectFileEnvelope, null, 2));
  } catch (fsErr) {
    console.error('File write error:', fsErr);
    return res.status(500).json({ error: 'Failed to create project file on server' });
  }

  // Record in DB
  db.run(
    `INSERT INTO projects (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    [projectId, userId, projectName, now, now],
    function (err) {
      if (err) {
        // Cleanup orphan file
        if (createdFilePath) {
          try { fs.unlinkSync(createdFilePath); } catch {}
        }
        return res.status(500).json({ error: 'Failed to create project record' });
      }
      res.status(201).json({
        project: {
          id: projectId,
          name: projectName,
          created_at: now,
          updated_at: now
        }
      });
    }
  );
});

// POST /api/projects/:id/duplicate — Clone an existing project into a new project
router.post('/:id/duplicate', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const sourceId = req.params.id;

  db.get(
    `SELECT * FROM projects WHERE id = ? AND user_id = ?`,
    [sourceId, userId],
    (err, project) => {
      if (err) {
        return res.status(500).json({ error: 'Failed to look up project' });
      }
      if (!project) {
        return res.status(404).json({ error: 'Project not found' });
      }

      let sourcePath;
      try {
        sourcePath = getProjectPath(username, sourceId);
      } catch {
        return res.status(404).json({ error: 'Project not found' });
      }

      if (!fs.existsSync(sourcePath)) {
        return res.status(404).json({ error: 'Project file missing on server' });
      }

      let rawSource;
      try {
        rawSource = fs.readFileSync(sourcePath, 'utf8');
      } catch (readErr) {
        if (readErr && readErr.code === 'ENOENT') {
          return res.status(404).json({ error: 'Project file missing on server' });
        }
        console.error('Duplicate file read error:', readErr);
        return res.status(500).json({ error: 'Failed to read project file on server' });
      }

      let parsed;
      try {
        parsed = JSON.parse(rawSource);
      } catch {
        return res.status(422).json({ error: 'Project file is corrupt: Invalid JSON' });
      }

      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return res.status(422).json({ error: 'Project file is corrupt: Invalid project format' });
      }

      const sourceData = parsed.data !== undefined ? parsed.data : parsed;
      const validationError = validateDiagramData(sourceData);
      if (validationError) {
        return res.status(422).json({ error: `Project file is corrupt: ${validationError}` });
      }

      const newProjectId = uuidv4();
      const sourceName =
        typeof project.name === 'string' && project.name.trim()
          ? project.name.trim()
          : (typeof parsed.meta?.name === 'string' && parsed.meta.name.trim() ? parsed.meta.name.trim() : 'Untitled Diagram');
      const copyName = `${sourceName} (Copy)`.trim().substring(0, 100);
      const now = new Date().toISOString();

      const duplicatedEnvelope = {
        meta: {
          id: newProjectId,
          name: copyName,
          owner: username,
          createdAt: now,
          updatedAt: now
        },
        data: sourceData
      };

      let createdFilePath = null;
      try {
        const destPath = getProjectPath(username, newProjectId);
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        createdFilePath = destPath;
        atomicWriteFileSync(destPath, JSON.stringify(duplicatedEnvelope, null, 2));
      } catch (fsErr) {
        console.error('Duplicate file write error:', fsErr);
        return res.status(500).json({ error: 'Failed to duplicate project file on server' });
      }

      db.run(
        `INSERT INTO projects (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
        [newProjectId, userId, copyName, now, now],
        function (dbErr) {
          if (dbErr) {
            if (createdFilePath) {
              try { fs.unlinkSync(createdFilePath); } catch {}
            }
            return res.status(500).json({ error: 'Failed to create duplicated project record' });
          }
          res.status(201).json({
            project: {
              id: newProjectId,
              name: copyName,
              created_at: now,
              updated_at: now
            }
          });
        }
      );
    }
  );
});

// GET /api/projects/:id — Get full project content
router.get('/:id', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const projectId = req.params.id;

  db.get(
    `SELECT * FROM projects WHERE id = ? AND user_id = ?`,
    [projectId, userId],
    (err, project) => {
      if (err || !project) {
        return res.status(404).json({ error: 'Project not found' });
      }

      try {
        const filePath = getProjectPath(username, projectId);
        if (!fs.existsSync(filePath)) {
          return res.status(404).json({ error: 'Project file missing on server' });
        }

        const fileContent = fs.readFileSync(filePath, 'utf8');
        const parsed = JSON.parse(fileContent);
        res.set('Cache-Control', 'private, no-store');
        res.json({
          project: {
            id: project.id,
            name: project.name,
            createdAt: project.created_at,
            updatedAt: project.updated_at,
            revision: projectRevision(project.name, fileContent),
            data: parsed.data || parsed
          }
        });
      } catch {
        res.status(500).json({ error: 'Corrupted project file' });
      }
    }
  );
});

// PUT /api/projects/:id — Update project diagram data (Save / Auto-save)
router.put('/:id', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const projectId = req.params.id;
  const { data, name, revision } = req.body ?? {};

  const validationError = validateDiagramData(data);
  if (validationError) {
    return res.status(400).json({ error: validationError });
  }

  db.get(
    `SELECT * FROM projects WHERE id = ? AND user_id = ?`,
    [projectId, userId],
    (err, project) => {
      if (err || !project) {
        return res.status(404).json({ error: 'Project not found or unauthorized' });
      }

      const now = new Date().toISOString();
      const updatedName = typeof name === 'string' && name.trim() ? name.trim().substring(0, 100) : project.name;

      const projectFileEnvelope = {
        meta: {
          id: projectId,
          name: updatedName,
          owner: username,
          createdAt: project.created_at,
          updatedAt: now
        },
        data: data
      };

      let content;
      try {
        const filePath = getProjectPath(username, projectId);
        content = JSON.stringify(projectFileEnvelope, null, 2);
        if (isStaleRevision(revision, project.name, filePath)) {
          return res.status(409).json({ error: revisionConflict });
        }
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        atomicWriteFileSync(filePath, content);
      } catch (fsErr) {
        console.error('Save file error:', fsErr);
        return res.status(500).json({ error: 'Failed to save project file to server' });
      }

      db.run(
        `UPDATE projects SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
        [updatedName, now, projectId, userId],
        function (dbErr) {
          if (dbErr) {
            return res.status(500).json({ error: 'Failed to update project timestamp' });
          }
          if (this.changes === 0) {
            return res.status(404).json({ error: 'Project not found or unauthorized' });
          }
          res.json({
            message: 'Project saved successfully',
            updatedAt: now,
            name: updatedName,
            revision: projectRevision(updatedName, content)
          });
        }
      );
    }
  );
});

// ---------- Version history ----------
// Snapshots live in server/projects/<user>/<projectId>.versions/ as
//   v<seq>.ncraft (full envelope copy) + index.json [{seq, createdAt, label, name, size}]
const MAX_VERSIONS_PER_PROJECT = 20;

function getVersionsDir(username, projectId) {
  const cleanUser = sanitizePath(username);
  const cleanId = sanitizePath(projectId);
  if (!cleanUser || !cleanId) throw new Error('Invalid versions path');
  const dir = path.resolve(path.join(projectsDir, cleanUser, `${cleanId}.versions`));
  if (dir !== path.resolve(projectsDir) && !dir.startsWith(path.resolve(projectsDir) + path.sep)) throw new Error('Invalid versions path');
  return dir;
}

function readVersionIndex(versionsDir) {
  const indexFile = path.join(versionsDir, 'index.json');
  if (!fs.existsSync(indexFile)) return [];
  try {
    const arr = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeVersionIndex(versionsDir, index) {
  atomicWriteFileSync(path.join(versionsDir, 'index.json'), JSON.stringify(index, null, 2));
}

// Next snapshot seq, tolerating hand-edited index entries without a numeric
// seq (Math.max with undefined would poison the result to NaN and overwrite
// an existing vNaN.ncraft / v1.ncraft).
function nextVersionSeq(index) {
  const max = index.reduce((m, v) => (Number.isInteger(v?.seq) ? Math.max(m, v.seq) : m), 0);
  return max + 1;
}

// POST /api/projects/:id/versions — snapshot the CURRENT server-side project file
router.post('/:id/versions', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const projectId = req.params.id;
  const label = typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 100) : '';

  db.get(
    `SELECT * FROM projects WHERE id = ? AND user_id = ?`,
    [projectId, userId],
    (err, project) => {
      if (err || !project) return res.status(404).json({ error: 'Project not found' });

      try {
        const mainFile = getProjectPath(username, projectId);
        if (!fs.existsSync(mainFile)) {
          return res.status(404).json({ error: 'Project file missing on server' });
        }

        const versionsDir = getVersionsDir(username, projectId);
        if (!fs.existsSync(versionsDir)) fs.mkdirSync(versionsDir, { recursive: true });

        const index = readVersionIndex(versionsDir);
        const seq = nextVersionSeq(index);

        // Copy first, then stat the copy (avoids TOCTOU with concurrent autosave)
        const destFile = path.join(versionsDir, `v${seq}.ncraft`);
        fs.copyFileSync(mainFile, destFile);
        const size = fs.statSync(destFile).size;

        index.push({ seq, createdAt: new Date().toISOString(), label, name: project.name, size });
        // Prune oldest beyond cap
        while (index.length > MAX_VERSIONS_PER_PROJECT) {
          const oldest = index.shift();
          if (!Number.isInteger(oldest?.seq)) continue;
          const oldFile = path.join(versionsDir, `v${oldest.seq}.ncraft`);
          try {
            if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
          } catch (pruneErr) {
            console.warn('Version prune warning:', pruneErr.message);
          }
        }
        writeVersionIndex(versionsDir, index);

        res.status(201).json({ message: 'Version saved', version: index[index.length - 1] });
      } catch (fsErr) {
        console.error('Version snapshot error:', fsErr);
        res.status(500).json({ error: 'Failed to save version' });
      }
    }
  );
});

// GET /api/projects/:id/versions — list snapshots (newest first)
router.get('/:id/versions', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const projectId = req.params.id;

  db.get(
    `SELECT * FROM projects WHERE id = ? AND user_id = ?`,
    [projectId, userId],
    (err, project) => {
      if (err || !project) return res.status(404).json({ error: 'Project not found' });
      try {
        const versionsDir = getVersionsDir(username, projectId);
        const seqValue = (v) => (Number.isInteger(v?.seq) ? v.seq : -Infinity);
        const index = readVersionIndex(versionsDir)
          .slice()
          .sort((a, b) => {
            const sa = seqValue(a);
            const sb = seqValue(b);
            return sa === sb ? 0 : (sb > sa ? 1 : -1);
          });
        res.json({ versions: index });
      } catch {
        res.status(500).json({ error: 'Failed to list versions' });
      }
    }
  );
});

// GET /api/projects/:id/versions/:seq — fetch a snapshot's diagram data
router.get('/:id/versions/:seq', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const projectId = req.params.id;
  const seq = parseVersionSeq(req.params.seq);

  db.get(
    `SELECT * FROM projects WHERE id = ? AND user_id = ?`,
    [projectId, userId],
    (err, project) => {
      if (err || !project) return res.status(404).json({ error: 'Project not found' });
      if (seq === null) return res.status(400).json({ error: 'Invalid version number' });

      try {
        const versionsDir = getVersionsDir(username, projectId);
        const versionFile = path.join(versionsDir, `v${seq}.ncraft`);
        if (!fs.existsSync(versionFile)) return res.status(404).json({ error: 'Version not found' });
        const parsed = JSON.parse(fs.readFileSync(versionFile, 'utf8'));
        res.json({ version: { seq, name: parsed.meta?.name || project.name, data: parsed.data || parsed } });
      } catch {
        res.status(500).json({ error: 'Corrupted version file' });
      }
    }
  );
});

// POST /api/projects/:id/versions/:seq/restore — copy snapshot over the live file
router.post('/:id/versions/:seq/restore', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const projectId = req.params.id;
  const seq = parseVersionSeq(req.params.seq);
  const revision = req.body?.revision;

  db.get(
    `SELECT * FROM projects WHERE id = ? AND user_id = ?`,
    [projectId, userId],
    (err, project) => {
      if (err || !project) return res.status(404).json({ error: 'Project not found' });
      if (seq === null) return res.status(400).json({ error: 'Invalid version number' });

      try {
        const liveFile = getProjectPath(username, projectId);
        if (isStaleRevision(revision, project.name, liveFile)) {
          return res.status(409).json({ error: revisionConflict });
        }
        const versionsDir = getVersionsDir(username, projectId);
        const index = readVersionIndex(versionsDir);
        if (!index.some(v => v.seq === seq)) return res.status(404).json({ error: 'Version not found' });

        const versionFile = path.join(versionsDir, `v${seq}.ncraft`);
        if (!fs.existsSync(versionFile)) return res.status(404).json({ error: 'Version not found' });

        let rawSnapshot;
        try {
          rawSnapshot = fs.readFileSync(versionFile, 'utf8');
        } catch (readErr) {
          if (readErr && readErr.code === 'ENOENT') {
            return res.status(404).json({ error: 'Version not found' });
          }
          throw readErr;
        }

        let parsed;
        try {
          parsed = JSON.parse(rawSnapshot);
        } catch {
          return res.status(422).json({ error: 'Snapshot is corrupt: Invalid JSON' });
        }
        // Never restore unchecked data — a corrupt snapshot must not brick the live file.
        const diagramData = parsed && typeof parsed === 'object' ? (parsed.data || parsed) : parsed;
        const validationError = validateDiagramData(diagramData);
        if (validationError) return res.status(422).json({ error: `Snapshot is corrupt: ${validationError}` });

        const now = new Date().toISOString();
        const restoredName = typeof parsed.meta?.name === 'string' && parsed.meta.name.trim()
          ? parsed.meta.name.trim().substring(0, 100)
          : project.name;

        // Auto-snapshot current work before overwriting so restore is reversible.
        try {
          if (fs.existsSync(liveFile)) {
            if (!fs.existsSync(versionsDir)) fs.mkdirSync(versionsDir, { recursive: true });
            const vIndex = readVersionIndex(versionsDir);
            const vSeq = nextVersionSeq(vIndex);
            const vDest = path.join(versionsDir, `v${vSeq}.ncraft`);
            fs.copyFileSync(liveFile, vDest);
            const vSize = fs.statSync(vDest).size;
            vIndex.push({ seq: vSeq, createdAt: now, label: 'pre-restore backup', name: project.name, size: vSize });
            while (vIndex.length > MAX_VERSIONS_PER_PROJECT) {
              const oldest = vIndex.shift();
              if (!Number.isInteger(oldest?.seq)) continue;
              try {
                const oldFile = path.join(versionsDir, `v${oldest.seq}.ncraft`);
                if (fs.existsSync(oldFile)) fs.unlinkSync(oldFile);
              } catch {}
            }
            writeVersionIndex(versionsDir, vIndex);
          }
        } catch (backupErr) {
          console.warn('Pre-restore backup warning:', backupErr.message);
        }

        // Refresh envelope meta on restore so timestamps stay coherent
        const existingMeta = parsed.meta && typeof parsed.meta === 'object' && !Array.isArray(parsed.meta)
          ? parsed.meta
          : {};
        const restoredEnvelope = {
          ...parsed,
          data: diagramData,
          meta: { ...existingMeta, id: projectId, name: restoredName, updatedAt: now },
        };
        const content = JSON.stringify(restoredEnvelope, null, 2);
        fs.mkdirSync(path.dirname(liveFile), { recursive: true });
        atomicWriteFileSync(liveFile, content);

        db.run(
          `UPDATE projects SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
          [restoredName, now, projectId, userId],
          function (dbErr) {
            if (dbErr) return res.status(500).json({ error: 'Restored file but failed to update timestamp' });
            if (this.changes === 0) return res.status(404).json({ error: 'Project not found' });
            res.json({
              message: 'Version restored',
              restoredAt: now,
              name: restoredName,
              data: diagramData,
              revision: projectRevision(restoredName, content),
            });
          }
        );
      } catch (fsErr) {
        console.error('Restore error:', fsErr);
        res.status(500).json({ error: 'Failed to restore version' });
      }
    }
  );
});

// DELETE /api/projects/:id/versions/:seq — remove a snapshot
router.delete('/:id/versions/:seq', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const projectId = req.params.id;
  const seq = parseVersionSeq(req.params.seq);

  db.get(
    `SELECT * FROM projects WHERE id = ? AND user_id = ?`,
    [projectId, userId],
    (err, project) => {
      if (err || !project) return res.status(404).json({ error: 'Project not found' });
      if (seq === null) return res.status(400).json({ error: 'Invalid version number' });

      try {
        const versionsDir = getVersionsDir(username, projectId);
        const index = readVersionIndex(versionsDir);
        const next = index.filter(v => v.seq !== seq);
        if (next.length === index.length) return res.status(404).json({ error: 'Version not found' });

        const versionFile = path.join(versionsDir, `v${seq}.ncraft`);
        if (fs.existsSync(versionFile)) fs.unlinkSync(versionFile);
        writeVersionIndex(versionsDir, next);

        res.json({ message: 'Version deleted' });
      } catch (fsErr) {
        console.error('Version delete error:', fsErr);
        res.status(500).json({ error: 'Failed to delete version' });
      }
    }
  );
});

// PUT /api/projects/:id/rename — Rename project
router.put('/:id/rename', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const projectId = req.params.id;
  const { name, revision } = req.body ?? {};

  if (typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Project name is required' });
  }

  const cleanName = name.trim().substring(0, 100);
  const now = new Date().toISOString();

  db.get(
    `SELECT * FROM projects WHERE id = ? AND user_id = ?`,
    [projectId, userId],
    (err, project) => {
      if (err || !project) {
        return res.status(404).json({ error: 'Project not found' });
      }

      // Update envelope file (atomic)
      let updatedRevision;
      try {
        const filePath = getProjectPath(username, projectId);
        if (isStaleRevision(revision, project.name, filePath)) {
          return res.status(409).json({ error: revisionConflict });
        }
        if (fs.existsSync(filePath)) {
          let rawContent;
          try {
            rawContent = fs.readFileSync(filePath, 'utf8');
          } catch (readErr) {
            if (!readErr || readErr.code !== 'ENOENT') throw readErr;
          }
          if (rawContent !== undefined) {
            let content;
            try {
              content = JSON.parse(rawContent);
            } catch {
              // Keep renaming DB metadata even if the file JSON is corrupt,
              // while keeping the returned revision synced to the stored bytes.
              updatedRevision = projectRevision(cleanName, rawContent);
            }
            if (content && typeof content === 'object' && !Array.isArray(content)) {
              if (content.meta && typeof content.meta === 'object' && !Array.isArray(content.meta)) {
                content.meta.name = cleanName;
                content.meta.updatedAt = now;
              }
              content.updatedAt = now;
              const updatedContent = JSON.stringify(content, null, 2);
              atomicWriteFileSync(filePath, updatedContent);
              updatedRevision = projectRevision(cleanName, updatedContent);
            }
          }
        }
      } catch (fsErr) {
        console.error('Rename file error:', fsErr);
        return res.status(500).json({ error: 'Failed to rename project' });
      }

      db.run(
        `UPDATE projects SET name = ?, updated_at = ? WHERE id = ? AND user_id = ?`,
        [cleanName, now, projectId, userId],
        function (dbErr) {
          if (dbErr) {
            return res.status(500).json({ error: 'Failed to rename project' });
          }
          if (this.changes === 0) {
            return res.status(404).json({ error: 'Project not found' });
          }
          res.json({
            message: 'Project renamed',
            name: cleanName,
            updatedAt: now,
            ...(updatedRevision ? { revision: updatedRevision } : {}),
          });
        }
      );
    }
  );
});

// DELETE /api/projects/:id — Delete project
router.delete('/:id', authenticateToken, (req, res) => {
  const { userId, username } = req.user;
  const projectId = req.params.id;

  // Delete the DB row first so concurrent saves/renames cannot observe the row
  // and recreate files after disk cleanup.
  db.run(
    `DELETE FROM projects WHERE id = ? AND user_id = ?`,
    [projectId, userId],
    function (dbErr) {
      if (dbErr) {
        return res.status(500).json({ error: 'Failed to delete project from database' });
      }
      if (this.changes === 0) {
        return res.status(404).json({ error: 'Project not found' });
      }

      // Remove file from disk
      try {
        const filePath = getProjectPath(username, projectId);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
        }
      } catch (unlinkErr) {
        console.warn('Warning: Failed to delete project file:', unlinkErr.message);
      }

      // Remove the version-history directory too — otherwise every deleted
      // project leaks up to MAX_VERSIONS_PER_PROJECT snapshot files forever.
      try {
        const versionsDir = getVersionsDir(username, projectId);
        if (fs.existsSync(versionsDir)) {
          fs.rmSync(versionsDir, { recursive: true, force: true });
        }
      } catch (versionsErr) {
        console.warn('Warning: Failed to delete project versions dir:', versionsErr.message);
      }

      res.json({ message: 'Project deleted successfully' });
    }
  );
});

export default router;
