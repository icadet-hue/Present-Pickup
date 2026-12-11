import * as THREE from 'three';

// In static-hosted builds there is no Socket.IO server. PartyNetwork is
// provided by index.html and works with PeerJS or same-origin browser tabs.
const socket = new window.PartyNetwork();

// --- Game & Upgrade Constants (mirrored for UI pricing & caps) ---
const UPGRADE_CONFIG = {
  speed: { baseCost: 40, scale: 1.65, maxLevel: 5 },
  capacity: { baseCost: 50, scale: 1.7, maxLevel: 6 },
  autoSpeed: { baseCost: 45, scale: 1.7, maxLevel: 5 },
  multiGrab: { baseCost: 75, scale: 1.9, maxLevel: 4 }
};

const ITEM_WEIGHTS = { cookie: 1, candy: 1, present: 2 };
const ITEM_LABELS = {
  cookie: 'Cookie ($10)',
  candy: 'Candy Cane ($25)',
  present: 'Present ($60)'
};
const PRESENT_COLORS = [0xe63946, 0x2a9d8f, 0x3a86ff, 0xffbe0b, 0x9b5de5];

// --- Local State ---
let gamePhase = 'LOBBY'; // 'LOBBY' | 'PLAYING' | 'ENDED'
let localPlayerId = null;
let currentPartyCode = null;
let isHost = false;

let localPlayerState = {
  x: 0,
  z: 10,
  yaw: 0,
  pitch: -0.18,
  cash: 0,
  heldItems: [],
  upgrades: { speed: 1, capacity: 1, autoSpeed: 1, multiGrab: 1 },
  stats: { moveSpeed: 8.5, maxCapacity: 3, autoPickupInterval: 0.55, multiGrabCount: 1 }
};

const remotePlayers = new Map(); // id -> { mesh, heldGroup, nameplateEl, targetX, targetZ, targetRot }
const floorItems = new Map();    // id -> { id, mesh, type, baseY, phase, materials }
const pullingItems = [];         // Animated items pulling & shrinking into player's hands

// Hover & Pickup Input State
let hoveredItemId = null;
let isHoldingGrab = false;
let autoPickupTimer = 0;
let currentTimeRemaining = 300;

// Movement Input State
const keys = { w: false, a: false, s: false, d: false };
let joyVec = { x: 0, z: 0 };
let lastMoveEmit = 0;
let pointerLockReleasedAt = 0;
let pointerLockRequestPending = false;

// --- DOM References ---
const lobbyOverlay = document.getElementById('lobby-overlay');
const lobbyEntry = document.getElementById('lobby-entry');
const lobbyRoom = document.getElementById('lobby-room');
const displayNameInput = document.getElementById('display-name-input');
const joinCodeInput = document.getElementById('join-code-input');
const lobbyError = document.getElementById('lobby-error');
const partyCodeText = document.getElementById('party-code-text');
const rosterList = document.getElementById('party-roster-list');
const rosterCount = document.getElementById('roster-count');
const hostControls = document.getElementById('host-controls');
const waitingHostMsg = document.getElementById('waiting-host-msg');

const gameHud = document.getElementById('game-hud');
const crosshairEl = document.getElementById('crosshair');
const hoverLabelEl = document.getElementById('hover-label');
const pointerLockHint = document.getElementById('pointer-lock-hint');
const hudWave = document.getElementById('hud-wave');
const hudTimer = document.getElementById('hud-timer');
const timerBox = document.getElementById('timer-box');
const buyTimeBtn = document.getElementById('buy-time-btn');
const hudItemsLeft = document.getElementById('hud-items-left');
const waveBanner = document.getElementById('wave-banner');
const hudCash = document.getElementById('hud-cash');
const hudCarry = document.getElementById('hud-carry');
const carryChip = document.getElementById('carry-chip');
const nameplatesLayer = document.getElementById('nameplates-layer');

const summaryOverlay = document.getElementById('summary-overlay');
const summaryTitle = document.getElementById('summary-title');
const summarySubtitle = document.getElementById('summary-subtitle');
const sumWaves = document.getElementById('sum-waves');
const sumTime = document.getElementById('sum-time');
const summaryLeaderboard = document.getElementById('summary-leaderboard');

// --- THREE.JS SCENE SETUP ---
const container = document.getElementById('canvas-container');
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x162432);
scene.fog = new THREE.Fog(0x162432, 32, 72);

const camera = new THREE.PerspectiveCamera(72, window.innerWidth / window.innerHeight, 0.1, 140);
camera.rotation.order = 'YXZ';
scene.add(camera);

// First-person carried items stack attached to camera view
const fpHeldGroup = new THREE.Group();
fpHeldGroup.position.set(0.58, -0.45, -0.95);
camera.add(fpHeldGroup);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
container.appendChild(renderer.domElement);

const raycaster = new THREE.Raycaster();
const centerNDC = new THREE.Vector2(0, 0);

// Lighting
const ambientLight = new THREE.HemisphereLight(0xfff1d6, 0x263849, 1.0);
scene.add(ambientLight);

const dirLight = new THREE.DirectionalLight(0xffe8c2, 1.35);
dirLight.position.set(16, 30, 18);
dirLight.castShadow = true;
dirLight.shadow.mapSize.width = 2048;
dirLight.shadow.mapSize.height = 2048;
dirLight.shadow.camera.near = 5;
dirLight.shadow.camera.far = 75;
const d = 26;
dirLight.shadow.camera.left = -d;
dirLight.shadow.camera.right = d;
dirLight.shadow.camera.top = d;
dirLight.shadow.camera.bottom = -d;
scene.add(dirLight);

// --- BUILD 3D LIVING ROOM ENVIRONMENT ---
function buildEnvironment() {
  const floor = new THREE.Mesh(
    new THREE.BoxGeometry(46, 1, 46),
    new THREE.MeshStandardMaterial({ color: 0x8c5a3c, roughness: 0.75 })
  );
  floor.position.y = -0.5;
  floor.receiveShadow = true;
  scene.add(floor);

  const rug = new THREE.Mesh(
    new THREE.CylinderGeometry(11.5, 11.5, 0.08, 36),
    new THREE.MeshStandardMaterial({ color: 0x9e2a2b, roughness: 0.9 })
  );
  rug.position.y = 0.04;
  rug.receiveShadow = true;
  scene.add(rug);

  const rugTrim = new THREE.Mesh(
    new THREE.RingGeometry(10.8, 11.4, 36),
    new THREE.MeshStandardMaterial({ color: 0xe9c46a, side: THREE.DoubleSide })
  );
  rugTrim.rotation.x = -Math.PI / 2;
  rugTrim.position.y = 0.09;
  scene.add(rugTrim);

  // Walls
  const wallMat = new THREE.MeshStandardMaterial({ color: 0xeaddcf, roughness: 0.85 });
  const trimMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.6 });
  const wallSpecs = [
    { x: 0, z: -22.5, w: 46, d: 1 },
    { x: 0, z: 22.5, w: 46, d: 1 },
    { x: -22.5, z: 0, w: 1, d: 46 },
    { x: 22.5, z: 0, w: 1, d: 46 }
  ];

  for (const w of wallSpecs) {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(w.w, 4.8, w.d), wallMat);
    wall.position.set(w.x, 2.4, w.z);
    wall.receiveShadow = true;
    wall.castShadow = true;
    scene.add(wall);

    const baseboard = new THREE.Mesh(new THREE.BoxGeometry(w.w + 0.1, 0.45, w.d + 0.1), trimMat);
    baseboard.position.set(w.x, 0.225, w.z);
    scene.add(baseboard);
  }

  // Central Stylized Low-Poly Christmas Tree
  const treeGroup = new THREE.Group();
  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.65, 0.85, 2.2, 10),
    new THREE.MeshStandardMaterial({ color: 0x5c3a21 })
  );
  trunk.position.y = 1.1;
  trunk.castShadow = true;
  treeGroup.add(trunk);

  const foliageMat = new THREE.MeshStandardMaterial({ color: 0x1b6b3a, roughness: 0.7 });
  const tiers = [
    { r: 3.1, h: 3.4, y: 3.2 },
    { r: 2.35, h: 3.0, y: 5.2 },
    { r: 1.55, h: 2.6, y: 7.0 }
  ];
  for (const t of tiers) {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(t.r, t.h, 12), foliageMat);
    cone.position.y = t.y;
    cone.castShadow = true;
    cone.receiveShadow = true;
    treeGroup.add(cone);
  }

  const star = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.65, 0),
    new THREE.MeshStandardMaterial({ color: 0xffd166, emissive: 0xf4a261, emissiveIntensity: 0.6 })
  );
  star.position.y = 8.7;
  treeGroup.add(star);

  const orbColors = [0xe63946, 0xffbe0b, 0x3a86ff, 0xffffff];
  for (let i = 0; i < 18; i++) {
    const angle = i * 1.15;
    const h = 2.4 + (i / 18) * 5.2;
    const radius = 2.85 * (1 - (h - 2.0) / 6.8);
    const orb = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 8, 8),
      new THREE.MeshStandardMaterial({
        color: orbColors[i % orbColors.length],
        emissive: orbColors[i % orbColors.length],
        emissiveIntensity: 0.25
      })
    );
    orb.position.set(Math.cos(angle) * radius, h, Math.sin(angle) * radius);
    treeGroup.add(orb);
  }
  scene.add(treeGroup);

  // Drop-Off / Collection Bin Zone at (0, 14)
  const binGroup = new THREE.Group();
  binGroup.position.set(0, 0.05, 14);

  const glowRing = new THREE.Mesh(
    new THREE.RingGeometry(2.8, 3.4, 32),
    new THREE.MeshBasicMaterial({ color: 0x4ade80, side: THREE.DoubleSide })
  );
  glowRing.rotation.x = -Math.PI / 2;
  glowRing.position.y = 0.06;
  binGroup.add(glowRing);

  const glowDisc = new THREE.Mesh(
    new THREE.CircleGeometry(2.8, 32),
    new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.25 })
  );
  glowDisc.rotation.x = -Math.PI / 2;
  glowDisc.position.y = 0.05;
  binGroup.add(glowDisc);

  // Beacon pillar so the drop-off bin is easy to spot in first-person
  const beacon = new THREE.Mesh(
    new THREE.CylinderGeometry(2.8, 2.8, 3.2, 24, 1, true),
    new THREE.MeshBasicMaterial({
      color: 0x4ade80,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false
    })
  );
  beacon.position.y = 1.6;
  binGroup.add(beacon);

  const crate = new THREE.Mesh(
    new THREE.BoxGeometry(2.4, 1.1, 1.8),
    new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.5 })
  );
  crate.position.y = 0.55;
  crate.castShadow = true;
  binGroup.add(crate);

  const crateInner = new THREE.Mesh(
    new THREE.BoxGeometry(2.1, 0.2, 1.5),
    new THREE.MeshBasicMaterial({ color: 0x86efac })
  );
  crateInner.position.y = 1.05;
  binGroup.add(crateInner);

  scene.add(binGroup);
}

buildEnvironment();

// --- 3D PRIMITIVE FACTORY ---
function createItemMesh(type, colorIndex = 0) {
  const group = new THREE.Group();
  const materials = [];

  if (type === 'cookie') {
    const cookieMat = new THREE.MeshStandardMaterial({ color: 0xc68642, roughness: 0.8 });
    materials.push(cookieMat);
    const cookie = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.18, 12), cookieMat);
    cookie.castShadow = true;
    group.add(cookie);

    const chipMat = new THREE.MeshStandardMaterial({ color: 0x3d1e0d });
    materials.push(chipMat);
    for (let i = 0; i < 4; i++) {
      const chip = new THREE.Mesh(new THREE.SphereGeometry(0.075, 6, 6), chipMat);
      chip.position.set(Math.cos(i * 1.6) * 0.21, 0.09, Math.sin(i * 1.6) * 0.21);
      group.add(chip);
    }
  } else if (type === 'candy') {
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xe63946 });
    materials.push(whiteMat, stripeMat);

    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.58, 6, 10), whiteMat);
    body.rotation.z = Math.PI / 3;
    body.castShadow = true;
    group.add(body);

    for (const offset of [-0.2, 0, 0.2]) {
      const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.11, 10), stripeMat);
      stripe.position.x = offset;
      stripe.rotation.z = Math.PI / 3;
      group.add(stripe);
    }
  } else {
    const boxColor = PRESENT_COLORS[colorIndex % PRESENT_COLORS.length];
    const boxMat = new THREE.MeshStandardMaterial({ color: boxColor, roughness: 0.45 });
    const ribbonMat = new THREE.MeshStandardMaterial({ color: 0xffd166, emissive: 0xf4a261, emissiveIntensity: 0.2 });
    materials.push(boxMat, ribbonMat);

    const box = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.92, 0.92), boxMat);
    box.castShadow = true;
    group.add(box);

    const r1 = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.96, 0.18), ribbonMat);
    const r2 = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.96, 0.96), ribbonMat);
    group.add(r1, r2);
  }

  return { group, materials };
}

function createRemoteCharacter(colorHex) {
  const group = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.5 });
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.55, 1.2, 14), bodyMat);
  torso.position.y = 0.6;
  torso.castShadow = true;
  group.add(torso);

  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.42, 14, 14),
    new THREE.MeshStandardMaterial({ color: 0xffddb3, roughness: 0.6 })
  );
  head.position.y = 1.5;
  head.castShadow = true;
  group.add(head);

  const hat = new THREE.Mesh(
    new THREE.ConeGeometry(0.42, 0.75, 12),
    new THREE.MeshStandardMaterial({ color: colorHex })
  );
  hat.position.y = 2.05;
  group.add(hat);

  const pom = new THREE.Mesh(
    new THREE.SphereGeometry(0.13, 8, 8),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  pom.position.y = 2.45;
  group.add(pom);

  const heldGroup = new THREE.Group();
  heldGroup.position.set(0, 0.95, 0.68);
  group.add(heldGroup);

  return { group, heldGroup };
}

function rebuildHeldItemsVisual(targetGroup, heldItems, isFirstPerson = false) {
  while (targetGroup.children.length > 0) {
    targetGroup.remove(targetGroup.children[0]);
  }
  heldItems.forEach((item, index) => {
    const { group } = createItemMesh(item.type, item.colorIndex);
    group.scale.setScalar(isFirstPerson ? 0.32 : 0.55);
    group.position.y = index * (isFirstPerson ? 0.22 : 0.42);
    targetGroup.add(group);
  });
}

// --- ENTITY & ITEM MANAGEMENT ---
function clearAllEntities() {
  for (const p of remotePlayers.values()) {
    scene.remove(p.mesh);
    p.nameplateEl.remove();
  }
  remotePlayers.clear();

  for (const item of floorItems.values()) {
    scene.remove(item.mesh);
  }
  floorItems.clear();

  for (const anim of pullingItems) {
    scene.remove(anim.mesh);
  }
  pullingItems.length = 0;

  while (fpHeldGroup.children.length > 0) {
    fpHeldGroup.remove(fpHeldGroup.children[0]);
  }
  nameplatesLayer.innerHTML = '';
  setHoveredItem(null);
}

function addOrUpdatePlayer(pData) {
  if (pData.id === localPlayerId) {
    localPlayerState.x = pData.x;
    localPlayerState.z = pData.z;
    localPlayerState.yaw = Math.PI;
    localPlayerState.pitch = -0.18;
    localPlayerState.cash = pData.cash;
    localPlayerState.heldItems = pData.heldItems || [];
    localPlayerState.upgrades = pData.upgrades || localPlayerState.upgrades;
    localPlayerState.stats = pData.stats || {
      moveSpeed: 8.5 * (1 + ((localPlayerState.upgrades.speed || 1) - 1) * 0.15),
      maxCapacity: 3 + ((localPlayerState.upgrades.capacity || 1) - 1) * 2,
      autoPickupInterval: 0.55,
      multiGrabCount: localPlayerState.upgrades.multiGrab || 1
    };

    camera.position.set(pData.x, 1.68, pData.z);
    rebuildHeldItemsVisual(fpHeldGroup, localPlayerState.heldItems, true);
    updateHud();
  } else {
    let remote = remotePlayers.get(pData.id);
    if (!remote) {
      const char = createRemoteCharacter(pData.color);
      scene.add(char.group);

      const nameplate = document.createElement('div');
      nameplate.className = 'nameplate';
      nameplate.textContent = pData.name;
      nameplate.style.borderColor = pData.color;
      nameplatesLayer.appendChild(nameplate);

      remote = {
        mesh: char.group,
        heldGroup: char.heldGroup,
        nameplateEl: nameplate,
        targetX: pData.x,
        targetZ: pData.z,
        targetRot: pData.rotation
      };
      remotePlayers.set(pData.id, remote);
    }
    remote.mesh.position.set(pData.x, 0, pData.z);
    remote.mesh.rotation.y = pData.rotation;
    remote.targetX = pData.x;
    remote.targetZ = pData.z;
    remote.targetRot = pData.rotation;
    rebuildHeldItemsVisual(remote.heldGroup, pData.heldItems || [], false);
  }
}

function syncFloorItems(itemsArray) {
  for (const existing of floorItems.values()) {
    scene.remove(existing.mesh);
  }
  floorItems.clear();
  setHoveredItem(null);

  for (const item of itemsArray) {
    const { group, materials } = createItemMesh(item.type, item.colorIndex);
    const baseY = item.type === 'present' ? 0.48 : 0.25;
    group.position.set(item.x, baseY, item.z);
    group.rotation.y = item.rotation;

    // Tag all child meshes with itemId for Raycaster lookup
    group.traverse((child) => {
      if (child.isMesh) {
        child.userData.itemId = item.id;
      }
    });

    scene.add(group);
    floorItems.set(item.id, {
      id: item.id,
      mesh: group,
      type: item.type,
      baseY,
      phase: Math.random() * Math.PI * 2,
      materials
    });
  }
  hudItemsLeft.textContent = floorItems.size;
}

// --- HOVER HIGHLIGHT & PULL/SHRINK ANIMATION ---
function setHoveredItem(newItemId) {
  if (hoveredItemId === newItemId) return;

  // Clear highlight on previous hovered item
  if (hoveredItemId && floorItems.has(hoveredItemId)) {
    const prev = floorItems.get(hoveredItemId);
    for (const mat of prev.materials) {
      if (mat.emissive) {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
      }
    }
    prev.mesh.scale.setScalar(1.0);
  }

  hoveredItemId = newItemId;

  // Apply bright highlight glow on newly hovered item
  if (hoveredItemId && floorItems.has(hoveredItemId)) {
    const curr = floorItems.get(hoveredItemId);
    for (const mat of curr.materials) {
      if (mat.emissive) {
        mat.emissive.setHex(0xffe066);
        mat.emissiveIntensity = 0.55;
      }
    }
    curr.mesh.scale.setScalar(1.12);

    crosshairEl.classList.add('active-target');
    hoverLabelEl.textContent = `✋ ${ITEM_LABELS[curr.type]} — Near & aiming`;
    hoverLabelEl.classList.remove('hidden');
  } else {
    crosshairEl.classList.remove('active-target');
    hoverLabelEl.classList.add('hidden');
  }
}

function triggerPullAndShrinkAnimation(itemEntry, pickerPlayerId) {
  // Detach from floorItems and spawn a pull-and-shrink animation toward the picker
  scene.remove(itemEntry.mesh);
  floorItems.delete(itemEntry.id);
  if (hoveredItemId === itemEntry.id) setHoveredItem(null);

  const animMesh = itemEntry.mesh.clone();
  scene.add(animMesh);

  pullingItems.push({
    mesh: animMesh,
    startPos: animMesh.position.clone(),
    pickerPlayerId,
    progress: 0,
    duration: 0.24
  });
}

function attemptGrabHoveredItem() {
  if (gamePhase !== 'PLAYING' || !hoveredItemId) return;

  const usedWeight = localPlayerState.heldItems.reduce((sum, i) => sum + ITEM_WEIGHTS[i.type], 0);
  if (usedWeight >= localPlayerState.stats.maxCapacity) {
    hoverLabelEl.textContent = '🎒 Bag Full! Drop at Green Bin';
    hoverLabelEl.classList.remove('hidden');
    return;
  }

  socket.emit('pickupItem', { targetItemId: hoveredItemId });
}

// --- HUD & SHOP UI UPDATES ---
function formatTime(sec) {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function getUpgradeCost(type, level) {
  const cfg = UPGRADE_CONFIG[type];
  return Math.round(cfg.baseCost * Math.pow(cfg.scale, level - 1));
}

function updateHud() {
  hudCash.textContent = `${localPlayerState.cash}`;
  const canBuyTime = gamePhase === 'PLAYING' && currentTimeRemaining > 0 && currentTimeRemaining <= 120;
  buyTimeBtn.classList.toggle('available', canBuyTime);
  buyTimeBtn.disabled = !canBuyTime || localPlayerState.cash < 50;
  buyTimeBtn.classList.toggle('affordable', canBuyTime && localPlayerState.cash >= 50);

  if (!localPlayerState.stats) {
    localPlayerState.stats = {
      moveSpeed: 8.5,
      maxCapacity: 3,
      autoPickupInterval: 0.55,
      multiGrabCount: 1
    };
  }

  const usedWeight = localPlayerState.heldItems.reduce((sum, i) => sum + ITEM_WEIGHTS[i.type], 0);
  const maxCap = localPlayerState.stats.maxCapacity;
  hudCarry.textContent = `${usedWeight} / ${maxCap}`;
  carryChip.classList.toggle('full', usedWeight >= maxCap);

  for (const type of ['speed', 'capacity', 'autoSpeed', 'multiGrab']) {
    const lvl = localPlayerState.upgrades[type];
    const maxLvl = UPGRADE_CONFIG[type].maxLevel;
    const btn = document.getElementById(`upg-${type}`);
    const lvlEl = document.getElementById(`lvl-${type}`);
    const costEl = document.getElementById(`cost-${type}`);

    lvlEl.textContent = lvl >= maxLvl ? 'MAX' : `Lv ${lvl}/${maxLvl}`;
    if (lvl >= maxLvl) {
      costEl.textContent = 'MAXED';
      btn.disabled = true;
      btn.classList.remove('affordable');
    } else {
      const cost = getUpgradeCost(type, lvl);
      costEl.textContent = `$${cost}`;
      const canAfford = localPlayerState.cash >= cost;
      btn.disabled = !canAfford;
      btn.classList.toggle('affordable', canAfford);
    }
  }
}

function showWaveBanner(text) {
  waveBanner.textContent = text;
  waveBanner.classList.remove('hidden');
  clearTimeout(waveBanner._timeout);
  waveBanner._timeout = setTimeout(() => {
    waveBanner.classList.add('hidden');
  }, 2400);
}

// --- LOBBY & LEAVE PARTY UI EVENTS ---
document.getElementById('create-party-btn').addEventListener('click', () => {
  lobbyError.textContent = '';
  socket.emit('createParty', { name: displayNameInput.value });
});

document.getElementById('join-party-btn').addEventListener('click', () => {
  lobbyError.textContent = '';
  const code = joinCodeInput.value.trim();
  if (!code) {
    lobbyError.textContent = 'Please enter a Party Join Code.';
    return;
  }
  socket.emit('joinParty', { code, name: displayNameInput.value });
});

document.getElementById('copy-code-btn').addEventListener('click', () => {
  if (!currentPartyCode) return;
  navigator.clipboard.writeText(currentPartyCode);
  const btn = document.getElementById('copy-code-btn');
  btn.textContent = '✅ Copied!';
  setTimeout(() => (btn.textContent = '📋 Copy Code'), 1500);
});

document.getElementById('start-round-btn').addEventListener('click', () => {
  socket.emit('startRound');
});

document.getElementById('return-lobby-btn').addEventListener('click', () => {
  socket.emit('returnToLobby');
});

buyTimeBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  socket.emit('buyTime');
});

function handleLeavePartyClick() {
  if (document.pointerLockElement) {
    document.exitPointerLock();
  }
  socket.emit('leaveParty');
}

document.getElementById('lobby-leave-btn').addEventListener('click', handleLeavePartyClick);
document.getElementById('ingame-leave-btn').addEventListener('click', handleLeavePartyClick);
document.getElementById('summary-leave-btn').addEventListener('click', handleLeavePartyClick);

document.querySelectorAll('.upgrade-btn').forEach((btn) => {
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const type = btn.dataset.type;
    socket.emit('buyUpgrade', { type });
  });
});

function renderLobbyRoom(lobby) {
  currentPartyCode = lobby.code;
  isHost = lobby.hostId === socket.id;

  lobbyEntry.classList.add('hidden');
  lobbyRoom.classList.remove('hidden');
  partyCodeText.textContent = lobby.code;
  rosterCount.textContent = `${lobby.players.length} / 6`;

  rosterList.innerHTML = '';
  for (const p of lobby.players) {
    const li = document.createElement('li');
    li.className = 'roster-item';
    li.innerHTML = `
      <div>
        <span class="player-dot" style="background:${p.color}"></span>
        <span>${p.name} ${p.id === socket.id ? '(You)' : ''}</span>
      </div>
      ${p.isHost ? '<span class="host-badge">HOST</span>' : ''}
    `;
    rosterList.appendChild(li);
  }

  hostControls.classList.toggle('hidden', !isHost);
  waitingHostMsg.classList.toggle('hidden', isHost);
}

// --- SOCKET.IO LISTENERS ---
socket.on('connect', () => {
  localPlayerId = socket.id;
});

socket.on('partyError', (msg) => {
  lobbyError.textContent = msg;
});

socket.on('partyJoined', (lobby) => {
  renderLobbyRoom(lobby);
});

socket.on('lobbyUpdated', (lobby) => {
  renderLobbyRoom(lobby);
});

socket.on('leftPartyConfirmed', () => {
  gamePhase = 'LOBBY';
  currentPartyCode = null;
  isHost = false;
  isHoldingGrab = false;
  clearAllEntities();

  gameHud.classList.add('hidden');
  summaryOverlay.classList.add('hidden');
  lobbyOverlay.classList.remove('hidden');
  lobbyRoom.classList.add('hidden');
  lobbyEntry.classList.remove('hidden');
  lobbyError.textContent = '';
});

socket.on('gameStarted', (state) => {
  gamePhase = 'PLAYING';
  currentTimeRemaining = state.timeRemaining;
  lobbyOverlay.classList.add('hidden');
  summaryOverlay.classList.add('hidden');
  gameHud.classList.remove('hidden');

  clearAllEntities();
  hudWave.textContent = `${state.wave} / ${state.totalWaves}`;
  hudTimer.textContent = formatTime(state.timeRemaining);
  timerBox.classList.remove('urgent');

  syncFloorItems(state.items);
  for (const p of state.players) {
    addOrUpdatePlayer(p);
  }
  showWaveBanner(`🎄 Wave ${state.wave}!`);
});

socket.on('playerMoved', ({ id, x, z, rotation }) => {
  const remote = remotePlayers.get(id);
  if (remote) {
    remote.targetX = x;
    remote.targetZ = z;
    remote.targetRot = rotation;
  }
});

socket.on('itemsPickedUp', ({ playerId, itemIds, heldItems }) => {
  for (const id of itemIds) {
    const entry = floorItems.get(id);
    if (entry) {
      triggerPullAndShrinkAnimation(entry, playerId);
    }
  }
  hudItemsLeft.textContent = floorItems.size;

  if (playerId === localPlayerId) {
    localPlayerState.heldItems = heldItems;
    rebuildHeldItemsVisual(fpHeldGroup, heldItems, true);
    updateHud();
  } else {
    const remote = remotePlayers.get(playerId);
    if (remote) rebuildHeldItemsVisual(remote.heldGroup, heldItems, false);
  }
});

socket.on('itemsDeposited', ({ playerId, cash }) => {
  if (playerId === localPlayerId) {
    localPlayerState.heldItems = [];
    localPlayerState.cash = cash;
    rebuildHeldItemsVisual(fpHeldGroup, [], true);
    updateHud();
  } else {
    const remote = remotePlayers.get(playerId);
    if (remote) rebuildHeldItemsVisual(remote.heldGroup, [], false);
  }
});

socket.on('waveStarted', ({ wave, totalWaves, items }) => {
  hudWave.textContent = `${wave} / ${totalWaves}`;
  syncFloorItems(items);
  showWaveBanner(`✨ Wave ${wave}!`);
});

socket.on('timerTick', ({ timeRemaining }) => {
  currentTimeRemaining = timeRemaining;
  hudTimer.textContent = formatTime(timeRemaining);
  timerBox.classList.toggle('urgent', timeRemaining <= 30);
  updateHud();
});

socket.on('timePurchased', ({ playerId, cash, timeRemaining }) => {
  currentTimeRemaining = timeRemaining;
  hudTimer.textContent = formatTime(timeRemaining);
  if (playerId === localPlayerId) {
    localPlayerState.cash = cash;
  }
  updateHud();
  showWaveBanner('⏱️ 30 seconds added!');
});

socket.on('upgradePurchased', ({ playerId, cash, upgrades, stats }) => {
  if (playerId && playerId !== localPlayerId) return;
  localPlayerState.cash = cash;
  localPlayerState.upgrades = upgrades;
  localPlayerState.stats = stats;
  updateHud();
});

socket.on('roundEnded', (summary) => {
  gamePhase = 'ENDED';
  isHoldingGrab = false;
  if (document.pointerLockElement) document.exitPointerLock();

  gameHud.classList.add('hidden');
  summaryOverlay.classList.remove('hidden');

  summaryTitle.textContent = summary.victory ? '🎉 Festive Victory!' : '⏰ Time Up!';
  summarySubtitle.textContent = summary.victory
    ? 'All 15 waves cleaned before the clock ran out!'
    : `You cleared ${summary.wavesCleared} of ${summary.totalWaves} waves.`;

  sumWaves.textContent = `${summary.wavesCleared} / ${summary.totalWaves}`;
  sumTime.textContent = formatTime(summary.timeRemaining);

  summaryLeaderboard.innerHTML = '';
  summary.players.forEach((p, idx) => {
    const li = document.createElement('li');
    li.className = 'roster-item';
    li.innerHTML = `
      <div>
        <strong>#${idx + 1}</strong>
        <span class="player-dot" style="background:${p.color}; margin-left:6px;"></span>
        <span>${p.name}</span>
      </div>
      <span>🧹 ${p.itemsCleaned} items ($${p.cash})</span>
    `;
    summaryLeaderboard.appendChild(li);
  });
});

socket.on('returnedToLobby', (lobby) => {
  gamePhase = 'LOBBY';
  clearAllEntities();
  summaryOverlay.classList.add('hidden');
  gameHud.classList.add('hidden');
  lobbyOverlay.classList.remove('hidden');
  renderLobbyRoom(lobby);
});

socket.on('playerLeft', ({ leftPlayerId, lobby }) => {
  const remote = remotePlayers.get(leftPlayerId);
  if (remote) {
    scene.remove(remote.mesh);
    remote.nameplateEl.remove();
    remotePlayers.delete(leftPlayerId);
  }
  renderLobbyRoom(lobby);
});

// --- FIRST-PERSON MOUSE LOOK, CLICK-TO-GRAB & KEYBOARD CONTROLS ---
renderer.domElement.addEventListener('mousedown', (e) => {
  if (gamePhase !== 'PLAYING' || e.button !== 0) return;

  // Request PointerLock on desktop if not yet locked
  if (!isTouchDevice && document.pointerLockElement !== renderer.domElement) {
    const timeSinceRelease = performance.now() - pointerLockReleasedAt;
    if (!pointerLockRequestPending && timeSinceRelease > 350) {
      pointerLockRequestPending = true;
      try {
        const request = renderer.domElement.requestPointerLock();
        if (request && typeof request.catch === 'function') {
          request.catch(() => {
            pointerLockRequestPending = false;
          });
        }
      } catch {
        pointerLockRequestPending = false;
      }
    }
  }

  isHoldingGrab = true;
  autoPickupTimer = 0;
  attemptGrabHoveredItem();
});

window.addEventListener('mouseup', (e) => {
  if (e.button === 0) {
    isHoldingGrab = false;
  }
});

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === renderer.domElement;
  pointerLockHint.classList.toggle('hidden', locked);
  pointerLockRequestPending = false;
  if (!locked) {
    pointerLockReleasedAt = performance.now();
    isHoldingGrab = false;
  }
});

document.addEventListener('mousemove', (e) => {
  if (gamePhase !== 'PLAYING') return;
  if (document.pointerLockElement === renderer.domElement) {
    const sensitivity = 0.0023;
    localPlayerState.yaw -= e.movementX * sensitivity;
    localPlayerState.pitch = Math.max(
      -Math.PI / 2.3,
      Math.min(Math.PI / 2.5, localPlayerState.pitch - e.movementY * sensitivity)
    );
  }
});

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'w' || e.key === 'ArrowUp') keys.w = true;
  if (k === 's' || e.key === 'ArrowDown') keys.s = true;
  if (k === 'a' || e.key === 'ArrowLeft') keys.a = true;
  if (k === 'd' || e.key === 'ArrowRight') keys.d = true;
});

window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (k === 'w' || e.key === 'ArrowUp') keys.w = false;
  if (k === 's' || e.key === 'ArrowDown') keys.s = false;
  if (k === 'a' || e.key === 'ArrowLeft') keys.a = false;
  if (k === 'd' || e.key === 'ArrowRight') keys.d = false;
});

// --- MOBILE / TOUCH JOYSTICK, LOOK DRAG & GRAB BUTTON ---
const joystickZone = document.getElementById('joystick-zone');
const joystickBase = document.getElementById('joystick-base');
const joystickStick = document.getElementById('joystick-stick');
const toggleJoystickBtn = document.getElementById('toggle-joystick-btn');
const mobileGrabBtn = document.getElementById('mobile-grab-btn');

const isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;
if (isTouchDevice) {
  joystickZone.classList.remove('hidden');
  pointerLockHint.classList.add('hidden');
}

toggleJoystickBtn.addEventListener('click', () => {
  joystickZone.classList.toggle('hidden');
});

mobileGrabBtn.addEventListener('touchstart', (e) => {
  e.preventDefault();
  isHoldingGrab = true;
  autoPickupTimer = 0;
  attemptGrabHoveredItem();
}, { passive: false });

mobileGrabBtn.addEventListener('touchend', () => {
  isHoldingGrab = false;
});

// Touch drag on canvas to look around in first-person
let lookTouchId = null;
let lastTouchX = 0;
let lastTouchY = 0;

renderer.domElement.addEventListener('touchstart', (e) => {
  if (gamePhase !== 'PLAYING') return;
  for (const touch of e.changedTouches) {
    if (lookTouchId === null) {
      lookTouchId = touch.identifier;
      lastTouchX = touch.clientX;
      lastTouchY = touch.clientY;
    }
  }
});

renderer.domElement.addEventListener('touchmove', (e) => {
  if (gamePhase !== 'PLAYING' || lookTouchId === null) return;
  for (const touch of e.changedTouches) {
    if (touch.identifier === lookTouchId) {
      const dx = touch.clientX - lastTouchX;
      const dy = touch.clientY - lastTouchY;
      lastTouchX = touch.clientX;
      lastTouchY = touch.clientY;

      localPlayerState.yaw -= dx * 0.005;
      localPlayerState.pitch = Math.max(
        -Math.PI / 2.3,
        Math.min(Math.PI / 2.5, localPlayerState.pitch - dy * 0.005)
      );
    }
  }
});

renderer.domElement.addEventListener('touchend', (e) => {
  for (const touch of e.changedTouches) {
    if (touch.identifier === lookTouchId) {
      lookTouchId = null;
    }
  }
});

let joystickActive = false;
const maxJoyRadius = 36;

function handleJoystickMove(clientX, clientY) {
  const rect = joystickBase.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;

  let dx = clientX - centerX;
  let dy = clientY - centerY;
  const dist = Math.hypot(dx, dy);

  if (dist > maxJoyRadius) {
    dx = (dx / dist) * maxJoyRadius;
    dy = (dy / dist) * maxJoyRadius;
  }

  joystickStick.style.transform = `translate(${dx}px, ${dy}px)`;
  joyVec.x = dx / maxJoyRadius;
  joyVec.z = dy / maxJoyRadius;
}

function resetJoystick() {
  joystickActive = false;
  joystickStick.style.transform = 'translate(0px, 0px)';
  joyVec.x = 0;
  joyVec.z = 0;
}

joystickBase.addEventListener('touchstart', (e) => {
  e.preventDefault();
  joystickActive = true;
  handleJoystickMove(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: false });

joystickBase.addEventListener('touchmove', (e) => {
  e.preventDefault();
  if (!joystickActive) return;
  handleJoystickMove(e.touches[0].clientX, e.touches[0].clientY);
}, { passive: false });

joystickBase.addEventListener('touchend', resetJoystick);
joystickBase.addEventListener('touchcancel', resetJoystick);

// --- MAIN ANIMATION & FIRST-PERSON GAME LOOP ---
const clock = new THREE.Clock();
const tempVec3 = new THREE.Vector3();

function updateRaycasterHover() {
  if (floorItems.size === 0) {
    setHoveredItem(null);
    return;
  }

  raycaster.setFromCamera(centerNDC, camera);
  raycaster.far = 6.2; // First-person reach distance

  const candidateMeshes = [];
  for (const entry of floorItems.values()) {
    candidateMeshes.push(entry.mesh);
  }

  const hits = raycaster.intersectObjects(candidateMeshes, true);
  if (hits.length > 0) {
    let hitObj = hits[0].object;
    while (hitObj && !hitObj.userData.itemId) {
      hitObj = hitObj.parent;
    }
    if (hitObj && hitObj.userData.itemId) {
      setHoveredItem(hitObj.userData.itemId);
      return;
    }
  }

  // Proximity targeting: nearby items do not need to sit perfectly under the crosshair.
  const forward = new THREE.Vector3();
  camera.getWorldDirection(forward);
  let nearest = null;
  let nearestScore = Infinity;
  for (const entry of floorItems.values()) {
    const position = entry.mesh.position.clone();
    const toItem = position.sub(camera.position);
    const distance = toItem.length();
    if (distance > 6.2) continue;
    toItem.normalize();
    const aimingAngle = Math.acos(Math.max(-1, Math.min(1, forward.dot(toItem))));
    if (aimingAngle > 0.42) continue;
    const score = distance + aimingAngle * 2;
    if (score < nearestScore) {
      nearestScore = score;
      nearest = entry;
    }
  }
  setHoveredItem(nearest ? nearest.id : null);
}

function updatePullingAnimations(dt) {
  for (let i = pullingItems.length - 1; i >= 0; i--) {
    const anim = pullingItems[i];
    anim.progress += dt / anim.duration;

    if (anim.progress >= 1) {
      scene.remove(anim.mesh);
      pullingItems.splice(i, 1);
      continue;
    }

    // Determine target hand world position
    const targetPos = new THREE.Vector3();
    if (anim.pickerPlayerId === localPlayerId) {
      fpHeldGroup.getWorldPosition(targetPos);
    } else if (remotePlayers.has(anim.pickerPlayerId)) {
      remotePlayers.get(anim.pickerPlayerId).heldGroup.getWorldPosition(targetPos);
    } else {
      targetPos.copy(anim.startPos);
    }

    // Ease-in pull curve + shrink scale
    const t = anim.progress * anim.progress;
    anim.mesh.position.lerpVectors(anim.startPos, targetPos, t);
    anim.mesh.position.y += Math.sin(anim.progress * Math.PI) * 0.45;
    const scale = Math.max(0.05, 1 - t * 0.85);
    anim.mesh.scale.setScalar(scale);
    anim.mesh.rotation.y += dt * 12;
  }
}

function updateNameplates() {
  for (const remote of remotePlayers.values()) {
    tempVec3.set(remote.mesh.position.x, 2.75, remote.mesh.position.z);
    tempVec3.project(camera);

    if (tempVec3.z > 1) {
      remote.nameplateEl.style.display = 'none';
    } else {
      remote.nameplateEl.style.display = 'block';
      const screenX = (tempVec3.x * 0.5 + 0.5) * window.innerWidth;
      const screenY = (-tempVec3.y * 0.5 + 0.5) * window.innerHeight;
      remote.nameplateEl.style.left = `${screenX}px`;
      remote.nameplateEl.style.top = `${screenY}px`;
    }
  }
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.05);
  const elapsed = clock.getElapsedTime();

  // Gentle idle bob & spin on floor items
  for (const item of floorItems.values()) {
    item.mesh.position.y = item.baseY + Math.sin(elapsed * 3 + item.phase) * 0.06;
    item.mesh.rotation.y += dt * 1.1;
  }

  updatePullingAnimations(dt);

  if (gamePhase === 'LOBBY') {
    camera.rotation.order = 'YXZ';
    const camAngle = elapsed * 0.22;
    camera.position.set(Math.sin(camAngle) * 24, 15, Math.cos(camAngle) * 24);
    camera.lookAt(0, 2, 0);
  } else if (gamePhase === 'PLAYING') {
    // Apply first-person camera orientation
    camera.rotation.y = localPlayerState.yaw;
    camera.rotation.x = localPlayerState.pitch;

    // First-person movement relative to look yaw
    const forwardInput = (keys.w ? 1 : 0) - (keys.s ? 1 : 0) - joyVec.z;
    const strafeInput = (keys.d ? 1 : 0) - (keys.a ? 1 : 0) + joyVec.x;

    const forwardVecX = -Math.sin(localPlayerState.yaw);
    const forwardVecZ = -Math.cos(localPlayerState.yaw);
    const rightVecX = Math.cos(localPlayerState.yaw);
    const rightVecZ = -Math.sin(localPlayerState.yaw);

    let moveX = forwardVecX * forwardInput + rightVecX * strafeInput;
    let moveZ = forwardVecZ * forwardInput + rightVecZ * strafeInput;

    const len = Math.hypot(moveX, moveZ);
    if (len > 0.05) {
      if (len > 1) {
        moveX /= len;
        moveZ /= len;
      }

      const speed = localPlayerState.stats.moveSpeed;
      let nextX = localPlayerState.x + moveX * speed * dt;
      let nextZ = localPlayerState.z + moveZ * speed * dt;

      // Keep outside central Christmas tree trunk radius (2.2)
      const distTree = Math.hypot(nextX, nextZ);
      if (distTree < 2.2) {
        const pushAngle = Math.atan2(nextZ, nextX);
        nextX = Math.cos(pushAngle) * 2.2;
        nextZ = Math.sin(pushAngle) * 2.2;
      }

      // Clamp inside room walls
      localPlayerState.x = Math.max(-21, Math.min(21, nextX));
      localPlayerState.z = Math.max(-21, Math.min(21, nextZ));

      // Subtle walking head-bob
      const bob = Math.sin(elapsed * 12) * 0.045;
      camera.position.set(localPlayerState.x, 1.68 + bob, localPlayerState.z);
    } else {
      camera.position.set(localPlayerState.x, 1.68, localPlayerState.z);
    }

    // Throttle network updates (position + facing yaw)
    const now = performance.now();
    if (now - lastMoveEmit > 33) {
      lastMoveEmit = now;
      socket.emit('playerMove', {
        x: localPlayerState.x,
        z: localPlayerState.z,
        rotation: localPlayerState.yaw + Math.PI
      });
    }

    // Update crosshair hover highlight & hold-click auto-pickup
    updateRaycasterHover();
    if (hoveredItemId) {
      autoPickupTimer += dt;
      if (autoPickupTimer >= localPlayerState.stats.autoPickupInterval) {
        autoPickupTimer = 0;
        attemptGrabHoveredItem();
      }
    }

    // Interpolate remote players smoothly
    for (const remote of remotePlayers.values()) {
      remote.mesh.position.x = THREE.MathUtils.lerp(remote.mesh.position.x, remote.targetX, 12 * dt);
      remote.mesh.position.z = THREE.MathUtils.lerp(remote.mesh.position.z, remote.targetZ, 12 * dt);
      remote.mesh.rotation.y = remote.targetRot;
    }

    updateNameplates();
  }

  renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

animate();