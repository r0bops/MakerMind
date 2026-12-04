'use client';

// The desk as a space: agents overhead, venues and the vault on the floor, the market as a wall of
// light behind them. Hand-offs, payments and capital are particles moving between them.
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export const AGENT_COLOR = { Analyst: '#5aa9ff', Quant: '#b08cff', 'Risk Officer': '#ffb454', Owner: '#f5f5f5', Executor: '#4ade80', Data: '#8fe3ff' };
export const VENUE_COLOR = { saucerswap: '#7CFF6B', robinhood: '#CCFF00', uniswap: '#FF4FA3', vault: '#f5f5f5' };
const AGENT_AT = { Data: [-9.6, 9.6, -1], Analyst: [-6.4, 8.6, -1], Quant: [-3.2, 9.5, -1], 'Risk Officer': [0, 9.9, -1], Owner: [3.2, 9.5, -1], Executor: [6.4, 8.6, -1] };
const VENUE_AT = { saucerswap: [-6.4, 0, 2.6], robinhood: [0, 0, 1.2], uniswap: [6.4, 0, 2.6], vault: [0, 0, 5.2] };
const VENUE_Z = { saucerswap: -7.9, robinhood: -7.4, uniswap: -6.9 };
const WALL = { left: -9.5, right: 9.5, bottom: 1.6, top: 7, z: -7.4 };
const vec = (triple) => new THREE.Vector3(...triple);

function build(container) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x000000);
  container.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x000000, 0.018);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
  camera.position.set(0, 7.8, 23.5);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 4.0, 0);
  controls.enableDamping = true; controls.enablePan = false;
  controls.minDistance = 12; controls.maxDistance = 40; controls.maxPolarAngle = Math.PI * 0.49;
  controls.autoRotate = true; controls.autoRotateSpeed = 0.35;
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.55, 0.25);
  composer.addPass(bloom); composer.addPass(new OutputPass());

  // Floor and depth.
  const grid = new THREE.GridHelper(60, 60, 0x1a1a1f, 0x0d0d10); scene.add(grid);
  const dust = new THREE.BufferGeometry();
  dust.setAttribute('position', new THREE.Float32BufferAttribute(Array.from({ length: 900 }, () => (Math.random() - 0.5) * 60), 3));
  scene.add(new THREE.Points(dust, new THREE.PointsMaterial({ color: 0x3a3a44, size: 0.05 })));

  const line = (points, color, opacity = 1) => { const item = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity })); scene.add(item); return item; };

  // Agents.
  const agents = {};
  for (const [id, at] of Object.entries(AGENT_AT)) {
    const color = new THREE.Color(AGENT_COLOR[id]);
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(id === 'Data' ? 0.22 : 0.3, 2), new THREE.MeshBasicMaterial({ color }));
    const shell = new THREE.Mesh(new THREE.IcosahedronGeometry(0.62, 1), new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.25 }));
    const group = new THREE.Group(); group.add(core, shell); group.position.copy(vec(at)); scene.add(group);
    agents[id] = { group, core, shell, color, level: 0.25 };
  }
  const chain = ['Analyst', 'Quant', 'Risk Officer', 'Owner', 'Executor'];
  chain.slice(1).forEach((id, index) => line([vec(AGENT_AT[chain[index]]), vec(AGENT_AT[id])], 0x2a2a31));
  line([vec(AGENT_AT.Data), vec(AGENT_AT.Analyst)], 0x2a2a31);

  // Venues and the vault.
  const venues = {};
  for (const [id, at] of Object.entries(VENUE_AT)) {
    const color = new THREE.Color(VENUE_COLOR[id]);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.025, 8, 64), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8 }));
    ring.rotation.x = Math.PI / 2; ring.position.set(at[0], 0.03, at[2]);
    const pulse = ring.clone(); pulse.material = ring.material.clone(); pulse.material.opacity = 0;
    const column = id === 'vault'
      ? new THREE.Mesh(new THREE.OctahedronGeometry(0.75, 0), new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.9 }))
      : new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 1, 40, 1, true), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false }));
    const cap = new THREE.Mesh(new THREE.CircleGeometry(0.62, 40), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, side: THREE.DoubleSide }));
    cap.rotation.x = -Math.PI / 2;
    column.position.set(at[0], 0.5, at[2]); cap.position.set(at[0], 1, at[2]);
    scene.add(ring, pulse, column); if (id !== 'vault') scene.add(cap);
    venues[id] = { ring, pulse, column, cap, color, height: id === 'vault' ? 0.2 : 1, target: 1, pulseAt: -10, top: new THREE.Vector3(at[0], 1, at[2]) };
    if (id !== 'vault') {
      line([new THREE.Vector3(at[0], 0.03, at[2]), new THREE.Vector3(VENUE_AT.vault[0], 0.03, VENUE_AT.vault[2])], 0x1f1f25);
      line([new THREE.Vector3(at[0], 0.03, at[2]), new THREE.Vector3(at[0], 0.03, VENUE_Z[id])], color.getHex(), 0.18);
    }
    line([vec(AGENT_AT.Executor), new THREE.Vector3(at[0], 0.05, at[2])], 0x16161a);
  }

  // The market wall.
  const wall = new THREE.Group(); scene.add(wall);
  const outline = [[WALL.left, WALL.bottom], [WALL.right, WALL.bottom], [WALL.right, WALL.top], [WALL.left, WALL.top], [WALL.left, WALL.bottom]].map(([x, y]) => new THREE.Vector3(x, y, WALL.z));
  line(outline, 0x1c1c22);
  let wallItems = [], head = new THREE.Vector3(WALL.right, 3, WALL.z), scale = { low: 0, high: 1 };
  const headDot = new THREE.Mesh(new THREE.SphereGeometry(0.12, 16, 16), new THREE.MeshBasicMaterial({ color: 0xffffff })); scene.add(headDot);

  function setChart(chart) {
    for (const item of wallItems) { wall.remove(item); item.geometry.dispose(); item.material.dispose(); }
    wallItems = [];
    const points = chart.lines.flatMap(({ data }) => data);
    if (points.length < 2) return;
    const xs = chart.extent?.x ?? [Math.min(...points.map(([x]) => x)), Math.max(...points.map(([x]) => x))];
    const values = points.map(([, y]) => y).concat(chart.bands.flatMap(({ lower, upper }) => [lower, upper]), chart.extent?.y ?? []);
    let low = Math.min(...values), high = Math.max(...values);
    const pad = (high - low || 1) * 0.08; low -= pad; high += pad; scale = { low, high };
    const mx = (x) => WALL.left + (Math.min(Math.max(x, xs[0]), xs[1]) - xs[0]) / (xs[1] - xs[0] || 1) * (WALL.right - WALL.left);
    const my = (y) => WALL.bottom + (y - low) / (high - low) * (WALL.top - WALL.bottom);
    const add = (item) => { wall.add(item); wallItems.push(item); };
    for (const band of chart.bands.slice(-90)) {
      const left = mx(band.from), right = mx(band.to); if (right - left < 0.01) continue;
      const z = VENUE_Z[band.venue] ?? WALL.z;
      const box = new THREE.BoxGeometry(right - left, Math.max(0.02, my(band.upper) - my(band.lower)), 0.3);
      const slab = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: band.color, transparent: true, opacity: (band.opacity ?? 0.1) * 0.35, depthWrite: false }));
      slab.position.set((left + right) / 2, (my(band.upper) + my(band.lower)) / 2, z); add(slab);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), new THREE.LineBasicMaterial({ color: band.color, transparent: true, opacity: 0.4 }));
      edges.position.copy(slab.position); add(edges);
    }
    chart.lines.forEach((series, order) => {
      if (series.data.length < 2) return;
      const path = series.data.map(([x, y]) => new THREE.Vector3(mx(x), my(y), WALL.z + 0.5));
      add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(path), new THREE.LineBasicMaterial({ color: series.color })));
      if (order === 0) {
        // A curtain of light under the main line gives the market some body.
        const strip = []; for (const point of path) strip.push(point.x, point.y, point.z, point.x, WALL.bottom, point.z);
        const index = []; for (let i = 0; i < path.length - 1; i += 1) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
        const geometry = new THREE.BufferGeometry(); geometry.setAttribute('position', new THREE.Float32BufferAttribute(strip, 3)); geometry.setIndex(index);
        add(new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: series.color, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false })));
        head = path.at(-1).clone();
      }
    });
    for (const marker of chart.markers ?? []) add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(mx(marker.x), WALL.bottom, WALL.z + 0.5), new THREE.Vector3(mx(marker.x), WALL.top, WALL.z + 0.5)]),
      new THREE.LineBasicMaterial({ color: marker.color, transparent: true, opacity: 0.6 })));
    headDot.position.copy(head);
  }

  // Particles: hand-offs, payments and capital on the move.
  const particles = [];
  const dot = new THREE.SphereGeometry(0.09, 10, 10);
  function stream(from, to, color, { count = 6, arc = 1.2, duration = 0.9 } = {}) {
    for (let i = 0; i < count; i += 1) {
      const mesh = new THREE.Mesh(dot, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0 }));
      scene.add(mesh); particles.push({ mesh, from: from.clone(), to: to.clone(), arc, duration, start: clock.getElapsedTime() + i * 0.09 });
    }
  }
  const clock = new THREE.Clock();
  const state = { active: null, waiting: false };

  const api = {
    update(view) {
      state.active = view.active; state.waiting = Boolean(view.pending);
      setChart(view.chart);
      const total = Math.max(view.total, 1);
      for (const venue of view.venues) venues[venue.id].target = Math.max(0.03, venue.value / total * 5.2);
      venues.vault.target = 0.25 + Math.sqrt(Math.max(view.vault, 0) / total) * 1.1;
    },
    flow(flow) {
      if (!flow || !AGENT_AT[flow.from] || !AGENT_AT[flow.to]) return;
      const color = flow.kind === 'pay' ? '#ffd66b' : flow.kind === 'veto' ? '#ff5d5d' : AGENT_COLOR[flow.from];
      stream(vec(AGENT_AT[flow.from]), vec(AGENT_AT[flow.to]), color, { arc: flow.kind === 'veto' ? -0.9 : 0.7, count: flow.kind === 'pay' ? 3 : 6 });
    },
    capital(capital) {
      if (!capital) return;
      const now = clock.getElapsedTime();
      const ids = capital.venues.filter((id) => venues[id]);
      const top = (id) => venues[id].top.clone();
      for (const id of ids) { venues[id].pulseAt = now; stream(vec(AGENT_AT.Executor), top(id), AGENT_COLOR.Executor, { count: 4, arc: 0.4, duration: 0.7 }); }
      if (capital.direction === 'toVault') for (const id of ids) stream(top(id), top('vault'), VENUE_COLOR[id], { count: 12, arc: 2.2, duration: 1.3 });
      if (capital.direction === 'fromVault') for (const id of ids) stream(top('vault'), top(id), VENUE_COLOR[id], { count: 12, arc: 2.2, duration: 1.3 });
      if (capital.direction === 'bridge' && ids.length === 2) stream(top(ids[0]), top(ids[1]), VENUE_COLOR[ids[1]], { count: 14, arc: 3.2, duration: 1.5 });
      if (['toVault', 'fromVault', 'hedge'].includes(capital.direction)) venues.vault.pulseAt = now;
    },
    resize() {
      const { clientWidth: width, clientHeight: height } = container;
      renderer.setSize(width, height); composer.setSize(width, height); bloom.setSize(width, height);
      camera.aspect = width / height; camera.updateProjectionMatrix();
    },
    dispose() { cancelAnimationFrame(frameId); controls.dispose(); renderer.dispose(); renderer.domElement.remove(); },
  };

  const anchors = () => ({ head, wallTop: new THREE.Vector3(WALL.right, WALL.top, WALL.z), wallBottom: new THREE.Vector3(WALL.right, WALL.bottom, WALL.z),
    ...Object.fromEntries(Object.entries(AGENT_AT).map(([id, at]) => [`agent:${id}`, new THREE.Vector3(at[0], at[1] - 0.75, at[2])])),
    ...Object.fromEntries(Object.entries(venues).map(([id, venue]) => [`venue:${id}`, id === 'vault' ? new THREE.Vector3(VENUE_AT.vault[0] + 2.9, 1.5, VENUE_AT.vault[2]) : new THREE.Vector3(venue.top.x, venue.top.y + 1.45, venue.top.z)])) });

  let frameId = 0, sway = 1;
  const projected = new THREE.Vector3();
  function frame() {
    frameId = requestAnimationFrame(frame);
    const now = clock.getElapsedTime();
    // Sway gently rather than orbit all the way round.
    const azimuth = controls.getAzimuthalAngle();
    if (azimuth > 0.2) sway = 1; if (azimuth < -0.2) sway = -1;
    controls.autoRotateSpeed = 0.35 * sway; controls.update();

    for (const [id, agent] of Object.entries(agents)) {
      const lit = state.active === id || (id === 'Owner' && state.waiting);
      agent.level += ((lit ? 1 : 0.28) - agent.level) * 0.12;
      const beat = lit ? 1 + Math.sin(now * 7) * 0.08 : 1;
      agent.core.scale.setScalar((0.8 + agent.level * 0.9) * beat);
      agent.core.material.color.copy(agent.color).multiplyScalar(0.25 + agent.level * 0.75);
      agent.shell.material.opacity = 0.08 + agent.level * 0.45;
      agent.shell.rotation.y = now * (0.2 + agent.level * 0.9); agent.shell.rotation.x = now * 0.13;
      agent.shell.scale.setScalar(0.9 + agent.level * 0.5);
    }
    for (const [id, venue] of Object.entries(venues)) {
      venue.height += (venue.target - venue.height) * 0.07;
      if (id === 'vault') { venue.column.scale.setScalar(venue.height); venue.column.position.y = 0.9 + Math.sin(now * 1.3) * 0.08; venue.column.rotation.y = now * 0.4; venue.top.set(VENUE_AT.vault[0], 0.9, VENUE_AT.vault[2]); }
      else { venue.column.scale.y = venue.height; venue.column.position.y = venue.height / 2; venue.cap.position.y = venue.height; venue.top.y = venue.height; }
      const age = now - venue.pulseAt;
      venue.pulse.material.opacity = age < 1.4 ? 0.9 * (1 - age / 1.4) : 0;
      venue.pulse.scale.setScalar(1 + Math.min(age, 1.4) * 1.3);
      venue.ring.material.opacity = age < 1.4 ? 1 : 0.55;
    }
    for (let i = particles.length - 1; i >= 0; i -= 1) {
      const particle = particles[i];
      const t = (now - particle.start) / particle.duration;
      if (t < 0) continue;
      if (t >= 1) { scene.remove(particle.mesh); particle.mesh.material.dispose(); particles.splice(i, 1); continue; }
      particle.mesh.position.lerpVectors(particle.from, particle.to, t);
      particle.mesh.position.y += Math.sin(Math.PI * t) * particle.arc;
      particle.mesh.material.opacity = Math.sin(Math.PI * t) * 0.9 + 0.1;
    }
    headDot.scale.setScalar(1 + Math.sin(now * 4) * 0.25);
    composer.render();

    // Pin the HTML labels to their places in the scene.
    const { clientWidth: width, clientHeight: height } = container;
    const places = anchors();
    for (const label of container.querySelectorAll('[data-anchor]')) {
      const place = places[label.dataset.anchor]; if (!place) continue;
      projected.copy(place).project(camera);
      label.style.transform = `translate(-50%, 0) translate(${((projected.x + 1) / 2 * width).toFixed(1)}px, ${((1 - projected.y) / 2 * height).toFixed(1)}px)`;
      label.style.visibility = projected.z < 1 ? 'visible' : 'hidden';
    }
  }
  api.resize(); frame();
  api.scale = () => scale;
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
