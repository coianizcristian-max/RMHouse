import { staffCorrente } from '@/lib/staff';
import ElencoFunzioni from './ElencoFunzioni';
import { AREE } from '@/lib/menu';

export const dynamic = 'force-dynamic';

// Indice di tutto quello che il gestionale sa fare, con il link diretto.
// Serve quando una funzione esiste ma non si ricorda dove sta di casa.
const SEZIONI = [
  {
    area: 'Ogni giorno',
    voci: [
      ['Riepilogo di oggi', '/gestione', 'Lezioni, persone attese, prove in arrivo e l\'elenco "Da fare"; in alto la ricerca veloce di un cliente: bastano le prime lettere di cognome e nome attaccate ("mr", "ccri", "coiac").'],
      ['Sportello', '/gestione/sportello', 'Il cliente al banco in una schermata: cerca o crea (con avviso doppioni e controllo del codice fiscale), quota, certificato e tessera, la storia dei suoi abbonamenti, abbonamento, incasso, posto a lezione, ricevuta per email, gruppo WhatsApp e tessera ASI.'],
      ['Pagare solo le lezioni che restano', '/gestione/sportello', 'Allo Sportello, "a lezioni (calcola)": dal giorno in cui comincia conta le lezioni (saltando chiusure e festività) e propone l\'importo, che si può cambiare.', 'sportello-lezioni'],
      ['Pagamento con Satispay al banco', '/gestione/sportello', 'Allo Sportello il cliente riceve la richiesta sull\'app Satispay: quando accetta, abbonamento, incasso e ricevuta si registrano da soli.', 'sportello-satispay'],
      ['Agenda del giorno', '/gestione/oggi', 'Le lezioni una sotto l\'altra, con l\'appello a portata di dito.'],
      ['Appello', '/gestione/appello', 'Si apre da una lezione: presenze, aggiungi o togli qualcuno, scrivi ai prenotati, scarica la lista. Nei giorni dei workshop c\'è anche il loro appello.'],
      ['Richieste dall\'app', '/gestione/richieste', 'Quello che i clienti chiedono dall\'app (lezioni private, cambi, informazioni): si conferma o si risponde.'],
      ['Prenotazioni', '/gestione/prenotazioni', 'Ingressi, recuperi e prove in arrivo fatti dai clienti dall\'app o dalla segreteria: si vedono, si disdicono o si spostano.'],
      ['Lead e prove', '/gestione/lead', 'Chi ha chiesto informazioni o prenotato una prova, diviso per stato, con WhatsApp diretto.'],
      ['Liste d\'attesa', '/gestione/attese', 'Chi aspetta un posto, con l\'inserimento manuale dal banco: quando qualcuno disdice, l\'avviso parte da solo.'],
    ],
  },
  {
    area: 'Calendari',
    voci: [
      ['Palinsesto', '/gestione/calendario', 'La settimana a schede come nella vecchia app: tutti i 7 giorni in una videata, prenotati e posti liberi (passa col mouse sui cerchietti), "+" per aggiungere qualcuno, filtro per corso, Legenda, un giorno alla volta sul telefono.'],
      ['Più lezioni insieme', '/gestione/calendario', 'Nel palinsesto, il cerchietto in fondo a ogni scheda: selezioni più lezioni e cambi insieme insegnante, sala, posti, prenotazioni, nota, oppure le annulli.', 'piu-lezioni'],
      ['Agenda settimanale', '/gestione/agenda', 'La stessa settimana come griglia oraria, per ragionare a fasce.'],
      ['Giornata per sale', '/gestione/giornata', 'Un giorno, una colonna per sala: lezioni e affitti, con la linea dell\'ora attuale. Le colonne si allargano a tutto lo schermo.'],
      ['Giornata per insegnanti', '/gestione/giornata/staff', 'Un giorno, una colonna per insegnante, con lezioni e ore di ciascuno. Le colonne si allargano a tutto lo schermo.'],
      ['Azioni rapide sulla lezione', '/gestione/calendario', 'Toccando una lezione: prenotati, posti liberi e coda; per ogni persona presente, "non viene" (con recupero), WhatsApp, togli; messaggio a tutti, lista da scaricare, cancellati da rimettere; colore, posti, blocco prenotazioni, annullamento, anche "da oggi in avanti".', 'azioni-lezione'],
      ['Affitto sale e feste', '/gestione/spazi', 'Richieste da confermare, agenda delle sale, incassi, blocco manuale di una sala.'],
      ['Listino degli affitti', '/gestione/spazi/listino', 'Tariffe orarie per sala e pacchetti festa: è quello che fa il preventivo automatico sul sito.'],
      ['Eventi', '/gestione/eventi', 'Open day, saggi, stage e campus con locandina, posti, iscrizioni e fino a tre in evidenza.'],
      ['Biglietteria saggio', '/gestione/biglietteria', 'Prenotazioni del pubblico per saggi e feste: eventi con posti e prezzi (anche biglietti in più a tariffa, opzioni extra, pagamento online, all\'ingresso o durante l\'evento), elenco allievi da Excel con i posti di ognuno, chi ha prenotato e chi manca (stampa e CSV), email con i biglietti QR e controllo delle email partite. Online chiude da sola alle 00:01 del giorno dell\'evento.'],
      ['Ingresso saggio (QR)', '/gestione/biglietteria/ingresso', 'Dal telefono si inquadrano i QR dei biglietti: ognuno si segna una volta sola, con il registro delle presenze per evento e gli incassi all\'ingresso.'],
      ['Workshop', '/gestione/workshop', 'Eventi a spot con insegnanti esterni: i giorni (momenti) con i posti, le opzioni (anche "solo un giorno") con i prezzi a scaglioni per allievi ed esterni, descrizione con grassetto ed elenchi e anteprima sul telefono, iscrizioni dall\'app, dal link pubblico e dallo Sportello, appello per giorno (anche dal calendario), incassi e compenso dell\'insegnante.'],
    ],
  },
  {
    area: 'Struttura',
    voci: [
      ['Modifica veloce dei corsi', '/gestione/corsi/veloce', 'Tutti i corsi in una tabella: posti, prova, prezzo della prova, prenotazioni e stato. Si salva da sola; per cambiarne tanti insieme si spuntano e si usa la barra in basso.'],
      ['Orari dei corsi', '/gestione/corsi/orari', 'Tutti i corsi in una tabella con i giorni della settimana (ora, sala, insegnante, date); corsi senza giorni in rosso, pallino arancione = non si sceglie dall\'app. Tocchi un orario e lo cambi (giorno, ora, durata, sala, insegnante, date, app) o lo sospendi; "+" aggiunge un giorno.'],
      ['Abbonamenti e recuperi', '/gestione/abbonamenti', 'Tipi di abbonamento, gruppi di listino, regole dei recuperi (quanti al mese, fino a quando), preavvisi, corsi coperti da ogni abbonamento.'],
      ['Controllo dei corsi coperti', '/gestione/abbonamenti?sezione=coperti', 'Corsi coperti in tre viste: modifica per abbonamento, ogni abbonamento con i suoi corsi, ogni corso con i suoi abbonamenti (anche da lì si aggiungono o tolgono). Per i controlli incrociati.', 'corsi-coperti'],
      ['Corsi', '/gestione/corsi', 'Anagrafica del corso, foto, colore, capienza, orari settimanali, insegnanti, iscritti e lista d\'attesa.'],
      ['Gruppo WhatsApp del corso', '/gestione/corsi', 'Nella scheda del corso: "Per il gruppo WhatsApp" copia i numeri di chi ha dato il consenso, da incollare nel gruppo.', 'gruppo-whatsapp'],
      ['Pagina pubblica del corso', '/gestione/corsi', 'Dentro ogni corso, accanto a "modifica": il link con foto e orari da usare nelle campagne.', 'pagina-pubblica-corso'],
      ['Staff', '/gestione/staff', 'Insegnanti e segreteria: foto (si clicca per aprire la scheda), specialità, colore, compenso orario, archivio.'],
      ['Regole di compenso e rimborso auto', '/gestione/staff', 'Nella scheda di ogni insegnante: a ora, a lezione, a fasce, a persona, private, forfait, fisso mensile e rimborso auto per giornata (anche solo per una sede, un corso o le private).', 'regole-compenso'],
      ['Sale', '/gestione/sale', 'Foto, capienza, attrezzatura e costo orario (serve per i margini).'],
      ['Categorie, discipline, livelli, fasce d\'età, chiusure', '/gestione/palinsesto', 'Gli elementi con cui sono costruiti i corsi e i giorni di chiusura (le lezioni di quei giorni non si fanno: niente recuperi, scadenze uguali, nel palinsesto il giorno risulta chiuso). Elenchi in ordine di nome con la ricerca; si può vedere anche l\'ordine che vede il cliente.', 'categorie-ordine'],
      ['Festività della stagione', '/gestione/palinsesto', 'In Chiusure, "Proponi le festività": le feste nazionali, Pasqua e le vacanze di Natale e Pasqua della stagione. Togli, correggi o aggiungi (es. santo patrono) e salvi.', 'festivita'],
      ['Bacheca', '/gestione/bacheca', 'Avvisi e novità con immagine e periodo di validità, da mandare per email agli iscritti.'],
      ['Sede e contatti', '/gestione/sede', 'Dati della scuola, mittente delle email, indirizzo del sito, sedi con logo e indirizzo.'],
    ],
  },
  {
    area: 'Persone',
    voci: [
      ['Nuovo cliente', '/gestione/persone/nuova', 'Chi paga e chi frequenta al banco, con avviso se la persona c\'è già (anche nome e cognome invertiti) e controllo del codice fiscale: poi dalla scheda si crea l\'iscrizione al corso.'],
      ['Anagrafiche', '/gestione/persone', 'Ricerca mentre scrivi (pezzi di nome e cognome in qualunque ordine, o le prime lettere di cognome e nome attaccate come "ccri"), filtri per stato e per consensi (WhatsApp, foto), etichette, selezione multipla ed export CSV.'],
      ['Recuperi', '/gestione/persone', 'Nella scheda della persona: crediti maturati, scadenza e prenotazione del recupero.', 'recuperi'],
      ['Prossime lezioni della persona', '/gestione/persone', 'Nella scheda: le lezioni dei prossimi 30 giorni (fisse, prenotate, recuperi, prove) con disdici e "Aggiungi a una lezione".', 'prossime-lezioni'],
      ['Iscrizioni e abbonamenti', '/gestione/persone', 'Nella scheda: nuova iscrizione, cambia giorni, sospendi, annulla. Annuale fino a fine stagione con i mesi da scalare; chi parte a metà mese paga solo le lezioni che restano.', 'iscrizioni'],
      ['Incassi della persona', '/gestione/persone', 'Nella scheda: incassa (anche con una data passata), correggi data e metodo, annulla un incasso sbagliato o doppio (con la sua ricevuta).', 'incassi-persona'],
      ['Scadenze', '/gestione/scadenze', 'Abbonamenti, ingressi, certificati e quote da gestire: si segnano come gestiti, si scrive o si esporta.'],
      ['Rinnovi in blocco', '/gestione/rinnovi', 'Gli abbonamenti che scadono: si spuntano e si rinnovano tutti insieme.'],
      ['Certificati medici', '/gestione/certificati', 'Documenti caricati dai clienti da approvare, con scadenza e blocco automatico.'],
      ['Iscritti per corso', '/gestione/iscritti', 'Tutti i corsi giorno per giorno con gli iscritti: telefono, giorni, abbonamento e scadenza, certificato (si corregge lì), tessera, se ha pagato, altri corsi, note, prove e liste d\'attesa. Filtri per area e problemi, scarica in Excel. Al posto del file tenuto a mano.'],
      ['Importa da APP Palestre', '/gestione/importa', 'I sei file di APP Palestre (clienti, abbonamenti, prenotazioni, pagamenti, vendite, prodotti), con scritto dove si scaricano: persone, iscrizioni con corso e orari, incassi e ricevute con i loro numeri, venduto non pagato, quote annuali, listino a confronto. Si può rifare: niente viene doppiato.', 'import-app-palestre'],
      ['Importa da un altro file', '/gestione/importa?vista=altro', 'Porta dentro l\'elenco che hai oggi: abbini le colonne, vedi l\'anteprima, e crea persone e iscrizioni.'],
      ['Esporta i dati', '/gestione/importa?vista=esporta', 'Scarica clienti, abbonamenti, prenotazioni e pagamenti in CSV, con le stesse colonne di APP Palestre: per Excel, per un altro gestionale o per il commercialista.'],
      ['Da sistemare', '/gestione/da-sistemare', 'Dopo l\'import: tutto quello che non torna (doppioni, codici fiscali, abbonamenti senza corso o orari, pagamenti mancanti, venduto non pagato, ricevute, prezzi e IVA diversi dal listino), con cosa fare. Alcune si sistemano con un clic (Metti da incassare, Metti il prezzo di APP). Si segna come fatto.'],
    ],
  },
  {
    area: 'Conti e impostazioni',
    voci: [
      ['Regole e prenotazioni', '/gestione/impostazioni', 'Quota annuale, inizio e fine della stagione sportiva (le statistiche contano da lì), mese da cui parte l\'annuale, prove dal sito, soglie dello stato dei clienti, sconti da proporre per più corsi e famiglie.'],
      ['Funzioni attive', '/gestione/impostazioni/funzioni', 'Spegni lead, attese, affitti, eventi, bacheca, rate o promozioni se non li usi: spariscono dal menù.'],
      ['Area clienti', '/gestione/impostazioni/aspetto', 'Messaggio di benvenuto, avviso in evidenza e colore, con anteprima sul telefono.'],
      ['Email e notifiche', '/gestione/impostazioni/notifiche', 'Riepilogo del lunedì, email inviate e non partite, chi dello staff ha email e accesso.'],
      ['Le mie notifiche', '/gestione/notifiche', 'Avvisi sul telefono per lo staff: prove, affitti, certificati, pagamenti online, lezioni annullate o assegnate.'],
      ['Ingressi', '/gestione/ingresso', 'Inquadri il pass del cliente con la fotocamera: vedi se è in regola e la presenza si segna da sola.'],
      ['Moduli e firme', '/gestione/moduli', 'Regolamento, privacy e liberatorie firmate col dito dall\'area clienti o in reception, con chi manca.'],
      ['Tesseramento', '/gestione/tesseramento', 'Tessere dell\'ente per stagione: chi manca, dati mancanti, elenco da caricare sul portale, numeri.'],
      ['Contatti e prove', '/gestione/crm', 'I contatti a colonne per fase: nuovi, prova prenotata, prova fatta, iscritti, non convertiti. Si trascinano.'],
      ['Da ricontattare', '/gestione/crm/ricontattare', 'Chi non ha rinnovato, chi non viene più, ex clienti recenti, prove non iscritte, da richiamare oggi: con il messaggio WhatsApp pronto.'],
      ['Campagne', '/gestione/crm/campagne', 'Email a un pubblico scelto per stato, corso o etichetta, solo a chi accetta promozioni, con esito.'],
      ['Sondaggi', '/gestione/crm/sondaggi', 'Domande a stelle, voto 0-10, scelta o testo, link personale, risultati con media e NPS.'],
      ['Ruoli e accessi', '/gestione/impostazioni/ruoli', 'Profili su misura che nascondono parti del gestionale, e chi ha quale profilo.'],
      ['Registro delle azioni', '/gestione/impostazioni/registro', 'Chi ha incassato, emesso, annullato, iscritto, modificato o cancellato cosa, e quando.'],
      ['Velocità', '/gestione/impostazioni/velocita', 'Misura dal browser e dal server quanto ci mettono rete, server e database, con il giudizio e cosa fare.'],
      ['Pagamenti online', '/gestione/impostazioni/pagamenti', 'Stripe (carta: prove, abbonamenti dall\'area clienti, rate, link di pagamento, rinnovo automatico) e Satispay (si collega col codice di attivazione del negozio, commissioni più basse). Pronti, si accendono con le chiavi.'],
      ['Integrazioni', '/gestione/impostazioni/integrazioni', 'Cosa è collegato (email, cron, notifiche, dominio, dati fiscali, Stripe, Satispay) e cosa manca.'],
      ['Riepilogo dei conti', '/gestione/conti', 'Incassato oggi, nel mese e da inizio stagione; da incassare; incassi senza ricevuta; rate in arrivo.'],
      ['Rate', '/gestione/rate', 'Un importo diviso in più scadenze, incasso rata per rata con ricevuta subito.'],
      ['Note di credito', '/gestione/ricevute', 'Rimborsi totali o parziali legati alla ricevuta, con numerazione a parte.', 'note-credito'],
      ['Mandare la ricevuta al cliente', '/gestione/ricevute', 'Aprendo una ricevuta: logo, "Invia su WhatsApp", "Invia via email", copia il link, annulla. Il cliente la apre dal link e la trova nell\'app.', 'invia-ricevuta'],
      ['Rendiconto staff', '/gestione/rendiconto', 'Lezioni, ore, presenze e compenso stimato di ogni insegnante su un periodo libero.'],
      ['Per il commercialista', '/gestione/commercialista', 'Registro documenti, corrispettivi per giorno e aliquota, acquisti, incassi e compensi in un ZIP; aliquote IVA, numerazioni, attestati per la detrazione sportiva dei ragazzi.'],
      ['Export per le verifiche', '/gestione/verifiche', 'Una o due volte l\'anno: un pacchetto ZIP con clienti, abbonamenti, pagamenti, ricevute, presenze e modifiche da dare a Claude, con le istruzioni passo passo e il messaggio già pronto. Trova incassi mancanti, ricevute saltate, chi frequenta senza abbonamento, certificati scaduti, contanti non versati.'],
      ['Statistiche', '/gestione/statistiche', 'Panoramica, iscrizioni e rinnovi, frequenza, corsi, persone, prove e contatti, economia. Di base sulla stagione sportiva; si può scegliere la stagione scorsa, l\'anno solare o un periodo libero.'],
      ['Motivi di chi non si iscrive', '/gestione/statistiche/prove', 'Statistiche → Prove: le risposte del sondaggio mandato a chi ha provato senza poi iscriversi.'],
      ['Incassi', '/gestione/incassi', 'Quote, abbonamenti, prove e affitti incassati, totali per metodo e quello che resta da incassare.'],
      ['Ricevute', '/gestione/ricevute', 'Ricevute non fiscali con IVA a zero per quote e abbonamenti, numerate e stampabili.'],
      ['Fatture con IVA', '/gestione/ricevute', 'Per le attività commerciali (affitto sale, feste, eventi per esterni): IVA 22% scorporata, PDF di cortesia e file XML della fattura elettronica.', 'fatture-iva'],
      ['Fatture', '/gestione/fatture', 'Carichi gli XML dello SDI: le fatture dei fornitori diventano spese e si abbinano ai movimenti.'],
      ['Banca e cassa', '/gestione/banca', "Carichi l'estratto conto e il sistema lo incrocia con gli incassi registrati."],
      ['Compensi insegnanti', '/gestione/compensi', 'Ore svolte, rimborsi auto, compenso del mese, extra e pagamento: la segreteria calcola, solo l\'amministrazione approva e paga; diventa una spesa nei costi.'],
      ['I miei compensi', '/gestione/miei-compensi', 'Per l\'insegnante: il cedolino del mese con le lezioni contate, da confermare o segnalare.'],
      ['Attività dello staff', '/gestione/attivita', 'Chi dello staff ha fatto cosa: appelli, incassi, iscrizioni, nel periodo.'],
      ['Costi e fornitori', '/gestione/costi', 'Spese fisse e variabili, fornitori, compensi orari, costo orario delle sale.'],
      ['Esportazione contabile', '/gestione/incassi', 'In fondo agli incassi: il CSV del periodo da girare al commercialista.', 'esportazione'],
      ['Messaggi automatici', '/gestione/messaggi', 'I testi di ogni email automatica, con segnaposto, anteprima dal vivo, invio di prova e coda di partenza.'],
    ],
  },
];

const PUBBLICHE = [
  ['Prenotazione della prova', '/prova', 'Il percorso per chi arriva dal sito: età, categoria, livello, orario, dati e conferma.'],
  ['Affitto sala e feste', '/spazi', 'Disponibilità in tempo reale e preventivo automatico dal listino.'],
  ['Iscrizione dal telefono', '/area/iscriviti', 'Il cliente si registra (anche per i figli), sceglie corso, abbonamento e giorni, paga con carta o Satispay: iscrizione, posto a lezione e ricevuta per email arrivano da soli.'],
  ['Registrazione del cliente', '/area/accedi/registrati', 'Il primo accesso all\'area clienti: dati di chi paga e di chi frequenta.'],
  ['Caricamento del certificato', '/certificato', 'Ogni persona ha il suo link personale: lo trovi nella sua scheda.'],
  ['Sondaggio post-prova', '/feedback', 'Arriva per email a chi ha provato senza poi iscriversi.'],
];

export default async function Indice() {
  const { staff } = await staffCorrente();
  const gestione = staff.ruolo !== 'insegnante';
  // Le pagine nuove compaiono da sole: ogni voce del menù che qui non ha ancora una descrizione viene aggiunta
  // alla fine della sua area con il nome del menù (poi qui si scrive la spiegazione per bene).
  const presenti = new Set(SEZIONI.flatMap((x) => x.voci.map((v) => v[1].split('?')[0])));
  const NOMI = { oggi: 'Ogni giorno', calendari: 'Calendari', struttura: 'Struttura', persone: 'Persone' };
  const sezioni = SEZIONI.map((x) => ({ ...x, voci: [...x.voci] }));
  for (const a of AREE) {
    const nuove = a.voci.filter((v) => !presenti.has(v.href.split('?')[0]) && v.href !== '/gestione/indice'
      && (gestione || !v.soloGestione));
    if (!nuove.length) continue;
    const dove = sezioni.find((x) => x.area === (NOMI[a.k] || 'Conti e impostazioni')) || sezioni[sezioni.length - 1];
    nuove.forEach((v) => { dove.voci.push([v.testo, v.href, `Dal menù: ${a.titolo} → ${v.testo}.`]); presenti.add(v.href); });
  }
  return <ElencoFunzioni sezioni={sezioni} pubbliche={gestione ? PUBBLICHE : []} />;
}
