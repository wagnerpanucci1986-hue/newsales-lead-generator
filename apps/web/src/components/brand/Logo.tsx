/* eslint-disable @next/next/no-img-element */
// Marca oficial do Grupo New Sales (recortada do logo enviado pelo gestor, fundo transparente).

/** Só o símbolo (três arcos). "amarela" para fundo escuro, "escura" para fundo amarelo ou claro. */
export function LogoMark({ className = 'h-10 w-10', variant = 'amarela' }: { className?: string; variant?: 'amarela' | 'escura' }) {
  return <img src={`/brand/marca-${variant}.png`} alt="" aria-hidden="true" className={`object-contain ${className}`} />;
}

/** "Grupo NEWsales, Gestão de Licitações" com a tipografia do logo. */
export function GroupSignature({ className = 'h-12', variant = 'escuro' }: { className?: string; variant?: 'escuro' | 'branco' }) {
  return <img src={`/brand/nome-${variant}.png`} alt="Grupo New Sales, Gestão de Licitações" className={`w-auto object-contain ${className}`} />;
}
