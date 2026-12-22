import { Role } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ActionError, cancelAction, confirmAction } from '../../assistant/actions.js';
import { askAssistant } from '../../assistant/agent.js';
import { audit } from '../../lib/audit.js';
import { logger } from '../../lib/logger.js';
import { hasApiKey } from '../../sdr/model.js';
import { authenticate, HttpError, requireRole } from '../auth/guard.js';

const chatBody = z.object({
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().trim().min(1).max(20_000) }))
    .min(1)
    .max(40)
    .refine((m) => m.at(-1)!.role === 'user', 'a última mensagem deve ser do usuário'),
});

/** Assistente do sistema: consultas e relatórios; ações só com confirmação. Admin e Gestor. */
export async function assistantRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);
  app.addHook('preHandler', requireRole(Role.ADMIN, Role.MANAGER));

  app.post('/chat', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { messages } = chatBody.parse(req.body);
    if (!hasApiKey()) throw new HttpError(409, 'O assistente usa a IA: falta a chave da API da Anthropic no .env.');
    // A API exige alternância usuário/assistente: junta mensagens seguidas do mesmo lado.
    const merged: typeof messages = [];
    for (const m of messages) {
      const prev = merged.at(-1);
      if (prev && prev.role === m.role) prev.content += `\n\n${m.content}`;
      else merged.push({ ...m });
    }
    while (merged[0]?.role === 'assistant') merged.shift();
    await audit({ userId: req.user.id, action: 'assistant.ask', entity: 'Assistant', meta: { pergunta: messages.at(-1)!.content.slice(0, 500) }, ip: req.ip });
    try {
      return await askAssistant(merged, req.user.id);
    } catch (err) {
      logger.error({ err }, 'erro no assistente');
      throw new HttpError(502, `O assistente não conseguiu responder agora: ${err instanceof Error ? err.message : 'erro na IA'}`);
    }
  });

  app.post('/actions/:id/confirm', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    try {
      return { message: await confirmAction(id, req.user.id, req.ip) };
    } catch (err) {
      if (err instanceof ActionError) throw new HttpError(409, err.message);
      throw err;
    }
  });

  app.delete('/actions/:id', async (req) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(req.params);
    await cancelAction(id, req.user.id);
    return { ok: true };
  });
}
