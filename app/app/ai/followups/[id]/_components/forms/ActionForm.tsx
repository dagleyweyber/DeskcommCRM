"use client";

import { useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ACTION_MEDIA_TYPES, actionConfigSchema, type ActionMediaType } from "@/lib/followup/graph-schema";
import { MODOS_DA_ACAO, TIPOS_DE_MIDIA_DA_ACAO, opcoes, type ModoDaAcao } from "@/lib/followup/vocabulario";
import { TemplateEVariaveisPicker } from "@/components/campaigns/TemplateEVariaveisPicker";
import { slotsDeLinkDaCampanha } from "@/lib/channels/template-conteudo";
import { valoresSemFonte, fraseDosValoresSemFonte, type Definicao } from "@/lib/channels/valores-sem-fonte";
import type { VariableMapping } from "@/lib/messaging/variable-mapping";
import { followupVariableSourceSchema, type FollowupVariableMapping } from "@/lib/messaging/variable-source-schema";
import { useTemplates } from "@/hooks/channels/useTemplates";
import { useMessageTemplates } from "@/hooks/inbox/useMessageTemplates";
import { useUploadFollowupMedia } from "@/hooks/followup/useUploadFollowupMedia";

import type { ConfigOf } from "./shared";

const ACCEPT_POR_TIPO: Record<ActionMediaType, string> = {
  audio: "audio/*",
  image: "image/*",
  video: "video/*",
};

/**
 * O seletor de modelo, no lugar dos dois `<Input>` que pediam um UUID colado à
 * mão. Trata os três estados em vez de fingir que a lista sempre chega:
 * carregando, vazia e erro — porque um seletor vazio sem explicação é o mesmo
 * beco sem saída que o campo de UUID era, só que mais bonito.
 */
function SeletorDeModelo({
  id,
  valor,
  onChange,
  permiteVazio,
}: {
  id: string;
  valor: string;
  onChange: (templateId: string) => void;
  permiteVazio: boolean;
}) {
  const { data: modelos, isLoading, isError } = useMessageTemplates();

  if (isLoading) return <p className="text-xs text-text-muted">Carregando seus modelos…</p>;
  if (isError) {
    return <p className="text-xs text-error-fg">Não consegui carregar seus modelos de mensagem. Recarregue a página.</p>;
  }
  if (!modelos?.length) {
    return (
      <p className="text-xs text-text-muted">
        Você ainda não tem modelos de mensagem. Crie um em Ajustes → Modelos e ele aparece aqui.
      </p>
    );
  }

  const SEM_MODELO = "__nenhum__";
  return (
    <Select
      value={valor === "" ? SEM_MODELO : valor}
      onValueChange={(v) => onChange(v === SEM_MODELO ? "" : v)}
    >
      <SelectTrigger id={id}>
        <SelectValue placeholder="Escolha um modelo" />
      </SelectTrigger>
      <SelectContent>
        {permiteVazio && <SelectItem value={SEM_MODELO}>Nenhum</SelectItem>}
        {modelos.map((m) => (
          <SelectItem key={m.id} value={m.id}>
            {m.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Upload do arquivo fixo de um passo `mode: 'media'`. Não manda a URL pro
 * grafo — só o `storage_path` (o composer do Inbox segue a mesma regra: a URL
 * assinada expira em ~9 dias, o caminho no bucket não).
 */
function UploaderDeMidia({
  mediaType,
  storagePath,
  fileName,
  onUploaded,
}: {
  mediaType: ActionMediaType;
  storagePath: string;
  fileName: string | null;
  onUploaded: (r: { storagePath: string; mime: string; fileName: string }) => void;
}) {
  const upload = useUploadFollowupMedia();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [erroTipo, setErroTipo] = useState<string | null>(null);

  const escolherArquivo = () => inputRef.current?.click();

  const aoEscolher = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ""; // permite escolher o MESMO arquivo de novo depois de um erro
    if (!file) return;
    setErroTipo(null);
    try {
      const res = await upload.mutateAsync({ file });
      // `kind` vem da validação REAL do arquivo (magic bytes/mime), não do que o
      // seletor "Tipo" dizia — um PDF renomeado pra .jpg não vira imagem só
      // porque o usuário escolheu "Imagem" no combo ao lado.
      if (res.kind !== mediaType) {
        setErroTipo(
          `Esse arquivo é ${TIPOS_DE_MIDIA_DA_ACAO[res.kind as ActionMediaType] ?? res.kind}, não ${TIPOS_DE_MIDIA_DA_ACAO[mediaType]}. Escolha um arquivo de ${TIPOS_DE_MIDIA_DA_ACAO[mediaType].toLowerCase()} ou troque o tipo acima.`,
        );
        return;
      }
      onUploaded({ storagePath: res.storage_path, mime: res.media_mime, fileName: file.name });
    } catch {
      // erro já mostrado pelo toast do hook (useUploadFollowupMedia → showApiError)
    }
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_POR_TIPO[mediaType]}
        className="hidden"
        onChange={(e) => void aoEscolher(e)}
      />
      <Button type="button" variant="outline" onClick={escolherArquivo} disabled={upload.isPending}>
        {upload.isPending ? "Enviando…" : storagePath ? "Trocar arquivo" : "Escolher arquivo"}
      </Button>
      {storagePath && !upload.isPending && (
        <p className="text-xs text-text-muted">
          Arquivo pronto{fileName ? `: ${fileName}` : ""}.
        </p>
      )}
      {erroTipo && <p className="text-xs text-error-fg">{erroTipo}</p>}
    </div>
  );
}

/** O seletor é o das campanhas e fala `VariableMapping`; o follow-up só aceita as origens sem agendamento. */
function soOrigensDoFollowup(mapping: VariableMapping): FollowupVariableMapping {
  const out: FollowupVariableMapping = {};
  for (const [chave, origem] of Object.entries(mapping)) {
    const ok = followupVariableSourceSchema.safeParse(origem);
    if (ok.success) out[chave] = ok.data;
  }
  return out;
}

/**
 * A frase que o usuário lê quando a configuração ainda não está completa. O Zod fala inglês
 * ("Too small: expected string to have >=1 characters") e isso não ajuda ninguém: aqui cada
 * modo diz o que falta, na língua de quem está montando o fluxo.
 */
function mensagemDeErro(mode: ModoDaAcao, detalhe: string | undefined): string {
  switch (mode) {
    case "ai_message":
      return "Escreva a instrução para a IA.";
    case "template":
      return "Escolha um modelo de mensagem.";
    case "meta_template":
      return "Escolha um modelo aprovado pela Meta.";
    case "custom_text":
      return "Digite a mensagem que será enviada.";
    case "media":
      return "Escolha o arquivo que será enviado.";
    default:
      return detalhe ?? "Configuração inválida.";
  }
}

export function ActionForm({
  config,
  onChange,
}: {
  config: ConfigOf<"action">;
  onChange: (c: ConfigOf<"action">) => void;
}) {
  const [mode, setMode] = useState(config.mode);
  const [promptHint, setPromptHint] = useState(config.mode === "ai_message" ? config.prompt_hint : "");
  const [fallbackTemplateId, setFallbackTemplateId] = useState(
    config.mode === "ai_message" ? (config.fallback_template_id ?? "") : "",
  );
  const [templateId, setTemplateId] = useState(config.mode === "template" ? config.template_id : "");
  const [mediaType, setMediaType] = useState<ActionMediaType>(
    config.mode === "media" ? config.media_type : "image",
  );
  const [storagePath, setStoragePath] = useState(config.mode === "media" ? config.storage_path : "");
  const [mediaMime, setMediaMime] = useState(config.mode === "media" ? config.media_mime : "");
  // Só pra exibir "arquivo já escolhido" na tela — não é campo do grafo.
  const [fileName, setFileName] = useState<string | null>(null);
  const [caption, setCaption] = useState(config.mode === "media" ? (config.caption ?? "") : "");
  const [customText, setCustomText] = useState(config.mode === "custom_text" ? config.text : "");
  const [metaTemplate, setMetaTemplate] = useState(
    config.mode === "meta_template" ? `${config.template_name}|${config.template_language}` : "",
  );
  const [metaMapping, setMetaMapping] = useState<FollowupVariableMapping>(
    config.mode === "meta_template" ? config.variable_mapping : {},
  );
  // O seletor troca modelo e zera as variáveis em duas chamadas seguidas; o commit só roda na
  // segunda e precisa já enxergar o modelo novo — o estado do React ainda não atualizou ali.
  const metaTemplateRef = useRef(metaTemplate);
  const [error, setError] = useState<string | null>(null);

  const templatesMeta = useTemplates();
  const aprovados = useMemo(
    () =>
      (templatesMeta.data?.data.templates ?? []).filter(
        // Modelo cujo botão leva ao "link da campanha" depende do encurtador das campanhas;
        // num follow-up o link sairia quebrado, então nem aparece na lista.
        (t) => t.status === "APPROVED" && slotsDeLinkDaCampanha(t.components).length === 0,
      ),
    [templatesMeta.data],
  );

  const commit = (next: {
    mode: ModoDaAcao;
    promptHint: string;
    fallbackTemplateId: string;
    templateId: string;
    mediaType: ActionMediaType;
    storagePath: string;
    mediaMime: string;
    caption: string;
    customText: string;
    metaTemplate: string;
    metaMapping: FollowupVariableMapping;
  }) => {
    const [metaName = "", metaLanguage = ""] = next.metaTemplate.split("|");
    const candidate =
      next.mode === "ai_message"
        ? {
            mode: "ai_message" as const,
            prompt_hint: next.promptHint,
            ...(next.fallbackTemplateId.trim() ? { fallback_template_id: next.fallbackTemplateId } : {}),
          }
        : next.mode === "template"
          ? { mode: "template" as const, template_id: next.templateId }
          : next.mode === "custom_text"
            ? { mode: "custom_text" as const, text: next.customText }
            : next.mode === "meta_template"
              ? {
                  mode: "meta_template" as const,
                  template_name: metaName,
                  template_language: metaLanguage,
                  variable_mapping: next.metaMapping,
                }
              : {
              mode: "media" as const,
              media_type: next.mediaType,
              storage_path: next.storagePath,
              media_mime: next.mediaMime,
              ...(next.caption.trim() ? { caption: next.caption.trim() } : {}),
            };
    const parsed = actionConfigSchema.safeParse(candidate);
    if (!parsed.success) {
      setError(mensagemDeErro(next.mode, parsed.error.issues[0]?.message));
      return;
    }
    // Toda variável do modelo precisa de uma origem, senão o primeiro envio é recusado.
    if (parsed.data.mode === "meta_template") {
      const modelo = aprovados.find((t) => t.name === metaName && t.language === metaLanguage);
      if (modelo) {
        const faltando = valoresSemFonte(
          {
            name: modelo.name,
            language: modelo.language,
            parameter_format: modelo.parameterFormat,
            components: modelo.components as Definicao["components"],
          },
          parsed.data.variable_mapping,
        );
        if (faltando.length > 0) {
          setError(fraseDosValoresSemFonte(faltando));
          return;
        }
      }
    }
    setError(null);
    onChange(parsed.data);
  };

  const commitState = {
    mode,
    promptHint,
    fallbackTemplateId,
    templateId,
    mediaType,
    storagePath,
    mediaMime,
    caption,
    customText,
    metaTemplate,
    metaMapping,
  };

  return (
    <div className="space-y-3">
      <div className="space-y-2">
        <Label htmlFor="action-mode">Como escrever a mensagem</Label>
        <Select
          value={mode}
          onValueChange={(v) => {
            const next = v as ModoDaAcao;
            setMode(next);
            commit({ ...commitState, mode: next });
          }}
        >
          <SelectTrigger id="action-mode">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {opcoes(MODOS_DA_ACAO)
              // O texto salvo em Ajustes é o modo antigo: só aparece em quem já o usa.
              .filter(({ valor }) => valor !== "template" || config.mode === "template")
              .map(({ valor, rotulo }) => (
              <SelectItem key={valor} value={valor}>
                {rotulo}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {mode === "ai_message" && (
        <>
          <div className="space-y-2">
            <Label htmlFor="action-prompt-hint">Instrução para a IA</Label>
            <Textarea
              id="action-prompt-hint"
              maxLength={1000}
              value={promptHint}
              onChange={(e) => {
                setPromptHint(e.target.value);
                commit({ ...commitState, promptHint: e.target.value });
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="action-fallback">Se a IA não conseguir escrever, mandar este modelo</Label>
            <SeletorDeModelo
              id="action-fallback"
              valor={fallbackTemplateId}
              permiteVazio
              onChange={(v) => {
                setFallbackTemplateId(v);
                commit({ ...commitState, fallbackTemplateId: v });
              }}
            />
          </div>
        </>
      )}

      {mode === "meta_template" && (
        <div className="space-y-2" data-testid="acao-modelo-meta">
          <p className="text-xs text-text-muted">
            Modelo aprovado pela Meta: é o único tipo que pode abrir a conversa depois de 24 horas sem
            resposta do contato.
          </p>
          <TemplateEVariaveisPicker
            aprovados={aprovados}
            templateEscolhido={metaTemplate}
            onTemplateChange={(v) => {
              metaTemplateRef.current = v;
              setMetaTemplate(v);
            }}
            mapping={metaMapping}
            onMappingChange={(vindo) => {
              const m = soOrigensDoFollowup(vindo);
              setMetaMapping(m);
              commit({ ...commitState, metaTemplate: metaTemplateRef.current, metaMapping: m });
            }}
          />
          {templatesMeta.isLoading && <p className="text-xs text-text-muted">Carregando os modelos…</p>}
          {templatesMeta.isError && (
            <p className="text-xs text-error-fg">Não consegui carregar os modelos da Meta. Recarregue a página.</p>
          )}
        </div>
      )}

      {mode === "custom_text" && (
        <div className="space-y-2">
          <Label htmlFor="action-custom-text">Mensagem</Label>
          <Textarea
            id="action-custom-text"
            rows={5}
            maxLength={4096}
            value={customText}
            onChange={(e) => {
              setCustomText(e.target.value);
              commit({ ...commitState, customText: e.target.value });
            }}
          />
          <p className="text-xs text-text-muted">
            Texto livre só chega se o contato tiver falado com você nas últimas 24 horas. Depois disso, o
            WhatsApp exige um modelo aprovado pela Meta. Use {"{{primeiro_nome}}"} ou {"{{nome}}"} para
            colocar o nome do contato.
          </p>
        </div>
      )}

      {mode === "template" && (
        <div className="space-y-2">
          <Label htmlFor="action-template-id">Modelo de mensagem</Label>
          <SeletorDeModelo
            id="action-template-id"
            valor={templateId}
            permiteVazio={false}
            onChange={(v) => {
              setTemplateId(v);
              commit({ ...commitState, templateId: v });
            }}
          />
        </div>
      )}

      {mode === "media" && (
        <>
          <div className="space-y-2">
            <Label htmlFor="action-media-type">Tipo de arquivo</Label>
            <Select
              value={mediaType}
              onValueChange={(v) => {
                const next = v as ActionMediaType;
                setMediaType(next);
                // Trocar o tipo invalida o arquivo já escolhido — um áudio não
                // vira imagem só porque o combo mudou.
                setStoragePath("");
                setMediaMime("");
                setFileName(null);
                commit({ ...commitState, mediaType: next, storagePath: "", mediaMime: "" });
              }}
            >
              <SelectTrigger id="action-media-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ACTION_MEDIA_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {TIPOS_DE_MIDIA_DA_ACAO[t]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Arquivo</Label>
            <UploaderDeMidia
              mediaType={mediaType}
              storagePath={storagePath}
              fileName={fileName}
              onUploaded={(r) => {
                setStoragePath(r.storagePath);
                setMediaMime(r.mime);
                setFileName(r.fileName);
                commit({ ...commitState, storagePath: r.storagePath, mediaMime: r.mime });
              }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="action-caption">Legenda (opcional)</Label>
            <Input
              id="action-caption"
              maxLength={1024}
              value={caption}
              onChange={(e) => {
                setCaption(e.target.value);
                commit({ ...commitState, caption: e.target.value });
              }}
            />
          </div>
        </>
      )}
      {error && <p className="text-xs text-error-fg">{error}</p>}
    </div>
  );
}
