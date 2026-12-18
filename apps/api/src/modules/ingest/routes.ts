import { Role } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z, ZodError } from 'zod';
import { env } from '../../config/env.js';
import { ingestLeads } from '../../ingest/leads.js';
import { checkToken, createToken, listTokens, revokeToken } from '../../ingest/tokens.js';
import { audit } from '../../lib/audit.js';
import { authenticate, HttpError, requireRole } from '../auth/guard.js';

/** Entrada de leads por API (chave própria, sem login) e gestão das chaves (administrador). */
export async function ingestRoutes(app: FastifyInstance) {
  // Agente externo: Authorization: Bearer nsl_…
  app.post('/leads', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const header = req.headers.authorization;
    const name = await checkToken(header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined);
    if (!name) throw new HttpError(401, 'Chave de acesso inválida ou revogada. Gere uma em Configurações → Entrada de leads.');
    try {
      return await ingestLeads(req.body, `API: ${name}`);
    } catch (err) {
      if (err instanceof ZodError) throw new HttpError(400, `Formato inválido: ${err.issues.slice(0, 5).map((i) => `${i.path.join('.') || 'corpo'}: ${i.message}`).join('; ')}`);
      throw err;
    }
  });

  app.register(async (adm) => {
    adm.addHook('preHandler', authenticate);
    adm.addHook('preHandler', requireRole(Role.ADMIN));
    adm.get('/tokens', async () => ({ tokens: await listTokens(), endpoint: `${env.WEB_URL.replace(/\/$/, '')}/api/ingest/leads` }));
    adm.post('/tokens', async (req) => {
      const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(req.body);
      const r = await createToken(name);
      await audit({ userId: req.user.id, action: 'ingest.token_create', meta: { name, prefix: r.info.prefix }, ip: req.ip });
      return r;
    });
    adm.delete('/tokens/:id', async (req) => {
      const { id } = z.object({ id: z.string() }).parse(req.params);
      if (!(await revokeToken(id))) throw new HttpError(404, 'Chave não encontrada');
      await audit({ userId: req.user.id, action: 'ingest.token_revoke', meta: { id }, ip: req.ip });
      return { ok: true };
    });
  });
}
