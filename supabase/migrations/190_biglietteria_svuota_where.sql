-- 190 — «Cancella tutti i prenotati»: corretto l'errore di Supabase «DELETE requires a WHERE clause»
--   Supabase blocca i DELETE senza condizione (protezione safeupdate): ora ogni DELETE ha la sua condizione.
--   Contiene anche la 189 (incassi collegati a una ricevuta restano, le prenotazioni si cancellano lo stesso).
-- Va dopo la 186. Si può rilanciare.

create or replace function biglietteria_svuota_prenotazioni(p_biglietteria uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pal uuid; n_pren int; n_big int; n_pag int := 0; n_tenuti int := 0; r record;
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
  -- prima si staccano i "capi" degli ordini, poi si cancella tutto
  update biglietteria_prenotazioni set gruppo_id = null where id in (select id from _svuota) and gruppo_id is not null;
  delete from biglietteria_prenotazioni where id in (select id from _svuota);
  get diagnostics n_pren = row_count;
  for r in select distinct pagamento_id from _svuota where pagamento_id is not null loop
    begin
      delete from pagamenti where id = r.pagamento_id;
      n_pag := n_pag + 1;
    exception when foreign_key_violation then
      n_tenuti := n_tenuti + 1;   -- collegato ad altro (es. ricevuta): resta negli Incassi
    end;
  end loop;
  return jsonb_build_object('prenotazioni', n_pren, 'biglietti', n_big, 'incassi', n_pag, 'incassi_tenuti', n_tenuti);
end $$;
revoke all on function biglietteria_svuota_prenotazioni(uuid) from public, anon;
grant execute on function biglietteria_svuota_prenotazioni(uuid) to authenticated;

notify pgrst, 'reload schema';
