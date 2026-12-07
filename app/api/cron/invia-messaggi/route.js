import { NextResponse } from 'next/server';
import webpush from 'web-push';
import { supabaseAdmin } from '@/lib/supabase/admin';
import { usoResend, soglie, dopoAzzeramento, inizioGiornoUTC, inizioMeseUTC } from '@/lib/resendQuota';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Invia i messaggi in coda il cui orario è arrivato.
// Chiamato ogni 5 minuti dal cron di Supabase (vedi supabase/migrations/003_cron.sql).
async function invia(request) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ errore: 'non autorizzato' }, { status: 401 });
  }
  const db = supabaseAdmin();
  // senza Resend le email restano in coda, ma le notifiche sul telefono partono lo stesso
  const email = process.env.RESEND_API_KEY ? await inviaEmail(db) : { saltato: 'RESEND_API_KEY mancante' };
  if (email.errore) return NextResponse.json({ errore: email.errore }, { status: 500 });
  const push = await inviaPush(db);
  const consegne = process.env.RESEND_API_KEY ? await controllaConsegne(db) : null;
  return NextResponse.json({ ...email, push, consegne });
}

// Limiti di Resend: vedi lib/resendQuota.js. Arrivati alla soglia (di serie 90 al giorno, contando TUTTE le app
// dell'account) le email NON si perdono: restano in coda e partono tutte insieme alle 23:55 (vedi «Blocco delle 23:55»).
const PAUSA_MS = 600;   // al massimo 2 email al secondo
const API_RESEND = process.env.RESEND_API_URL || 'https://api.resend.com';   // RESEND_API_URL solo per le prove
const chiaveControllo = () => process.env.RESEND_CONTROLLO_KEY || process.env.RESEND_API_KEY;

// BREVO (facoltativo, gratis 300 email al giorno): se su Vercel c'è BREVO_API_KEY, quando Resend arriva alla soglia
// le email partono con Brevo (fino a BREVO_LIMITE_GIORNO meno la riserva, di serie 290). Solo quando è finito anche
// Brevo si aspetta il blocco delle 23:55. Il dominio del mittente deve essere autenticato anche su Brevo.
const API_BREVO = process.env.BREVO_API_URL || 'https://api.brevo.com';   // BREVO_API_URL solo per le prove
const SOGLIA_BREVO = Math.max(0, (Number(process.env.BREVO_LIMITE_GIORNO) || 300) - Math.max(0, Number(process.env.RESEND_RISERVA ?? 10)));
const mittenteDa = (t) => { const m = String(t || '').match(/^\s*(.*?)\s*<([^>]+)>\s*$/); return m ? { name: m[1].replace(/^"|"$/g, '') || undefined, email: m[2] } : { email: String(t || '').trim() }; };
async function mandaBrevo(c) {
  return fetch(`${API_BREVO}/v3/smtp/email`, {
    method: 'POST', headers: { 'api-key': process.env.BREVO_API_KEY, 'Content-Type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ sender: mittenteDa(c.from), to: c.to.map((email) => ({ email })), ...(c.reply_to ? { replyTo: { email: mittenteDa(c.reply_to).email } } : {}),
      subject: c.subject, textContent: c.text, ...(c.html ? { htmlContent: c.html } : {}) }),
  });
}
const dormi = (ms) => new Promise((r) => setTimeout(r, ms));

// le email già scadute in coda ripartono più tardi, senza contare tentativi (così il sito non viene chiamato a vuoto)
async function rimanda(db, quando, motivo) {
  await db.from('messaggi_coda').update({ programmato_per: quando, errore: motivo })
    .eq('stato', 'in_coda').eq('canale', 'email').lte('programmato_per', new Date().toISOString());
}
const oraItalia = (iso) => new Date(iso).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// «Blocco delle 23:55»: arrivati alla soglia (di serie 90 su tutte le app) le email si fermano e alle 23:55 italiane
// partono TUTTE INSIEME in un blocco unico (invio a gruppi di 100 con /emails/batch, uno dopo l'altro). Resend di solito
// accetta il blocco anche oltre il limite e poi non ne accetta altre fino all'azzeramento (mezzanotte UTC = 01:00 italiane,
// 02:00 con l'ora legale). Quelle che Resend dovesse rifiutare ripartono da sole subito dopo l'azzeramento (01:05).
const ORA_BLOCCO = { h: 23, m: 55 };
function istanteRoma(dataRoma, h, m) {          // dataRoma 'YYYY-MM-DD' → istante delle h:m ora italiana
  const prova = new Date(`${dataRoma}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`);
  const roma = new Date(prova.toLocaleString('en-US', { timeZone: 'Europe/Rome' }));
  const utc = new Date(prova.toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(prova.getTime() - (roma - utc));
}
const dataRoma = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
function finestraBlocco(adesso = process.env.PROVA_ADESSO ? new Date(process.env.PROVA_ADESSO) : new Date()) {   // PROVA_ADESSO solo per le prove
  const oggi = istanteRoma(dataRoma(adesso), ORA_BLOCCO.h, ORA_BLOCCO.m);
  const ieri = istanteRoma(dataRoma(new Date(adesso.getTime() - 86400000)), ORA_BLOCCO.h, ORA_BLOCCO.m);
  const inizio = adesso >= oggi ? oggi : ieri;
  const d = new Date(inizio); const fine = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));   // azzeramento Resend
  return { dentro: adesso >= inizio && adesso < fine, prossima: adesso >= oggi ? istanteRoma(dataRoma(new Date(adesso.getTime() + 86400000)), ORA_BLOCCO.h, ORA_BLOCCO.m) : oggi };
}

async function inviaEmail(db) {
  // uso di oggi e del mese: da Resend (tutte le app) se la chiave lo permette, altrimenti contato dal gestionale (giorno UTC)
  const contaDal = async (dal) => (await db.from('messaggi_coda').select('id', { count: 'exact', head: true })
    .eq('canale', 'email').eq('stato', 'inviato').gte('inviato_at', new Date(dal).toISOString())).count || 0;
  const daResend = await usoResend();
  const uso = daResend || { fonte: 'gestionale', giorno: { usate: await contaDal(inizioGiornoUTC()), azzera: null }, mese: { usate: await contaDal(inizioMeseUTC()), azzera: null } };
  const soglia = soglie(daResend);
  let oggi = uso.giorno.usate, mese = uso.mese.usate;
  const blocco = finestraBlocco();
  const conBrevo = !!process.env.BREVO_API_KEY;
  let brevoOggi = conBrevo ? ((await db.from('messaggi_coda').select('id', { count: 'exact', head: true }).eq('canale', 'email').eq('stato', 'inviato')
    .like('resend_id', 'brevo:%').gte('inviato_at', istanteRoma(dataRoma(new Date()), 0, 0).toISOString())).count || 0) : 0;
  let brevoFinito = !conBrevo || brevoOggi >= SOGLIA_BREVO;
  const fermaMese = async () => { const q = dopoAzzeramento(uso.mese.azzera, true); await rimanda(db, q, `limite mensile di Resend quasi raggiunto (${mese} usate, soglia ${soglia.mese}): partono il ${oraItalia(q)}`); };
  const fermaGiorno = async () => { const q = blocco.prossima.toISOString(); await rimanda(db, q, `limite giornaliero di Resend quasi raggiunto (${oggi} usate su tutte le app, soglia ${soglia.giorno}): partono tutte insieme in un blocco unico alle ${oraItalia(q)}`); };
  if (mese >= soglia.mese) { await fermaMese(); return { inviati: 0, rimandate: 'mese', uso }; }
  if (!blocco.dentro && oggi >= soglia.giorno && brevoFinito) { await fermaGiorno(); return { inviati: 0, rimandate: 'giorno', uso }; }
  // nella finestra del blocco si manda tutto quello che è in coda (solo il tetto mensile resta); fuori, fino alla soglia
  const quante = blocco.dentro ? Math.max(1, Math.min(500, soglia.mese - mese)) : Math.max(1, Math.min(40, Math.max(soglia.giorno - oggi, 0) + (brevoFinito ? 0 : SOGLIA_BREVO - brevoOggi), soglia.mese - mese));

  const { data: coda, error } = await db
    .from('messaggi_coda')
    .select('id, chiave, destinatario, oggetto, corpo, html, tentativi, canale, palestre ( nome, email, email_mittente )')
    .eq('stato', 'in_coda')
    .eq('canale', 'email')
    .lte('programmato_per', new Date().toISOString())
    .order('programmato_per')
    .limit(quante);
  if (error) return { errore: error.message };

  // email della biglietteria: si usa il suo mittente, se impostato (Biglietteria → Email e biglietto)
  const mittenteBiglietteria = {};
  const idPren = [...new Set(coda.filter((m) => /^(biglietti|promemoria|gratis):/.test(m.chiave || '')).map((m) => m.chiave.split(':')[1]))];
  if (idPren.length) {
    const { data: pren } = await db.from('biglietteria_prenotazioni')
      .select('id, biglietteria_spettacoli ( biglietterie ( email_mittente ) )').in('id', idPren);
    for (const r of pren || []) {
      const mit = r.biglietteria_spettacoli?.biglietterie?.email_mittente;
      if (mit) mittenteBiglietteria[r.id] = mit;
    }
  }
  const corpo = (m) => {
    const p = m.palestre;
    return {
      from: mittenteBiglietteria[(m.chiave || '').split(':')[1]] || p.email_mittente || `${p.nome} <onboarding@resend.dev>`,
      to: [m.destinatario],
      reply_to: p.email || undefined,
      subject: m.oggetto || p.nome,
      text: m.corpo,
      ...(m.html ? { html: m.html } : {}),   // email con immagini (es. biglietti: logo e locandina)
    };
  };
  const post = (percorso, dati) => fetch(`${API_RESEND}${percorso}`, {
    method: 'POST', headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify(dati),
  });
  const segnaInviata = (m, idResend) => db.from('messaggi_coda').update({ stato: 'inviato', inviato_at: new Date().toISOString(), errore: null, resend_id: idResend || null, consegna: idResend ? 'sent' : null }).eq('id', m.id);
  async function segnaFallita(m, res) {
    const testo = (await res.text()).slice(0, 500);
    // errori del server di Resend (5xx): non è colpa dell'email, non si consuma il tentativo
    const temporaneo = res.status >= 500;
    // dominio non verificato su Resend / mittente non valido: riprovare non serve, si ferma subito
    const definitivo = res.status === 403 && /verify a domain|testing emails|not verified|from/i.test(testo);
    const tentativi = definitivo ? 3 : m.tentativi + (temporaneo ? 0 : 1);
    await db.from('messaggi_coda').update({
      tentativi, errore: testo, stato: tentativi >= 3 ? 'errore' : 'in_coda',   // fino a 3 tentativi, a 15 minuti di distanza
      programmato_per: new Date(Date.now() + 15 * 60_000).toISOString(),
    }).eq('id', m.id);
  }
  // quota finita (429): tutto il resto aspetta l'azzeramento, nessun tentativo consumato. true = fermarsi
  async function quotaFinita(testo) {
    if (/daily|giorn/i.test(testo)) { const q = dopoAzzeramento(uso.giorno.azzera); await rimanda(db, q, `Resend: quota giornaliera finita, partono alle ${oraItalia(q)}`); return true; }
    if (/month|mens/i.test(testo)) { const q = dopoAzzeramento(uso.mese.azzera, true); await rimanda(db, q, `Resend: quota mensile finita, partono il ${oraItalia(q)}`); return true; }
    return false;
  }
  const contaHeader = (res, n) => {   // Resend dice quante email ha già usato l'account oggi/nel mese (tutte le app)
    const hg = Number(res.headers.get('x-resend-daily-quota')), hm = Number(res.headers.get('x-resend-monthly-quota'));
    oggi = Number.isFinite(hg) && hg > 0 ? Math.max(oggi + n, hg) : oggi + n;
    mese = Number.isFinite(hm) && hm > 0 ? Math.max(mese + n, hm) : mese + n;
  };

  let inviati = 0, falliti = 0;
  // una alla volta (fuori dal blocco, oppure se un gruppo del blocco viene respinto per un indirizzo sbagliato)
  async function unaAllaVolta(elenco, rispettaSoglia) {
    for (const m of elenco) {
      if (mese >= soglia.mese) { await fermaMese(); return false; }
      // Resend alla soglia: si passa a Brevo (se c'è e non è finito), altrimenti si aspetta il blocco delle 23:55
      if (rispettaSoglia && oggi >= soglia.giorno) {
        if (brevoFinito) { await fermaGiorno(); return false; }
        if (inviati + falliti > 0) await dormi(200);
        const r = await mandaBrevo(corpo(m)).catch(() => null);
        if (r && r.ok) { brevoOggi++; inviati++; const d = await r.json().catch(() => ({})); await segnaInviata(m, d?.messageId ? `brevo:${d.messageId}` : null); if (brevoOggi >= SOGLIA_BREVO) brevoFinito = true; continue; }
        if (!r || r.status === 429 || r.status === 402 || r.status >= 500) { brevoFinito = true; await fermaGiorno(); return false; }   // limite Brevo o Brevo non raggiungibile
        falliti++; await segnaFallita(m, r); continue;
      }
      if (inviati + falliti > 0) await dormi(PAUSA_MS);
      let res = await post('/emails', corpo(m));
      if (res.status === 429) {
        const testo = (await res.text()).slice(0, 300);
        if (await quotaFinita(testo)) return false;
        await dormi(1500);   // troppo veloci: un attimo e si riprova una volta; se ancora no, si riprende al giro dopo
        res = await post('/emails', corpo(m));
        if (res.status === 429) { await rimanda(db, new Date(Date.now() + 10 * 60_000).toISOString(), 'Resend: troppe richieste, si riprova tra 10 minuti'); return false; }
      }
      if (res.ok) { contaHeader(res, 1); inviati++; await segnaInviata(m, (await res.json().catch(() => ({})))?.id); }
      else { falliti++; await segnaFallita(m, res); }
    }
    return true;
  }

  if (blocco.dentro) {
    // BLOCCO UNICO: gruppi da 100 con /emails/batch, senza pause lunghe tra un gruppo e l'altro
    for (let k = 0; k < coda.length; k += 100) {
      const gruppo = coda.slice(k, k + 100);
      if (k) await dormi(300);
      let res = await post('/emails/batch', gruppo.map(corpo));
      if (res.status === 429) {
        const testo = (await res.text()).slice(0, 300);
        if (await quotaFinita(testo)) break;
        await dormi(1500);
        res = await post('/emails/batch', gruppo.map(corpo));
      }
      if (res.ok) {
        const d = await res.json().catch(() => ({}));
        const ids = Array.isArray(d?.data) ? d.data : [];
        contaHeader(res, gruppo.length);
        inviati += gruppo.length;
        await Promise.all(gruppo.map((m, x) => segnaInviata(m, ids[x]?.id)));
      } else if (res.status === 429) {
        await rimanda(db, new Date(Date.now() + 5 * 60_000).toISOString(), 'Resend: troppe richieste, si riprova tra 5 minuti'); break;
      } else {
        // il gruppo è stato respinto (es. un indirizzo non valido): si mandano una alla volta, così passano le buone
        if (!(await unaAllaVolta(gruppo, false))) break;
      }
    }
  } else {
    await unaAllaVolta(coda, true);
    // arrivati alla soglia (e finito Brevo): le altre già in orario aspettano il blocco delle 23:55
    if (oggi >= soglia.giorno && brevoFinito) await fermaGiorno(); else if (mese >= soglia.mese) await fermaMese();
  }
  return { inviati, falliti, oggi, mese, soglia_giorno: soglia.giorno, fonte: uso.fonte, blocco: blocco.dentro, brevo: conBrevo ? brevoOggi : undefined };
}

// Controllo delle consegne: per le email spedite da almeno 2 minuti (e da non più di 2 giorni) si chiede a Resend
// com'è andata (GET /emails/{id} → last_event). Serve una chiave «Full access» (RESEND_API_KEY oppure, a parte,
// RESEND_CONTROLLO_KEY): con una chiave «Sending access» Resend risponde no e le email si segnano «non_controllabile».
const IN_ATTESA = ['sent', 'queued', 'scheduled', 'delivery_delayed'];
async function controllaConsegne(db) {
  const ora = Date.now();
  const { data: righe, error } = await db.from('messaggi_coda').select('id, resend_id, consegna')
    .eq('stato', 'inviato').eq('canale', 'email').not('resend_id', 'is', null)
    .or(`consegna.is.null,consegna.in.(${IN_ATTESA.join(',')})`)
    .gte('inviato_at', new Date(ora - 2 * 86400000).toISOString()).lte('inviato_at', new Date(ora - 2 * 60000).toISOString())
    .order('inviato_at').limit(25);
  if (error || !righe?.length) return { controllate: 0 };
  let controllate = 0, problemi = 0;
  for (const r of righe) {
    if (controllate) await dormi(150);   // Resend: al massimo 10 richieste al secondo per tutto l'account
    if (r.resend_id.startsWith('brevo:')) {   // spedita con Brevo: si chiedono a Brevo gli eventi di quel messaggio
      if (!process.env.BREVO_API_KEY) continue;
      const rb = await fetch(`${API_BREVO}/v3/smtp/statistics/events?limit=20&messageId=${encodeURIComponent(r.resend_id.slice(6))}`, { headers: { 'api-key': process.env.BREVO_API_KEY, accept: 'application/json' }, cache: 'no-store' }).catch(() => null);
      if (!rb || !rb.ok) { controllate++; continue; }
      const evs = ((await rb.json().catch(() => ({})))?.events || []).map((e) => e.event);
      const ev = evs.some((e) => ['hardBounces', 'softBounces'].includes(e)) ? 'bounced' : evs.includes('blocked') ? 'suppressed'
        : evs.some((e) => ['invalid', 'error'].includes(e)) ? 'failed' : evs.some((e) => ['delivered', 'opened', 'clicks', 'uniqueOpened'].includes(e)) ? 'delivered'
        : evs.includes('deferred') ? 'delivery_delayed' : null;
      if (ev && ev !== r.consegna) { await db.from('messaggi_coda').update({ consegna: ev, consegna_at: new Date().toISOString() }).eq('id', r.id); if (['bounced', 'failed', 'suppressed'].includes(ev)) problemi++; }
      controllate++; continue;
    }
    const res = await fetch(`${API_RESEND}/emails/${encodeURIComponent(r.resend_id)}`, { headers: { Authorization: `Bearer ${chiaveControllo()}` }, cache: 'no-store' }).catch(() => null);
    if (!res) break;
    if (res.status === 401 || res.status === 403) {
      // chiave senza permesso di lettura: inutile riprovare ogni 5 minuti
      await db.from('messaggi_coda').update({ consegna: 'non_controllabile', consegna_at: new Date().toISOString() }).in('id', righe.filter((x) => !x.resend_id.startsWith('brevo:')).map((x) => x.id));
      return { controllate, non_controllabili: righe.length };
    }
    if (res.status === 429) break;
    if (!res.ok) continue;
    const d = await res.json().catch(() => ({}));
    const ev = d?.last_event || null;
    if (ev && ev !== r.consegna) {
      await db.from('messaggi_coda').update({ consegna: ev, consegna_at: new Date().toISOString() }).eq('id', r.id);
      if (['bounced', 'failed', 'suppressed', 'canceled'].includes(ev)) problemi++;
    }
    controllate++;
  }
  return { controllate, problemi };
}

// Notifiche sul telefono: stesso meccanismo della coda, altro canale.
// Servono le chiavi VAPID (si generano una volta con: npx web-push generate-vapid-keys).
async function inviaPush(db) {
  if (!process.env.VAPID_PRIVATE_KEY || !process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY) {
    return { saltato: 'chiavi VAPID mancanti' };
  }
  webpush.setVapidDetails(
    process.env.VAPID_SOGGETTO || 'mailto:info@ritmometropolitano.com',
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY,
  );

  const { data: coda } = await db
    .from('messaggi_coda')
    .select('id, destinatario, corpo, tentativi')
    .eq('stato', 'in_coda')
    .eq('canale', 'push')
    .lte('programmato_per', new Date().toISOString())
    .order('programmato_per')
    .limit(60);

  let inviate = 0, spente = 0;
  for (const m of coda || []) {
    // il recapito del telefono sta in push_iscrizioni, cercato per endpoint
    const { data: iscr } = await db.from('push_iscrizioni')
      .select('endpoint, p256dh, auth').eq('endpoint', m.destinatario).eq('attiva', true).maybeSingle();

    if (!iscr) {
      await db.from('messaggi_coda').update({ stato: 'errore', errore: 'telefono non più registrato' }).eq('id', m.id);
      continue;
    }

    try {
      await webpush.sendNotification(
        { endpoint: iscr.endpoint, keys: { p256dh: iscr.p256dh, auth: iscr.auth } },
        m.corpo,
      );
      inviate++;
      await db.from('messaggi_coda').update({ stato: 'inviato', inviato_at: new Date().toISOString(), errore: null }).eq('id', m.id);
      await db.rpc('push_riuscita', { p_endpoint: iscr.endpoint });
    } catch (e) {
      const scaduto = e?.statusCode === 404 || e?.statusCode === 410;
      if (scaduto) { spente++; await db.rpc('cancella_push', { p_endpoint: iscr.endpoint }); }
      else await db.rpc('push_fallita', { p_endpoint: iscr.endpoint });

      const tentativi = m.tentativi + 1;
      await db.from('messaggi_coda').update({
        tentativi,
        errore: String(e?.message || e).slice(0, 300),
        stato: scaduto || tentativi >= 3 ? 'errore' : 'in_coda',
        programmato_per: new Date(Date.now() + 15 * 60_000).toISOString(),
      }).eq('id', m.id);
    }
  }
  return { inviate, spente };
}

export const POST = invia;
export const GET = invia;
