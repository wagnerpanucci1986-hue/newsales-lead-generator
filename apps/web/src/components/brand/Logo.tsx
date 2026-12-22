/** Marca do New Sales - SDR: anel em três segmentos (atendimento, campanha, reunião). */
export function LogoMark({ className = 'h-10 w-10' }: { className?: string }) {
  // Três arcos de 100° com intervalos de 20°, girados para dar movimento.
  const arc = (start: number) => {
    const r = 38;
    const a0 = ((start - 90) * Math.PI) / 180;
    const a1 = ((start + 100 - 90) * Math.PI) / 180;
    const p = (a: number) => `${50 + r * Math.cos(a)} ${50 + r * Math.sin(a)}`;
    return `M ${p(a0)} A ${r} ${r} 0 0 1 ${p(a1)}`;
  };
  return (
    <svg viewBox="0 0 100 100" className={className} aria-hidden="true">
      {[10, 130, 250].map((s) => (
        <path key={s} d={arc(s)} fill="none" stroke="currentColor" strokeWidth="17" strokeLinecap="butt" />
      ))}
    </svg>
  );
}

/** Assinatura "Grupo New Sales — Gestão de Licitações" em texto (sem imagem). */
export function GroupSignature({ className = '' }: { className?: string }) {
  return (
    <div className={`leading-none text-ink ${className}`}>
      <div className="text-[9px] font-semibold tracking-[0.45em]">GRUPO</div>
      <div className="font-display text-3xl font-extrabold tracking-tight">
        NEW<span className="font-semibold">sales</span>
      </div>
      <div className="mt-0.5 text-[10px] font-medium tracking-wide text-slate-600">Gestão de Licitações</div>
    </div>
  );
}
