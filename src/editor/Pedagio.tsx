// Pedágio (o mesmo do Garimpo): o PageCraft é grátis; o pedágio não custa nada e ajuda quem faz.
// Fica na barra da direita, embaixo. Marcado como "pago" neste navegador. Depois de pago, vira uma linha.
import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, ExternalLink } from 'lucide-react';
import { Policial } from './Policial';

interface Item {
  id: string;
  marca: 'x' | 'github' | 'whatsapp' | 'mvd';
  titulo: string;
  texto: string;
  acao: string;
  link: string;
}

const ITENS: Item[] = [
  { id: 'x', marca: 'x', titulo: 'Seguir o @mongarde no X', texto: 'É onde saem as próximas ferramentas e as skills novas.', acao: 'Seguir', link: 'https://x.com/mongarde' },
  { id: 'mvd', marca: 'mvd', titulo: 'Pôr o seu projeto no ranking', texto: 'Cadastre o que você está construindo no mamaevireidev.com.br.', acao: 'Cadastrar', link: 'https://mamaevireidev.com.br' },
  {
    id: 'clara',
    marca: 'github',
    titulo: 'Dar uma força ao Clara Finance',
    texto: 'Projeto de um amigo. Uma estrela no GitHub já ajuda muito.',
    acao: 'Ajudar',
    link: 'https://github.com/cesaroeduardo/clara-finance?utm_source=mamaevireidev&utm_medium=ranking&utm_campaign=clara-finance&mvd_cid=zVTQdltE9CLQS7Yf',
  },
  { id: 'grupo', marca: 'whatsapp', titulo: 'Entrar na comunidade do X', texto: 'O grupo no WhatsApp de quem constrói em público.', acao: 'Entrar', link: 'https://chat.whatsapp.com/GBKvnYBUEaaBqsJtzibh4r?s=cl&p=i&iam=2' },
];

// Simple Icons (CC0)
const PATH: Record<string, { d: string; cor: string }> = {
  x: { d: "M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z", cor: 'var(--ink)' },
  github: { d: "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12", cor: 'var(--ink)' },
  whatsapp: { d: "M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z", cor: '#25D366' },
};

function Logo({ marca }: { marca: Item['marca'] }) {
  const p = PATH[marca];
  if (!p) return <span className="pd-logo pd-sigla">mvd</span>;
  return (
    <span className="pd-logo">
      <svg viewBox="0 0 24 24" width="16" height="16" fill={p.cor} aria-hidden>
        <path d={p.d} />
      </svg>
    </span>
  );
}

const CHAVE = 'pagecraft:pedagio';
const FECHADO = 'pagecraft:pedagio-fechado';
const ler = (k: string, d: string) => {
  try {
    return localStorage.getItem(k) ?? d;
  } catch {
    return d;
  }
};
const gravar = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {}
};

/** compact: something is selected, so it is only a bar; clicking it opens the toll over the panel. */
export function Pedagio({ compact = false }: { compact?: boolean }) {
  const [pagos, setPagos] = useState<string[]>(() => {
    try {
      return JSON.parse(ler(CHAVE, '[]'));
    } catch {
      return [];
    }
  });
  const quitado = ITENS.every((i) => pagos.includes(i.id));
  const [aberto, setAberto] = useState(() => ler(FECHADO, '') !== '1');
  const [flutuando, setFlutuando] = useState(false);
  useEffect(() => setFlutuando(false), [compact]);
  useEffect(() => gravar(CHAVE, JSON.stringify(pagos)), [pagos]);
  const marcar = (id: string, sim = true) => setPagos((a) => (sim ? [...new Set([...a, id])] : a.filter((x) => x !== id)));
  const alternar = () => {
    if (compact) return setFlutuando((f) => !f);
    gravar(FECHADO, aberto ? '1' : '');
    setAberto(!aberto);
  };
  const total = ITENS.filter((i) => pagos.includes(i.id)).length;

  if (quitado || (compact ? !flutuando : !aberto)) {
    return (
      <button className={`pd-bar ${quitado ? 'is-paid' : ''}`} onClick={alternar} title={quitado ? 'Pedágio pago. Obrigado!' : 'Abrir o pedágio'}>
        <span className="pd-dots" aria-hidden>
          {ITENS.map((i) => <span key={i.id} className={pagos.includes(i.id) ? 'on' : ''} />)}
        </span>
        {quitado ? 'Pedágio pago. Bom trabalho!' : `Pedágio · ${total} de ${ITENS.length} pagos`}
        {!quitado && <ChevronUp size={13} />}
      </button>
    );
  }
  return (
    <section className={`pd ${compact ? 'is-float' : ''}`} aria-label="Pedágio">
      <button className="icon-btn pd-min" onClick={alternar} title="Minimizar">
        <ChevronDown size={14} />
      </button>
      <div className="pd-cop">
        <Policial className="pd-cop-svg" />
        <span className="pd-pare">Pare</span>
      </div>
      <div className="pd-card">
        <p className="pd-over">Pedágio</p>
        <h3>Aqui ninguém passa sem pagar o pedágio.</h3>
        <p className="pd-sub">O PageCraft é grátis. O pedágio não custa nada e ajuda quem faz e quem está começando.</p>
        <div className="pd-progress">
          <span>{total} de {ITENS.length} pagos</span>
          <span className="pd-dots" aria-hidden>
            {ITENS.map((i) => <span key={i.id} className={pagos.includes(i.id) ? 'on' : ''} />)}
          </span>
        </div>
        <ul>
          {ITENS.map((i) => {
            const pago = pagos.includes(i.id);
            return (
              <li key={i.id} className={pago ? 'is-paid' : ''}>
                <Logo marca={i.marca} />
                <div className="pd-txt">
                  <b>{i.titulo}</b>
                  <span>{i.texto}</span>
                </div>
                {pago ? (
                  <button className="pd-ok" onClick={() => marcar(i.id, false)} aria-label={`Desmarcar: ${i.titulo}`}>
                    <Check size={13} strokeWidth={3} />
                  </button>
                ) : (
                  <a className="btn btn-sm pd-go" href={i.link} target="_blank" rel="noreferrer" onClick={() => marcar(i.id)}>
                    {i.acao} <ExternalLink size={11} />
                  </a>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
