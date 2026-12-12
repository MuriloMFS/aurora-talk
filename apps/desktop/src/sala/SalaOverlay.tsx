import "./sala.css";
import { SalaApp, type SalaAppProps } from "./SalaApp";

/** A sala temporária dentro do app: por cima de tudo, até a pessoa voltar para o Aurora. */
export default function SalaOverlay(props: SalaAppProps) {
  return (
    <div className="sala-overlay" role="dialog" aria-modal="true" aria-label="Sala temporária">
      <SalaApp {...props} />
    </div>
  );
}
