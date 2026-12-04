'use client';

// The desk drawn in the language of "The Shape of a Trade": hairlines, small nodes and dust on a
// near-black field. Capital is dust: each point is a slice of the owner's money, resting in the
// vault as a lattice or spread across a venue's price range as a cloud.
import { useEffect, useRef } from 'react';
import * as THREE from 'three';

export const INK = '#e8e4da', DIM = '#8a877e', STEEL = '#9fb4c7', AMBER = '#ffb24a', ROSE = '#ff5a5f';
const WIDTH = 24;                                  // world units across; height follows the window
const HUB = [5.4, 1.9], RADIUS = 3.5;
const ring = (degrees) => [HUB[0] + RADIUS * Math.cos(degrees * Math.PI / 180), HUB[1] + RADIUS * Math.sin(degrees * Math.PI / 180)];
const AGENT_AT = { Hub: HUB, Analyst: ring(126), Quant: ring(54), 'Risk Officer': ring(-18), Executor: ring(-90), Owner: ring(-162), Data: [-0.3, 5.6] };
const BASE = -5.1;                                 // the line the capital rests on
const VENUE_X = { saucerswap: -9.9, robinhood: -6.5, uniswap: -3.1 };
const HALF = 1.35;                                 // half the width of a venue's price axis
const VAULT = { x: 0.9, size: 1.5 };
const COUNT = 260;
const at = ([x, y], z = 0) => new THREE.Vector3(x, y, z);

function build(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x06070b);
  container.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-WIDTH / 2, WIDTH / 2, 1, -1, -10, 10);
  const add = (item) => { scene.add(item); return item; };
  const line = (points, color = INK, opacity = 1) => add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color, transparent: true, opacity })));
  const disc = (radius, color, opacity = 1) => new THREE.Mesh(new THREE.CircleGeometry(radius, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity }));
  const hoop = (radius, color, opacity = 1) => new THREE.Mesh(new THREE.RingGeometry(radius - 0.012, radius + 0.012, 72), new THREE.MeshBasicMaterial({ color, transparent: true, opacity }));

  // Dust in the background, as in the talk.
  const dust = new THREE.BufferGeometry();
  dust.setAttribute('position', new THREE.Float32BufferAttribute(Array.from({ length: 420 }, (_, i) => i % 3 === 2 ? -1 : (Math.random() - 0.5) * (i % 3 === 0 ? 26 : 18)), 3));
  add(new THREE.Points(dust, new THREE.PointsMaterial({ color: 0x8a877e, size: 1.4, sizeAttenuation: false, transparent: true, opacity: 0.35 })));

  // Agents: a mesh of hairlines around the topic they all write to.
  const mesh = ['Analyst', 'Quant', 'Risk Officer', 'Executor', 'Owner'];
  for (let i = 0; i < mesh.length; i += 1) for (let j = i + 1; j < mesh.length; j += 1) line([at(AGENT_AT[mesh[i]]), at(AGENT_AT[mesh[j]])], INK, 0.1);
  for (const id of mesh) line([at(AGENT_AT[id]), at(HUB)], INK, 0.16);
  line([at(AGENT_AT.Data), at(AGENT_AT.Analyst)], INK, 0.16);
  add(hoop(RADIUS + 0.7, INK, 0.1)).position.copy(at(HUB));
  const agents = {};
  for (const id of Object.keys(AGENT_AT)) {
    const group = new THREE.Group(); group.position.copy(at(AGENT_AT[id], 0.1));
    const mask = disc(0.3, 0x06070b); const rim = hoop(id === 'Hub' ? 0.42 : 0.26, INK, 0.55); const core = disc(0.075, INK, 0.9); const wave = hoop(0.3, AMBER, 0);
    group.add(mask, rim, core, wave); scene.add(group);
    agents[id] = { rim, core, wave, level: 0, spokeAt: -10 };
  }
  // The topic is the lattice cube from the talk's opening.
  const cube = add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(0.46, 0.46, 0.46)), new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.7 })));
  cube.position.copy(at(HUB, 0.2)); cube.rotation.set(0.5, 0.65, 0);

  // Venues: a price axis each, and the vault as a square.
  const venues = {};
  for (const [id, x] of Object.entries(VENUE_X)) {
    const axis = line([new THREE.Vector3(x - HALF, BASE, 0), new THREE.Vector3(x + HALF, BASE, 0)], INK, 0.35);
    line([new THREE.Vector3(x, BASE - 0.12, 0), new THREE.Vector3(x, BASE + 0.12, 0)], INK, 0.7);       // price now
    const lower = line([new THREE.Vector3(0, BASE, 0), new THREE.Vector3(0, BASE + 0.34, 0)], STEEL, 0.9);
    const upper = line([new THREE.Vector3(0, BASE, 0), new THREE.Vector3(0, BASE + 0.34, 0)], STEEL, 0.9);
    venues[id] = { x, axis, lower, upper, shape: { centre: 0, spread: 0.3, on: false }, edges: { low: x, high: x }, pulseAt: -10 };
    line([at(AGENT_AT.Executor), new THREE.Vector3(x, BASE + 1.7, 0)], INK, 0.05);
  }
  const half = VAULT.size / 2;
  const vaultFrame = line([[-half, 0], [half, 0], [half, VAULT.size], [-half, VAULT.size], [-half, 0]].map(([x, y]) => new THREE.Vector3(VAULT.x + x, BASE + y, 0)), INK, 0.45);
  for (const [x, y] of [[-half, 0], [half, 0], [half, VAULT.size], [-half, VAULT.size]]) add(disc(0.045, INK, 0.8)).position.set(VAULT.x + x, BASE + y, 0.05);
  venues.vault = { pulseAt: -10, frame: vaultFrame };
  line([at(AGENT_AT.Executor), new THREE.Vector3(VAULT.x, BASE + VAULT.size, 0)], INK, 0.05);

  // Capital dust.
  const positions = new Float32Array(COUNT * 3), colours = new Float32Array(COUNT * 3);
  const seeds = Array.from({ length: COUNT }, () => { const u = Math.random(), v = Math.random();
    return { g: Math.sqrt(-2 * Math.log(u + 1e-9)) * Math.cos(2 * Math.PI * v) * 0.42, h: Math.random(), home: 'vault', slot: 0, x: VAULT.x, y: BASE + 0.4, lag: 0.035 + Math.random() * 0.04 }; });
  const cloud = new THREE.BufferGeometry();
  cloud.setAttribute('position', new THREE.BufferAttribute(positions, 3)); cloud.setAttribute('color', new THREE.BufferAttribute(colours, 3));
  add(new THREE.Points(cloud, new THREE.PointsMaterial({ size: 2.6, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.95 })));
  const ink = new THREE.Color(INK), amber = new THREE.Color(AMBER);
  const places = ['saucerswap', 'robinhood', 'uniswap', 'vault'];
  let wanted = { saucerswap: 0, robinhood: 0, uniswap: 0, vault: COUNT };
  function allocate() {
    const have = Object.fromEntries(places.map((id) => [id, []]));
    seeds.forEach((seed, index) => have[seed.home].push(index));
    const spare = [];
    for (const id of places) while (have[id].length > wanted[id]) spare.push(have[id].pop());
    for (const id of places) while (have[id].length < wanted[id] && spare.length) { const index = spare.pop(); seeds[index].home = id; have[id].push(index); }
    for (const id of places) have[id].forEach((index, slot) => { seeds[index].slot = slot; });
  }
  function target(seed) {
    if (seed.home === 'vault') { const perRow = 13, gap = VAULT.size / (perRow + 1);
      return [VAULT.x - half + gap * (1 + seed.slot % perRow), BASE + gap * (1 + Math.floor(seed.slot / perRow))]; }
    const venue = venues[seed.home], { centre, spread } = venue.shape;
    const x = venue.x + HALF * Math.min(1, Math.max(-1, centre + seed.g * 2.2 * spread));
    const pile = Math.min(2.3, 0.25 + wanted[seed.home] / COUNT * 1.1 / Math.max(0.12, spread));
    return [x, BASE + 0.1 + seed.h * pile * Math.exp(-((seed.g * 2.2) ** 2) / 2)];
  }

  // Messages: labelled chips that travel along the line from speaker to listener.
  const clock = new THREE.Clock();
  const chips = [], fading = [];
  function post(fromId, toId, { label, tone, delay = 0, duration = 1.1, kind = 'info' }) {
    if (!AGENT_AT[fromId] || !AGENT_AT[toId]) return;
    const element = document.createElement('div');
    element.className = `packet ${kind}`; element.textContent = label; element.style.opacity = '0';
    container.appendChild(element);
    chips.push({ element, from: at(AGENT_AT[fromId], 0.05), to: at(AGENT_AT[toId], 0.05), start: clock.getElapsedTime() + delay, duration, tone, traced: false });
  }
  const state = { active: null, waiting: false };
  let size = { width: 1, height: 1 };

  const api = {
    update(view) {
      state.active = view.active; state.waiting = Boolean(view.pending);
      const total = Math.max(view.total, 1);
      let used = 0;
      for (const venue of view.venues) {
        const count = Math.round(COUNT * venue.value / total); wanted[venue.id] = count; used += count;
        const on = venue.value >= 1;
        const centre = on ? ((venue.lower + venue.upper) / 2 / view.price - 1) / view.span : 0;
        const spread = on ? Math.min(1, Math.max(0.04, (venue.upper - venue.lower) / (2 * view.price * view.span))) : 0.3;
        venues[venue.id].shape = { centre, spread, on };
      }
      wanted.vault = Math.max(0, COUNT - used);
      allocate();
    },
    flow(flow) {
      if (!flow) return;
      const now = clock.getElapsedTime();
      const tone = (kind) => kind === 'pay' ? AMBER : kind === 'veto' ? ROSE : kind === 'test' ? AMBER : INK;
      for (const packet of flow.packets ?? [flow]) {
        const targets = packet.to === 'all' ? mesh.filter((id) => id !== packet.from) : [packet.to];
        for (const to of targets) post(packet.from, to, { label: packet.label ?? 'MESSAGE', tone: tone(packet.kind), delay: packet.delay ?? 0, kind: packet.kind ?? 'info' });
      }
      if (agents[flow.from]) agents[flow.from].spokeAt = now;
      // Messages between agents are also written to the Hedera topic.
      if (flow.from !== 'Data' && flow.to !== 'Data' && AGENT_AT[flow.from]) { fading.push({ item: line([at(AGENT_AT[flow.from], 0.04), at(HUB, 0.04)], INK, 0.8), start: now, life: 1.2 }); agents.Hub.spokeAt = now + 0.35; }
    },
    capital(capital) {
      if (!capital) return;
      const now = clock.getElapsedTime();
      for (const id of capital.venues) if (venues[id]) {
        venues[id].pulseAt = now;
        const x = id === 'vault' ? VAULT.x : venues[id].x;
        fading.push({ item: line([at(AGENT_AT.Executor, 0.04), new THREE.Vector3(x, BASE + (id === 'vault' ? VAULT.size : 1.7), 0.04)], AMBER, 0.9), start: now, life: 1.6 });
      }
      if (['toVault', 'fromVault', 'hedge'].includes(capital.direction)) venues.vault.pulseAt = now;
    },
    resize() {
      size = { width: container.clientWidth, height: container.clientHeight };
      const tall = WIDTH * size.height / size.width;
      camera.top = tall / 2; camera.bottom = -tall / 2; camera.updateProjectionMatrix();
      renderer.setSize(size.width, size.height);
    },
    dispose() { for (const chip of chips) chip.element.remove(); cancelAnimationFrame(frameId); renderer.dispose(); renderer.domElement.remove(); },
  };

  const anchors = {
    ...Object.fromEntries(Object.entries(AGENT_AT).map(([id, place]) => [`agent:${id}`, new THREE.Vector3(place[0], place[1] - (id === 'Hub' ? 0.62 : 0.44), 0)])),
    ...Object.fromEntries(Object.entries(VENUE_X).map(([id, x]) => [`venue:${id}`, new THREE.Vector3(x, BASE - 0.3, 0)])),
    'venue:vault': new THREE.Vector3(VAULT.x, BASE - 0.3, 0),
  };
  const toScreen = (point) => [(point.x / WIDTH + 0.5) * size.width, (0.5 - point.y / (camera.top - camera.bottom)) * size.height];

  let frameId = 0;
  const moving = new THREE.Vector3();
  function frame() {
    frameId = requestAnimationFrame(frame);
    const now = clock.getElapsedTime();
    for (const [id, agent] of Object.entries(agents)) {
      const lit = state.active === id || (id === 'Owner' && state.waiting);
      agent.level += ((lit ? 1 : 0) - agent.level) * 0.14;
      agent.core.material.color.copy(ink).lerp(amber, agent.level); agent.core.scale.setScalar(1 + agent.level * 1.5);
      agent.rim.material.color.copy(ink).lerp(amber, agent.level); agent.rim.material.opacity = 0.5 + agent.level * 0.5;
      const age = now - agent.spokeAt;
      agent.wave.material.opacity = age >= 0 && age < 1 ? 0.7 * (1 - age) : 0; agent.wave.scale.setScalar(1 + Math.max(0, Math.min(age, 1)) * 1.6);
    }
    for (const id of Object.keys(VENUE_X)) {
      const venue = venues[id], { centre, spread, on } = venue.shape;
      const low = venue.x + HALF * Math.min(1, Math.max(-1, centre - spread)), high = venue.x + HALF * Math.min(1, Math.max(-1, centre + spread));
      venue.edges.low += (low - venue.edges.low) * 0.08; venue.edges.high += (high - venue.edges.high) * 0.08;
      venue.lower.position.x = venue.edges.low; venue.upper.position.x = venue.edges.high;
      const acting = now - venue.pulseAt < 1.6;
      for (const bracket of [venue.lower, venue.upper]) { bracket.material.opacity = on ? 0.95 : 0; bracket.material.color.set(acting ? AMBER : STEEL); }
      venue.axis.material.opacity = acting ? 0.9 : 0.35; venue.axis.material.color.set(acting ? AMBER : INK);
    }
    venues.vault.frame.material.color.set(now - venues.vault.pulseAt < 1.6 ? AMBER : INK);
    for (let i = 0; i < COUNT; i += 1) {
      const seed = seeds[i], [tx, ty] = target(seed);
      const far = Math.hypot(tx - seed.x, ty - seed.y);
      seed.x += (tx - seed.x) * seed.lag; seed.y += (ty - seed.y) * seed.lag + (far > 0.4 ? Math.min(far, 3) * 0.006 : 0);
      positions[i * 3] = seed.x; positions[i * 3 + 1] = seed.y; positions[i * 3 + 2] = 0.3;
      const colour = far > 0.25 ? amber : ink; colours[i * 3] = colour.r; colours[i * 3 + 1] = colour.g; colours[i * 3 + 2] = colour.b;
    }
    cloud.attributes.position.needsUpdate = true; cloud.attributes.color.needsUpdate = true;
    for (let i = fading.length - 1; i >= 0; i -= 1) {
      const trace = fading[i], t = (now - trace.start) / trace.life;
      if (t >= 1) { scene.remove(trace.item); trace.item.geometry.dispose(); trace.item.material.dispose(); fading.splice(i, 1); continue; }
      trace.item.material.opacity = 0.85 * (1 - t);
    }
    renderer.render(scene, camera);
    for (let i = chips.length - 1; i >= 0; i -= 1) {
      const chip = chips[i], t = (now - chip.start) / chip.duration;
      if (t < 0) continue;
      if (t >= 1) { chip.element.remove(); chips.splice(i, 1); continue; }
      if (!chip.traced) { chip.traced = true; fading.push({ item: line([chip.from, chip.to], chip.tone, 0.85), start: now, life: chip.duration + 0.5 }); }
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      const [x, y] = toScreen(moving.lerpVectors(chip.from, chip.to, 0.14 + eased * 0.72));
      chip.element.style.transform = `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      chip.element.style.opacity = String(Math.min(1, t * 6, (1 - t) * 6));
    }
    for (const label of container.querySelectorAll('[data-anchor]')) {
      const place = anchors[label.dataset.anchor]; if (!place) continue;
      const [x, y] = toScreen(place);
      label.style.transform = `translate(-50%, 0) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    }
  }
  api.resize(); frame();
  return api;
}

export default function Scene({ view, children }) {
  const container = useRef(null);
  const api = useRef(null);
  useEffect(() => {
    api.current = build(container.current);
    const observer = new ResizeObserver(() => api.current?.resize());
    observer.observe(container.current);
    return () => { observer.disconnect(); api.current?.dispose(); api.current = null; };
  }, []);
  useEffect(() => { api.current?.update(view); });
  const flowKey = JSON.stringify(view.flow ?? null), capitalKey = JSON.stringify(view.capital ?? null);
  useEffect(() => { api.current?.flow(view.flow); }, [flowKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.current?.capital(view.capital); }, [capitalKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="space" ref={container}>{children}</div>;
}
