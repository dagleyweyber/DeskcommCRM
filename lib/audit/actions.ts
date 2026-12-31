/**
 * Canonical audit action codes. Append new codes at the end; never rename.
 * Each code maps 1:1 with a row in api_audit_log.action.
 */
export type AuditAction =
  | "auth.login_success"
  | "auth.login_failed"
  /** Teto de tentativas barrou antes de chegar ao provedor (issue #64). */
  | "auth.login_rate_limited"
  | "auth.logout"
  | "auth.mfa_enrolled"
  | "auth.mfa_success"
  | "auth.mfa_failed"
  | "auth.recovery_code_used"
  | "nuvemshop.connected"
  | "nuvemshop.disconnected"
  | "nuvemshop.oauth_failed"
  | "nuvemshop.webhook_received"
  | "nuvemshop.webhook_invalid_signature"
  | "meta_ads.credential_connected"
  | "meta_ads.credential_disconnected"
  | "meta_ads.ads_read_token_connected"
  | "meta_ads.ads_read_token_disconnected"
  | "lead.created"
  | "lead.updated"
  | "lead.deleted"
  | "lead.moved"
  | "lead.won"
  | "lead.lost"
  | "lead.bulk_action"
  | "crm_task.created"
  | "crm_task.updated"
  | "crm_task.deleted"
  | "contact.created"
  | "contact.updated"
  | "contact.anonymized"
  | "contact.merge_pending"
  | "contact.merged"
  /** Um por lote de importação por planilha (até 500 linhas) — não um por contato. */
  | "contacts.imported"
  /** Um por download de CSV dos contatos de um canal — dado pessoal saindo do CRM. */
  | "contacts.exported"
  | "lgpd.anonymize_executed"
  | "member.invited"
  | "member.accepted"
  | "member.role_changed"
  | "member.revoked"
  | "token.created"
  | "token.revoked"
  | "profile.updated"
  | "org.updated"
  | "pipeline.config_updated"
  | "mfa.recovery_codes_regenerated"
  | "notification_prefs.changed"
  | "onboarding.welcome_completed"
  | "onboarding.whatsapp_configured"
  | "onboarding.whatsapp_skipped"
  | "onboarding.nuvemshop_skipped"
  | "onboarding.ai_configured"
  | "onboarding.team_invited"
  | "onboarding.completed"
  | "tenant.onboarded"
  | "conversation.created"
  | "conversation.claimed"
  | "conversation.transferred"
  | "conversation.released"
  | "conversation.closed"
  | "conversation.tags_changed"
  | "contact.tags_changed"
  // Fila de confirmação (spec 17 §4b): a IA PROPÕE, uma pessoa decide. As três
  // entram porque a proposta é intenção auditável mesmo quando nunca vira
  // escrita — e "ninguém confirmou" é informação, não ausência dela.
  | "contact.field_proposed"
  | "contact.field_confirmed"
  | "contact.field_rejected"
  | "lead.tags_changed"
  | "message.sent"
  | "message.received"
  // Uma rodada do cron `recover-stuck-messages` que de fato marcou mensagem
  // como falha (rodada vazia não vira linha — varredura não é mutação).
  | "message.recover_stuck_run"
  | "contact.blocked"
  | "ai.handoff_triggered"
  | "ai.reactivated_by_agent"
  // Botão "Responder com IA" do inbox: a pessoa pediu ao agente que respondesse
  // agora a última mensagem do cliente (lib/escalacao/responder-com-ia.ts).
  | "ai.reply_requested_by_user"
  | "conversation.usable_for_rag_toggled"
  | "rag.conversations_batch_run"
  | "lgpd.redact_received"
  | "lgpd.data_request_received"
  | "lgpd.store_redact_received"
  | "lgpd.export_generated"
  | "lgpd.export_delivered"
  | "lgpd.export_failed"
  | "lgpd.redact_executed"
  | "lgpd.redact_skipped_already_anonymized"
  | "lgpd.redact_no_local_footprint"
  | "lgpd.redact_completed"
  | "lgpd.redact_failed"
  | "lgpd.tenant_redacted"
  | "lgpd.consent_changed"
  | "lgpd.manually_approved"
  | "webhook.hmac_invalid"
  | "lgpd.sla_alarm_triggered"
  | "lgpd.sla_watcher_run"
  | "platform_admin.inbox_listed"
  | "platform_admin.conversation_viewed"
  | "platform_admin.tenants_listed"
  | "platform_admin.tenant_viewed"
  | "tenant.created_by_platform_admin"
  | "platform_admin.tenant_health_viewed"
  // Painel de saúde de TODAS as clínicas (migration 0186) — leitura
  // cross-tenant por service role, então deixa rastro como as irmãs.
  | "platform_admin.saude_das_clinicas_viewed"
  | "platform_admin.impersonate_started"
  | "platform_admin.impersonate_ended"
  | "platform_admin.impersonate_misconfigured"
  | "tenant.suspended"
  | "tenant.reactivated"
  | "tenant.plan_changed"
  | "platform_admin.audit_listed"
  | "platform_admin.audit_entry_viewed"
  | "platform_admin.lgpd_listed"
  | "platform_admin.lgpd_request_viewed"
  | "platform_admin.incidents_listed"
  | "platform_admin.incident_viewed"
  | "incident.resolved"
  | "platform_admin.usage_viewed"
  | "platform_admin.users_listed"
  | "platform_admin.user_viewed"
  | "platform_admin.platform_admins_listed"
  | "mcp.tool_called"
  | "ai.credential_created"
  | "ai.credential_deleted"
  | "ai.credential_revalidated"
  | "ai_agent.created"
  | "ai_agent.updated"
  | "ai_agent.archived"
  | "ai_agent.duplicated"
  | "ai_agent.paused"
  | "ai_agent.resumed"
  | "ai_agent.published"
  | "ai_agent.version_created"
  | "ai_agent.version_updated"
  | "ai_agent.tested"
  | "ai_agent.reverted"
  | "ai.dispatcher_run"
  | "ai.pacing_knobs_updated"
  | "ai.inbox_item_status_changed"
  | "ai.flywheel_proposal_applied"
  | "ai.org_memory_published"
  | "ai.org_memory_entry_created"
  | "ai.org_memory_entry_updated"
  /** Provedor/modelo de um ponto do sistema que usa IA foi trocado no painel. */
  | "ai.purpose_binding_updated"
  // Ligar/desligar uma das duas verificações que consultam modelo. Auditável
  // porque muda o que o sistema confere antes de falar com o cliente — e porque
  // custa dinheiro por mensagem.
  | "ai.guardrail_layer_changed"
  | "ai_agent.run_started"
  | "ai_agent.run_completed"
  | "ai_agent.run_failed"
  | "channel.connected"
  | "channel.reconnected"
  // Duas ações distintas de propósito: `deleted` apagou a linha (canal virgem),
  // `archived` só a escondeu porque conversas/mensagens ainda a referenciam.
  // A auditoria precisa distinguir o que sumiu do que continua no banco.
  | "channel.deleted"
  | "channel.archived"
  // Contraparte de `archived`: a linha escondida voltou à vida (reconexão do
  // canal oficial, retomada do pareamento). Sem ela o histórico registra a
  // exclusão e cala sobre o canal ter voltado a receber e enviar. Emitida por
  // `lib/channels/reactivate.ts` — o único caminho de volta, e é o que faz a
  // frase acima valer para os DOIS casos em vez de para o que lembraram.
  | "channel.reactivated"
  // Renomear o número ou trocar o funil onde os contatos dele nascem. O segundo
  // muda para onde vão os leads novos — por isso o antes e o depois vão no metadata.
  | "channel.settings_changed"
  | "authz.denied"
  | "team.role_changed"
  | "leads.bulk_assigned"
  | "attendant.availability_changed"
  | "routing.config_changed"
  // Mudar a régua do abandono (spec 16 §5.2) muda como TODO período passa a ser
  // lido — é mutação relevante, não preferência de exibição.
  | "metrics.atrito_regua_changed"
  // O invariante 4 deixando de ser só leitura: quem marcou o próximo passo de
  // uma demanda, e qual. Sem isto, a única mutação que fecha o vazamento seria
  // a única sem rastro.
  | "demanda.proximo_passo_definido"
  | "routing.worker_run"
  | "attendant.heartbeat_swept"
  | "webhook.source_created"
  | "webhook.source_updated"
  | "webhook.source_deleted"
  | "webhook.lead_received"
  | "webhook.inbound_invalid_signature"
  | "automation.rule_created"
  | "automation.rule_updated"
  | "automation.rule_deleted"
  | "automation.rule_executed"
  | "automation.run_resent"
  | "ai.skill_imported"
  | "ai.skill_installed"
  | "ai.skill_uninstalled"
  | "ai.router_created"
  | "ai.router_updated"
  | "ai.router_deleted"
  | "ai.router_members_updated"
  | "followup_flow.created"
  | "followup_flow.updated"
  | "followup_flow.published"
  | "followup_flow.disabled"
  | "followup_flow.rolled_back"
  | "followup.worker_run"
  | "followup.silence_sweep_run"
  | "followup_enrollment.created"
  | "followup_enrollment.cancelled"
  // As quatro intervenções humanas num follow-up em andamento (0145). São
  // mutações, e mutação sem audit é decisão sem dono: "quem segurou este fluxo
  // por dois dias?" é pergunta que se faz depois, quando a linha do tempo já
  // não basta.
  | "followup_enrollment.paused"
  | "followup_enrollment.resumed"
  | "followup_enrollment.snoozed"
  | "followup_enrollment.step_skipped"
  | "template.created"
  | "template.updated"
  | "template.deleted"
  | "auth.signup_requested"
  | "auth.signup_failed"
  | "auth.signup_confirmed"
  | "auth.signup_provision_failed"
  // Havia convite no signup e ele não valia (expirado, ou emitido para outro
  // e-mail). Não é falha de sistema: é a recusa deliberada de abrir organização
  // nova para quem estava tentando entrar numa existente.
  | "auth.signup_provision_recusado"
  | "auth.email_link_rejected"
  | "auth.password_reset_requested"
  | "auth.password_reset_request_failed"
  | "auth.password_reset_completed"
  | "auth.password_reset_failed"
  | "tenant.created_by_signup"
  | "conversation.snoozed"
  | "conversation.snooze_cancelled"
  | "conversation.snooze_watcher_run"
  | "conversation.note_added"
  | "conversation.note_deleted"
  | "ai.case_replied"
  // O agente participando do chamado — separado de `ai.case_replied` (a pessoa
  // respondendo) porque juntar os dois apagaria justamente quem agiu.
  | "ai.case_noted_by_agent"
  | "ai.case_closed_by_agent"
  | "pipeline.agent_mapping_updated"
  | "pipeline.stage_created"
  | "pipeline.stage_updated"
  | "pipeline.stage_archived"
  | "pipeline.created"
  | "pipeline.updated"
  | "pipeline.archived"
  // Só existe para o funil que nunca recebeu negócio: com histórico, a operação
  // vira `pipeline.archived` e a linha continua no banco.
  | "pipeline.deleted"
  | "system.update_requested"
  | "system.update_finished"
  // IA 360 · wave 2 — o retorno agendado deixou de ser exclusividade do motor e
  // virou capacidade configurável. `followup_enrollment.*` é o motor de FLUXOS;
  // estas duas são a PROMESSA avulsa (cron_jobs), que é outra coisa e precisava
  // de código próprio para não somar duas grandezas no mesmo relatório.
  | "followup.scheduled"
  | "followup.cancelled"
  | "lead.reactivation_proposed"
  // "Cliente já existente" (lifecycle stage, padrão HubSpot/Close.com) — Fase 3.
  | "lead.marked_existing_customer"
  // Campanhas — disparo de template aprovado pra uma lista de leads/contatos.
  // `created` grava o público materializado; as três de ciclo de vida
  // (`started`/`paused`/`cancelled`) são as únicas mutações depois disso —
  // o despachante em si é service role e não passa por rota autenticada.
  | "campaign.created"
  | "campaign.started"
  /** Retomada depois de pausa (manual ou automática); metadata guarda o motivo e o que foi dispensado. */
  | "campaign.resumed"
  | "campaign.paused"
  | "campaign.cancelled"
  // Resgate (0267). O despachante é service role e não passa por rota autenticada.
  | "resgate.config_updated"
  | "resgate.messages_updated"
  | "resgate.templates_created"
  | "resgate.case_activated"
  | "resgate.case_deactivated"
  | "resgate.paused"
  | "resgate.resumed"
  // Automações recorrentes por gatilho de dado (1ª: lembrete de
  // agendamento) — `created` nasce `draft`; `activated`/`paused` são as
  // únicas transições depois disso, o despachante (cron) é service role e
  // não passa por rota autenticada, mesma nota de Campanhas acima.
  | "automation.created"
  /** Edição da configuração de uma automação (metadata.campos = só os nomes dos campos). */
  | "automation.updated"
  | "automation.activated"
  | "automation.paused"
  /** Exclusão (0222): some da lista e para de enviar; a linha e o histórico de envios ficam. */
  | "automation.deleted"
  // Agenda (núcleo, Fase 1 — sem Google Calendar).
  | "calendar_event_type.created"
  | "calendar_event_type.updated"
  | "calendar_appointment.created"
  | "calendar_appointment.rescheduled"
  | "calendar_appointment.cancelled"
  // Agenda por sala (migration 0200): edição sem remarcar (sala, profissional,
  // status, observação) e o cadastro de salas/horário da clínica.
  | "calendar_appointment.updated"
  | "calendar_room.created"
  | "calendar_room.updated"
  | "calendar_settings.updated"
  | "calendar_block.created"
  | "calendar_block.deleted"
  // Confirmação automática (migration 0201): o CLIENTE respondeu ao botão do
  // modelo e o status do compromisso mudou sozinho — sem ator humano.
  | "calendar_appointment.client_responded"
  // Agenda externa (migration 0205): conexão com o Belle e a sincronização
  // pedida à mão pela tela (a automática, do scheduler, não tem ator).
  | "calendar_integration.connected"
  | "calendar_integration.disconnected"
  | "calendar_integration.sync_requested"
  // 0224: importação inicial do Zandu (o que já estava marcado antes da conexão).
  | "calendar_integration.imported"
  // 0206: tipo de serviço do Belle ligado a um serviço da Agenda (decide o modelo da confirmação).
  | "calendar_integration.service_linked"
  // Fase 2 do Belle: a confirmação do cliente pelo WhatsApp foi gravada de volta no Belle.
  | "calendar_appointment.external_confirmed"
  // Módulos contratados (migration 0226, ADR-0003): só o admin da plataforma
  // liga ou suspende; metadata guarda módulo, status anterior e motivo.
  | "module.activated"
  | "module.suspended"
  // Catálogo da clínica (migration 0228). Arquivar/restaurar são separados de
  // `updated` porque tiram/devolvem o item da venda — é a mudança que importa.
  | "clinica_config.updated"
  | "clinica_produto.created"
  | "clinica_produto.updated"
  | "clinica_produto.archived"
  | "clinica_produto.restored"
  | "clinica_pacote_modelo.created"
  | "clinica_pacote_modelo.updated"
  | "clinica_pacote_modelo.archived"
  | "clinica_pacote_modelo.restored"
  // Venda da clínica (migration 0229). Aprovar desconto e cancelar são ações
  // sensíveis (spec §10): metadata leva o motivo. CPF nunca entra em metadata.
  | "clinica_venda.created"
  // Meta de vendas do mês da unidade (painel de vendas, migration 0259).
  | "clinica_meta.defined"
  // Caixa diário (migration 0260). Reabrir é sensível: metadata leva o motivo.
  | "clinica_caixa.opened"
  | "clinica_caixa.movement_added"
  | "clinica_caixa.movement_removed"
  | "clinica_caixa.closed"
  | "clinica_caixa.reopened"
  // Conferência financeira (migration 0261). A trilha detalhada (de/para, texto)
  // fica em clinica_conferencia_eventos; aqui vai o registro da ação.
  | "clinica_conferencia.checked"
  | "clinica_conferencia.divergence_raised"
  | "clinica_conferencia.divergence_answered"
  | "clinica_conferencia.unchecked"
  | "clinica_financeiro.member_set"
  // Agente Financeiro no WhatsApp (migration 0284). Nunca o código nem mensagens.
  | "financeiro.agente.canal_definido"
  | "financeiro.agente.canal_removido"
  | "financeiro.agente.codigo_gerado"
  | "financeiro.agente.desvinculado"
  // E-mail marketing / Brevo (migration 0262).
  | "email_marketing.connected"
  | "email_marketing.configured"
  | "email_marketing.disconnected"
  | "email_marketing.sync_requested"
  // Tela de Tags (migration 0264): troca em massa, sem evento de tag nova.
  | "tags.created"
  | "tags.renamed"
  | "tags.merged"
  | "tags.deleted"
  | "clinica_venda.discount_approved"
  | "clinica_venda.cancelled"
  // Contrato da clínica (migration 0230). `downloaded` existe porque o PDF tem
  // CPF: baixar é acesso a dado pessoal (LGPD) e fica registrado.
  | "clinica_contrato_modelo.draft_saved"
  | "clinica_contrato_modelo.published"
  | "clinica_contrato_modelo.archived"
  | "clinica_contrato_modelo.restored"
  | "clinica_contrato.generated"
  | "clinica_contrato.downloaded"
  // Envio do link de assinatura (migration 0231). A assinatura em si é do
  // cliente, sem usuário: a trilha dela fica em clinica_contrato_eventos.
  | "clinica_contrato.sent"
  // Pacote do cliente (migration 0232): ações do gerente, sempre com motivo.
  | "clinica_pacote.frozen"
  | "clinica_pacote.unfrozen"
  | "clinica_pacote.extended"
  | "clinica_pacote.balance_adjusted"
  // Migração de pacotes de outro sistema (migration 0266): o lote guarda o
  // arquivo e o estado; o audit guarda quem importou, gravou ou desfez.
  | "clinica_migracao.prepared"
  | "clinica_migracao.contact_set"
  | "clinica_migracao.recorded"
  | "clinica_migracao.undone"
  | "clinica_pacote.migrated_contract_downloaded"
  // Sessões (migration 0233). A confirmação pelo WhatsApp é do cliente (sem
  // usuário): fica na própria sessão (evidência) e no livro-razão.
  | "clinica_sessao.registered"
  | "clinica_sessao.confirmed_in_person"
  | "clinica_sessao.override_confirmed"
  | "clinica_sessao.reversed"
  // Estoque (migration 0240): o movimento em si fica no livro-razão; o audit
  // guarda quem pediu e o corpo validado.
  | "estoque.entry_recorded"
  | "estoque.adjusted"
  | "estoque.reversed"
  | "estoque.recipe_saved"
  // Compras (migration 0242)
  | "estoque.supplier_saved"
  | "estoque.purchase_order_saved"
  | "estoque.purchase_order_sent"
  | "estoque.purchase_order_cancelled"
  | "estoque.purchase_order_received"
  // Alertas (migration 0245): mínimo/máximo do produto
  | "estoque.stock_level_saved"
  // Inventário (migration 0249)
  | "estoque.inventory_opened"
  | "estoque.inventory_counted"
  | "estoque.inventory_concluded"
  | "estoque.inventory_cancelled"
  // Pedidos de transferência da rede (migration 0253)
  | "estoque.transfer_requested"
  | "estoque.transfer_accepted"
  | "estoque.transfer_picking"
  | "estoque.transfer_dispatched"
  | "estoque.transfer_received"
  | "estoque.transfer_cancelled"
  | "estoque.transfer_refused"
  // Rede de franquia (migration 0252) — escrita só do admin da plataforma
  | "network.created"
  | "network.renamed"
  | "network.member_added"
  | "network.member_removed"
  | "network.central_changed"
  // Financeiro consolidado da rede (migration 0281) — quem vê os números das lojas
  | "network.finance_access_granted"
  | "network.finance_access_revoked"
  // Perfil Financeiro (migration 0282) — conta exclusiva de financeiro da rede
  | "network.finance_profile_granted"
  | "network.finance_profile_revoked";
