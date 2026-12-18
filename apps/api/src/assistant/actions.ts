import { AiStatus, CampaignStatus, NumberStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { audit } from '../lib/audit.js';
import { publishEvent } from '../lib/events.js';
import { prisma } from '../lib/prisma.js';
import { sdrQueue } from '../lib/queues.js';
import { redis } from '../lib/redis.js';
import { getSetting } from '../lib/settings.js';
import { zonedTime } from '../sdr/slots.js';

export type ActionTool = 'pausar_campanha' | 'retomar_campanha' | 'trocar_numeros_campanha' | 'ia_conversa' | 'agendar_followup' | 'liberar_numero';

interface Pending {
  userId: string;
  tool: ActionTool;
  input: Record<string, unknown>;
  summary: string;
}

const TTL_S = 30 * 60;
const key = (id: string) => `assistant:action:${id}`;

/** Guarda a ação proposta pelo assistente: só roda quando a mesma pessoa confirmar (30 min). */
export async function proposeAction(userId: string, tool: ActionTool, input: Record<string, unknown>, summary: string): Promise<string> {
  const id = randomUUID();
  await redis.set(key(id), JSON.stringify({ userId, tool, input, summary } satisfies Pending), 'EX', TTL_S);
  return id;
}

export async function cancelAction(id: string, userId: string): Promise<void> {
  const raw = await redis.get(key(id));
  if (raw && (JSON.parse(raw) as Pending).userId === userId) await redis.del(key(id));
}

export class ActionError extends Error {}

/** Executa a ação confirmada. Confere tudo de novo: o sistema pode ter mudado desde a proposta. */
export async function confirmAction(id: string, userId: string, ip?: string): Promise<string> {
  const raw = await redis.getdel(key(id));
  if (!raw) throw new ActionError('Esta ação expirou ou já foi feita. Peça de novo ao assistente.');
  const p = JSON.parse(raw) as Pending;
  if (p.userId !== userId) throw new ActionError('Só quem pediu a ação pode confirmá-la.');
  const input = p.input;
  let entity = 'Campaign';
  let entityId = String(input.campanha_id ?? input.conversa_id ?? input.numero_id ?? '');

  switch (p.tool) {
    case 'pausar_campanha': {
      const { count } = await prisma.campaign.updateMany({ where: { id: entityId, status: { in: [CampaignStatus.RUNNING, CampaignStatus.SCHEDULED] } }, data: { status: CampaignStatus.PAUSED } });
      if (!count) throw new ActionError('A campanha não está mais em andamento nem agendada.');
      await publishEvent({ type: 'campaign.updated', payload: { campaignId: entityId } });
      break;
    }
    case 'retomar_campanha': {
      const c = await prisma.campaign.findUnique({ where: { id: entityId } });
      if (!c || c.status !== CampaignStatus.PAUSED) throw new ActionError('A campanha não está pausada.');
      await prisma.campaign.update({ where: { id: entityId }, data: { status: c.startedAt ? CampaignStatus.RUNNING : CampaignStatus.SCHEDULED } });
      await publishEvent({ type: 'campaign.updated', payload: { campaignId: entityId } });
      break;
    }
    case 'trocar_numeros_campanha': {
      const ids = [...new Set(input.numero_ids as string[])];
      const c = await prisma.campaign.findUnique({ where: { id: entityId }, select: { status: true } });
      if (!c || !['SCHEDULED', 'RUNNING', 'PAUSED'].includes(c.status)) throw new ActionError('A campanha não está mais agendada, em andamento ou pausada.');
      const valid = await prisma.waNumber.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true } });
      if (valid.length !== ids.length) throw new ActionError('Algum número não existe mais.');
      await prisma.campaign.update({ where: { id: entityId }, data: { numbers: { deleteMany: {}, create: valid.map((n) => ({ numberId: n.id })) } } });
      await publishEvent({ type: 'campaign.updated', payload: { campaignId: entityId } });
      break;
    }
    case 'ia_conversa': {
      entity = 'Conversation';
      const conv = await prisma.conversation.findUnique({ where: { id: entityId }, select: { id: true, numberId: true, isGroup: true } });
      if (!conv || conv.isGroup) throw new ActionError('Conversa não encontrada.');
      const acao = String(input.acao);
      if (acao === 'ligar') {
        await prisma.conversation.update({ where: { id: entityId }, data: { aiStatus: AiStatus.ACTIVE, automationPausedAt: null } });
        await prisma.sdrLead.upsert({ where: { conversationId: entityId }, create: { conversationId: entityId }, update: {} });
        const last = await prisma.message.findFirst({ where: { conversationId: entityId, type: { not: 'REACTION' } }, orderBy: { timestamp: 'desc' } });
        const cfg = await getSetting('sdr');
        if (cfg.enabled && last && !last.fromMe && Date.now() - last.timestamp.getTime() < 24 * 3_600_000) {
          await sdrQueue.add('reply', { kind: 'reply', conversationId: entityId, triggerAt: last.timestamp.getTime() }, { jobId: `reply-${entityId}-${last.timestamp.getTime()}-manual`, delay: 3_000 });
        }
      } else if (acao === 'pausar') {
        await prisma.conversation.update({ where: { id: entityId }, data: { automationPausedAt: new Date() } });
      } else {
        await prisma.conversation.update({ where: { id: entityId }, data: { aiStatus: AiStatus.OFF } });
        await prisma.sdrLead.updateMany({ where: { conversationId: entityId }, data: { nextFollowUpAt: null } });
      }
      const type = { ligar: 'sdr_activate', pausar: 'sdr_pause', desligar: 'sdr_stop' }[acao] ?? 'sdr_stop';
      await prisma.conversationEvent.create({ data: { conversationId: entityId, userId, type } });
      await publishEvent({ type: 'conversation.updated', numberId: conv.numberId, payload: { conversationId: entityId } });
      break;
    }
    case 'agendar_followup': {
      entity = 'SdrLead';
      const hours = await getSetting('businessHours');
      const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(String(input.quando));
      if (!m) throw new ActionError('Data inválida.');
      const when = zonedTime(hours.timezone, Number(m[1]), Number(m[2]), Number(m[3]), `${m[4]}:${m[5]}`);
      const ids = input.conversa_ids as string[];
      const convs = await prisma.conversation.findMany({ where: { id: { in: ids }, aiStatus: AiStatus.ACTIVE }, select: { id: true } });
      for (const c of convs) {
        await prisma.sdrLead.upsert({ where: { conversationId: c.id }, create: { conversationId: c.id, nextFollowUpAt: when }, update: { nextFollowUpAt: when } });
      }
      entityId = `${convs.length} conversa(s)`;
      break;
    }
    case 'liberar_numero': {
      entity = 'WaNumber';
      const n = await prisma.waNumber.findFirst({ where: { id: entityId, deletedAt: null } });
      if (!n || n.status !== NumberStatus.SUSPECT) throw new ActionError('O número não está mais pausado.');
      const number = await prisma.waNumber.update({
        where: { id: entityId },
        data: { status: NumberStatus.CONNECTED, pauseReason: null, statusReason: null, consecutiveFailures: 0, resumedAt: new Date(), nextSendAt: null },
      });
      await publishEvent({ type: 'number.status', numberId: entityId, payload: { status: number.status, phone: number.phone, reason: null } });
      break;
    }
  }
  await audit({ userId, action: `assistant.${p.tool}`, entity, entityId, meta: { summary: p.summary, input: input as object }, ip });
  return `Feito: ${p.summary}.`;
}
