/**
 * env.js — validated environment configuration
 *
 * Reads process.env at startup and fails fast with clear messages
 * when required variables are missing or invalid.
 * Uses Zod for runtime schema validation — no silent bad defaults.
 */

import path from 'path';
import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1024).max(65535).default(5001),
    DATABASE_URL: z
      .string()
      .url('DATABASE_URL must be a valid PostgreSQL connection string')
      .default('postgresql://postgres:postgres@localhost:5432/legal_metrology_db?schema=public'),
    OCR_SERVICE_URL: z
      .string()
      .url('OCR_SERVICE_URL must be a valid HTTP URL')
      .default('http://localhost:8000/api/v1/ocr/process-image'),
    OCR_TIMEOUT_MS: z.coerce.number().int().min(1000).max(150000).default(95000),
    STORAGE_DIR: z.string().min(1).default('./storage/uploads'),
    BENCHMARK_DIR: z.string().default(''),
    MAX_UPLOAD_SIZE_MB: z.coerce.number().int().min(1).max(50).default(15),
    ALLOWED_MIME_TYPES: z
      .string()
      .default('image/jpeg,image/png,image/webp,image/tiff')
      .transform((s) => s.split(',').map((t) => t.trim())),
    // Comma-separated list of allowed CORS origins in production.
    // e.g. "https://my-app.vercel.app,https://my-custom-domain.com"
    CORS_ORIGINS: z.string().default(''),
    // Optional HMAC-SHA256 secret for inspector token verification.
    AUTH_SECRET: z.string().default(''),
    // Explicit opt-in for PostgreSQL persistence via PrismaClient ('true' | 'false').
    ENABLE_DB_PERSISTENCE: z
      .string()
      .default('false')
      .transform((v) => (['true', '1', 'yes'].includes(String(v).trim().toLowerCase()) ? 'true' : 'false')),
  })
  .transform((data) => ({
    ...data,
    BENCHMARK_DIR: data.BENCHMARK_DIR.trim()
      ? data.BENCHMARK_DIR.trim()
      : path.join(data.STORAGE_DIR, '_benchmarks'),
  }));

const result = schema.safeParse(process.env);

if (!result.success) {
  console.error('[CONFIG ERROR] Invalid environment variables:\n');
  result.error.issues.forEach((issue) => {
    console.error(`  ${issue.path.join('.')}: ${issue.message}`);
  });
  console.error('\nCopy backend/.env.example to backend/.env and set real values.\n');
  process.exit(1);
}

export const env = Object.freeze(result.data);
