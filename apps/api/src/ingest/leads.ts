import { ImportStatus, NumberStatus } from '@prisma/client';
import { z } from 'zod';
import { audit } from '../lib/audit.js';
import { publishEvent } from '../lib/events.js';
import { normalizePhone } from '../lib/phone.js';
import { prisma } from '../lib/prisma.js';
import { upsertProspects, type ProspectCandidate } from '../lib/prospects.js';
import { contactsQueue } from '../lib/queues.js';

// Entrada de leads vinda de fora (agente de captação, planilha numa pasta): o mesmo
// tratamento da importação comum — telefone normalizado, sem duplicar, bloqueados de fora.
// Só grava contatos, lista e etiquetas. Campanha continua sendo iniciada por uma pessoa.

const text = (max: number) => z.string().trim().max(max);
const lead = z
  .object({
    telefone: text(40).optional(),
    phone: text(40).optional(),
    nome: text(120).optional(),
    name: text(120).optional(),
    empresa: text(200).optional(),
    company: text(200).optional(),
    email: text(200).optional(),
    cnpj: text(20).optional(),
    cidade: text(80).optional(),
    uf: text(2).optional(),
    segmento: text(120).optional(),
    site: text(200).optional(),
    instagram: text(80).optional(),
    observacao: text(500).optional(),
    campos: z.record(z.string().max(40), z.union([z.string().max(500), z.number(), z.boolean()])).optional(),
  })
  .passthrough();

export const ingestSchema = z.object({
  /** Quem mandou (ex.: "agente-sdr-captacao"). Vai para a origem do contato e o histórico. */
  origem: text(80).min(1),
  /** Identificador do lote: reenviar o mesmo lote não importa de novo (devolve o resultado anterior). */
  loteId: text(80).optional(),
  /** Lista de destino; é criada se não existir. */
  lista: text(80).optional(),
  etiquetas: z.array(text(30).min(1)).max(10).default([]),
  /** Como o lead foi obtido (LGPD): fica gravado no contato. */
  baseLegal: text(200).optional(),
  /** Verifica no WhatsApp quem tem conta, logo depois de importar (usa um número conectado). */
  verificarWhatsapp: z.boolean().default(false),
  leads: z.array(lead).min(1).max(1000),
});
export type IngestPayload = z.input<typeof ingestSchema>;

export interface IngestResult {
  importId: string;
  repetido: boolean;
  recebidos: number;
  novos: number;
  atualizados: number;
  invalidos: number;
  bloqueados: number;
  verificacaoWhatsapp: 'agendada' | 'sem número conectado' | 'não pedida';
  erros: { linha: number; motivo: string }[];
}

const KNOWN = new Set(['telefone', 'phone', 'nome', 'name', 'empresa', 'company', 'email', 'campos']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Grava um lote de leads em Contatos. Erros por linha não derrubam o lote. */
export async function ingestLeads(input: unknown, via: string, userId?: string): Promise<IngestResult> {
  const p = ingestSchema.parse(input);

  if (p.loteId) {
    const prev = await prisma.importJob.findFirst({ where: { storageKey: `entrada:${p.origem}:${p.loteId}` }, orderBy: { createdAt: 'desc' } });
    if (prev?.status === ImportStatus.COMPLETED) {
      const r = (prev.errorReport as { resultado?: IngestResult } | null)?.resultado;
      if (r) return { ...r, repetido: true };
    }
  }

  const erros: IngestResult['erros'] = [];
  const candidates: ProspectCandidate[] = [];
  p.leads.forEach((l, i) => {
    const raw = l.telefone ?? l.phone;
    const phone = normalizePhone(raw);
    if (!phone.ok) return void erros.push({ linha: i + 1, motivo: raw ? `telefone ${raw}: ${phone.reason}` : 'sem telefone' });
    const customFields: Record<string, string> = {};
    for (const [k, v] of Object.entries(l)) if (!KNOWN.has(k) && v !== undefined && v !== null && v !== '' && typeof v !== 'object') customFields[k] = String(v);
    for (const [k, v] of Object.entries(l.campos ?? {})) if (v !== '') customFields[k] = String(v);
    const email = (l.email ?? '').toLowerCase();
    candidates.push({
      phone: phone.phone,
      name: l.nome ?? l.name ?? null,
      company: l.empresa ?? l.company ?? null,
      email: EMAIL.test(email) ? email : null,
      customFields,
    });
  });

  const tagIds: string[] = [];
  for (const name of [...new Set(p.etiquetas)]) tagIds.push((await prisma.tag.upsert({ where: { name }, create: { name }, update: {} })).id);
  const listId = p.lista
    ? ((await prisma.contactList.findFirst({ where: { name: p.lista } })) ?? (await prisma.contactList.create({ data: { name: p.lista } }))).id
    : null;
  const consentSource = (p.baseLegal ?? `Recebido de ${p.origem}`).slice(0, 200);

  const job = await prisma.importJob.create({
    data: {
      fileName: `${p.origem}${p.loteId ? ` · lote ${p.loteId}` : ''} (${via})`.slice(0, 200),
      storageKey: p.loteId ? `entrada:${p.origem}:${p.loteId}` : `entrada:${p.origem}`,
      status: ImportStatus.PROCESSING,
      totalRows: p.leads.length,
      listId,
      tagIds,
      consentSource,
      createdById: userId ?? null,
    },
  });
  const { created, updated, blacklisted } = await upsertProspects(job, candidates);

  let verificacaoWhatsapp: IngestResult['verificacaoWhatsapp'] = 'não pedida';
  if (p.verificarWhatsapp && candidates.length) {
    const number = await prisma.waNumber.findFirst({ where: { status: NumberStatus.CONNECTED, deletedAt: null }, orderBy: { createdAt: 'asc' } });
    if (number) {
      const ids = (await prisma.contact.findMany({ where: { phone: { in: candidates.map((c) => c.phone) }, waStatus: 'UNKNOWN' }, select: { id: true } })).map((c) => c.id);
      if (ids.length) await contactsQueue.add('verify', { kind: 'verify', numberId: number.id, contactIds: ids });
      verificacaoWhatsapp = 'agendada';
    } else verificacaoWhatsapp = 'sem número conectado';
  }

  const result: IngestResult = {
    importId: job.id,
    repetido: false,
    recebidos: p.leads.length,
    novos: created,
    atualizados: updated,
    invalidos: erros.length,
    bloqueados: blacklisted,
    verificacaoWhatsapp,
    erros: erros.slice(0, 100),
  };
  await prisma.importJob.update({
    where: { id: job.id },
    data: { status: ImportStatus.COMPLETED, created, updated, invalid: erros.length, blacklisted, errorReport: { resultado: result } as object, finishedAt: new Date() },
  });
  await audit({ userId, action: 'ingest.leads', entity: 'ImportJob', entityId: job.id, meta: { origem: p.origem, via, recebidos: p.leads.length, novos: created } });
  await publishEvent({ type: 'import.updated', payload: { importId: job.id, status: 'done' } });
  return result;
}
