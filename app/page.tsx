/* eslint-disable react-hooks/immutability */
/* eslint-disable react-hooks/set-state-in-effect */
/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useCallback, useRef, useState, useEffect } from "react";
import Image from "next/image";
import Peer, { DataConnection } from "peerjs";

/* ============================================================
   La Taverne — fiches de personnage JDR multijoueur
   Next.js / TypeScript / PeerJS
   ============================================================ */

/* ---------- window.storage (persistence bridge, provided by the host) ---------- */
declare global {
  interface Window {
    storage: {
      get: (key: string, shared?: boolean) => Promise<{ key: string; value: string; shared: boolean } | null>;
      set: (key: string, value: string, shared?: boolean) => Promise<{ key: string; value: string; shared: boolean } | null>;
      delete: (key: string, shared?: boolean) => Promise<{ key: string; deleted: boolean; shared: boolean } | null>;
      list: (prefix?: string, shared?: boolean) => Promise<{ keys: string[]; prefix?: string; shared: boolean } | null>;
    };
  }
}

/* ============================================================
   TYPES
   ============================================================ */
type StatKey = "force" | "sante" | "agilite" | "savoirFaire" | "sagesse" | "social";
type Stats = Record<StatKey, number>;
type FatigueKey = "forme" | "leger" | "fatigue" | "epuise";

interface StatDef { key: StatKey; label: string; abbr: string; glyph: string }
interface FatigueDef { key: FatigueKey; label: string; short: string; desc: string }

interface MalusEntry { id: string; label: string; value: number }
interface InventoryItem { id: string; name: string; qty: number }

interface Character {
  id: string;
  playerName: string;
  charName: string;
  race: string;
  stats: Stats;
  hpCurrent: number;
  inventory: InventoryItem[];
  weapon: string;
  story: string;
  fatigue: FatigueKey;
  malus: MalusEntry[];
  ownerPeerId: string | null;
  connected: boolean;
}

interface RollMessage {
  actor: string;
  statLabel: string;
  die: number;
  natural: number;
  mod: number;
  malus: number;
  total: number;
  fatigueLabel?: string;
}

type PeerMessage =
  | { type: "hello"; pseudo: string }
  | { type: "assigned"; character: Character }
  | { type: "update"; character: Character }
  | { type: "roll"; roll: RollMessage }
  | { type: "kicked" };

type Session = { role: "gm"; pseudo: string } | { role: "player"; pseudo: string; roomCode: string };

/* ============================================================
   CONSTANTS & HELPERS
   ============================================================ */
const STATS: StatDef[] = [
  { key: "force", label: "Force", abbr: "FOR", glyph: "⚔" },
  { key: "sante", label: "Santé", abbr: "SAN", glyph: "♥" },
  { key: "agilite", label: "Agilité", abbr: "AGI", glyph: "☾" },
  { key: "savoirFaire", label: "Savoir-faire", abbr: "SAV", glyph: "✎" },
  { key: "sagesse", label: "Sagesse", abbr: "SAG", glyph: "☉" },
  { key: "social", label: "Social", abbr: "SOC", glyph: "♜" },
];

const FATIGUE_LEVELS: FatigueDef[] = [
  { key: "forme", label: "En pleine forme", short: "Reposé", desc: "Aucun malus." },
  { key: "leger", label: "Légèrement fatigué", short: "Las", desc: "-1 sur les stats déjà négatives." },
  { key: "fatigue", label: "Fatigué", short: "Fourbu", desc: "-1 sur toutes les stats." },
  { key: "epuise", label: "Épuisé", short: "Exténué", desc: "-2 sur toutes les stats." },
];

const ROOM_WORDS = ["CORBEAU", "LOUP", "DRAGON", "GRIFFON", "SPECTRE", "GOBELIN", "FAUCON", "OGRE", "SANGLIER", "HIBOU", "SORCIER", "TEMPLIER"];

const uid = (p = "id"): string => `${p}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;

const generateRoomCode = (): string => {
  const w = ROOM_WORDS[Math.floor(Math.random() * ROOM_WORDS.length)];
  const n = Math.floor(100 + Math.random() * 900);
  return `${w}-${n}`;
};

const blankCharacter = (): Character => ({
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

/** migrate older save shapes (number malus, string[] inventory) to the current ones */
function normalizeCharacter(raw: any): Character {
  let malus: MalusEntry[] = raw.malus;
  if (typeof malus === "number") {
    malus = malus > 0 ? [{ id: uid("m"), label: "Malus", value: malus }] : [];
  }
  if (!Array.isArray(malus)) malus = [];

  let inventory: InventoryItem[] = raw.inventory;
  if (Array.isArray(inventory) && inventory.length && typeof inventory[0] === "string") {
    inventory = (inventory as unknown as string[]).map((name) => ({ id: uid("i"), name, qty: 1 }));
  }
  if (!Array.isArray(inventory)) inventory = [];

  return {
    ...blankCharacter(),
    ...raw,
    malus,
    inventory,
    ownerPeerId: raw.ownerPeerId || null,
    connected: !!raw.connected,
  };
}

const totalMalus = (character: Character): number => (character.malus || []).reduce((s, m) => s + (Number(-m.value) || 0), 0);

function effectiveStat(base: number, fatigueKey: FatigueKey): number {
  if (fatigueKey === "leger") return base < 0 ? base - 1 : base;
  if (fatigueKey === "fatigue") return base - 1;
  if (fatigueKey === "epuise") return base - 2;
  return base;
}

const maxHp = (character: Character): number => 5 + character.stats.sante;
const fmtMod = (n: number): string => (n >= 0 ? `+${n}` : `${n}`);
const actorLabel = (character: Character): string => (character.playerName && character.playerName.trim()) || character.charName || "Anonyme";

/* ============================================================
   DECORATIVE PRIMITIVES
   ============================================================ */
function GrainOverlay() {
  return (
    <>
      <svg style={{ position: "absolute", width: 0, height: 0 }}>
        <filter id="grimoire-grain">
          <feTurbulence type="fractalNoise" baseFrequency={0.85} numOctaves={2} stitchTiles="stitch" result="noise" />
          <feColorMatrix in="noise" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 0.55 0" />
        </filter>
      </svg>
      <div style={{ position: "fixed", inset: 0, pointerEvents: "none", filter: "url(#grimoire-grain)", mixBlendMode: "multiply", opacity: 0.5, zIndex: 200 }} />
    </>
  );
}

function Corner({ rot = 0 }: { rot?: number }) {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" style={{ position: "absolute", transform: `rotate(${rot}deg)`, opacity: 0.75 }}>
      <path d="M2 2 C 2 14, 6 26, 26 32 M2 2 C 14 2, 26 6, 32 26 M2 2 L 11 2 M2 2 L 2 11" fill="none" stroke="var(--gold)" strokeWidth="1.4" />
      <circle cx="2" cy="2" r="2.6" fill="var(--gold)" />
    </svg>
  );
}

function OrnateFrame({ children, style }: { children: React.ReactNode; style?: React.CSSProperties }) {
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

// function D20Sigil({ size = 46, tumbling = false, seed = 0 }: { size?: number; tumbling?: boolean; seed?: number }) {
//   const spin = `${180 + (seed % 5) * 137}deg`;
//   return (
//     <svg width={size} height={size} viewBox="0 0 100 100" className={tumbling ? "d20-tumble" : ""} style={{ "--end-spin": spin } as React.CSSProperties}>
//       <defs>
//         <linearGradient id={`face-a-${seed}`} x1="0" y1="0" x2="1" y2="1">
//           <stop offset="0%" stopColor="#e9c973" />
//           <stop offset="100%" stopColor="#a9791f" />
//         </linearGradient>
//         <linearGradient id={`face-b-${seed}`} x1="0" y1="0" x2="1" y2="1">
//           <stop offset="0%" stopColor="#c79a35" />
//           <stop offset="100%" stopColor="#7a5615" />
//         </linearGradient>
//       </defs>
//       <polygon points="50,4 90,27 90,73 50,96 10,73 10,27" fill="#241a10" stroke="#3a2a17" strokeWidth="1.5" />
//       <polygon points="50,4 90,27 50,50" fill={`url(#face-a-${seed})`} />
//       <polygon points="90,27 90,73 50,50" fill={`url(#face-b-${seed})`} />
//       <polygon points="90,73 50,96 50,50" fill={`url(#face-a-${seed})`} opacity={0.9} />
//       <polygon points="50,96 10,73 50,50" fill={`url(#face-b-${seed})`} opacity={0.85} />
//       <polygon points="10,73 10,27 50,50" fill={`url(#face-a-${seed})`} opacity={0.8} />
//       <polygon points="10,27 50,4 50,50" fill={`url(#face-b-${seed})`} opacity={0.95} />
//       <polygon points="50,4 90,27 90,73 50,96 10,73 10,27" fill="none" stroke="#1a1108" strokeWidth="1" />
//     </svg>
//   );
// }

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

interface Props {
  targetResult: number;
  onFinished: () => void;
  modelUrl?: string;
}


// ⚠️ MAPPING DES FACES (Vrai dictionnaire généré depuis Blender)
// L'utilisation des Quaternions garantit une transition fluide (.slerp) sans blocage d'axes.
const QUATERNION_MAP: Record<number, THREE.Quaternion> = {
  1: new THREE.Quaternion(-0.935609818, -0.050126836, 0.148188338, 0.316483468).normalize(),
  2: new THREE.Quaternion(-0.669823170, -0.226576537, 0.669823229, 0.226576537).normalize(),
  3: new THREE.Quaternion(-0.844028711, 0.145469636, -0.430048496, 0.285503864).normalize(),
  4: new THREE.Quaternion(-0.430048525, 0.285504013, -0.844028652, 0.145469576).normalize(),
  5: new THREE.Quaternion(-0.148188338, -0.316483498, 0.935609818, 0.050126769).normalize(),
  6: new THREE.Quaternion(-0.544884682, -0.450667024, 0.544884503, 0.450667024).normalize(),
  7: new THREE.Quaternion(-0.761093259, -0.099703811, 0.120547190, 0.629495502).normalize(),
  8: new THREE.Quaternion(-0.686593711, 0.289344758, -0.349832267, 0.567878604).normalize(),
  9: new THREE.Quaternion(-0.349832386, 0.567878604, -0.686593652, 0.289344817).normalize(),
  10: new THREE.Quaternion(-0.120547183, -0.629495502, 0.761093259, 0.099703774).normalize(),
  11: new THREE.Quaternion(-0.567878783, -0.349832445, 0.289344788, 0.686593533).normalize(),
  12: new THREE.Quaternion(-0.629495502, 0.120547138, -0.099703811, 0.761093259).normalize(),
  13: new THREE.Quaternion(-0.450667083, 0.544884503, -0.450667053, 0.544884682).normalize(),
  14: new THREE.Quaternion(-0.099703841, 0.761093259, -0.629495502, 0.120547123).normalize(),
  15: new THREE.Quaternion(-0.289344817, -0.686593652, 0.567878604, 0.349832326).normalize(),
  16: new THREE.Quaternion(-0.285503983, -0.430048466, 0.145469651, 0.844028652).normalize(),
  17: new THREE.Quaternion(-0.316483527, 0.148188338, -0.050126810, 0.935609818).normalize(),
  18: new THREE.Quaternion(-0.226576492, 0.669823229, -0.226576477, 0.669823170).normalize(),
  19: new THREE.Quaternion(-0.050126825, 0.935609877, -0.316483438, 0.148188204).normalize(),
  20: new THREE.Quaternion(-0.145469606, -0.844028771, 0.285503864, 0.430048317).normalize(),
};

export function D20Canvas({ targetResult, onFinished, modelUrl = '/models/d20_.glb' }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
    camera.position.z = 7;

    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    renderer.setSize(200, 200);
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const ambientLight = new THREE.AmbientLight(0xffecd1, 0.6);
    scene.add(ambientLight);

    const directionalLight = new THREE.DirectionalLight(0xffffff, 2.5);
    directionalLight.position.set(5, 8, 5);
    directionalLight.castShadow = true;
    scene.add(directionalLight);

    const hemiLight = new THREE.HemisphereLight(0xffeeb1, 0x080820, 1.5);
    scene.add(hemiLight);

    // 🔴 LA CORRECTION EST ICI 🔴
    // Ce groupe fait basculer la scène de 90° (Haut vers Avant)
    const mainWrapper = new THREE.Group();
    mainWrapper.rotation.x = Math.PI / 2;
    scene.add(mainWrapper);

    const d20Group = new THREE.Group();
    // d20Group est ajouté AU CONTENEUR et non plus à la scène directement
    mainWrapper.add(d20Group); 

    let isLoaded = false;
    const loader = new GLTFLoader();
    
    loader.load(modelUrl, (gltf) => {
      const loadedMesh = gltf.scene;
      loadedMesh.scale.set(1.5, 1.5, 1.5);

      // ⚠️ Ajustement optionnel du sens de lecture
      // Si la face pointe bien vers toi, mais que le texte est à l'envers ou sur le côté, 
      // décommente et modifie cette ligne (ex: Math.PI, Math.PI / 2, -Math.PI / 2) :
      // loadedMesh.rotation.y = Math.PI; 

      loadedMesh.traverse((child) => {
        if ((child as THREE.Mesh).isMesh) {
          const mesh = child as THREE.Mesh;
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          
          if (mesh.material) {
            mesh.geometry.computeVertexNormals();
            (mesh.material as THREE.MeshStandardMaterial).roughness = 0.4;
            (mesh.material as THREE.MeshStandardMaterial).metalness = 0.1;
            (mesh.material as THREE.Material).needsUpdate = true;
          }
        }
      });

      d20Group.add(loadedMesh);
      isLoaded = true;
    });

    const targetQuaternion = QUATERNION_MAP[targetResult] || new THREE.Quaternion().identity();

    let rotX = (Math.random() + 1) * 0.4;
    let rotY = (Math.random() + 1) * 0.4;
    let rotZ = (Math.random() + 1) * 0.2;
    const friction = 0.95;
    let isStopping = false;
    let animationFrameId: number;

    const animate = () => {
      if (isLoaded) {
        if (!isStopping) {
          d20Group.rotation.x += rotX;
          d20Group.rotation.y += rotY;
          d20Group.rotation.z += rotZ;

          rotX *= friction;
          rotY *= friction;
          rotZ *= friction;

          if (Math.abs(rotX) < 0.05 && Math.abs(rotY) < 0.05) {
            isStopping = true;
          }
        } else {
          d20Group.quaternion.slerp(targetQuaternion, 0.1);

          if (d20Group.quaternion.angleTo(targetQuaternion) < 0.005) {
            d20Group.quaternion.copy(targetQuaternion);
            setTimeout(onFinished, 800);
            renderer.render(scene, camera);
            return;
          }
        }
      }

      renderer.render(scene, camera);
      animationFrameId = requestAnimationFrame(animate);
    };

    animate();

    return () => {
      cancelAnimationFrame(animationFrameId);
      if (container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
      renderer.dispose();
    };
  }, [targetResult, modelUrl]); 

  return <div ref={mountRef} className="flex justify-center items-center drop-shadow-2xl" />;
}

// Précharge le modèle en mémoire pour éviter un flash au premier affichage
// useGLTF.preload('/d20.glb');

// // 3. Le composant principal qui remplace ton SVG
// export default function D20Sigil({ 
//   size = 46, 
//   tumbling = false, 
//   seed = 0 
// }: { 
//   size?: number; 
//   tumbling?: boolean; 
//   seed?: number 
// }) {
//   return (
//     <div style={{ width: size, height: size }} className={tumbling ? "d20-tumble-container" : ""}>
//       <Canvas camera={{ position: [0, 0, 4.5], fov: 40 }} gl={{ alpha: true }}>
//         {/* Éclairage de base pour mettre en valeur les volumes */}
//         <ambientLight intensity={0.6} />
//         <directionalLight position={[10, 20, 10]} intensity={1.5} />
//         <pointLight position={[-10, -10, -10]} intensity={0.5} />
        
//         <D20Model tumbling={tumbling} seed={seed} />
        
//         {/* Optionnel : Ajoute de jolis reflets si ton modèle a des matériaux métalliques/rugueux */}
//         <Environment preset="city" />
//       </Canvas>
//     </div>
//   );
// }

function HpTrack({ current, max, onChange }: { current: number; max: number; onChange: (v: number) => void }) {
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

function StatDial({
  stat, value, onChange, effective, fatigueActive,
}: {
  stat: StatDef; value: number; onChange: (v: number) => void; effective: number; fatigueActive: boolean;
}) {
  return (
    <div className="stat-dial">
      <div className="stat-glyph">{stat.glyph}</div>
      <div className="stat-name">{stat.label}</div>
      <div className="stat-controls">
        <button className="rune-btn" onClick={() => onChange(Math.max(-3, value - 1))}>−</button>
        <div className={`stat-value ${value > 0 ? "pos" : value < 0 ? "neg" : ""}`}>{fmtMod(value)}</div>
        <button className="rune-btn" onClick={() => onChange(Math.min(3, value + 1))}>+</button>
      </div>
      { effective !== 0 && <div className="stat-effective">jet : {fmtMod(effective)}</div> }
    </div>
  );
}

/* ---------- named malus list ---------- */
function MalusList({ malus, onChange }: { malus: MalusEntry[]; onChange: (m: MalusEntry[]) => void }) {
  const [name, setName] = useState("");
  const add = () => {
    const label = name.trim() || "Malus";
    onChange([...malus, { id: uid("m"), label, value: 1 }]);
    setName("");
  };
  const setVal = (id: string, v: number) => onChange(malus.map((m) => (m.id === id ? { ...m, value: v } : m)));
  const remove = (id: string) => onChange(malus.filter((m) => m.id !== id));
  const total = malus.reduce((s, m) => s + m.value, 0);

  return (
    <div>
      <div className="malus-total">Total au jet : <span>{total}</span></div>
      <div className="malus-list">
        {malus.length === 0 && <div className="inv-empty">Aucun modificateur.</div>}
        {malus.map((m) => (
          <div className="malus-row-item" key={m.id}>
            <span className="malus-label">{m.label}</span>
            <div className="qty-controls">
              <button className="rune-btn tiny" onClick={() => setVal(m.id, m.value - 1)}>−</button>
              <span className="qty-value">{m.value}</span>
              <button className="rune-btn tiny" onClick={() => setVal(m.id, m.value + 1)}>+</button>
            </div>
            <button className="inv-remove" onClick={() => remove(m.id)} title="Enlever">✕</button>
          </div>
        ))}
      </div>
      <div className="inv-add-row">
        <input className="inv-add-input" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} placeholder="Ex : blessure au bras…" />
        <button className="seal-btn small" onClick={add}>Ajouter</button>
      </div>
    </div>
  );
}

/* ---------- inventory with quantities ---------- */
function InventoryList({ inventory, onChange }: { inventory: InventoryItem[]; onChange: (items: InventoryItem[]) => void }) {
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
  const setQty = (id: string, q: number) => onChange(inventory.map((it) => (it.id === id ? { ...it, qty: Math.max(0, q) } : it)));
  const remove = (id: string) => onChange(inventory.filter((it) => it.id !== id));

  return (
    <div>
      <div className="inventory-list">
        {inventory.length === 0 && <div className="inv-empty">L&apos;inventaire est vide.</div>}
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
        <button className="seal-btn small" onClick={add}>Ajouter</button>
      </div>
    </div>
  );
}

/* ============================================================
   ROLL OVERLAY (shown identically to every connected screen)
   ============================================================ */
function RollOverlay({ roll, onClose }: { roll: RollMessage | null; onClose: () => void }) {
  const [phase, setPhase] = useState<"tumble" | "settled">("tumble");
  useEffect(() => {
    setPhase("tumble");
    const t = setTimeout(() => setPhase("settled"), 850);
    return () => clearTimeout(t);
  }, [roll]);

  if (!roll) return null;
  const { statLabel, mod, malus, total, fatigueLabel, natural, actor } = roll;
  const critGood = natural === 20;
  const critBad = natural === 1;
  console.log("RollOverlay render", { roll, phase, critGood, critBad });
  return (
    <div className="overlay-backdrop" onClick={onClose}>
      <div className={`roll-card ${phase === "settled" ? "settled" : ""}`} onClick={(e) => e.stopPropagation()}>
        <div className="roll-actor">{actor}</div>
        <div className="roll-card-die">
          {/* <D20Sigil size={110} tumbling={phase === "tumble"} seed={natural + total} /> */}
          <D20Canvas targetResult={natural} onFinished={() => setPhase("settled")} modelUrl={`/models/d20_${STATS.find(s => s.label == statLabel)?.key || 'force'}.glb`}/>
          {/* {phase === "settled" && <div className={`roll-number ${critGood ? "crit-good" : critBad ? "crit-bad" : ""}`}>{natural}</div>} */}
        </div>
        {phase === "settled" && (
          <>
            <div className="roll-stat-label">jet de {statLabel}</div>
            <div className="roll-breakdown">
              <span>dé {natural}</span>
              <span>{fmtMod(mod)} ({fatigueLabel})</span>
              {malus != 0 && <span>{malus} malus</span>}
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
function DiceBelt({ character, onRoll }: { character: Character; onRoll: (stat: StatDef) => void }) {
  const tm = totalMalus(character);
  return (
    <div className="dice-belt">
      <div className="belt-strap" />
      <div className="belt-pendants">
        {STATS.map((s) => {
          const eff = effectiveStat(character.stats[s.key], character.fatigue) - tm;
          return (
            <button key={s.key} className="pendant" onClick={() => onRoll(s)} title={`Lancer ${s.label}`}>
              {/* <D20Sigil size={34} seed={character.stats[s.key] + s.abbr.length} />
               */}
               <Image src={`/dices/${s.key}.png`} width={34} height={34} alt={s.label} />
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
function CharacterSheet({
  character, onUpdate, onRoll, headerLeft, headerRight,
}: {
  character: Character;
  onUpdate: (id: string, fields: Partial<Character>) => void;
  onRoll: (stat: StatDef) => void;
  headerLeft?: React.ReactNode;
  headerRight?: React.ReactNode;
}) {
  const patch = (fields: Partial<Character>) => onUpdate(character.id, fields);
  const patchStat = (key: StatKey, val: number) => patch({ stats: { ...character.stats, [key]: val } });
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
        <div className="section-label">Compétences</div>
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
          <div className="section-label">État du personnage</div>
          <div className="fatigue-row">
            {FATIGUE_LEVELS.map((f) => (
              <button key={f.key} className={`fatigue-chip ${character.fatigue === f.key ? "active" : ""}`} title={f.desc} onClick={() => patch({ fatigue: f.key })}>{f.short}</button>
            ))}
          </div>
          <div className="fatigue-desc">{FATIGUE_LEVELS.find((f) => f.key === character.fatigue)?.desc}</div>

          <div className="section-label" style={{ marginTop: 16 }}>Modificateurs</div>
          <MalusList malus={character.malus} onChange={(m) => patch({ malus: m })} />
        </OrnateFrame>

        <OrnateFrame>
          <div className="section-label">Arme en main</div>
          <input className="weapon-input" value={character.weapon} onChange={(e) => patch({ weapon: e.target.value })} placeholder="Ex : épée courte ébréchée" />
          <div className="section-label" style={{ marginTop: 14 }}>Inventaire</div>
          <InventoryList inventory={character.inventory} onChange={(inv) => patch({ inventory: inv })} />
        </OrnateFrame>
      </div>

      <OrnateFrame style={{ marginTop: 18, marginBottom: 120 }}>
        <div className="section-label">Histoire du héros</div>
        <textarea className="story-area" value={character.story} onChange={(e) => patch({ story: e.target.value })} placeholder="Il était une fois…" rows={7} />
      </OrnateFrame>

      <DiceBelt character={character} onRoll={onRoll} />
    </div>
  );
}

/* ============================================================
   GM CHARACTER LIST
   ============================================================ */
function CharacterList({
  characters, onOpen, onCreate, onDelete, roomCode,
}: {
  characters: Character[];
  onOpen: (id: string) => void;
  onCreate: () => void;
  onDelete: (id: string) => void;
  roomCode: string;
}) {
  return (
    <div className="list-wrap">
      <div className="list-heading">
        <h1>La Taverne</h1>
        <p className="list-sub">Table du Maître du Jeu — code <strong>{roomCode}</strong></p>
      </div>
      {
        characters.length === 0 && (
          <div className="list-sub">
            <p>Personne n&apos;a encore créé de personnage.</p>
          </div>
        )
      }
      <div className="cards-grid">
        {characters.map((c) => (
          <button key={c.id} className="char-card" onClick={() => onOpen(c.id)}>
            <span className={`status-dot ${c.connected ? "on" : "off"}`} title={c.connected ? "Connecté" : "Hors ligne"} />
            {/* <button className="card-delete" onClick={(e) => { e.stopPropagation(); if (window.confirm(`Effacer la page de ${c.charName} ?`)) onDelete(c.id); }} title="Déchirer cette page">✕</button> */}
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
        {/* <button className="char-card new-card" onClick={onCreate}>
          <div className="new-plus">✦</div>
          <div>Nouveau personnage</div>
        </button> */}
      </div>
    </div>
  );
}

/* ============================================================
   LOBBY
   ============================================================ */
function Lobby({
  onHost, onJoin,
}: {
  onHost: (pseudo: string) => void;
  onJoin: (roomCode: string, pseudo: string) => void;
}) {
  const [role, setRole] = useState<"gm" | "player" | null>(null);
  const [pseudo, setPseudo] = useState("");
  const [code, setCode] = useState("");

  return (
    <div className="lobby-wrap">
      <OrnateFrame style={{ maxWidth: 460, margin: "60px auto" }}>
        <h1 className="lobby-title">La Taverne</h1>

        {!role && (
          <div className="role-choice">
            <button className="seal-btn" onClick={() => setRole("gm")}>Je suis le Maître du Jeu</button>
            <button className="seal-btn secondary" onClick={() => setRole("player")}>Je rejoins une table</button>
          </div>
        )}

        {role === "gm" && (
          <div className="role-form">
            <label className="form-label">Votre nom de MJ</label>
            <input className="weapon-input" value={pseudo} onChange={(e) => setPseudo(e.target.value)} placeholder="Le Conteur" />
            <div className="form-actions">
              <button className="seal-btn small secondary" onClick={() => setRole(null)}>Retour</button>
              <button className="seal-btn" disabled={!pseudo.trim()} onClick={() => onHost(pseudo.trim())}>Ouvrir la table</button>
            </div>
          </div>
        )}

        {role === "player" && (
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
function GmTable({ onExit }: { pseudo: string; onExit: () => void }) {
  const [status, setStatus] = useState<"connecting" | "hosting" | "error">("connecting");
  const [roomCode, setRoomCode] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [characters, setCharacters] = useState<Character[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [view, setView] = useState<"list" | "sheet">("list");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [roll, setRoll] = useState<RollMessage | null>(null);
  const [savedNote, setSavedNote] = useState("");

  const peerRef = useRef<Peer | null>(null);
  const connsRef = useRef<Record<string, DataConnection>>({});
  const charactersRef = useRef<Character[]>(characters);
  charactersRef.current = characters;
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const pushToOwner = useCallback((character: Character) => {
    const conn = character.ownerPeerId ? connsRef.current[character.ownerPeerId] : undefined;
    if (conn && conn.open) conn.send({ type: "update", character } as PeerMessage);
  }, []);

  const assignConnection = useCallback((conn: DataConnection, pseudoIn: string) => {
    console.log("assignConnection", conn.peer, pseudoIn);

    setCharacters((prev) => {
      let target = prev.find((c) => !c.connected && c.playerName && c.playerName.trim().toLowerCase() === pseudoIn.trim().toLowerCase());
      let next: Character[];
      if (target) {
        const updated: Character = { ...target, connected: true, ownerPeerId: conn.peer, playerName: pseudoIn };
        next = prev.map((c) => (c.id === target!.id ? updated : c));
        target = updated;
      } else {
        const nc: Character = { ...blankCharacter(), playerName: pseudoIn, charName: pseudoIn, connected: true, ownerPeerId: conn.peer };
        next = [...prev, nc];
        target = nc;
      }
      conn.send({ type: "assigned", character: target } as PeerMessage);
      return next;
    });
  }, []);

  const handleConnData = useCallback((conn: DataConnection, data: PeerMessage) => {
    if (!data || !data.type) return;
    if (data.type === "hello") {
      assignConnection(conn, data.pseudo || "Aventurier");
    } else if (data.type === "update") {
      setCharacters((prev) => prev.map((c) => (c.id === data.character.id && c.ownerPeerId === conn.peer ? { ...data.character, connected: true, ownerPeerId: conn.peer } : c)));
    } else if (data.type === "roll") {
      setRoll(data.roll);
      Object.values(connsRef.current).forEach((c) => {
        if (c.peer !== conn.peer && c.open) c.send({ type: "roll", roll: data.roll } as PeerMessage);
      });
    }
  }, [assignConnection]);

  const hostWithCode = useCallback((code: string, attempt: number) => {
    const p = new Peer(code);
    p.on("open", (id) => {
      peerRef.current = p;
      setRoomCode(id);
      setStatus("hosting");
      window.storage?.set("gm-last-room", id, false).catch(() => { });
    });
    p.on("connection", (conn) => {
      conn.on("open", () => { connsRef.current[conn.peer] = conn; });
      conn.on("data", (data) => handleConnData(conn, data as PeerMessage));
      conn.on("close", () => {
        delete connsRef.current[conn.peer];
        setCharacters((prev) => prev.map((c) => (c.ownerPeerId === conn.peer ? { ...c, connected: false } : c)));
      });
    });
    p.on("error", (err: any) => {
      if (err && err.type === "unavailable-id" && attempt < 5) {
        try { p.destroy(); } catch (e) { }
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
      } catch (e) { }
      if (!cancelled) hostWithCode(starting, 0);
    })();
    return () => {
      cancelled = true;
      try { peerRef.current?.destroy(); } catch (e) { }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // load / persist characters against this room's own storage bucket
  useEffect(() => {
    if (!roomCode) return;
    (async () => {
      try {
        const res = await window.storage.get(`grimoire-room-${roomCode}`, true);
        if (res && res.value) setCharacters(JSON.parse(res.value).map(normalizeCharacter));
      } catch (e) { }
      setLoaded(true);
    })();
  }, [roomCode]);

  useEffect(() => {
    if (!loaded || !roomCode) return;
    const t = setTimeout(async () => {
      try {
        await window.storage.set(`grimoire-room-${roomCode}`, JSON.stringify(characters), true);
        setSavedNote("partie sauvegardée");
        clearTimeout(savedTimer.current);
        savedTimer.current = setTimeout(() => setSavedNote(""), 1400);
      } catch (e) {
        setSavedNote("échec de la sauvegarde");
      }
    }, 450);
    return () => clearTimeout(t);
  }, [characters, loaded, roomCode]);

  const updateCharacter = useCallback((id: string, fields: Partial<Character>) => {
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

  const deleteCharacter = (id: string) => {
    const c = charactersRef.current.find((x) => x.id === id);
    if (c && c.ownerPeerId && connsRef.current[c.ownerPeerId]?.open) {
      connsRef.current[c.ownerPeerId].send({ type: "kicked" } as PeerMessage);
    }
    setCharacters((prev) => prev.filter((x) => x.id !== id));
  };

  const doRoll = (character: Character, stat: StatDef) => {
    const die = 1 + Math.floor(Math.random() * 20);
    const mod = effectiveStat(character.stats[stat.key], character.fatigue);
    const malus = totalMalus(character);
    const total = die + mod - malus;
    const rollMsg: RollMessage = {
      actor: `${actorLabel(character)} (MJ)`,
      statLabel: stat.label,
      die, natural: die, mod, malus, total,
      fatigueLabel: FATIGUE_LEVELS.find((f) => f.key === character.fatigue)?.short,
    };
    setRoll(rollMsg);
    Object.values(connsRef.current).forEach((c) => c.open && c.send({ type: "roll", roll: rollMsg } as PeerMessage));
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
function PlayerTable({ pseudo, roomCode, onExit }: { pseudo: string; roomCode: string; onExit: () => void }) {
  const [status, setStatus] = useState<"connecting" | "connected" | "error" | "kicked" | "disconnected">("connecting");
  const [errorMsg, setErrorMsg] = useState("");
  const [character, setCharacter] = useState<Character | null>(null);
  const [roll, setRoll] = useState<RollMessage | null>(null);
  const peerRef = useRef<Peer | null>(null);
  const connRef = useRef<DataConnection | null>(null);

  const connectFlow = useCallback(() => {
    setStatus("connecting");

    if (connRef.current) {
      connRef.current.close();
      connRef.current = null;
    }
    if (peerRef.current) {
      peerRef.current.destroy();
      peerRef.current = null;
    }

    const p = new Peer();

    peerRef.current = p;

    p.on("open", () => {
      peerRef.current = p;
      const conn = p.connect(roomCode, { reliable: true });
      connRef.current = conn;
      conn.on("open", () => { setStatus("connected"); conn.send({ type: "hello", pseudo } as PeerMessage); });
      conn.on("data", (data) => {
        const msg = data as PeerMessage;
        if (!msg || !msg.type) return;
        if (msg.type === "assigned" || msg.type === "update") setCharacter(normalizeCharacter(msg.character));
        else if (msg.type === "roll") setRoll(msg.roll);
        else if (msg.type === "kicked") setStatus("kicked");
      });
      conn.on("close", () => setStatus("disconnected"));
      conn.on("error", (e: any) => { setStatus("error"); setErrorMsg((e && e.message) || "Connexion perdue."); });
    });
    p.on("error", (e: any) => { setStatus("error"); setErrorMsg((e && e.message) || "Table introuvable."); });
  }, [pseudo, roomCode]);

  useEffect(() => {
    console.log("PlayerTable useEffect", status);
    // if (connectAttempts != 0) return;
    // connectAttempts++;
    connectFlow();
    return () => { try { peerRef.current?.destroy(); } catch (e) { } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateCharacter = useCallback((id: string, fields: Partial<Character>) => {
    setCharacter((prev) => {
      if (!prev) return prev;
      const next = { ...prev, ...fields };
      if (connRef.current && connRef.current.open) connRef.current.send({ type: "update", character: next } as PeerMessage);
      return next;
    });
  }, []);

  const doRoll = (stat: StatDef) => {
    if (!character) return;
    const die = 1 + Math.floor(Math.random() * 20);
    const mod = effectiveStat(character.stats[stat.key], character.fatigue);
    const malus = totalMalus(character);
    const total = die + mod - malus;
    const rollMsg: RollMessage = {
      actor: actorLabel(character),
      statLabel: stat.label,
      die, natural: die, mod, malus, total,
      fatigueLabel: FATIGUE_LEVELS.find((f) => f.key === character.fatigue)?.short,
    };
    setRoll(rollMsg);
    if (connRef.current && connRef.current.open) connRef.current.send({ type: "roll", roll: rollMsg } as PeerMessage);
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
   ROOT COMPONENT
   ============================================================ */
export default function GrimoireJDR() {
  const [session, setSession] = useState<Session | null>(null);

  return (
    <div className="grimoire-app">
      <style>{CSS}</style>
      <GrainOverlay />
      {!session ? (
        <Lobby
          onHost={(pseudo) => setSession({ role: "gm", pseudo })}
          onJoin={(roomCode, pseudo) => { setSession({ role: "player", pseudo, roomCode }); console.log("joining", roomCode, pseudo); }}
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