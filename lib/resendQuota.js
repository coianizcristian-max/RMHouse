// Quota di Resend contata su TUTTO l'account (tutte le app che usano la stessa chiave/team), non solo RMHouse.
// Resend (piano gratuito): 100 email al giorno e 3.000 al mese; il giorno è quello UTC e si azzera a mezzanotte UTC
// (l'1 di notte in Italia, le 2 con l'ora legale). Oltre il limite Resend RIFIUTA le email (non le mette in coda):
// per questo il gestionale si ferma prima, alla soglia (di serie 90), e riprende subito dopo l'azzeramento.
//
// Su Vercel si possono cambiare:
//   RESEND_LIMITE_GIORNO (100)  RESEND_LIMITE_MESE (3000)  RESEND_RISERVA (10 = ci si ferma a 90 su 100)

const API = process.env.RESEND_API_URL || 'https://api.resend.com';   // solo per le prove
export const LIMITE_GIORNO = Number(process.env.RESEND_LIMITE_GIORNO) || 100;
export const LIMITE_MESE = Number(process.env.RESEND_LIMITE_MESE) || 3000;
export const RISERVA = Math.max(0, Number(process.env.RESEND_RISERVA ?? 10));

// mezzanotte UTC di oggi / del primo del mese
export const inizioGiornoUTC = () => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
export const inizioMeseUTC = () => { const d = new Date(); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
// 5 minuti dopo l'azzeramento (di Resend se lo dice, altrimenti mezzanotte UTC di domani / del mese prossimo)
export const dopoAzzeramento = (resetsAt, mese = false) => {
  const base = resetsAt ? new Date(resetsAt).getTime() : (() => { const d = new Date(); return mese ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) : inizioGiornoUTC() + 86400000; })();
  return new Date(Math.max(base, Date.now()) + 5 * 60000).toISOString();
};

// Uso dell'account letto da Resend (GET /usage). Serve una chiave con «Full access» (RESEND_API_KEY, o a parte
// RESEND_CONTROLLO_KEY solo per leggere): con una chiave «Sending access»
// risponde no e si usa il conteggio del gestionale (+ l'intestazione x-resend-daily-quota delle risposte di invio).
export async function usoResend() {
  if (!process.env.RESEND_API_KEY) return null;
  try {
    const r = await fetch(`${API}/usage`, { headers: { Authorization: `Bearer ${process.env.RESEND_CONTROLLO_KEY || process.env.RESEND_API_KEY}` }, cache: 'no-store' });
    if (!r.ok) return null;
    const d = await r.json();
    const g = d?.emails?.daily || {}, m = d?.emails?.monthly || {};
    return {
      fonte: 'resend',
      giorno: { usate: Number(g.used) || 0, limite: g.limit == null ? null : Number(g.limit), azzera: g.resets_at || null },
      mese: { usate: Number(m.used) || 0, limite: m.limit == null ? null : Number(m.limit), azzera: m.resets_at || null },
    };
  } catch { return null; }
}

// soglie (limite meno la riserva); limite null = piano a pagamento senza tetto giornaliero
export function soglie(uso) {
  const lg = uso?.giorno?.limite === undefined ? LIMITE_GIORNO : uso.giorno.limite;
  const lm = uso?.mese?.limite === undefined ? LIMITE_MESE : uso.mese.limite;
  return { giorno: lg == null ? Infinity : Math.max(0, Math.min(lg, LIMITE_GIORNO) - RISERVA),
           mese: lm == null ? Infinity : Math.max(0, Math.min(lm, LIMITE_MESE) - RISERVA) };
}
