"use client";

import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useEtapasDeGatilho } from "@/hooks/followup/useEtapasDeGatilho";
import { CAMPOS_DA_CONDICAO, comparador, fraseDaCondicao, type CampoDaCondicao, type OperadorDaCondicao } from "@/lib/followup/vocabulario";

interface Props {
  campo: CampoDaCondicao;
  operador: OperadorDaCondicao;
  valor: string | number;
  onChange: (valor: string) => void;
}

/** A frase que resume a regra + o aviso, quando o motor nunca satisfaz o par campo/operador. */
function FraseEAviso({ campo, operador, valor }: { campo: CampoDaCondicao; operador: OperadorDaCondicao; valor: string | number }) {
  return (
    <>
      <p className="text-xs text-text-muted">{fraseDaCondicao(campo, operador, valor)}</p>
      {comparador(campo, operador).aviso && <p className="text-xs text-warning-fg">{comparador(campo, operador).aviso}</p>}
    </>
  );
}

/**
 * O valor de uma regra de "Etapa do funil": uma LISTA com o nome das etapas
 * (agrupadas por funil), e não um campo para digitar um código. Quem monta o
 * fluxo escolhe "Avaliação Agendada"; o código interno fica por baixo.
 */
function ValorDeEtapa({ operador, valor, onChange }: Pick<Props, "operador" | "valor" | "onChange">) {
  const { etapas, carregando } = useEtapasDeGatilho();
  const atual = String(valor);

  const funis: Array<{ id: string; nome: string; etapas: typeof etapas }> = [];
  for (const etapa of etapas) {
    let grupo = funis.find((f) => f.id === etapa.pipelineId);
    if (!grupo) {
      grupo = { id: etapa.pipelineId, nome: etapa.pipelineName, etapas: [] };
      funis.push(grupo);
    }
    grupo.etapas.push(etapa);
  }

  const escolhida = etapas.find((e) => e.stageId === atual);
  // Regra salva com uma etapa que foi apagada/arquivada: avisa em vez de mostrar um código.
  const orfa = atual !== "" && !carregando && !escolhida;
  const nomeParaFrase = escolhida ? escolhida.stageName : atual;

  return (
    <>
      <Select value={atual} onValueChange={onChange} disabled={carregando && etapas.length === 0}>
        <SelectTrigger aria-label="Etapa" data-testid="condicao-etapa-select">
          <SelectValue placeholder={carregando ? "Carregando etapas…" : "Escolha a etapa"} />
        </SelectTrigger>
        <SelectContent>
          {funis.map((funil) => (
            <SelectGroup key={funil.id}>
              <SelectLabel>{funil.nome}</SelectLabel>
              {funil.etapas.map((etapa) => (
                <SelectItem key={etapa.stageId} value={etapa.stageId}>
                  {etapa.stageName} · {etapa.pipelineName}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
          {orfa && <SelectItem value={atual}>Etapa que não existe mais</SelectItem>}
        </SelectContent>
      </Select>
      {orfa && (
        <p className="text-xs text-warning-fg">
          Esta regra aponta para uma etapa que foi apagada ou arquivada. Escolha outra etapa.
        </p>
      )}
      {atual === "" ? (
        <p className="text-xs text-warning-fg">Escolha a etapa — sem isso a regra nunca é verdadeira.</p>
      ) : (
        <p className="text-xs text-text-muted">{comparador("lead_stage", operador).frase(nomeParaFrase)}</p>
      )}
    </>
  );
}

export function ValorDaCondicao({ campo, operador, valor, onChange }: Props) {
  if (CAMPOS_DA_CONDICAO[campo].tipoDeValor === "etapa") {
    return <ValorDeEtapa operador={operador} valor={valor} onChange={onChange} />;
  }
  return (
    <>
      <Input
        aria-label="Valor"
        placeholder={CAMPOS_DA_CONDICAO[campo].tipoDeValor === "numero" ? "Ex.: 3" : "Valor"}
        value={String(valor)}
        onChange={(e) => onChange(e.target.value)}
      />
      <FraseEAviso campo={campo} operador={operador} valor={valor} />
    </>
  );
}
