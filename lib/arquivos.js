// Nome de arquivo seguro para o Storage do Supabase (15/12/2026).
// O Storage recusa caminhos com acento, "Ç" e alguns símbolos ("Invalid key").
// Ex.: "PAGAMENTO FREE PEÇAS 15.12.pdf" -> "PAGAMENTO_FREE_PECAS_15.12.pdf"
export function nomeArquivoSeguro(nome) {
  const limpo = String(nome || "arquivo")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[_.]+|_+$/g, "");
  return (limpo || "arquivo").slice(-120);
}
