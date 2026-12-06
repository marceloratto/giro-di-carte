// Chaves PÚBLICAS do Supabase (podem ficar no código).
// Nunca coloque aqui a chave "secret" / "service_role".
export const SUPABASE_URL = "https://btclszxukkyzdkphqaia.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_t-NkDcwHNwhFcQSo7C9vWg_C3JnCDff";

// ?local=1 → modo de teste entre abas do mesmo navegador, sem servidor
export const LOCAL_TEST = new URLSearchParams(location.search).has("local");

export const multiplayerReady = () => LOCAL_TEST || Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && window.supabase);
