'use client';

// The desk as a still, precise space. Left: the market as candlesticks with each venue's range.
// Right: the agents as a mesh around the Hedera topic they talk over. Floor: capital by venue.
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export const AGENT_COLOR = { Analyst: '#5aa9ff', Quant: '#b08cff', 'Risk Officer': '#ffb454', Owner: '#f5f5f5', Executor: '#4ade80', Data: '#8fe3ff', Hub: '#f5f5f5' };
export const VENUE_COLOR = { saucerswap: '#7CFF6B', robinhood: '#CCFF00', uniswap: '#FF4FA3', vault: '#f5f5f5' };
const HUB = [6.0, 6.3, 0], RADIUS = 3.6;
const ring = (degrees) => [HUB[0] + RADIUS * Math.cos(degrees * Math.PI / 180), HUB[1] + RADIUS * Math.sin(degrees * Math.PI / 180), 0];
// A pentagon around the topic. The Executor sits lowest, nearest the capital it moves.
const AGENT_AT = { Hub: HUB, Analyst: ring(126), Quant: ring(54), 'Risk Officer': ring(-18), Executor: ring(-90), Owner: ring(-162), Data: [0.2, 8.5, 0] };
const VENUE_AT = { saucerswap: [-9.6, 0, 3.2], robinhood: [-6.5, 0, 3.2], uniswap: [-3.4, 0, 3.2], vault: [-0.3, 0, 3.2] };
const vec = (triple) => new THREE.Vector3(...triple);

function build(container, operatorView) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000);
  container.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
  const centerX = operatorView ? 1 : -1.5;
  camera.position.set(centerX, 6.3, operatorView ? 32 : 25.5);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(centerX, 4.5, 0);
  const VIEWS = { all: { from: camera.position.clone(), to: controls.target.clone() },
    agents: { from: new THREE.Vector3(4.6, 6.6, 15.5), to: new THREE.Vector3(4.6, 6.2, 0) },
    venues: { from: new THREE.Vector3(-5, 4.6, 16), to: new THREE.Vector3(-5, 1.7, 3.2) } };
  let goal = VIEWS.all, settling = 0;
  controls.enableDamping = true; controls.enablePan = false;
  controls.minDistance = 14; controls.maxDistance = 44; controls.maxPolarAngle = Math.PI * 0.5;
  controls.minAzimuthAngle = -0.5; controls.maxAzimuthAngle = 0.5;

  const floor = new THREE.GridHelper(80, 80, 0x17171b, 0x0c0c0f); scene.add(floor);
  const add = (item) => { scene.add(item); return item; };
  const line = (points, color, opacity = 1) => add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color, transparent: true, opacity })));
  const flat = (geometry, color, opacity = 1) => new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }));

  // Agents: a mesh. Every agent can reach every other, and everything said goes through the topic.
  const agents = {};
  const ids = Object.keys(AGENT_AT);
  const mesh = ids.filter((id) => id !== 'Data' && id !== 'Hub');
  for (let i = 0; i < mesh.length; i += 1) for (let j = i + 1; j < mesh.length; j += 1) line([vec(AGENT_AT[mesh[i]]), vec(AGENT_AT[mesh[j]])], 0x202027);
  for (const id of mesh) line([vec(AGENT_AT[id]), vec(HUB)], 0x2b2b33);
  line([vec(AGENT_AT.Data), vec(AGENT_AT.Analyst)], 0x2b2b33);
  add(flat(new THREE.RingGeometry(RADIUS + 0.75, RADIUS + 0.77, 96), 0x26262d)).position.copy(vec(HUB));
  for (const id of ids) {
    const color = new THREE.Color(AGENT_COLOR[id]);
    const size = id === 'Hub' ? 0.62 : id === 'Data' ? 0.3 : 0.42;
    const group = new THREE.Group(); group.position.copy(vec(AGENT_AT[id]));
    const plate = flat(new THREE.CircleGeometry(size, id === 'Hub' ? 6 : 48), 0x000000, 1); plate.position.z = 0.01;
    const rim = flat(new THREE.RingGeometry(size - 0.045, size, id === 'Hub' ? 6 : 64), color, 0.9); rim.position.z = 0.02;
    const core = flat(new THREE.CircleGeometry(size * 0.42, 48), color, 0.3); core.position.z = 0.03;
    const wave = flat(new THREE.RingGeometry(size, size + 0.03, 64), color, 0); wave.position.z = 0.02;
    group.add(plate, rim, core, wave); scene.add(group);
    agents[id] = { rim, core, wave, color, level: 0, spokeAt: -10 };
  }

  // Capital: a bar per venue and one for the vault.
  const venues = {};
  for (const [id, at] of Object.entries(VENUE_AT)) {
    const color = new THREE.Color(VENUE_COLOR[id]);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1, 1.5), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: id === 'vault' ? 0.9 : 0.85 }));
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.5, 1, 1.5)), new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5 }));
    const base = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.PlaneGeometry(2.3, 2.3)), new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.6 }));
    base.rotation.x = Math.PI / 2; base.position.set(at[0], 0.02, at[2]);
    const pulse = base.clone(); pulse.material = base.material.clone(); pulse.material.opacity = 0;
    scene.add(bar, edges, base, pulse);
    venues[id] = { bar, edges, base, pulse, at, height: 0.05, target: 0.05, pulseAt: -10, top: new THREE.Vector3(at[0], 0.05, at[2]) };
    line([vec(AGENT_AT.Executor), new THREE.Vector3(at[0], 0.02, at[2])], 0x17171c);
    if (id !== 'vault') line([new THREE.Vector3(at[0], 0.02, at[2]), new THREE.Vector3(VENUE_AT.vault[0], 0.02, VENUE_AT.vault[2])], 0x1d1d23);
  }

  // Messages and capital in motion.
  const moving = [], fading = [];
  const dot = new THREE.CircleGeometry(0.075, 16), block = new THREE.BoxGeometry(0.16, 0.16, 0.16);
  const clock = new THREE.Clock();
  function send(from, to, color, { count = 3, arc = 0, duration = 0.75, geometry = dot, highlight = true } = {}) {
    if (highlight) { const trace = line([from, to], color, 0.9); fading.push({ item: trace, start: clock.getElapsedTime(), life: duration + 0.5 }); }
    for (let i = 0; i < count; i += 1) {
      const item = add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, side: THREE.DoubleSide })));
      item.position.z = 0.05; moving.push({ item, from: from.clone(), to: to.clone(), arc, duration, start: clock.getElapsedTime() + i * 0.2 });
    }
  }
  // A message is a labelled chip that travels along the line from speaker to listener.
  const chips = [];
  function post(fromId, toId, { label, color, delay = 0, duration = 1.9, kind = 'info' }) {
    if (!AGENT_AT[fromId] || !AGENT_AT[toId]) return;
    const element = document.createElement('div');
    element.className = `packet ${kind}`; element.textContent = label; element.style.setProperty('--tone', color); element.style.opacity = '0';
    container.appendChild(element);
    chips.push({ element, from: vec(AGENT_AT[fromId]), to: vec(AGENT_AT[toId]), start: clock.getElapsedTime() + delay, duration, color, traced: false });
  }
  const state = { active: null, waiting: false };

  const api = {
    update(view) {
      state.active = view.active; state.waiting = Boolean(view.pending);
      if (view.verified) {
        for (const venue of view.venues) venues[venue.id].target = venue.hasFunds ? 1.35 : 0.05;
        venues.vault.target = view.idleHoldings.hasFunds ? 1.35 : 0.05;
        return;
      }
      const total = Math.max(view.total, 1);
      for (const venue of view.venues) venues[venue.id].target = Math.max(0.05, venue.value / total * 2.9);
      venues.vault.target = Math.max(0.05, view.vault / total * 2.9);
    },
    flow(flow) {
      if (!flow) return;
      const now = clock.getElapsedTime();
      const tone = (kind, from) => kind === 'pay' ? '#ffd66b' : kind === 'veto' ? '#ff5c7a' : kind === 'test' ? '#ffb454' : AGENT_COLOR[from] ?? '#f5f5f5';
      const list = flow.packets ?? [flow];
      for (const packet of list) {
        const targets = packet.to === 'all' ? mesh.filter((id) => id !== packet.from) : [packet.to];
        for (const to of targets) post(packet.from, to, { label: packet.label ?? 'MESSAGE', color: tone(packet.kind, packet.from), delay: packet.delay ?? 0, kind: packet.kind ?? 'info' });
      }
      if (agents[flow.from]) agents[flow.from].spokeAt = now;
      // Agent-to-agent messages are also written to the Hedera topic: flash the line to it.
      if (!operatorView && flow.from !== 'Data' && flow.to !== 'Data' && AGENT_AT[flow.from]) {
        fading.push({ item: line([vec(AGENT_AT[flow.from]), vec(HUB)], '#f5f5f5', 0.7), start: now, life: 2.2 }); agents.Hub.spokeAt = now + 0.6;
      }
    },
    capital(capital) {
      if (!capital) return;
      const now = clock.getElapsedTime();
      const touched = capital.venues.filter((id) => venues[id]);
      const top = (id) => venues[id].top.clone();
      for (const id of touched) { venues[id].pulseAt = now; fading.push({ item: line([vec(AGENT_AT.Executor), top(id)], AGENT_COLOR.Executor, 0.9), start: now, life: 1.4 }); }
      const flowing = { count: 12, arc: 1.6, duration: 2.6, geometry: block, highlight: false };
      if (capital.direction === 'toVault') for (const id of touched) send(top(id), top('vault'), VENUE_COLOR[id], flowing);
      if (capital.direction === 'fromVault') for (const id of touched) send(top('vault'), top(id), VENUE_COLOR[id], flowing);
      if (capital.direction === 'bridge' && touched.length === 2) send(top(touched[0]), top(touched[1]), VENUE_COLOR[touched[1]], { ...flowing, arc: 2.4 });
      if (['toVault', 'fromVault', 'hedge'].includes(capital.direction)) venues.vault.pulseAt = now;
    },
    // Frame the whole desk, or one part of it.
    focus(name) { goal = VIEWS[name] ?? VIEWS.all; settling = 200; },
    resize() {
      const { clientWidth: width, clientHeight: height } = container;
      renderer.setSize(width, height); camera.aspect = width / height;
      // The scene is framed for a wide panel. On a narrower one the view widens so nothing is cut off at the sides.
      camera.fov = 2 * Math.atan(Math.tan(Math.PI / 10) * Math.max(1, 1.62 / camera.aspect)) * 180 / Math.PI;
      camera.updateProjectionMatrix();
    },
    dispose() { for (const chip of chips) chip.element.remove(); cancelAnimationFrame(frameId); controls.dispose(); renderer.dispose(); renderer.domElement.remove(); },
  };

  const anchors = () => ({
    ...Object.fromEntries(Object.entries(AGENT_AT).map(([id, at]) => [`agent:${id}`, new THREE.Vector3(at[0], at[1] - (id === 'Hub' ? 0.78 : 0.52), at[2])])),
    ...Object.fromEntries(Object.entries(venues).map(([id, venue]) => [`venue:${id}`, new THREE.Vector3(venue.at[0], venue.top.y + 0.25, venue.at[2])])) });

  let frameId = 0;
  const projected = new THREE.Vector3();
  function frame() {
    frameId = requestAnimationFrame(frame);
    const now = clock.getElapsedTime();
    if (settling > 0) { settling -= 1; camera.position.lerp(goal.from, 0.045); controls.target.lerp(goal.to, 0.045); }
    controls.update();
    for (const [id, agent] of Object.entries(agents)) {
      const lit = state.active === id || (id === 'Owner' && state.waiting);
      agent.level += ((lit ? 1 : 0) - agent.level) * 0.07;
      agent.core.material.opacity = 0.28 + agent.level * 0.72;
      agent.core.scale.setScalar(1 + agent.level * 0.9);
      agent.rim.material.opacity = 0.55 + agent.level * 0.45;
      const age = now - agent.spokeAt;
      agent.wave.material.opacity = age >= 0 && age < 0.9 ? 0.8 * (1 - age / 0.9) : 0;
      agent.wave.scale.setScalar(1 + Math.max(0, Math.min(age, 0.9)) * 1.2);
    }
    for (const venue of Object.values(venues)) {
      venue.height += (venue.target - venue.height) * 0.03;
      for (const part of [venue.bar, venue.edges]) { part.scale.y = venue.height; part.position.set(venue.at[0], venue.height / 2, venue.at[2]); }
      venue.top.y = venue.height;
      const age = now - venue.pulseAt;
      venue.pulse.material.opacity = age < 1.2 ? 0.9 * (1 - age / 1.2) : 0;
      venue.pulse.scale.setScalar(1 + Math.min(age, 1.2) * 0.5);
      venue.base.material.opacity = age < 1.2 ? 1 : 0.6;
    }
    for (let i = moving.length - 1; i >= 0; i -= 1) {
      const particle = moving[i], t = (now - particle.start) / particle.duration;
      if (t < 0) continue;
      if (t >= 1) { scene.remove(particle.item); particle.item.material.dispose(); moving.splice(i, 1); continue; }
      particle.item.position.lerpVectors(particle.from, particle.to, t);
      particle.item.position.y += Math.sin(Math.PI * t) * particle.arc; particle.item.position.z += 0.05;
      particle.item.material.opacity = 1;
    }
    for (let i = fading.length - 1; i >= 0; i -= 1) {
      const trace = fading[i], t = (now - trace.start) / trace.life;
      if (t >= 1) { scene.remove(trace.item); trace.item.geometry.dispose(); trace.item.material.dispose(); fading.splice(i, 1); continue; }
      trace.item.material.opacity = 0.9 * (1 - t);
    }
    renderer.render(scene, camera);
    const size = { width: container.clientWidth, height: container.clientHeight };
    for (let i = chips.length - 1; i >= 0; i -= 1) {
      const chip = chips[i], t = (now - chip.start) / chip.duration;
      if (t < 0) continue;
      if (t >= 1) { chip.element.remove(); chips.splice(i, 1); continue; }
      if (!chip.traced) { chip.traced = true; fading.push({ item: line([chip.from, chip.to], chip.color, 0.9), start: now, life: chip.duration + 0.9 }); }
      const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      projected.lerpVectors(chip.from, chip.to, 0.12 + eased * 0.76).project(camera);
      chip.element.style.transform = `translate(-50%, -50%) translate(${((projected.x + 1) / 2 * size.width).toFixed(1)}px, ${((1 - projected.y) / 2 * size.height).toFixed(1)}px)`;
      chip.element.style.opacity = String(Math.min(1, t * 5, (1 - t) * 5));
    }

    const { clientWidth: width, clientHeight: height } = container;
    const places = anchors();
    for (const label of container.querySelectorAll('[data-anchor]')) {
      const place = places[label.dataset.anchor]; if (!place) continue;
      projected.copy(place).project(camera);
      label.style.transform = `translate(${label.dataset.align === 'left' ? '0' : '-50%'}, ${label.dataset.align === 'left' ? '-50%' : label.dataset.align === 'above' ? '-100%' : '0'}) translate(${((projected.x + 1) / 2 * width).toFixed(1)}px, ${((1 - projected.y) / 2 * height).toFixed(1)}px)`;
    }
  }
  api.resize(); frame();
  return api;
}

export default function Scene({ view, focus, children, operatorView = false }) {
  const container = useRef(null);
  const api = useRef(null);
  useEffect(() => {
    try {
      api.current = build(container.current, operatorView);
    } catch (error) {
      if (!/WebGL/i.test(error.message)) throw error;
      container.current.classList.add('without-webgl');
      return;
    }
    const observer = new ResizeObserver(() => api.current?.resize());
    observer.observe(container.current);
    return () => { observer.disconnect(); api.current?.dispose(); api.current = null; };
  }, [operatorView]);
  useEffect(() => { api.current?.update(view); });
  useEffect(() => { api.current?.focus(focus); }, [focus]);
  const flowKey = JSON.stringify(view.flow ?? null), capitalKey = JSON.stringify(view.capital ?? null);
  useEffect(() => { api.current?.flow(view.flow); }, [flowKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { api.current?.capital(view.capital); }, [capitalKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return <div className="space" ref={container}>{children}</div>;
}
