/**
 * CPF — normalização, hash de busca e cifragem em repouso.
 *
 * Duas colunas em `contacts`, e o banco exige as duas juntas
 * (`contacts_cpf_consistency`):
 *
 *  - `cpf_hash`      HMAC-SHA256 (hex) do CPF de 11 dígitos. Serve para busca
 *                    exata e para o índice único por org — sem guardar o número.
 *  - `cpf_encrypted` AES-256-GCM do CPF: `0x01 ‖ iv(12) ‖ tag(16) ‖ cifrado`.
 *
 * ⚠️ POR QUE HMAC E NÃO SHA-256 PURO. CPF tem ~10⁹ valores possíveis; um
 * SHA-256 sem chave se reverte por força bruta em segundos numa GPU — um dump
 * do banco entregaria todos os CPFs. Com HMAC, sem a chave o hash não serve.
 * (A versão anterior usava SHA-256 puro; trocar foi seguro porque nenhum
 * contato tinha CPF gravado: a cifragem dependia de um RPC `encrypt_cpf` que
 * nunca foi provisionado, e a constraint de consistência recusava o hash
 * sozinho — o cadastro de CPF falhava em toda instalação.)
 *
 * ⚠️ A CHAVE FICA FORA DO BANCO (`CPF_ENCRYPTION_KEY`, no `.env`). Um backup
 * vazado do banco não expõe CPF. As duas subchaves (cifra e HMAC) saem dela por
 * HKDF — usar a mesma chave crua para as duas coisas é o erro clássico.
 * Qualquer formato serve (o `install.sh` gera 32 bytes em base64); só exige
 * ≥ 16 caracteres. Sem chave, as funções lançam `CpfCifragemIndisponivel` e o
 * chamador responde 503 — o CRM segue funcionando, só o CPF fica indisponível.
 *
 * Trocar a chave invalida hash e cifrado existentes: exige recifrar (fora do
 * escopo; o byte de versão `0x01` existe para isso).
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

import { byteaToBuffer } from "@/lib/crypto/aes_gcm";
import { env } from "@/lib/env";
import { isValidCpf } from "@/lib/schemas/contacts";

const VERSAO = 0x01;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export class CpfCifragemIndisponivel extends Error {
  constructor() {
    super("CPF_ENCRYPTION_KEY ausente ou curta demais — cifragem de CPF indisponível.");
    this.name = "CpfCifragemIndisponivel";
  }
}

export function normalizeCpf(raw: string): string {
  return raw.replace(/\D/g, "");
}

export { isValidCpf as cpfValido };

/** `52998224725` → `529.982.247-25` (para exibir; nunca para gravar). */
export function formatarCpf(digitos: string): string {
  const d = normalizeCpf(digitos);
  if (d.length !== 11) return d;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
}

let cache: { origem: string; cifra: Buffer; hmac: Buffer } | null = null;

function chaves(): { cifra: Buffer; hmac: Buffer } {
  const bruta = env.CPF_ENCRYPTION_KEY ?? "";
  if (bruta.length < 16) throw new CpfCifragemIndisponivel();
  if (cache && cache.origem === bruta) return cache;
  const ikm = Buffer.from(bruta, "utf8");
  const derivar = (info: string) => Buffer.from(hkdfSync("sha256", ikm, Buffer.alloc(0), info, 32));
  cache = { origem: bruta, cifra: derivar("deskcomm/cpf/aes-256-gcm/v1"), hmac: derivar("deskcomm/cpf/hmac-sha256/v1") };
  return cache;
}

export function cpfCifragemDisponivel(): boolean {
  try {
    chaves();
    return true;
  } catch {
    return false;
  }
}

/** HMAC-SHA256 (hex) do CPF normalizado — o valor de `contacts.cpf_hash`. */
export function hashCpf(raw: string): string {
  return createHmac("sha256", chaves().hmac).update(normalizeCpf(raw)).digest("hex");
}

/** Cifra o CPF normalizado. Devolve os bytes crus (`0x01 ‖ iv ‖ tag ‖ cifrado`). */
export function cifrarCpfBytes(raw: string): Buffer {
  const digitos = normalizeCpf(raw);
  if (digitos.length !== 11) throw new Error("CPF deve ter 11 dígitos para cifrar.");
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", chaves().cifra, iv);
  const cifrado = Buffer.concat([cipher.update(digitos, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSAO]), iv, cipher.getAuthTag(), cifrado]);
}

/** Literal `\x<hex>` para gravar em `contacts.cpf_encrypted` via PostgREST. */
export function cifrarCpf(raw: string): string {
  return `\\x${cifrarCpfBytes(raw).toString("hex")}`;
}

/** Inverso de `cifrarCpf`: aceita o que o PostgREST devolve na coluna bytea. */
export function decifrarCpf(valor: unknown): string {
  const buf = byteaToBuffer(valor);
  if (buf.length < 1 + IV_BYTES + TAG_BYTES + 1 || buf[0] !== VERSAO) {
    throw new Error("cpf_encrypted em formato desconhecido.");
  }
  const iv = buf.subarray(1, 1 + IV_BYTES);
  const tag = buf.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const cifrado = buf.subarray(1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", chaves().cifra, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(cifrado), decipher.final()]).toString("utf8");
}
