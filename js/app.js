import { CARDS, LEVELS, POINTS, TOPICS } from "./cards.js";
import { PT } from "./cards_pt.js";
import { t, getLang, setLang } from "./i18n.js";
import { multiplayerReady } from "./config.js";
import * as net from "./net.js";
import { createState, startGame, applyAction, filterPool, TIME_LIMIT } from "./game.js";

const app = document.getElementById("app");

// ───────── Utilidades ─────────
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const shuffle = (arr) => { const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const TOPIC_KEYS = Object.keys(TOPICS);
const topicsSetting = (set) => (set.size === TOPIC_KEYS.length ? "all" : TOPIC_KEYS.filter((k) => set.has(k)));
const topicInfo = (k) => TOPICS[k] || { it: k, pt: k, icon: "🃏" };
const topicLabel = (k) => topicInfo(k)[getLang()] || topicInfo(k).it;
const pts = (n) => `${n} ${n === 1 ? t("point") : t("points")}`;
const val = (id) => (document.getElementById(id)?.value || "").trim();

// Baralho completo = cartas fixas + cartas aprovadas no banco
let pool = CARDS.slice();
if (multiplayerReady()) net.fetchApprovedCards().then((db) => { if (db.length) { pool = CARDS.concat(db); render(); } }).catch(() => {});

// ───────── Estado da interface ─────────
const ui = {
  screen: "home",
  filters: { levels: new Set(LEVELS), topics: new Set(TOPIC_KEYS), type: "all" },
  // treino individual
  deck: [], pos: 0, score: 0, phase: "front", chosen: null, order: [],
  // criar partida
  create: { mode: "turni", levels: new Set(["A1", "A2"]), topics: new Set(TOPIC_KEYS), ctype: "all", perPlayer: 5 },
  joinCode: (new URLSearchParams(location.search).get("r") || "").toUpperCase().slice(0, 4),
  error: "",
  busy: false,
  // propor carta
  prop: { level: "A1", topic: "famiglia", type: "scelta", answer: 0, sent: false },
  // administrador
  admin: { session: null, tab: "pending", list: [], loading: false },
  peekKey: null, // carta virada de volta para rever a pergunta
  slow: (() => { try { return !!localStorage.getItem("gdc-slow"); } catch (_) { return false; } })(),
};

// Sessão em grupo
const sess = { code: null, isHost: false, ch: null, st: null, offset: 0, joinTimer: null, beat: null, hostTimer: null, lastSeen: 0, flipKey: null };

// ───────── Cabeçalho ─────────
function header() {
  const l = getLang();
  return `
    <header class="top">
      <button class="brand" data-go="home" aria-label="Home"><span class="brand-mark">🂠</span><span>Giro di Carte</span></button>
      <div class="flags" role="group" aria-label="Lingua">
        <button class="flag ${l === "it" ? "on" : ""}" data-lang="it" aria-label="Italiano">🇮🇹</button>
        <button class="flag ${l === "pt" ? "on" : ""}" data-lang="pt" aria-label="Português">🇧🇷</button>
      </div>
      ${canSpeak ? `<button class="slowbtn ${ui.slow ? "on" : ""}" data-action="slow" aria-label="${t("slowVoice")}" title="${t("slowVoice")}">🐢</button>` : ""}
    </header>`;
}
const chip = (group, value, label, on) => `<button class="chip ${on ? "on" : ""}" data-chip="${group}" data-value="${value}">${label}</button>`;
const levelChips = (group, set) => LEVELS.map((l) => chip(group, l, `${l} <small>· ${pts(POINTS[l])}</small>`, set.has(l))).join("");
// Vários assuntos: "Tutti" liga todos; cada assunto liga/desliga (sempre fica ao menos um)
const topicMulti = (group, set) =>
  chip(group, "__all", `🎲 ${t("allTopics")}`, set.size === TOPIC_KEYS.length) +
  TOPIC_KEYS.map((k) => chip(group, k, `${TOPICS[k].icon} ${topicLabel(k)}`, set.size < TOPIC_KEYS.length && set.has(k))).join("");
const topicChips = (group, cur, withRandom = true) =>
  (withRandom ? chip(group, "random", `🎲 ${t("random")}`, cur === "random") : "") +
  Object.keys(TOPICS).map((k) => chip(group, k, `${TOPICS[k].icon} ${topicLabel(k)}`, cur === k)).join("");
const typeChips = (group, cur) =>
  chip(group, "all", t("allTypes"), cur === "all") + chip(group, "scelta", `🔘 ${t("typeScelta")}`, cur === "scelta") + chip(group, "aperta", `💬 ${t("typeAperta")}`, cur === "aperta");
const errorBox = () => (ui.error ? `<p class="err">${esc(ui.error)}</p>` : "");

// ───────── Ouvir em italiano (voz do próprio aparelho) ─────────
const canSpeak = "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
let itVoice = null;
function pickVoice() {
  if (!canSpeak) return;
  const vs = speechSynthesis.getVoices().filter((v) => /^it[-_]/i.test(v.lang) || v.lang === "it");
  const pref = ["Alice", "Federica", "Google italiano", "Elsa", "Isabella", "Diego", "Luca"];
  itVoice = vs.find((v) => pref.some((p) => v.name.includes(p))) || vs[0] || null;
}
if (canSpeak) { pickVoice(); speechSynthesis.addEventListener?.("voiceschanged", pickVoice); }

// Texto falado: sem lacunas "___", sem aspas/colchetes, sem "Completa:"
const speechText = (s) => String(s || "")
  .replace(/_{2,}/g, "…").replace(/[«»"“”]/g, "").replace(/^\s*(Completa|Volgi al passivo|Discorso indiretto)[^:]*:\s*/i, "")
  .replace(/\s+/g, " ").trim();

// Tradução em português (só com a bandeira 🇧🇷)
const tr = (c, key) => (getLang() === "pt" && PT[c.id] && PT[c.id][key] ? `<p class="tr">🇧🇷 ${esc(PT[c.id][key])}</p>` : "");

// Frase completa e correta: pergunta + resposta certa (a resposta fica destacada)
function fullParts(c) {
  const ans = c.options[c.answer];
  let q = c.q.replace(/^\s*Completa\s*:\s*/i, "").replace(/\s*\([^)]*\)\s*$/, "").trim();
  if (/^«[^«»]*»$/.test(q)) q = q.slice(1, -1); // frase inteira entre aspas: tira as aspas
  let pre, post;
  if (/_{2,}/.test(q)) {
    [pre, post] = q.split(/_{2,}/);
    if (/'$/.test(ans)) post = post.replace(/^\s+/, "");
    post = post.replace(/^\s+([,.!?;:])/, "$1");
  } else if (/(…|\.\.\.)\s*$/.test(q)) {
    pre = q.replace(/\s*(…|\.\.\.)\s*$/, "") + " ";
    post = /[.!?»]$/.test(ans) ? "" : ".";
  } else {
    pre = q + " — ";
    post = /[.!?»]$/.test(ans) ? "" : ".";
  }
  return { pre, ans, post };
}
function fullSentence(c) {
  const { pre, ans, post } = fullParts(c);
  const text = pre + ans + post;
  const speech = text.includes("→") ? text.split("→").pop() : text;
  return `<p class="full">${esc(pre)}<mark>${esc(ans)}</mark>${esc(post)}${sayBtn(speech)}</p>${tr(c, "a")}`;
}

let speakingBtn = null;
function speak(text, btn) {
  if (!canSpeak) return;
  if (speechSynthesis.speaking && speakingBtn === btn) { speechSynthesis.cancel(); btn?.classList.remove("on"); speakingBtn = null; return; }
  speechSynthesis.cancel();
  speakingBtn?.classList.remove("on");
  const u = new SpeechSynthesisUtterance(speechText(text));
  u.lang = "it-IT";
  if (itVoice) u.voice = itVoice;
  u.rate = ui.slow ? 0.7 : 0.92;
  u.onend = u.onerror = () => { btn?.classList.remove("on"); if (speakingBtn === btn) speakingBtn = null; };
  speakingBtn = btn; btn?.classList.add("on");
  speechSynthesis.speak(u);
}
const sayBtn = (text) => (canSpeak && text ? ` <button class="say" data-say="${esc(text)}" aria-label="Ascolta">🔊</button>` : "");

// ───────── Início ─────────
function homeView() {
  const ready = multiplayerReady();
  return `
    ${header()}
    <main class="home">
      <div class="hero">
        <div class="fan" aria-hidden="true"><div class="mini c1"></div><div class="mini c3"></div><div class="mini c2">Ciao</div></div>
        <h1>Giro di Carte</h1>
        <p class="tag">${t("tagline")}</p>
      </div>
      <div class="menu">
        <button class="btn primary" data-go="${ready ? "create" : "soon"}">${t("createRoom")}</button>
        <button class="btn" data-go="${ready ? "join" : "soon"}">${t("joinRoom")}</button>
        <button class="btn green" data-go="setup">${t("practice")}</button>
        <button class="btn ghost" data-go="${ready ? "propose" : "soon"}">${t("proposeCard")}</button>
      </div>
      <p class="count">${pool.length} ${t("deck")}</p>
    </main>`;
}

function soonView() {
  return `${header()}<main class="center"><div class="note"><div class="big">🚧</div><p>${t("soonMulti")}</p><button class="btn" data-go="home">${t("back")}</button></div></main>`;
}

// ───────── Treino individual ─────────
function practicePool() {
  const f = ui.filters;
  return pool.filter((c) => f.levels.has(c.level) && (f.topics.size === TOPIC_KEYS.length || f.topics.has(c.topic)) && (f.type === "all" || c.type === f.type));
}

function setupView() {
  const f = ui.filters, n = practicePool().length;
  return `
    ${header()}
    <main class="form">
      <section><h2>${t("levels")}</h2><div class="chips">${levelChips("level", f.levels)}</div></section>
      <section><h2>${t("topic")} <small class="h2hint">· ${t("topicsHint")}</small></h2><div class="chips">${topicMulti("topic", f.topics)}</div></section>
      <section><h2>${t("cardType")}</h2><div class="chips">${typeChips("type", f.type)}</div></section>
      <div class="form-foot">
        <p class="count">${n} ${t("deck")}</p>
        <button class="btn primary" data-action="practice-start" ${n ? "" : "disabled"}>${n ? t("start") : t("noCards")}</button>
        <button class="btn ghost" data-go="home">${t("back")}</button>
      </div>
    </main>`;
}

const cardMeta = (c) => `<div class="meta"><span class="lvl lvl-${c.level}">${c.level}</span><span>${topicInfo(c.topic).icon} ${esc(topicLabel(c.topic))}</span><span class="val">+${POINTS[c.level]}</span></div>`;

function practiceFront(c) {
  if (c.type === "scelta") {
    const opts = ui.order.map((i) => {
      let cls = "opt";
      if (ui.phase !== "front") cls += i === c.answer ? " right" : i === ui.chosen ? " wrong" : " dim";
      return `<button class="${cls}" data-popt="${i}" ${ui.phase !== "front" ? "disabled" : ""}>${esc(c.options[i])}</button>`;
    }).join("");
    return `${cardMeta(c)}<p class="kind">${t("scelta")}</p><p class="q">${esc(c.q)}${sayBtn(c.q)}</p>${tr(c, "q")}<div class="opts">${opts}</div>`;
  }
  return `${cardMeta(c)}<p class="kind">💬 ${t("aperta")}</p><div class="big-q"><p class="q">${esc(c.q)}${sayBtn(c.q)}</p>${tr(c, "q")}</div><p class="hint">${t("answerAloud")}</p>
    <button class="btn primary flipbtn" data-action="practice-flip">${t("flip")}</button>`;
}

function practiceBack(c) {
  if (c.type === "scelta") {
    const ok = ui.chosen === c.answer;
    return `<div class="verdict ${ok ? "ok" : "ko"}">${ok ? `✓ ${t("correct")} +${POINTS[c.level]}` : `✗ ${t("wrong")}`}</div>
      <p class="label">${t("answerWas")}</p>${fullSentence(c)}
      ${c.why ? `<p class="why">${esc(c.why)}</p>` : ""}
      <button class="btn primary" data-action="practice-next">${t("next")}</button>`;
  }
  return `<p class="q-small">${esc(c.q)}${sayBtn(c.q)}</p>${tr(c, "q")}<p class="label">${t("spunti")}</p><p class="spunti">${esc(c.spunti || "—")}${c.spunti ? sayBtn(c.spunti) : ""}</p>${tr(c, "a")}
    <p class="label mid">${t("selfVote")}</p>
    <div class="votes"><button class="btn vote up" data-pvote="1">👍 ${t("good")}</button><button class="btn vote down" data-pvote="0">👎 ${t("bad")}</button></div>`;
}

function playView() {
  if (ui.pos >= ui.deck.length) {
    return `${header()}<main class="center"><div class="note"><div class="big">🏁</div><h2>${t("deckEmpty")}</h2>
      <p class="final">${t("score")}: <strong>${ui.score}</strong></p>
      <button class="btn primary" data-action="practice-start">${t("restart")}</button><button class="btn ghost" data-go="setup">${t("back")}</button></div></main>`;
  }
  const c = ui.deck[ui.pos];
  return `
    ${header()}
    <main class="play">
      <div class="scorebar"><button class="link" data-go="setup">← ${t("back")}</button><span>${ui.deck.length - ui.pos - 1} ${t("cardsLeft")}</span><span class="score">⭐ ${ui.score}</span></div>
      <div class="stage"><div class="card" data-flip="${ui.phase === "back" ? "p" + ui.pos : ""}">
        <div class="face front">${practiceFront(c)}</div><div class="face back">${practiceBack(c)}</div>
      </div>${ui.phase === "back" ? flipToggleBtn() : ""}</div>
    </main>`;
}

function practiceStart() { ui.deck = shuffle(practicePool()); ui.pos = 0; ui.score = 0; practicePrepare(); ui.screen = "play"; }
function practicePrepare() {
  ui.phase = "front"; ui.chosen = null;
  const c = ui.deck[ui.pos];
  ui.order = c && c.type === "scelta" ? shuffle([0, 1, 2, 3]) : [];
}

// ───────── Criar / entrar ─────────
function nameField() {
  return `<section><h2>${t("yourName")}</h2><input id="pname" class="input" maxlength="20" autocomplete="nickname" placeholder="${t("namePh")}" value="${esc(net.me.name)}"></section>`;
}

function createView() {
  const c = ui.create;
  const n = filterPool(pool, { levels: [...c.levels], topics: topicsSetting(c.topics), ctype: c.ctype }).length;
  return `
    ${header()}
    <main class="form">
      ${nameField()}
      <section><h2>${t("mode")}</h2>
        <div class="modes">
          <button class="mode ${c.mode === "turni" ? "on" : ""}" data-chip="cmode" data-value="turni"><strong>🔁 ${t("modeTurni")}</strong><span>${t("modeTurniD")}</span></button>
          <button class="mode ${c.mode === "insieme" ? "on" : ""}" data-chip="cmode" data-value="insieme"><strong>⚡ ${t("modeInsieme")}</strong><span>${t("modeInsiemeD")}</span></button>
        </div>
      </section>
      <section><h2>${t("levels")}</h2><div class="chips">${levelChips("clevel", c.levels)}</div></section>
      <section><h2>${t("topic")} <small class="h2hint">· ${t("topicsHint")}</small></h2><div class="chips">${topicMulti("ctopic", c.topics)}</div></section>
      <section><h2>${t("cardType")}</h2><div class="chips">${typeChips("ctype", c.ctype)}</div></section>
      <section><h2>${c.mode === "turni" ? t("perPlayer") : t("perRound")}</h2>
        <div class="chips">${(c.mode === "turni" ? [3, 5, 8, 10] : [5, 10, 15, 20]).map((v) => chip("cper", v, String(v), c.perPlayer === v)).join("")}</div></section>
      <div class="form-foot">
        <p class="count">${n} ${t("deck")}</p>
        ${errorBox()}
        <button class="btn primary" data-action="create" ${n && !ui.busy ? "" : "disabled"}>${ui.busy ? t("connecting") : n ? t("create") : t("noCards")}</button>
        <button class="btn ghost" data-go="home">${t("back")}</button>
      </div>
    </main>`;
}

function joinView() {
  return `
    ${header()}
    <main class="form">
      ${nameField()}
      <section><h2>${t("code")}</h2>
        <input id="pcode" class="input code-input" maxlength="4" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="${t("codePh")}" value="${esc(ui.joinCode)}"></section>
      <div class="form-foot">
        ${errorBox()}
        <button class="btn primary" data-action="join" ${ui.busy ? "disabled" : ""}>${ui.busy ? t("connecting") : t("enter")}</button>
        <button class="btn ghost" data-go="home">${t("back")}</button>
      </div>
    </main>`;
}

// ───────── Sessão em grupo ─────────
function hostCommit() {
  const st = sess.st;
  st.rev++;
  st.sentAt = Date.now();
  sess.ch && sess.ch.send({ type: "state", state: st });
  net.saveRoomState(st.code, st);
  scheduleHostTimer();
  render();
}

function scheduleHostTimer() {
  clearTimeout(sess.hostTimer);
  const r = sess.st?.round;
  if (sess.isHost && r && r.everyone && r.phase === "question") {
    sess.hostTimer = setTimeout(() => { if (applyAction(sess.st, sess.st.hostId, { type: "timeout" })) hostCommit(); }, Math.max(0, r.deadline - Date.now()) + 300);
  }
}

function act(action) {
  if (!sess.st) return;
  if (sess.isHost) { if (applyAction(sess.st, net.me.id, action)) hostCommit(); }
  else sess.ch.send({ type: "action", from: net.me.id, action });
}

function onMessage(msg) {
  if (!msg) return;
  if (sess.isHost) {
    if (msg.type === "action" && msg.from) {
      const changed = applyAction(sess.st, msg.from, msg.action || {});
      if (changed) hostCommit();
      else if (msg.action?.type === "join" || msg.action?.type === "sync") sess.ch.send({ type: "state", state: sess.st });
    }
    return;
  }
  if (msg.type === "state" && msg.state && msg.state.code === sess.code) {
    if (sess.st && msg.state.rev < sess.st.rev && msg.state.sentAt < sess.st.sentAt) return;
    sess.st = msg.state;
    sess.offset = Date.now() - (msg.state.sentAt || Date.now());
    sess.lastSeen = Date.now();
    if (sess.st.players.some((p) => p.id === net.me.id)) { clearInterval(sess.joinTimer); sess.joinTimer = null; }
    ui.screen = "room";
    render();
  }
}

function connect(code, isHost) {
  const keep = sess.st;
  leaveRoom(true);
  sess.st = keep;
  sess.code = code;
  sess.isHost = isHost;
  sess.ch = net.openChannel(code, onMessage, (status) => {
    if (status !== "SUBSCRIBED") return;
    if (isHost) { sess.ch.send({ type: "state", state: sess.st }); scheduleHostTimer(); }
    else {
      const hello = () => sess.ch.send({ type: "action", from: net.me.id, action: { type: "join", name: net.me.name } });
      hello();
      clearInterval(sess.joinTimer);
      sess.joinTimer = setInterval(hello, 2500);
    }
  });
  clearInterval(sess.beat);
  sess.beat = setInterval(() => {
    if (sess.isHost && sess.st) { sess.st.sentAt = Date.now(); sess.ch.send({ type: "state", state: sess.st }); }
    else if (!sess.isHost && sess.st && Date.now() - sess.lastSeen > 15000) sess.ch.send({ type: "action", from: net.me.id, action: { type: "sync" } });
  }, 5000);
  try { history.replaceState(null, "", location.pathname + "?" + (new URLSearchParams(location.search).has("local") ? "local=1&" : "") + "r=" + code); } catch (_) {}
  keepAwake();
}

function leaveRoom(silent) {
  clearInterval(sess.joinTimer); clearInterval(sess.beat); clearTimeout(sess.hostTimer);
  if (sess.ch && !silent && !sess.isHost && sess.st?.status === "lobby") sess.ch.send({ type: "action", from: net.me.id, action: { type: "leave" } });
  if (sess.ch) sess.ch.close();
  Object.assign(sess, { code: null, isHost: false, ch: null, st: null, joinTimer: null, beat: null, flipKey: null });
}

async function doCreate() {
  const name = val("pname");
  if (!name) { ui.error = t("needName"); return render(); }
  net.me.name = name;
  ui.error = ""; ui.busy = true; render();
  const c = ui.create;
  const settings = { mode: c.mode, levels: LEVELS.filter((l) => c.levels.has(l)), topics: topicsSetting(c.topics), ctype: c.ctype, perPlayer: c.perPlayer };
  for (let tries = 0; tries < 5; tries++) {
    const code = net.newCode();
    const st = createState(code, settings, { id: net.me.id, name });
    st.sentAt = Date.now();
    const { error } = await net.createRoom(code, st);
    if (error === "exists") continue;
    ui.busy = false;
    if (error) { ui.error = error; return render(); }
    sess.st = st;
    connect(code, true);
    ui.screen = "room";
    return render();
  }
  ui.busy = false; ui.error = "Errore: riprova."; render();
}

async function doJoin(codeArg) {
  const name = val("pname") || net.me.name;
  const code = (codeArg || val("pcode")).toUpperCase().replace(/[^A-Z]/g, "");
  ui.joinCode = code;
  if (!name) { ui.error = t("needName"); return render(); }
  net.me.name = name;
  ui.error = ""; ui.busy = true; render();
  try {
    const room = code.length === 4 ? await net.loadRoom(code) : null;
    ui.busy = false;
    if (!room) { ui.error = t("notFound"); return render(); }
    if (room.host_id === net.me.id) { // o anfitrião voltou (recarregou a página)
      sess.st = room.state;
      connect(code, true);
    } else {
      sess.st = room.state && room.state.players?.some((p) => p.id === net.me.id) ? room.state : null;
      connect(code, false);
    }
    ui.screen = "room";
    render();
  } catch (e) {
    ui.busy = false; ui.error = String(e.message || e); render();
  }
}

let wakeLock = null;
async function keepAwake() { try { if ("wakeLock" in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => (wakeLock = null)); } } catch (_) {} }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && sess.code) keepAwake(); });

// ───────── Telas da roda ─────────
const joinUrl = (code) => `${location.origin}${location.pathname}?${new URLSearchParams(location.search).has("local") ? "local=1&" : ""}r=${code}`;

function qrSvg(text) {
  try {
    const q = window.qrcode(0, "M");
    q.addData(text); q.make();
    return q.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
  } catch (_) { return ""; }
}

function playerList(st, showScore) {
  const sorted = showScore ? st.players.slice().sort((a, b) => b.score - a.score) : st.players;
  return `<ul class="plist">${sorted.map((p) => `
    <li class="${p.id === net.me.id ? "me" : ""}">
      <span class="avatar">${esc(p.name.slice(0, 1).toUpperCase())}</span>
      <span class="pname">${esc(p.name)}${p.id === st.hostId ? ` <small>· ${t("host")}</small>` : ""}${p.id === net.me.id ? ` <small>· ${t("you")}</small>` : ""}</span>
      ${showScore ? `<span class="pscore">${p.score}</span>` : ""}
    </li>`).join("")}</ul>`;
}

function settingsSummary(s) {
  const mode = s.mode === "turni" ? `🔁 ${t("modeTurni")}` : `⚡ ${t("modeInsieme")}`;
  const tl = s.topics || (s.topic && s.topic !== "random" ? [s.topic] : "all");
  const topic = tl === "all" ? `🎲 ${t("allTopics")}` : tl.map((k) => `${topicInfo(k).icon} ${topicLabel(k)}`).join(", ");
  const type = s.ctype === "all" ? t("allTypes") : s.ctype === "scelta" ? t("typeScelta") : t("typeAperta");
  return `<p class="summary">${mode} · ${s.levels.join(" ")} · ${topic} · ${type} · ${s.perPlayer} ${s.mode === "turni" ? "/👤" : "🃏"}</p>`;
}

function lobbyView(st) {
  const url = joinUrl(st.code);
  return `
    ${header()}
    <main class="room">
      <h2 class="room-title">${t("lobby")}</h2>
      <div class="code-box">
        <div class="qr">${qrSvg(url)}</div>
        <div><p class="small">${t("shareCode")}</p><p class="big-code">${st.code}</p>
          <button class="btn small-btn" data-action="copy-link" data-url="${esc(url)}">${t("copyLink")}</button></div>
      </div>
      ${settingsSummary(st.settings)}
      <h2 class="sub">${t("players")} (${st.players.length})</h2>
      ${playerList(st, false)}
      <div class="form-foot">
        ${sess.isHost ? `<button class="btn primary" data-action="start-game">${t("startGame")}</button>` : `<p class="wait">⏳ ${t("waitHost")}</p>`}
        <button class="btn ghost" data-action="exit">${t("exit")}</button>
      </div>
    </main>`;
}

function roomCard(st) {
  const r = st.round, c = r.card;
  const meId = net.me.id;
  const speaker = st.players.find((p) => p.id === r.speakerId) || { name: "?" };
  const mySpeak = r.speakerId === meId;
  const reveal = r.phase === "reveal";

  let banner, front = cardMeta(c);
  if (c.type === "scelta") {
    const canAnswer = r.phase === "question" && (r.everyone ? !r.answers[meId] : mySpeak);
    const mine = r.answers[meId];
    banner = r.everyone ? `⚡ ${t("everyone")}` : mySpeak ? `🎯 ${t("yourTurn")}` : `👀 ${t("watch")} <strong>${esc(speaker.name)}</strong>`;
    const opts = r.order.map((i) => {
      let cls = "opt";
      if (reveal) cls += i === c.answer ? " right" : (mine && mine.opt === i) || (!r.everyone && r.answers[r.speakerId]?.opt === i) ? " wrong" : " dim";
      else if (mine && mine.opt === i) cls += " picked";
      return `<button class="${cls}" data-opt="${i}" ${canAnswer ? "" : "disabled"}>${esc(c.options[i])}</button>`;
    }).join("");
    front += `<p class="kind">${t("scelta")}</p><p class="q">${esc(c.q)}${sayBtn(c.q)}</p>${tr(c, "q")}`;
    if (r.everyone && r.phase === "question") front += `<div class="timer"><div class="timer-bar" data-deadline="${r.deadline}"></div></div>`;
    front += `<div class="opts">${opts}</div>`;
    if (r.everyone && mine && r.phase === "question") front += `<p class="hint ok-hint">✓ ${t("answered")} ${t("waiting")}</p>`;
  } else {
    banner = mySpeak ? `🎤 ${t("yourTurn")}` : `👂 ${t("listen")} <strong>${esc(speaker.name)}</strong>`;
    front += `<p class="kind">💬 ${t("aperta")}</p><div class="big-q"><p class="q">${esc(c.q)}${sayBtn(c.q)}</p>${tr(c, "q")}</div>`;
    const othersVote = st.players.length > 1;
    const iVote = othersVote ? !mySpeak : true;
    if (r.phase === "question") {
      front += mySpeak ? `<p class="hint">${t("speakNow")}</p><button class="btn primary" data-act="spoken">${t("doneSpeaking")}</button>`
        : `<p class="hint">${t("listen")} ${esc(speaker.name)}…</p>${sess.isHost ? `<button class="btn ghost-dark" data-act="spoken">${t("doneSpeaking")}</button>` : ""}`;
    } else if (r.phase === "vote") {
      if (iVote && r.votes[meId] === undefined) {
        front += `${c.spunti ? `<p class="label">${t("spunti")}</p><p class="spunti sm">${esc(c.spunti)}${sayBtn(c.spunti)}</p>${tr(c, "a")}` : ""}
          <p class="label mid">${t("voteNow")}</p>
          <div class="votes"><button class="btn vote up" data-vote="1">👍 ${t("good")}</button><button class="btn vote down" data-vote="0">👎 ${t("bad")}</button></div>`;
      } else {
        const total = othersVote ? st.players.length - 1 : 1;
        front += `<p class="hint">🗳️ ${iVote ? t("voted") : t("waitVotes")} (${Object.keys(r.votes).length}/${total})</p>`;
        if (sess.isHost) front += `<button class="btn ghost-dark" data-act="closeVote">${t("closeVote")}</button>`;
      }
    }
  }

  // Verso (resultado)
  let back = "";
  if (reveal) {
    const gainedLines = Object.entries(r.gained).map(([id, g]) => {
      const p = st.players.find((x) => x.id === id);
      return p ? `<li><span>${esc(p.name)}</span><strong>+${g}</strong></li>` : "";
    }).join("");
    if (c.type === "scelta") {
      const myGain = r.gained[meId];
      const head = r.everyone
        ? (myGain ? `<div class="verdict ok">✓ ${t("correct")} +${myGain}</div>` : r.answers[meId] ? `<div class="verdict ko">✗ ${t("wrong")}</div>` : `<div class="verdict ko">⏰ ${t("timeUp")}</div>`)
        : `${mySpeak ? "" : `<p class="who">${esc(speaker.name)}</p>`}${r.gained[r.speakerId] ? `<div class="verdict ok">✓ ${t("correct")}</div>` : `<div class="verdict ko">✗ ${t("wrong")}</div>`}`;
      back = `${head}<p class="label">${t("answerWas")}</p>${fullSentence(c)}${c.why ? `<p class="why">${esc(c.why)}</p>` : ""}`;
    } else {
      back = `<p class="q-small">${esc(c.q)}${sayBtn(c.q)}</p>${tr(c, "q")}<div class="verdict ${r.approved ? "ok" : "ko"}">${r.approved ? `👍 ${t("approved")}` : `👎 ${t("rejected")}`}</div>
        ${c.spunti ? `<p class="label">${t("spunti")}</p><p class="spunti sm">${esc(c.spunti)}${sayBtn(c.spunti)}</p>${tr(c, "a")}` : ""}`;
    }
    back += gainedLines ? `<ul class="gains">${gainedLines}</ul>` : c.type === "scelta" && r.everyone ? `<p class="hint">${t("nobody")}</p>` : "";
    back += sess.isHost || mySpeak ? `<button class="btn primary" data-act="next">${st.roundNo >= st.totalRounds ? `🏁 ${t("final")}` : t("nextCard")}</button>` : `<p class="hint">⏳ ${t("waitNext")}</p>`;
  }

  const key = `${st.code}-${st.roundNo}`;
  return `
    <p class="banner">${banner}</p>
    <div class="stage"><div class="card" data-flip="${reveal ? key : ""}">
      <div class="face front">${front}</div><div class="face back">${back}</div>
    </div>${reveal ? flipToggleBtn() : ""}</div>`;
}

function gameView(st) {
  const me = st.players.find((p) => p.id === net.me.id);
  return `
    ${header()}
    <main class="play">
      <div class="scorebar"><span>${t("round")} ${st.roundNo} ${t("of")} ${st.totalRounds}</span><span class="code-tag">${st.code}</span><span class="score">⭐ ${me ? me.score : 0}</span></div>
      ${roomCard(st)}
      <details class="board"><summary>🏆 ${t("players")}</summary>${playerList(st, true)}</details>
      ${sess.isHost && st.round.phase !== "reveal" ? `<button class="link skip" data-act="skip">${t("skip")} ↷</button>` : ""}
    </main>`;
}

function endView(st) {
  const ranked = st.players.slice().sort((a, b) => b.score - a.score);
  const medal = ["🥇", "🥈", "🥉"];
  const podium = ranked.slice(0, 3).map((p, i) => `<div class="pod p${i + 1}"><span class="medal">${medal[i]}</span><span class="pod-name">${esc(p.name)}</span><span class="pod-score">${p.score}</span></div>`);
  const order = [podium[1], podium[0], podium[2]].filter(Boolean).join("");
  return `
    ${header()}
    <main class="room">
      <h2 class="room-title">${t("final")}</h2>
      <div class="podium">${order}</div>
      ${playerList(st, true)}
      <div class="form-foot">
        ${sess.isHost ? `<button class="btn primary" data-action="new-game">${t("newGame")}</button>` : ""}
        <button class="btn ghost" data-action="exit">${t("exit")}</button>
      </div>
    </main>`;
}

function roomView() {
  const st = sess.st;
  if (!st) return `${header()}<main class="center"><div class="note"><div class="big spin">🂠</div><p>${t("connecting")}</p><button class="btn ghost" data-action="exit">${t("exit")}</button></div></main>`;
  if (st.status === "lobby") return lobbyView(st);
  if (st.status === "end") return endView(st);
  return gameView(st);
}

// ───────── Propor carta ─────────
function proposeView() {
  const p = ui.prop;
  if (p.sent) return `${header()}<main class="center"><div class="note"><div class="big">📬</div><p>${t("sent")}</p>
    <button class="btn primary" data-action="prop-again">${t("proposeCard")}</button><button class="btn ghost" data-go="home">${t("back")}</button></div></main>`;
  const optRows = [0, 1, 2, 3].map((i) => `
    <div class="opt-row"><button class="radio ${p.answer === i ? "on" : ""}" data-chip="panswer" data-value="${i}" aria-label="${i + 1}"></button>
    <input id="popt${i}" class="input" maxlength="120" placeholder="${i + 1}"></div>`).join("");
  return `
    ${header()}
    <main class="form">
      <h2 class="room-title">${t("proposeTitle")}</h2>
      <p class="small">${t("proposeNote")}</p>
      <section><h2>${t("level")}</h2><div class="chips">${LEVELS.map((l) => chip("plevel", l, l, p.level === l)).join("")}</div></section>
      <section><h2>${t("topic")}</h2><div class="chips">${topicChips("ptopic", p.topic, false)}</div></section>
      <section><h2>${t("type")}</h2><div class="chips">${chip("ptype", "scelta", `🔘 ${t("typeScelta")}`, p.type === "scelta")}${chip("ptype", "aperta", `💬 ${t("typeAperta")}`, p.type === "aperta")}</div></section>
      <section><h2>${t("question")}</h2><textarea id="pq" class="input" rows="2" maxlength="300"></textarea></section>
      ${p.type === "scelta"
        ? `<section><h2>${t("options")}</h2>${optRows}</section><section><h2>${t("why")}</h2><textarea id="pwhy" class="input" rows="2" maxlength="400"></textarea></section>`
        : `<section><h2>${t("spuntiField")}</h2><textarea id="pspunti" class="input" rows="3" maxlength="400"></textarea></section>`}
      <section><h2>${t("author")}</h2><input id="pauthor" class="input" maxlength="40" value="${esc(net.me.name)}"></section>
      <div class="form-foot">${errorBox()}
        <button class="btn primary" data-action="prop-send" ${ui.busy ? "disabled" : ""}>${t("send")}</button>
        <button class="btn ghost" data-go="home">${t("back")}</button></div>
    </main>`;
}

// Guarda o que já foi digitado quando a tela é redesenhada
function keepInputs(fn) {
  const ids = ["pq", "pwhy", "pspunti", "pauthor", "popt0", "popt1", "popt2", "popt3", "pname", "pcode"];
  const saved = {};
  ids.forEach((id) => { const el = document.getElementById(id); if (el) saved[id] = el.value; });
  fn();
  ids.forEach((id) => { const el = document.getElementById(id); if (el && saved[id] !== undefined) el.value = saved[id]; });
}

async function sendProposal() {
  const p = ui.prop;
  const q = val("pq");
  const card = { level: p.level, topic: p.topic, type: p.type, q, author: val("pauthor") || null };
  if (p.type === "scelta") {
    const options = [0, 1, 2, 3].map((i) => val("popt" + i));
    if (q.length < 5 || options.some((o) => !o)) { ui.error = t("fillAll"); return keepInputs(render); }
    Object.assign(card, { options, answer: p.answer, why: val("pwhy") || null });
  } else {
    if (q.length < 5) { ui.error = t("fillAll"); return keepInputs(render); }
    card.spunti = val("pspunti") || null;
  }
  ui.error = ""; ui.busy = true; keepInputs(render);
  const { error } = await net.proposeCard(card);
  ui.busy = false;
  if (error) { ui.error = error; return keepInputs(render); }
  p.sent = true; render();
}

// ───────── Administrador (#admin) ─────────
function adminView() {
  const a = ui.admin;
  if (!a.session) return `${header()}<main class="form"><h2 class="room-title">Admin</h2>
    <section><h2>E-mail</h2><input id="aemail" class="input" type="email" autocomplete="username"></section>
    <section><h2>Password</h2><input id="apass" class="input" type="password" autocomplete="current-password"></section>
    <div class="form-foot">${errorBox()}<button class="btn primary" data-action="admin-login">Login</button><button class="btn ghost" data-go="home">${t("back")}</button></div></main>`;
  const items = a.list.map((c) => `
    <article class="admin-card">
      <div class="meta"><span class="lvl lvl-${c.level}">${c.level}</span><span>${topicInfo(c.topic).icon} ${esc(topicLabel(c.topic))}</span><span>${c.type === "scelta" ? "🔘" : "💬"}</span></div>
      <p class="q">${esc(c.q)}</p>
      ${c.type === "scelta" ? `<ol class="aopts">${(c.options || []).map((o, i) => `<li class="${i === c.answer ? "right" : ""}">${esc(o)}</li>`).join("")}</ol>${c.why ? `<p class="why">${esc(c.why)}</p>` : ""}` : `<p class="spunti sm">${esc(c.spunti || "—")}</p>`}
      <p class="small dark">✍️ ${esc(c.author || "—")} · ${new Date(c.created_at).toLocaleDateString()}</p>
      <div class="votes">
        ${a.tab !== "approved" ? `<button class="btn vote up" data-admin="approved" data-id="${c.id}">✓ Approva</button>` : ""}
        ${a.tab !== "rejected" ? `<button class="btn vote down" data-admin="rejected" data-id="${c.id}">✗ Rifiuta</button>` : ""}
      </div>
    </article>`).join("");
  return `${header()}<main class="form"><h2 class="room-title">Admin</h2>
    <div class="chips">${["pending", "approved", "rejected"].map((s) => chip("atab", s, { pending: "⏳ In attesa", approved: "✓ Approvate", rejected: "✗ Rifiutate" }[s], a.tab === s)).join("")}</div>
    ${a.loading ? `<p class="hint">…</p>` : items || `<p class="hint">—</p>`}
    <div class="form-foot"><button class="btn ghost" data-action="admin-logout">Logout</button></div></main>`;
}

async function adminLoad() {
  ui.admin.loading = true; render();
  try { ui.admin.list = await net.adminList(ui.admin.tab); } catch (e) { ui.error = e.message; }
  ui.admin.loading = false; render();
}

// ───────── Render ─────────
function render() {
  const views = { home: homeView, soon: soonView, setup: setupView, play: playView, create: createView, join: joinView, room: roomView, propose: proposeView, admin: adminView };
  const keepScroll = ui.screen === "room" || ui.screen === "admin";
  const y = window.scrollY;
  app.innerHTML = (views[ui.screen] || homeView)();
  document.documentElement.lang = getLang() === "pt" ? "pt-BR" : "it";
  if (keepScroll) window.scrollTo(0, y);
  const card = app.querySelector(".card[data-flip]");
  if (card && card.dataset.flip) {
    const k = card.dataset.flip;
    if (sess.flipKey === k) { card.classList.add("instant"); if (ui.peekKey !== k) card.classList.add("flipped"); }
    else { sess.flipKey = k; ui.peekKey = null; requestAnimationFrame(() => requestAnimationFrame(() => card.classList.add("flipped"))); }
  }
  tickTimer();
}

// Desvirar a carta para rever a pergunta (botão ou deslizar o dedo)
function flipToggleBtn() {
  return `<button class="flip-toggle" data-action="toggle-flip" aria-label="${t("turnCard")}">⟲ <span>${t("turnCard")}</span></button>`;
}
function toggleFlip() {
  const card = app.querySelector(".card[data-flip]");
  const k = card && card.dataset.flip;
  if (!k) return;
  ui.peekKey = ui.peekKey === k ? null : k;
  card.classList.remove("instant");
  card.classList.toggle("flipped", ui.peekKey !== k);
}
let touch = null;
app.addEventListener("touchstart", (e) => {
  if (!e.target.closest(".card")) return;
  const p = e.touches[0]; touch = { x: p.clientX, y: p.clientY };
}, { passive: true });
app.addEventListener("touchend", (e) => {
  if (!touch) return;
  const p = e.changedTouches[0], dx = p.clientX - touch.x, dy = p.clientY - touch.y;
  touch = null;
  if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.5) toggleFlip();
}, { passive: true });

function tickTimer() {
  const bar = app.querySelector(".timer-bar");
  if (!bar) return;
  const deadline = Number(bar.dataset.deadline) + sess.offset;
  const left = Math.max(0, deadline - Date.now());
  bar.style.width = (100 * left / TIME_LIMIT) + "%";
  bar.classList.toggle("low", left < 5000);
}
setInterval(tickTimer, 200);

// Toque num assunto: se todos estavam ligados, fica só ele; senão liga/desliga
function multiTopic(set, v) {
  const all = set.size === TOPIC_KEYS.length;
  if (v === "__all") { TOPIC_KEYS.forEach((k) => set.add(k)); return; }
  if (all) { set.clear(); set.add(v); return; }
  if (set.has(v)) { if (set.size > 1) set.delete(v); else TOPIC_KEYS.forEach((k) => set.add(k)); }
  else set.add(v);
}

// ───────── Eventos ─────────
app.addEventListener("input", (e) => {
  if (e.target.id === "pcode") e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4);
});

app.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  if (e.target.id === "pcode" || (ui.screen === "join" && e.target.id === "pname")) doJoin();
});

app.addEventListener("click", async (e) => {
  const el = e.target.closest("button");
  if (!el || el.disabled) return;
  const d = el.dataset;

  if (d.lang) { setLang(d.lang); return keepInputs(render); }
  if (d.say !== undefined) { e.stopPropagation(); return speak(d.say, el); }
  if (d.action === "slow") { ui.slow = !ui.slow; try { localStorage.setItem("gdc-slow", ui.slow ? "1" : ""); } catch (_) {} return render(); }
  if (d.go) {
    if (ui.screen === "room") leaveRoom();
    if (ui.screen === "admin") history.replaceState(null, "", location.pathname + location.search);
    ui.error = ""; ui.screen = d.go; return render();
  }

  if (d.chip) {
    const v = d.value;
    const toggle = (set) => { if (set.has(v)) { if (set.size > 1) set.delete(v); } else set.add(v); };
    switch (d.chip) {
      case "level": toggle(ui.filters.levels); break;
      case "topic": multiTopic(ui.filters.topics, v); break;
      case "type": ui.filters.type = v; break;
      case "cmode": ui.create.mode = v; ui.create.perPlayer = v === "turni" ? 5 : 10; break;
      case "clevel": toggle(ui.create.levels); break;
      case "ctopic": multiTopic(ui.create.topics, v); break;
      case "ctype": ui.create.ctype = v; break;
      case "cper": ui.create.perPlayer = Number(v); break;
      case "plevel": ui.prop.level = v; break;
      case "ptopic": ui.prop.topic = v; break;
      case "ptype": ui.prop.type = v; break;
      case "panswer": ui.prop.answer = Number(v); break;
      case "atab": ui.admin.tab = v; return adminLoad();
    }
    return keepInputs(render);
  }

  // treino
  if (d.action === "practice-start") { practiceStart(); return render(); }
  if (d.popt !== undefined && ui.phase === "front") {
    const c = ui.deck[ui.pos];
    ui.chosen = Number(d.popt);
    if (ui.chosen === c.answer) ui.score += POINTS[c.level];
    ui.phase = "chosen"; render();
    setTimeout(() => { ui.phase = "back"; render(); }, 900);
    return;
  }
  if (d.action === "practice-flip") { ui.phase = "back"; ui.peekKey = null; return render(); }
  if (d.action === "toggle-flip") return toggleFlip();
  if (d.pvote !== undefined) { if (d.pvote === "1") ui.score += POINTS[ui.deck[ui.pos].level]; ui.pos++; practicePrepare(); return render(); }
  if (d.action === "practice-next") { ui.pos++; practicePrepare(); return render(); }

  // roda
  if (d.action === "create") return doCreate();
  if (d.action === "join") return doJoin();
  if (d.action === "copy-link") {
    try { await navigator.clipboard.writeText(d.url); el.textContent = t("copied"); } catch (_) { el.textContent = d.url; }
    return;
  }
  if (d.action === "start-game" && sess.isHost) { startGame(sess.st, pool); return hostCommit(); }
  if (d.action === "new-game" && sess.isHost) { sess.st.status = "lobby"; sess.st.round = null; sess.st.players.forEach((p) => (p.score = 0)); return hostCommit(); }
  if (d.action === "exit") { leaveRoom(); ui.screen = "home"; try { history.replaceState(null, "", location.pathname + (new URLSearchParams(location.search).has("local") ? "?local=1" : "")); } catch (_) {} return render(); }
  if (d.opt !== undefined) return act({ type: "answer", opt: Number(d.opt) });
  if (d.vote !== undefined) return act({ type: "vote", v: d.vote === "1" });
  if (d.act) return act({ type: d.act });

  // propor
  if (d.action === "prop-send") return sendProposal();
  if (d.action === "prop-again") { ui.prop.sent = false; return render(); }

  // admin
  if (d.action === "admin-login") {
    const err = await net.adminSignIn(val("aemail"), val("apass"));
    if (err) { ui.error = err; return render(); }
    ui.error = ""; ui.admin.session = await net.adminSession(); return adminLoad();
  }
  if (d.action === "admin-logout") { await net.adminSignOut(); ui.admin.session = null; return render(); }
  if (d.admin) {
    const err = await net.adminSetStatus(Number(d.id), d.admin);
    if (err) { ui.error = err; return render(); }
    return adminLoad();
  }
});

// ───────── Início ─────────
async function boot() {
  if (location.hash === "#admin" && multiplayerReady()) {
    ui.screen = "admin";
    ui.admin.session = await net.adminSession();
    if (ui.admin.session) return adminLoad();
    return render();
  }
  if (ui.joinCode.length === 4 && multiplayerReady()) {
    ui.screen = "join";
    render();
    if (net.me.name) doJoin(ui.joinCode); // já tem nome: entra direto pelo link/QR
    return;
  }
  render();
}
boot();

// PWA (ignorado na pré-visualização)
if ("serviceWorker" in navigator && location.protocol === "https:" && !/claude\.ai|claudeusercontent/.test(location.hostname)) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}
