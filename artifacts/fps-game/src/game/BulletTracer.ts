import * as THREE from "three";

interface Bullet {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  start: THREE.Vector3;
  end: THREE.Vector3;
  totalDist: number;
  travelSpeed: number;
  elapsed: number;
  totalTime: number;
  trailLength: number;
}

export class BulletTracer {
  private scene: THREE.Scene;
  private bullets: Bullet[] = [];

  constructor(scene: THREE.Scene) {
    this.scene = scene;
  }

  spawn(start: THREE.Vector3, end: THREE.Vector3) {
    const dir = new THREE.Vector3().subVectors(end, start);
    const dist = dir.length();
    if (dist < 0.01) return;

    const SPEED = 280;
    const totalTime = dist / SPEED;
    const trailLength = Math.min(6, dist * 0.12);

    const geo = new THREE.CylinderGeometry(0.018, 0.006, trailLength, 5);
    geo.rotateX(Math.PI / 2);

    const mat = new THREE.MeshBasicMaterial({
      color: 0xffe866,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
    });

    const mesh = new THREE.Mesh(geo, mat);

    const dirNorm = dir.clone().normalize();
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dirNorm);
    mesh.position.copy(start);
    mesh.renderOrder = 10;
    this.scene.add(mesh);

    this.bullets.push({
      mesh,
      material: mat,
      start: start.clone(),
      end: end.clone(),
      totalDist: dist,
      travelSpeed: SPEED,
      elapsed: 0,
      totalTime,
      trailLength,
    });
  }

  update(dt: number) {
    const alive: Bullet[] = [];
    for (const b of this.bullets) {
      b.elapsed += dt;
      const t = Math.min(1, b.elapsed / b.totalTime);

      b.mesh.position.lerpVectors(b.start, b.end, t);

      const fadeStart = 0.72;
      if (t >= fadeStart) {
        b.material.opacity = 0.92 * (1 - (t - fadeStart) / (1 - fadeStart));
      }

      if (t >= 1) {
        this.scene.remove(b.mesh);
        b.material.dispose();
      } else {
        alive.push(b);
      }
    }
    this.bullets = alive;
  }

  dispose() {
    for (const b of this.bullets) {
      this.scene.remove(b.mesh);
      b.material.dispose();
    }
    this.bullets = [];
  }
}
