import { AiStatus, LeadStage } from '@prisma/client';
import { inSendWindow } from '../campaigns/rules.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { sdrQueue } from '../lib/queues.js';
import { getSetting } from '../lib/settings.js';
import { hasApiKey } from './model.js';
import { localDate } from './slots.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

const sameDay = (tz: string, a: Date, b: Date) => {
  const x = localDate(tz, a);
  const y = localDate(tz, b);
  return x.y === y.y && x.m === y.m && x.d === y.d;
};

/**
 * Roda a cada minuto no worker: enfileira follow-ups vencidos (só no horário de atendimento,
 * espaçados entre si) e lembretes de reunião (véspera e no dia). Ids fixos evitam repetição.
 */
export async function sdrTick(now = new Date(), random: () => number = Math.random): Promise<{ followups: number; reminders: number }> {
  const cfg = await getSetting('sdr');
  if (!cfg.enabled || !hasApiKey()) return { followups: 0, reminders: 0 };
  const hours = await getSetting('businessHours');
  const tz = hours.timezone;
  // Follow-ups e lembretes de véspera: janela própria (SDR (IA) → Follow-up), no fuso do sistema.
  const open = inSendWindow({ timezone: tz, sendDays: cfg.followUpWeekdays, windowStart: cfg.followUpStart, windowEnd: cfg.followUpEnd }, now);
  const activeConv = { aiStatus: AiStatus.ACTIVE, automationPausedAt: null };
  let followups = 0;
  let reminders = 0;

  if (open) {
    const due = await prisma.sdrLead.findMany({
      where: { nextFollowUpAt: { lte: now }, stage: { notIn: [LeadStage.AGENDADO, LeadStage.ENCERRADO] }, conversation: activeConv },
      orderBy: { nextFollowUpAt: 'asc' },
      take: 30,
    });
    let delay = 0;
    for (const lead of due) {
      await sdrQueue.add('followup', { kind: 'followup', conversationId: lead.conversationId }, { jobId: `followup-${lead.id}-${lead.nextFollowUpAt!.getTime()}`, delay });
      // Vários follow-ups vencidos ao mesmo tempo saem espaçados, como numa campanha.
      delay += Math.round((40 + random() * 80) * 1000);
      followups++;
    }
  }

  const meetings = await prisma.sdrLead.findMany({
    where: { stage: LeadStage.AGENDADO, meetingStart: { gt: now, lt: new Date(now.getTime() + 2 * DAY) }, conversation: activeConv, OR: [{ remindedDayBefore: false }, { remindedSameDay: false }] },
  });
  for (const m of meetings) {
    const start = m.meetingStart!;
    const untilMs = start.getTime() - now.getTime();
    if (!m.remindedDayBefore && open && sameDay(tz, start, new Date(now.getTime() + DAY)) && untilMs > 3 * HOUR) {
      await sdrQueue.add('reminder', { kind: 'reminder', conversationId: m.conversationId, when: 'vespera' }, { jobId: `reminder-${m.id}-vespera-${start.getTime()}` });
      reminders++;
    } else if (!m.remindedSameDay && sameDay(tz, start, now) && untilMs <= 2 * HOUR && untilMs > 15 * 60_000) {
      await sdrQueue.add('reminder', { kind: 'reminder', conversationId: m.conversationId, when: 'dia' }, { jobId: `reminder-${m.id}-dia-${start.getTime()}` });
      reminders++;
    }
  }
  const catchUp = await queueMissedReplies(now, cfg.replyDelaySeconds);
  if (followups || reminders || catchUp) logger.info({ followups, reminders, catchUp }, 'IA do SDR: tarefas agendadas');
  return { followups, reminders };
}

/**
 * Rede de segurança: lead que escreveu e ficou sem resposta (worker reiniciado, PC desligado,
 * número caiu, erro da API esgotou as tentativas). Responde a última mensagem das últimas 24 h
 * se nenhuma execução da IA aconteceu depois dela.
 */
export async function queueMissedReplies(now: Date, replyDelaySeconds: number): Promise<number> {
  const convs = await prisma.conversation.findMany({
    where: {
      aiStatus: AiStatus.ACTIVE,
      automationPausedAt: null,
      isGroup: false,
      lastMessageFromMe: false,
      lastMessageAt: { gte: new Date(now.getTime() - DAY), lte: new Date(now.getTime() - (replyDelaySeconds + 180) * 1000) },
      OR: [{ contactId: null }, { contact: { optedOutAt: null } }],
    },
    select: { id: true },
    take: 20,
  });
  let queued = 0;
  for (const c of convs) {
    const last = await prisma.message.findFirst({ where: { conversationId: c.id, type: { not: 'REACTION' } }, orderBy: { timestamp: 'desc' }, select: { fromMe: true, timestamp: true } });
    if (!last || last.fromMe) continue;
    const ran = await prisma.sdrRun.findFirst({ where: { conversationId: c.id, createdAt: { gt: last.timestamp } }, select: { id: true } });
    if (ran) continue;
    const triggerAt = last.timestamp.getTime();
    // A resposta original ainda pode estar na fila (aguardando ou em nova tentativa): não duplica.
    const original = await sdrQueue.getJob(`reply-${c.id}-${triggerAt}`);
    if (original && !['completed', 'failed', 'unknown'].includes(await original.getState())) continue;
    await sdrQueue.add('reply', { kind: 'reply', conversationId: c.id, triggerAt }, { jobId: `reply-${c.id}-${triggerAt}-catchup`, delay: queued * 20_000 });
    queued++;
  }
  return queued;
}
