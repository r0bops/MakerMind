'use client';

// The desk as a still, precise space. Left: the market as candlesticks with each venue's range.
// Right: the agents as a mesh around the Hedera topic they talk over. Floor: capital by venue.
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export const AGENT_COLOR = { Analyst: '#5aa9ff', Quant: '#b08cff', 'Risk Officer': '#ffb454', Owner: '#f5f5f5', Executor: '#4ade80', Data: '#8fe3ff', Hub: '#f5f5f5' };
export const VENUE_COLOR = { saucerswap: '#7CFF6B', robinhood: '#CCFF00', uniswap: '#FF4FA3', vault: '#f5f5f5' };
const UP = '#19d27c', DOWN = '#ff4057';
const HUB = [5.7, 6.9, 0], RADIUS = 3.1;
const ring = (degrees) => [HUB[0] + RADIUS * Math.cos(degrees * Math.PI / 180), HUB[1] + RADIUS * Math.sin(degrees * Math.PI / 180), 0];
// A pentagon around the topic. The Executor sits lowest, nearest the capital it moves.
const AGENT_AT = { Hub: HUB, Analyst: ring(126), Quant: ring(54), 'Risk Officer': ring(-18), Executor: ring(-90), Owner: ring(-162), Data: [2.6, 11.2, 0] };
const VENUE_AT = { saucerswap: [-9, 0, 3], robinhood: [-5.2, 0, 3], uniswap: [-1.4, 0, 3], vault: [2.5, 0, 3] };
const WALL = { left: -11.4, right: 0.9, bottom: 3.4, top: 11, z: 0 };
const vec = (triple) => new THREE.Vector3(...triple);

function candles(data, [from, to], count) {
  const width = (to - from) / count, out = [];
  for (const [time, price] of data) {
    const slot = Math.min(count - 1, Math.max(0, Math.floor((time - from) / width)));
    const last = out.at(-1);
    if (last && last.slot === slot) { last.high = Math.max(last.high, price); last.low = Math.min(last.low, price); last.close = price; }
    else out.push({ slot, open: last ? last.close : price, high: Math.max(price, last ? last.close : price), low: Math.min(price, last ? last.close : price), close: price });
  }
  return out;
}

function build(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000);
  container.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);
  camera.position.set(-0.7, 6.3, 25.5);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(-0.7, 4.5, 0);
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

  // The market wall.
  const wall = new THREE.Group(); scene.add(wall);
  for (let step = 0; step <= 4; step += 1) { const y = WALL.bottom + (WALL.top - WALL.bottom) * step / 4;
    line([new THREE.Vector3(WALL.left, y, WALL.z), new THREE.Vector3(WALL.right, y, WALL.z)], 0x16161b); }
  let wallItems = [], head = new THREE.Vector3(WALL.right, 5, WALL.z);

  function setChart(chart) {
    for (const item of wallItems) { wall.remove(item); item.geometry.dispose(); item.material.dispose(); }
    wallItems = [];
    const put = (item) => { wall.add(item); wallItems.push(item); return item; };
    const points = chart.lines.flatMap(({ data }) => data);
    if (points.length < 2) return;
    const xs = chart.extent?.x ?? [Math.min(...points.map(([x]) => x)), Math.max(...points.map(([x]) => x))];
    const values = points.map(([, y]) => y).concat(chart.bands.flatMap(({ lower, upper }) => [lower, upper]), chart.extent?.y ?? []);
    let low = Math.min(...values), high = Math.max(...values);
    const pad = (high - low || 1) * 0.06; low -= pad; high += pad;
    const mx = (x) => WALL.left + (Math.min(Math.max(x, xs[0]), xs[1]) - xs[0]) / (xs[1] - xs[0] || 1) * (WALL.right - WALL.left);
    const my = (y) => WALL.bottom + (y - low) / (high - low) * (WALL.top - WALL.bottom);
    container.querySelectorAll('[data-axis]').forEach((label) => { label.textContent = (chart.format ?? ((value) => value.toFixed(2)))(low + (high - low) * Number(label.dataset.axis) / 4); });

    for (const band of chart.bands.slice(-90)) {
      const left = mx(band.from), right = mx(band.to); if (right - left < 0.01) continue;
      const top = my(band.upper), bottom = my(band.lower);
      const slab = put(flat(new THREE.PlaneGeometry(right - left, Math.max(0.02, top - bottom)), band.color, (band.opacity ?? 0.1) * 0.9));
      slab.position.set((left + right) / 2, (top + bottom) / 2, WALL.z - 0.05);
      for (const y of [top, bottom]) put(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(left, y, WALL.z - 0.04), new THREE.Vector3(right, y, WALL.z - 0.04)]),
        new THREE.LineBasicMaterial({ color: band.color, transparent: true, opacity: 0.9 })));
    }
    if (chart.kind === 'lines') {
      for (const series of chart.lines) put(new THREE.Line(new THREE.BufferGeometry().setFromPoints(series.data.map(([x, y]) => new THREE.Vector3(mx(x), my(y), WALL.z))), new THREE.LineBasicMaterial({ color: series.color })));
      const last = chart.lines[0].data[Math.floor(chart.lines[0].data.length / 2)]; head.set(mx(last[0]), my(last[1]), WALL.z);
    } else {
      const count = 46, slot = (WALL.right - WALL.left) / count;
      const set = candles(chart.lines[0].data, xs, count);
      for (const candle of set) {
        const x = WALL.left + (candle.slot + 0.5) * slot, color = candle.close >= candle.open ? UP : DOWN;
        const body = put(flat(new THREE.PlaneGeometry(slot * 0.68, Math.max(0.035, Math.abs(my(candle.close) - my(candle.open)))), color, 1));
        body.position.set(x, (my(candle.close) + my(candle.open)) / 2, WALL.z + 0.02);
        const wick = put(flat(new THREE.PlaneGeometry(slot * 0.09, Math.max(0.035, my(candle.high) - my(candle.low))), color, 1));
        wick.position.set(x, (my(candle.high) + my(candle.low)) / 2, WALL.z + 0.01);
      }
      const last = set.at(-1);
      if (last) { head.set(WALL.left + (last.slot + 1) * slot, my(last.close), WALL.z);
        put(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(WALL.left, my(last.close), WALL.z + 0.03), new THREE.Vector3(WALL.right, my(last.close), WALL.z + 0.03)]),
          new THREE.LineDashedMaterial({ color: 0x8b8b93, dashSize: 0.12, gapSize: 0.12 }))).computeLineDistances(); }
    }
    for (const marker of chart.markers ?? []) put(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(mx(marker.x), WALL.bottom, WALL.z + 0.04), new THREE.Vector3(mx(marker.x), WALL.top, WALL.z + 0.04)]),
      new THREE.LineBasicMaterial({ color: marker.color, transparent: true, opacity: 0.75 })));
  }

  // Messages and capital in motion.
  const moving = [], fading = [];
  const dot = new THREE.CircleGeometry(0.075, 16), block = new THREE.BoxGeometry(0.16, 0.16, 0.16);
  const clock = new THREE.Clock();
  function send(from, to, color, { count = 3, arc = 0, duration = 0.75, geometry = dot, highlight = true } = {}) {
    if (highlight) { const trace = line([from, to], color, 0.9); fading.push({ item: trace, start: clock.getElapsedTime(), life: duration + 0.5 }); }
    for (let i = 0; i < count; i += 1) {
      const item = add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, side: THREE.DoubleSide })));
      item.position.z = 0.05; moving.push({ item, from: from.clone(), to: to.clone(), arc, duration, start: clock.getElapsedTime() + i * 0.12 });
    }
  }
  const state = { active: null, waiting: false };

  const api = {
    update(view) {
      state.active = view.active; state.waiting = Boolean(view.pending);
      setChart(view.chart);
      const total = Math.max(view.total, 1);
      for (const venue of view.venues) venues[venue.id].target = Math.max(0.05, venue.value / total * 2.9);
      venues.vault.target = Math.max(0.05, view.vault / total * 2.9);
    },
    flow(flow) {
      if (!flow || !AGENT_AT[flow.from]) return;
      const now = clock.getElapsedTime();
      const color = flow.kind === 'pay' ? '#ffd66b' : flow.kind === 'veto' ? '#ff4057' : AGENT_COLOR[flow.from];
      const targets = flow.to === 'all' ? mesh.filter((id) => id !== flow.from) : [flow.to];
      for (const to of targets) if (AGENT_AT[to]) send(vec(AGENT_AT[flow.from]), vec(AGENT_AT[to]), color);
      if (agents[flow.from]) agents[flow.from].spokeAt = now;
      // Everything said between agents is also written to the Hedera topic.
      if (flow.from !== 'Data' && flow.to !== 'Data') { send(vec(AGENT_AT[flow.from]), vec(HUB), '#f5f5f5', { count: 1, highlight: false }); agents.Hub.spokeAt = now + 0.5; }
    },
    capital(capital) {
      if (!capital) return;
      const now = clock.getElapsedTime();
      const touched = capital.venues.filter((id) => venues[id]);
      const top = (id) => venues[id].top.clone();
      for (const id of touched) { venues[id].pulseAt = now; send(vec(AGENT_AT.Executor), top(id), AGENT_COLOR.Executor, { count: 2, duration: 0.6 }); }
      const flowing = { count: 10, arc: 1.6, duration: 1.2, geometry: block, highlight: false };
      if (capital.direction === 'toVault') for (const id of touched) send(top(id), top('vault'), VENUE_COLOR[id], flowing);
      if (capital.direction === 'fromVault') for (const id of touched) send(top('vault'), top(id), VENUE_COLOR[id], flowing);
      if (capital.direction === 'bridge' && touched.length === 2) send(top(touched[0]), top(touched[1]), VENUE_COLOR[touched[1]], { ...flowing, arc: 2.4 });
      if (['toVault', 'fromVault', 'hedge'].includes(capital.direction)) venues.vault.pulseAt = now;
    },
    resize() {
      const { clientWidth: width, clientHeight: height } = container;
      renderer.setSize(width, height); camera.aspect = width / height; camera.updateProjectionMatrix();
    },
    dispose() { cancelAnimationFrame(frameId); controls.dispose(); renderer.dispose(); renderer.domElement.remove(); },
  };

  const anchors = () => ({ head,
    ...Object.fromEntries([0, 1, 2, 3, 4].map((step) => [`axis:${step}`, new THREE.Vector3(WALL.right + 0.15, WALL.bottom + (WALL.top - WALL.bottom) * step / 4, WALL.z)])),
    ...Object.fromEntries(Object.entries(AGENT_AT).map(([id, at]) => [`agent:${id}`, new THREE.Vector3(at[0], at[1] - (id === 'Hub' ? 0.78 : 0.52), at[2])])),
    ...Object.fromEntries(Object.entries(venues).map(([id, venue]) => [`venue:${id}`, new THREE.Vector3(venue.at[0], venue.top.y + 0.25, venue.at[2])])) });

  let frameId = 0;
  const projected = new THREE.Vector3();
  function frame() {
    frameId = requestAnimationFrame(frame);
    const now = clock.getElapsedTime();
    controls.update();
    for (const [id, agent] of Object.entries(agents)) {
      const lit = state.active === id || (id === 'Owner' && state.waiting);
      agent.level += ((lit ? 1 : 0) - agent.level) * 0.15;
      agent.core.material.opacity = 0.28 + agent.level * 0.72;
      agent.core.scale.setScalar(1 + agent.level * 0.9);
      agent.rim.material.opacity = 0.55 + agent.level * 0.45;
      const age = now - agent.spokeAt;
      agent.wave.material.opacity = age >= 0 && age < 0.9 ? 0.8 * (1 - age / 0.9) : 0;
      agent.wave.scale.setScalar(1 + Math.max(0, Math.min(age, 0.9)) * 1.2);
    }
    for (const venue of Object.values(venues)) {
      venue.height += (venue.target - venue.height) * 0.08;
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
