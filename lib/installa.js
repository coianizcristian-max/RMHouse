'use client';
// «Installa l'app»: il telefono offre l'installazione una volta sola, appena la pagina è pronta
// (evento beforeinstallprompt di Android/Chrome). Lo teniamo da parte qui, appena il codice si carica,
// così il pulsante nel menù lo può usare anche se il menù si apre minuti dopo.
let evento = null;
const ascolta = new Set();
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); evento = e; ascolta.forEach((f) => f()); });
  window.addEventListener('appinstalled', () => { evento = null; ascolta.forEach((f) => f()); });
}

export const promptPronto = () => !!evento;
export const seguiPrompt = (f) => { ascolta.add(f); return () => ascolta.delete(f); };

// true = installazione partita col pulsante del telefono; false = serve la guida a passi
export async function lanciaPrompt() {
  if (!evento) return false;
  const e = evento;
  evento = null;
  try { await e.prompt(); await e.userChoice; } catch { /* niente */ }
  ascolta.forEach((f) => f());
  return true;
}

export const giaInstallata = () => typeof window !== 'undefined'
  && !!(window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone);

// che telefono / browser è: decide quali passi mostrare
export function dispositivo() {
  if (typeof navigator === 'undefined') return 'altro';
  const ua = navigator.userAgent || '';
  const ipad = /ipad/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1);
  const ios = /iphone|ipod/i.test(ua) || ipad;
  if (ios) {
    if (/FBAN|FBAV|Instagram|Line\/|WhatsApp|GSA\//i.test(ua)) return 'ios-altra-app';
    if (/CriOS/i.test(ua)) return 'ios-chrome';
    if (/FxiOS|EdgiOS|OPiOS/i.test(ua)) return 'ios-altra-app';
    return ipad ? 'ipad' : 'iphone';
  }
  if (/android/i.test(ua)) return /SamsungBrowser/i.test(ua) ? 'android-samsung' : 'android';
  return 'computer';
}
