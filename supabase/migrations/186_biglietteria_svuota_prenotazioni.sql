-- 186 — Biglietteria: cancellare tutte le prenotazioni (dopo le prove di funzionamento)
-- • biglietteria_svuota_prenotazioni: toglie TUTTE le prenotazioni di una biglietteria (anche annullate), i loro
--   biglietti con il QR, le email ancora in coda e gli incassi creati confermandole. Restano eventi, impostazioni,
--   elenco allievi, locandine, email e biglietto. Solo chi ha i permessi di gestione.
-- • biglietteria_email_ferme: le email della biglietteria (biglietti, promemoria, conferme gratuite) non ancora partite:
--   in coda (es. limite giornaliero di Resend raggiunto) o in errore dopo 3 tentativi, con il motivo.
-- • biglietteria_email_riprova: rimette in coda subito quelle in errore (o una sola).
-- Va dopo la 170–185. Si può rilanciare.

create or replace function biglietteria_svuota_prenotazioni(p_biglietteria uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pal uuid; n_pren int; n_big int; n_pag int;
begin
  select palestra_id into v_pal from biglietterie where id = p_biglietteria;
  if v_pal is null then raise exception 'biglietteria_non_trovata'; end if;
  if not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  create temp table if not exists _svuota (id uuid, pagamento_id uuid) on commit drop;
  delete from _svuota where true;
  insert into _svuota
    select p.id, p.pagamento_id from biglietteria_prenotazioni p
      join biglietteria_spettacoli s on s.id = p.spettacolo_id
     where s.biglietteria_id = p_biglietteria;
  delete from biglietteria_biglietti where prenotazione_id in (select id from _svuota);
  get diagnostics n_big = row_count;
  delete from messaggi_coda where palestra_id = v_pal and stato = 'in_coda'
     and split_part(chiave, ':', 2) in (select id::text from _svuota);
  delete from biglietteria_prenotazioni where id in (select id from _svuota);
  get diagnostics n_pren = row_count;
  delete from pagamenti where id in (select pagamento_id from _svuota where pagamento_id is not null);
  get diagnostics n_pag = row_count;
  return jsonb_build_object('prenotazioni', n_pren, 'biglietti', n_big, 'incassi', n_pag);
end $$;
revoke all on function biglietteria_svuota_prenotazioni(uuid) from public, anon;
grant execute on function biglietteria_svuota_prenotazioni(uuid) to authenticated;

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
    select m.id, split_part(m.chiave, ':', 1), p.id, p.codice, m.destinatario, m.oggetto, m.stato::text,
           m.errore, m.tentativi, m.programmato_per, m.created_at
      from messaggi_coda m
      join biglietteria_prenotazioni p on p.id::text = split_part(m.chiave, ':', 2)
      join biglietteria_spettacoli s on s.id = p.spettacolo_id and s.biglietteria_id = p_biglietteria
     where m.palestra_id = v_pal and m.canale = 'email' and m.stato in ('in_coda', 'errore')
       and split_part(m.chiave, ':', 1) in ('biglietti', 'promemoria', 'gratis')
     order by m.created_at;
end $$;
revoke all on function biglietteria_email_ferme(uuid) from public, anon;
grant execute on function biglietteria_email_ferme(uuid) to authenticated;

create or replace function biglietteria_email_riprova(p_biglietteria uuid, p_id uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_pal uuid; n int;
begin
  select palestra_id into v_pal from biglietterie where id = p_biglietteria;
  if v_pal is null then raise exception 'biglietteria_non_trovata'; end if;
  if not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  update messaggi_coda m set stato = 'in_coda', tentativi = 0, programmato_per = now(), errore = null
   where m.id in (select f.id from biglietteria_email_ferme(p_biglietteria) f where f.stato = 'errore')
     and (p_id is null or m.id = p_id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function biglietteria_email_riprova(uuid, uuid) from public, anon;
grant execute on function biglietteria_email_riprova(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
