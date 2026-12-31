"use client";

import { useEffect, useMemo, useRef } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { useResolvedTheme } from "@/components/ThemeToggle";

/**
 * The landing page's 3D piece: two people (the orbiting dots) passing sealed
 * packets through a relay they do not have to trust (the cage in the middle).
 * Decoration only: it says nothing the text beside it does not say, and the
 * page works the same without it.
 *
 * Plain three.js through React Three Fiber, no loaders, no textures fetched
 * and no web workers, so the site's Content-Security-Policy needs no change.
 * This file is only ever loaded in the browser (see Hero3D.tsx).
 */

const ACCENT = "#b6ff3c";
const SECONDARY = "#6ee7ff";

/**
 * On the light theme the glows (added light) barely show, so the body is
 * pale and the lines are drawn darker and stronger.
 */
const LOOK = {
  dark: { body: "#0a1210", cage: ACCENT, shell: "#ffffff", shellOpacity: 0.1, orbitOpacity: 0.14, accent: ACCENT, secondary: SECONDARY },
  light: { body: "#e6eedc", cage: "#4f8a00", shell: "#12170f", shellOpacity: 0.12, orbitOpacity: 0.4, accent: "#5f9e00", secondary: "#0090b0" },
} as const;
const PACKETS = 16;
const DUST = 420;
/** The scene starts a little way into its loop, where it looks best. */
const START_AT = 2.4;

/** A soft round dot, drawn once, used for every glow and point. */
function useDotTexture(): THREE.Texture {
  const texture = useMemo(() => {
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      g.addColorStop(0, "rgba(255,255,255,1)");
      g.addColorStop(0.25, "rgba(255,255,255,0.55)");
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, size, size);
    }
    const t = new THREE.CanvasTexture(canvas);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, []);
  useEffect(() => () => texture.dispose(), [texture]);
  return texture;
}

/** Where a peer is on its tilted orbit at time `t`. */
function orbit(t: number, radius: number, tilt: number, phase: number, out: THREE.Vector3) {
  const a = t + phase;
  out.set(Math.cos(a) * radius, Math.sin(a) * radius * Math.sin(tilt), Math.sin(a) * radius * Math.cos(tilt));
  return out;
}

// Scratch vectors for the per-frame maths. This module is only loaded in the
// browser and there is one scene, so sharing them is safe.
const PEER_A = new THREE.Vector3();
const PEER_B = new THREE.Vector3();
const POINT = new THREE.Vector3();
const ORIGIN = new THREE.Vector3(0, 0, 0);

type Parts = {
  cage: THREE.Group | null;
  shell: THREE.LineSegments | null;
  core: THREE.Group | null;
  pulse: THREE.Mesh | null;
  peerA: THREE.Group | null;
  peerB: THREE.Group | null;
  packets: THREE.Points | null;
  dust: THREE.Points | null;
};

/** Put every moving part where it belongs at time `t` (seconds). */
function pose(t: number, parts: Parts) {
  orbit(t * 0.35, 2.75, 0.5, 0, PEER_A);
  orbit(t * 0.35, 2.75, -0.42, Math.PI * 0.92, PEER_B);
  parts.peerA?.position.copy(PEER_A);
  parts.peerB?.position.copy(PEER_B);

  // Packets leave one peer, pass through the cage, arrive at the other;
  // every second one travels the opposite way.
  const positions = parts.packets?.geometry.getAttribute("position") as
    | THREE.BufferAttribute
    | undefined;
  if (positions) {
    for (let i = 0; i < PACKETS; i++) {
      const forward = i % 2 === 0;
      const k = (t * 0.22 + i / PACKETS) % 1;
      const from = forward ? PEER_A : PEER_B;
      const to = forward ? PEER_B : PEER_A;
      if (k < 0.5) POINT.lerpVectors(from, ORIGIN, k * 2);
      else POINT.lerpVectors(ORIGIN, to, (k - 0.5) * 2);
      // A slight arc, so the two directions do not sit on one line.
      POINT.y += Math.sin(k * Math.PI) * (forward ? 0.28 : -0.28);
      positions.setXYZ(i, POINT.x, POINT.y, POINT.z);
    }
    positions.needsUpdate = true;
  }

  if (parts.cage) {
    parts.cage.rotation.y = t * 0.18;
    parts.cage.rotation.x = Math.sin(t * 0.11) * 0.25;
  }
  if (parts.shell) {
    parts.shell.rotation.y = -t * 0.07;
    parts.shell.rotation.z = t * 0.05;
  }
  parts.core?.scale.setScalar(1 + Math.sin(t * 2.1) * 0.08);
  if (parts.dust) parts.dust.rotation.y = t * 0.012;

  // A ring that spreads out from the middle every few seconds.
  if (parts.pulse) {
    const k = (t % 4.5) / 4.5;
    parts.pulse.scale.setScalar(0.6 + k * 3.4);
    (parts.pulse.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.35;
  }
}

function Glow({ map, color, scale }: { map: THREE.Texture; color: string; scale: number }) {
  return (
    <sprite scale={scale}>
      <spriteMaterial
        map={map}
        color={color}
        transparent
        opacity={0.9}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </sprite>
  );
}

function Scene({ animate }: { animate: boolean }) {
  const dot = useDotTexture();
  const root = useRef<THREE.Group>(null);
  const cage = useRef<THREE.Group>(null);
  const shell = useRef<THREE.LineSegments>(null);
  const core = useRef<THREE.Group>(null);
  const pulse = useRef<THREE.Mesh>(null);
  const peerA = useRef<THREE.Group>(null);
  const peerB = useRef<THREE.Group>(null);
  const packets = useRef<THREE.Points>(null);
  const dust = useRef<THREE.Points>(null);

  const cageEdges = useMemo(() => new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.25, 1)), []);
  const shellEdges = useMemo(() => new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1.9, 0)), []);
  const ringPoints = useMemo(() => {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a), 0, Math.sin(a)));
    }
    return new THREE.BufferGeometry().setFromPoints(pts);
  }, []);

  const packetGeometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(PACKETS * 3), 3));
    return g;
  }, []);

  const dustGeometry = useMemo(() => {
    // Deterministic scatter (no Math.random), so every visit looks the same.
    const positions = new Float32Array(DUST * 3);
    let seed = 7;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < DUST; i++) {
      const r = 3.2 + rand() * 4.5;
      const theta = rand() * Math.PI * 2;
      const phi = Math.acos(2 * rand() - 1);
      positions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = r * Math.cos(phi);
      positions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    return g;
  }, []);

  useEffect(
    () => () => {
      cageEdges.dispose();
      shellEdges.dispose();
      ringPoints.dispose();
      packetGeometry.dispose();
      dustGeometry.dispose();
    },
    [cageEdges, shellEdges, ringPoints, packetGeometry, dustGeometry],
  );

  const parts = (): Parts => ({
    cage: cage.current,
    shell: shell.current,
    core: core.current,
    pulse: pulse.current,
    peerA: peerA.current,
    peerB: peerB.current,
    packets: packets.current,
    dust: dust.current,
  });

  // Something to look at before the first animated frame, and the whole
  // picture for people who asked for reduced motion.
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => {
    pose(START_AT, parts());
    invalidate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useFrame((state, delta) => {
    if (animate) pose(state.clock.elapsedTime + START_AT, parts());
    const group = root.current;
    if (group) {
      const ease = 1 - Math.exp(-delta * 3);
      const targetY = animate ? state.pointer.x * 0.4 : 0;
      const targetX = animate ? -state.pointer.y * 0.25 : 0;
      group.rotation.y += (targetY - group.rotation.y) * ease;
      group.rotation.x += (targetX - group.rotation.x) * ease;
    }
  });

  const look = LOOK[useResolvedTheme()];

  return (
    <group ref={root}>
      <ambientLight intensity={0.5} />
      <pointLight position={[4, 3, 5]} intensity={60} color={ACCENT} />
      <pointLight position={[-5, -2, 3]} intensity={40} color={SECONDARY} />

      {/* The relay: a faceted body inside a wire cage, with something sealed in it. */}
      <group ref={cage}>
        <mesh>
          <icosahedronGeometry args={[1.2, 1]} />
          <meshStandardMaterial
            color={look.body}
            metalness={0.7}
            roughness={0.28}
            flatShading
            transparent
            opacity={0.55}
            depthWrite={false}
          />
        </mesh>
        <lineSegments geometry={cageEdges}>
          <lineBasicMaterial color={look.cage} transparent opacity={0.6} />
        </lineSegments>
        <group ref={core}>
          <mesh>
            <sphereGeometry args={[0.2, 24, 24]} />
            <meshBasicMaterial color={ACCENT} />
          </mesh>
          <Glow map={dot} color={ACCENT} scale={1.7} />
        </group>
      </group>

      <lineSegments ref={shell} geometry={shellEdges}>
        <lineBasicMaterial color={look.shell} transparent opacity={look.shellOpacity} />
      </lineSegments>

      <mesh ref={pulse} rotation={[Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.98, 1, 96]} />
        <meshBasicMaterial
          color={ACCENT}
          transparent
          opacity={0}
          side={THREE.DoubleSide}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
        />
      </mesh>

      {/* The two orbits, and the two people on them. */}
      <lineLoop geometry={ringPoints} scale={2.75} rotation={[Math.PI / 2 - 0.5, 0, 0]}>
        <lineBasicMaterial color={look.accent} transparent opacity={look.orbitOpacity} />
      </lineLoop>
      <lineLoop geometry={ringPoints} scale={2.75} rotation={[Math.PI / 2 + 0.42, 0, 0]}>
        <lineBasicMaterial color={look.secondary} transparent opacity={look.orbitOpacity} />
      </lineLoop>

      <group ref={peerA}>
        <mesh>
          <sphereGeometry args={[0.11, 20, 20]} />
          <meshBasicMaterial color={ACCENT} />
        </mesh>
        <Glow map={dot} color={ACCENT} scale={0.9} />
      </group>
      <group ref={peerB}>
        <mesh>
          <sphereGeometry args={[0.11, 20, 20]} />
          <meshBasicMaterial color={SECONDARY} />
        </mesh>
        <Glow map={dot} color={SECONDARY} scale={0.9} />
      </group>

      <points ref={packets} geometry={packetGeometry} frustumCulled={false}>
        <pointsMaterial
          map={dot}
          color="#eaffc4"
          size={0.16}
          sizeAttenuation
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
        />
      </points>

      <points ref={dust} geometry={dustGeometry}>
        <pointsMaterial
          map={dot}
          color="#bfe9c9"
          size={0.05}
          sizeAttenuation
          transparent
          opacity={0.55}
          depthWrite={false}
        />
      </points>
    </group>
  );
}

/**
 * Pull the camera back far enough that the orbits and their glow stay inside
 * the frame: further for a square or tall box than for a wide one.
 */
function Rig() {
  const camera = useThree((s) => s.camera);
  const aspect = useThree((s) => s.size.width / Math.max(1, s.size.height));
  useEffect(() => {
    camera.position.set(0, 0.4, aspect < 0.9 ? 11 : aspect < 1.3 ? 9.8 : 8.6);
    camera.lookAt(0, 0, 0);
  }, [camera, aspect]);
  return null;
}

export default function HeroScene({ animate }: { animate: boolean }) {
  return (
    <Canvas
      dpr={[1, 1.75]}
      camera={{ fov: 38, near: 0.1, far: 60, position: [0, 0.4, 8.2] }}
      gl={{ antialias: true, alpha: true }}
      // With animation off (reduced motion, or scrolled out of view) nothing
      // is drawn again until something changes.
      frameloop={animate ? "always" : "demand"}
      style={{ position: "absolute", inset: 0 }}
    >
      <Rig />
      <Scene animate={animate} />
    </Canvas>
  );
}
