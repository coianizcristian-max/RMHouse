'use client';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { supabaseBrowser } from '@/lib/supabase/browser';
import { euro, dataBreve } from '@/lib/formato';
import { oraSpettacolo, quandoSpettacolo, testoExtra, erroreBiglietteria, coloreEvento } from '@/lib/biglietteria';
import { leggiCsv, leggiData } from '@/lib/csv';
import Immagine from '../Immagine';
import Biglietto, { BIGLIETTO_BASE } from '../../biglietti/Biglietto';
import { NOTA_RIEPILOGO } from '../../saggio/Prenota';
import { righeXlsx, dataDaExcel } from '@/lib/xlsx';
import { separaNome, indovinaOrdine, accorciaGruppo } from '@/lib/nomiPropri';

const STATI = { da_pagare: 'Da pagare', pagata: 'Pagata', gratis: 'Gratis', annullata: 'Annullata', scaduta: 'Scaduta' };
const METODI = [['satispay', 'Satispay'], ['bonifico', 'Bonifico'], ['contanti', 'Contanti'], ['pos', 'POS'], ['altro', 'Altro']];
const statoDi = (p) => (p.stato === 'da_pagare' && p.scade_at && new Date(p.scade_at) < new Date() ? 'scaduta' : p.stato);
const centDa = (v) => (v === '' || v == null ? null : Math.round(Number(String(v).replace(',', '.')) * 100));
const euroTesto = (c) => (c == null ? '' : (c / 100).toString().replace('.', ','));
// ISO → valore per <input type="datetime-local"> (ora italiana del browser) e ritorno
const perInput = (iso) => { if (!iso) return ''; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const daInput = (v) => (v ? new Date(v).toISOString() : null);

const REGOLE = `PRENOTA IL TUO POSTO!
Scegli a quale evento partecipare.
Spettacoli: associa il tuo nome all'allievo/a e scegli quanti posti (2 per allievo). Contributo per la nostra raccolta fondi: 10 €.
Party: ingresso libero, puoi contribuire alla raccolta fondi e prenotare la pizza.`;

// ---------------------------------------------------------------- creazione: quanti eventi si vuole, ognuno com'è
const EVENTO_VUOTO = { titolo: '', ora: '20:00', con_allievi: false, chiedi_nascita: true, scelta_allievo: 'gruppo', posti_per_allievo: '2', contributo: '', contributo_per_posto: false,
  offerta_libera: false, pizza: '', capienza: '' };
const MODELLI = {
  saggio: { titolo: 'Saggio di Natale', testo: REGOLE, eventi: [
    { ...EVENTO_VUOTO, titolo: 'Christmas Aerial e Pole Dance show', ora: '15:30', con_allievi: true, contributo: '10' },
    { ...EVENTO_VUOTO, titolo: 'Christmas Streetdance show', ora: '18:00', con_allievi: true, contributo: '10' },
    { ...EVENTO_VUOTO, titolo: 'Party con DJ set', ora: '19:00', offerta_libera: true, pizza: '8' }, // la pizza diventa un'opzione extra (si cambia e se ne aggiungono altre in Eventi)
  ] },
  uno: { titolo: '', testo: '', eventi: [{ ...EVENTO_VUOTO, titolo: 'Spettacolo' }] },
};
const ERRORI_CREA = { titolo_mancante: 'Scrivi il titolo.', nessuno_spettacolo: 'Serve almeno un evento con il titolo.',
  esiste_gia: 'Esiste già una biglietteria con questo titolo e anno: cambia il titolo.', non_autorizzato: 'Non hai i permessi.' };

function Nuova({ palestraId, onFatto }) {
  const [titolo, setTitolo] = useState(MODELLI.saggio.titolo);
  const [testo, setTesto] = useState(MODELLI.saggio.testo);
  const [data, setData] = useState('2026-12-20');
  const [liberi, setLiberi] = useState('2026-12-08');
  const [pizzaEntro, setPizzaEntro] = useState('2026-12-12');
  const [eventi, setEventi] = useState(MODELLI.saggio.eventi);
  const [errore, setErrore] = useState('');
  const [invio, setInvio] = useState(false);
  const usa = (k) => { setTitolo(MODELLI[k].titolo); setTesto(MODELLI[k].testo); setEventi(MODELLI[k].eventi.map((e) => ({ ...e }))); };
  const set = (i, k) => (e) => setEventi((v) => v.map((x, n) => (n === i ? { ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value } : x)));
  const sposta = (i, d) => setEventi((v) => { const w = [...v]; const [x] = w.splice(i, 1); w.splice(i + d, 0, x); return w; });
  const conAllievi = eventi.some((e) => e.con_allievi);
  const conPizza = eventi.some((e) => centDa(e.pizza));
  async function crea() {
    setErrore('');
    if (!titolo.trim()) { setErrore(ERRORI_CREA.titolo_mancante); return; }
    if (!data) { setErrore('Scegli il giorno.'); return; }
    const validi = eventi.filter((e) => e.titolo.trim());
    if (!validi.length) { setErrore(ERRORI_CREA.nessuno_spettacolo); return; }
    setInvio(true);
    const { data: id, error } = await supabaseBrowser().rpc('biglietteria_crea', { p: {
      palestra_id: palestraId, titolo: titolo.trim(), anno: data.slice(0, 4), sottotitolo: testo,
      spettacoli: validi.map((e) => ({
        titolo: e.titolo.trim(), inizio: new Date(`${data}T${e.ora || '20:00'}:00`).toISOString(), con_allievi: !!e.con_allievi,
        chiedi_nascita: e.chiedi_nascita !== false, scelta_allievo: e.scelta_allievo || 'gruppo', posti_per_allievo: e.posti_per_allievo, liberi_dal: e.con_allievi ? liberi || null : null, capienza: e.capienza,
        contributo_cent: centDa(e.contributo) || 0, contributo_per_posto: !!e.contributo_per_posto, offerta_libera: !!e.offerta_libera,
        extra: centDa(e.pizza) ? [{ id: 'pizza', nome: 'Pizza', descrizione: '', prezzo_cent: centDa(e.pizza), entro: pizzaEntro || null }] : [],
      })),
    } });
    setInvio(false);
    if (error) {
      const k = Object.keys(ERRORI_CREA).find((x) => error.message?.includes(x));
      setErrore(k ? ERRORI_CREA[k] : error.message?.includes('biglietteria_crea') ? 'Manca una query della biglietteria in Supabase (172–174).' : `Non riuscito: ${error.message}`);
      return;
    }
    onFatto(id);
  }
  return (
    <section className="pannello bt-nuova">
      <h2>Nuova biglietteria</h2>
      <p className="piccolo muto">Parti da un modello e cambia quello che serve: quanti eventi, orari, se si prenota scegliendo un allievo, contributi,
        pizza. Tutto si può modificare anche dopo. Nasce chiusa: la apri quando è pronta.</p>
      <div className="azioni">
        <span className="piccolo">Modello:</span>
        <button type="button" className="btn btn-piccolo" onClick={() => usa('saggio')}>Saggio di Natale (3 eventi)</button>
        <button type="button" className="btn btn-piccolo" onClick={() => usa('uno')}>Vuoto (1 evento)</button>
      </div>
      <div className="bt-campi">
        <div className="campo"><label htmlFor="bn-t">Titolo</label><input id="bn-t" value={titolo} onChange={(e) => setTitolo(e.target.value)} placeholder="es. Saggio di fine anno" /></div>
        <div className="campo"><label htmlFor="bn-d">Giorno</label><input id="bn-d" type="date" value={data} onChange={(e) => setData(e.target.value)} /></div>
        {conAllievi && <div className="campo"><label htmlFor="bn-l">Posti liberi a tutti dal</label><input id="bn-l" type="date" value={liberi} onChange={(e) => setLiberi(e.target.value)} /></div>}
        {conPizza && <div className="campo"><label htmlFor="bn-p">Pizza prenotabile entro</label><input id="bn-p" type="date" value={pizzaEntro} onChange={(e) => setPizzaEntro(e.target.value)} /></div>}
      </div>

      <h3>Eventi ({eventi.length})</h3>
      <div className="bt-eventi">
        {eventi.map((e, i) => (
          <div key={i} className="bt-evento">
            <div className="bt-evento-testa">
              <strong>{i + 1}</strong>
              <input aria-label={`Titolo evento ${i + 1}`} value={e.titolo} onChange={set(i, 'titolo')} placeholder="Titolo dell'evento" />
              <input aria-label={`Ora evento ${i + 1}`} type="time" value={e.ora} onChange={set(i, 'ora')} />
              <span className="bt-evento-bottoni">
                <button type="button" className="link-btn piccolo" disabled={i === 0} onClick={() => sposta(i, -1)} aria-label="Sposta su">↑</button>
                <button type="button" className="link-btn piccolo" disabled={i === eventi.length - 1} onClick={() => sposta(i, 1)} aria-label="Sposta giù">↓</button>
                <button type="button" className="link-btn piccolo pericolo" disabled={eventi.length === 1} onClick={() => setEventi((v) => v.filter((_, n) => n !== i))}>togli</button>
              </span>
            </div>
            <div className="bt-evento-opzioni">
              <label className="spunta"><input type="checkbox" checked={e.con_allievi} onChange={set(i, 'con_allievi')} /><span>si prenota scegliendo un allievo</span></label>
              {e.con_allievi && <label className="spunta"><input type="checkbox" checked={e.chiedi_nascita} onChange={set(i, 'chiedi_nascita')} /><span>conferma con la data di nascita</span></label>}
              {e.con_allievi && <label className="bt-mini">allievo <select value={e.scelta_allievo} onChange={set(i, 'scelta_allievo')}><option value="gruppo">gruppo → allievo</option><option value="nome">scrivendo il nome</option></select></label>}
              {e.con_allievi && <label className="bt-mini">posti per allievo <input inputMode="numeric" value={e.posti_per_allievo} onChange={set(i, 'posti_per_allievo')} /></label>}
              <label className="bt-mini">contributo € <input inputMode="decimal" value={e.contributo} onChange={set(i, 'contributo')} placeholder="0" /></label>
              <label className="spunta"><input type="checkbox" checked={e.contributo_per_posto} onChange={set(i, 'contributo_per_posto')} /><span>a persona</span></label>
              <label className="spunta"><input type="checkbox" checked={e.offerta_libera} onChange={set(i, 'offerta_libera')} /><span>offerta libera</span></label>
              <label className="bt-mini">pizza € <input inputMode="decimal" value={e.pizza} onChange={set(i, 'pizza')} placeholder="no" /></label>
              <label className="bt-mini">capienza <input inputMode="numeric" value={e.capienza} onChange={set(i, 'capienza')} placeholder="∞" /></label>
            </div>
          </div>
        ))}
      </div>
      <button type="button" className="btn btn-piccolo" onClick={() => setEventi((v) => [...v, { ...EVENTO_VUOTO, titolo: `Evento ${v.length + 1}` }])}>Aggiungi un evento</button>

      <div className="campo" style={{ marginTop: 12 }}><label htmlFor="bn-r">Testo in cima alla pagina (regole)</label><textarea id="bn-r" rows={4} value={testo} onChange={(e) => setTesto(e.target.value)} /></div>
      {errore && <div className="errore" role="alert">{errore}</div>}
      <button type="button" className="btn btn-primario" disabled={invio} onClick={crea}>{invio ? 'Un attimo…' : `Crea la biglietteria (${eventi.filter((e) => e.titolo.trim()).length} eventi)`}</button>
    </section>
  );
}

// id stabile di un'opzione extra (dal nome, con un pezzo a caso per non confonderne due uguali)
const idOpzione = (nome) => `${nome.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'extra'}-${Math.random().toString(36).slice(2, 6)}`;

// ---------------------------------------------------------------- uno spettacolo (modifica)
function Spettacolo({ s, nPren, nAllievi = 0, aperto = false, apri = 0, altri = [], onSalvato }) {
  // apri: cambia ogni volta che dal riquadro in alto si sceglie questo evento → si apre e ci si porta sopra
  const rif = useRef(null);
  useEffect(() => {
    if (!apri || !rif.current) return;
    rif.current.open = true;
    rif.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [apri]);
  const [v, setV] = useState({
    titolo: s.titolo, descrizione: s.descrizione || '', inizio: perInput(s.inizio), con_allievi: s.con_allievi, chiedi_nascita: s.chiedi_nascita !== false, scelta_allievo: s.scelta_allievo || 'gruppo', capienza_con_allievi: !!s.capienza_con_allievi, locandina_url: s.locandina_url || null, colore: s.colore || '', accetta_durante: s.accetta_durante || [], frase_offerta: s.frase_offerta || '', posti_per_allievo: String(s.posti_per_allievo),
    liberi_dal: s.liberi_dal || '', capienza: s.capienza == null ? '' : String(s.capienza), max_per_prenotazione: String(s.max_per_prenotazione),
    contributo: euroTesto(s.contributo_cent), contributo_per_posto: s.contributo_per_posto, offerta_libera: s.offerta_libera,
    pagamento: s.paga_evento ? 'evento' : s.paga_ingresso ? 'ingresso' : 'online', chiuso: s.chiuso,
    biglietti_extra: !!s.biglietti_extra, extra_max: s.extra_max == null ? '' : String(s.extra_max), mostra_info_posti: s.mostra_info_posti !== false,
  });
  const [extra, setExtra] = useState((s.extra || []).map((o) => ({ ...o, prezzo: euroTesto(o.prezzo_cent), entro: o.entro || '', descrizione: o.descrizione || '' })));
  const setOpz = (k, campo) => (e) => setExtra((v) => v.map((o, i) => (i === k ? { ...o, [campo]: e.target.value } : o)));
  // tariffe dei biglietti a pagamento (query 196): intero, ridotto…
  const [tariffe, setTariffe] = useState((s.tariffe || []).map((t) => ({ ...t, prezzo: euroTesto(t.prezzo_cent), nota: t.nota || '' })));
  const setTar = (k, campo) => (e) => setTariffe((v) => v.map((t, i) => (i === k ? { ...t, [campo]: e.target.value } : t)));
  const [esito, setEsito] = useState('');
  const [sez, setSez] = useState('base');
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  async function salva() {
    setEsito('');
    if (!v.titolo.trim() || !v.inizio) { setEsito('Titolo e data/ora servono.'); return; }
    const { error } = await supabaseBrowser().from('biglietteria_spettacoli').update({
      titolo: v.titolo.trim(), descrizione: v.descrizione.trim() || null, inizio: daInput(v.inizio), con_allievi: v.con_allievi, chiedi_nascita: v.chiedi_nascita, scelta_allievo: v.scelta_allievo, capienza_con_allievi: v.con_allievi && v.capienza_con_allievi, locandina_url: v.locandina_url || null, colore: v.colore || null, accetta_durante: v.accetta_durante || [], frase_offerta: v.frase_offerta.trim() || null,
      posti_per_allievo: Math.max(1, Number(v.posti_per_allievo) || 2), liberi_dal: v.liberi_dal || null,
      capienza: v.capienza === '' ? null : Math.max(0, Number(v.capienza) || 0), max_per_prenotazione: Math.max(1, Number(v.max_per_prenotazione) || 10),
      contributo_cent: centDa(v.contributo) || 0, contributo_per_posto: v.contributo_per_posto, offerta_libera: v.offerta_libera,
      extra: extra.filter((o) => o.nome.trim()).map((o) => ({ id: o.id || idOpzione(o.nome), nome: o.nome.trim(), descrizione: o.descrizione.trim(),
        prezzo_cent: centDa(o.prezzo) || 0, entro: o.entro || null, paga: ['online', 'ingresso', 'evento'].includes(o.paga) ? o.paga : 'biglietti' })),
      paga_ingresso: v.pagamento === 'ingresso', paga_evento: v.pagamento === 'evento', chiuso: v.chiuso,
      biglietti_extra: !!v.biglietti_extra, extra_max: v.extra_max === '' ? null : Math.max(0, Number(v.extra_max) || 0),
      mostra_info_posti: !!v.mostra_info_posti,
      tariffe: tariffe.filter((t) => t.nome.trim()).map((t) => ({ id: t.id || idOpzione(t.nome), nome: t.nome.trim(), prezzo_cent: centDa(t.prezzo) || 0, nota: t.nota.trim() || null })),
    }).eq('id', s.id);
    setEsito(error ? (/mostra_info_posti/.test(error.message) ? 'Manca la query 199 su Supabase.' : /biglietti_extra|tariffe|extra_max/.test(error.message) ? 'Manca la query 196 su Supabase.' : /paga_evento/.test(error.message) ? 'Manca la query 193 su Supabase.' : /paga_ingresso/.test(error.message) ? 'Manca la query 192 su Supabase.' : `Non salvato: ${error.message}`) : 'Salvato ✓');
    if (!error) onSalvato();
  }
  async function elimina() {
    if (nPren > 0) { setEsito('Ha già delle prenotazioni: chiudilo invece di eliminarlo.'); return; }
    if (!confirm(`Eliminare «${s.titolo}» e il suo elenco allievi?`)) return;
    const { error } = await supabaseBrowser().from('biglietteria_spettacoli').delete().eq('id', s.id);
    if (error) setEsito(`Non eliminato: ${error.message}`); else onSalvato();
  }
  return (
    <details ref={rif} className="pannello bt-spettacolo" open={aperto}>
      <summary className="bt-sp-testa">
        <strong><span className="bt-sp-pallino" style={{ background: v.colore || coloreEvento(s.ordine) }} aria-hidden="true" />{s.ordine} · {v.titolo || 'Evento'}</strong>
        <span className="piccolo muto">{v.inizio ? quandoSpettacolo(daInput(v.inizio)) : ''}{v.capienza ? ` · ${v.capienza} posti` : ''}{centDa(v.contributo) ? ` · ${v.contributo} €` : ' · gratis'}{v.pagamento === 'ingresso' ? ' · all\'ingresso' : v.pagamento === 'evento' ? ' · durante l\'evento' : ''}{v.con_allievi ? ' · con allievi' : ''}{v.chiuso ? ' · chiuso' : ''}</span>
        <span className="bt-sp-apri piccolo"><span className="bt-sp-apri-chiuso">modifica ▾</span><span className="bt-sp-apri-aperto">chiudi ▴</span></span>
      </summary>
      {/* schede: una cosa alla volta (Generale · Biglietti e pagamento · Allievi · Opzioni extra · Pagina e ingresso) */}
      <nav className="bt-sp-schede" aria-label="Impostazioni dell'evento">
        <span className="bt-sp-schede-tit">Sezioni:</span>
        {[['base', 'Generale'], ['prezzi', 'Biglietti e pagamento'], ['allievi', v.con_allievi ? 'Allievi ✓' : 'Allievi'],
          ['extra', `Opzioni extra${extra.filter((o) => o.nome.trim()).length ? ` (${extra.filter((o) => o.nome.trim()).length})` : ''}`], ['pagina', 'Pagina e ingresso']].map(([k, t]) => (
          <button key={k} type="button" aria-pressed={sez === k} onClick={() => setSez(k)}>{t}</button>
        ))}
      </nav>
      <div className="bt-sp-griglia">
        {sez === 'base' && (
          <>
            <div className="campo c6"><label>Titolo</label><input value={v.titolo} onChange={set('titolo')} /></div>
            <div className="campo c4"><label>Giorno e ora</label><input type="datetime-local" value={v.inizio} onChange={set('inizio')} /></div>
            <div className="campo c2 bt-sp-colore"><label>Colore</label>
              <input type="color" value={v.colore || coloreEvento(s.ordine)} onChange={set('colore')} title="colore dell'evento (barra laterale, biglietti)" /></div>
            <div className="campo c3"><label>Capienza</label><input inputMode="numeric" value={v.capienza} onChange={set('capienza')} placeholder="senza limite" /></div>
            <div className="campo c3"><label>Max per prenotazione</label><input inputMode="numeric" value={v.max_per_prenotazione} onChange={set('max_per_prenotazione')} /></div>
            <label className="spunta c6 bt-sp-spunta"><input type="checkbox" checked={v.chiuso} onChange={set('chiuso')} /><span>prenotazioni chiuse <span className="piccolo muto">(online si chiudono comunque da sole alle 00:01 del giorno dell&apos;evento; la segreteria può sempre aggiungere e modificare)</span></span></label>
          </>
        )}

        {sez === 'prezzi' && (
          <>
            <div className="campo c3"><label>Contributo €</label><input inputMode="decimal" value={v.contributo} onChange={set('contributo')} placeholder="0 = gratis" /></div>
            <label className="spunta c3 bt-sp-spunta"><input type="checkbox" checked={v.contributo_per_posto} onChange={set('contributo_per_posto')} /><span>a persona</span></label>
            <div className="campo c6"><label>I biglietti si pagano</label>
              <select value={v.pagamento} onChange={set('pagamento')}>
                <option value="online">Online, prima dell&apos;evento</option>
                <option value="ingresso">All&apos;ingresso (lo incassa la scuola)</option>
                <option value="evento">Durante l&apos;evento (a chi lo fornisce)</option>
              </select></div>
            <p className="piccolo muto c12">Vale per contributo, tariffe e offerta. Le opzioni extra hanno ognuna il suo modo di pagamento (scheda «Opzioni extra»).
              Se in una prenotazione non resta niente da pagare online, è confermata subito e i biglietti partono per email.</p>

            {(v.biglietti_extra && v.con_allievi) || !v.con_allievi ? (
              <>
                <div className="bt-sp-sezione c12">Tariffe <span className="piccolo muto">({v.con_allievi ? 'per i biglietti oltre quelli inclusi' : 'vuoto = biglietti senza prezzo'})</span></div>
                {tariffe.map((t, k) => (
                  <div key={k} className="bt-extra-riga bt-riga-tariffa c12">
                    <input aria-label="Nome della tariffa" value={t.nome} onChange={setTar(k, 'nome')} placeholder="Intero, Ridotto…" />
                    <input aria-label="Prezzo in euro" inputMode="decimal" value={t.prezzo} onChange={setTar(k, 'prezzo')} placeholder="€" />
                    <input aria-label="Nota" value={t.nota} onChange={setTar(k, 'nota')} placeholder="Nota (es. fino a 12 anni)" />
                    <button type="button" className="link-btn piccolo pericolo" onClick={() => setTariffe((x) => x.filter((_, i) => i !== k))} aria-label="Togli la tariffa">✕</button>
                  </div>
                ))}
                <div className="c12"><button type="button" className="link-btn piccolo" onClick={() => setTariffe((x) => [...x, { nome: x.length ? 'Ridotto' : 'Intero', prezzo: '', nota: '' }])}>+ aggiungi una tariffa</button></div>
                {v.con_allievi && v.biglietti_extra && !tariffe.some((t) => t.nome.trim()) && <p className="piccolo rosso c12">Metti almeno una tariffa (es. Intero), altrimenti i biglietti in più risultano a 0 €.</p>}
              </>
            ) : <p className="piccolo muto c12">Per vendere biglietti oltre a quelli inclusi per ogni allievo, attivali nella scheda «Allievi».</p>}

            <div className="bt-sp-sezione c12">Raccolta fondi</div>
            <div className="campo c4"><select aria-label="Raccolta fondi" value={v.offerta_libera ? 'importi' : 'frase'} onChange={(e) => setV((x) => ({ ...x, offerta_libera: e.target.value === 'importi' }))}>
              <option value="importi">Importi (No, 5, 10, 20, altro)</option>
              <option value="frase">Solo una frase (o niente)</option>
            </select></div>
            {!v.offerta_libera && <div className="campo c8"><input aria-label="Frase al posto degli importi" value={v.frase_offerta} onChange={set('frase_offerta')} placeholder="es. Durante la festa potrai contribuire direttamente in sala. Grazie!" /></div>}
          </>
        )}

        {sez === 'allievi' && (
          <>
            <label className="spunta c12 bt-sp-spunta"><input type="checkbox" checked={v.con_allievi} onChange={set('con_allievi')} /><span><strong>Il pubblico sceglie l&apos;allievo che viene a vedere</strong></span></label>
            {v.con_allievi ? (
              <>
                <div className="campo c3"><label>Posti inclusi per allievo</label><input inputMode="numeric" value={v.posti_per_allievo} onChange={set('posti_per_allievo')} /></div>
                <div className="campo c3"><label>Posti liberi a tutti dal</label><input type="date" value={v.liberi_dal} onChange={set('liberi_dal')} /></div>
                <div className="campo c6"><label>Come si sceglie l&apos;allievo</label>
                  <select value={v.scelta_allievo} onChange={set('scelta_allievo')}>
                    <option value="gruppo">Prima il gruppo, poi l&apos;allievo</option>
                    <option value="nome">Scrivendo il nome</option>
                  </select></div>
                <label className="spunta c6 bt-sp-spunta"><input type="checkbox" checked={v.chiedi_nascita} onChange={set('chiedi_nascita')} /><span>conferma con la data di nascita</span></label>
                <label className="spunta c6 bt-sp-spunta"><input type="checkbox" checked={v.capienza_con_allievi} onChange={set('capienza_con_allievi')} />
                  <span>gli allievi in scena{nAllievi ? ` (${nAllievi}, quelli con almeno 1 posto)` : ''} occupano posti della capienza
                    {v.capienza_con_allievi && v.capienza !== '' && nAllievi > 0 && <span className="piccolo muto"> → posti per il pubblico: {v.capienza} − {nAllievi} = <b>{Math.max(Number(v.capienza) - nAllievi, 0)}</b></span>}</span></label>
                <label className="spunta c8 bt-sp-spunta"><input type="checkbox" checked={v.biglietti_extra} onChange={set('biglietti_extra')} />
                  <span>oltre ai posti inclusi (gratuiti) si possono prendere <strong>altri biglietti a pagamento</strong> (tariffe in «Biglietti e pagamento»)</span></label>
                {v.biglietti_extra && <div className="campo c4"><label>Al massimo in più per allievo</label>
                  <input inputMode="numeric" value={v.extra_max} onChange={set('extra_max')} placeholder="senza limite" /></div>}
                <label className="spunta c12 bt-sp-spunta"><input type="checkbox" checked={v.mostra_info_posti} onChange={set('mostra_info_posti')} />
                  <span>mostra nella prenotazione il riquadro «Posti riservati: ogni allievo/a ha N posti… · Posti ancora disponibili in sala»</span></label>
              </>
            ) : <p className="piccolo muto c12">Senza allievi chiunque prenota liberamente fino alla capienza.</p>}
          </>
        )}

        {sez === 'extra' && (
          <>
            <p className="piccolo muto c12">Pizza, bibite… Chi le lascia a 0 deve confermarlo. Ogni opzione può essere pagata in modo diverso dai biglietti.</p>
            {extra.map((o, k) => (
              <div key={k} className="bt-opzione c12">
                <input aria-label="Nome dell'opzione" value={o.nome} onChange={setOpz(k, 'nome')} placeholder="Nome (es. Pizza margherita)" />
                <input aria-label="Prezzo in euro" inputMode="decimal" value={o.prezzo} onChange={setOpz(k, 'prezzo')} placeholder="€" />
                <select aria-label="Come si paga" value={o.paga || 'biglietti'} onChange={setOpz(k, 'paga')}>
                  <option value="biglietti">si paga come i biglietti</option>
                  <option value="online">online, prima</option>
                  <option value="ingresso">all&apos;ingresso</option>
                  <option value="evento">durante l&apos;evento</option>
                </select>
                <input aria-label="Ordinabile entro il" type="date" value={o.entro} onChange={setOpz(k, 'entro')} title="ordinabile entro il" />
                <button type="button" className="link-btn piccolo pericolo" onClick={() => setExtra((x) => x.filter((_, n) => n !== k))} aria-label="Togli l'opzione">✕</button>
                <input className="bt-opzione-descr" aria-label="Descrizione" value={o.descrizione} onChange={setOpz(k, 'descrizione')} placeholder="Descrizione (es. pizza intera, ritiro al bar dalle 19:30)" />
              </div>
            ))}
            <div className="c12"><button type="button" className="link-btn piccolo" onClick={() => setExtra((x) => [...x, { id: '', nome: '', descrizione: '', prezzo: '', entro: '', paga: 'biglietti' }])}>+ aggiungi un&apos;opzione</button></div>
          </>
        )}

        {sez === 'pagina' && (
          <>
            <div className="campo c8"><label>Descrizione (nella pagina pubblica)</label><textarea rows={3} value={v.descrizione} onChange={set('descrizione')} /></div>
            <div className="c4 bt-sp-locandina"><Immagine url={v.locandina_url} cartella="biglietteria" etichetta="Locandina di questo evento" onChange={(url) => setV((x) => ({ ...x, locandina_url: url }))} /></div>
            {altri.length > 0 && (
              <div className="c12 bt-sp-accetta">
                <span className="piccolo"><strong>Scanner:</strong> i biglietti di questo evento si accettano anche durante l&apos;ingresso di:</span>
                {altri.map((a) => (
                  <label key={a.id} className="spunta bt-sp-spunta">
                    <input type="checkbox" checked={(v.accetta_durante || []).includes(a.id)}
                           onChange={(e) => setV((x) => ({ ...x, accetta_durante: e.target.checked ? [...(x.accetta_durante || []), a.id] : (x.accetta_durante || []).filter((y) => y !== a.id) }))} />
                    <span><span className="bt-sp-pallino" style={{ background: a.colore || coloreEvento(a.ordine) }} aria-hidden="true" />{oraSpettacolo(a.inizio)} {a.titolo}</span>
                  </label>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <div className="azioni">
        <button type="button" className="btn btn-primario btn-piccolo" onClick={salva}>Salva</button>
        <button type="button" className="link-btn piccolo pericolo" onClick={elimina}>Elimina</button>
        {esito && <span className="piccolo">{esito}</span>}
      </div>
    </details>
  );
}

// ---------------------------------------------------------------- elenco iscritti (un file per tutti gli spettacoli)
// colonne riconosciute dall'intestazione: Nome, Cognome, Gruppo (o Corso), Spettacolo (1, 2, l'ora o il titolo), Data di nascita.
// Oppure il file "a blocchi" della segreteria: una riga col nome del gruppo e «COGNOME E NOME», sotto i nominativi
// (numero e nome intero), poi il gruppo dopo, ecc. Lì lo spettacolo si sceglie al caricamento.
const NOMINATIVO = /cognome\s+e\s+nome|nome\s+e\s+cognome|nominativo|allievo|allieva/i;
function righeDaTabella(righe, opz = {}) {
  const pulite = righe.map((r) => r.map((c) => String(c ?? '').trim())).filter((r) => r.some((c) => c));
  if (!pulite.length) return { righe: [], manca: '' };
  const testa = pulite[0].map((c) => c.toLowerCase());
  const iNom = pulite[0].findIndex((c) => NOMINATIVO.test(c));
  if (iNom >= 0 && !testa.some((h) => h === 'nome' || h === 'cognome')) {
    // file a blocchi
    const altra = iNom === 0 ? 1 : 0;
    const voci = []; let gruppo = '';
    for (const r of pulite) {
      const a = r[altra] || '', n = r[iNom] || '';
      if (NOMINATIVO.test(n) || (!n && a && !/^\d+([.,]0+)?$/.test(a))) { gruppo = a; continue; }   // riga del gruppo
      if (n) voci.push({ intero: n, gruppoIntero: gruppo });
    }
    const ordine = opz.ordine || indovinaOrdine(voci.map((v) => v.intero));
    return {
      manca: '', blocchi: true, ordine,
      righe: voci.map((v, k) => {
        const sep = opz.correzioni?.[k] || separaNome(v.intero, ordine);
        return { ...sep, intero: v.intero, gruppo: opz.accorcia === false ? v.gruppoIntero : accorciaGruppo(v.gruppoIntero), spettacolo: opz.spettacolo || '', nascita: null, nascitaTesto: '' };
      }),
    };
  }
  const col = (...parole) => testa.findIndex((h) => parole.some((p) => h.includes(p)));
  const iC = col('cognome');
  const iN = testa.findIndex((h, k) => h.includes('nome') && k !== iC);
  const iG = col('gruppo', 'corso', 'classe');
  const iS = col('spettacolo', 'show', 'evento', 'turno');
  const iD = col('nascita', 'nato', 'data');
  if (iN < 0) return { righe: [], manca: 'Nella prima riga servono le intestazioni «Nome» e «Cognome» (meglio anche Gruppo, Spettacolo, Data di nascita), oppure il file a blocchi con «COGNOME E NOME».' };
  return {
    manca: '', senzaSpettacolo: iS < 0,
    righe: pulite.slice(1).map((r) => {
      const d = iD >= 0 ? r[iD] : '';
      return { nome: r[iN] || '', cognome: iC >= 0 ? r[iC] || '' : '', gruppo: iG >= 0 ? r[iG] || '' : '', spettacolo: (iS >= 0 ? r[iS] : '') || opz.spettacolo || '',
               nascita: d ? (/^\d+(\.\d+)?$/.test(d) ? dataDaExcel(d) : leggiData(d)) : null, nascitaTesto: d };
    }).filter((x) => x.nome),
  };
}

// posti di un singolo allievo/a: vuoto = quelli dell'evento; un numero = solo per lui/lei (query 191)
function PostiAllievo({ a, base, usati, onFatto }) {
  // freccia ▼/▲: cambia di 1 e si salva da sola (mezzo secondo dopo l'ultimo tocco). Uguale all'evento = torna «normale».
  const [n, setN] = useState(a.posti ?? base);
  const [stato, setStato] = useState('');
  const timer = useRef(null);
  const salvato = useRef(a.posti ?? null);
  async function salva(valore) {
    const daSalvare = valore === base ? null : valore;
    if (daSalvare === salvato.current) { setStato(''); return; }
    setStato('salvo…');
    const { error } = await supabaseBrowser().from('biglietteria_allievi').update({ posti: daSalvare }).eq('id', a.id);
    if (error) { setStato(/posti/.test(error.message) ? 'manca la query 191' : 'non salvato'); return; }
    salvato.current = daSalvare;
    setStato('salvato ✓'); onFatto();
  }
  function cambia(d) {
    const nuovo = Math.max(0, Math.min(99, n + d));
    if (nuovo === n) return;
    setN(nuovo); setStato('…');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => salva(nuovo), 500);
  }
  useEffect(() => () => clearTimeout(timer.current), []);
  const diverso = n !== base;
  return (
    <span className={`bt-posti-allievo${diverso ? ' diverso' : ''}`}>
      <span className="piccolo muto bt-posti-etichetta">{usati ? `${usati} usati · ` : ''}posti</span>
      <button type="button" className="bt-freccia" onClick={() => cambia(-1)} disabled={n <= 0} aria-label={`Un posto in meno per ${a.nome} ${a.cognome}`}>▼</button>
      <strong className="bt-posti-n" aria-live="polite">{n}</strong>
      <button type="button" className="bt-freccia" onClick={() => cambia(1)} disabled={n >= 99} aria-label={`Un posto in più per ${a.nome} ${a.cognome}`}>▲</button>
      {/* il ↺ c'è sempre (invisibile se non serve), così i numeri restano tutti in colonna */}
      <button type="button" className="link-btn piccolo bt-posti-reset" style={diverso ? undefined : { visibility: 'hidden' }} tabIndex={diverso ? 0 : -1} aria-hidden={!diverso}
              onClick={() => { setN(base); clearTimeout(timer.current); salva(base); }} title={`Torna a ${base}, come l'evento`}>↺ {base}</button>
      <span className="piccolo bt-posti-stato">{stato === 'salvato ✓' ? '✓' : stato}</span>
    </span>
  );
}

// stampa / esporta l'elenco allievi di un evento, così com'è filtrato e ordinato a schermo
const SCAPPA = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function stampaAllievi(s, elenco, base, filtro, ordina, prenotati = {}) {
  const righe = [...elenco];
  const perGruppo = ordina === 'gruppo';
  const blocchi = perGruppo
    ? [...new Set(righe.flatMap((a) => (a.gruppo || 'Altri').split(' | ')))].sort((x, y) => x.localeCompare(y, 'it')).map((g) => [g, righe.filter((a) => (a.gruppo || 'Altri').split(' | ').includes(g)).sort((x, y) => x.cognome.localeCompare(y.cognome, 'it') || x.nome.localeCompare(y.nome, 'it'))])
    : [['', righe]];
  const tabella = (lista) => `<table><thead><tr><th>#</th><th>${ordina === 'nome' ? 'Nome Cognome' : 'Cognome Nome'}</th><th>Gruppo</th><th>Posti</th><th>Prenotati</th><th>Data di nascita</th></tr></thead><tbody>${
    lista.map((a, i) => `<tr><td>${i + 1}</td><td>${SCAPPA(ordina === 'nome' ? `${a.nome} ${a.cognome}` : `${a.cognome} ${a.nome}`)}</td><td>${SCAPPA((a.gruppo || '').replaceAll(' | ', ', '))}</td><td class="n">${a.posti ?? base}</td><td class="n">${prenotati[a.id] || ''}</td><td>${a.data_nascita ? SCAPPA(new Date(a.data_nascita).toLocaleDateString('it-IT')) : ''}</td></tr>`).join('')}</tbody></table>`;
  const titoloFiltro = TITOLO_FILTRO(filtro, base) ? ` · ${TITOLO_FILTRO(filtro, base)}` : '';
  // si stampa dalla pagina stessa (niente finestre nuove: i browser e le regole di sicurezza del sito le bloccano)
  document.getElementById('stampa-allievi')?.remove();
  const box = document.createElement('div');
  box.id = 'stampa-allievi';
  box.innerHTML = `<h1>${SCAPPA(s.titolo)}</h1><p>Elenco allievi${titoloFiltro} · ${righe.length} allievi · posti in totale ${righe.reduce((n, a) => n + (a.posti ?? base), 0)}</p>${
    blocchi.map(([g, l]) => `${g ? `<h2>${SCAPPA(g)} (${l.length})</h2>` : ''}${tabella(l)}`).join('')}`;
  document.body.appendChild(box);
  document.body.classList.add('stampa-solo-allievi');
  const fine = () => { document.body.classList.remove('stampa-solo-allievi'); box.remove(); window.removeEventListener('afterprint', fine); };
  window.addEventListener('afterprint', fine);
  setTimeout(() => window.print(), 50);
}
// nome dei filtri dell'elenco allievi (chip sopra l'elenco)
const TITOLO_FILTRO = (f, base) => ({ zero: 'senza posti', piu: `con più di ${base} posti`, meno: `con meno di ${base} posti`, si: 'hanno prenotato', no: 'non hanno ancora prenotato' }[f] || '');
function esportaAllievi(s, elenco, base, prenotati = {}) {
  const c = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const righe = [['Cognome', 'Nome', 'Gruppo', 'Posti', 'Prenotati', 'Data di nascita'],
    ...elenco.map((a) => [a.cognome, a.nome, (a.gruppo || '').replaceAll(' | ', ', '), a.posti ?? base, prenotati[a.id] || 0, a.data_nascita || ''])];
  const blob = new Blob([String.fromCharCode(0xFEFF) + righe.map((r) => r.map(c).join(';')).join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `allievi-${(s.titolo || 'evento').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}.csv`; a.click(); URL.revokeObjectURL(a.href);
}

// correggere i dati di un allievo: nome, cognome, gruppi, data di nascita (le sue prenotazioni prendono il nome nuovo)
function ModificaAllievo({ a, onChiudi, onFatto }) {
  const [v, setV] = useState({ nome: a.nome || '', cognome: a.cognome || '', gruppi: (a.gruppo || '').split(' | ').filter(Boolean).join(', '), nascita: a.data_nascita || '' });
  const [esito, setEsito] = useState('');
  const [invio, setInvio] = useState(false);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  async function salva() {
    const nome = v.nome.trim(), cognome = v.cognome.trim();
    if (!nome || !cognome) { setEsito('Scrivi nome e cognome.'); return; }
    const gruppo = v.gruppi.split(/[,;·|]/).map((g) => g.trim()).filter(Boolean).filter((g, i, l) => l.indexOf(g) === i).join(' | ') || null;
    setInvio(true); setEsito('');
    const db = supabaseBrowser();
    const { error } = await db.from('biglietteria_allievi').update({ nome, cognome, gruppo, data_nascita: v.nascita || null }).eq('id', a.id);
    if (!error && (nome !== a.nome || cognome !== a.cognome)) {
      await db.from('biglietteria_prenotazioni').update({ allievo_nome: `${nome} ${cognome}` }).eq('allievo_id', a.id);
    }
    setInvio(false);
    if (error) { setEsito(`Non salvato: ${error.message}`); return; }
    onFatto(); onChiudi();
  }
  return (
    <li className="bt-modifica-allievo">
      <div className="campo"><label htmlFor={`ma-n-${a.id}`}>Nome</label><input id={`ma-n-${a.id}`} value={v.nome} onChange={set('nome')} autoFocus /></div>
      <div className="campo"><label htmlFor={`ma-c-${a.id}`}>Cognome</label><input id={`ma-c-${a.id}`} value={v.cognome} onChange={set('cognome')} /></div>
      <div className="campo"><label htmlFor={`ma-g-${a.id}`}>Gruppi (separati da virgola)</label><input id={`ma-g-${a.id}`} value={v.gruppi} onChange={set('gruppi')} /></div>
      <div className="campo"><label htmlFor={`ma-d-${a.id}`}>Data di nascita</label><input id={`ma-d-${a.id}`} type="date" value={v.nascita} onChange={set('nascita')} /></div>
      <div className="azioni">
        <button type="button" className="btn btn-primario btn-piccolo" disabled={invio} onClick={salva}>{invio ? 'Salvo…' : 'Salva'}</button>
        <button type="button" className="link-btn piccolo" onClick={onChiudi}>annulla</button>
        {esito && <span className="piccolo rosso">{esito}</span>}
      </div>
    </li>
  );
}

// «+ Aggiungi allievo» dentro un evento: una persona nuova a mano, senza ricaricare il file
function NuovoAllievo({ s, gruppi, onFatto }) {
  const [aperto, setAperto] = useState(false);
  const [v, setV] = useState({ nome: '', cognome: '', gruppo: '', nascita: '', posti: '' });
  const [esito, setEsito] = useState('');
  const [invio, setInvio] = useState(false);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  async function salva() {
    const nome = v.nome.trim(), cognome = v.cognome.trim();
    if (!nome || !cognome) { setEsito('Scrivi nome e cognome.'); return; }
    setInvio(true); setEsito('');
    const { error } = await supabaseBrowser().from('biglietteria_allievi').insert({
      spettacolo_id: s.id, palestra_id: s.palestra_id, nome, cognome,
      gruppo: v.gruppo.trim() || null, data_nascita: v.nascita || null,
      ...(v.posti.trim() !== '' ? { posti: Math.min(99, parseInt(v.posti, 10) || 0) } : {}),
    });
    setInvio(false);
    if (error) { setEsito(`Non aggiunto: ${error.message}`); return; }
    setEsito(`Aggiunto ✓ ${nome} ${cognome}`);
    setV((x) => ({ nome: '', cognome: '', gruppo: x.gruppo, nascita: '', posti: '' }));   // il gruppo resta: comodo per aggiungerne altri
    onFatto();
  }
  if (!aperto) return <button type="button" className="btn btn-piccolo bt-piu" onClick={() => setAperto(true)}>+ Aggiungi allievo</button>;
  return (
    <div className="bt-nuovo-allievo">
      <div className="campo"><label htmlFor={`na-n-${s.id}`}>Nome</label><input id={`na-n-${s.id}`} value={v.nome} onChange={set('nome')} autoFocus /></div>
      <div className="campo"><label htmlFor={`na-c-${s.id}`}>Cognome</label><input id={`na-c-${s.id}`} value={v.cognome} onChange={set('cognome')} /></div>
      <div className="campo"><label htmlFor={`na-g-${s.id}`}>Gruppo</label>
        <input id={`na-g-${s.id}`} list={`na-gl-${s.id}`} value={v.gruppo} onChange={set('gruppo')} placeholder="scegli o scrivine uno nuovo" />
        <datalist id={`na-gl-${s.id}`}>{gruppi.filter((g) => g !== 'Altri').map((g) => <option key={g} value={g} />)}</datalist></div>
      <div className="campo"><label htmlFor={`na-p-${s.id}`}>Posti (vuoto = {s.posti_per_allievo}, come l&apos;evento)</label>
        <input id={`na-p-${s.id}`} inputMode="numeric" value={v.posti} placeholder={String(s.posti_per_allievo)} onChange={(e) => setV((x) => ({ ...x, posti: e.target.value.replace(/\D/g, '') }))} /></div>
      <div className="campo"><label htmlFor={`na-d-${s.id}`}>Data di nascita (facoltativa)</label><input id={`na-d-${s.id}`} type="date" value={v.nascita} onChange={set('nascita')} /></div>
      <div className="azioni">
        <button type="button" className="btn btn-primario btn-piccolo" disabled={invio} onClick={salva}>{invio ? 'Un attimo…' : 'Aggiungi'}</button>
        <button type="button" className="link-btn piccolo" onClick={() => { setAperto(false); setEsito(''); }}>chiudi</button>
        {esito && <span className="piccolo" role="status">{esito}</span>}
      </div>
    </div>
  );
}

function Allievi({ b, spettacoli, allievi, prenotati, onFatto }) {
  const [tabella, setTabella] = useState(null);        // righe lette dal file o incollate
  const [testo, setTesto] = useState('');
  const [sostituisci, setSostituisci] = useState(false);
  const [esito, setEsito] = useState('');
  const [cerca, setCerca] = useState('');
  const [filtroPosti, setFiltroPosti] = useState({});   // evento → '' | 'zero' | 'piu' | 'meno'
  const [ordina, setOrdina] = useState('cognome');        // cognome · nome · gruppo · posti
  const [modifico, setModifico] = useState(null);          // `${gruppo}-${id}` della riga aperta in modifica
  const [apriCarica, setApriCarica] = useState(false);     // riquadro «Carica da Excel» (aperto da solo se l'elenco è vuoto)
  const [info, setInfo] = useState(false);                 // «Come funziona», a scomparsa
  const [evSel, setEvSel] = useState('');                  // evento mostrato (uno alla volta: meno scorrimento)
  const conAllieviSp = spettacoli.filter((x) => x.con_allievi);
  const [spScelto, setSpScelto] = useState(conAllieviSp.length === 1 ? conAllieviSp[0].id : '');
  const [ordineNomi, setOrdineNomi] = useState('');        // '' = indovinato dal file
  const [accorcia, setAccorcia] = useState(true);
  const [correzioni, setCorrezioni] = useState({});
  const letto = useMemo(() => {
    const opz = { spettacolo: spScelto, ordine: ordineNomi || undefined, accorcia, correzioni };
    if (tabella) return righeDaTabella(tabella, opz);
    const t = testo.replace(/^\uFEFF/, '').trim();
    if (!t) return { righe: [], manca: '' };
    if (t.includes('\t')) return righeDaTabella(t.split(/\r?\n/).map((r) => r.split('\t')), opz);
    const { intestazioni, righe } = leggiCsv(t);
    return righeDaTabella([intestazioni, ...righe.map((x) => intestazioni.map((h) => x[h]))], opz);
  }, [tabella, testo, spScelto, ordineNomi, accorcia, correzioni]);
  const serveSpettacolo = (letto.blocchi || letto.senzaSpettacolo) && letto.righe.length > 0;
  const dubbi = letto.righe.map((r, k) => ({ r, k })).filter(({ r }) => r.dubbio);
  const gruppiLetti = [...new Set(letto.righe.map((r) => r.gruppo))];
  const piuGruppi = (() => { const c = {}; letto.righe.forEach((r) => { const n = `${r.nome} ${r.cognome}`.toLowerCase(); c[n] = (c[n] || 0) + 1; }); return Object.values(c).filter((n) => n > 1).length; })();
  const senzaData = letto.righe.filter((r) => !r.nascita).length;
  async function file(e) {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
    setEsito('');
    try {
      setCorrezioni({}); setOrdineNomi('');
      if (/\.xlsx$/i.test(f.name)) { setTabella(await righeXlsx(f)); setTesto(''); }
      else if (/\.(csv|txt)$/i.test(f.name)) { setTesto(await f.text()); setTabella(null); }
      else if (/\.numbers$/i.test(f.name)) setEsito('È un file di Numbers (Mac/iPhone): aprilo in Numbers e fai File → Esporta come → CSV (o Excel), poi carica quello.');
      else setEsito('Carica un file Excel (.xlsx) o CSV. Un .xls vecchio: aprilo in Excel e salvalo come .xlsx.');
    } catch { setEsito('Non riesco a leggere il file: salvalo come .xlsx o CSV e riprova.'); }
  }
  async function carica() {
    setEsito('');
    if (serveSpettacolo && !spScelto) { setEsito('Scegli per quale spettacolo è questo elenco.'); return; }
    if (letto.righe.some((r) => !r.cognome)) { setEsito('Ci sono righe senza cognome: correggile qui sopra.'); return; }
    const righe = letto.righe.map(({ nome, cognome, gruppo, spettacolo, nascita }) => ({ nome, cognome, gruppo, spettacolo, nascita }));
    const { data, error } = await supabaseBrowser().rpc('biglietteria_carica_allievi', { p_biglietteria: b.id, p_righe: righe, p_sostituisci: sostituisci });
    if (error) { setEsito(`Non caricato: ${error.message}`); return; }
    const sc = data.scartate || [];
    setEsito(`${data.nuovi} aggiunti, ${data.aggiornati} aggiornati${data.tolti ? `, ${data.tolti} tolti` : ''} · ${data.totale} in elenco`
      + (data.senza_nascita ? ` · ${data.senza_nascita} senza data di nascita (per loro non si chiede)` : '')
      + (sc.length ? `. Saltati ${sc.length} (spettacolo non riconosciuto): ${sc.slice(0, 8).join(', ')}${sc.length > 8 ? '…' : ''}` : ''));
    setTesto(''); setTabella(null); onFatto();
  }
  async function togli(a) {
    if (prenotati[a.id]) { setEsito(`${a.nome} ha già delle prenotazioni: non si può togliere.`); return; }
    const { error } = await supabaseBrowser().from('biglietteria_allievi').delete().eq('id', a.id);
    if (error) setEsito(`Non tolto: ${error.message}`); else onFatto();
  }
  const q = cerca.trim().toLowerCase();
  const conAllievi = spettacoli.filter((s) => s.con_allievi);
  const mostraCarica = apriCarica || allievi.length === 0 || letto.righe.length > 0 || !!letto.manca;
  const evento = conAllievi.find((x) => x.id === evSel) || conAllievi[0];
  return (
    <>
      <div className="bt-al-testa">
        {conAllievi.length > 1 && (
          <nav className="bt-al-eventi" aria-label="Evento">
            {conAllievi.map((x) => (
              <button key={x.id} type="button" aria-pressed={evento?.id === x.id} onClick={() => setEvSel(x.id)} style={{ '--colore-evento': x.colore || coloreEvento(x.ordine) }}>
                <span className="bt-sp-pallino" aria-hidden="true" />{x.ordine} · {x.titolo}
                <span className="bt-al-n">{allievi.filter((a) => a.spettacolo_id === x.id).length}</span>
              </button>
            ))}
          </nav>
        )}
        <div className="bt-al-comandi">
          <button type="button" className="btn btn-piccolo" aria-expanded={mostraCarica} onClick={() => setApriCarica((x) => !x)}>⬆ Carica da Excel</button>
          <button type="button" className="link-btn piccolo" aria-expanded={info} onClick={() => setInfo((x) => !x)}>ⓘ Come funziona</button>
        </div>
      </div>
      {info && (
        <div className="bt-al-info piccolo">
          <p>Il pubblico sceglie evento → gruppo → allievo (vede solo nome e iniziale del cognome) e, se nell&apos;evento è attivo, conferma con la data di nascita
            dell&apos;allievo (si toglie in Eventi → Allievi). Ogni allievo ha i suoi posti fino al giorno «posti liberi a tutti»: da lì chiunque prenota quelli rimasti.</p>
          <p>Online si prenotano solo i posti standard; chi ne ha di più li aggiunge la segreteria («Aggiungi iscritti a mano»). Chi ha 0 posti (quota non saldata) non può prenotare.</p>
          <p>Il file: un solo Excel o CSV per tutti gli eventi, prima riga <strong>Nome, Cognome, Gruppo, Spettacolo, Data di nascita</strong>. In «Spettacolo» il numero
            ({conAllievi.map((x) => `${x.ordine} = ${x.titolo}`).join(', ')}), l&apos;ora o una parola del titolo. Ricaricandolo, chi c&apos;è già viene aggiornato.</p>
        </div>
      )}
      {mostraCarica && (
      <section className="pannello bt-carica">
        <div className="bt-carica-testa">
          <h3>Carica gli iscritti da Excel</h3>
          {allievi.length > 0 && <button type="button" className="link-btn piccolo" onClick={() => { setApriCarica(false); setTesto(''); setTabella(null); }}>chiudi</button>}
        </div>
        <p className="piccolo muto">Colonne: <strong>Nome, Cognome, Gruppo, Spettacolo, Data di nascita</strong> ({conAllievi.map((x) => `${x.ordine} = ${x.titolo}`).join(' · ')}). Dettagli in «Come funziona».</p>
        <div className="azioni">
          <input type="file" accept=".xlsx,.csv,.txt,.numbers,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={file} aria-label="File Excel o CSV" />
          <label className="spunta"><input type="checkbox" checked={sostituisci} onChange={(e) => setSostituisci(e.target.checked)} /><span>sostituisci l&apos;elenco degli spettacoli di questo file (restano quelli con prenotazioni)</span></label>
        </div>
        <div className="campo">
          <label htmlFor="ba-incolla">…oppure incolla qui le colonne copiate da Excel (con la riga delle intestazioni)</label>
          <textarea id="ba-incolla" rows={3} value={testo} onChange={(e) => { setTesto(e.target.value); setTabella(null); }}
                    placeholder={'Nome\tCognome\tGruppo\tSpettacolo\tData di nascita\nSofia\tRossi\tAerea Kids 1\t1\t12/05/2015'} />
        </div>
        {letto.manca && <div className="errore" role="alert">{letto.manca}</div>}
        {letto.righe.length > 0 && (
          <>
            {(serveSpettacolo || letto.blocchi) && (
              <div className="bt-campi bt-carica-opzioni">
                {serveSpettacolo && (
                  <div className="campo"><label htmlFor="ba-sp">Questo elenco è per lo spettacolo</label>
                    <select id="ba-sp" value={spScelto} onChange={(e) => setSpScelto(e.target.value)}>
                      <option value="">— scegli —</option>
                      {conAllieviSp.map((x) => <option key={x.id} value={x.id}>{x.ordine} · {x.titolo}</option>)}
                    </select></div>
                )}
                {letto.blocchi && (
                  <div className="campo"><label htmlFor="ba-ord">Nel file i nominativi sono scritti</label>
                    <select id="ba-ord" value={letto.ordine} onChange={(e) => { setOrdineNomi(e.target.value); setCorrezioni({}); }}>
                      <option value="nome_cognome">Nome Cognome (es. Sofia Rossi)</option>
                      <option value="cognome_nome">Cognome Nome (es. Rossi Sofia)</option>
                    </select></div>
                )}
                {letto.blocchi && (
                  <label className="spunta bt-largo"><input type="checkbox" checked={accorcia} onChange={(e) => setAccorcia(e.target.checked)} />
                    <span>Accorcia i nomi dei gruppi (togli giorni e orari): {gruppiLetti.slice(0, 8).join(' · ')}</span></label>
                )}
              </div>
            )}
            {letto.blocchi && <p className="piccolo muto">File a blocchi: {letto.righe.length} nominativi in {gruppiLetti.length} gruppi{piuGruppi ? ` · ${piuGruppi} allievi sono in più gruppi: si salvano una volta sola e compaiono in ognuno dei loro gruppi` : ''}.
              Nel file non c&apos;è la data di nascita: per questi allievi non verrà chiesta (in Eventi puoi togliere la domanda).</p>}
            {dubbi.length > 0 && (
              <div className="bt-dubbi">
                <strong className="piccolo">Controlla nome e cognome ({dubbi.length}: tre parole o più, o una sola)</strong>
                {dubbi.map(({ r, k }) => (
                  <div key={k} className="bt-dubbio">
                    <span className="piccolo muto">{r.intero}</span>
                    <input aria-label={`Nome di ${r.intero}`} value={r.nome} onChange={(e) => setCorrezioni((c) => ({ ...c, [k]: { nome: e.target.value, cognome: r.cognome, dubbio: true } }))} placeholder="Nome" />
                    <input aria-label={`Cognome di ${r.intero}`} value={r.cognome} onChange={(e) => setCorrezioni((c) => ({ ...c, [k]: { nome: r.nome, cognome: e.target.value, dubbio: true } }))} placeholder="Cognome" />
                  </div>
                ))}
              </div>
            )}
            <div className="bt-anteprima">
              <table>
                <thead><tr><th>Nome</th><th>Cognome</th><th>Gruppo</th><th>Spettacolo</th><th>Nascita</th></tr></thead>
                <tbody>{letto.righe.slice(0, 6).map((r, k) => (
                  <tr key={k}><td>{r.nome}</td><td>{r.cognome}</td><td>{r.gruppo}</td><td>{conAllieviSp.find((x) => x.id === r.spettacolo)?.titolo || r.spettacolo}</td>
                    <td className={r.nascita ? '' : 'rosso'}>{r.nascita ? dataBreve(r.nascita) : (r.nascitaTesto || 'manca')}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <p className="piccolo">{letto.righe.length} righe{letto.righe.length > 6 ? ' (qui le prime 6)' : ''}
              {senzaData ? ` · ${senzaData} senza data di nascita valida: per loro non verrà chiesta` : ''}
              {' '}<button type="button" className="btn btn-primario btn-piccolo" onClick={carica}>Carica {letto.righe.length}</button></p>
          </>
        )}
      </section>
      )}
      {esito && <p className="piccolo bt-al-esito" role="status">{esito}</p>}

      {conAllievi.filter((x) => x.id === evento?.id).map((s) => {
        const di = allievi.filter((a) => a.spettacolo_id === s.id);
        // riepilogo dei posti per allievo (frecce ▼▲ / query): senza posti, con posti in più, con meno posti
        const base = s.posti_per_allievo;
        const zero = di.filter((a) => a.posti === 0), piu = di.filter((a) => a.posti != null && a.posti > base), meno = di.filter((a) => a.posti != null && a.posti > 0 && a.posti < base);
        const extraTot = piu.reduce((n, a) => n + a.posti - base, 0);
        const postiTot = di.reduce((n, a) => n + (a.posti ?? base), 0);
        const fp = filtroPosti[s.id] || '';
        // chi ha già prenotato (anche da pagare) e chi manca (esclusi quelli senza posti, che non possono prenotare)
        const hanno = di.filter((a) => prenotati[a.id] > 0), mancano = di.filter((a) => !prenotati[a.id] && a.posti !== 0);
        const visti = di.filter((a) => (!q || `${a.nome} ${a.cognome} ${a.gruppo || ''}`.toLowerCase().includes(q))
          && (!fp || (fp === 'zero' && a.posti === 0) || (fp === 'piu' && a.posti != null && a.posti > base) || (fp === 'meno' && a.posti != null && a.posti > 0 && a.posti < base)
            || (fp === 'si' && prenotati[a.id] > 0) || (fp === 'no' && !prenotati[a.id] && a.posti !== 0)));
        const scegli = (k) => setFiltroPosti((x) => ({ ...x, [s.id]: x[s.id] === k ? '' : k }));
        const cmp = (x, y) => String(x || '').localeCompare(String(y || ''), 'it', { sensitivity: 'base' });
        const perCognome = (a, b2) => cmp(a.cognome, b2.cognome) || cmp(a.nome, b2.nome);
        visti.sort(ordina === 'nome' ? (a, b2) => cmp(a.nome, b2.nome) || cmp(a.cognome, b2.cognome)
          : ordina === 'gruppo' ? (a, b2) => cmp(a.gruppo || 'Altri', b2.gruppo || 'Altri') || perCognome(a, b2)
            : ordina === 'posti' ? (a, b2) => (a.posti ?? base) - (b2.posti ?? base) || perCognome(a, b2) : perCognome);
        const gruppi = [...new Set(di.flatMap((a) => (a.gruppo || 'Altri').split(' | ')))].sort();
        return (
          <section key={s.id} className="pannello bt-al-sez">
            <div className="bt-al-sez-testa">
              <h3>{s.ordine} · {s.titolo} <span className="muto piccolo">· {di.length} allievi in {gruppi.length} gruppi · {s.posti_per_allievo} posti ciascuno</span></h3>
              <NuovoAllievo s={s} gruppi={gruppi} onFatto={onFatto} />
            </div>
            {di.length > 0 && (
              <div className="bt-posti-riep">
                <span className="piccolo">Posti riservati agli allievi: <strong>{postiTot}</strong>{s.capienza_con_allievi ? <> · in scena <strong>{di.length - zero.length}</strong></> : ''}</span>
                {s.capienza != null && postiTot + (s.capienza_con_allievi ? di.length - zero.length : 0) > s.capienza && (
                  <span className="bt-sfora piccolo" role="alert">⚠ {s.capienza_con_allievi ? `posti riservati ${postiTot} + allievi in scena ${di.length - zero.length} = ${postiTot + di.length - zero.length}` : `posti riservati ${postiTot}`}: più della capienza ({s.capienza}) di {postiTot + (s.capienza_con_allievi ? di.length - zero.length : 0) - s.capienza}. Le prenotazioni si fermano quando la sala è piena.</span>
                )}
                {zero.length > 0 && <button type="button" className="bt-chip rosso" aria-pressed={fp === 'zero'} onClick={() => scegli('zero')}>{zero.length} senza posti</button>}
                {piu.length > 0 && <button type="button" className="bt-chip arancio" aria-pressed={fp === 'piu'} onClick={() => scegli('piu')}>{piu.length} con più di {base} posti (+{extraTot})</button>}
                {meno.length > 0 && <button type="button" className="bt-chip" aria-pressed={fp === 'meno'} onClick={() => scegli('meno')}>{meno.length} con meno di {base} posti</button>}
                <span className="bt-chip-sep" aria-hidden="true" />
                <button type="button" className="bt-chip verde" aria-pressed={fp === 'si'} onClick={() => scegli('si')}>{hanno.length} hanno prenotato</button>
                <button type="button" className="bt-chip blu" aria-pressed={fp === 'no'} onClick={() => scegli('no')}>{mancano.length} non hanno ancora prenotato</button>
                {fp && <button type="button" className="link-btn piccolo" onClick={() => scegli(fp)}>mostra tutti</button>}
              </div>
            )}
            {di.length > 0 && (
              <div className="bt-al-elenco">
                <div className="bt-elenco-barra">
                  <input className="bt-cerca" type="search" value={cerca} onChange={(e) => setCerca(e.target.value)} placeholder="Cerca allievo/a o gruppo" aria-label="Cerca allievo" />
                  <button type="button" className="btn btn-piccolo" onClick={() => stampaAllievi(s, visti, base, fp, ordina, prenotati)}>Stampa</button>
                  <button type="button" className="btn btn-piccolo" onClick={() => esportaAllievi(s, visti, base, prenotati)}>Esporta CSV</button>
                  <label className="piccolo bt-ordina">Ordina per{' '}
                    <select value={ordina} onChange={(e) => setOrdina(e.target.value)}>
                      <option value="cognome">cognome</option>
                      <option value="nome">nome</option>
                      <option value="gruppo">gruppo</option>
                      <option value="posti">posti</option>
                    </select></label>
                  <span className="piccolo muto bt-al-conta">{visti.length === di.length ? `${di.length} allievi` : `${visti.length} di ${di.length}${fp ? ` · ${TITOLO_FILTRO(fp, base)}` : ''}`}</span>
                </div>
                {visti.length === 0 && <p className="piccolo muto">Nessun allievo con questi filtri.</p>}
                <ul className="bt-allievi">
                  {(ordina === 'gruppo'
                    // per gruppo: chi è in più gruppi compare sotto ognuno
                    ? visti.flatMap((a) => (a.gruppo || 'Altri').split(' | ').map((g) => ({ a, g }))).sort((x, y) => cmp(x.g, y.g) || perCognome(x.a, y.a))
                    : visti.map((a) => ({ a, g: null }))).map(({ a, g }, i, tutte) => (
                    <Fragment key={`${g || ''}-${a.id}`}>
                    {g && g !== tutte[i - 1]?.g && <li className="bt-gruppo-testa">{g} <span className="muto">({tutte.filter((x) => x.g === g).length})</span></li>}
                    <li className="bt-al-riga"><span className="bt-al-chi"><span className="bt-al-nome">{ordina === 'nome' ? `${a.nome} ${a.cognome}` : `${a.cognome} ${a.nome}`}</span><span className="muto bt-al-gruppi">{(a.gruppo || 'Altri').replaceAll(' | ', ' · ')}{a.data_nascita ? ` · ${dataBreve(a.data_nascita)}` : ' · senza data'}</span></span>
                      <PostiAllievo a={a} base={s.posti_per_allievo} usati={prenotati[a.id] || 0} onFatto={onFatto} />
                      <span className="bt-azioni-allievo">
                        <button type="button" className="link-btn piccolo" onClick={() => setModifico((x) => (x === `${g || ''}-${a.id}` ? null : `${g || ''}-${a.id}`))} aria-label={`Modifica ${a.nome}`}>modifica</button>
                        <button type="button" className="link-btn piccolo pericolo" onClick={() => togli(a)} aria-label={`Togli ${a.nome}`}>togli</button>
                      </span></li>
                    {modifico === `${g || ''}-${a.id}` && <ModificaAllievo a={a} onChiudi={() => setModifico(null)} onFatto={onFatto} />}
                    </Fragment>
                  ))}
                </ul>
              </div>
            )}
          </section>
        );
      })}
    </>
  );
}

// ---------------------------------------------------------------- una prenotazione
// modifica di una prenotazione dalla segreteria (query 176): dati e nomi sempre; persone ed extra finché non è pagata
// scelta della tariffa di una persona (segreteria): i posti inclusi li calcola il database al salvataggio
const conTariffe = (s) => !!s && (s.tariffe || []).length > 0 && ((s.con_allievi && s.biglietti_extra) || !s.con_allievi);
function SceltaTariffa({ s, valore, onChange, incluso }) {
  if (!conTariffe(s)) return null;
  if (incluso) return <span className="piccolo muto">incluso</span>;
  return (
    <select aria-label="Tariffa" value={valore || s.tariffe[0].id} onChange={(e) => onChange(e.target.value)}>
      {s.tariffe.map((t) => <option key={t.id} value={t.id}>{t.nome} · {euro(t.prezzo_cent || 0)}</option>)}
    </select>
  );
}

function ModificaPrenotazione({ p, s, onFatto, onChiudi }) {
  const aperta = p.stato === 'da_pagare';
  const [v, setV] = useState({ nome: p.nome, cognome: p.cognome, email: p.email, telefono: p.telefono || '' });
  const [persone, setPersone] = useState((p.partecipanti || []).length ? p.partecipanti.map((x) => ({ ...x })) : [{ nome: p.nome, cognome: p.cognome }]);
  const [extra, setExtra] = useState(Object.fromEntries((p.extra || []).map((o) => [o.id, o.quantita])));
  const [invio, setInvio] = useState(false);
  const [errore, setErrore] = useState('');
  const opzioni = s?.extra || [];
  const contr = s?.contributo_per_posto ? (s.contributo_cent || 0) * persone.length : p.contributo_cent || 0;
  const totale = aperta ? contr + opzioni.reduce((n, o) => n + (extra[o.id] || 0) * (o.prezzo_cent || 0), 0) + (p.offerta_cent || 0) : p.totale_cent;
  const setP = (k, campo) => (e) => setPersone((x) => x.map((y, i) => (i === k ? { ...y, [campo]: e.target.value } : y)));
  async function salva() {
    setInvio(true); setErrore('');
    const { error } = await supabaseBrowser().rpc('biglietteria_modifica', { p_prenotazione: p.id, p: {
      ...v, partecipanti: persone.map((x) => ({ nome: x.nome, cognome: x.cognome, ...(x.tariffa ? { tariffa: x.tariffa } : {}) })), extra: opzioni.map((o) => ({ id: o.id, quantita: extra[o.id] || 0 })) } });
    setInvio(false);
    if (error) { setErrore(erroreBiglietteria(error.message) || (error.message?.includes('biglietteria_modifica') ? 'Manca la query 176 in Supabase.' : `Non salvato: ${error.message}`)); return; }
    onFatto(totale !== p.totale_cent && aperta ? 'Salvata ✓ Nuovo importo: mandato di nuovo il promemoria di pagamento' : 'Salvata ✓');
  }
  return (
    <div className="bt-modifica">
      <div className="bt-campi">
        <div className="campo"><label>Nome</label><input value={v.nome} onChange={(e) => setV({ ...v, nome: e.target.value })} /></div>
        <div className="campo"><label>Cognome</label><input value={v.cognome} onChange={(e) => setV({ ...v, cognome: e.target.value })} /></div>
        <div className="campo"><label>Email</label><input type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></div>
        <div className="campo"><label>Telefono</label><input value={v.telefono} onChange={(e) => setV({ ...v, telefono: e.target.value })} /></div>
      </div>
      <strong className="piccolo">Persone ({persone.length})</strong>
      {persone.map((x, k) => (
        <div key={k} className="bt-modifica-persona">
          <span className="bg-num">{k + 1}</span>
          <input aria-label={`Nome persona ${k + 1}`} value={x.nome} onChange={setP(k, 'nome')} placeholder="Nome" />
          <input aria-label={`Cognome persona ${k + 1}`} value={x.cognome} onChange={setP(k, 'cognome')} placeholder="Cognome" />
          {aperta ? <SceltaTariffa s={s} valore={x.tariffa} onChange={(t) => setPersone((y) => y.map((z, i) => (i === k ? { ...z, tariffa: t } : z)))} />
            : (x.incluso ? <span className="piccolo muto">incluso</span> : x.tariffa_nome ? <span className="piccolo muto">{x.tariffa_nome}</span> : null)}
          {persone.length > 1 && <button type="button" className="link-btn piccolo pericolo" onClick={() => setPersone((y) => y.filter((_, i) => i !== k))}>togli</button>}
        </div>
      ))}
      {aperta && conTariffe(s) && <p className="piccolo muto">I posti ancora inclusi per l&apos;allievo/a restano gratuiti (i primi della lista): gli altri si pagano con la tariffa scelta. L&apos;importo esatto si calcola al salvataggio.</p>}
      {aperta ? <button type="button" className="link-btn piccolo" onClick={() => setPersone((y) => [...y, { nome: '', cognome: '' }])}>+ aggiungi una persona</button>
        : <p className="piccolo muto">È già confermata: si possono correggere i nomi e togliere chi disdice (il suo biglietto non vale più e il posto torna libero;
          l&apos;incasso non cambia: se va restituito qualcosa fallo a parte). Per aggiungere persone fai una nuova prenotazione. Per toglierle tutte usa «Annulla».</p>}
      {aperta && opzioni.length > 0 && (
        <div className="bt-modifica-extra">
          {opzioni.map((o) => (
            <label key={o.id} className="bt-mini">{o.nome} ({euro(o.prezzo_cent)})
              <input inputMode="numeric" value={extra[o.id] ?? 0} onChange={(e) => setExtra((x) => ({ ...x, [o.id]: Math.max(0, Math.min(50, Number(e.target.value.replace(/\D/g, '')) || 0)) }))} /></label>
          ))}
        </div>
      )}
      <p className="piccolo">Totale: <strong>{totale ? euro(totale) : 'gratis'}</strong>{aperta && totale !== p.totale_cent ? ` (prima ${euro(p.totale_cent)}: al salvataggio parte di nuovo il promemoria di pagamento)` : ''}</p>
      {errore && <div className="errore" role="alert">{errore}</div>}
      <div className="azioni">
        <button type="button" className="btn btn-primario btn-piccolo" disabled={invio} onClick={salva}>{invio ? 'Salvo…' : 'Salva le modifiche'}</button>
        <button type="button" className="link-btn piccolo" onClick={onChiudi}>chiudi</button>
      </div>
    </div>
  );
}

function Riga({ p, s, ordine = [], perId = {}, onFatto }) {
  const [modifica, setModifica] = useState(false);
  const [metodo, setMetodo] = useState('satispay');
  const [invio, setInvio] = useState(false);
  const [msg, setMsg] = useState('');
  const st = statoDi(p);
  async function chiama(nome, args, ok) {
    setInvio(true); setMsg('');
    const { error } = await supabaseBrowser().rpc(nome, args);
    setInvio(false);
    if (error) { setMsg(`Non riuscito: ${error.message}`); return; }
    setMsg(ok); onFatto();
  }
  return (
    <li className={`bt-pren ${st}`}>
      <div className="bt-pren-testa">
        <strong>{p.nome} {p.cognome}</strong>
        <span className={`tag ${st === 'pagata' || st === 'gratis' ? 'tag-ok' : st === 'da_pagare' ? 'tag-attenzione' : 'tag-neutro'}`}>{st === 'gratis' && p.totale_cent > 0 ? 'Confermata' : STATI[st]}</span>
        <span className="bt-codice">{p.codice}</span>
      </div>
      <div className="piccolo">
        {s ? `${oraSpettacolo(s.inizio)} ${s.titolo}` : ''} · {p.posti} {p.posti === 1 ? 'posto' : 'posti'}{p.pizze ? ` · ${testoExtra(p.extra, p.pizze)}` : ''}
        {p.allievo_nome ? ` · per ${p.allievo_nome}` : ''} · <strong>{p.totale_cent ? euro(p.totale_cent) : 'gratis'}</strong>
        {(p.partecipanti || []).length > 0 && <span className="muto"> · {(p.partecipanti || []).map((x) => `${x.nome} ${x.cognome}${x.incluso ? ' (incluso)' : x.tariffa_nome ? ` (${x.tariffa_nome})` : ''}`).join(', ')}</span>}
        {ordine.length > 1 && (
          <span className="bt-ordine"> · ordine di {ordine.length} eventi ({ordine.filter((x) => x.id !== p.id).map((x) => perId[x.spettacolo_id]?.titolo || 'altro').join(', ')}),
            totale {euro(ordine.reduce((n, x) => n + (x.stato !== 'annullata' ? x.totale_cent : 0), 0))}, codice {ordine.find((x) => x.id === (p.gruppo_id || p.id))?.codice || p.codice}</span>
        )}
        {p.offerta_cent ? ` (di cui offerta ${euro(p.offerta_cent)})` : ''}
      </div>
      <div className="piccolo muto">{p.email}{p.telefono ? ` · ${p.telefono}` : ''} · {dataBreve(p.created_at)}
        {p.pagata_at ? ` · pagata il ${dataBreve(p.pagata_at)}${p.metodo ? ` (${p.metodo})` : ''}` : ''}
        {st === 'da_pagare' && p.scade_at ? ` · posti tenuti fino al ${dataBreve(p.scade_at)}` : ''}</div>
      <div className="azioni">
        {(st === 'da_pagare' || st === 'scaduta') && (
          <>
            <select value={metodo} onChange={(e) => setMetodo(e.target.value)} aria-label="Come ha pagato">
              {METODI.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
            </select>
            <button type="button" className="btn btn-primario btn-piccolo" disabled={invio}
                    onClick={() => chiama('biglietteria_conferma', { p_prenotazione: p.id, p_metodo: metodo }, ordine.length > 1 ? 'Confermato tutto l\'ordine: biglietti mandati per email ✓' : 'Confermata: biglietti mandati per email ✓')}>
              {ordine.length > 1 ? `Pagamento arrivato (${euro(ordine.reduce((n, x) => n + (x.stato !== 'annullata' ? x.totale_cent : 0), 0))}): manda tutti i biglietti` : 'Pagamento arrivato: manda i biglietti'}</button>
          </>
        )}
        {(st === 'pagata' || st === 'gratis' || st === 'da_pagare') && p.evento_cent > 0 && <span className="tag bt-tag-ingresso">durante l&apos;evento {euro(p.evento_cent)}</span>}
        {(st === 'pagata' || st === 'gratis') && p.ingresso_cent > 0 && (p.ingresso_incassato_at ? <span className="tag tag-ok">all&apos;ingresso pagato {euro(p.ingresso_cent)}</span> : (
          <>
            <span className="tag bt-tag-ingresso">da pagare all&apos;ingresso {euro(p.ingresso_cent)}</span>
            <select value={metodo} onChange={(e) => setMetodo(e.target.value)} aria-label="Come ha pagato">
              {METODI.map(([k, t]) => <option key={k} value={k}>{t}</option>)}
            </select>
            <button type="button" className="btn btn-primario btn-piccolo" disabled={invio}
                    onClick={() => chiama('biglietteria_incassa_ingresso', { p_prenotazione: p.id, p_metodo: metodo }, 'Incassato ✓ (negli Incassi)')}>Pagato all&apos;ingresso</button>
          </>
        ))}
        {(st === 'pagata' || st === 'gratis') && (
          <>
            <a className="btn btn-piccolo" href={`/biglietti/${p.token}`} target="_blank" rel="noopener noreferrer">Biglietti</a>
            <button type="button" className="link-btn piccolo" disabled={invio} onClick={() => chiama('biglietteria_reinvia', { p_prenotazione: p.id }, 'Email rimessa in coda ✓')}>Rimanda email</button>
          </>
        )}
        {st !== 'annullata' && st !== 'scaduta' && <button type="button" className="link-btn piccolo" onClick={() => setModifica((x) => !x)}>Modifica</button>}
        {st !== 'annullata' && (
          <button type="button" className="link-btn piccolo pericolo" disabled={invio} onClick={() => {
            if (confirm(`Annullare la prenotazione ${p.codice} di ${p.nome} ${p.cognome}? I biglietti non varranno più.${p.stato === 'pagata' ? ' L\'incasso resta: se va restituito, fallo a parte.' : ''}`)) {
              chiama('biglietteria_annulla', { p_prenotazione: p.id }, 'Annullata');
            }
          }}>Annulla</button>
        )}
        {msg && <span className="piccolo" role="status">{msg}</span>}
      </div>
      {modifica && <ModificaPrenotazione p={p} s={s} onChiudi={() => setModifica(false)} onFatto={(t) => { setModifica(false); setMsg(t); onFatto(); }} />}
    </li>
  );
}

// email di conferma (con i biglietti) e grafica del biglietto (query 179)
const EMAIL_BASE = `Ciao {nome},

grazie! La prenotazione {codice} è confermata:
{eventi}

Qui trovi i biglietti, uno per persona, con il codice QR da mostrare all'ingresso (sul telefono o stampati):
{link}

Per eventuali modifiche alla prenotazione rivolgiti alla segreteria.

A presto!
{scuola}`;
function EmailEBiglietto({ b, spettacoli, onFatto }) {
  const [sezEb, setSezEb] = useState('email');   // una sezione alla volta, con la sua anteprima accanto
  const [oggetto, setOggetto] = useState(b.email_oggetto || 'I tuoi biglietti · {evento}');
  const [testo, setTesto] = useState(b.email_testo || EMAIL_BASE);
  const [conferma, setConferma] = useState(b.testo_conferma || '');
  const [notaRiep, setNotaRiep] = useState(b.testo_riepilogo || NOTA_RIEPILOGO);
  const [emLogo, setEmLogo] = useState(b.email_logo_url || null);
  const [emImg, setEmImg] = useState(b.email_immagine_url || null);
  const [mittente, setMittente] = useState(b.email_mittente || '');
  const [g, setG] = useState({ ...BIGLIETTO_BASE, ...(b.biglietto || {}) });
  const [esito, setEsito] = useState('');
  const setC = (k) => (e) => setG((x) => ({ ...x, [k]: e.target.value }));
  const s0 = spettacoli[0];
  const esempio = (t) => t.replaceAll('{nome}', 'Mario').replaceAll('{cognome}', 'Rossi').replaceAll('{codice}', 'PK72EY')
    .replaceAll('{eventi}', spettacoli.slice(0, 2).map((x) => `• ${x.titolo}, ${oraSpettacolo(x.inizio)}: 2 posti`).join('\n') || '• Spettacolo, 15:30: 2 posti')
    .replaceAll('{link}', 'https://…/biglietti/…').replaceAll('{scuola}', 'Ritmo Metropolitano').replaceAll('{evento}', b.titolo);
  async function salva() {
    setEsito('');
    const mit = mittente.trim();
    if (mit && !/^[^<>@\s]+@[^<>@\s]+\.[a-z]{2,}$|^[^<>]*<[^<>@\s]+@[^<>@\s]+\.[a-z]{2,}>$/i.test(mit)) {
      setEsito('Mittente non valido: scrivilo come «Ritmo Metropolitano <biglietteria@ritmometropolitano.com>» oppure solo l\'indirizzo.'); return;
    }
    const base = testo.trim() === EMAIL_BASE.trim();
    const { error } = await supabaseBrowser().from('biglietterie').update({
      email_oggetto: oggetto.trim() && oggetto.trim() !== 'I tuoi biglietti · {evento}' ? oggetto.trim() : null,
      email_testo: base || !testo.trim() ? null : testo,
      testo_conferma: conferma.trim() || null, testo_riepilogo: notaRiep.trim() && notaRiep.trim() !== NOTA_RIEPILOGO ? notaRiep.trim() : null, email_logo_url: emLogo || null, email_immagine_url: emImg || null, email_mittente: mit || null,
      biglietto: { sfondo: g.sfondo, testo: g.testo, accento: g.accento, logo_url: g.logo_url || null, immagine_url: g.immagine_url || null,
        titolo: g.titolo.trim(), testo_sopra: g.testo_sopra.trim(), testo_sotto: g.testo_sotto.trim() },
    }).eq('id', b.id);
    setEsito(error ? (error.message?.includes('email_mittente') ? 'Manca la query 188 in Supabase.' : error.message?.includes('email_testo') || error.message?.includes('biglietto') ? 'Manca la query 179 in Supabase.' : `Non salvato: ${error.message}`) : 'Salvato ✓');
    if (!error) onFatto();
  }
  return (
    <section className="pannello">
      <nav className="bt-sp-schede bt-eb-schede" aria-label="Cosa modifichi">
        <span className="bt-sp-schede-tit">Sezioni:</span>
        {[['pagina', 'Pagina di prenotazione'], ['email', 'Email di conferma'], ['biglietto', 'Biglietto']].map(([k, t]) => (
          <button key={k} type="button" aria-pressed={sezEb === k} onClick={() => setSezEb(k)}>{t}</button>
        ))}
      </nav>
      <div className={`bt-graf${sezEb === 'pagina' ? ' bt-graf-solo' : ''}`}>
        <div className="bt-campi">
          {sezEb === 'pagina' && (
            <>
          <h4 className="bt-largo bt-eb-sotto">Nota sotto il riepilogo</h4>
          <div className="campo bt-largo"><label htmlFor="em-r">Si vede sotto il riquadro con eventi e totale, mentre si prenota</label>
            <textarea id="em-r" rows={3} value={notaRiep} onChange={(e) => setNotaRiep(e.target.value)} />
            <button type="button" className="link-btn piccolo" onClick={() => setNotaRiep(NOTA_RIEPILOGO)}>rimetti il testo di serie</button></div>

          <h4 className="bt-largo bt-eb-sotto">Messaggio appena finita la prenotazione</h4>
          <div className="campo bt-largo"><label htmlFor="em-c">Si vede in alto nella pagina «Prenotato ✓» / «Prenotazione salvata ✓» (vuoto = niente)</label>
            <textarea id="em-c" rows={3} value={conferma} onChange={(e) => setConferma(e.target.value)} placeholder="es. Grazie {nome}! Ci vediamo il 20 dicembre al Teatro Comunale. Il tuo codice è {codice}." /></div>
          <p className="piccolo muto bt-largo">Segnaposti: <code>{'{nome}'}</code> <code>{'{codice}'}</code>. Sotto restano le informazioni di sempre (pagamento, promemoria, biglietti).</p>

            </>
          )}
          {sezEb === 'email' && (
            <>
          <div className="campo bt-largo"><label htmlFor="em-m">Mittente delle email della biglietteria (biglietti, promemoria, conferme)</label>
            <input id="em-m" value={mittente} onChange={(e) => setMittente(e.target.value)} placeholder="es. Ritmo Metropolitano Biglietteria <biglietteria@ritmometropolitano.com>" />
            <span className="piccolo muto">Vuoto = lo stesso delle altre email (Gestione → Sede). L&apos;indirizzo deve essere del dominio verificato su Resend; le risposte arrivano all&apos;email della sede.</span></div>
          <div className="bt-largo"><Immagine url={emLogo} cartella="biglietteria" etichetta="Logo in cima all'email" onChange={setEmLogo} /></div>
          <div className="bt-largo"><Immagine url={emImg} cartella="biglietteria" etichetta="Immagine dell'evento, sotto il logo (es. la locandina)" onChange={setEmImg} /></div>
          <div className="campo bt-largo"><label htmlFor="em-o">Oggetto</label><input id="em-o" value={oggetto} onChange={(e) => setOggetto(e.target.value)} /></div>
          <div className="campo bt-largo"><label htmlFor="em-t">Testo</label><textarea id="em-t" rows={12} value={testo} onChange={(e) => setTesto(e.target.value)} /></div>
          <p className="piccolo muto bt-largo">Si sostituiscono da soli: <code>{'{nome}'}</code> <code>{'{cognome}'}</code> <code>{'{codice}'}</code> (prenotazione)
            {' '}<code>{'{eventi}'}</code> (elenco eventi e posti) <code>{'{link}'}</code> (pagina dei biglietti: se lo togli lo aggiungo in fondo)
            {' '}<code>{'{evento}'}</code> <code>{'{scuola}'}</code>. <button type="button" className="link-btn piccolo" onClick={() => setTesto(EMAIL_BASE)}>rimetti il testo di serie</button></p>
            </>
          )}
          {sezEb === 'biglietto' && (
            <>
          <p className="piccolo muto bt-largo">Una schermata di telefono per persona, con il QR da mostrare all&apos;ingresso.</p>
          <div className="bt-colori bt-largo">
            <label>Sfondo<input type="color" value={g.sfondo} onChange={setC('sfondo')} /></label>
            <label>Testo<input type="color" value={g.testo} onChange={setC('testo')} /></label>
            <label>Colore in evidenza<input type="color" value={g.accento} onChange={setC('accento')} /></label>
          </div>
          <div className="bt-largo"><Immagine url={g.logo_url} cartella="biglietteria" etichetta="Logo (in alto, piccolo)" onChange={(url) => setG((x) => ({ ...x, logo_url: url }))} /></div>
          <div className="bt-largo"><Immagine url={g.immagine_url} cartella="biglietteria" etichetta="Immagine (fascia in alto, es. la locandina)" onChange={(url) => setG((x) => ({ ...x, immagine_url: url }))} /></div>
          <div className="campo bt-largo"><label htmlFor="bg-t">Titolo (vuoto = nome della biglietteria)</label><input id="bg-t" value={g.titolo} onChange={setC('titolo')} placeholder={b.titolo} /></div>
          <div className="campo bt-largo"><label htmlFor="bg-s">Testo sopra il QR</label><textarea id="bg-s" rows={2} value={g.testo_sopra} onChange={setC('testo_sopra')} placeholder="es. Teatro Comunale, via Roma 1 · apertura porte 15:00" /></div>
          <div className="campo bt-largo"><label htmlFor="bg-u">Testo in fondo</label><textarea id="bg-u" rows={2} value={g.testo_sotto} onChange={setC('testo_sotto')} /></div>
            </>
          )}
          <div className="azioni bt-largo"><button type="button" className="btn btn-primario" onClick={salva}>Salva</button>{esito && <span className="piccolo">{esito}</span>}<span className="piccolo muto">salva tutte e tre le sezioni</span></div>
        </div>
        {sezEb === 'email' && (
          <div className="bt-graf-anteprima"><strong className="piccolo">Anteprima email</strong>
            <div className="bt-email-anteprima">{emLogo && <img src={emLogo} alt="" className="bt-email-logo" />}{emImg && <img src={emImg} alt="" className="bt-email-img" />}<strong>{esempio(oggetto)}</strong>{'\n\n'}{esempio(testo)}{testo.includes('{link}') ? '' : '\n\nI tuoi biglietti: https://…/biglietti/…'}</div></div>
        )}
        {sezEb === 'biglietto' && (
        <div className="bt-graf-anteprima">
          <strong className="piccolo">Anteprima del biglietto</strong>
          <Biglietto g={g} evento={b.titolo} spettacolo={s0?.titolo || 'Spettacolo'} inizio={s0?.inizio} nome="Mario Rossi" allievo={s0?.con_allievi ? 'Sofia Rossi' : null}
                     numero={1} di={2} codice="AB12CD34EF" url="https://esempio/ingresso?b=AB12CD34EF" />
        </div>
        )}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- registro d'ingresso (online da spuntare, o stampato)
function Registro({ b, spettacoli, prenotazioni, biglietti, allievi = [] }) {
  const conAllievi = spettacoli.length ? spettacoli : [];
  const [sp, setSp] = useState(conAllievi[0]?.id || '');
  const [ordine, setOrdine] = useState('gruppo');
  const [cerca, setCerca] = useState('');
  const [entrati, setEntrati] = useState(() => Object.fromEntries(biglietti.map((x) => [x.id, x.entrato_at])));
  const [errore, setErrore] = useState('');
  const s = spettacoli.find((x) => x.id === sp);
  const perPren = useMemo(() => {
    const m = {};
    for (const x of biglietti) (m[x.prenotazione_id] ||= []).push(x);
    for (const k of Object.keys(m)) m[k].sort((a, c) => a.numero - c.numero);
    return m;
  }, [biglietti]);
  // codice della prenotazione (quello nell'email: per gli ordini di più eventi è il codice della prima)
  const codiceOrdine = useMemo(() => Object.fromEntries(prenotazioni.map((p) => [p.id, p.codice])), [prenotazioni]);
  const codiceDi = (p) => codiceOrdine[p.gruppo_id || p.id] || p.codice;
  const perAllievo = useMemo(() => Object.fromEntries(allievi.map((a) => [a.id, a])), [allievi]);
  const parole = cerca.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const confermate = prenotazioni
    .filter((p) => p.spettacolo_id === sp && (p.stato === 'pagata' || p.stato === 'gratis'))
    .sort((a, c) => (ordine === 'allievo'
      ? `${a.allievo_nome || 'zzz'} ${a.cognome}`.localeCompare(`${c.allievo_nome || 'zzz'} ${c.cognome}`, 'it')
      : `${a.cognome} ${a.nome}`.localeCompare(`${c.cognome} ${c.nome}`, 'it')));
  // una riga per persona; il filtro si applica mentre scrivi: ogni parola deve comparire (persona, chi ha prenotato,
  // allievo, codice della prenotazione o del biglietto, telefono), in qualunque ordine
  let elencoRighe = confermate.flatMap((p) => (perPren[p.id] || []).map((x, k) => ({ p, x, k })));
  if (ordine === 'persona') elencoRighe = [...elencoRighe].sort((a, c) => (a.x.nome || '').localeCompare(c.x.nome || '', 'it'));
  // a blocchi di gruppo; nel gruppo per allievo/a; per ogni allievo/a per nome della persona
  const gruppoDi = (p) => (p.allievo_id ? ((perAllievo[p.allievo_id]?.gruppo || 'Altri').split(' | ')[0]) : 'Senza allievo/a');   // più gruppi: il primo
  // per cognome dell'allievo/a, tutti insieme (utile se un allievo è in più gruppi); poi nome dell'allievo e della persona
  if (ordine === 'allievo') {
    const chiave = (p) => { const a = perAllievo[p.allievo_id]; return a ? `${a.cognome} ${a.nome}` : (p.allievo_nome ? p.allievo_nome.split(' ').reverse().join(' ') : '\uffff'); };
    elencoRighe = [...elencoRighe].sort((a, c) => chiave(a.p).localeCompare(chiave(c.p), 'it') || (a.x.nome || '').localeCompare(c.x.nome || '', 'it'));
  }
  if (ordine === 'gruppo') {
    elencoRighe = [...elencoRighe].sort((a, c) => {
      const ga = gruppoDi(a.p), gc = gruppoDi(c.p);
      if (ga !== gc) return ga === 'Senza allievo/a' ? 1 : gc === 'Senza allievo/a' ? -1 : ga.localeCompare(gc, 'it');
      return (a.p.allievo_nome || '').localeCompare(c.p.allievo_nome || '', 'it') || (a.x.nome || '').localeCompare(c.x.nome || '', 'it');
    });
  }
  const visibili = elencoRighe.filter(({ p, x }) => {
    if (!parole.length) return true;
    const testo = `${x.nome || ''} ${p.nome} ${p.cognome} ${p.allievo_nome || ''} ${p.codice} ${codiceDi(p)} ${x.codice} ${p.telefono || ''}`.toLowerCase();
    return parole.every((w) => testo.includes(w));
  });
  const righe = confermate.filter((p) => visibili.some((v) => v.p.id === p.id));
  const tutti = visibili.map((v) => v.x);
  const dentro = tutti.filter((x) => entrati[x.id]).length;
  const pizze = righe.reduce((n, p) => n + (p.pizze || 0), 0);
  const sommaExtra = Object.entries(righe.reduce((m, p) => { (p.extra || []).forEach((o) => { m[o.nome] = (m[o.nome] || 0) + o.quantita; }); return m; }, {}))
    .map(([n, q]) => `${q} × ${n}`).join(', ');
  async function segna(x, si) {
    setErrore('');
    setEntrati((e) => ({ ...e, [x.id]: si ? new Date().toISOString() : null }));
    const { error } = await supabaseBrowser().rpc('biglietteria_segna', { p_biglietto: x.id, p_entrato: si });
    if (error) { setEntrati((e) => ({ ...e, [x.id]: si ? null : x.entrato_at })); setErrore('Non salvato: controlla la connessione e riprova.'); }
  }
  const ora = (iso) => new Date(iso).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });
  return (
    <section className="bt-registro">
      <div className="bt-reg-filtri bt-non-stampa">
        <div className="campo"><label htmlFor="bt-reg-ev">Evento</label>
          <select id="bt-reg-ev" value={sp} onChange={(e) => setSp(e.target.value)}>
            {spettacoli.map((x) => <option key={x.id} value={x.id}>{oraSpettacolo(x.inizio)} · {x.titolo}</option>)}
          </select></div>
        <div className="campo"><label htmlFor="bt-reg-ord">Ordina per</label>
          <select id="bt-reg-ord" value={ordine} onChange={(e) => setOrdine(e.target.value)}>
            <option value="gruppo">gruppo → allievo/a → nome</option>
            <option value="prenotante">cognome di chi ha prenotato</option>
            <option value="allievo">cognome dell&apos;allievo/a (senza gruppi)</option>
            <option value="persona">persona</option>
          </select></div>
        <div className="campo bt-reg-cerca"><label htmlFor="bt-reg-q">Cerca (filtra mentre scrivi)</label>
          <div className="bt-reg-cerca-riga">
            <input id="bt-reg-q" type="search" value={cerca} onChange={(e) => setCerca(e.target.value)} placeholder="persona, allievo/a, chi ha prenotato, n. prenotazione (es. PK72EY)" />
          </div></div>
        <button type="button" className="btn btn-primario btn-piccolo bt-reg-stampa" onClick={() => window.print()}>Stampa il registro</button>
      </div>
      {errore && <div className="errore bt-non-stampa" role="alert">{errore}</div>}
      <div className="bt-reg-testa">
        <h2>{b.titolo} · {s ? `${s.titolo} · ${quandoSpettacolo(s.inizio)}` : ''}</h2>
        <p>{parole.length ? `Trovate ${tutti.length} persone su ${elencoRighe.length} · ` : ''}{tutti.length} persone · {righe.length} prenotazioni{pizze ? ` · ${sommaExtra || `${pizze} pizze`}` : ''} · <span className="bt-non-stampa">entrati {dentro} su {tutti.length}</span></p>
      </div>
      {visibili.length === 0 ? <div className="vuoto">{parole.length ? 'Nessuno trovato con questa ricerca.' : 'Nessuna prenotazione confermata per questo spettacolo.'}</div> : (
        <table className="bt-reg-tabella">
          <thead><tr><th aria-label="Entrato">✓</th>{s?.con_allievi && <th>Allievo/a</th>}<th>Iscritto</th>{s?.con_allievi && <th>Gruppo</th>}<th>Prenotato da</th>{pizze > 0 && <th>Extra</th>}<th>Prenotazione</th><th>Biglietto</th></tr></thead>
          <tbody>
            {visibili.map(({ p, x }, n) => {
              const primaDi = n === 0 || visibili[n - 1].p.id !== p.id;   // prima riga visibile di questa prenotazione
              const nuovoGruppo = ordine === 'gruppo' && s?.con_allievi && (n === 0 || gruppoDi(visibili[n - 1].p) !== gruppoDi(p));
              const colonne = 6 + (s?.con_allievi ? 2 : 0) + (pizze > 0 ? 1 : 0) - 1;
              return [nuovoGruppo && (
                <tr key={`g-${gruppoDi(p)}`} className="bt-reg-gruppo"><td colSpan={colonne}>{gruppoDi(p)}
                  <span className="piccolo"> · {visibili.filter((v) => gruppoDi(v.p) === gruppoDi(p)).length} persone</span></td></tr>
              ),
              <tr key={x.id} className={`${entrati[x.id] ? 'tutti-dentro' : ''}${primaDi ? ' prima' : ''}`}>
                <td className="bt-spunte">
                  <label className="bt-spunta" title={entrati[x.id] ? `entrato alle ${ora(entrati[x.id])}` : `biglietto ${x.numero}: ${x.codice}`}>
                    <input type="checkbox" checked={!!entrati[x.id]} onChange={(e) => segna(x, e.target.checked)} aria-label={`${x.nome || p.nome} entrato`} />
                    <span className="bt-casella" aria-hidden="true" />
                  </label>
                </td>
                {s?.con_allievi && <td><strong>{p.allievo_nome || '—'}</strong></td>}
                <td><strong>{x.nome || `${p.nome} ${p.cognome} (${x.numero})`}</strong>{entrati[x.id] && <span className="piccolo bt-non-stampa"> · {ora(entrati[x.id])}</span>}</td>
                {s?.con_allievi && <td className="piccolo">{p.allievo_id ? (perAllievo[p.allievo_id]?.gruppo || 'Altri').replaceAll(' | ', ' · ') : '—'}</td>}
                <td>{primaDi ? <>{p.cognome} {p.nome}<span className="piccolo muto"> · il {dataBreve(p.created_at)}</span>{p.telefono ? <span className="piccolo bt-non-stampa"> · {p.telefono}</span> : null}</> : <span className="muto">〃</span>}</td>
                {pizze > 0 && <td>{primaDi ? testoExtra(p.extra, p.pizze) : ''}</td>}
                <td className="bt-codice">{codiceDi(p)}</td>
                <td className="bt-codice piccolo">{x.codice}</td>
              </tr>];
            })}
          </tbody>
        </table>
      )}
      <p className="piccolo muto bt-non-stampa">Una riga per persona (nome sul biglietto): spunta quando entra; vale come il QR, che poi risulta già usato.
        Stampato, le caselle sono da spuntare a penna. Ci sono solo le prenotazioni pagate o gratis.</p>
    </section>
  );
}

const csvCella = (v) => { const t = String(v ?? ''); return /[;"\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

// ---------------------------------------------------------------- la pagina
// iscritti aggiunti a mano dalla segreteria (query 177): posti scalati, biglietti con QR subito se pagata/omaggio
function AggiungiIscritti({ spettacoli, allievi, onChiudi, onFatto }) {
  const [sp, setSp] = useState(spettacoli[0]?.id || '');
  const s = spettacoli.find((x) => x.id === sp);
  const [cercaA, setCercaA] = useState('');
  const [allievoId, setAllievoId] = useState('');
  const [chi, setChi] = useState({ nome: '', cognome: '', email: '', telefono: '' });
  const [persone, setPersone] = useState([{ nome: '', cognome: '' }]);
  const [extra, setExtra] = useState({});
  const [modo, setModo] = useState('pagata');
  const [metodo, setMetodo] = useState('contanti');
  const [forza, setForza] = useState(false);
  const [invio, setInvio] = useState(false);
  const [errore, setErrore] = useState('');
  const [fatto, setFatto] = useState(null);
  const daiAllievi = allievi.filter((a) => a.spettacolo_id === sp);
  const q = cercaA.trim().toLowerCase();
  const filtrati = q.length >= 2 ? daiAllievi.filter((a) => `${a.nome} ${a.cognome} ${a.cognome} ${a.nome}`.toLowerCase().includes(q)).slice(0, 12) : [];
  const scelto = daiAllievi.find((a) => a.id === allievoId);
  const opzioni = s?.extra || [];
  const contr = s ? (s.contributo_per_posto ? (s.contributo_cent || 0) * persone.length : s.contributo_cent || 0) : 0;
  const totale = modo === 'omaggio' ? 0 : contr + opzioni.reduce((n, o) => n + (extra[o.id] || 0) * (o.prezzo_cent || 0), 0);
  const setP = (k, campo) => (e) => setPersone((x) => x.map((y, i) => (i === k ? { ...y, [campo]: e.target.value } : y)));
  async function salva() {
    setErrore('');
    const pers = persone.filter((x) => x.nome.trim() || x.cognome.trim());
    const nome = chi.nome.trim() || pers[0]?.nome || ''; const cognome = chi.cognome.trim() || pers[0]?.cognome || '';
    setInvio(true);
    const { data, error } = await supabaseBrowser().rpc('biglietteria_aggiungi', { p: {
      spettacolo_id: sp, allievo_id: allievoId || null, nome, cognome, email: chi.email.trim(), telefono: chi.telefono.trim(),
      partecipanti: pers, extra: opzioni.map((o) => ({ id: o.id, quantita: extra[o.id] || 0 })), modo, metodo, forza } });
    setInvio(false);
    if (error) {
      setErrore(erroreBiglietteria(error.message) || (error.message?.includes('biglietteria_aggiungi') ? 'Manca la query 177 in Supabase.' : `Non riuscito: ${error.message}`));
      return;
    }
    setFatto(data); onFatto();
  }
  if (fatto) {
    return (
      <section className="pannello bt-aggiungi">
        <h3>Aggiunta ✓ codice {fatto.codice}</h3>
        <p>{fatto.stato === 'da_pagare' ? `Da pagare ${euro(fatto.totale_cent)}: la trovi in «Da pagare».` : 'Biglietti con il QR pronti: aprili per stamparli o mostrarli.'}
          {chi.email.trim() ? ` Email a ${chi.email.trim()}.` : ' Nessuna email (non inserita).'}</p>
        <div className="azioni">
          {fatto.stato !== 'da_pagare' && <a className="btn btn-primario btn-piccolo" href={`/biglietti/${fatto.token}`} target="_blank" rel="noopener noreferrer">Apri / stampa i biglietti</a>}
          <button type="button" className="btn btn-piccolo" onClick={() => { setFatto(null); setPersone([{ nome: '', cognome: '' }]); setChi({ nome: '', cognome: '', email: '', telefono: '' }); setAllievoId(''); setCercaA(''); setExtra({}); setForza(false); }}>Aggiungine un&apos;altra</button>
          <button type="button" className="link-btn piccolo" onClick={onChiudi}>chiudi</button>
        </div>
      </section>
    );
  }
  return (
    <section className="pannello bt-aggiungi">
      <h3>Aggiungi iscritti a mano</h3>
      <p className="piccolo muto">I posti si scalano dalla disponibilità dell&apos;evento. Già pagata o omaggio: i biglietti con il QR si creano subito. L&apos;email è facoltativa.</p>
      <div className="bt-campi">
        <div className="campo bt-largo"><label>Evento</label>
          <select value={sp} onChange={(e) => { setSp(e.target.value); setAllievoId(''); setCercaA(''); setExtra({}); }}>
            {spettacoli.map((x) => <option key={x.id} value={x.id}>{oraSpettacolo(x.inizio)} · {x.titolo}</option>)}
          </select></div>
        {s?.con_allievi && (
          <div className="campo bt-largo"><label>Allievo/a (facoltativo)</label>
            {scelto ? (
              <div className="bg-allievo-trovato"><span><strong>{scelto.nome} {scelto.cognome}</strong> · {(scelto.gruppo || 'Altri').replaceAll(' | ', ' · ')}</span>
                <button type="button" className="link-btn piccolo" onClick={() => setAllievoId('')}>cambia</button></div>
            ) : (
              <>
                <input value={cercaA} onChange={(e) => setCercaA(e.target.value)} placeholder="Scrivi nome o cognome" />
                {filtrati.length > 0 && <ul className="bg-trovati">{filtrati.map((a) => (
                  <li key={a.id}><button type="button" onClick={() => setAllievoId(a.id)}><strong>{a.nome} {a.cognome}</strong><span className="piccolo muto"> · {(a.gruppo || 'Altri').replaceAll(' | ', ' · ')}</span></button></li>
                ))}</ul>}
              </>
            )}
          </div>
        )}
      </div>
      <strong className="piccolo">Persone ({persone.length})</strong>
      {persone.map((x, k) => (
        <div key={k} className="bt-modifica-persona">
          <span className="bg-num">{k + 1}</span>
          <input aria-label={`Nome persona ${k + 1}`} value={x.nome} onChange={setP(k, 'nome')} placeholder="Nome" />
          <input aria-label={`Cognome persona ${k + 1}`} value={x.cognome} onChange={setP(k, 'cognome')} placeholder="Cognome" />
          <SceltaTariffa s={s} valore={x.tariffa} onChange={(t) => setPersone((y) => y.map((z, j) => (j === k ? { ...z, tariffa: t } : z)))} />
          {persone.length > 1 && <button type="button" className="link-btn piccolo pericolo" onClick={() => setPersone((y) => y.filter((_, i) => i !== k))}>togli</button>}
        </div>
      ))}
      <button type="button" className="link-btn piccolo" onClick={() => setPersone((y) => [...y, { nome: '', cognome: '' }])}>+ aggiungi una persona</button>
      {conTariffe(s) && <p className="piccolo muto">Biglietti con tariffa: i posti ancora inclusi per l&apos;allievo/a sono gratuiti (i primi della lista), gli altri si pagano con la tariffa scelta; l&apos;importo esatto lo calcola il gestionale.</p>}
      <div className="bt-campi">
        <div className="campo"><label>Prenotato da: nome <span className="muto">(vuoto = la 1ª persona)</span></label><input value={chi.nome} onChange={(e) => setChi({ ...chi, nome: e.target.value })} /></div>
        <div className="campo"><label>Cognome</label><input value={chi.cognome} onChange={(e) => setChi({ ...chi, cognome: e.target.value })} /></div>
        <div className="campo"><label>Email <span className="muto">(facoltativa: se c&apos;è, arrivano i biglietti)</span></label><input type="email" value={chi.email} onChange={(e) => setChi({ ...chi, email: e.target.value })} /></div>
        <div className="campo"><label>Telefono</label><input value={chi.telefono} onChange={(e) => setChi({ ...chi, telefono: e.target.value })} /></div>
      </div>
      {opzioni.length > 0 && (
        <div className="bt-modifica-extra">
          {opzioni.map((o) => (
            <label key={o.id} className="bt-mini">{o.nome} ({euro(o.prezzo_cent)})
              <input inputMode="numeric" value={extra[o.id] ?? 0} onChange={(e) => setExtra((x) => ({ ...x, [o.id]: Math.max(0, Math.min(50, Number(e.target.value.replace(/\D/g, '')) || 0)) }))} /></label>
          ))}
        </div>
      )}
      <div className="azioni">
        {[['pagata', 'Ha già pagato'], ['omaggio', 'Omaggio (gratis)'], ['da_pagare', 'Pagherà dopo']].map(([k, t]) => (
          <label key={k} className="spunta"><input type="radio" name="bt-modo" checked={modo === k} onChange={() => setModo(k)} /><span>{t}</span></label>
        ))}
        {modo === 'pagata' && <select value={metodo} onChange={(e) => setMetodo(e.target.value)} aria-label="Come ha pagato">{METODI.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>}
      </div>
      <p className="piccolo">Totale: <strong>{totale ? euro(totale) : 'gratis'}</strong>{modo === 'pagata' && totale ? ' (va negli Incassi)' : ''}
        {scelto && !s?.contributo_per_posto && s?.contributo_cent ? ' · se per questo allievo c\'è già una prenotazione il contributo non si ripaga' : ''}</p>
      <label className="spunta"><input type="checkbox" checked={forza} onChange={(e) => setForza(e.target.checked)} />
        <span>Aggiungi anche oltre i limiti (posti per allievo finiti o sala piena)</span></label>
      {errore && <div className="errore" role="alert">{errore}{/esauriti|finiti/.test(errore) ? ' Se vuoi aggiungerli lo stesso, spunta «oltre i limiti».' : ''}</div>}
      <div className="azioni">
        <button type="button" className="btn btn-primario" disabled={invio || !sp} onClick={salva}>{invio ? 'Un attimo…' : 'Aggiungi'}</button>
        <button type="button" className="link-btn piccolo" onClick={onChiudi}>chiudi</button>
      </div>
    </section>
  );
}

// Email della biglietteria non ancora partite (es. limite giornaliero di Resend finito): si vedono in evidenza
const SPIEGA_CONSEGNA = { bounced: 'rimbalzata: indirizzo inesistente o casella piena', failed: 'Resend non è riuscito a spedirla', suppressed: 'bloccata: l\'indirizzo era già rimbalzato o ha segnalato spam', canceled: 'annullata' };
const TIPI_EMAIL = { biglietti: 'biglietti', promemoria: 'promemoria di pagamento', gratis: 'conferma (gratis)' };
// i messaggi di Resend tradotti in parole semplici
const LIMITE_RE = /limite|quota|daily|month/i;
function spiegaErrore(t) {
  const e = String(t || '');
  if (!e) return '';
  if (/verify a domain|only send testing emails|domain is not verified|not verified/i.test(e))
    return 'Resend non ha ancora il dominio verificato: per ora consegna solo all\'indirizzo del titolare dell\'account. Verifica il dominio su Resend e metti il mittente in Gestione → Sede.';
  if (/invalid.*(to|email)|is not a valid|invalid_to/i.test(e)) return 'Indirizzo email del destinatario non valido: correggilo nella prenotazione.';
  if (/api key|unauthori[sz]ed|invalid_api_key|missing_api_key/i.test(e)) return 'Chiave di Resend mancante o sbagliata su Vercel (RESEND_API_KEY).';
  if (/from.*(invalid|domain)|invalid_from/i.test(e)) return 'Mittente non valido: controlla «Mittente delle email» in Gestione → Sede.';
  if (/troppe richieste|rate/i.test(e)) return 'Troppe email insieme: riparte da sola tra pochi minuti.';
  if (LIMITE_RE.test(e)) return e.replace(/\s*\(.*\)\s*$/, '');
  return e.length > 160 ? `${e.slice(0, 160)}…` : e;
}
const quandoBreve = (d) => new Date(d).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Rome' });
function EmailFerme({ b, giro }) {
  const [righe, setRighe] = useState(null);
  const [stato, setStato] = useState(null);      // riepilogo di tutte le email (query 202)
  const [aperte, setAperte] = useState(false);
  const [esito, setEsito] = useState('');
  async function carica() {
    const sb = supabaseBrowser();
    const [{ data, error }, st] = await Promise.all([
      sb.rpc('biglietteria_email_ferme', { p_biglietteria: b.id }),
      sb.rpc('biglietteria_email_stato', { p_biglietteria: b.id }),
    ]);
    setRighe(error ? null : data || []);
    setStato(st.error ? null : st.data);
  }
  useEffect(() => { carica(); }, [b.id, giro]); // eslint-disable-line react-hooks/exhaustive-deps
  // finché ci sono email ferme si ricontrolla da solo ogni 30 secondi (quando partono, il riquadro sparisce)
  const ferme = (righe ? righe.length : 0) + (stato ? stato.in_coda + stato.spedite : 0);
  useEffect(() => {
    if (!ferme) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') carica(); }, 30000);
    return () => clearInterval(t);
  }, [ferme, b.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // riga sempre visibile: quante email partite, consegnate, in coda
  const riassunto = stato && stato.totale > 0 && (
    <p className="bt-email-stato piccolo">
      <strong>Email agli iscritti:</strong> {stato.totale} in tutto · <b className="verde">{stato.consegnate} {stato.consegnate === 1 ? 'consegnata' : 'consegnate'}</b>
      {stato.spedite ? ` · ${stato.spedite} spedite (consegna in verifica)` : ''}
      {stato.in_coda ? <> · <b className="arancio">{stato.in_coda} in coda</b></> : ''}
      {stato.errori ? <> · <b className="rosso">{stato.errori} non {stato.errori === 1 ? 'riuscita' : 'riuscite'}</b></> : ''}
      {stato.non_consegnate ? <> · <b className="rosso">{stato.non_consegnate} non {stato.non_consegnate === 1 ? 'consegnata' : 'consegnate'}</b></> : ''}
      {!stato.in_coda && !stato.errori && !stato.non_consegnate ? ' · ✓ nessuna email ferma' : ''}
      {' '}<button type="button" className="link-btn piccolo" onClick={carica}>aggiorna</button>
    </p>
  );
  if (!righe || !righe.length) return riassunto || null;
  const errori = righe.filter((r) => r.stato === 'errore').length;
  const nonConsegnate = righe.filter((r) => r.stato === 'non_consegnata').length;
  const adesso = Date.now();
  const futura = (r) => r.stato === 'in_coda' && new Date(r.programmato_per) > adesso + 60000;
  const rimandate = righe.filter((r) => futura(r) && LIMITE_RE.test(r.errore || '')).length;       // limite di Resend
  const riprovano = righe.filter((r) => futura(r) && !LIMITE_RE.test(r.errore || '')).length;      // nuovo tentativo tra poco
  async function riprova(id) {
    const { data, error } = await supabaseBrowser().rpc('biglietteria_email_riprova', { p_biglietteria: b.id, p_id: id || null });
    setEsito(error ? `Non riuscito: ${error.message}` : `${data} email rimesse in coda: partono entro pochi minuti.`);
    carica();
  }
  return (
    <div className={`bt-email-ferme${errori || nonConsegnate ? ' con-errori' : ''}`} role="status">
      {riassunto}
      <p><strong>⚠ {righe.length - nonConsegnate > 0 ? `${righe.length - nonConsegnate} email non ancora ${righe.length - nonConsegnate === 1 ? 'partita' : 'partite'}` : ''}{righe.length - nonConsegnate > 0 && nonConsegnate ? ' · ' : ''}{nonConsegnate ? `${nonConsegnate} non ${nonConsegnate === 1 ? 'consegnata' : 'consegnate'}` : ''}</strong>
        {errori ? ` · ${errori} non riuscite` : ''}{rimandate ? ` · ${rimandate} rimandate (limite di invio raggiunto)` : ''}{riprovano ? ` · ${riprovano} in attesa di un nuovo tentativo` : ''}
        {' '}<button type="button" className="link-btn piccolo" onClick={() => setAperte((x) => !x)}>{aperte ? 'nascondi' : 'vedi quali'}</button>
        {(errori > 0 || riprovano > 0) && <> <button type="button" className="btn btn-piccolo" onClick={() => riprova()}>Rispedisci adesso</button></>}
      </p>
      {rimandate > 0 && !aperte && <p className="piccolo">Non si perdono: partono tutte insieme, in un blocco unico, alle 23:55. Se Resend ne rifiutasse qualcuna, ripartono da sole dopo l'azzeramento (01:05).</p>}
      {esito && <p className="piccolo">{esito}</p>}
      <p className="piccolo muto">Si aggiorna da solo ogni 30 secondi.</p>
      {aperte && (
        <ul className="bt-email-elenco">
          {righe.map((r) => (
            <li key={r.id}>
              <span><strong>{r.codice}</strong> · {TIPI_EMAIL[r.tipo] || r.tipo} · {r.destinatario}</span>
              <span className="piccolo">
                {r.stato === 'non_consegnata' ? <b className="rosso">non consegnata · {SPIEGA_CONSEGNA[(r.errore || '').replace('consegna: ', '')] || r.errore}</b> : r.stato === 'errore' ? <b className="rosso">non riuscita</b> : futura(r) ? `${LIMITE_RE.test(r.errore || '') ? 'parte' : `tentativo ${r.tentativi + 1} di 3`} ${quandoBreve(r.programmato_per)}` : 'in partenza'}
                {r.errore && r.stato !== 'non_consegnata' ? ` · ${spiegaErrore(r.errore)}` : ''}
                {r.stato !== 'non_consegnata' && (r.stato === 'errore' || futura(r)) && <> <button type="button" className="link-btn piccolo" onClick={() => riprova(r.id)}>rispedisci</button></>}
              </span>
              {r.stato === 'non_consegnata' && <CorreggiEmail r={r} onFatto={(m) => { setEsito(m); carica(); }} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// email rimbalzata (indirizzo sbagliato): si corregge qui e riparte subito, senza cercare la prenotazione
function CorreggiEmail({ r, onFatto }) {
  const [email, setEmail] = useState(r.destinatario || '');
  const [invio, setInvio] = useState(false);
  const [errore, setErrore] = useState('');
  const sospetta = /@(gmial|gmai|gamil|gnail|gmail\.co|hotmial|hotmal|yaho|libero\.ti|alice\.ti)\b|\.(con|cm|ocm|ti)$/i.test(r.destinatario || '');
  async function vai() {
    setErrore(''); setInvio(true);
    const { data, error } = await supabaseBrowser().rpc('biglietteria_correggi_email', { p_prenotazione: r.prenotazione_id, p_email: email });
    setInvio(false);
    if (error) { setErrore(/email_non_valida/.test(error.message) ? 'Email non valida.' : /correggi_email/.test(error.message) ? 'Manca la query 203 su Supabase.' : `Non riuscito: ${error.message}`); return; }
    onFatto(`Email corretta in ${email.trim().toLowerCase()} · ${data === 'promemoria' ? 'promemoria di pagamento' : 'biglietti'} in partenza ✓`);
  }
  return (
    <span className="bt-correggi-email">
      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} aria-label={`Email corretta per ${r.codice}`} />
      <button type="button" className="btn btn-primario btn-piccolo" disabled={invio || !email.trim() || email.trim().toLowerCase() === (r.destinatario || '').toLowerCase()} onClick={vai}>
        {invio ? 'Un attimo…' : 'Correggi e rispedisci'}</button>
      {sospetta && <span className="piccolo">l&apos;indirizzo sembra scritto male: controlla dopo la @</span>}
      {errore && <span className="piccolo rosso">{errore}</span>}
    </span>
  );
}

// Dopo le prove di funzionamento: cancella TUTTE le prenotazioni della biglietteria (eventi e allievi restano)
function SvuotaPrenotazioni({ b, n, onFatto }) {
  const [esito, setEsito] = useState('');
  const [invio, setInvio] = useState(false);
  const [chiedi, setChiedi] = useState(false);     // riquadro «scrivi CANCELLA» (niente window.prompt: sul telefono a volte non compare)
  const [parola, setParola] = useState('');
  const avvisa = (m) => { setEsito(m); try { window.alert(m); } catch { /* niente */ } };
  function inizia() {
    setEsito('');
    if (!window.confirm(`ATTENZIONE: sei sicuro di cancellare TUTTI gli iscritti di «${b.titolo}» (${n} prenotazioni)?\n\nPerderai tutti i dati se procedi: prenotazioni, persone iscritte, biglietti con QR, ingressi registrati e incassi delle prenotazioni.\nEventi, impostazioni, email/biglietto ed elenco allievi restano.\n\nNon si può annullare.`)) return;
    setParola(''); setChiedi(true);
  }
  async function svuota() {
    if (parola.trim().toUpperCase() !== 'CANCELLA') { setEsito('Scrivi «cancella» nel riquadro per confermare.'); return; }
    setInvio(true); setEsito('');
    const { data, error } = await supabaseBrowser().rpc('biglietteria_svuota_prenotazioni', { p_biglietteria: b.id });
    setInvio(false); setChiedi(false);
    if (error) {
      avvisa(/function|schema cache/i.test(error.message) ? 'Manca la query 190 su Supabase: lanciala e riprova.' : `Non cancellato: ${error.message}`);
      return;
    }
    if (!data || !data.prenotazioni) {
      avvisa(`Non è stato cancellato niente (risposta: ${JSON.stringify(data)}). Mandami questo messaggio.`);
      onFatto(); return;
    }
    avvisa(`Cancellate ${data.prenotazioni} prenotazioni e ${data.biglietti} biglietti${data.incassi ? `, ${data.incassi} incassi` : ''}.${data.incassi_tenuti ? ` ${data.incassi_tenuti} incassi restano negli Incassi perché collegati a una ricevuta.` : ''}`);
    onFatto();
  }
  return (
    <div className="bt-svuota">
      {!chiedi ? (
        <>
          <button type="button" className="btn btn-pericolo btn-piccolo" disabled={invio || !n} onClick={inizia}>{invio ? 'Cancello…' : 'Cancella tutti i prenotati'}</button>
          <span className="piccolo muto">Da usare dopo le prove, prima di aprire le prenotazioni vere.</span>
        </>
      ) : (
        <div className="bt-svuota-conferma">
          <label htmlFor="sv-parola"><strong>Per confermare scrivi «cancella»</strong> (maiuscole o minuscole, va bene uguale) ({n} prenotazioni di «{b.titolo}»)</label>
          <input id="sv-parola" value={parola} onChange={(e) => setParola(e.target.value)} autoFocus autoComplete="off" />
          <div className="azioni">
            <button type="button" className="btn btn-pericolo btn-piccolo" disabled={invio || parola.trim().toUpperCase() !== 'CANCELLA'} onClick={svuota}>{invio ? 'Cancello…' : 'Cancella definitivamente'}</button>
            <button type="button" className="link-btn piccolo" onClick={() => setChiedi(false)}>annulla</button>
          </div>
        </div>
      )}
      {esito && <span className="piccolo" role="status">{esito}</span>}
    </div>
  );
}

export default function Biglietteria({ palestraId, tutte, b, spettacoli, allievi, prenotazioni, riepilogo, biglietti = [], stripe }) {
  const router = useRouter();
  const [scheda, setScheda] = useState(spettacoli.length ? 'prenotazioni' : 'spettacoli');
  const [daAprire, setDaAprire] = useState(null);
  const [filtro, setFiltro] = useState('da_pagare');
  const [aggiungi, setAggiungi] = useState(false);
  const [sp, setSp] = useState('');
  const [cerca, setCerca] = useState('');
  const [nuova, setNuova] = useState(!b);
  const [imp, setImp] = useState(b ? { titolo: b.titolo, sottotitolo: b.sottotitolo || '', link_pagamento: b.link_pagamento || '', istruzioni_pagamento: b.istruzioni_pagamento || '', giorni_per_pagare: String(b.giorni_per_pagare), paga_in_segreteria: !!b.paga_in_segreteria, scadenza_attiva: b.scadenza_attiva !== false, stripe: b.stripe, locandina_url: b.locandina_url || null, locandina_mobile_url: b.locandina_mobile_url || null } : null);
  const [esitoImp, setEsitoImp] = useState('');
  const aggiorna = () => router.refresh();
  const perId = Object.fromEntries(spettacoli.map((s) => [s.id, s]));
  const prenotati = useMemo(() => {
    const m = {};
    for (const p of prenotazioni) if (p.allievo_id && ['pagata', 'gratis', 'da_pagare'].includes(statoDi(p))) m[p.allievo_id] = (m[p.allievo_id] || 0) + p.posti;
    return m;
  }, [prenotazioni]);
  const q = cerca.trim().toLowerCase();
  // codice dell'ordine (quello nell'email): è il codice della prenotazione "capo"
  const codiceOrdine = Object.fromEntries(prenotazioni.map((p) => [p.id, p.codice]));
  const codiceQ = /^[a-z0-9]{6}$/.test(q) ? q : '';
  const visibili = prenotazioni.filter((p) => {
    const st = statoDi(p);
    const ordine = (codiceOrdine[p.gruppo_id || p.id] || p.codice).toLowerCase();
    // scrivendo un codice si vede tutto l'ordine, qualunque sia lo stato (non serve cambiare filtro)
    if (codiceQ && (ordine === codiceQ || p.codice.toLowerCase() === codiceQ)) return !sp || p.spettacolo_id === sp;
    if (q && filtro !== 'tutte') { /* cercando, si guarda in tutte le prenotazioni */ } else {
    if (filtro === 'da_pagare' && st !== 'da_pagare') return false;
    if (filtro === 'confermate' && !['pagata', 'gratis'].includes(st)) return false;
    if (filtro === 'altre' && !['annullata', 'scaduta'].includes(st)) return false;
    }
    if (sp && p.spettacolo_id !== sp) return false;
    // ogni parola scritta deve comparire, in qualunque ordine (es. «rossi mario»): chi ha prenotato, allievo/a,
    // persone iscritte, codice, email, telefono
    const testo = `${p.nome} ${p.cognome} ${p.email} ${p.codice} ${ordine} ${p.allievo_nome || ''} ${p.telefono || ''} ${(p.partecipanti || []).map((x) => `${x.nome} ${x.cognome}`).join(' ')}`.toLowerCase();
    return !q || q.split(/\s+/).every((w) => testo.includes(w));
  });
  const conta = (f) => prenotazioni.filter((p) => { const st = statoDi(p); return f === 'da_pagare' ? st === 'da_pagare' : f === 'confermate' ? ['pagata', 'gratis'].includes(st) : f === 'altre' ? ['annullata', 'scaduta'].includes(st) : true; }).length;

  async function apriChiudi() {
    const { error } = await supabaseBrowser().from('biglietterie').update({ aperta: !b.aperta }).eq('id', b.id);
    if (!error) aggiorna();
  }
  async function salvaImp() {
    setEsitoImp('');
    const link = imp.link_pagamento.trim();
    if (link && !/^https?:\/\//i.test(link)) { setEsitoImp('Il link di pagamento deve iniziare con https://'); return; }
    const { error } = await supabaseBrowser().from('biglietterie').update({
      titolo: imp.titolo.trim() || b.titolo, sottotitolo: imp.sottotitolo.trim() || null, link_pagamento: link || null,
      istruzioni_pagamento: imp.istruzioni_pagamento.trim() || null, giorni_per_pagare: Math.max(1, Number(imp.giorni_per_pagare) || 4), paga_in_segreteria: !!imp.paga_in_segreteria, scadenza_attiva: !!imp.scadenza_attiva, stripe: !!imp.stripe,
      locandina_url: imp.locandina_url || null, locandina_mobile_url: imp.locandina_mobile_url || null,
    }).eq('id', b.id);
    setEsitoImp(error ? `Non salvato: ${error.message}` : 'Salvato ✓');
    if (!error) aggiorna();
  }
  async function nuovoSpettacolo() {
    const { error } = await supabaseBrowser().from('biglietteria_spettacoli').insert({
      biglietteria_id: b.id, palestra_id: palestraId, titolo: `Evento ${spettacoli.length + 1}`, ordine: spettacoli.length + 1,
      inizio: spettacoli[spettacoli.length - 1]?.inizio || new Date().toISOString(), con_allievi: false, offerta_libera: false,
      contributo_cent: 0, contributo_per_posto: false, posti_per_allievo: 2, max_per_prenotazione: 10, chiuso: false,
    });
    if (!error) aggiorna();
  }
  function esporta() {
    const righe = [['Codice', 'Stato', 'Spettacolo', 'Nome', 'Cognome', 'Email', 'Telefono', 'Allievo', 'Posti', 'Persone', 'Extra', 'Offerta €', 'Totale €', 'Metodo', 'Prenotata', 'Pagata']];
    for (const p of visibili) {
      righe.push([p.codice, statoDi(p) === 'gratis' && p.totale_cent > 0 ? 'Confermata' : STATI[statoDi(p)], perId[p.spettacolo_id]?.titolo, p.nome, p.cognome, p.email, p.telefono, p.allievo_nome, p.posti,
        (p.partecipanti || []).map((x) => `${x.nome} ${x.cognome}`).join(', '), testoExtra(p.extra, p.pizze),
        euroTesto(p.offerta_cent), euroTesto(p.totale_cent), p.metodo, dataBreve(p.created_at), p.pagata_at ? dataBreve(p.pagata_at) : '']);
    }
    const blob = new Blob(['﻿' + righe.map((r) => r.map(csvCella).join(';')).join('\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `prenotazioni-${b.slug}.csv`; a.click(); URL.revokeObjectURL(a.href);
  }

  if (nuova || !b) {
    return (
      <main className="pagina-larga bt">
        <div className="intestazione"><h1>Biglietteria saggio</h1></div>
        <Nuova palestraId={palestraId} onFatto={(id) => { setNuova(false); router.push(`/gestione/biglietteria?b=${id}`); router.refresh(); }} />
        {b && <button type="button" className="link-btn" onClick={() => setNuova(false)}>Torna a {b.titolo}</button>}
      </main>
    );
  }

  const linkPubblico = typeof window !== 'undefined' ? `${window.location.origin}/saggio?b=${b.slug}` : `/saggio?b=${b.slug}`;
  return (
    <main className="pagina-larga bt">
      <div className="intestazione bt-testa">
        <div>
          <h1>{b.titolo}</h1>
          <p className="piccolo">
            <span className={`tag ${b.aperta ? 'tag-ok' : 'tag-neutro'}`}>{b.aperta ? 'prenotazioni aperte' : 'chiusa al pubblico'}</span>{' '}
            Link per il pubblico: <a href={`/saggio?b=${b.slug}`} target="_blank" rel="noopener noreferrer">/saggio</a>{' '}
            <button type="button" className="link-btn piccolo" onClick={() => { try { navigator.clipboard.writeText(linkPubblico); } catch { /* niente */ } }}>copia link</button>
          </p>
        </div>
        <div className="azioni">
          <button type="button" className={`btn ${b.aperta ? '' : 'btn-primario'}`} onClick={apriChiudi}>{b.aperta ? 'Chiudi le prenotazioni' : 'Apri le prenotazioni'}</button>
          <Link href="/gestione/biglietteria/ingresso" className="btn" prefetch={false}>Ingresso (QR)</Link>
          {tutte.length > 1 && (
            <select value={b.id} onChange={(e) => router.push(`/gestione/biglietteria?b=${e.target.value}`)} aria-label="Biglietteria">
              {tutte.map((x) => <option key={x.id} value={x.id}>{x.titolo}</option>)}
            </select>
          )}
          <button type="button" className="link-btn piccolo" onClick={() => setNuova(true)}>Nuova biglietteria</button>
        </div>
      </div>

      <div className="bt-riepilogo">
        {riepilogo.map((r) => (
          <button key={r.spettacolo_id} type="button" className="bt-tessera bt-tessera-clic" title="Apri l'evento" onClick={() => { setScheda('spettacoli'); setDaAprire((x) => ({ id: r.spettacolo_id, n: (x?.n || 0) + 1 })); }}>
            <strong>{r.titolo}</strong>
            {(() => {
              // conti della sala, una riga per voce: capienza − allievi in scena − prenotati = liberi;
              // sotto, i posti che gli allievi possono ancora prenotare (non occupano ancora, ma potrebbero mancare)
              const sp = spettacoli.find((x) => x.id === r.spettacolo_id);
              const base = sp?.posti_per_allievo || 0;
              const inScenaL = allievi.filter((a) => a.spettacolo_id === r.spettacolo_id && a.posti !== 0);   // chi ha 0 posti non fa l'evento
              const inScena = inScenaL.length;
              const conAl = !!sp?.capienza_con_allievi && inScena > 0;
              const prenotatiTot = r.posti_confermati + (r.posti_in_attesa || 0);
              const liberi = r.capienza != null ? r.capienza - (conAl ? inScena : 0) - prenotatiTot : null;
              const potenziali = sp?.con_allievi ? inScenaL.reduce((n, a) => n + Math.max((a.posti ?? base) - (prenotati[a.id] || 0), 0), 0) : 0;
              const mancano = liberi != null ? potenziali - Math.max(liberi, 0) : 0;
              const pieno = r.capienza ? Math.min(100, Math.round(((r.capienza - Math.max(liberi ?? 0, 0)) / r.capienza) * 100)) : 0;
              return (
                <span className="bt-conti">
                  {r.capienza != null && <span className="bt-conto"><span>Capienza sala</span><b>{r.capienza}</b></span>}
                  {inScena > 0 && <span className="bt-conto"><span>Allievi in scena{conAl ? '' : <span className="muto"> (non occupano posti)</span>}</span><b>{conAl ? '− ' : ''}{inScena}</b></span>}
                  <span className="bt-conto"><span>Prenotati{r.posti_in_attesa ? <span className="muto"> ({r.posti_in_attesa} da pagare)</span> : ''}</span><b>{r.capienza != null ? '− ' : ''}{prenotatiTot}</b></span>
                  {liberi != null && (
                    <>
                      <span className={`bt-conto bt-conto-liberi${liberi <= 0 ? ' rosso' : ''}`}><span>Posti liberi</span><b>{Math.max(liberi, 0)} / {r.capienza}</b></span>
                      <span className="bt-barra" aria-hidden="true"><span style={{ width: `${pieno}%` }} /></span>
                      {liberi < 0 && <span className="bt-conto-avviso">⚠ {-liberi} persone oltre la capienza</span>}
                    </>
                  )}
                  {potenziali > 0 && (
                    <span className={`bt-conto bt-conto-pot${mancano > 0 ? ' rosso' : ''}`}>
                      <span>Ancora prenotabili dagli allievi</span><b>{potenziali}</b>
                    </span>
                  )}
                  {potenziali > 0 && liberi != null && (mancano > 0
                    ? <span className="bt-conto-avviso">⚠ se prenotano tutti mancano {mancano} posti</span>
                    : <span className="bt-conto-ok">✓ c&apos;è posto anche se prenotano tutti</span>)}
                </span>
              );
            })()}
            <span className="piccolo">{r.allievi ? `${r.allievi} allievi in elenco · ` : ''}{r.pizze ? `${r.pizze} extra ordinati · ` : ''}incassato {euro(r.incassato_cent)}{r.da_incassare_cent ? ` · attesi ${euro(r.da_incassare_cent)}` : ''}{r.ingresso_cent ? ` · all'ingresso ${euro(r.ingresso_cent)}` : ''}{r.evento_cent ? ` · durante l'evento ${euro(r.evento_cent)} (non incassati dalla scuola)` : ''}</span>
            {r.entrati > 0 && <span className="piccolo">entrati {r.entrati}</span>}
            <span className="bt-tessera-apri piccolo">apri l&apos;evento ›</span>
          </button>
        ))}
      </div>

      <nav className="bt-schede" aria-label="Sezioni">
        {[['prenotazioni', 'Prenotazioni'], ['registro', 'Registro ingresso'], ['spettacoli', 'Eventi'], ['allievi', 'Elenco allievi'], ['impostazioni', 'Pagamento e testi'], ['grafica', 'Email e biglietto']].map(([k, t]) => (
          <button key={k} type="button" aria-current={scheda === k ? 'page' : undefined} onClick={() => setScheda(k)}>{t}</button>
        ))}
      </nav>

      {scheda === 'prenotazioni' && (
        <section>
          <div className="azioni bt-filtri">
            {[['da_pagare', 'Da pagare'], ['confermate', 'Confermate'], ['altre', 'Annullate e scadute'], ['tutte', 'Tutte']].map(([k, t]) => (
              <button key={k} type="button" className="bt-filtro" aria-pressed={filtro === k} onClick={() => setFiltro(k)}>{t} ({conta(k)})</button>
            ))}
            <select value={sp} onChange={(e) => setSp(e.target.value)} aria-label="Spettacolo">
              <option value="">Tutti gli spettacoli</option>
              {spettacoli.map((s) => <option key={s.id} value={s.id}>{oraSpettacolo(s.inizio)} · {s.titolo}</option>)}
            </select>
            <input className="bt-cerca-pren" type="search" value={cerca} onChange={(e) => setCerca(e.target.value)} placeholder="Cerca: allievo/a, persona iscritta, chi ha prenotato, codice (es. PK72EY), email" aria-label="Cerca nelle prenotazioni" />
            <button type="button" className="btn btn-piccolo" onClick={esporta} disabled={!visibili.length}>Esporta CSV</button>
            <button type="button" className="btn btn-primario btn-piccolo" onClick={() => setAggiungi((x) => !x)} disabled={!spettacoli.length}>Aggiungi iscritti a mano</button>
          </div>
          <EmailFerme b={b} giro={prenotazioni.length + ':' + prenotazioni.filter((p) => p.stato === 'pagata').length} />
          {aggiungi && <AggiungiIscritti spettacoli={spettacoli} allievi={allievi} onChiudi={() => setAggiungi(false)} onFatto={aggiorna} />}
          {q && <p className="piccolo muto">Cercando si guarda in tutte le prenotazioni (pagate, da pagare, annullate). Con il codice dell&apos;email compare tutto l&apos;ordine: ogni evento con le sue persone, e «Modifica» per cambiarle.</p>}
          {filtro === 'da_pagare' && <p className="piccolo muto">Controlla Satispay (o il conto): nella causale c&apos;è il codice. Chi ha prenotato più eventi insieme paga una volta sola: confermandone uno si conferma tutto l&apos;ordine. Trovato il pagamento, premi «Pagamento arrivato»: partono i biglietti per email e l&apos;incasso va negli Incassi.</p>}
          {visibili.length === 0 ? <div className="vuoto">Nessuna prenotazione qui.</div> : (
            <ul className="bt-prenotazioni">{visibili.map((p) => <Riga key={p.id} p={p} s={perId[p.spettacolo_id]} perId={perId}
                ordine={p.gruppo_id ? prenotazioni.filter((x) => x.gruppo_id === p.gruppo_id) : []} onFatto={aggiorna} />)}</ul>
          )}
          <SvuotaPrenotazioni b={b} n={prenotazioni.length} onFatto={aggiorna} />
        </section>
      )}

      {scheda === 'registro' && <Registro key={biglietti.length} b={b} spettacoli={spettacoli} prenotazioni={prenotazioni} biglietti={biglietti} allievi={allievi} />}

      {scheda === 'spettacoli' && (
        <>
          {spettacoli.map((s) => <Spettacolo key={`${s.id}-${s.inizio}-${s.titolo}`} s={s} nPren={prenotazioni.filter((p) => p.spettacolo_id === s.id).length} nAllievi={allievi.filter((a) => a.spettacolo_id === s.id && a.posti !== 0).length} aperto={spettacoli.length === 1} apri={daAprire?.id === s.id ? daAprire.n : 0} altri={spettacoli.filter((x) => x.id !== s.id)} onSalvato={aggiorna} />)}
          {spettacoli.length === 0 && <div className="vuoto">Nessun evento ancora: aggiungine uno (o quanti ne servono).</div>}
          <button type="button" className="btn" onClick={nuovoSpettacolo}>Aggiungi un evento</button>
          <p className="piccolo muto">Gli orari sono quelli del giorno scelto: {spettacoli.map((s) => quandoSpettacolo(s.inizio)).join(' · ')}</p>
        </>
      )}

      {scheda === 'allievi' && (
        <>
          {spettacoli.some((s) => s.con_allievi)
            ? <Allievi b={b} spettacoli={spettacoli} allievi={allievi} prenotati={prenotati} onFatto={aggiorna} />
            : <div className="vuoto">Nessuno spettacolo con elenco allievi.</div>}
        </>
      )}

      {scheda === 'grafica' && <EmailEBiglietto key={b.id} b={b} spettacoli={spettacoli} onFatto={aggiorna} />}

      {scheda === 'impostazioni' && imp && (
        <section className="pannello bt-imp">
          <div className="bt-imp-col">
            <h3 className="bt-imp-tit">Pagina di prenotazione</h3>
            <div className="campo"><label htmlFor="bi-t">Titolo</label><input id="bi-t" value={imp.titolo} onChange={(e) => setImp({ ...imp, titolo: e.target.value })} /></div>
            <div className="campo"><label htmlFor="bi-s">Testo in cima alla pagina (regole)</label><textarea id="bi-s" rows={4} value={imp.sottotitolo} onChange={(e) => setImp({ ...imp, sottotitolo: e.target.value })} /></div>
            <div className="bt-locandine">
              <Immagine url={imp.locandina_url} cartella="biglietteria" etichetta="Locandina (computer)" onChange={(url) => setImp({ ...imp, locandina_url: url })} />
              <Immagine url={imp.locandina_mobile_url} cartella="biglietteria" etichetta="Locandina telefono (facoltativa)" onChange={(url) => setImp({ ...imp, locandina_mobile_url: url })} />
            </div>
            <p className="piccolo muto">Chi apre il link vede prima la locandina a tutto schermo; toccandola si apre la prenotazione. Senza quella del telefono, sul telefono si vede la stessa.</p>
          </div>
          <div className="bt-imp-col">
            <h3 className="bt-imp-tit">Pagamento</h3>
            <div className="campo"><label htmlFor="bi-l">Link di pagamento (es. Satispay della scuola)</label>
              <input id="bi-l" value={imp.link_pagamento} onChange={(e) => setImp({ ...imp, link_pagamento: e.target.value })} placeholder="https://…" /></div>
            <div className="campo"><label htmlFor="bi-i">Istruzioni per il pagamento</label>
              <textarea id="bi-i" rows={3} value={imp.istruzioni_pagamento} onChange={(e) => setImp({ ...imp, istruzioni_pagamento: e.target.value })}
                        placeholder="es. Paga con Satispay alla scuola Ritmo Metropolitano e scrivi il codice nel messaggio." /></div>
            <div className="bt-imp-scad">
              <label className="spunta"><input type="checkbox" checked={!!imp.scadenza_attiva} onChange={(e) => setImp({ ...imp, scadenza_attiva: e.target.checked })} />
                <span>Le prenotazioni non pagate scadono dopo</span></label>
              <input aria-label="Giorni lavorativi per pagare" className="bt-imp-giorni" inputMode="numeric" disabled={!imp.scadenza_attiva} value={imp.giorni_per_pagare} onChange={(e) => setImp({ ...imp, giorni_per_pagare: e.target.value })} />
              <span>giorni lavorativi</span>
              <span className="piccolo muto bt-imp-nota">Scade alle 23:59 dell&apos;ultimo giorno (sabati, domeniche e festivi non contano) e i posti tornano liberi. Senza spunta restano tenute finché le confermi o annulli. Gli eventi gratuiti sono confermati subito.</span>
            </div>
            <label className="spunta"><input type="checkbox" checked={!!imp.paga_in_segreteria} onChange={(e) => setImp({ ...imp, paga_in_segreteria: e.target.checked })} />
              <span>Si può pagare anche in segreteria <span className="piccolo muto">(il promemoria lo dice)</span></span></label>
            <label className="spunta"><input type="checkbox" checked={!!imp.stripe} disabled={!stripe && !imp.stripe} onChange={(e) => setImp({ ...imp, stripe: e.target.checked })} />
              <span>Pagamento anche con carta (Stripe): confermato da solo, biglietti subito{!stripe ? <span className="piccolo muto"> — Stripe non è attivo sul sito</span> : ''}</span></label>
          </div>
          <div className="azioni bt-imp-salva"><button type="button" className="btn btn-primario" onClick={salvaImp}>Salva</button>{esitoImp && <span className="piccolo">{esitoImp}</span>}</div>
        </section>
      )}
    </main>
  );
}
