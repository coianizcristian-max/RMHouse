-- 188 — Biglietteria: mittente proprio per le email della biglietteria (biglietti, promemoria, conferme gratuite).
--   Vuoto = si usa il «Mittente delle email» di Gestione → Sede, come prima.
-- Va dopo la 187. Si può rilanciare.

alter table biglietterie add column if not exists email_mittente text;

notify pgrst, 'reload schema';
