// Entrada de leads de fora (agente de captação por API ou arquivo na pasta).
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { processInbox } from '../src/ingest/folder.js';
import { ingestLeads } from '../src/ingest/leads.js';
import { checkToken, createToken, listTokens, revokeToken } from '../src/ingest/tokens.js';
import { prisma } from '../src/lib/prisma.js';
import { closeQueues } from '../src/lib/queues.js';
import { redis } from '../src/lib/redis.js';

const P = (n: number) => `55679888${String(n).padStart(5, '0')}`;
const PHONES = [1, 2, 3, 4, 5].map(P);
let savedTokens: unknown = null;
let dir = '';

async function cleanup() {
  await prisma.contact.deleteMany({ where: { phone: { in: PHONES } } });
  await prisma.blacklistEntry.deleteMany({ where: { phone: { in: PHONES } } });
  await prisma.importJob.deleteMany({ where: { storageKey: { startsWith: 'entrada:ting' } } });
  await prisma.contactList.deleteMany({ where: { name: { startsWith: 'ting' } } });
}

before(async () => {
  savedTokens = (await prisma.setting.findUnique({ where: { key: 'ingest.tokens' } }))?.value ?? null;
  await prisma.setting.deleteMany({ where: { key: 'ingest.tokens' } });
  await cleanup();
  dir = await mkdtemp(path.join(os.tmpdir(), 'entrada-'));
});
after(async () => {
  await cleanup();
  await prisma.setting.deleteMany({ where: { key: 'ingest.tokens' } });
  if (savedTokens) await prisma.setting.create({ data: { key: 'ingest.tokens', value: savedTokens as object } });
  await rm(dir, { recursive: true, force: true });
  await closeQueues();
  await prisma.$disconnect();
  redis.disconnect();
});

test('chaves de acesso: criar, conferir, revogar; só o hash fica guardado', async () => {
  const { token, info } = await createToken('Agente de captação');
  assert.match(token, /^nsl_/);
  assert.equal(await checkToken(token), 'Agente de captação');
  assert.equal(await checkToken('nsl_errada'), null);
  assert.equal(await checkToken(undefined), null);
  const row = await prisma.setting.findUniqueOrThrow({ where: { key: 'ingest.tokens' } });
  assert.ok(!JSON.stringify(row.value).includes(token));
  assert.ok((await listTokens())[0]!.lastUsedAt, 'marca o último uso');
  assert.ok(!('hash' in (await listTokens())[0]!));
  assert.equal(await revokeToken(info.id), true);
  assert.equal(await checkToken(token), null);
});

test('lote: normaliza, cria lista e etiquetas, guarda campos extras, recusa telefone ruim e respeita bloqueio', async () => {
  await prisma.blacklistEntry.create({ data: { phone: P(3), source: 'MANUAL' } });
  await prisma.contact.create({ data: { phone: P(2), name: 'Já Existia', customFields: { cidade: 'Londrina' } } });
  const r = await ingestLeads(
    {
      origem: 'ting-agente',
      loteId: '2026-12-05',
      lista: 'ting Madrugada 05/12',
      etiquetas: ['Agente SDR', 'Uniformes'],
      baseLegal: 'Base pública de CNPJ — prospecção B2B',
      leads: [
        { telefone: '(67) 98880-0001', nome: 'Ana Souza', empresa: 'Uniformes Sul', email: 'ANA@SUL.COM.BR', cnpj: '12.345.678/0001-90', segmento: 'Confecção', campos: { porte: 'ME', score: 87 } },
        { phone: '+55 67 98880-0002', name: 'Outro Nome', cidade: 'Campo Grande' },
        { telefone: '67988800003', nome: 'Bloqueado' },
        { telefone: '123', nome: 'Errado' },
        { nome: 'Sem telefone' },
        { telefone: '67 98880-0001', nome: 'Repetido no lote' },
      ],
    },
    'teste',
  );
  assert.equal(r.recebidos, 6);
  assert.equal(r.novos, 1);
  assert.equal(r.atualizados, 1);
  assert.equal(r.bloqueados, 1);
  assert.equal(r.invalidos, 2);
  assert.deepEqual(r.erros.map((e) => e.linha), [4, 5]);
  const ana = await prisma.contact.findUniqueOrThrow({ where: { phone: P(1) }, include: { tags: { include: { tag: true } }, lists: { include: { list: true } } } });
  assert.equal(ana.email, 'ana@sul.com.br');
  assert.equal(ana.consentSource, 'Base pública de CNPJ — prospecção B2B');
  assert.deepEqual(ana.customFields, { cnpj: '12.345.678/0001-90', segmento: 'Confecção', porte: 'ME', score: '87' });
  assert.deepEqual(ana.tags.map((t) => t.tag.name).sort(), ['Agente SDR', 'Uniformes']);
  assert.equal(ana.lists[0]!.list.name, 'ting Madrugada 05/12');
  const old = await prisma.contact.findUniqueOrThrow({ where: { phone: P(2) } });
  assert.equal(old.name, 'Já Existia', 'não sobrescreve quem já existia');
  assert.deepEqual(old.customFields, { cidade: 'Londrina' }, 'mantém o que já estava');

  // Reenvio do mesmo lote (agente tentou de novo): não importa outra vez.
  const again = await ingestLeads({ origem: 'ting-agente', loteId: '2026-12-05', leads: [{ telefone: P(4) }] }, 'teste');
  assert.equal(again.repetido, true);
  assert.equal(again.importId, r.importId);
  assert.equal(await prisma.contact.count({ where: { phone: P(4) } }), 0);
});

test('pasta: importa JSON e CSV, recusa arquivo ruim, espera o arquivo terminar de ser gravado', async () => {
  await writeFile(path.join(dir, 'lote.json'), JSON.stringify({ origem: 'ting-pasta', leads: [{ telefone: P(4), nome: 'Do JSON' }] }));
  await writeFile(path.join(dir, 'ting planilha.csv'), 'Nome;Celular;Empresa;Cidade\nDo CSV;(67) 98880-0005;Loja X;Dourados\n');
  await writeFile(path.join(dir, 'ruim.json'), '{"leads": []}');
  assert.equal(await processInbox(dir, Date.now()), 0, 'arquivo recém-gravado espera');
  assert.equal(await processInbox(dir, Date.now() + 60_000), 2);
  const json = await prisma.contact.findUniqueOrThrow({ where: { phone: P(4) } });
  assert.equal(json.name, 'Do JSON');
  const csv = await prisma.contact.findUniqueOrThrow({ where: { phone: P(5) }, include: { lists: { include: { list: true } } } });
  assert.equal(csv.company, 'Loja X');
  assert.deepEqual(csv.customFields, { Cidade: 'Dourados' });
  assert.equal(csv.lists[0]!.list.name, 'ting planilha', 'a lista leva o nome do arquivo');
  const done = await readdir(path.join(dir, 'processados'));
  assert.equal(done.filter((f) => f.endsWith('.resultado.json')).length, 2);
  const errs = await readdir(path.join(dir, 'erros'));
  const errTxt = errs.find((f) => f.endsWith('.erro.txt'))!;
  assert.match(await readFile(path.join(dir, 'erros', errTxt), 'utf8'), /origem|leads/);
  assert.ok(!existsSync(path.join(dir, 'lote.json')));
  await prisma.importJob.deleteMany({ where: { storageKey: { in: ['entrada:ting-pasta', 'entrada:pasta de entrada:ting planilha'] } } });
  await prisma.contactList.deleteMany({ where: { name: 'ting planilha' } });
});
