-- 195 — Email: rimettere in coda quelle NON PARTITE (da Impostazioni → Integrazioni), di qualunque tipo
--   email_riprova(p_id): una sola (p_id) o tutte quelle «non riuscite» degli ultimi 14 giorni, se nel frattempo
--   non ne è già partita una nuova uguale (es. «Rimanda email» della biglietteria). Tentativi azzerati, partono al giro dopo.
--   Le «non consegnate» (rimbalzate/bloccate) non si rimettono: l'indirizzo va corretto prima.
-- Va dopo la 194. Si può rilanciare.

create or replace function email_riprova(p_id uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_pal uuid; n int;
begin
  select palestra_id into v_pal from staff where user_id = auth.uid() and attivo and ruolo::text <> 'insegnante' limit 1;
  if v_pal is null or not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  update messaggi_coda m set stato = 'in_coda', tentativi = 0, programmato_per = now(), errore = null
   where m.palestra_id = v_pal and m.canale = 'email' and m.created_at > now() - interval '14 days'
     and (m.stato = 'errore' or (m.stato = 'in_coda' and m.errore is not null))
     and (p_id is null or m.id = p_id)
     and not exists (select 1 from messaggi_coda x where x.palestra_id = m.palestra_id and x.id <> m.id and x.created_at > m.created_at
                       and split_part(x.chiave, ':', 1) = split_part(m.chiave, ':', 1) and split_part(x.chiave, ':', 2) = split_part(m.chiave, ':', 2));
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function email_riprova(uuid) from public, anon;
grant execute on function email_riprova(uuid) to authenticated;

notify pgrst, 'reload schema';
