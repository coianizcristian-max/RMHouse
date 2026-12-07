import { impostazioni } from '../dati';
import { usoResend, soglie, RISERVA } from '@/lib/resendQuota';
import RiprovaEmail from './RiprovaEmail';

export const dynamic = 'force-dynamic';

const SPIEGA_CONSEGNA = { bounced: 'rimbalzata: indirizzo inesistente o casella piena', failed: 'non spedita da Resend', suppressed: 'bloccata: l\'indirizzo era già rimbalzato o ha segnalato spam', canceled: 'annullata' };

// Cosa è collegato e cosa no: si legge dalla configurazione del sito, i codici non si vedono mai
export default async function PaginaIntegrazioni() {
  const { palestra, supabase } = await impostazioni('base_url, email_mittente, email, google_review_url, dati_fiscali');
  const env = (k) => !!process.env[k];
  const [uso, { data: ctrl }] = await Promise.all([usoResend(), supabase.rpc('email_problemi', { p_giorni: 7 })]);
  const sg = soglie(uso);
  const voci = [
    ['Database e accessi (Supabase)', env('NEXT_PUBLIC_SUPABASE_URL') && env('SUPABASE_SERVICE_ROLE_KEY'), 'Collegato.', 'Mancano le chiavi di Supabase su Vercel.'],
    ['Email (Resend)', env('RESEND_API_KEY'), `Collegato. Le email partono da ${palestra.email_mittente || '—'}.`, 'Manca RESEND_API_KEY: nessuna email automatica parte.'],
    ['Mittente con il vostro dominio', !!palestra.email_mittente && !palestra.email_mittente.includes('resend.dev'),
      'Le email partono dal vostro dominio.', 'Le email partono da onboarding@resend.dev: verifica il dominio su Resend e cambia il mittente in Struttura → Sede e contatti.'],
    ['Lavori automatici (cron)', env('CRON_SECRET'), 'Configurato: promemoria, scadenze e invii partono da soli.', 'Manca CRON_SECRET: i lavori automatici non partono.'],
    ['Notifiche sul telefono (web push)', env('NEXT_PUBLIC_VAPID_PUBLIC_KEY') && env('VAPID_PRIVATE_KEY'), 'Collegato.', 'Mancano le chiavi VAPID.'],
    ['Indirizzo del sito nei messaggi', !!palestra.base_url && !palestra.base_url.includes('TUO-SITO'), `I link nelle email puntano a ${palestra.base_url}.`, "Manca l'indirizzo del sito: i link nelle email arrivano monchi."],
    ['Recensioni Google', !!palestra.google_review_url, "Il link va nell'email dopo la prova.", 'Manca il link alle recensioni (Impostazioni → Regole e prenotazioni).'],
    ['Dati fiscali della scuola', !!palestra.dati_fiscali, 'Stampati su ricevute e attestati.', 'Mancano: ricevute e attestati escono senza P.IVA e codice fiscale (Struttura → Sede e contatti).'],
    ['Pagamenti online (Stripe)', process.env.PAGAMENTI_ONLINE === 'true' && env('STRIPE_SECRET_KEY') && env('STRIPE_WEBHOOK_SECRET'),
      (process.env.STRIPE_SECRET_KEY || '').startsWith('sk_live_') ? 'Attivi: si incassa davvero.' : 'Attivi in modalità di prova.',
      'Pronti ma spenti: mancano le chiavi. Istruzioni in Impostazioni → Pagamenti online.'],
  ];

  return (
    <>
      <div className="intestazione">
        <div className="occhiello">Impostazioni</div>
        <h1>Integrazioni</h1>
        <p>I servizi collegati al gestionale e cosa manca. Le chiavi si inseriscono su Vercel: qui si vede solo se ci sono.</p>
      </div>
      <ul className="elenco-stati">
        {voci.map(([nome, ok, si, no]) => (
          <li key={nome} className={ok ? 'ok' : 'manca'}>
            <span className="es-segno" aria-hidden="true">{ok ? '✓' : '!'}</span>
            <span><strong>{nome}</strong><span className="piccolo muto" style={{ display: 'block' }}>{ok ? si : no}</span></span>
          </li>
        ))}
      </ul>
      {env('RESEND_API_KEY') && (
        <section className="pannello" style={{ marginTop: 16 }}>
          <h3>Email di oggi su Resend (tutte le app dell&apos;account)</h3>
          {uso ? (
            <p>Oggi <strong>{uso.giorno.usate}{uso.giorno.limite != null ? ` su ${uso.giorno.limite}` : ''}</strong> · questo mese <strong>{uso.mese.usate}{uso.mese.limite != null ? ` su ${uso.mese.limite}` : ''}</strong>.
              {Number.isFinite(sg.giorno) && <> A <strong>{sg.giorno}</strong> (ne lascia {RISERVA} alle altre app) {env('BREVO_API_KEY') ? 'passa a Brevo (300 gratis al giorno); finito anche Brevo, ' : ''}le email restano in coda e partono tutte insieme in un blocco unico alle 23:55.</>}</p>
          ) : (
            <p className="piccolo">Resend non dice quante email ha usato l&apos;account: la chiave è di tipo «Sending access». Il gestionale conta le sue
              e legge il conteggio di Resend a ogni invio, quindi la soglia funziona lo stesso. Per vedere qui il conteggio di tutte le app, su Resend crea una chiave
              «Full access» e mettila su Vercel al posto di quella attuale.</p>
          )}
        </section>
      )}
      {ctrl && (
        <section className="pannello" style={{ marginTop: 16 }} id="consegne">
          <h3>Controllo consegne · ultimi 7 giorni</h3>
          <p>Spedite <strong>{ctrl.inviate}</strong> · consegnate <strong>{ctrl.consegnate}</strong>
            {ctrl.da_confermare ? <> · in attesa di conferma da Resend <strong>{ctrl.da_confermare}</strong></> : null}
            {ctrl.in_coda ? <> · in coda <strong>{ctrl.in_coda}</strong></> : null}</p>
          {ctrl.non_controllabili > 0 && <p className="piccolo">{ctrl.non_controllabili} email spedite non si possono controllare: la chiave di Resend su Vercel è «Sending access».
            Su Resend crea una chiave «Full access» e mettila su Vercel come RESEND_CONTROLLO_KEY (o al posto di RESEND_API_KEY).</p>}
          {(ctrl.problemi || []).length === 0 ? <p className="piccolo">Nessun problema: tutte le email controllate sono arrivate.</p> : (
            <>
              <p><strong className="rosso">{ctrl.problemi.length} email con problemi</strong>. Quelle <b>non partite</b> si rimettono in coda qui; quelle <b>non consegnate</b>
                hanno l&apos;indirizzo sbagliato o bloccato: correggilo e rimandala (biglietteria: Prenotazioni → la prenotazione → Modifica → Rimanda email).</p>
              {ctrl.problemi.some((x) => x.stato !== 'non_consegnata') && <p><RiprovaEmail /></p>}
              <ul className="bt-email-elenco">
                {ctrl.problemi.map((x) => (
                  <li key={x.id}><span><strong>{x.destinatario}</strong> · {x.oggetto || x.evento}</span>
                    <span className="piccolo">{x.stato === 'non_consegnata' ? <b className="rosso">non consegnata ({SPIEGA_CONSEGNA[x.consegna] || x.consegna})</b>
                      : x.stato === 'non_riuscita' ? <b className="rosso">non partita</b> : 'in coda'}{x.errore ? ` · ${String(x.errore).slice(0, 140)}` : ''}
                      {x.stato !== 'non_consegnata' && <> <RiprovaEmail id={x.id} testo="rimetti in coda" /></>}</span></li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </>
  );
}
