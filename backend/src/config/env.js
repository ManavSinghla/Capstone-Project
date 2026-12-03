/**
 * env.js — validated environment configuration
 *
 * Reads process.env at startup and fails fast with clear messages
 * when required variables are missing or invalid.
 * Uses Zod for runtime schema validation — no silent bad defaults.
 */

import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const schema = z.object({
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
  OCR_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(15000),
  STORAGE_DIR: z.string().min(1).default('./storage/uploads'),
  MAX_UPLOAD_SIZE_MB: z.coerce.number().int().min(1).max(50).default(15),
  ALLOWED_MIME_TYPES: z
    .string()
    .default('image/jpeg,image/png,image/webp,image/tiff')
    .transform((s) => s.split(',').map((t) => t.trim())),
  // Comma-separated list of allowed CORS origins in production.
  // e.g. "https://my-app.vercel.app,https://my-custom-domain.com"
  CORS_ORIGINS: z.string().default(''),
  // --- AI Council Multi-Agent Providers & Budgets (all optional) --------------
  AI_PROVIDER: z
    .enum(['auto', 'gemini', 'openai', 'anthropic', 'groq', 'ollama', 'neuro-symbolic'])
    .default('auto'),
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
  OPENAI_API_KEY: z.string().default(''),
  OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  ANTHROPIC_API_KEY: z.string().default(''),
  ANTHROPIC_MODEL: z.string().default('claude-3-5-sonnet-latest'),
  GROQ_API_KEY: z.string().default(''),
  GROQ_MODEL: z.string().default('llama-3.3-70b-versatile'),
  OLLAMA_BASE_URL: z.string().default(''),
  OLLAMA_MODEL: z.string().default('llama3.1'),
  AI_COUNCIL_MAX_ROUNDS: z.coerce.number().int().min(1).max(7).default(5),
  AI_COUNCIL_CONSENSUS_THRESHOLD: z.coerce.number().min(0.5).max(0.99).default(0.75),
  AI_COUNCIL_MAX_TOKENS_PER_AGENT: z.coerce.number().int().min(200).max(8192).default(1400),
  AI_COUNCIL_TIMEOUT_MS: z.coerce.number().int().min(1000).max(60000).default(20000),
  AI_COUNCIL_MAX_RETRIES: z.coerce.number().int().min(0).max(3).default(1),
  AI_COUNCIL_MAX_API_CALLS: z.coerce.number().int().min(1).max(50).default(25),
  AI_COUNCIL_MAX_COST_USD: z.coerce.number().min(0).max(10).default(0.5),
});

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
