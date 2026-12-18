import { CampaignStatus, NumberStatus, type Campaign } from '@prisma/client';
import { getSetting } from '../lib/settings.js';
import { prisma } from '../lib/prisma.js';
import { localDay } from '../lib/time.js';
import { dailyCap, inSendWindow } from './rules.js';

export interface CampaignBlockers {
  /** Nenhum número consegue enviar agora: a campanha está parada. */
  stopped: boolean;
  reasons: string[];
}

const DAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

function describeDays(days: number[]): string {
  const sorted = [...days].sort();
  const contiguous = sorted.every((d, i) => i === 0 || d === sorted[i - 1]! + 1);
  if (sorted.length > 2 && contiguous) return `${DAYS[sorted[0]!]} a ${DAYS[sorted.at(-1)!]}`;
  return sorted.map((d) => DAYS[d]).join(', ');
}

/**
 * Por que cada campanha em andamento não está enviando: número desconectado ou pausado,
 * limite do dia (aquecimento) ou fora do horário. Campanhas sem bloqueio não aparecem.
 */
export async function campaignBlockers(
  campaigns: (Pick<Campaign, 'id' | 'status' | 'timezone' | 'sendDays' | 'windowStart' | 'windowEnd'> & { numbers: { numberId: string }[] })[],
  now = new Date(),
): Promise<Map<string, CampaignBlockers>> {
  const out = new Map<string, CampaignBlockers>();
  const running = campaigns.filter((c) => c.status === CampaignStatus.RUNNING);
  if (!running.length) return out;

  const ids = [...new Set(running.flatMap((c) => c.numbers.map((n) => n.numberId)))];
  const [numbers, stats, antiBan] = await Promise.all([
    prisma.waNumber.findMany({ where: { id: { in: ids } } }),
    prisma.numberDailyStat.findMany({ where: { numberId: { in: ids }, date: localDay(now) }, select: { numberId: true, campaignSent: true } }),
    getSetting('antiBan'),
  ]);
  const sentToday = new Map(stats.map((s) => [s.numberId, s.campaignSent]));

  // Motivo de cada número (null = pode enviar).
  const numberReason = new Map<string, string | null>();
  for (const n of numbers) {
    let reason: string | null = null;
    if (n.deletedAt) reason = `${n.nickname} foi removido: abra a campanha e use Trocar números`;
    else if (n.status === NumberStatus.SUSPECT) reason = `${n.nickname} pausado automaticamente${n.pauseReason ? `: ${n.pauseReason}` : ''} (libere em Números)`;
    else if (n.status === NumberStatus.BANNED) reason = `${n.nickname} recusado pelo WhatsApp (banido ou restrito)`;
    else if (n.status !== NumberStatus.CONNECTED) reason = `${n.nickname} desconectado: conecte de novo em Números`;
    else if (!n.campaignEnabled) reason = `${n.nickname} está com os disparos de campanha desligados`;
    else {
      const cap = dailyCap(n, antiBan, now);
      const sent = sentToday.get(n.id) ?? 0;
      if (sent >= cap) reason = `${n.nickname} atingiu o limite de hoje (${sent}/${cap}${n.warmupEnabled && cap < n.dailyLimit ? ', aquecimento' : ''}); volta amanhã`;
    }
    numberReason.set(n.id, reason);
  }

  for (const c of running) {
    const reasons: string[] = [];
    const window = inSendWindow(c, now);
    if (!window) reasons.push(`Fora do horário de envio (${describeDays(c.sendDays)}, ${c.windowStart}–${c.windowEnd})`);
    if (!c.numbers.length) reasons.push('Nenhum número escolhido para enviar');
    const perNumber = c.numbers.map((n) => numberReason.get(n.numberId) ?? null);
    for (const r of perNumber) if (r) reasons.push(r);
    const stopped = !window || !c.numbers.length || perNumber.every(Boolean);
    if (reasons.length) out.set(c.id, { stopped, reasons });
  }
  return out;
}

/** Números que estavam disparando (campanha em andamento) e caíram: para o aviso no painel. */
export async function droppedCampaignNumbers(): Promise<{ id: string; nickname: string; status: NumberStatus; reason: string | null; campaigns: string[] }[]> {
  const rows = await prisma.waNumber.findMany({
    where: {
      deletedAt: null,
      status: { in: [NumberStatus.DISCONNECTED, NumberStatus.BANNED, NumberStatus.SUSPECT, NumberStatus.CONNECTING, NumberStatus.QR_PENDING] },
      campaigns: { some: { campaign: { status: CampaignStatus.RUNNING } } },
    },
    select: { id: true, nickname: true, status: true, statusReason: true, campaigns: { where: { campaign: { status: CampaignStatus.RUNNING } }, select: { campaign: { select: { name: true } } } } },
    orderBy: { nickname: 'asc' },
  });
  return rows.map((r) => ({ id: r.id, nickname: r.nickname, status: r.status, reason: r.statusReason, campaigns: r.campaigns.map((c) => c.campaign.name) }));
}
