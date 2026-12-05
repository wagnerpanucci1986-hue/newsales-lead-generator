import { mkdir, readdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ZodError } from 'zod';
import { logger } from '../lib/logger.js';
import { parseSpreadsheet, suggestMapping } from '../lib/spreadsheet.js';
import { ingestLeads } from './leads.js';

// Pasta de entrada: um arquivo .json (mesmo formato da API) ou .csv/.xlsx (cabeçalho na 1ª linha)
// colocado na pasta é importado e movido para "processados" (ou "erros", com o motivo ao lado).

const EXT = new Set(['.json', '.csv', '.xlsx']);
const SETTLE_MS = 30_000; // arquivo ainda sendo gravado: espera parar de mudar

/** Planilha → lote no formato da API. A lista leva o nome do arquivo. */
export async function sheetToPayload(buffer: Buffer, fileName: string) {
  const sheet = await parseSpreadsheet(buffer, fileName);
  const mapping = suggestMapping(sheet.headers);
  const base = path.basename(fileName, path.extname(fileName));
  const leads = sheet.rows.map((row) => {
    const l: Record<string, unknown> = { campos: {} as Record<string, string> };
    sheet.headers.forEach((h, i) => {
      const v = (row[i] ?? '').trim();
      if (!v) return;
      const t = mapping[h]!;
      if (t === 'phone') l.telefone = v;
      else if (t === 'name') l.nome = v;
      else if (t === 'company') l.empresa = v;
      else if (t === 'email') l.email = v;
      else (l.campos as Record<string, string>)[h.slice(0, 40)] = v.slice(0, 500);
    });
    return l;
  });
  return { origem: 'pasta de entrada', loteId: base, lista: base, etiquetas: ['Entrada automática'], leads };
}

export async function processInbox(dir: string, now = Date.now()): Promise<number> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return 0; // pasta não montada
  }
  let done = 0;
  for (const name of files) {
    const ext = path.extname(name).toLowerCase();
    if (!EXT.has(ext) || name.startsWith('.') || name.startsWith('~$')) continue;
    const file = path.join(dir, name);
    const info = await stat(file).catch(() => null);
    if (!info?.isFile() || now - info.mtimeMs < SETTLE_MS) continue;
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    try {
      const buffer = await readFile(file);
      const payload = ext === '.json' ? JSON.parse(buffer.toString('utf8').replace(/^﻿/, '')) : await sheetToPayload(buffer, name);
      const result = await ingestLeads(payload, `pasta: ${name}`);
      await mkdir(path.join(dir, 'processados'), { recursive: true });
      await rename(file, path.join(dir, 'processados', `${stamp}_${name}`));
      await writeFile(path.join(dir, 'processados', `${stamp}_${name}.resultado.json`), JSON.stringify(result, null, 2));
      logger.info({ file: name, novos: result.novos, invalidos: result.invalidos }, 'pasta de entrada: lote importado');
      done++;
    } catch (err) {
      const reason = err instanceof ZodError ? err.issues.map((i) => `${i.path.join('.') || 'arquivo'}: ${i.message}`).join('\n') : err instanceof Error ? err.message : String(err);
      await mkdir(path.join(dir, 'erros'), { recursive: true });
      await rename(file, path.join(dir, 'erros', `${stamp}_${name}`)).catch(() => undefined);
      await writeFile(path.join(dir, 'erros', `${stamp}_${name}.erro.txt`), reason).catch(() => undefined);
      logger.warn({ file: name, reason }, 'pasta de entrada: arquivo recusado');
    }
  }
  return done;
}
