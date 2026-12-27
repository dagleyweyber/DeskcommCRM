-- 0248 — pausar um agente não pode fazê-lo "esquecer" a configuração.
--
-- Pausar um mcp_agent zera ai_agents.published_version_id (é assim que o runtime
-- deixa de responder). Só que o editor e o menu da lista deduziam TUDO a partir desse
-- ponteiro: sem versão publicada e sem rascunho a tela abria vazia (as instruções
-- continuavam em ai_agent_versions, mas ninguém apontava para elas) e "Despausar" ficava
-- desligado para esse tipo de agente. 2026-12-14: a atendente da RevitaFio pausou a
-- Mariana e achou que tinha perdido o roteiro.
--
-- Agora a pausa guarda QUAL versão estava no ar em paused_version_id. O runtime
-- continua lendo só published_version_id (nada muda para ele); o editor mostra a
-- versão pausada e "Reativar" a republica.
alter table public.ai_agents
  add column if not exists paused_version_id uuid
    references public.ai_agent_versions(id) on delete set null;

comment on column public.ai_agents.paused_version_id is
  'Versão que estava publicada quando o agente foi pausado. Só faz sentido com published_version_id null. Limpa sozinha quando qualquer versão é publicada (trigger).';

-- Publicar QUALQUER versão encerra a pausa. Feito por trigger (e não só no código) para
-- valer em todo caminho de publicação — fn_publish_ai_agent_version, SQL manual, etc.
create or replace function public.fn_ai_agents_limpa_pausa()
returns trigger
language plpgsql
set search_path to 'public'
as $$
begin
  if new.published_version_id is not null then
    new.paused_version_id := null;
  end if;
  return new;
end;
$$;

-- Função de trigger: ninguém a chama por API. Sem isto ela nasce com EXECUTE para anon
-- (ALTER DEFAULT PRIVILEGES do baseline).
revoke all on function public.fn_ai_agents_limpa_pausa() from public;
revoke execute on function public.fn_ai_agents_limpa_pausa() from anon, authenticated;

drop trigger if exists trg_ai_agents_limpa_pausa on public.ai_agents;
create trigger trg_ai_agents_limpa_pausa
  before insert or update on public.ai_agents
  for each row execute function public.fn_ai_agents_limpa_pausa();

-- Agentes que JÁ estão pausados (sem versão publicada, não arquivados) e já tiveram uma
-- versão no ar: aponta para a última versão que esteve publicada.
update public.ai_agents a
   set paused_version_id = (
         select v.id
           from public.ai_agent_versions v
          where v.agent_id = a.id
            and v.organization_id = a.organization_id
            and v.published_at is not null
          order by v.published_at desc
          limit 1
       )
 where a.kind = 'mcp_agent'
   and a.published_version_id is null
   and a.archived_at is null
   and a.paused_version_id is null;

notify pgrst, 'reload schema';
