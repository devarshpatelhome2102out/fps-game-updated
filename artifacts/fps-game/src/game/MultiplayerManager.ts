import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { clone as skeletonClone } from "three/examples/jsm/utils/SkeletonUtils.js";

export interface RemotePlayer {
  id: string;
  name: string;
  health: number;
  position: THREE.Vector3;
  prevPosition: THREE.Vector3;
  yaw: number;
  pitch: number;
  mesh: THREE.Group;
  nameSprite: THREE.Sprite;
  healthBar: THREE.Mesh;
  healthBarBg: THREE.Mesh;
  lastUpdate: number;
  firstUpdate: boolean;
  animTime: number;
  animState: "idle" | "walk" | "dead";
  bones: Bones;
  usingFbx: boolean;
}

interface Bones {
  hips?: THREE.Bone;
  spine?: THREE.Bone;
  head?: THREE.Bone;
  leftUpLeg?: THREE.Bone;
  rightUpLeg?: THREE.Bone;
  leftLeg?: THREE.Bone;
  rightLeg?: THREE.Bone;
  leftArm?: THREE.Bone;
  rightArm?: THREE.Bone;
  leftForeArm?: THREE.Bone;
  rightForeArm?: THREE.Bone;
}

type MPMessage =
  | { type: "joined"; id: string; players: PlayerInfo[] }
  | { type: "player_join"; id: string; name: string; x: number; y: number; z: number; yaw: number; health: number }
  | { type: "player_move"; id: string; x: number; y: number; z: number; yaw: number; pitch: number; health: number }
  | { type: "player_leave"; id: string }
  | { type: "player_dead"; id: string; killerId: string }
  | { type: "player_respawn"; id: string; x: number; y: number; z: number }
  | { type: "you_hit"; amount: number; headshot: boolean; attackerId: string }
  | { type: "chat_msg"; id: string; name: string; text: string }
  | { type: "player_shoot"; id: string; x: number; y: number; z: number; dirX: number; dirY: number; dirZ: number };

interface PlayerInfo {
  id: string; name: string;
  x: number; y: number; z: number;
  yaw: number; pitch?: number; health: number;
}

export class MultiplayerManager {
  private scene: THREE.Scene;
  private ws: WebSocket | null = null;
  private localId = "";
  private room = "";
  private name = "";
  private connected = false;
  private reconnectTimer = 0;

  private localPos = new THREE.Vector3();
  private localYaw = 0;
  private localPitch = 0;
  private localHealth = 100;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  private fbxTemplate: THREE.Group | null = null;
  private fbxScale = 1;
  private fbxYOffset = 0;   // feet-to-origin compensation, set after FBX loads
  private fbxReady = false;

  remotePlayers = new Map<string, RemotePlayer>();
  private playerStats = new Map<string, { name: string; kills: number; deaths: number }>();

  onYouHit: ((amount: number, headshot: boolean, attackerId: string) => void) | null = null;
  onPlayerKilled: ((killerName: string, killedName: string, isLocalKiller: boolean) => void) | null = null;
  onChatMessage: ((name: string, text: string) => void) | null = null;
  onPlayerCountChanged: ((count: number) => void) | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this._loadFbx();
  }

  private _loadFbx() {
    const loader = new FBXLoader();
    loader.load(
      "/player.fbx",
      (fbx) => {
        fbx.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
        });
        fbx.updateWorldMatrix(true, true);
        const box = new THREE.Box3().setFromObject(fbx);
        const height = box.max.y - box.min.y;
        this.fbxScale = height > 0 ? 1.6 / height : 0.01;
        fbx.scale.setScalar(this.fbxScale);
        fbx.updateWorldMatrix(true, true);
        const box2 = new THREE.Box3().setFromObject(fbx);
        this.fbxYOffset = -box2.min.y;  // lifts feet to y=0 on the template
        fbx.position.y = this.fbxYOffset;
        this.fbxTemplate = fbx;
        this.fbxReady = true;
        // Upgrade any existing players from capsule → FBX character
        this._upgradeFallbackPlayers();
      },
      undefined,
      () => { this.fbxReady = true; /* stay with capsule fallbacks */ }
    );
  }

  private _upgradeFallbackPlayers() {
    if (!this.fbxTemplate) return;
    for (const rp of this.remotePlayers.values()) {
      if (rp.usingFbx) continue;
      const pos = rp.mesh.position.clone();
      const rotY = rp.mesh.rotation.y;
      const visible = rp.mesh.visible;
      this.scene.remove(rp.mesh);

      const group = skeletonClone(this.fbxTemplate) as THREE.Group;
      // pos is the capsule's feet position; FBX origin is at hips, so lift by fbxYOffset
      group.position.set(pos.x, pos.y + this.fbxYOffset, pos.z);
      group.rotation.y = rotY;
      group.visible = visible;
      group.updateWorldMatrix(true, true);
      const box = new THREE.Box3().setFromObject(group);
      const { hb, hbBg } = this._makeHealthBars(box);
      const sprite = this._makeNameSprite(rp.name, box);
      group.add(hbBg);
      group.add(hb);
      group.add(sprite);

      rp.mesh = group;
      rp.healthBar = hb;
      rp.healthBarBg = hbBg;
      rp.nameSprite = sprite;
      rp.bones = this._findBones(group);
      rp.usingFbx = true;
      this._updatePlayerUI(rp);
      this.scene.add(group);
    }
  }

  connect(room: string, name: string) {
    this.room = room.toUpperCase();
    this.name = name || "Operator";
    this.disconnect();
    this._openSocket();
  }

  private _startHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = setInterval(() => {
      if (this.connected && this.localId) {
        this._send({
          type: "move",
          x: this.localPos.x, y: this.localPos.y, z: this.localPos.z,
          yaw: this.localYaw, pitch: this.localPitch, health: this.localHealth,
        });
      }
    }, 80);
  }

  private _openSocket() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/api/ws`;
    try {
      this.ws = new WebSocket(url);
    } catch {
      return;
    }

    this.ws.onopen = () => {
      this.connected = true;
      this._send({ type: "join", room: this.room, name: this.name });
      this._startHeartbeat();
    };

    this.ws.onmessage = (ev) => {
      try {
        const msg: MPMessage = JSON.parse(ev.data);
        this._handleMessage(msg);
      } catch { /* ignore */ }
    };

    this.ws.onclose = () => { this.connected = false; };
    this.ws.onerror = () => { this.connected = false; };
  }

  private _handleMessage(msg: MPMessage) {
    if (msg.type === "joined") {
      this.localId = msg.id;
      this.playerStats.set(this.localId, { name: this.name, kills: 0, deaths: 0 });
      for (const p of msg.players) this._addRemotePlayer(p);
      this.onPlayerCountChanged?.(this.remotePlayers.size + 1);
    }

    else if (msg.type === "player_join") {
      this._addRemotePlayer(msg);
      this.onPlayerCountChanged?.(this.remotePlayers.size + 1);
    }

    else if (msg.type === "player_move") {
      const rp = this.remotePlayers.get(msg.id);
      if (rp) {
        rp.prevPosition.copy(rp.position);
        rp.position.set(msg.x, msg.y, msg.z);
        rp.yaw = msg.yaw;
        rp.pitch = msg.pitch;
        rp.health = msg.health;
        rp.lastUpdate = performance.now();
        if (rp.firstUpdate) {
          rp.mesh.position.set(msg.x, msg.y - 2.0, msg.z);
          rp.mesh.visible = rp.health > 0;
          rp.firstUpdate = false;
        }
        this._updatePlayerUI(rp);
      }
    }

    else if (msg.type === "player_leave") {
      this._removeRemotePlayer(msg.id);
      this.onPlayerCountChanged?.(this.remotePlayers.size + 1);
    }

    else if (msg.type === "player_dead") {
      const rp = this.remotePlayers.get(msg.id);
      if (rp) {
        rp.health = 0;
        rp.animState = "dead";
        this._updatePlayerUI(rp);
        const isLocalKiller = msg.killerId === this.localId;
        const killerRp = this.remotePlayers.get(msg.killerId);
        const killerName = isLocalKiller ? this.name : (killerRp?.name ?? "Unknown");
        const ks = isLocalKiller ? this.playerStats.get(this.localId) : this.playerStats.get(msg.killerId);
        if (ks) ks.kills++;
        const ds = this.playerStats.get(msg.id);
        if (ds) ds.deaths++;
        this.onPlayerKilled?.(killerName, rp.name, isLocalKiller);
      }
    }

    else if (msg.type === "player_respawn") {
      const rp = this.remotePlayers.get(msg.id);
      if (rp) {
        rp.health = 100;
        rp.animState = "idle";
        rp.position.set(msg.x, msg.y, msg.z);
        rp.mesh.visible = true;
        this._resetBones(rp);
        this._updatePlayerUI(rp);
      }
    }

    else if (msg.type === "you_hit") {
      this.onYouHit?.(msg.amount, msg.headshot, msg.attackerId);
    }

    else if (msg.type === "chat_msg") {
      this.onChatMessage?.(msg.name, msg.text);
    }
  }

  private _findBones(group: THREE.Group): Bones {
    const result: Bones = {};
    const nameMap: Record<string, keyof Bones> = {
      hips: "hips", hip: "hips",
      spine: "spine",
      head: "head",
      leftupleg: "leftUpLeg", "left upper leg": "leftUpLeg", leftthigh: "leftUpLeg",
      rightupleg: "rightUpLeg", "right upper leg": "rightUpLeg", rightthigh: "rightUpLeg",
      leftleg: "leftLeg", leftshin: "leftLeg", leftknee: "leftLeg",
      rightleg: "rightLeg", rightshin: "rightLeg", rightknee: "rightLeg",
      leftarm: "leftArm", leftshoulder: "leftArm", "left arm": "leftArm",
      rightarm: "rightArm", rightshoulder: "rightArm", "right arm": "rightArm",
      leftforearm: "leftForeArm", "left forearm": "leftForeArm", leftelbow: "leftForeArm",
      rightforearm: "rightForeArm", "right forearm": "rightForeArm", rightelbow: "rightForeArm",
    };

    group.traverse((obj) => {
      if (!(obj instanceof THREE.Bone)) return;
      const key = obj.name.toLowerCase().replace(/mixamorig[:\s]*/gi, "").replace(/[\s_-]/g, "");
      const mapped = nameMap[key];
      if (mapped && !result[mapped]) {
        (result as Record<string, THREE.Bone>)[mapped] = obj;
      }
    });
    return result;
  }

  private _resetBones(rp: RemotePlayer) {
    const b = rp.bones;
    const zero = new THREE.Euler(0, 0, 0);
    const setRot = (bone: THREE.Bone | undefined) => { if (bone) bone.rotation.copy(zero); };
    setRot(b.hips); setRot(b.spine); setRot(b.head);
    setRot(b.leftUpLeg); setRot(b.rightUpLeg);
    setRot(b.leftLeg); setRot(b.rightLeg);
    setRot(b.leftArm); setRot(b.rightArm);
    setRot(b.leftForeArm); setRot(b.rightForeArm);
  }

  private _makeNameCanvas(name: string): HTMLCanvasElement {
    const c = document.createElement("canvas");
    c.width = 256; c.height = 64;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, 256, 64);
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.roundRect(4, 8, 248, 46, 8);
    ctx.fill();
    ctx.font = "bold 28px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#00ff55";
    ctx.fillText(name.slice(0, 12).toUpperCase(), 128, 32);
    return c;
  }

  private _makeNameSprite(name: string, box: THREE.Box3): THREE.Sprite {
    const canvas = this._makeNameCanvas(name);
    const tex = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({ map: tex, depthTest: false });
    const sprite = new THREE.Sprite(spriteMat);
    const top = box.max.y + 0.35;
    sprite.position.set(0, top, 0);
    sprite.scale.set(1.4, 0.35, 1);
    return sprite;
  }

  private _makeHealthBars(box: THREE.Box3): { hb: THREE.Mesh; hbBg: THREE.Mesh } {
    const barY = box.max.y + 0.1;
    const hbBgMat = new THREE.MeshBasicMaterial({ color: 0x440000 });
    const hbBg = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.1), hbBgMat);
    hbBg.position.set(0, barY, 0);

    const hbMat = new THREE.MeshBasicMaterial({ color: 0x00ff55 });
    const hb = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.1), hbMat);
    hb.position.set(0, barY, 0.001);
    return { hb, hbBg };
  }

  private _buildFallbackMesh(info: PlayerInfo): { group: THREE.Group; hb: THREE.Mesh; hbBg: THREE.Mesh; sprite: THREE.Sprite } {
    const group = new THREE.Group();
    const bodyMat = new THREE.MeshBasicMaterial({ color: 0xff3300 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 1.2, 10), bodyMat);
    body.position.y = 0.6;
    group.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), new THREE.MeshBasicMaterial({ color: 0xff6633 }));
    head.position.y = 1.55;
    group.add(head);
    const bandMat = new THREE.MeshBasicMaterial({ color: 0xff9900 });
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.12, 10), bandMat);
    band.position.y = 1.0;
    group.add(band);

    const hbBgMat = new THREE.MeshBasicMaterial({ color: 0x440000 });
    const hbBg = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.1), hbBgMat);
    hbBg.position.set(0, 2.2, 0);
    group.add(hbBg);
    const hbMat = new THREE.MeshBasicMaterial({ color: 0x00ff55 });
    const hb = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.1), hbMat);
    hb.position.set(0, 2.2, 0.001);
    group.add(hb);

    const canvas = this._makeNameCanvas(info.name);
    const tex = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({ map: tex, depthTest: false });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.set(0, 2.6, 0);
    sprite.scale.set(1.4, 0.35, 1);
    group.add(sprite);

    group.scale.setScalar(1.15);
    group.position.set(info.x, info.y - 2.0, info.z);
    group.rotation.y = -(info.yaw ?? 0);
    group.visible = (info.health ?? 100) > 0;
    return { group, hb, hbBg, sprite };
  }

  private _addRemotePlayer(info: PlayerInfo) {
    if (this.remotePlayers.has(info.id)) return;

    let group: THREE.Group;
    let hb: THREE.Mesh;
    let hbBg: THREE.Mesh;
    let sprite: THREE.Sprite;
    let bones: Bones = {};
    let usingFbx = false;

    if (this.fbxTemplate) {
      group = skeletonClone(this.fbxTemplate) as THREE.Group;
      // Feet should land at (info.y - 2.0); FBX origin is at hips so add fbxYOffset
      group.position.set(info.x, (info.y - 2.0) + this.fbxYOffset, info.z);
      group.rotation.y = -(info.yaw ?? 0);
      group.visible = (info.health ?? 100) > 0;

      const box = new THREE.Box3().setFromObject(group);
      const { hb: _hb, hbBg: _hbBg } = this._makeHealthBars(box);
      hb = _hb; hbBg = _hbBg;
      group.add(hbBg);
      group.add(hb);
      sprite = this._makeNameSprite(info.name, box);
      group.add(sprite);
      bones = this._findBones(group);
      usingFbx = true;
    } else {
      const fb = this._buildFallbackMesh(info);
      group = fb.group; hb = fb.hb; hbBg = fb.hbBg; sprite = fb.sprite;
    }

    const rp: RemotePlayer = {
      id: info.id,
      name: info.name,
      health: info.health ?? 100,
      position: new THREE.Vector3(info.x, info.y, info.z),
      prevPosition: new THREE.Vector3(info.x, info.y, info.z),
      yaw: info.yaw ?? 0,
      pitch: info.pitch ?? 0,
      mesh: group,
      nameSprite: sprite,
      healthBar: hb,
      healthBarBg: hbBg,
      lastUpdate: performance.now(),
      firstUpdate: false,
      animTime: 0,
      animState: "idle",
      bones,
      usingFbx,
    };

    this.scene.add(group);
    this.remotePlayers.set(info.id, rp);
    if (!this.playerStats.has(info.id)) {
      this.playerStats.set(info.id, { name: info.name, kills: 0, deaths: 0 });
    }
    this._updatePlayerUI(rp);
  }

  private _animatePlayer(rp: RemotePlayer, dt: number) {
    if (!rp.usingFbx) return;
    const b = rp.bones;

    if (rp.animState === "dead") {
      rp.animTime = Math.min(rp.animTime + dt * 2.5, Math.PI / 2);
      if (b.spine) b.spine.rotation.x = rp.animTime;
      if (b.hips)  b.hips.rotation.x  = rp.animTime * 0.5;
      rp.mesh.visible = false;
      return;
    }

    const moved = rp.position.distanceTo(rp.prevPosition);
    const isWalking = moved > 0.02;
    rp.animState = isWalking ? "walk" : "idle";

    rp.animTime += dt * (isWalking ? 5.5 : 1.0);
    const t = rp.animTime;

    // Arms always lowered from T-pose via Z rotation (Mixamo bone orientation)
    const armDownL =  1.35;
    const armDownR = -1.35;

    if (isWalking) {
      const swing = Math.sin(t) * 0.45;
      const knee  = Math.max(0, Math.sin(t + 0.4)) * 0.6;
      if (b.leftUpLeg)  b.leftUpLeg.rotation.x  =  swing;
      if (b.rightUpLeg) b.rightUpLeg.rotation.x = -swing;
      if (b.leftLeg)    b.leftLeg.rotation.x    =  knee;
      if (b.rightLeg)   b.rightLeg.rotation.x   =  Math.max(0, Math.sin(t + 0.4 + Math.PI)) * 0.6;
      if (b.leftArm)  { b.leftArm.rotation.z  =  armDownL; b.leftArm.rotation.x  = -swing * 0.5; }
      if (b.rightArm) { b.rightArm.rotation.z =  armDownR; b.rightArm.rotation.x =  swing * 0.5; }
      if (b.leftForeArm)  b.leftForeArm.rotation.y  =  0.15 + swing * 0.15;
      if (b.rightForeArm) b.rightForeArm.rotation.y = -0.15 - swing * 0.15;
      if (b.spine) b.spine.rotation.y = -Math.sin(t) * 0.06;
      if (b.hips)  b.hips.rotation.y  =  Math.sin(t) * 0.08;
    } else {
      const breath = Math.sin(t) * 0.018;
      if (b.spine) b.spine.rotation.x = breath;
      if (b.head)  b.head.rotation.y  = Math.sin(t * 0.6) * 0.04;
      if (b.leftArm)  { b.leftArm.rotation.z  =  armDownL; b.leftArm.rotation.x  = 0.05; }
      if (b.rightArm) { b.rightArm.rotation.z =  armDownR; b.rightArm.rotation.x = 0.05; }
      if (b.leftForeArm)  b.leftForeArm.rotation.y  =  0.1;
      if (b.rightForeArm) b.rightForeArm.rotation.y = -0.1;
      if (b.leftUpLeg)  b.leftUpLeg.rotation.x  = 0;
      if (b.rightUpLeg) b.rightUpLeg.rotation.x = 0;
      if (b.leftLeg)  b.leftLeg.rotation.x  = 0;
      if (b.rightLeg) b.rightLeg.rotation.x = 0;
    }
  }

  private _updatePlayerUI(rp: RemotePlayer) {
    const pct = Math.max(0, rp.health / 100);
    rp.healthBar.scale.x = pct;
    rp.healthBar.position.x = (pct - 1) * 0.4;
    (rp.healthBar.material as THREE.MeshBasicMaterial).color.setHex(
      pct > 0.5 ? 0x00ff55 : pct > 0.25 ? 0xffcc00 : 0xff3300
    );
  }

  private _removeRemotePlayer(id: string) {
    const rp = this.remotePlayers.get(id);
    if (!rp) return;
    this.scene.remove(rp.mesh);
    rp.mesh.traverse(obj => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
        else (obj.material as THREE.Material).dispose();
      }
    });
    (rp.nameSprite.material as THREE.SpriteMaterial).map?.dispose();
    rp.nameSprite.material.dispose();
    this.remotePlayers.delete(id);
  }

  update(dt: number, localPos: THREE.Vector3, localYaw: number, localPitch: number, localHealth: number) {
    this.localPos.copy(localPos);
    this.localYaw = localYaw;
    this.localPitch = localPitch;
    this.localHealth = localHealth;

    if (!this.connected) {
      this.reconnectTimer -= dt;
      if (this.reconnectTimer <= 0) {
        this.reconnectTimer = 5;
        if (this.room) this._openSocket();
      }
      return;
    }

    const now = performance.now();
    for (const rp of this.remotePlayers.values()) {
      if (rp.firstUpdate) continue;
      const age = (now - rp.lastUpdate) / 1000;
      // Feet sit at (position.y - 2.0); FBX origin is above feet by fbxYOffset
      const yFeet = rp.position.y - 2.0;
      const target = new THREE.Vector3(
        rp.position.x,
        yFeet + (rp.usingFbx ? this.fbxYOffset : 0),
        rp.position.z,
      );
      const dist = rp.mesh.position.distanceTo(target);
      if (dist > 10) {
        rp.mesh.position.copy(target);
      } else {
        rp.mesh.position.lerp(target, Math.min(1, dt * 16));
      }
      rp.mesh.rotation.y = -rp.yaw;

      this._animatePlayer(rp, dt);

      if (age > 20 || rp.health <= 0) {
        if (rp.animState !== "dead") rp.mesh.visible = false;
      } else {
        rp.mesh.visible = true;
      }
    }
  }

  sendShoot(pos: THREE.Vector3, dir: THREE.Vector3) {
    this._send({ type: "shoot", x: pos.x, y: pos.y, z: pos.z, dirX: dir.x, dirY: dir.y, dirZ: dir.z });
  }

  sendHit(targetId: string, amount: number, headshot: boolean) {
    this._send({ type: "hit", targetId, amount, headshot });
  }

  sendDead(killerId: string) {
    this._send({ type: "dead", killerId });
  }

  sendRespawn(pos: THREE.Vector3) {
    this._send({ type: "respawn", x: pos.x, y: pos.y, z: pos.z });
  }

  sendChat(text: string) {
    this._send({ type: "chat", text });
  }

  checkBulletHit(origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): { id: string; headshot: boolean } | null {
    const ray = new THREE.Ray(origin, dir.normalize());
    let best: { id: string; headshot: boolean; dist: number } | null = null;

    for (const rp of this.remotePlayers.values()) {
      if (rp.health <= 0 || rp.firstUpdate || !rp.mesh.visible) continue;
      const bodyCentre = rp.position.clone().add(new THREE.Vector3(0, -0.9, 0));
      const headCentre = rp.position.clone().add(new THREE.Vector3(0, -0.45, 0));
      const toBody = bodyCentre.clone().sub(origin);
      const along = toBody.dot(dir.normalize());
      if (along < 0 || along > maxDist) continue;
      const headDist = ray.distanceToPoint(headCentre);
      const bodyDist = ray.distanceToPoint(bodyCentre);
      if (headDist < 0.35) {
        if (!best || along < best.dist) best = { id: rp.id, headshot: true, dist: along };
      } else if (bodyDist < 0.45) {
        if (!best || along < best.dist) best = { id: rp.id, headshot: false, dist: along };
      }
    }

    return best ? { id: best.id, headshot: best.headshot } : null;
  }

  private _send(msg: object) {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  disconnect() {
    if (this.heartbeat) { clearInterval(this.heartbeat); this.heartbeat = null; }
    for (const id of [...this.remotePlayers.keys()]) this._removeRemotePlayer(id);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.connected = false;
    this.localId = "";
  }

  getPlayerCount(): number { return this.remotePlayers.size + (this.localId ? 1 : 0); }

  recordLocalDeath() {
    const s = this.playerStats.get(this.localId);
    if (s) s.deaths++;
  }

  recordLocalKill() {
    const s = this.playerStats.get(this.localId);
    if (s) s.kills++;
  }

  getLeaderboardData(): { id: string; name: string; kills: number; deaths: number; isLocal: boolean }[] {
    const entries: { id: string; name: string; kills: number; deaths: number; isLocal: boolean }[] = [];
    for (const [id, stats] of this.playerStats) {
      entries.push({ id, name: stats.name, kills: stats.kills, deaths: stats.deaths, isLocal: id === this.localId });
    }
    return entries.sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
  }

  isConnected(): boolean { return this.connected; }
  getLocalId(): string { return this.localId; }
}
