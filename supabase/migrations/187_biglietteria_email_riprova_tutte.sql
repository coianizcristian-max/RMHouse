-- 187 — Biglietteria: «Rispedisci» rimette in partenza subito tutte le email non partite
--   (quelle non riuscite e quelle in attesa di un nuovo tentativo), azzerando i tentativi.
--   Da usare dopo aver sistemato la causa (es. dominio verificato su Resend e mittente in Gestione → Sede).
-- Va dopo la 186. Si può rilanciare.

create or replace function biglietteria_email_riprova(p_biglietteria uuid, p_id uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_pal uuid; n int;
begin
  select palestra_id into v_pal from biglietterie where id = p_biglietteria;
  if v_pal is null then raise exception 'biglietteria_non_trovata'; end if;
  if not is_gestione(v_pal) then raise exception 'non_autorizzato'; end if;
  update messaggi_coda m set stato = 'in_coda', tentativi = 0, programmato_per = now(), errore = null
   where m.id in (select f.id from biglietteria_email_ferme(p_biglietteria) f)
     and (p_id is null or m.id = p_id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function biglietteria_email_riprova(uuid, uuid) from public, anon;
grant execute on function biglietteria_email_riprova(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
