import type { Campaign } from '@/lib/crm';

/** Por que a campanha em andamento não está enviando (número caído, limite do dia, fora do horário). */
export function Blockers({ blockers }: { blockers: Campaign['blockers'] }) {
  if (!blockers?.reasons.length) return null;
  return (
    <div role="status" className={`mt-3 rounded-lg px-3 py-2 text-sm ${blockers.stopped ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800'}`}>
      <p className="font-medium">{blockers.stopped ? 'Parada agora' : 'Atenção'}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {blockers.reasons.map((r) => (
          <li key={r}>{r}</li>
        ))}
      </ul>
    </div>
  );
}
