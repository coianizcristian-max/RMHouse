-- 194 — Email: controllo che Resend le abbia DAVVERO consegnate
--   messaggi_coda.resend_id / consegna / consegna_at: l'invio salva il codice di Resend; poi ogni 5 minuti il sito chiede
--   a Resend com'è andata (delivered, bounced, failed, suppressed, delivery_delayed…) e lo scrive qui.
--   (Serve una chiave Resend «Full access»: vedi le istruzioni dell'aggiornamento.)
--   email_problemi: per Impostazioni → Integrazioni, riepilogo degli ultimi giorni e l'elenco di quelle con problemi.
--   biglietteria_email_ferme: mostra anche le email «non consegnate» (rimbalzate, fallite, bloccate).
--   Il cron d'invio parte anche quando ci sono email da controllare (non solo da spedire).
-- Va dopo la 193. Si può rilanciare.

alter table messaggi_coda add column if not exists resend_id text;
alter table messaggi_coda add column if not exists consegna text;
alter table messaggi_coda add column if not exists consegna_at timestamptz;
create index if not exists ix_messaggi_da_controllare on messaggi_coda (inviato_at)
  where stato = 'inviato' and resend_id is not null and consegna is null or consegna in ('sent', 'queued', 'scheduled', 'delivery_delayed');

-- il cron: chiama il sito se c'è qualcosa da spedire OPPURE da controllare (al massimo per 2 giorni dopo l'invio)
do $$
declare j record; v_cmd text;
begin
  if to_regclass('cron.job') is null then return; end if;
  select jobid, command into j from cron.job where jobname = 'rmhouse-invio-messaggi';
  if j.jobid is null then return; end if;
  v_cmd := regexp_replace(trim(j.command), '\s*where\s+exists\s*\(\s*select\s+1\s+from\s+public\.messaggi_coda.*$', '', 'is');
  v_cmd := regexp_replace(v_cmd, ';\s*$', '');
  v_cmd := v_cmd || E'\n  where exists (select 1 from public.messaggi_coda m where m.stato = ''in_coda'' and m.programmato_per <= now() and m.canale::text in (''email'', ''push''))'
                 || E'\n     or exists (select 1 from public.messaggi_coda m where m.stato = ''inviato'' and m.resend_id is not null'
                 || E' and (m.consegna is null or m.consegna in (''sent'', ''queued'', ''scheduled'', ''delivery_delayed''))'
                 || E' and m.inviato_at between now() - interval ''2 days'' and now() - interval ''2 minutes'');';
  perform cron.alter_job(j.jobid, command := v_cmd);
end $$;

create or replace function email_problemi(p_giorni int default 7)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_pal uuid; v_dal timestamptz := now() - make_interval(days => greatest(1, least(p_giorni, 60)));
begin
  select palestra_id into v_pal from staff where user_id = auth.uid() and attivo and ruolo::text <> 'insegnante' limit 1;
  if v_pal is null or not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  return jsonb_build_object(
    'inviate', (select count(*) from messaggi_coda where palestra_id = v_pal and canale = 'email' and stato = 'inviato' and inviato_at >= v_dal),
    'consegnate', (select count(*) from messaggi_coda where palestra_id = v_pal and canale = 'email' and stato = 'inviato' and inviato_at >= v_dal
                     and consegna in ('delivered', 'opened', 'clicked', 'complained')),
    'da_confermare', (select count(*) from messaggi_coda where palestra_id = v_pal and canale = 'email' and stato = 'inviato' and inviato_at >= v_dal
                     and resend_id is not null and (consegna is null or consegna in ('sent', 'queued', 'scheduled', 'delivery_delayed'))),
    'non_controllabili', (select count(*) from messaggi_coda where palestra_id = v_pal and canale = 'email' and stato = 'inviato' and inviato_at >= v_dal
                     and (resend_id is null or consegna = 'non_controllabile')),
    'in_coda', (select count(*) from messaggi_coda where palestra_id = v_pal and canale = 'email' and stato = 'in_coda'),
    'problemi', coalesce((select jsonb_agg(x order by x.quando desc) from (
        select m.id, m.evento, split_part(m.chiave, ':', 1) as tipo, m.destinatario, m.oggetto, m.errore, m.tentativi, m.programmato_per,
               case when m.stato = 'errore' then 'non_riuscita'
                    when m.stato = 'in_coda' then 'in_coda'
                    else 'non_consegnata' end as stato,
               m.consegna, coalesce(m.consegna_at, m.inviato_at, m.created_at) as quando
          from messaggi_coda m
         where m.palestra_id = v_pal and m.canale = 'email'
           and ((m.stato = 'errore' and m.created_at >= v_dal)
             or (m.stato = 'inviato' and m.inviato_at >= v_dal and m.consegna in ('bounced', 'failed', 'suppressed', 'canceled'))
             or (m.stato = 'in_coda' and m.errore is not null))
           -- se dopo è stata rimandata (es. email corretta → «Rimanda email») quella vecchia non conta più
           and not exists (select 1 from messaggi_coda n where n.palestra_id = m.palestra_id and n.id <> m.id and n.created_at > m.created_at
                             and split_part(n.chiave, ':', 1) = split_part(m.chiave, ':', 1) and split_part(n.chiave, ':', 2) = split_part(m.chiave, ':', 2))
         limit 200) x), '[]'::jsonb));
end $$;
revoke all on function email_problemi(int) from public, anon;
grant execute on function email_problemi(int) to authenticated;

drop function if exists biglietteria_email_ferme(uuid);
create or replace function biglietteria_email_ferme(p_biglietteria uuid)
returns table (id uuid, tipo text, prenotazione_id uuid, codice text, destinatario text, oggetto text, stato text,
               errore text, tentativi int, programmato_per timestamptz, creata_il timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare v_pal uuid;
begin
  select b.palestra_id into v_pal from biglietterie b where b.id = p_biglietteria;
  if v_pal is null then raise exception 'biglietteria_non_trovata'; end if;
  if not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  return query
    select m.id, split_part(m.chiave, ':', 1), p.id, p.codice, m.destinatario, m.oggetto,
           case when m.stato = 'inviato' then 'non_consegnata' else m.stato::text end,
           case when m.stato = 'inviato' then 'consegna: ' || m.consegna else m.errore end,
           m.tentativi, m.programmato_per, m.created_at
      from messaggi_coda m
      join biglietteria_prenotazioni p on p.id::text = split_part(m.chiave, ':', 2)
      join biglietteria_spettacoli s on s.id = p.spettacolo_id and s.biglietteria_id = p_biglietteria
     where m.palestra_id = v_pal and m.canale = 'email'
       and (m.stato in ('in_coda', 'errore') or (m.stato = 'inviato' and m.consegna in ('bounced', 'failed', 'suppressed', 'canceled')))
       and split_part(m.chiave, ':', 1) in ('biglietti', 'promemoria', 'gratis')
       -- se dopo è stata rimandata (es. email corretta → «Rimanda email») quella vecchia non conta più
       and not exists (select 1 from messaggi_coda n where n.palestra_id = m.palestra_id and n.id <> m.id and n.created_at > m.created_at
                     and split_part(n.chiave, ':', 1) = split_part(m.chiave, ':', 1) and split_part(n.chiave, ':', 2) = split_part(m.chiave, ':', 2))
     order by m.created_at;
end $$;
revoke all on function biglietteria_email_ferme(uuid) from public, anon;
grant execute on function biglietteria_email_ferme(uuid) to authenticated;

-- «Rispedisci»: solo quelle non partite (le non consegnate vanno corrette: email sbagliata → Modifica → Rimanda email)
create or replace function biglietteria_email_riprova(p_biglietteria uuid, p_id uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_pal uuid; n int;
begin
  select palestra_id into v_pal from biglietterie where id = p_biglietteria;
  if v_pal is null then raise exception 'biglietteria_non_trovata'; end if;
  if not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  update messaggi_coda m set stato = 'in_coda', tentativi = 0, programmato_per = now(), errore = null
   where m.id in (select f.id from biglietteria_email_ferme(p_biglietteria) f where f.stato <> 'non_consegnata')
     and (p_id is null or m.id = p_id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function biglietteria_email_riprova(uuid, uuid) from public, anon;
grant execute on function biglietteria_email_riprova(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
