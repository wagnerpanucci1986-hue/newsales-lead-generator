import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getSetting } from '../../lib/settings.js';
import { createMessage, hasApiKey } from '../../sdr/model.js';
import { authenticate, HttpError } from '../auth/guard.js';

const SYSTEM = `Você revisa mensagens de WhatsApp escritas por atendentes de uma empresa brasileira antes do envio.
Corrija apenas ortografia, acentuação, concordância, crase e pontuação, no português do Brasil.
Regras:
- Mantenha o sentido, o tom e o nível de formalidade. Mensagem informal continua informal.
- Não acrescente nem retire informação, saudação ou assinatura. Não reescreva frases que já estão corretas.
- Preserve emojis, links, e-mails, números, valores, datas, nomes próprios, marcas e quebras de linha.
- Abreviações comuns de conversa ("vc", "pq", "tbm") viram a palavra completa.
- Se o texto já estiver correto, devolva-o igual.`;

/** Ajudas de escrita para quem atende (qualquer perfil logado). */
export async function assistRoutes(app: FastifyInstance) {
  app.addHook('preHandler', authenticate);

  // Corretor: devolve o texto revisado; quem decide enviar é o atendente.
  app.post('/correct', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { text } = z.object({ text: z.string().trim().min(1).max(4000) }).parse(req.body);
    if (!hasApiKey()) throw new HttpError(409, 'O corretor usa a IA: falta a chave da API da Anthropic no .env.');
    const cfg = await getSetting('sdr');
    let res;
    try {
      res = await createMessage({
        model: cfg.model,
        max_tokens: 4000,
        system: SYSTEM,
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: { type: 'object', additionalProperties: false, properties: { texto: { type: 'string' } }, required: ['texto'] } },
        },
        messages: [{ role: 'user', content: `Revise esta mensagem:\n\n${text}` }],
      });
    } catch (err) {
      throw new HttpError(502, `Não foi possível corrigir agora: ${err instanceof Error ? err.message : 'erro na IA'}`);
    }
    if (res.stop_reason === 'refusal') throw new HttpError(422, 'A IA não revisou esta mensagem. Envie como está ou ajuste à mão.');
    const block = res.content.find((b) => b.type === 'text');
    let corrected = text;
    try {
      corrected = (JSON.parse(block && block.type === 'text' ? block.text : '{}') as { texto?: string }).texto?.trim() || text;
    } catch {
      throw new HttpError(502, 'A IA devolveu uma resposta inválida. Tente de novo.');
    }
    return { text: corrected, changed: corrected !== text };
  });
}
