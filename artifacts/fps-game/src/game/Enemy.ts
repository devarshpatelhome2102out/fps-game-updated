import * as THREE from "three";
import { CharacterLoader, CharacterInstance, CHARACTER_TARGET_HEIGHT } from "./CharacterLoader";

export type EnemyState = "patrol" | "chase" | "attack" | "dead";

const ENEMY_HEIGHT = CHARACTER_TARGET_HEIGHT;

export class Enemy {
  mesh: THREE.Group;
  health = 100;
  maxHealth = 100;
  position: THREE.Vector3;
  velocity = new THREE.Vector3();
  state: EnemyState = "patrol";
  private patrolTarget: THREE.Vector3;
  private patrolPoints: THREE.Vector3[];
  private patrolIndex = 0;
  private attackCooldown = 0;
  private attackRate = 1.5;
  private stateTimer = 0;
  private alertness = 0;
  id: number;
  private static nextId = 0;

  private charInstance: CharacterInstance | null = null;
  private usingFbx = false;

  private fallbackMeshes: {
    body: THREE.Mesh;
    head: THREE.Mesh;
    legL: THREE.Mesh;
    legR: THREE.Mesh;
    armL: THREE.Mesh;
    armR: THREE.Mesh;
    healthBar: THREE.Mesh;
    healthBarBg: THREE.Mesh;
    walkTime: number;
  } | null = null;

  private healthBar: THREE.Mesh;
  private healthBarBg: THREE.Mesh;

  private deathTimer = 0;

  private DETECTION_RANGE = 28;
  private ATTACK_RANGE = 22;
  private chaseSpeed = 5.5;
  private attackMoveSpeed = 3.0;
  private flankAngle = 0;
  private flankTimer = 0;
  private flankDir = 1;
  wave = 1;

  private prevAnimState: "idle" | "walk" | "run" | "fire" | "dead" = "idle";

  constructor(spawnPos: THREE.Vector3, patrolPoints: THREE.Vector3[]) {
    this.id = Enemy.nextId++;
    this.position = spawnPos.clone();
    this.patrolPoints = patrolPoints;
    this.patrolTarget = patrolPoints[0]?.clone() ?? spawnPos.clone();

    this.mesh = new THREE.Group();
    this.mesh.position.copy(this.position);

    const { hb, hbBg } = this._buildHealthBar();
    this.healthBar = hb;
    this.healthBarBg = hbBg;

    this._buildFallbackMesh();
    this._tryUpgradeToFbx();
  }

  private _buildHealthBar() {
    const hpBgGeo = new THREE.PlaneGeometry(0.8, 0.09);
    const hpBgMat = new THREE.MeshBasicMaterial({ color: 0x330000, depthTest: false, transparent: true, opacity: 0.85 });
    const hbBg = new THREE.Mesh(hpBgGeo, hpBgMat);
    hbBg.position.y = ENEMY_HEIGHT + 0.15;
    hbBg.renderOrder = 1;

    const hpGeo = new THREE.PlaneGeometry(0.8, 0.09);
    const hpMat = new THREE.MeshBasicMaterial({ color: 0x00dd44, depthTest: false, transparent: true, opacity: 0.95 });
    const hb = new THREE.Mesh(hpGeo, hpMat);
    hb.position.y = ENEMY_HEIGHT + 0.15;
    hb.renderOrder = 2;

    return { hb, hbBg };
  }

  private _buildFallbackMesh() {
    const bodyGeo = new THREE.BoxGeometry(0.7, 0.9, 0.4, 2, 2, 1);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x2d5a1a, roughness: 0.85, metalness: 0.05 });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = 0.9;
    body.castShadow = true;

    const vestGeo = new THREE.BoxGeometry(0.72, 0.5, 0.42);
    const vestMat = new THREE.MeshStandardMaterial({ color: 0x3a4820, roughness: 0.9, metalness: 0.0 });
    const vest = new THREE.Mesh(vestGeo, vestMat);
    vest.position.set(0, 0.22, 0);
    body.add(vest);

    for (let i = -1; i <= 1; i++) {
      const pouch = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.16, 0.08),
        new THREE.MeshStandardMaterial({ color: 0x2a3515, roughness: 0.95 }),
      );
      pouch.position.set(i * 0.2, 0.08, 0.22);
      vest.add(pouch);
    }

    const headGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    const headMat = new THREE.MeshStandardMaterial({ color: 0xe8b88a, roughness: 0.9 });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 1.75;
    head.castShadow = true;

    const helmetGeo = new THREE.BoxGeometry(0.54, 0.3, 0.54);
    const helmetMat = new THREE.MeshStandardMaterial({ color: 0x4a4a2a, roughness: 0.7, metalness: 0.3 });
    const helmet = new THREE.Mesh(helmetGeo, helmetMat);
    helmet.position.y = 1.95;
    helmet.castShadow = true;

    const brim = new THREE.Mesh(
      new THREE.BoxGeometry(0.56, 0.06, 0.28),
      new THREE.MeshStandardMaterial({ color: 0x3a3a1e, roughness: 0.8 }),
    );
    brim.position.set(0, 1.75, 0.26);

    const legGeo = new THREE.BoxGeometry(0.28, 0.65, 0.28);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x3a3a1a, roughness: 0.9 });
    const legL = new THREE.Mesh(legGeo, legMat);
    legL.position.set(-0.17, 0.33, 0);
    legL.castShadow = true;
    const legR = new THREE.Mesh(legGeo, legMat);
    legR.position.set(0.17, 0.33, 0);
    legR.castShadow = true;

    for (const leg of [legL, legR]) {
      const boot = new THREE.Mesh(
        new THREE.BoxGeometry(0.30, 0.18, 0.32),
        new THREE.MeshStandardMaterial({ color: 0x1a1206, roughness: 0.95 }),
      );
      boot.position.set(0, -0.42, 0.02);
      leg.add(boot);
    }

    const armGeo = new THREE.BoxGeometry(0.22, 0.7, 0.22);
    const armMat = new THREE.MeshStandardMaterial({ color: 0x2d5a1a, roughness: 0.85 });
    const armL = new THREE.Mesh(armGeo, armMat);
    armL.position.set(-0.46, 0.9, 0);
    armL.castShadow = true;
    const armR = new THREE.Mesh(armGeo, armMat);
    armR.position.set(0.46, 0.9, 0);
    armR.castShadow = true;

    const gunGeo = new THREE.BoxGeometry(0.07, 0.07, 0.45);
    const gunMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.4, metalness: 0.9 });
    const gun = new THREE.Mesh(gunGeo, gunMat);
    gun.position.set(0, -0.2, -0.28);
    armR.add(gun);

    this.mesh.add(body, head, helmet, brim, legL, legR, armL, armR, this.healthBarBg, this.healthBar);

    this.fallbackMeshes = { body, head, legL, legR, armL, armR, healthBar: this.healthBar, healthBarBg: this.healthBarBg, walkTime: 0 };
  }

  private _tryUpgradeToFbx() {
    const loader = CharacterLoader.get();
    if (loader.ready) {
      this._doUpgrade();
    } else {
      loader.preload(() => this._doUpgrade());
    }
  }

  private _doUpgrade() {
    const loader = CharacterLoader.get();
    if (loader.failed) return;
    const inst = loader.create();
    if (!inst) return;

    this._clearFallbackChildren();

    // Group is a child of this.mesh (which sits at feet position).
    // Set local position so the character stands with feet at mesh origin.
    inst.group.position.set(0, loader.yOffset, 0);
    inst.group.rotation.y = 0;

    this.mesh.add(inst.group, this.healthBarBg, this.healthBar);

    this.charInstance = inst;
    this.usingFbx = true;
    this.fallbackMeshes = null;

    inst.setState("idle");
  }

  private _clearFallbackChildren() {
    const toRemove = [...this.mesh.children];
    for (const child of toRemove) {
      this.mesh.remove(child);
    }
  }

  setDifficulty(wave: number) {
    this.wave = wave;
    const w = Math.max(0, wave - 1);
    this.DETECTION_RANGE   = Math.min(45, 28 + w * 2.0);
    this.ATTACK_RANGE      = Math.min(32, 22 + w * 1.2);
    this.attackRate        = Math.max(0.45, 1.5 - w * 0.12);
    this.chaseSpeed        = Math.min(10, 5.5 + w * 0.55);
    this.attackMoveSpeed   = Math.min(6, 3.0 + w * 0.35);
  }

  update(dt: number, playerPos: THREE.Vector3, playerVisible: boolean) {
    if (this.state === "dead") {
      this.deathTimer += dt;
      if (this.charInstance) this.charInstance.update(dt);
      return;
    }

    this.attackCooldown = Math.max(0, this.attackCooldown - dt);
    this.stateTimer += dt;

    const distToPlayer = this.position.distanceTo(playerPos);

    if (playerVisible && distToPlayer < this.DETECTION_RANGE) {
      this.alertness = Math.min(1, this.alertness + dt * 2.5);
    } else {
      this.alertness = Math.max(0, this.alertness - dt * 0.5);
    }

    if (this.alertness > 0.5 && distToPlayer < this.DETECTION_RANGE) {
      if (distToPlayer < this.ATTACK_RANGE) {
        this.state = "attack";
      } else {
        this.state = "chase";
      }
    } else if (this.alertness < 0.2) {
      this.state = "patrol";
    }

    switch (this.state) {
      case "patrol": this.doPatrol(dt); break;
      case "chase":  this.doChase(dt, playerPos); break;
      case "attack": this.doAttack(dt, playerPos); break;
    }

    this.mesh.position.copy(this.position);

    if (this.usingFbx && this.charInstance) {
      this.charInstance.update(dt);
    } else if (this.fallbackMeshes) {
      this._animateFallback();
    }

    const hpRatio = Math.max(0, this.health / this.maxHealth);
    this.healthBar.scale.x = hpRatio;
    this.healthBar.position.x = -(1 - hpRatio) * 0.4;

    const barY = ENEMY_HEIGHT + 0.15;
    this.healthBarBg.position.y = barY;
    this.healthBar.position.y = barY;

    this.healthBarBg.lookAt(playerPos.x, this.healthBarBg.getWorldPosition(new THREE.Vector3()).y, playerPos.z);
    this.healthBar.lookAt(playerPos.x, this.healthBar.getWorldPosition(new THREE.Vector3()).y, playerPos.z);
  }

  private _setAnimState(s: "idle" | "walk" | "run" | "fire" | "dead") {
    if (!this.charInstance || this.prevAnimState === s) return;
    this.prevAnimState = s;
    switch (s) {
      case "idle": this.charInstance.setState("idle"); break;
      case "walk": this.charInstance.setState("walk"); break;
      case "run":  this.charInstance.setState("run");  break;
      case "fire": this.charInstance.setState("fire"); break;
      case "dead": this.charInstance.setState("die");  break;
    }
  }

  private doPatrol(dt: number) {
    const dist = this.position.distanceTo(this.patrolTarget);
    if (dist < 1.5) {
      this.patrolIndex = (this.patrolIndex + 1) % this.patrolPoints.length;
      this.patrolTarget.copy(this.patrolPoints[this.patrolIndex]);
    }
    const dir = new THREE.Vector3().subVectors(this.patrolTarget, this.position).setY(0).normalize();
    this.velocity.x = dir.x * 2.5;
    this.velocity.z = dir.z * 2.5;
    this.mesh.rotation.y = Math.atan2(dir.x, dir.z);
    if (this.fallbackMeshes) { this.fallbackMeshes.walkTime += dt * 3; }
    this._setAnimState("walk");
  }

  private doChase(dt: number, playerPos: THREE.Vector3) {
    const dir = new THREE.Vector3().subVectors(playerPos, this.position).setY(0).normalize();
    this.velocity.x = dir.x * this.chaseSpeed;
    this.velocity.z = dir.z * this.chaseSpeed;
    this.mesh.rotation.y = Math.atan2(dir.x, dir.z);
    if (this.fallbackMeshes) { this.fallbackMeshes.walkTime += dt * (this.chaseSpeed * 1.4); }
    this._setAnimState("run");
  }

  private doAttack(dt: number, playerPos: THREE.Vector3) {
    const toPlayer = new THREE.Vector3().subVectors(playerPos, this.position).setY(0);
    const dist2 = this.position.distanceTo(playerPos);
    const dir = toPlayer.normalize();

    if (dist2 > this.ATTACK_RANGE * 0.6) {
      this.flankTimer -= dt;
      if (this.flankTimer <= 0) {
        this.flankDir = Math.random() > 0.5 ? 1 : -1;
        this.flankTimer = 1.2 + Math.random() * 1.5;
      }
      const flankStrength = Math.min(0.6, (this.wave - 1) * 0.08);
      const perp = new THREE.Vector3(-dir.z, 0, dir.x);
      const moveDir = new THREE.Vector3(
        dir.x + perp.x * flankStrength * this.flankDir,
        0,
        dir.z + perp.z * flankStrength * this.flankDir,
      ).normalize();

      this.velocity.x = moveDir.x * this.attackMoveSpeed;
      this.velocity.z = moveDir.z * this.attackMoveSpeed;
      if (this.fallbackMeshes) { this.fallbackMeshes.walkTime += dt * 5; }
      this._setAnimState("run");
    } else {
      this.velocity.set(0, 0, 0);
      this._setAnimState("fire");
    }
    this.mesh.rotation.y = Math.atan2(dir.x, dir.z);
  }

  private _animateFallback() {
    const fb = this.fallbackMeshes;
    if (!fb) return;
    const moving = Math.hypot(this.velocity.x, this.velocity.z) > 0.5;
    if (moving) {
      const swing = Math.sin(fb.walkTime) * 0.45;
      fb.legL.rotation.x = swing;
      fb.legR.rotation.x = -swing;
      fb.armL.rotation.x = -swing * 0.55;
      fb.armR.rotation.x = swing * 0.55;
      fb.body.position.y = 0.9 + Math.abs(Math.sin(fb.walkTime * 2)) * 0.022;
    }
  }

  canAttack(): boolean {
    return this.state === "attack" && this.attackCooldown <= 0;
  }

  resetAttackCooldown() {
    this.attackCooldown = this.attackRate;
  }

  getAttackRay(): THREE.Ray {
    const dir = new THREE.Vector3(0, 0, -1).applyEuler(this.mesh.rotation);
    return new THREE.Ray(this.position.clone().setY(1.2), dir);
  }

  takeDamage(amount: number): boolean {
    if (this.state === "dead") return false;
    this.health -= amount;
    if (this.health <= 0) {
      this.health = 0;
      this.die();
      return true;
    }
    this.state = "chase";
    this.alertness = 1;
    return false;
  }

  private die() {
    this.state = "dead";
    this.velocity.set(0, 0, 0);
    this.healthBarBg.visible = false;
    this.healthBar.visible = false;

    if (this.usingFbx && this.charInstance) {
      this._setAnimState("dead");
    } else {
      this.mesh.rotation.z = Math.PI / 2;
      this.mesh.position.y = -0.5;
    }
  }

  isDeadAndGone(): boolean {
    return this.state === "dead" && this.deathTimer > 6;
  }

  getHitBox(): THREE.Box3 {
    return new THREE.Box3(
      new THREE.Vector3(this.position.x - 0.45, this.position.y, this.position.z - 0.45),
      new THREE.Vector3(this.position.x + 0.45, this.position.y + ENEMY_HEIGHT, this.position.z + 0.45),
    );
  }

  getHeadHitBox(): THREE.Box3 {
    const headY = ENEMY_HEIGHT * 0.85;
    return new THREE.Box3(
      new THREE.Vector3(this.position.x - 0.30, this.position.y + headY - 0.25, this.position.z - 0.30),
      new THREE.Vector3(this.position.x + 0.30, this.position.y + headY + 0.25, this.position.z + 0.30),
    );
  }
}
