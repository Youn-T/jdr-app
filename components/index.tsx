"use client";
import React, { useEffect, useState, useRef, useCallback } from "react";

/* ============================================================
   LE GRIMOIRE DES HÉROS — fiches de personnage JDR multijoueur
   ============================================================ */

const STATS = [
  { key: "force", label: "Force", abbr: "FOR", glyph: "⚔" },
  { key: "sante", label: "Santé", abbr: "SAN", glyph: "♥" },
  { key: "agilite", label: "Agilité", abbr: "AGI", glyph: "☾" },
  { key: "savoirFaire", label: "Savoir-faire", abbr: "SAV", glyph: "✎" },
  { key: "sagesse", label: "Sagesse", abbr: "SAG", glyph: "☉" },
  { key: "social", label: "Social", abbr: "SOC", glyph: "♜" },
];

const FATIGUE_LEVELS = [
  { key: "forme", label: "En pleine forme", short: "Repos", desc: "Aucun malus." },
  { key: "leger", label: "Légèrement fatigué", short: "Las", desc: "-1 sur les stats déjà négatives." },
  { key: "fatigue", label: "Fatigué", short: "Fourbu", desc: "-1 sur toutes les stats." },
  { key: "epuise", label: "Épuisé", short: "Exsangue", desc: "-2 sur toutes les stats." },
];

const ROOM_WORDS = ["CORBEAU", "LOUP", "DRAGON", "GRIFFON", "SPECTRE", "GOBELIN", "FAUCON", "OGRE", "SANGLIER", "HIBOU", "SORCIER", "TEMPLIER"];
const PEER_SCRIPT = "https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.5.2/peerjs.min.js";

const uid = (p = "id") => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const generateRoomCode = () => {
  const w = ROOM_WORDS[Math.floor(Math.random() * ROOM_WORDS.length)];
  const n = Math.floor(100 + Math.random() * 900);
  return `${w}-${n}`;
};

const blankCharacter = () => ({
  id: uid("h"),
  playerName: "",
  charName: "Sans-Nom",
  race: "",
  stats: { force: 0, sante: 0, agilite: 0, savoirFaire: 0, sagesse: 0, social: 0 },
  hpCurrent: 5,
  inventory: [],
  weapon: "",
  story: "",
  fatigue: "forme",
  malus: [],
  ownerPeerId: null,
  connected: false,
});

/* migrate old save shapes (number malus, string inventory) to the new ones */
function normalizeCharacter(raw) {
  let malus = raw.malus;
  if (typeof malus === "number") malus = malus > 0 ? [{ id: uid("m"), label: "Malus", value: malus }] : [];
  if (!Array.isArray(malus)) malus = [];
  let inventory = raw.inventory;
  if (Array.isArray(inventory) && inventory.length && typeof inventory[0] === "string") {
    inventory = inventory.map((name) => ({ id: uid("i"), name, qty: 1 }));
  }
  if (!Array.isArray(inventory)) inventory = [];
  return { ...blankCharacter(), ...raw, malus, inventory, ownerPeerId: raw.ownerPeerId || null, connected: !!raw.connected };
}

function totalMalus(character) {
  return (character.malus || []).reduce((s, m) => s + (Number(m.value) || 0), 0);
}

function effectiveStat(base, fatigueKey) {
  if (fatigueKey === "leger") return base < 0 ? base - 1 : base;
  if (fatigueKey === "fatigue") return base - 1;
  if (fatigueKey === "epuise") return base - 2;
  return base;
}

function maxHp(character) {
  return 5 + character.stats.sante;
}
function fmtMod(n) {
  return n >= 0 ? `+${n}` : `${n}`;
}
function actorLabel(character) {
  return (character.playerName && character.playerName.trim()) || character.charName || "Anonyme";
}

/* ============================================================
   PeerJS loader
   ============================================================ */
function usePeerJsReady() {
  const [ready, setReady] = useState(typeof window !== "undefined" && !!window.Peer ? true : false);
  useEffect(() => {
    if (window.Peer) {
      setReady(true);
      return;
    }
    let existing = document.querySelector('script[data-grimoire-peerjs]');
    if (!existing) {
      existing = document.createElement("script");
      existing.src = PEER_SCRIPT;
      existing.async = true;
      existing.dataset.grimoirePeerjs = "1";
      document.head.appendChild(existing);
    }
    const onLoad = () => setReady(true);
    const onErr = () => setReady("error");
    existing.addEventListener("load", onLoad);
    existing.addEventListener("error", onErr);
    if (window.Peer) setReady(true);
    return () => {
      existing.removeEventListener("load", onLoad);
      existing.removeEventListener("error", onErr);
    };
  }, []);
  return ready;
}

/* ---------- grain / parchment texture overlay ---------- */
function GrainOverlay() {
  return (
    <>
      <svg style={{ position: "absolute", width: 0, height: 0 }}>
        <filter id="grimoire-grain">
          <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" stitchTiles="stitch" result="noise" />
          <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.55 0" />
        </filter>
      </svg>
      <div style={{ position: "fixed", inset: 0, pointerEvents: "none", filter: "url(#grimoire-grain)", mixBlendMode: "multiply", opacity: 0.5, zIndex: 200 }} />
    </>
  );
}

function Corner({ rot = 0 }) {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" style={{ position: "absolute", transform: `rotate(${rot}deg)`, opacity: 0.75 }}>
      <path d="M2 2 C 2 14, 6 26, 26 32 M2 2 C 14 2, 26 6, 32 26 M2 2 L 11 2 M2 2 L 2 11" fill="none" stroke="var(--gold)" strokeWidth="1.4" />
      <circle cx="2" cy="2" r="2.6" fill="var(--gold)" />
    </svg>
  );
}

function OrnateFrame({ children, style }) {
  return (
    <div className="ornate-frame" style={style}>
      <div className="corner tl"><Corner rot={0} /></div>
      <div className="corner tr"><Corner rot={90} /></div>
      <div className="corner br"><Corner rot={180} /></div>
      <div className="corner bl"><Corner rot={270} /></div>
      {children}
    </div>
  );
}

function D20Sigil({ size = 46, tumbling = false, seed = 0 }) {
  const spin = `${180 + (seed % 5) * 137}deg`;
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" className={tumbling ? "d20-tumble" : ""} style={{ "--end-spin": spin }}>
      <defs>
        <linearGradient id={`face-a-${seed}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#e9c973" />
          <stop offset="100%" stopColor="#a9791f" />
        </linearGradient>
        <linearGradient id={`face-b-${seed}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#c79a35" />
          <stop offset="100%" stopColor="#7a5615" />
        </linearGradient>
      </defs>
      <polygon points="50,4 90,27 90,73 50,96 10,73 10,27" fill="#241a10" stroke="#3a2a17" strokeWidth="1.5" />
      <polygon points="50,4 90,27 50,50" fill={`url(#face-a-${seed})`} />
      <polygon points="90,27 90,73 50,50" fill={`url(#face-b-${seed})`} />
      <polygon points="90,73 50,96 50,50" fill={`url(#face-a-${seed})`} opacity="0.9" />
      <polygon points="50,96 10,73 50,50" fill={`url(#face-b-${seed})`} opacity="0.85" />
      <polygon points="10,73 10,27 50,50" fill={`url(#face-a-${seed})`} opacity="0.8" />
      <polygon points="10,27 50,4 50,50" fill={`url(#face-b-${seed})`} opacity="0.95" />
      <polygon points="50,4 90,27 90,73 50,96 10,73 10,27" fill="none" stroke="#1a1108" strokeWidth="1" />
    </svg>
  );
}

function HpTrack({ current, max, onChange }) {
  const pips = Array.from({ length: Math.max(max, 0) });
  return (
    <div className="hp-track">
      {pips.length === 0 && <span className="hp-empty">— aucune vitalité —</span>}
      {pips.map((_, i) => {
        const filled = i < current;
        return (
          <button key={i} className={`hp-pip ${filled ? "filled" : ""}`} title={`${i + 1} / ${max}`} onClick={() => onChange(i + 1 === current ? i : i + 1)}>♥</button>
        );
      })}
    </div>
  );
}

function StatDial({ stat, value, onChange, effective, fatigueActive }) {
  return (
    <div className="stat-dial">
      <div className="stat-glyph">{stat.glyph}</div>
      <div className="stat-name">{stat.label}</div>
      <div className="stat-controls">
        <button className="rune-btn" onClick={() => onChange(Math.max(-3, value - 1))}>−</button>
        <div className={`stat-value ${value > 0 ? "pos" : value < 0 ? "neg" : ""}`}>{fmtMod(value)}</div>
        <button className="rune-btn" onClick={() => onChange(Math.min(3, value + 1))}>+</button>
      </div>
      {fatigueActive && effective !== value && <div className="stat-effective">jet : {fmtMod(effective)}</div>}
    </div>
  );
}

/* ---------- named malus list ---------- */
function MalusList({ malus, onChange }) {
  const [name, setName] = useState("");
  const add = () => {
    const label = name.trim() || "Malus";
    onChange([...malus, { id: uid("m"), label, value: 1 }]);
    setName("");
  };
  const setVal = (id, v) => onChange(malus.map((m) => (m.id === id ? { ...m, value: Math.max(0, v) } : m)));
  const remove = (id) => onChange(malus.filter((m) => m.id !== id));
  const total = malus.reduce((s, m) => s + m.value, 0);

  return (
    <div>
      <div className="malus-total">Total au jet : <span>−{total}</span></div>
      <div className="malus-list">
        {malus.length === 0 && <div className="inv-empty">Aucun malus particulier.</div>}
        {malus.map((m) => (
          <div className="malus-row-item" key={m.id}>
            <span className="malus-label">{m.label}</span>
            <div className="qty-controls">
              <button className="rune-btn tiny" onClick={() => setVal(m.id, m.value - 1)}>−</button>
              <span className="qty-value">{m.value}</span>
              <button className="rune-btn tiny" onClick={() => setVal(m.id, m.value + 1)}>+</button>
            </div>
            <button className="inv-remove" onClick={() => remove(m.id)} title="Lever ce malus">✕</button>
          </div>
        ))}
      </div>
      <div className="inv-add-row">
        <input className="inv-add-input" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Ex : blessure au bras…" />
        <button className="seal-btn small" onClick={add}>Infliger</button>
      </div>
    </div>
  );
}

/* ---------- inventory with quantities ---------- */
function InventoryList({ inventory, onChange }) {
  const [name, setName] = useState("");
  const add = () => {
    const v = name.trim();
    if (!v) return;
    const existing = inventory.find((it) => it.name.trim().toLowerCase() === v.toLowerCase());
    if (existing) {
      onChange(inventory.map((it) => (it.id === existing.id ? { ...it, qty: it.qty + 1 } : it)));
    } else {
      onChange([...inventory, { id: uid("i"), name: v, qty: 1 }]);
    }
    setName("");
  };
  const setQty = (id, q) => onChange(inventory.map((it) => (it.id === id ? { ...it, qty: Math.max(0, q) } : it)));
  const remove = (id) => onChange(inventory.filter((it) => it.id !== id));

  return (
    <div>
      <div className="inventory-list">
        {inventory.length === 0 && <div className="inv-empty">La besace est vide.</div>}
        {inventory.map((it) => (
          <div className="inv-item" key={it.id}>
            <span className="inv-name">{it.name}</span>
            <div className="qty-controls">
              <button className="rune-btn tiny" onClick={() => setQty(it.id, it.qty - 1)}>−</button>
              <span className="qty-value">{it.qty}</span>
              <button className="rune-btn tiny" onClick={() => setQty(it.id, it.qty + 1)}>+</button>
            </div>
            <button className="inv-remove" onClick={() => remove(it.id)} title="Jeter l'objet">✕</button>
          </div>
        ))}
      </div>
      <div className="inv-add-row">
        <input className="inv-add-input" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Ajouter un objet…" />
        <button className="seal-btn small" onClick={add}>Ranger</button>
      </div>
    </div>
  );
}

/* ============================================================
   ROLL OVERLAY (shown identically to every connected screen)
   ============================================================ */
function RollOverlay({ roll, onClose }) {
  const [phase, setPhase] = useState("tumble");
  useEffect(() => {
    setPhase("tumble");
    const t = setTimeout(() => setPhase("settled"), 850);
    return () => clearTimeout(t);
  }, [roll]);

  if (!roll) return null;
  const { statLabel, mod, malus, total, fatigueLabel, natural, actor } = roll;
  const critGood = natural === 20;
  const critBad = natural === 1;

  return (
    <div className="overlay-backdrop" onClick={onClose}>
      <div className={`roll-card ${phase === "settled" ? "settled" : ""}`} onClick={(e) => e.stopPropagation()}>
        <div className="roll-actor">{actor}</div>
        <div className="roll-card-die">
          <D20Sigil size={110} tumbling={phase === "tumble"} seed={natural + total} />
          {phase === "settled" && <div className={`roll-number ${critGood ? "crit-good" : critBad ? "crit-bad" : ""}`}>{natural}</div>}
        </div>
        {phase === "settled" && (
          <>
            <div className="roll-stat-label">jet de {statLabel}</div>
            <div className="roll-breakdown">
              <span>dé {natural}</span>
              <span>{fmtMod(mod)} ({fatigueLabel})</span>
              {malus > 0 && <span>−{malus} malus</span>}
            </div>
            <div className="roll-total-line"><span className="roll-total">{total}</span></div>
            {critGood && <div className="crit-banner good">✦ Réussite éclatante ✦</div>}
            {critBad && <div className="crit-banner bad">✦ Échec critique ✦</div>}
            <button className="seal-btn small" onClick={onClose}>Refermer</button>
          </>
        )}
      </div>
    </div>
  );
}

/* ============================================================
   DICE BELT
   ============================================================ */
function DiceBelt({ character, onRoll }) {
  const tm = totalMalus(character);
  return (
    <div className="dice-belt">
      <div className="belt-strap" />
      <div className="belt-pendants">
        {STATS.map((s) => {
          const eff = effectiveStat(character.stats[s.key], character.fatigue) - tm;
          return (
            <button key={s.key} className="pendant" onClick={() => onRoll(s)} title={`Lancer ${s.label}`}>
              <D20Sigil size={34} seed={character.stats[s.key] + s.abbr.length} />
              <div className="pendant-label">{s.abbr}</div>
              <div className="pendant-mod">{fmtMod(eff)}</div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/* ============================================================
   CHARACTER SHEET  (used by both GM and players)
   ============================================================ */
function CharacterSheet({ character, onUpdate, onRoll, headerLeft, headerRight }) {
  const patch = (fields) => onUpdate(character.id, fields);
  const patchStat = (key, val) => patch({ stats: { ...character.stats, [key]: val } });
  const mx = maxHp(character);
  const tm = totalMalus(character);

  return (
    <div className="sheet-wrap">
      <div className="sheet-topbar">
        <div>{headerLeft}</div>
        <div>{headerRight}</div>
      </div>

      <OrnateFrame style={{ marginBottom: 18 }}>
        <div className="sheet-header">
          <div className="title-block">
            <input className="charname-input" value={character.charName} onChange={(e) => patch({ charName: e.target.value })} placeholder="Nom du héros" />
            <div className="subtitle-row">
              <input className="subtitle-input" value={character.race} onChange={(e) => patch({ race: e.target.value })} placeholder="Race / lignée" />
              <span className="dot">•</span>
              <input className="subtitle-input" value={character.playerName} onChange={(e) => patch({ playerName: e.target.value })} placeholder="Joué par" />
            </div>
          </div>
        </div>
        <div className="hp-section">
          <div className="section-label">Vitalité — {character.hpCurrent} / {mx}</div>
          <HpTrack current={character.hpCurrent} max={mx} onChange={(v) => patch({ hpCurrent: v })} />
        </div>
      </OrnateFrame>

      <OrnateFrame style={{ marginBottom: 18 }}>
        <div className="section-label">Les six vertus</div>
        <div className="stats-grid">
          {STATS.map((s) => (
            <StatDial
              key={s.key}
              stat={s}
              value={character.stats[s.key]}
              effective={effectiveStat(character.stats[s.key], character.fatigue) - tm}
              fatigueActive={character.fatigue !== "forme" || tm > 0}
              onChange={(v) => patchStat(s.key, v)}
            />
          ))}
        </div>
      </OrnateFrame>

      <div className="two-col">
        <OrnateFrame>
          <div className="section-label">État du corps</div>
          <div className="fatigue-row">
            {FATIGUE_LEVELS.map((f) => (
              <button key={f.key} className={`fatigue-chip ${character.fatigue === f.key ? "active" : ""}`} title={f.desc} onClick={() => patch({ fatigue: f.key })}>{f.short}</button>
            ))}
          </div>
          <div className="fatigue-desc">{FATIGUE_LEVELS.find((f) => f.key === character.fatigue)?.desc}</div>

          <div className="section-label" style={{ marginTop: 16 }}>Malus particuliers</div>
          <MalusList malus={character.malus} onChange={(m) => patch({ malus: m })} />
        </OrnateFrame>

        <OrnateFrame>
          <div className="section-label">Arme en main</div>
          <input className="weapon-input" value={character.weapon} onChange={(e) => patch({ weapon: e.target.value })} placeholder="Ex : épée courte ébréchée" />
          <div className="section-label" style={{ marginTop: 14 }}>Bourse & besace</div>
          <InventoryList inventory={character.inventory} onChange={(inv) => patch({ inventory: inv })} />
        </OrnateFrame>
      </div>

      <OrnateFrame style={{ marginTop: 18, marginBottom: 120 }}>
        <div className="section-label">Chronique du héros</div>
        <textarea className="story-area" value={character.story} onChange={(e) => patch({ story: e.target.value })} placeholder="Il était une fois…" rows={7} />
      </OrnateFrame>

      <DiceBelt character={character} onRoll={onRoll} />
    </div>
  );
}

/* ============================================================
   GM CHARACTER LIST
   ============================================================ */
function CharacterList({ characters, onOpen, onCreate, onDelete, roomCode }) {
  return (
    <div className="list-wrap">
      <div className="list-heading">
        <h1>Le Grimoire des Héros</h1>
        <p className="list-sub">Table du Maître du Jeu — code <strong>{roomCode}</strong></p>
      </div>
      <div className="cards-grid">
        {characters.map((c) => (
          <button key={c.id} className="char-card" onClick={() => onOpen(c.id)}>
            <span className={`status-dot ${c.connected ? "on" : "off"}`} title={c.connected ? "Connecté" : "Hors ligne"} />
            <button className="card-delete" onClick={(e) => { e.stopPropagation(); if (window.confirm(`Effacer la page de ${c.charName} ?`)) onDelete(c.id); }} title="Déchirer cette page">✕</button>
            <div className="card-name">{c.charName || "Sans-Nom"}</div>
            <div className="card-race">{c.race || "race inconnue"}</div>
            <div className="card-player">joué par {c.playerName || "?"}</div>
            <div className="card-hp">
              {Array.from({ length: Math.max(maxHp(c), 0) }).map((_, i) => (
                <span key={i} className={i < c.hpCurrent ? "mini-heart filled" : "mini-heart"}>♥</span>
              ))}
            </div>
          </button>
        ))}
        <button className="char-card new-card" onClick={onCreate}>
          <div className="new-plus">✦</div>
          <div>Nouveau personnage</div>
        </button>
      </div>
    </div>
  );
}

/* ============================================================
   LOBBY
   ============================================================ */
function Lobby({ peerReady, onHost, onJoin }) {
  const [role, setRole] = useState(null);
  const [pseudo, setPseudo] = useState("");
  const [code, setCode] = useState("");

  return (
    <div className="lobby-wrap">
      <OrnateFrame style={{ maxWidth: 460, margin: "60px auto" }}>
        <h1 className="lobby-title">Le Grimoire des Héros</h1>
        {peerReady === "error" && <p className="lobby-error">Le sortilège de liaison (PeerJS) n'a pas pu être invoqué. Vérifiez votre connexion.</p>}
        {peerReady !== true && peerReady !== "error" && <p className="lobby-status">Invocation du sortilège de liaison…</p>}

        {peerReady === true && !role && (
          <div className="role-choice">
            <button className="seal-btn" onClick={() => setRole("gm")}>Je suis le Maître du Jeu</button>
            <button className="seal-btn secondary" onClick={() => setRole("player")}>Je rejoins une table</button>
          </div>
        )}

        {peerReady === true && role === "gm" && (
          <div className="role-form">
            <label className="form-label">Votre nom de MJ</label>
            <input className="weapon-input" value={pseudo} onChange={(e) => setPseudo(e.target.value)} placeholder="Le Conteur" />
            <div className="form-actions">
              <button className="seal-btn small secondary" onClick={() => setRole(null)}>Retour</button>
              <button className="seal-btn" disabled={!pseudo.trim()} onClick={() => onHost(pseudo.trim())}>Ouvrir la table</button>
            </div>
          </div>
        )}

        {peerReady === true && role === "player" && (
          <div className="role-form">
            <label className="form-label">Votre pseudo</label>
            <input className="weapon-input" value={pseudo} onChange={(e) => setPseudo(e.target.value)} placeholder="Votre nom" />
            <label className="form-label" style={{ marginTop: 10 }}>Code de la table</label>
            <input className="weapon-input" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="CORBEAU-473" />
            <div className="form-actions">
              <button className="seal-btn small secondary" onClick={() => setRole(null)}>Retour</button>
              <button className="seal-btn" disabled={!pseudo.trim() || !code.trim()} onClick={() => onJoin(code.trim(), pseudo.trim())}>Rejoindre</button>
            </div>
          </div>
        )}
      </OrnateFrame>
    </div>
  );
}

/* ============================================================
   GM TABLE — hosts the PeerJS room, owns every character
   ============================================================ */
function GmTable({ pseudo, onExit }) {
  const [status, setStatus] = useState("connecting"); // connecting | hosting | error
  const [roomCode, setRoomCode] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [characters, setCharacters] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState("list");
  const [selectedId, setSelectedId] = useState(null);
  const [roll, setRoll] = useState(null);
  const [savedNote, setSavedNote] = useState("");

  const peerRef = useRef(null);
  const connsRef = useRef({});
  const charactersRef = useRef(characters);
  charactersRef.current = characters;
  const savedTimer = useRef(null);

  const pushToOwner = useCallback((character) => {
    const conn = connsRef.current[character.ownerPeerId];
    if (conn && conn.open) conn.send({ type: "update", character });
  }, []);

  const assignConnection = useCallback((conn, pseudoIn) => {
    setCharacters((prev) => {
      let target = prev.find((c) => !c.connected && c.playerName && c.playerName.trim().toLowerCase() === pseudoIn.trim().toLowerCase());
      let next;
      if (target) {
        const updated = { ...target, connected: true, ownerPeerId: conn.peer, playerName: pseudoIn };
        next = prev.map((c) => (c.id === target.id ? updated : c));
        target = updated;
      } else {
        const nc = { ...blankCharacter(), playerName: pseudoIn, charName: pseudoIn, connected: true, ownerPeerId: conn.peer };
        next = [...prev, nc];
        target = nc;
      }
      conn.send({ type: "assigned", character: target });
      return next;
    });
  }, []);

  const handleConnData = useCallback((conn, data) => {
    if (!data || !data.type) return;
    if (data.type === "hello") assignConnection(conn, data.pseudo || "Aventurier");
    else if (data.type === "update") {
      setCharacters((prev) => prev.map((c) => (c.id === data.character.id && c.ownerPeerId === conn.peer ? { ...data.character, connected: true, ownerPeerId: conn.peer } : c)));
    } else if (data.type === "roll") {
      setRoll(data.roll);
      Object.values(connsRef.current).forEach((c) => {
        if (c.peer !== conn.peer && c.open) c.send({ type: "roll", roll: data.roll });
      });
    }
  }, [assignConnection]);

  const hostWithCode = useCallback((code, attempt) => {
    const p = new window.Peer(code);
    p.on("open", (id) => {
      peerRef.current = p;
      setRoomCode(id);
      setStatus("hosting");
      try { window.storage.set("gm-last-room", id, false); } catch (e) {}
    });
    p.on("connection", (conn) => {
      conn.on("open", () => { connsRef.current[conn.peer] = conn; });
      conn.on("data", (data) => handleConnData(conn, data));
      conn.on("close", () => {
        delete connsRef.current[conn.peer];
        setCharacters((prev) => prev.map((c) => (c.ownerPeerId === conn.peer ? { ...c, connected: false } : c)));
      });
    });
    p.on("error", (err) => {
      if (err && err.type === "unavailable-id" && attempt < 5) {
        try { p.destroy(); } catch (e) {}
        hostWithCode(generateRoomCode(), attempt + 1);
      } else {
        setStatus("error");
        setErrorMsg((err && err.message) || "Erreur de connexion.");
      }
    });
  }, [handleConnData]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let starting = generateRoomCode();
      try {
        const res = await window.storage.get("gm-last-room", false);
        if (res && res.value) starting = res.value;
      } catch (e) {}
      if (!cancelled) hostWithCode(starting, 0);
    })();
    return () => {
      cancelled = true;
      try { peerRef.current && peerRef.current.destroy(); } catch (e) {}
    };
  }, [hostWithCode]);

  // load / persist characters against this room's own storage bucket
  useEffect(() => {
    if (!roomCode) return;
    (async () => {
      try {
        const res = await window.storage.get(`grimoire-room-${roomCode}`, true);
        if (res && res.value) setCharacters(JSON.parse(res.value).map(normalizeCharacter));
      } catch (e) {}
      setLoaded(true);
    })();
  }, [roomCode]);

  useEffect(() => {
    if (!loaded || !roomCode) return;
    const t = setTimeout(async () => {
      try {
        await window.storage.set(`grimoire-room-${roomCode}`, JSON.stringify(characters), true);
        setSavedNote("parchemin scellé");
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSavedNote(""), 1400);
      } catch (e) {
        setSavedNote("échec de la sauvegarde");
      }
    }, 450);
    return () => clearTimeout(t);
  }, [characters, loaded, roomCode]);

  const updateCharacter = useCallback((id, fields) => {
    setCharacters((prev) => {
      const next = prev.map((c) => (c.id === id ? { ...c, ...fields } : c));
      const updated = next.find((c) => c.id === id);
      if (updated) pushToOwner(updated);
      return next;
    });
  }, [pushToOwner]);

  const createCharacter = () => {
    const c = blankCharacter();
    setCharacters((prev) => [...prev, c]);
    setSelectedId(c.id);
    setView("sheet");
  };

  const deleteCharacter = (id) => {
    const c = charactersRef.current.find((x) => x.id === id);
    if (c && c.ownerPeerId && connsRef.current[c.ownerPeerId] && connsRef.current[c.ownerPeerId].open) {
      connsRef.current[c.ownerPeerId].send({ type: "kicked" });
    }
    setCharacters((prev) => prev.filter((x) => x.id !== id));
  };

  const doRoll = (character, stat) => {
    const die = 1 + Math.floor(Math.random() * 20);
    const mod = effectiveStat(character.stats[stat.key], character.fatigue);
    const malus = totalMalus(character);
    const total = die + mod - malus;
    const rollMsg = {
      actor: `${actorLabel(character)} (MJ)`,
      statLabel: stat.label,
      die, natural: die, mod, malus, total,
      fatigueLabel: FATIGUE_LEVELS.find((f) => f.key === character.fatigue)?.short,
    };
    setRoll(rollMsg);
    Object.values(connsRef.current).forEach((c) => c.open && c.send({ type: "roll", roll: rollMsg }));
  };

  const selected = characters.find((c) => c.id === selectedId);

  if (status === "error") {
    return (
      <div className="lobby-wrap">
        <OrnateFrame style={{ maxWidth: 460, margin: "60px auto", textAlign: "center" }}>
          <p className="lobby-error">La table n'a pas pu s'ouvrir : {errorMsg}</p>
          <button className="seal-btn" onClick={onExit}>Retour</button>
        </OrnateFrame>
      </div>
    );
  }
  if (status === "connecting" || !loaded) {
    return <div className="loading-screen">La table s'installe…</div>;
  }

  return (
    <>
      {view === "list" || !selected ? (
        <CharacterList characters={characters} onOpen={(id) => { setSelectedId(id); setView("sheet"); }} onCreate={createCharacter} onDelete={deleteCharacter} roomCode={roomCode} />
      ) : (
        <CharacterSheet
          character={selected}
          onUpdate={updateCharacter}
          onRoll={(stat) => doRoll(selected, stat)}
          headerLeft={<button className="back-link" onClick={() => setView("list")}>← la table des héros</button>}
          headerRight={<span className="saved-note">{savedNote}</span>}
        />
      )}
      <RollOverlay roll={roll} onClose={() => setRoll(null)} />
    </>
  );
}

/* ============================================================
   PLAYER TABLE — connects to the GM's room, owns one character
   ============================================================ */
function PlayerTable({ pseudo, roomCode, onExit }) {
  const [status, setStatus] = useState("connecting"); // connecting | connected | error | kicked | disconnected
  const [errorMsg, setErrorMsg] = useState("");
  const [character, setCharacter] = useState(null);
  const [roll, setRoll] = useState(null);
  const peerRef = useRef(null);
  const connRef = useRef(null);

  const connectFlow = useCallback(() => {
    setStatus("connecting");
    const p = new window.Peer();
    p.on("open", () => {
      peerRef.current = p;
      const conn = p.connect(roomCode, { reliable: true });
      connRef.current = conn;
      conn.on("open", () => { setStatus("connected"); conn.send({ type: "hello", pseudo }); });
      conn.on("data", (data) => {
        if (!data || !data.type) return;
        if (data.type === "assigned" || data.type === "update") setCharacter(normalizeCharacter(data.character));
        else if (data.type === "roll") setRoll(data.roll);
        else if (data.type === "kicked") setStatus("kicked");
      });
      conn.on("close", () => setStatus("disconnected"));
      conn.on("error", (e) => { setStatus("error"); setErrorMsg((e && e.message) || "Connexion perdue."); });
    });
    p.on("error", (e) => { setStatus("error"); setErrorMsg((e && e.message) || "Table introuvable."); });
  }, [pseudo, roomCode]);

  useEffect(() => {
    connectFlow();
    return () => { try { peerRef.current && peerRef.current.destroy(); } catch (e) {} };
  }, [connectFlow]);

  const updateCharacter = useCallback((id, fields) => {
    setCharacter((prev) => {
      const next = { ...prev, ...fields };
      if (connRef.current && connRef.current.open) connRef.current.send({ type: "update", character: next });
      return next;
    });
  }, []);

  const doRoll = (stat) => {
    if (!character) return;
    const die = 1 + Math.floor(Math.random() * 20);
    const mod = effectiveStat(character.stats[stat.key], character.fatigue);
    const malus = totalMalus(character);
    const total = die + mod - malus;
    const rollMsg = {
      actor: actorLabel(character),
      statLabel: stat.label,
      die, natural: die, mod, malus, total,
      fatigueLabel: FATIGUE_LEVELS.find((f) => f.key === character.fatigue)?.short,
    };
    setRoll(rollMsg);
    if (connRef.current && connRef.current.open) connRef.current.send({ type: "roll", roll: rollMsg });
  };

  if (status === "connecting") return <div className="loading-screen">Approche de la table {roomCode}…</div>;
  if (status === "error") {
    return (
      <div className="lobby-wrap">
        <OrnateFrame style={{ maxWidth: 460, margin: "60px auto", textAlign: "center" }}>
          <p className="lobby-error">{errorMsg}</p>
          <div className="form-actions" style={{ justifyContent: "center" }}>
            <button className="seal-btn secondary" onClick={onExit}>Retour</button>
            <button className="seal-btn" onClick={connectFlow}>Réessayer</button>
          </div>
        </OrnateFrame>
      </div>
    );
  }
  if (status === "kicked") {
    return (
      <div className="lobby-wrap">
        <OrnateFrame style={{ maxWidth: 460, margin: "60px auto", textAlign: "center" }}>
          <p className="lobby-error">Le Maître du Jeu a retiré votre fiche de la table.</p>
          <button className="seal-btn" onClick={onExit}>Retour</button>
        </OrnateFrame>
      </div>
    );
  }
  if (status === "disconnected") {
    return (
      <div className="lobby-wrap">
        <OrnateFrame style={{ maxWidth: 460, margin: "60px auto", textAlign: "center" }}>
          <p className="lobby-error">La liaison avec la table {roomCode} a été rompue.</p>
          <div className="form-actions" style={{ justifyContent: "center" }}>
            <button className="seal-btn secondary" onClick={onExit}>Retour</button>
            <button className="seal-btn" onClick={connectFlow}>Se reconnecter</button>
          </div>
        </OrnateFrame>
      </div>
    );
  }
  if (!character) return <div className="loading-screen">Le MJ prépare votre page…</div>;

  return (
    <>
      <CharacterSheet
        character={character}
        onUpdate={updateCharacter}
        onRoll={doRoll}
        headerLeft={<span className="connection-badge"><span className="status-dot on" /> Table {roomCode}</span>}
        headerRight={<button className="back-link" onClick={onExit}>Quitter la table</button>}
      />
      <RollOverlay roll={roll} onClose={() => setRoll(null)} />
    </>
  );
}

/* ============================================================
   ROOT APP
   ============================================================ */
export default function App() {
  const peerReady = usePeerJsReady();
  const [session, setSession] = useState(null); // { role: 'gm'|'player', pseudo, roomCode }

  return (
    <div className="grimoire-app">
      <style>{CSS}</style>
      <GrainOverlay />
      {!session ? (
        <Lobby
          peerReady={peerReady}
          onHost={(pseudo) => setSession({ role: "gm", pseudo })}
          onJoin={(roomCode, pseudo) => setSession({ role: "player", pseudo, roomCode })}
        />
      ) : session.role === "gm" ? (
        <GmTable pseudo={session.pseudo} onExit={() => setSession(null)} />
      ) : (
        <PlayerTable pseudo={session.pseudo} roomCode={session.roomCode} onExit={() => setSession(null)} />
      )}
    </div>
  );
}

/* ============================================================
   STYLES
   ============================================================ */
const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Cinzel+Decorative:wght@700;900&family=Cinzel:wght@400;600;700&family=IM+Fell+English:ital@0;1&family=IM+Fell+English+SC&display=swap');

:root{
  --parchment:#e8d6ab;
  --parchment-dark:#d8c08a;
  --ink:#2c2013;
  --leather:#241812;
  --leather-dark:#160f0a;
  --gold:#c9a227;
  --gold-bright:#e9c973;
  --burgundy:#6e1f24;
  --burgundy-dark:#4a1417;
  --forest:#3f5b41;
  --shadow: rgba(0,0,0,0.55);
}

.grimoire-app{
  position:relative;
  min-height:100vh;
  background: radial-gradient(ellipse at top, #3a2a1c 0%, var(--leather) 55%, var(--leather-dark) 100%);
  font-family:'IM Fell English', serif;
  color: var(--ink);
  padding: 28px 20px 0;
  box-sizing:border-box;
}
.grimoire-app *{ box-sizing:border-box; }

.loading-screen{
  color: var(--gold-bright);
  font-family:'Cinzel', serif;
  text-align:center;
  padding-top: 200px;
  letter-spacing: 2px;
  font-size: 20px;
}

/* ---------- lobby ---------- */
.lobby-wrap{ max-width: 700px; margin: 0 auto; }
.lobby-title{ font-family:'Cinzel Decorative', serif; text-align:center; color: var(--burgundy-dark); font-size: 26px; margin: 4px 0 18px; }
.lobby-status{ text-align:center; font-style:italic; color:#5a4726; }
.lobby-error{ text-align:center; color: var(--burgundy); font-style:italic; }
.role-choice{ display:flex; flex-direction:column; gap:12px; align-items:center; }
.role-form{ display:flex; flex-direction:column; gap:6px; }
.form-label{ font-family:'Cinzel', serif; font-size:12px; letter-spacing:1px; text-transform:uppercase; color: var(--burgundy); }
.form-actions{ display:flex; justify-content:space-between; margin-top:14px; gap:10px; }
.connection-badge{ font-family:'Cinzel', serif; font-size: 13px; color: var(--gold-bright); display:flex; align-items:center; gap:6px; }

.status-dot{ width:9px; height:9px; border-radius:50%; display:inline-block; }
.status-dot.on{ background: var(--forest); box-shadow: 0 0 6px rgba(63,91,65,0.8); }
.status-dot.off{ background:#8a7852; }

/* ---------- list view ---------- */
.list-wrap{ max-width: 980px; margin: 0 auto; padding-bottom: 60px; }
.list-heading{ text-align:center; margin-bottom: 34px; }
.list-heading h1{
  font-family:'Cinzel Decorative', serif;
  color: var(--gold-bright);
  font-size: 40px;
  margin: 0 0 6px;
  text-shadow: 0 2px 0 #000, 0 0 22px rgba(201,162,39,0.35);
  letter-spacing: 1px;
}
.list-sub{ color:#c9b98f; font-style:italic; font-size:16px; }

.cards-grid{ display:grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 22px; }
.char-card{
  position:relative;
  background: linear-gradient(160deg, var(--parchment) 0%, var(--parchment-dark) 100%);
  border: 2px solid var(--gold);
  border-radius: 3px;
  box-shadow: 0 8px 18px var(--shadow), inset 0 0 30px rgba(120,90,40,0.25);
  padding: 20px 16px 16px;
  text-align:left;
  cursor:pointer;
  font-family:'IM Fell English', serif;
  clip-path: polygon(0% 2%, 2% 0%, 98% 0%, 100% 3%, 100% 97%, 98% 100%, 2% 100%, 0% 98%);
  transition: transform .15s ease;
}
.char-card:hover{ transform: translateY(-3px) rotate(-0.3deg); }
.char-card .status-dot{ position:absolute; top:10px; left:10px; }
.card-delete{ position:absolute; top:6px; right:8px; background:none; border:none; color:var(--burgundy); font-size:15px; cursor:pointer; opacity:0.55; }
.card-delete:hover{ opacity:1; }
.card-name{ font-family:'Cinzel', serif; font-weight:700; font-size:19px; color:var(--ink); margin-top: 6px; }
.card-race{ font-style:italic; color:#5a4726; margin-top:2px; }
.card-player{ font-size:13px; color:#6b5836; margin-top:6px; }
.card-hp{ margin-top:10px; }
.mini-heart{ color:#c9b8a0; font-size:13px; margin-right:2px; }
.mini-heart.filled{ color: var(--burgundy); }

.new-card{
  display:flex; flex-direction:column; align-items:center; justify-content:center;
  background: repeating-linear-gradient(135deg, #2f2318, #2f2318 10px, #372a1c 10px, #372a1c 20px);
  border: 2px dashed var(--gold);
  color: var(--gold-bright);
  font-family:'Cinzel', serif;
  gap:8px;
}
.new-plus{ font-size:26px; }

/* ---------- ornate frame ---------- */
.ornate-frame{
  position:relative;
  background: linear-gradient(170deg, var(--parchment) 0%, var(--parchment-dark) 100%);
  border: 1px solid #8a6a2e;
  box-shadow: 0 10px 24px var(--shadow), inset 0 0 40px rgba(110,80,30,0.18);
  padding: 20px 22px;
  border-radius: 2px;
}
.ornate-frame .corner{ position:absolute; width:34px; height:34px; }
.corner.tl{ top:4px; left:4px; } .corner.tr{ top:4px; right:4px; } .corner.br{ bottom:4px; right:4px; } .corner.bl{ bottom:4px; left:4px; }

.sheet-wrap{ max-width: 900px; margin: 0 auto; padding-bottom: 40px; }
.sheet-topbar{ display:flex; justify-content:space-between; align-items:center; margin-bottom:14px; }
.back-link{ background:none; border:none; color:var(--gold-bright); font-family:'Cinzel',serif; cursor:pointer; font-size:14px; letter-spacing:0.5px; }
.saved-note{ color:#8fae8f; font-size:12px; font-style:italic; }

.sheet-header{ display:flex; justify-content:space-between; }
.title-block{ width:100%; }
.charname-input{
  font-family:'Cinzel Decorative', serif; font-size: 30px; color: var(--burgundy-dark);
  background: transparent; border: none; border-bottom: 1px solid transparent; width: 100%; padding: 2px 0;
}
.charname-input:focus{ outline:none; border-bottom: 1px solid var(--gold); }
.subtitle-row{ display:flex; align-items:center; gap:8px; margin-top:4px; }
.subtitle-input{
  font-family:'IM Fell English', serif; font-style:italic; font-size:15px; color:#5a4726;
  background:transparent; border:none; border-bottom:1px dotted transparent; flex:1; padding:2px 0;
}
.subtitle-input:focus{ outline:none; border-bottom:1px dotted var(--gold); }
.dot{ color:var(--gold); }

.section-label{
  font-family:'Cinzel', serif; font-size: 12px; letter-spacing: 1.6px; text-transform: uppercase;
  color: var(--burgundy); margin-bottom: 10px; border-bottom: 1px solid rgba(110,31,36,0.25); padding-bottom: 4px;
}

.hp-section{ margin-top: 16px; }
.hp-track{ display:flex; flex-wrap:wrap; gap:6px; }
.hp-empty{ font-style:italic; color:#8a7852; }
.hp-pip{ background:none; border:none; font-size:22px; cursor:pointer; color:#c9b8a0; transition: transform .1s; }
.hp-pip.filled{ color: var(--burgundy); text-shadow: 0 0 6px rgba(110,31,36,0.5); }
.hp-pip:hover{ transform: scale(1.18); }

.stats-grid{ display:grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 14px; }
.stat-dial{ text-align:center; background: rgba(255,255,255,0.18); border: 1px solid rgba(110,80,30,0.3); border-radius: 4px; padding: 12px 8px 10px; }
.stat-glyph{ font-size:18px; color: var(--gold); }
.stat-name{ font-family:'Cinzel', serif; font-size:12px; letter-spacing:0.5px; color:#4a3a1f; margin: 2px 0 8px; }
.stat-controls{ display:flex; align-items:center; justify-content:center; gap:10px; }
.rune-btn{ width:26px; height:26px; border-radius:50%; border:1px solid var(--gold); background: var(--leather); color: var(--gold-bright); font-family:'Cinzel',serif; font-size:15px; cursor:pointer; line-height:1; }
.rune-btn.tiny{ width:20px; height:20px; font-size:12px; }
.rune-btn:hover{ background: var(--burgundy-dark); }
.stat-value{ font-family:'Cinzel', serif; font-size:20px; font-weight:700; min-width:34px; color:#4a3a1f; }
.stat-value.pos{ color: var(--forest); } .stat-value.neg{ color: var(--burgundy); }
.stat-effective{ margin-top:6px; font-size:11px; font-style:italic; color:var(--burgundy); }

.two-col{ display:grid; grid-template-columns: 1fr 1fr; gap: 18px; margin-top: 18px; }
@media (max-width: 720px){ .two-col{ grid-template-columns: 1fr; } }

.fatigue-row{ display:flex; flex-wrap:wrap; gap:8px; }
.fatigue-chip{ font-family:'Cinzel', serif; font-size:12px; background: rgba(0,0,0,0.06); border:1px solid var(--gold); padding: 6px 12px; border-radius: 14px; cursor:pointer; color:#4a3a1f; }
.fatigue-chip.active{ background: var(--burgundy); color:#f2e6c9; border-color: var(--burgundy-dark); }
.fatigue-desc{ margin-top:8px; font-style:italic; font-size:13px; color:#5a4726; }

.malus-total{ font-family:'Cinzel', serif; font-size:13px; color: var(--burgundy); margin-bottom:8px; }
.malus-total span{ font-weight:700; }
.malus-list{ max-height:150px; overflow-y:auto; }
.malus-row-item{ display:flex; align-items:center; gap:10px; border-bottom: 1px dotted rgba(110,80,30,0.35); padding: 5px 2px; font-size:14px; }
.malus-label{ flex:1; }

.weapon-input{ width:100%; font-family:'IM Fell English SC', serif; font-size:16px; background: rgba(0,0,0,0.05); border:1px solid rgba(110,80,30,0.35); padding: 8px 10px; color: var(--ink); }
.inventory-list{ margin-top:6px; max-height:150px; overflow-y:auto; }
.inv-empty{ font-style:italic; color:#8a7852; font-size:13px; }
.inv-item{ display:flex; align-items:center; gap:10px; border-bottom: 1px dotted rgba(110,80,30,0.35); padding: 5px 2px; font-size:14px; }
.inv-name{ flex:1; }
.qty-controls{ display:flex; align-items:center; gap:6px; }
.qty-value{ font-family:'Cinzel', serif; min-width:16px; text-align:center; }
.inv-remove{ background:none; border:none; color:var(--burgundy); cursor:pointer; font-size:12px; }
.inv-add-row{ display:flex; gap:8px; margin-top:10px; }
.inv-add-input{ flex:1; background: rgba(0,0,0,0.05); border:1px solid rgba(110,80,30,0.35); padding: 7px 9px; font-family:'IM Fell English', serif; color:var(--ink); }

.story-area{ width:100%; background: rgba(255,255,255,0.15); border:1px solid rgba(110,80,30,0.3); font-family:'IM Fell English', serif; font-size:16px; color: var(--ink); padding: 12px; resize:vertical; line-height:1.5; }
.story-area:focus, .weapon-input:focus, .inv-add-input:focus{ outline: 1px solid var(--gold); }

.seal-btn{ font-family:'Cinzel', serif; background: var(--burgundy); color:#f2e6c9; border: 1px solid var(--burgundy-dark); padding: 9px 16px; cursor:pointer; letter-spacing: 0.5px; border-radius: 3px; }
.seal-btn:hover{ background: var(--burgundy-dark); }
.seal-btn:disabled{ opacity:0.4; cursor:not-allowed; }
.seal-btn.small{ padding: 6px 12px; font-size: 13px; }
.seal-btn.secondary{ background: transparent; color: var(--burgundy); }

/* ---------- dice belt ---------- */
.dice-belt{ position: fixed; left:0; right:0; bottom:0; z-index: 60; display:flex; flex-direction:column; align-items:center; }
.belt-strap{ height: 14px; width:100%; background: linear-gradient(#3b2a18, #241810); border-top: 2px solid var(--gold); box-shadow: 0 -6px 18px var(--shadow); }
.belt-pendants{ display:flex; gap: 6px; flex-wrap:wrap; justify-content:center; background: linear-gradient(#241810, #160f0a); padding: 10px 14px 12px; width: 100%; border-top: 1px solid #4a3520; }
.pendant{ display:flex; flex-direction:column; align-items:center; gap:2px; background: none; border:none; cursor:pointer; padding: 4px 10px; color: var(--gold-bright); }
.pendant:hover{ transform: translateY(-3px); }
.pendant-label{ font-family:'Cinzel', serif; font-size:11px; letter-spacing:1px; margin-top:2px; }
.pendant-mod{ font-family:'Cinzel', serif; font-size:13px; font-weight:700; color:#f2e6c9; }

/* ---------- roll overlay ---------- */
.overlay-backdrop{ position: fixed; inset:0; background: rgba(10,6,3,0.72); display:flex; align-items:center; justify-content:center; z-index: 300; }
.roll-card{
  background: radial-gradient(ellipse at top, var(--parchment) 0%, var(--parchment-dark) 100%);
  border: 2px solid var(--gold);
  clip-path: polygon(3% 0%, 97% 0%, 100% 8%, 100% 92%, 97% 100%, 3% 100%, 0% 92%, 0% 8%);
  padding: 26px 40px 26px; text-align:center; min-width: 260px; box-shadow: 0 20px 50px rgba(0,0,0,0.6);
}
.roll-actor{ font-family:'Cinzel', serif; font-size:13px; letter-spacing:1px; color:#5a4726; text-transform:uppercase; margin-bottom: 6px; }
.roll-card-die{ position:relative; display:flex; justify-content:center; align-items:center; height: 120px; }
.roll-number{ position:absolute; font-family:'Cinzel', serif; font-weight:900; font-size: 40px; color:#1a1108; text-shadow: 0 1px 0 rgba(255,255,255,0.4); }
.roll-number.crit-good{ color: var(--forest); } .roll-number.crit-bad{ color: var(--burgundy); }
.roll-stat-label{ font-family:'Cinzel', serif; margin-top: 8px; color: var(--burgundy); letter-spacing:0.5px; }
.roll-breakdown{ display:flex; gap:12px; justify-content:center; font-size:13px; color:#5a4726; margin-top:6px; flex-wrap:wrap; }
.roll-total-line{ margin-top:10px; }
.roll-total{ font-family:'Cinzel Decorative', serif; font-size: 34px; color: var(--ink); }
.crit-banner{ font-family:'Cinzel', serif; margin-top: 8px; letter-spacing:1px; font-size:13px; }
.crit-banner.good{ color: var(--forest); } .crit-banner.bad{ color: var(--burgundy); }
.roll-card .seal-btn{ margin-top: 16px; }

.d20-tumble{ animation: tumble 0.85s cubic-bezier(.36,.07,.19,.97) both; }
@keyframes tumble{
  0%{ transform: rotate(0deg) scale(0.9); }
  60%{ transform: rotate(calc(var(--end-spin) * 1.4)) scale(1.06); }
  100%{ transform: rotate(var(--end-spin)) scale(1); }
}
`;