// Comunicação da roda (Supabase Realtime) e banco (Supabase), com um modo de teste local.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, LOCAL_TEST } from "./config.js";

let client = null;
export function sb() {
  if (LOCAL_TEST) return null;
  if (!client && window.supabase) {
    client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, storageKey: "gdc-auth" },
      realtime: { params: { eventsPerSecond: 20 } },
    });
  }
  return client;
}

// ───────── Identidade do jogador (sem cadastro) ─────────
// No modo de teste cada aba é um jogador diferente (sessionStorage)
const idStore = () => (LOCAL_TEST ? sessionStorage : localStorage);
const store = {
  get(k, d = null) { try { const v = idStore().getItem(k); return v === null ? d : v; } catch (_) { return d; } },
  set(k, v) { try { idStore().setItem(k, v); } catch (_) {} },
};
const rid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
export const me = {
  id: store.get("gdc-id") || (() => { const i = rid(); store.set("gdc-id", i); return i; })(),
  get name() { return store.get("gdc-name", ""); },
  set name(v) { store.set("gdc-name", v); },
};

export function newCode() {
  const L = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // sem I e O para não confundir
  let c = "";
  for (let i = 0; i < 4; i++) c += L[Math.floor(Math.random() * L.length)];
  return c;
}

// ───────── Canal da roda ─────────
// Mensagens: {type:"state", state} do anfitrião; {type:"action", from, action} dos jogadores.
export function openChannel(code, onMessage, onStatus = () => {}) {
  if (LOCAL_TEST) {
    const bc = new BroadcastChannel("gdc-" + code);
    bc.onmessage = (e) => onMessage(e.data);
    setTimeout(() => onStatus("SUBSCRIBED"), 0);
    return { send: (msg) => bc.postMessage(msg), close: () => bc.close() };
  }
  const ch = sb().channel("gdc-" + code, { config: { broadcast: { self: false, ack: false } } });
  ch.on("broadcast", { event: "msg" }, ({ payload }) => onMessage(payload));
  ch.subscribe((status) => onStatus(status));
  return {
    send: (msg) => ch.send({ type: "broadcast", event: "msg", payload: msg }),
    close: () => sb().removeChannel(ch),
  };
}

// ───────── Rodas no banco ─────────
const localRooms = {
  get: (c) => { try { return JSON.parse(localStorage.getItem("gdc-room-" + c)); } catch (_) { return null; } },
  set: (c, v) => { try { localStorage.setItem("gdc-room-" + c, JSON.stringify(v)); } catch (_) {} },
};

export async function createRoom(code, state) {
  if (LOCAL_TEST) {
    if (localRooms.get(code)) return { error: "exists" };
    localRooms.set(code, { code, host_id: me.id, state, created_at: new Date().toISOString() });
    return { error: null };
  }
  const { error } = await sb().from("rooms").insert({ code, host_id: me.id, state });
  return { error: error ? (error.code === "23505" ? "exists" : error.message) : null };
}

export async function loadRoom(code) {
  if (LOCAL_TEST) return localRooms.get(code);
  const { data, error } = await sb().from("rooms").select("code,host_id,state,created_at").eq("code", code).maybeSingle();
  if (error) throw error;
  return data;
}

let saveTimer = null;
export function saveRoomState(code, state) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (LOCAL_TEST) {
      const r = localRooms.get(code);
      if (r) { r.state = state; localRooms.set(code, r); }
      return;
    }
    await sb().from("rooms").update({ state, updated_at: new Date().toISOString() }).eq("code", code);
  }, 400);
}

// ───────── Baralho público ─────────
export async function fetchApprovedCards() {
  if (LOCAL_TEST || !sb()) return [];
  const { data, error } = await sb().from("cards")
    .select("id,level,topic,type,q,options,answer,why,spunti,author")
    .eq("status", "approved").limit(2000);
  if (error) return [];
  return data.map((c) => ({ ...c, id: "db" + c.id }));
}

export async function proposeCard(card) {
  if (LOCAL_TEST) return { error: null };
  const { error } = await sb().from("cards").insert({ ...card, status: "pending" });
  return { error: error ? error.message : null };
}

// ───────── Administrador ─────────
export async function adminSession() {
  if (LOCAL_TEST) return null;
  const { data } = await sb().auth.getSession();
  return data.session;
}
export async function adminSignIn(email, password) {
  const { error } = await sb().auth.signInWithPassword({ email, password });
  return error ? error.message : null;
}
export async function adminSignOut() { await sb().auth.signOut(); }
export async function adminList(status) {
  const { data, error } = await sb().from("cards").select("*").eq("status", status).order("created_at", { ascending: false }).limit(200);
  if (error) throw error;
  return data;
}
export async function adminSetStatus(id, status) {
  const { error } = await sb().from("cards").update({ status }).eq("id", id);
  return error ? error.message : null;
}
