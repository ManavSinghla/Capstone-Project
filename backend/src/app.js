/**
 * app.js — Express application bootstrap
 *
 * Order matters:
 *  1. Security headers (helmet)
 *  2. CORS
 *  3. Request logging (morgan)
 *  4. Body parsers
 *  5. API routes
 *  6. 404 handler
 *  7. Centralised error handler (must be last)
 */

import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import morgan from 'morgan';
import { env } from './config/env.js';
import { errorHandler } from './middlewares/error.middleware.js';
import { createRateLimiter } from './middlewares/rate-limit.middleware.js';
import { attachInspectorContext } from './middlewares/auth.middleware.js';
import apiRouter from './routes/api.router.js';

const app = express();

// Trust first proxy (Render / reverse proxy) for accurate rate-limit client IP
app.set('trust proxy', 1);

// --- Security & Utility Middleware -------------------------------------------
app.use(helmet());

// In development: allow all origins.
// In production: allow origins listed in CORS_ORIGINS env var (comma-separated),
// all *.vercel.app deployment domains, localhost, and same-origin calls.
const allowedOrigins = env.CORS_ORIGINS
  ? env.CORS_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
  : [];

app.use(cors({
  origin: env.NODE_ENV === 'development'
    ? '*'
    : (origin, cb) => {
        if (!origin) return cb(null, true);
        if (allowedOrigins.includes(origin)) return cb(null, true);
        if (/^https:\/\/.*\.vercel\.app$/.test(origin)) return cb(null, true);
        if (/^https?:\/\/localhost(:\d+)?$/.test(origin)) return cb(null, true);
        const err = new Error(`CORS: origin '${origin}' not allowed`);
        err.statusCode = 403;
        cb(err);
      },
  credentials: true,
}));
app.use(morgan(env.NODE_ENV === 'development' ? 'dev' : 'combined'));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

// --- Routes ------------------------------------------------------------------
const apiLimiter = createRateLimiter({ windowMs: 60_000, max: 120 });
app.use(attachInspectorContext);

// Primary API routes (/api/v1 and /api)
app.use('/api/v1', apiLimiter, apiRouter);
app.use('/api', apiLimiter, apiRouter);

// Service discovery root & health endpoints
app.get('/', (req, res) =>
  res.json({
    status: 'ok',
    service: 'legal-metrology-backend',
    version: '1.0.0',
    endpoints: {
      health: '/health',
      status: '/api/v1/status',
      rules: '/api/v1/rules',
      presets: '/api/v1/presets',
      processInspection: 'POST /api/v1/inspections/process',
      reEvaluate: 'POST /api/v1/compliance/re-evaluate',
      generateReport: 'POST /api/v1/report/generate',
    },
  })
);

app.get('/health', (req, res) =>
  res.json({ status: 'ok', service: 'legal-metrology-backend', env: env.NODE_ENV })
);

// Fault-tolerant un-prefixed route fallback (e.g. direct /rules or /presets)
app.use(apiLimiter, apiRouter);

// --- 404 ---------------------------------------------------------------------
app.use((req, res) => {
  res.status(404).json({ success: false, error: `Route ${req.method} ${req.path} not found.` });
});

// --- Centralised Error Handler (must be last) --------------------------------
app.use(errorHandler);

export default app;
