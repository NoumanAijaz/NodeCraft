import express from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import authRoutes from './auth.js';
import projectRoutes from './projects.js';
import db from './db.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3001;
const launchedLocally = process.env.NODECRAFT_LAUNCHER === '1';

// Don't advertise the framework
app.disable('x-powered-by');

// Trust proxy (for correct req.ip behind Nginx/Cloudflare) — needed for rate limiter
app.set('trust proxy', 1);

// Security headers (lightweight helmet alternative)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  // HSTS only over HTTPS, 1 year
  if (req.secure || req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  // CSP matching what the app actually loads: Google Fonts, data:/https images,
  // external timer SFX, inline styles (React style props / html-to-image)
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob: https:",
      "media-src 'self' https:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
    ].join('; ')
  );
  next();
});

// CORS — restrict via CLIENT_ORIGIN env; default to localhost:5173 for dev safety
const defaultOrigin = 'http://localhost:5173';
const corsOptions = process.env.CLIENT_ORIGIN
  ? { origin: process.env.CLIENT_ORIGIN, credentials: true }
  : { origin: defaultOrigin, credentials: true };
app.use(cors(corsOptions));

// Simple in-memory rate limiter (no external dep).
// `keyFn` lets callers add dimensions to the limit key (e.g. username).
function createRateLimiter({ windowMs, max, message, keyFn }) {
  const hits = new Map(); // ip -> { count, resetTime }
  // Periodic cleanup to avoid memory leak
  const interval = setInterval(() => {
    const now = Date.now();
    for (const [ip, entry] of hits) {
      if (entry.resetTime <= now) hits.delete(ip);
    }
  }, windowMs);
  if (interval.unref) interval.unref();

  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    // Optional extra key dimension (e.g. username) so limits are per-identity,
    // not just per-IP.
    const key = keyFn ? `${ip}::${keyFn(req)}` : ip;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.resetTime <= now) {
      entry = { count: 0, resetTime: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.resetTime - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: message || 'Too many requests, please try again later.' });
    }
    next();
  };
}

const apiLimit = {
  windowMs: 60 * 1000,
  max: 120,
  message: 'Too many requests — please slow down.',
};
const globalApiLimiter = createRateLimiter(apiLimit);
const sessionLimiter = createRateLimiter(apiLimit);
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many auth attempts — please try again in 15 minutes.',
  // Key by IP + username: one shared IP (NAT/office) can't lock out every
  // user behind it, and rotating IPs can't dodge per-username brute-force
  // limits. (req.body is populated — express.json() runs before this.)
  keyFn: (req) => (typeof req.body?.username === 'string' ? req.body.username.trim().toLowerCase() : ''),
});

app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

// JSON parse / payload error handler (must be after body parsers)
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }
  if (err.status === 413 || err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload too large — limit is 5MB' });
  }
  next(err);
});

// API Routes (with rate limiting)
app.use(['/api/auth/login', '/api/auth/register'], authLimiter);
app.use('/api/auth/me', sessionLimiter);
app.use('/api/auth', authRoutes);
app.use('/api/projects', globalApiLimiter, projectRoutes);

// Healthcheck
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', serverTime: new Date().toISOString() });
});

// Serve frontend build in production
const distPath = path.join(__dirname, '..', 'dist');
if (fs.existsSync(distPath)) {
  app.use(express.static(distPath));
}

// Fallback catch-all for SPA routes (Express 5 safe)
app.use((req, res) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }

  const indexPath = path.join(distPath, 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).send('Frontend build not found');
  }
});

// Final error handler — must come last. Without it, any error thrown by a
// route handler (or the catch-all above) falls through to Express' default
// handler, which leaks a stack trace in production and returns HTML instead
// of JSON to API clients.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error('Unhandled error:', err);
  const isProduction = process.env.NODE_ENV === 'production';
  res.status(err.status || err.statusCode || 500).json({
    error: isProduction ? 'Internal server error' : (err.message || 'Internal server error'),
  });
});

const server = app.listen(PORT, launchedLocally ? '127.0.0.1' : undefined, (err) => {
  if (err) {
    console.error(err.message);
    process.exit(1);
  }
  const host = launchedLocally ? '127.0.0.1' : 'localhost';
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : PORT;
  console.log(`🚀 NodeCraft Server running on http://${host}:${actualPort}`);
});

let shuttingDown = false;
function handleShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nReceived ${signal}. Shutting down gracefully...`);
  server.close(() => {
    db.close();
    console.log('HTTP server closed.');
    process.exit(0);
  });
  // Force shutdown after timeout if pending connections hang
  setTimeout(() => {
    db.close();
    console.error('Forcing shutdown after timeout.');
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => handleShutdown('SIGINT'));
process.on('SIGTERM', () => handleShutdown('SIGTERM'));

if (launchedLocally) {
  // The launcher owns the other end of this pipe. EOF also covers launcher crashes.
  process.stdin.once('end', () => handleShutdown('launcher stop'));
  process.stdin.resume();
}

export default app;

