'use client';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { promptPronto, seguiPrompt, lanciaPrompt, giaInstallata, dispositivo } from '@/lib/installa';

// Voce di menù «Installa l'app» (app clienti e gestionale).
// Android/Chrome: un tocco apre la finestra «Installa» del telefono.
// iPhone/iPad: l'installazione la può fare solo la persona (Apple non lo permette ai siti): mostriamo i passi
// con le figure e una freccia che indica dove toccare. Aperta dall'icona, l'app chiede da sola le notifiche.
// Già installata (aperta dall'icona) → la voce non compare.
export default function VoceInstalla({ scope = '/area/', nome = "Installa l'app", icona = '/icona-192.png', className = '', onApri }) {
  const [visibile, setVisibile] = useState(false);
  const [guida, setGuida] = useState(false);
  const [, rinfresca] = useState(0);

  useEffect(() => {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope }).catch(() => null);
    setVisibile(!giaInstallata());
    return seguiPrompt(() => { rinfresca((n) => n + 1); if (giaInstallata()) setVisibile(false); });
  }, [scope]);

  if (!visibile) return null;

  async function tocca() {
    onApri?.();
    if (promptPronto() && await lanciaPrompt()) return;
    setGuida(true);
  }

  return (
    <>
      <button type="button" className={`voce-installa ${className}`} onClick={tocca}>
        <img src={icona} alt="" width="22" height="22" />
        <span>{nome}</span>
        <span className="vi-badge">consigliato</span>
      </button>
      {/* fuori dal menù (che scorre e si chiude): la guida sta sopra a tutta la pagina */}
      {guida && createPortal(<GuidaInstalla nome={nome} icona={icona} onChiudi={() => setGuida(false)} />, document.body)}
    </>
  );
}

const Condividi = () => (
  <svg className="gi-simbolo" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label="Condividi">
    <path d="M12 3v12" /><path d="M8 7l4-4 4 4" /><path d="M5 11v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8" />
  </svg>
);
const Piu = () => (
  <svg className="gi-simbolo" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <rect x="3" y="3" width="18" height="18" rx="4" /><path d="M12 8v8M8 12h8" />
  </svg>
);
const Puntini = () => <span className="gi-simbolo gi-puntini" aria-label="menù">⋮</span>;

export function GuidaInstalla({ nome, icona, onChiudi }) {
  const [copiato, setCopiato] = useState(false);
  const d = dispositivo();
  const link = typeof window !== 'undefined' ? window.location.href : '';
  async function copia() {
    try { await navigator.clipboard.writeText(link); setCopiato(true); } catch { setCopiato(false); }
  }
  const passi = {
    iphone: [
      <>Tocca <Condividi /> <b>Condividi</b> nella barra in basso di Safari (dove indica la freccia).</>,
      <>Scorri un po' in giù e tocca <Piu /> <b>Aggiungi alla schermata Home</b>.</>,
      <>Tocca <b>Aggiungi</b> in alto a destra.</>,
      <>Apri l'app dalla nuova icona: ti chiederà di <b>attivare le notifiche</b>, tocca <b>Sì, attiva</b> e poi <b>Consenti</b>.</>,
    ],
    ipad: [
      <>Tocca <Condividi /> <b>Condividi</b> in alto a destra in Safari (dove indica la freccia).</>,
      <>Tocca <Piu /> <b>Aggiungi alla schermata Home</b>, poi <b>Aggiungi</b>.</>,
      <>Apri l'app dalla nuova icona: ti chiederà di <b>attivare le notifiche</b>, tocca <b>Sì, attiva</b> e poi <b>Consenti</b>.</>,
    ],
    'ios-chrome': [
      <>Tocca <Condividi /> <b>Condividi</b> in alto a destra, nella barra dell'indirizzo.</>,
      <>Tocca <Piu /> <b>Aggiungi alla schermata Home</b>, poi <b>Aggiungi</b>.</>,
      <>Apri l'app dalla nuova icona e tocca <b>Sì, attiva</b> per le notifiche.</>,
      <>Se non trovi la voce: copia il link qui sotto e aprilo in <b>Safari</b>.</>,
    ],
    'ios-altra-app': [
      <>Sei dentro un'altra app (WhatsApp, Instagram…): da qui non si installa.</>,
      <>Tocca <b>Copia il link</b> qui sotto, apri <b>Safari</b> e incollalo nella barra in alto.</>,
      <>Poi in Safari tocca <b>Menù</b> → <b>Installa l'app</b> e segui i passi.</>,
    ],
    android: [
      <>Tocca <Puntini /> in alto a destra nel browser (dove indica la freccia).</>,
      <>Tocca <b>Installa app</b> (oppure <b>Aggiungi a schermata Home</b>) e conferma.</>,
      <>Apri l'app dalla nuova icona: tocca <b>Sì, attiva</b> e poi <b>Consenti</b> per le notifiche.</>,
    ],
    'android-samsung': [
      <>Tocca <b>≡</b> in basso a destra nel browser.</>,
      <>Tocca <b>Aggiungi pagina a</b> → <b>Schermata Home</b> e conferma.</>,
      <>Apri l'app dalla nuova icona: tocca <b>Sì, attiva</b> e poi <b>Consenti</b> per le notifiche.</>,
    ],
    computer: [
      <>L'app è pensata per il telefono: apri questa pagina dal telefono e tocca <b>Menù</b> → <b>Installa l'app</b>.</>,
      <>Sul computer (Chrome/Edge) puoi installarla col simbolo <b>Installa</b> a destra nella barra dell'indirizzo.</>,
    ],
  }[d] || [];
  const freccia = { iphone: 'giu', ipad: 'su-destra', 'ios-chrome': 'su-destra', android: 'su-destra', 'android-samsung': 'giu-destra' }[d];
  const conLink = d === 'ios-altra-app' || d === 'ios-chrome' || d === 'computer';

  return (
    <div className="gi-sfondo" onClick={onChiudi}>
      {freccia && <span className={`gi-freccia gi-freccia-${freccia}`} aria-hidden="true">➜</span>}
      <div className="gi-foglio" role="dialog" aria-label={nome} onClick={(e) => e.stopPropagation()}>
        <div className="gi-testa">
          <img src={icona} alt="" width="44" height="44" />
          <span><strong>{nome}</strong><span className="piccolo muto">Gratis, senza store: un'icona sul telefono come le altre app.</span></span>
        </div>
        <ol className="gi-passi">{passi.map((p, i) => <li key={i}><span>{p}</span></li>)}</ol>
        {conLink && (
          <div className="gi-link">
            <input readOnly value={link} aria-label="Link della pagina" onFocus={(e) => e.target.select()} />
            <button type="button" className="btn btn-piccolo" onClick={copia}>{copiato ? 'Copiato ✓' : 'Copia il link'}</button>
          </div>
        )}
        <button type="button" className="btn btn-primario btn-grande" onClick={onChiudi}>Ho capito</button>
      </div>
    </div>
  );
}
