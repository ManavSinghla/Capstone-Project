/**
 * db.js — Lazy PrismaClient singleton
 *
 * PrismaClient is only constructed when ENABLE_DB_PERSISTENCE === 'true'
 * and DATABASE_URL is configured. This prevents startup or test-suite
 * failures when running in stateless / offline environments without Postgres.
 */

import { PrismaClient } from '@prisma/client';
import { env } from './env.js';

const globalForPrisma = globalThis;
let prismaInstance = globalForPrisma.__prismaClient ?? null;

export function getPrismaClient() {
  const persistenceFlag = String(
    process.env.ENABLE_DB_PERSISTENCE ?? env.ENABLE_DB_PERSISTENCE ?? 'false'
  ).toLowerCase();
  if (persistenceFlag !== 'true' || !process.env.DATABASE_URL) {
    return null;
  }

  if (prismaInstance) {
    return prismaInstance;
  }

  try {
    prismaInstance = new PrismaClient({
      log: env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'],
    });
    if (env.NODE_ENV !== 'production') {
      globalForPrisma.__prismaClient = prismaInstance;
    }
    return prismaInstance;
  } catch (err) {
    console.warn(`[DB] Failed to initialize PrismaClient: ${err.message}`);
    return null;
  }
}

export async function disconnectDb() {
  if (!prismaInstance) return;
  try {
    await prismaInstance.$disconnect();
  } catch {
    // Ignore disconnect errors on shutdown
  } finally {
    prismaInstance = null;
    if (env.NODE_ENV !== 'production') {
      globalForPrisma.__prismaClient = null;
    }
  }
}

export const prisma = new Proxy(
  {},
  {
    get(_target, prop) {
      if (prop === '$disconnect') return disconnectDb;
      if (prop === 'then') return undefined;
      const client = getPrismaClient();
      if (!client) return undefined;
      const value = Reflect.get(client, prop, client);
      return typeof value === 'function' ? value.bind(client) : value;
    },
  }
);

export default prisma;
