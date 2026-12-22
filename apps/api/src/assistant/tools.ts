import { AiStatus, CampaignStatus, LeadStage, LeadTemperature, NumberStatus, type Prisma } from '@prisma/client';
import type Anthropic from '@anthropic-ai/sdk';
import { campaignStats } from '../campaigns/audience.js';
import { campaignBlockers } from '../campaigns/blockers.js';
import { dailyCap } from '../campaigns/rules.js';
import { prisma } from '../lib/prisma.js';
import { getSetting } from '../lib/settings.js';
import { localDay } from '../lib/time.js';
import { localDate, zonedTime } from '../sdr/slots.js';
import { proposeAction, type ActionTool } from './actions.js';

const DAY = 86_400_000;

export interface AssistantContext {
  userId: string;
  timezone: string;
  now: Date;
  /** Ações propostas nesta resposta (o usuário confirma pela tela). */
  proposals: { id: string; summary: string }[];
}

type Tool = Anthropic.Beta.BetaTool;
const obj = (properties: Record<string, unknown>, required: string[] = []): Tool['input_schema'] => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const date = (description: string) => ({ type: 'string', description: `${description} (AAAA-MM-DD)`, pattern: '^\\d{4}-\\d{2}-\\d{2}$' });

export const ASSISTANT_TOOLS: Tool[] = [
  // ── Consulta ──
  { name: 'visao_geral', description: 'Retrato do sistema agora: números (status e envios de hoje), campanhas em andamento e por que alguma está parada, funil da IA SDR, reuniões dos próximos 7 dias, follow-ups de hoje e amanhã, conversas abertas e aguardando atendente.', input_schema: obj({}) },
  { name: 'listar_numeros', description: 'Todos os números de WhatsApp: status, motivo, aquecimento, limite e envios de campanha hoje, próximo envio.', input_schema: obj({}) },
  {
    name: 'listar_campanhas',
    description: 'Campanhas com estatísticas (enviadas, entregues, lidas, respostas, descadastros, falhas), números de envio e motivo de parada.',
    input_schema: obj({ status: { type: 'string', enum: ['DRAFT', 'SCHEDULED', 'RUNNING', 'PAUSED', 'COMPLETED', 'CANCELED'], description: 'Filtrar por status' }, busca: str('Parte do nome da campanha') }),
  },
  {
    name: 'relatorio_periodo',
    description: 'Relatório de um período (datas inclusivas, no fuso do sistema): mensagens por número e por dia (enviadas, de campanha, recebidas, entregues, lidas, falhas), envios e respostas por campanha, descadastros, leads novos da IA, reuniões marcadas no período e execuções da IA.',
    input_schema: obj({ de: date('Primeiro dia'), ate: date('Último dia') }, ['de', 'ate']),
  },
  {
    name: 'listar_leads',
    description: 'Leads atendidos pela IA SDR (ficha), com filtros. Traz contato, empresa, número, etapa, temperatura, dados da ficha, próximo follow-up e reunião.',
    input_schema: obj({
      etapa: { type: 'string', enum: Object.values(LeadStage) },
      temperatura: { type: 'string', enum: Object.values(LeadTemperature) },
      com_reuniao: { type: 'boolean', description: 'true: só com reunião marcada; false: só sem reunião' },
      busca: str('Nome, empresa ou telefone'),
      limite: { type: 'integer', minimum: 1, maximum: 100, description: 'Padrão 30' },
    }),
  },
  { name: 'reunioes', description: 'Reuniões marcadas pela IA num período (padrão: hoje até 14 dias à frente), com consultor, lead e link.', input_schema: obj({ de: date('Primeiro dia'), ate: date('Último dia') }) },
  { name: 'followups', description: 'Follow-ups agendados pela IA nos próximos dias: quantidade por dia e os primeiros leads de cada dia.', input_schema: obj({ dias: { type: 'integer', minimum: 1, maximum: 30, description: 'Padrão 7' } }) },
  {
    name: 'buscar_conversa',
    description: 'Procura contatos por nome, empresa ou telefone e traz as conversas (número, status, IA) com as últimas mensagens.',
    input_schema: obj({ busca: str('Nome, empresa ou telefone (só dígitos serve)'), mensagens: { type: 'integer', minimum: 1, maximum: 40, description: 'Últimas mensagens por conversa (padrão 15)' } }, ['busca']),
  },
  // ── Ações (só viram proposta: o usuário confirma na tela) ──
  { name: 'pausar_campanha', description: 'PROPÕE pausar uma campanha em andamento ou agendada. Só executa depois que o usuário confirmar na tela.', input_schema: obj({ campanha_id: str('id da campanha (de listar_campanhas)') }, ['campanha_id']) },
  { name: 'retomar_campanha', description: 'PROPÕE retomar uma campanha pausada. Só executa depois da confirmação.', input_schema: obj({ campanha_id: str('id da campanha') }, ['campanha_id']) },
  {
    name: 'trocar_numeros_campanha',
    description: 'PROPÕE trocar os números que disparam uma campanha agendada, em andamento ou pausada (lista completa dos números que devem ficar). Só executa depois da confirmação.',
    input_schema: obj({ campanha_id: str('id da campanha'), numero_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10, description: 'ids dos números (de listar_numeros)' } }, ['campanha_id', 'numero_ids']),
  },
  {
    name: 'ia_conversa',
    description: 'PROPÕE ligar, pausar (humano assume) ou desligar a IA SDR numa conversa. Só executa depois da confirmação.',
    input_schema: obj({ conversa_id: str('id da conversa (de buscar_conversa ou listar_leads)'), acao: { type: 'string', enum: ['ligar', 'pausar', 'desligar'] } }, ['conversa_id', 'acao']),
  },
  {
    name: 'agendar_followup',
    description: 'PROPÕE marcar a data/hora do próximo follow-up da IA para uma ou mais conversas (a IA precisa estar ligada nelas). Só executa depois da confirmação.',
    input_schema: obj({ conversa_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 }, quando: str('Data e hora local, AAAA-MM-DDTHH:MM') }, ['conversa_ids', 'quando']),
  },
  { name: 'liberar_numero', description: 'PROPÕE liberar para disparos um número pausado automaticamente (status SUSPECT). Avise do risco. Só executa depois da confirmação.', input_schema: obj({ numero_id: str('id do número') }, ['numero_id']) },
];

const ACTION_TOOLS = new Set<string>(['pausar_campanha', 'retomar_campanha', 'trocar_numeros_campanha', 'ia_conversa', 'agendar_followup', 'liberar_numero']);

const fmt = (tz: string, d: Date | null | undefined) =>
  d ? new Intl.DateTimeFormat('pt-BR', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d) : null;

function dayRange(tz: string, de: string, ate: string): { from: Date; to: Date; statFrom: Date; statTo: Date } {
  const [y1, m1, d1] = de.split('-').map(Number) as [number, number, number];
  const [y2, m2, d2] = ate.split('-').map(Number) as [number, number, number];
  const from = zonedTime(tz, y1, m1, d1, '00:00');
  const to = new Date(zonedTime(tz, y2, m2, d2, '00:00').getTime() + DAY);
  return { from, to, statFrom: new Date(`${de}T00:00:00.000Z`), statTo: new Date(`${ate}T00:00:00.000Z`) };
}

const isoDay = (tz: string, at: Date) => {
  const l = localDate(tz, at);
  return `${l.y}-${String(l.m).padStart(2, '0')}-${String(l.d).padStart(2, '0')}`;
};

function contactLabel(c: { name: string | null; pushName: string | null; company: string | null; phone: string } | null) {
  if (!c) return null;
  return { nome: c.name ?? c.pushName, empresa: c.company, telefone: c.phone };
}

async function numbersInfo(ctx: AssistantContext) {
  const [numbers, stats, antiBan] = await Promise.all([
    prisma.waNumber.findMany({ where: { deletedAt: null }, orderBy: { nickname: 'asc' } }),
    prisma.numberDailyStat.findMany({ where: { date: localDay(ctx.now) } }),
    getSetting('antiBan'),
  ]);
  const today = new Map(stats.map((s) => [s.numberId, s]));
  return numbers.map((n) => {
    const s = today.get(n.id);
    return {
      id: n.id,
      apelido: n.nickname,
      telefone: n.phone,
      status: n.status,
      motivo: n.statusReason ?? n.pauseReason,
      disparos_ligados: n.campaignEnabled,
      aquecimento: n.warmupEnabled,
      aquecimento_desde: fmt(ctx.timezone, n.warmupStartedAt),
      limite_hoje: dailyCap(n, antiBan, ctx.now),
      limite_diario: n.dailyLimit,
      campanha_enviadas_hoje: s?.campaignSent ?? 0,
      enviadas_hoje: s?.sent ?? 0,
      recebidas_hoje: s?.received ?? 0,
      falhas_hoje: s?.failed ?? 0,
      proximo_envio: n.nextSendAt && n.nextSendAt > ctx.now ? fmt(ctx.timezone, n.nextSendAt) : null,
      ultima_conexao: fmt(ctx.timezone, n.lastConnectedAt),
    };
  });
}

async function campaignsInfo(where: Prisma.CampaignWhereInput) {
  const rows = await prisma.campaign.findMany({ where, orderBy: { createdAt: 'desc' }, take: 50, include: { numbers: { include: { number: { select: { nickname: true, deletedAt: true } } } } } });
  const [stats, blockers] = await Promise.all([campaignStats(rows.map((r) => r.id)), campaignBlockers(rows)]);
  return rows.map((c) => ({
    id: c.id,
    nome: c.name,
    status: c.status,
    criada: c.createdAt.toISOString(),
    janela: `${c.windowStart}–${c.windowEnd}, dias ${c.sendDays.join(',')} (0=dom)`,
    numeros: c.numbers.map((n) => (n.number.deletedAt ? `${n.number.nickname} (removido)` : n.number.nickname)),
    estatisticas: stats.get(c.id),
    parada: blockers.get(c.id) ?? null,
  }));
}

async function runRead(name: string, input: Record<string, unknown>, ctx: AssistantContext): Promise<unknown> {
  const tz = ctx.timezone;
  switch (name) {
    case 'visao_geral': {
      const tomorrowEnd = new Date(zonedTime(tz, ...((d) => [d.y, d.m, d.d] as const)(localDate(tz, new Date(ctx.now.getTime() + DAY))), '00:00').getTime() + DAY);
      const [numeros, campanhas, porEtapa, porTemp, reunioes, followups, abertas, aguardando, iaAtiva] = await Promise.all([
        numbersInfo(ctx),
        campaignsInfo({ status: { in: [CampaignStatus.RUNNING, CampaignStatus.SCHEDULED, CampaignStatus.PAUSED] } }),
        prisma.sdrLead.groupBy({ by: ['stage'], _count: true }),
        prisma.sdrLead.groupBy({ by: ['temperature'], _count: true }),
        prisma.sdrLead.count({ where: { meetingStart: { gte: ctx.now, lt: new Date(ctx.now.getTime() + 7 * DAY) } } }),
        prisma.sdrLead.count({ where: { nextFollowUpAt: { lt: tomorrowEnd }, conversation: { aiStatus: AiStatus.ACTIVE, automationPausedAt: null } } }),
        prisma.conversation.count({ where: { status: 'OPEN', isGroup: false } }),
        prisma.conversation.count({ where: { status: 'PENDING', isGroup: false } }),
        prisma.conversation.count({ where: { aiStatus: AiStatus.ACTIVE, automationPausedAt: null } }),
      ]);
      return {
        agora: fmt(tz, ctx.now),
        numeros,
        campanhas_ativas_ou_pausadas: campanhas,
        ia_sdr: {
          conversas_com_ia_ligada: iaAtiva,
          leads_por_etapa: Object.fromEntries(porEtapa.map((r) => [r.stage, r._count])),
          leads_por_temperatura: Object.fromEntries(porTemp.map((r) => [r.temperature ?? 'SEM', r._count])),
          reunioes_proximos_7_dias: reunioes,
          followups_ate_amanha: followups,
        },
        conversas: { abertas, aguardando_atendente: aguardando },
      };
    }
    case 'listar_numeros':
      return numbersInfo(ctx);
    case 'listar_campanhas': {
      const where: Prisma.CampaignWhereInput = {};
      if (typeof input.status === 'string') where.status = input.status as CampaignStatus;
      if (typeof input.busca === 'string' && input.busca.trim()) where.name = { contains: input.busca.trim(), mode: 'insensitive' };
      return campaignsInfo(where);
    }
    case 'relatorio_periodo': {
      const { from, to, statFrom, statTo } = dayRange(tz, String(input.de), String(input.ate));
      if (to.getTime() - from.getTime() > 93 * DAY) return { erro: 'Período máximo de 93 dias.' };
      const [stats, numbers, sentBy, repliedBy, optOut, newLeads, meetings, runs] = await Promise.all([
        prisma.numberDailyStat.findMany({ where: { date: { gte: statFrom, lte: statTo } }, orderBy: { date: 'asc' } }),
        prisma.waNumber.findMany({ select: { id: true, nickname: true, deletedAt: true } }),
        prisma.campaignRecipient.groupBy({ by: ['campaignId'], where: { sentAt: { gte: from, lt: to } }, _count: true }),
        prisma.campaignRecipient.groupBy({ by: ['campaignId'], where: { repliedAt: { gte: from, lt: to } }, _count: true }),
        prisma.campaignRecipient.count({ where: { optedOutAt: { gte: from, lt: to } } }),
        prisma.sdrLead.count({ where: { createdAt: { gte: from, lt: to } } }),
        prisma.sdrLead.findMany({ where: { stage: LeadStage.AGENDADO, updatedAt: { gte: from, lt: to } }, select: { meetingStart: true, consultantName: true } }),
        prisma.sdrRun.groupBy({ by: ['status'], where: { createdAt: { gte: from, lt: to } }, _count: true, _sum: { inputTokens: true, outputTokens: true } }),
      ]);
      const nick = new Map(numbers.map((n) => [n.id, n.deletedAt ? `${n.nickname} (removido)` : n.nickname]));
      const campaignIds = [...new Set([...sentBy, ...repliedBy].map((r) => r.campaignId))];
      const names = new Map((await prisma.campaign.findMany({ where: { id: { in: campaignIds } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
      const perNumber: Record<string, Record<string, number>> = {};
      const perDay: Record<string, Record<string, number>> = {};
      for (const s of stats) {
        const add = (bucket: Record<string, number>) => {
          for (const k of ['sent', 'campaignSent', 'received', 'delivered', 'read', 'failed'] as const) bucket[k] = (bucket[k] ?? 0) + s[k];
        };
        add((perNumber[nick.get(s.numberId) ?? s.numberId] ??= {}));
        add((perDay[s.date.toISOString().slice(0, 10)] ??= {}));
      }
      return {
        periodo: `${input.de} a ${input.ate}`,
        legenda: 'sent=todas enviadas, campaignSent=de campanha, received=recebidas, delivered=entregues, read=lidas, failed=falhas',
        por_numero: perNumber,
        por_dia: perDay,
        campanhas: campaignIds.map((id) => ({ campanha: names.get(id) ?? id, enviadas: sentBy.find((r) => r.campaignId === id)?._count ?? 0, respostas: repliedBy.find((r) => r.campaignId === id)?._count ?? 0 })),
        descadastros: optOut,
        ia_sdr: {
          leads_novos: newLeads,
          reunioes_marcadas_no_periodo: meetings.length,
          execucoes: Object.fromEntries(runs.map((r) => [r.status, r._count])),
          tokens: runs.reduce((a, r) => ({ entrada: a.entrada + (r._sum.inputTokens ?? 0), saida: a.saida + (r._sum.outputTokens ?? 0) }), { entrada: 0, saida: 0 }),
        },
      };
    }
    case 'listar_leads': {
      const where: Prisma.SdrLeadWhereInput = {};
      if (typeof input.etapa === 'string') where.stage = input.etapa as LeadStage;
      if (typeof input.temperatura === 'string') where.temperature = input.temperatura as LeadTemperature;
      if (input.com_reuniao === true) where.meetingStart = { not: null };
      if (input.com_reuniao === false) where.meetingStart = null;
      const busca = typeof input.busca === 'string' ? input.busca.trim() : '';
      if (busca) {
        const digits = busca.replace(/\D/g, '');
        where.conversation = {
          contact: {
            OR: [{ name: { contains: busca, mode: 'insensitive' } }, { company: { contains: busca, mode: 'insensitive' } }, { pushName: { contains: busca, mode: 'insensitive' } }, ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : [])],
          },
        };
      }
      const limit = Math.min(100, Number(input.limite) || 30);
      const [total, rows] = await Promise.all([
        prisma.sdrLead.count({ where }),
        prisma.sdrLead.findMany({ where, orderBy: { updatedAt: 'desc' }, take: limit, include: { conversation: { include: { contact: true, number: { select: { nickname: true } } } } } }),
      ]);
      return {
        total,
        mostrando: rows.length,
        leads: rows.map((l) => ({
          conversa_id: l.conversationId,
          contato: contactLabel(l.conversation.contact),
          numero: l.conversation.number.nickname,
          ia: l.conversation.automationPausedAt ? 'pausada (humano)' : l.conversation.aiStatus,
          etapa: l.stage,
          temperatura: l.temperature,
          ficha: { cargo: l.cargo, produto: l.produto, estados: l.estados, porte: l.porte, experiencia: l.experiencia, dor: l.dor, objecoes: l.objecoes, email: l.email, proximo_passo: l.proximoPasso, motivo: l.motivo },
          followups_enviados: l.followUpCount,
          proximo_followup: fmt(tz, l.nextFollowUpAt),
          reuniao: l.meetingStart ? { inicio: fmt(tz, l.meetingStart), consultor: l.consultantName, link: l.meetingLink } : null,
          atualizado: fmt(tz, l.updatedAt),
        })),
      };
    }
    case 'reunioes': {
      const de = typeof input.de === 'string' ? input.de : isoDay(tz, ctx.now);
      const ate = typeof input.ate === 'string' ? input.ate : isoDay(tz, new Date(ctx.now.getTime() + 14 * DAY));
      const { from, to } = dayRange(tz, de, ate);
      const rows = await prisma.sdrLead.findMany({ where: { meetingStart: { gte: from, lt: to } }, orderBy: { meetingStart: 'asc' }, include: { conversation: { include: { contact: true } } } });
      return { periodo: `${de} a ${ate}`, total: rows.length, reunioes: rows.map((l) => ({ inicio: fmt(tz, l.meetingStart), consultor: l.consultantName, lead: contactLabel(l.conversation.contact), link: l.meetingLink, conversa_id: l.conversationId })) };
    }
    case 'followups': {
      const days = Math.min(30, Number(input.dias) || 7);
      const rows = await prisma.sdrLead.findMany({
        where: { nextFollowUpAt: { not: null, lt: new Date(ctx.now.getTime() + days * DAY) }, stage: { notIn: [LeadStage.AGENDADO, LeadStage.ENCERRADO] }, conversation: { aiStatus: AiStatus.ACTIVE, automationPausedAt: null } },
        orderBy: { nextFollowUpAt: 'asc' },
        include: { conversation: { include: { contact: true } } },
      });
      const byDay: Record<string, { total: number; exemplos: unknown[] }> = {};
      for (const l of rows) {
        const key = l.nextFollowUpAt! < ctx.now ? 'vencidos (saem na próxima janela de follow-up)' : isoDay(tz, l.nextFollowUpAt!);
        const b = (byDay[key] ??= { total: 0, exemplos: [] });
        b.total++;
        if (b.exemplos.length < 10) b.exemplos.push({ conversa_id: l.conversationId, contato: contactLabel(l.conversation.contact), followup_numero: l.followUpCount + 1, quando: fmt(tz, l.nextFollowUpAt) });
      }
      const sdr = await getSetting('sdr');
      return { janela_dos_followups: `${sdr.followUpStart}–${sdr.followUpEnd}, dias ${sdr.followUpWeekdays.join(',')} (0=dom)`, total: rows.length, por_dia: byDay };
    }
    case 'buscar_conversa': {
      const busca = String(input.busca ?? '').trim();
      const digits = busca.replace(/\D/g, '');
      if (busca.length < 2) return { erro: 'Busca muito curta.' };
      const contacts = await prisma.contact.findMany({
        where: { OR: [{ name: { contains: busca, mode: 'insensitive' } }, { company: { contains: busca, mode: 'insensitive' } }, { pushName: { contains: busca, mode: 'insensitive' } }, ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : [])] },
        take: 5,
        include: { conversations: { include: { number: { select: { nickname: true } }, sdrLead: true }, orderBy: { lastMessageAt: 'desc' }, take: 3 } },
      });
      const n = Math.min(40, Number(input.mensagens) || 15);
      const out = [];
      for (const c of contacts) {
        const conversas = [];
        for (const conv of c.conversations) {
          const msgs = (await prisma.message.findMany({ where: { conversationId: conv.id, type: { not: 'REACTION' } }, orderBy: { timestamp: 'desc' }, take: n })).reverse();
          conversas.push({
            conversa_id: conv.id,
            numero: conv.number.nickname,
            status: conv.status,
            ia: conv.automationPausedAt ? 'pausada (humano)' : conv.aiStatus,
            etapa: conv.sdrLead?.stage ?? null,
            temperatura: conv.sdrLead?.temperature ?? null,
            mensagens: msgs.map((m) => ({ quando: fmt(tz, m.timestamp), de: m.fromMe ? (m.source === 'AI' ? 'IA' : m.source === 'CAMPAIGN' ? 'campanha' : 'nós') : 'lead', texto: m.text ?? `[${m.type}]` })),
          });
        }
        out.push({ contato: contactLabel(c), descadastrado: Boolean(c.optedOutAt), conversas });
      }
      return { encontrados: out.length, resultados: out };
    }
  }
  return { erro: `Ferramenta desconhecida: ${name}` };
}

/** Descrição legível da ação, já conferindo se ela faz sentido (o que vai aparecer no botão Confirmar). */
async function describeAction(name: ActionTool, input: Record<string, unknown>, ctx: AssistantContext): Promise<string> {
  switch (name) {
    case 'pausar_campanha':
    case 'retomar_campanha': {
      const c = await prisma.campaign.findUnique({ where: { id: String(input.campanha_id) }, select: { name: true, status: true } });
      if (!c) throw new Error('Campanha não encontrada.');
      if (name === 'pausar_campanha' && !['RUNNING', 'SCHEDULED'].includes(c.status)) throw new Error(`A campanha está ${c.status}; só dá para pausar em andamento ou agendada.`);
      if (name === 'retomar_campanha' && c.status !== 'PAUSED') throw new Error(`A campanha está ${c.status}; só dá para retomar pausada.`);
      return `${name === 'pausar_campanha' ? 'Pausar' : 'Retomar'} a campanha “${c.name}”`;
    }
    case 'trocar_numeros_campanha': {
      const c = await prisma.campaign.findUnique({ where: { id: String(input.campanha_id) }, select: { name: true, status: true } });
      if (!c) throw new Error('Campanha não encontrada.');
      if (!['SCHEDULED', 'RUNNING', 'PAUSED'].includes(c.status)) throw new Error('Só dá para trocar números de campanha agendada, em andamento ou pausada.');
      const ids = (input.numero_ids as string[]) ?? [];
      const nums = await prisma.waNumber.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { nickname: true } });
      if (nums.length !== new Set(ids).size) throw new Error('Algum número informado não existe.');
      return `Campanha “${c.name}” passa a disparar por: ${nums.map((n) => n.nickname).join(', ')}`;
    }
    case 'ia_conversa': {
      const conv = await prisma.conversation.findUnique({ where: { id: String(input.conversa_id) }, include: { contact: true } });
      if (!conv) throw new Error('Conversa não encontrada.');
      if (conv.isGroup) throw new Error('A IA não atende grupos.');
      const who = conv.contact?.name ?? conv.contact?.pushName ?? conv.contact?.phone ?? conv.title ?? 'contato';
      const verb = { ligar: 'Ligar', pausar: 'Pausar (humano assume)', desligar: 'Desligar' }[String(input.acao) as 'ligar'];
      return `${verb} a IA na conversa com ${who}`;
    }
    case 'agendar_followup': {
      const ids = (input.conversa_ids as string[]) ?? [];
      const when = parseLocal(ctx.timezone, String(input.quando));
      if (!when) throw new Error('Data inválida: use AAAA-MM-DDTHH:MM.');
      if (when < ctx.now) throw new Error('A data do follow-up já passou.');
      const ok = await prisma.conversation.count({ where: { id: { in: ids }, aiStatus: AiStatus.ACTIVE } });
      if (!ok) throw new Error('Nenhuma dessas conversas está com a IA ligada.');
      return `Agendar follow-up da IA para ${ok} conversa(s) em ${fmt(ctx.timezone, when)}${ok < ids.length ? ` (${ids.length - ok} sem IA ligada ficam de fora)` : ''}`;
    }
    case 'liberar_numero': {
      const n = await prisma.waNumber.findFirst({ where: { id: String(input.numero_id), deletedAt: null } });
      if (!n) throw new Error('Número não encontrado.');
      if (n.status !== NumberStatus.SUSPECT) throw new Error('Este número não está pausado.');
      return `Liberar ${n.nickname} para disparar de novo (pausado por: ${n.pauseReason ?? 'motivo não informado'})`;
    }
  }
}

export function parseLocal(tz: string, s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  return zonedTime(tz, Number(m[1]), Number(m[2]), Number(m[3]), `${m[4]}:${m[5]}`);
}

const MAX_RESULT = 30_000;

export async function runAssistantTool(name: string, input: unknown, ctx: AssistantContext): Promise<{ text: string; isError: boolean }> {
  const args = (input ?? {}) as Record<string, unknown>;
  try {
    if (ACTION_TOOLS.has(name)) {
      const summary = await describeAction(name as ActionTool, args, ctx);
      const id = await proposeAction(ctx.userId, name as ActionTool, args, summary);
      ctx.proposals.push({ id, summary });
      return { text: `Proposta registrada: "${summary}". Ainda NÃO foi feita: o usuário confirma no botão Confirmar abaixo da sua resposta. Diga isso a ele.`, isError: false };
    }
    let text = JSON.stringify(await runRead(name, args, ctx));
    if (text.length > MAX_RESULT) text = `${text.slice(0, MAX_RESULT)}… [cortado: refine o filtro]`;
    return { text, isError: false };
  } catch (err) {
    return { text: err instanceof Error ? err.message : String(err), isError: true };
  }
}
