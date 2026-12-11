-- 203 — Correggere l'email sbagliata di una prenotazione e rispedire subito (dal riquadro «email non consegnate»).
-- L'email nuova va su tutte le prenotazioni dello stesso ordine; si rimanda biglietti (se confermata) o promemoria
-- (se da pagare). Le vecchie email rimbalzate diventano «sostituite» e non contano più. Si può rilanciare.

create or replace function biglietteria_correggi_email(p_prenotazione uuid, p_email text)
returns text language plpgsql security definer set search_path = public as $$
declare r biglietteria_prenotazioni; v_capo uuid; v_email text := lower(btrim(coalesce(p_email, ''))); c biglietteria_prenotazioni;
begin
  select * into r from biglietteria_prenotazioni where id = p_prenotazione;
  if not found then raise exception 'prenotazione_non_trovata'; end if;
  if not is_gestione(r.palestra_id) then raise exception 'non_autorizzato'; end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'email_non_valida'; end if;
  v_capo := coalesce(r.gruppo_id, r.id);
  update biglietteria_prenotazioni set email = left(v_email, 200)
   where palestra_id = r.palestra_id and (id = v_capo or gruppo_id = v_capo);
  -- le email vecchie di questo ordine: chiave cambiata (così si possono rimandare) e quelle andate male «sostituite»
  update messaggi_coda set chiave = chiave || ':' || extract(epoch from clock_timestamp())::bigint,
         consegna = case when stato = 'inviato' and consegna in ('bounced', 'failed', 'suppressed', 'canceled') then 'sostituita' else consegna end,
         stato = case when stato in ('in_coda', 'errore') then 'annullato'::stato_messaggio else stato end
   where palestra_id = r.palestra_id and canale = 'email'
     and split_part(chiave, ':', 1) in ('biglietti', 'promemoria', 'gratis') and split_part(chiave, ':', 2) = v_capo::text
     and (stato in ('in_coda', 'errore') or consegna in ('bounced', 'failed', 'suppressed', 'canceled') or chiave in ('biglietti:' || v_capo, 'promemoria:' || v_capo, 'gratis:' || v_capo));
  select * into c from biglietteria_prenotazioni where id = v_capo;
  if c.stato in ('pagata', 'gratis') then perform biglietteria_emetti(v_capo); return 'biglietti'; end if;
  if c.stato = 'da_pagare' then perform biglietteria_promemoria(v_capo); return 'promemoria'; end if;
  return 'nessuna';
end $$;
revoke all on function biglietteria_correggi_email(uuid, text) from public, anon;
grant execute on function biglietteria_correggi_email(uuid, text) to authenticated;

create or replace function biglietteria_email_stato(p_biglietteria uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_pal uuid; r jsonb;
begin
  select b.palestra_id into v_pal from biglietterie b where b.id = p_biglietteria;
  if v_pal is null then raise exception 'biglietteria_non_trovata'; end if;
  if not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  with ultime as (
    select distinct on (split_part(m.chiave, ':', 1), split_part(m.chiave, ':', 2)) m.stato::text as stato, m.consegna
      from messaggi_coda m
      join biglietteria_prenotazioni p on p.id::text = split_part(m.chiave, ':', 2)
      join biglietteria_spettacoli s on s.id = p.spettacolo_id and s.biglietteria_id = p_biglietteria
     where m.palestra_id = v_pal and m.canale = 'email'
       and split_part(m.chiave, ':', 1) in ('biglietti', 'promemoria', 'gratis')
       and coalesce(m.consegna, '') <> 'sostituita'
     order by split_part(m.chiave, ':', 1), split_part(m.chiave, ':', 2), m.created_at desc
  )
  select jsonb_build_object(
    'totale', count(*),
    'consegnate', count(*) filter (where stato = 'inviato' and consegna in ('delivered', 'opened', 'clicked')),
    'non_consegnate', count(*) filter (where stato = 'inviato' and consegna in ('bounced', 'failed', 'suppressed', 'canceled')),
    'spedite', count(*) filter (where stato = 'inviato' and coalesce(consegna, '') not in ('delivered', 'opened', 'clicked', 'bounced', 'failed', 'suppressed', 'canceled')),
    'in_coda', count(*) filter (where stato = 'in_coda'),
    'errori', count(*) filter (where stato = 'errore'),
    'altre', count(*) filter (where stato not in ('inviato', 'in_coda', 'errore'))
  ) into r from ultime;
  return r;
end $$;
revoke all on function biglietteria_email_stato(uuid) from public, anon;
grant execute on function biglietteria_email_stato(uuid) to authenticated;
