// Motor da partida. Só o celular do anfitrião executa estas funções;
// os outros recebem o estado pronto e enviam ações.
import { POINTS } from "./cards.js";

export const TIME_LIMIT = 20000; // modo "todos juntos", cartas com opções

const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};

export function createState(code, settings, host) {
  return {
    code,
    hostId: host.id,
    settings, // { mode: "turni"|"insieme", levels: [], topics: "all" | [...], ctype, perPlayer }
    status: "lobby",
    players: [{ id: host.id, name: host.name, score: 0 }],
    deck: [],
    roundNo: 0,
    totalRounds: 0,
    round: null,
    rev: 0,
  };
}

export function filterPool(pool, s) {
  const topics = s.topics || (s.topic && s.topic !== "random" ? [s.topic] : "all");
  return pool.filter((c) =>
    s.levels.includes(c.level) &&
    (topics === "all" || topics.includes(c.topic)) &&
    (s.ctype === "all" || c.type === s.ctype));
}

function addPlayer(st, id, name) {
  const p = st.players.find((x) => x.id === id);
  if (p) { p.name = name || p.name; return; }
  st.players.push({ id, name: (name || "?").slice(0, 20), score: 0 });
}

export function startGame(st, pool) {
  const cards = shuffle(filterPool(pool, st.settings));
  const n = st.players.length;
  const wanted = st.settings.mode === "turni" ? st.settings.perPlayer * n : st.settings.perPlayer;
  st.totalRounds = Math.min(wanted, cards.length);
  st.deck = cards.slice(0, st.totalRounds);
  st.players.forEach((p) => (p.score = 0));
  st.roundNo = 0;
  st.status = "playing";
  nextRound(st);
}

function nextRound(st) {
  if (st.roundNo >= st.totalRounds) { st.status = "end"; st.round = null; return; }
  const card = st.deck[st.roundNo];
  const speaker = st.players[st.roundNo % st.players.length];
  const timed = st.settings.mode === "insieme" && card.type === "scelta";
  st.roundNo++;
  st.round = {
    card,
    order: card.type === "scelta" ? shuffle([0, 1, 2, 3]) : [],
    speakerId: speaker.id,
    everyone: timed,          // todos respondem ao mesmo tempo
    phase: "question",        // question | vote | reveal
    startedAt: Date.now(),
    deadline: timed ? Date.now() + TIME_LIMIT : null,
    answers: {},              // id -> { opt, ms }
    votes: {},                // id -> 1 | 0
    gained: {},               // id -> pontos ganhos
    approved: null,           // carta aberta aprovada pela roda?
  };
}

const voters = (st) => {
  const r = st.round;
  const others = st.players.filter((p) => p.id !== r.speakerId);
  return others.length ? others : st.players; // jogando sozinho, você se avalia
};

function reveal(st) {
  const r = st.round;
  const base = POINTS[r.card.level] || 1;
  r.phase = "reveal";
  if (r.card.type === "scelta") {
    if (r.everyone) {
      for (const [id, a] of Object.entries(r.answers)) {
        if (a.opt === r.card.answer) r.gained[id] = base + Math.round(base * Math.max(0, 1 - a.ms / TIME_LIMIT));
      }
    } else {
      const a = r.answers[r.speakerId];
      if (a && a.opt === r.card.answer) r.gained[r.speakerId] = base;
    }
  } else {
    const vs = voters(st);
    const ups = vs.filter((p) => r.votes[p.id] === 1).length;
    const cast = vs.filter((p) => r.votes[p.id] !== undefined).length;
    r.approved = cast > 0 && ups * 2 >= cast; // empate conta a favor
    if (r.approved) r.gained[r.speakerId] = base;
  }
  for (const [id, g] of Object.entries(r.gained)) {
    const p = st.players.find((x) => x.id === id);
    if (p) p.score += g;
  }
}

// Retorna true se o estado mudou.
export function applyAction(st, from, a) {
  const r = st.round;
  const isHost = from === st.hostId;
  switch (a.type) {
    case "join":
      addPlayer(st, from, a.name);
      return true;
    case "leave":
      if (st.status === "lobby" && from !== st.hostId) { st.players = st.players.filter((p) => p.id !== from); return true; }
      return false;
    case "answer": {
      if (!r || r.phase !== "question" || r.card.type !== "scelta") return false;
      if (!st.players.some((p) => p.id === from)) return false;
      if (r.everyone) {
        if (r.answers[from]) return false;
        r.answers[from] = { opt: a.opt, ms: Date.now() - r.startedAt };
        if (st.players.every((p) => r.answers[p.id])) reveal(st);
      } else {
        if (from !== r.speakerId) return false;
        r.answers[from] = { opt: a.opt, ms: Date.now() - r.startedAt };
        reveal(st);
      }
      return true;
    }
    case "spoken":
      if (!r || r.card.type !== "aperta" || r.phase !== "question") return false;
      if (from !== r.speakerId && !isHost) return false;
      r.phase = "vote";
      return true;
    case "vote": {
      if (!r || r.phase !== "vote") return false;
      if (!voters(st).some((p) => p.id === from)) return false;
      r.votes[from] = a.v ? 1 : 0;
      if (voters(st).every((p) => r.votes[p.id] !== undefined)) reveal(st);
      return true;
    }
    case "closeVote":
      if (!r || r.phase !== "vote" || !isHost) return false;
      reveal(st);
      return true;
    case "timeout":
      if (!r || r.phase !== "question" || !r.everyone || !isHost) return false;
      reveal(st);
      return true;
    case "next":
      if (!r || r.phase !== "reveal") return false;
      if (!isHost && from !== r.speakerId) return false;
      nextRound(st);
      return true;
    case "skip": // o anfitrião pula uma carta travada
      if (!r || !isHost) return false;
      nextRound(st);
      return true;
    case "start":
      return false; // tratado no app (precisa do baralho)
    default:
      return false;
  }
}
