import * as THREE from "three";
import { CharacterLoader, CharacterInstance, CHARACTER_TARGET_HEIGHT } from "./CharacterLoader";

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
  charInstance: CharacterInstance | null;
  usingFbx: boolean;
  prevVelocity: THREE.Vector3;
  animState: "idle" | "walk" | "walkBack" | "run" | "runBack" | "strafe" | "strafeRight" | "dead";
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

const PLAYER_FEET_OFFSET = CHARACTER_TARGET_HEIGHT;

export class MultiplayerManager {
  private scene: THREE.Scene;
  private ws: WebSocket | null = null;
  private localId = "";
  private room = "";
  private name = "";
  private _mapHint = "warehouse";
  private connected = false;
  private reconnectTimer = 0;

  private localPos = new THREE.Vector3();
  private localYaw = 0;
  private localPitch = 0;
  private localHealth = 100;
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  remotePlayers = new Map<string, RemotePlayer>();
  private playerStats = new Map<string, { name: string; kills: number; deaths: number }>();

  onYouHit: ((amount: number, headshot: boolean, attackerId: string) => void) | null = null;
  onPlayerKilled: ((killerName: string, killedName: string, isLocalKiller: boolean) => void) | null = null;
  onChatMessage: ((name: string, text: string) => void) | null = null;
  onPlayerCountChanged: ((count: number) => void) | null = null;
  onMapReceived: ((mapId: string) => void) | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    CharacterLoader.get().preload();
  }

  connect(room: string, name: string, mapHint = "warehouse") {
    this.room = room.toUpperCase();
    this.name = name || "Operator";
    this._mapHint = mapHint;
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
      this._send({ type: "join", room: this.room, name: this.name, map: this._mapHint });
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
      // Notify caller of confirmed map so the engine can start loading it
      const confirmedMap = (msg as any).map || this._mapHint;
      this.onMapReceived?.(confirmedMap);
      // Immediately broadcast our position so others see us without waiting for the heartbeat
      this._send({
        type: "move",
        x: this.localPos.x, y: this.localPos.y, z: this.localPos.z,
        yaw: this.localYaw, pitch: this.localPitch, health: this.localHealth,
      });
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
          const feetY = msg.y - PLAYER_FEET_OFFSET;
          rp.mesh.position.set(msg.x, feetY + (rp.usingFbx ? CharacterLoader.get().yOffset : 0), msg.z);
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
        if (rp.charInstance) rp.charInstance.setState("die");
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
        if (rp.charInstance) rp.charInstance.setState("idle");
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

  private _makeNameSprite(name: string): THREE.Sprite {
    const canvas = this._makeNameCanvas(name);
    const tex = new THREE.CanvasTexture(canvas);
    const spriteMat = new THREE.SpriteMaterial({ map: tex, depthTest: false });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.position.set(0, CHARACTER_TARGET_HEIGHT + 0.55, 0);
    sprite.scale.set(1.4, 0.35, 1);
    return sprite;
  }

  private _makeHealthBars(): { hb: THREE.Mesh; hbBg: THREE.Mesh } {
    const barY = CHARACTER_TARGET_HEIGHT + 0.2;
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
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 1.6, 10), bodyMat);
    body.position.y = 0.8;
    group.add(body);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), new THREE.MeshBasicMaterial({ color: 0xff6633 }));
    head.position.y = 1.85;
    group.add(head);
    const bandMat = new THREE.MeshBasicMaterial({ color: 0xff9900 });
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.33, 0.33, 0.12, 10), bandMat);
    band.position.y = 1.2;
    group.add(band);

    const { hb, hbBg } = this._makeHealthBars();
    group.add(hbBg, hb);

    const sprite = this._makeNameSprite(info.name);
    group.add(sprite);

    group.scale.setScalar(1.0);
    const feetY = info.y - PLAYER_FEET_OFFSET;
    group.position.set(info.x, feetY, info.z);
    group.rotation.y = Math.PI - (info.yaw ?? 0);
    group.visible = (info.health ?? 100) > 0;
    return { group, hb, hbBg, sprite };
  }

  private _addRemotePlayer(info: PlayerInfo) {
    if (this.remotePlayers.has(info.id)) return;

    const loader = CharacterLoader.get();
    let group: THREE.Group;
    let hb: THREE.Mesh;
    let hbBg: THREE.Mesh;
    let sprite: THREE.Sprite;
    let charInstance: CharacterInstance | null = null;
    let usingFbx = false;

    const feetY = info.y - PLAYER_FEET_OFFSET;

    if (loader.ready && !loader.failed) {
      const inst = loader.create();
      if (inst) {
        group = new THREE.Group();
        const { hb: _hb, hbBg: _hbBg } = this._makeHealthBars();
        hb = _hb; hbBg = _hbBg;
        sprite = this._makeNameSprite(info.name);

        // FBX sits at local yOffset only — outer group carries the world position
        inst.group.position.set(0, loader.yOffset, 0);
        group.add(inst.group, hbBg, hb, sprite);
        group.position.set(info.x, feetY, info.z);
        group.rotation.y = Math.PI - (info.yaw ?? 0);
        group.visible = (info.health ?? 100) > 0;

        charInstance = inst;
        usingFbx = true;
        inst.setState("idle");
      } else {
        const fb = this._buildFallbackMesh(info);
        group = fb.group; hb = fb.hb; hbBg = fb.hbBg; sprite = fb.sprite;
      }
    } else {
      const fb = this._buildFallbackMesh(info);
      group = fb.group; hb = fb.hb; hbBg = fb.hbBg; sprite = fb.sprite;

      if (!loader.ready) {
        loader.preload(() => this._upgradeFallbackPlayer(info.id));
      }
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
      charInstance,
      usingFbx,
      prevVelocity: new THREE.Vector3(),
      animState: "idle",
    };

    this.scene.add(group);
    this.remotePlayers.set(info.id, rp);
    if (!this.playerStats.has(info.id)) {
      this.playerStats.set(info.id, { name: info.name, kills: 0, deaths: 0 });
    }
    this._updatePlayerUI(rp);
  }

  private _upgradeFallbackPlayer(id: string) {
    const rp = this.remotePlayers.get(id);
    if (!rp || rp.usingFbx) return;
    const loader = CharacterLoader.get();
    if (loader.failed) return;

    const inst = loader.create();
    if (!inst) return;

    const oldMesh = rp.mesh;
    this.scene.remove(oldMesh);

    const feetY = rp.position.y - PLAYER_FEET_OFFSET;
    // FBX at local yOffset, outer group carries world position
    inst.group.position.set(0, loader.yOffset, 0);

    const group = new THREE.Group();
    const { hb, hbBg } = this._makeHealthBars();
    const sprite = this._makeNameSprite(rp.name);
    group.add(inst.group, hbBg, hb, sprite);
    group.position.set(rp.position.x, feetY, rp.position.z);
    group.rotation.y = Math.PI - rp.yaw;
    group.visible = rp.health > 0;

    rp.mesh = group;
    rp.healthBar = hb;
    rp.healthBarBg = hbBg;
    rp.nameSprite = sprite;
    rp.charInstance = inst;
    rp.usingFbx = true;

    if (rp.animState === "dead") {
      inst.setState("die");
    } else {
      inst.setState("idle");
    }

    this._updatePlayerUI(rp);
    this.scene.add(group);
  }

  private _determineAnimState(rp: RemotePlayer, dt: number): RemotePlayer["animState"] {
    if (rp.animState === "dead") return "dead";

    const delta = rp.position.clone().sub(rp.prevPosition);
    delta.y = 0;
    const speed = delta.length() / Math.max(dt, 0.001);

    if (speed < 0.3) return "idle";

    const forward = new THREE.Vector3(
      -Math.sin(rp.yaw), 0, -Math.cos(rp.yaw),
    );
    const right = new THREE.Vector3(
      Math.cos(rp.yaw), 0, -Math.sin(rp.yaw),
    );
    const moveDir = delta.clone().normalize();
    const dotF = moveDir.dot(forward);
    const dotR = moveDir.dot(right);

    const isRunning = speed > 5.0;

    if (Math.abs(dotF) >= Math.abs(dotR)) {
      if (dotF >= 0) return isRunning ? "run" : "walk";
      else return isRunning ? "runBack" : "walkBack";
    } else {
      return dotR > 0 ? "strafeRight" : "strafe";
    }
  }

  private _applyAnimState(rp: RemotePlayer, newState: RemotePlayer["animState"]) {
    if (!rp.charInstance || rp.animState === newState) return;
    rp.animState = newState;

    switch (newState) {
      case "idle":       rp.charInstance.setState("idle");       break;
      case "walk":       rp.charInstance.setState("walk");       break;
      case "walkBack":   rp.charInstance.setState("walkBack");   break;
      case "run":        rp.charInstance.setState("run");        break;
      case "runBack":    rp.charInstance.setState("runBack");    break;
      case "strafe":     rp.charInstance.setState("strafe");     break;
      case "strafeRight": rp.charInstance.setState("strafeRight"); break;
      case "dead":       rp.charInstance.setState("die");        break;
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
    if (rp.charInstance) rp.charInstance.dispose();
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

    const loader = CharacterLoader.get();
    const now = performance.now();
    for (const rp of this.remotePlayers.values()) {
      if (rp.firstUpdate) continue;

      const age = (now - rp.lastUpdate) / 1000;
      const feetY = rp.position.y - PLAYER_FEET_OFFSET;

      // Move outer group (rp.mesh) to world position — FBX stays at local (0, yOffset, 0)
      const targetX = rp.position.x;
      const targetZ = rp.position.z;
      const meshPos = rp.mesh.position;
      const dist = Math.hypot(targetX - meshPos.x, targetZ - meshPos.z);
      if (dist > 10) {
        rp.mesh.position.set(targetX, feetY, targetZ);
      } else {
        rp.mesh.position.set(
          THREE.MathUtils.lerp(meshPos.x, targetX, Math.min(1, dt * 16)),
          THREE.MathUtils.lerp(meshPos.y, feetY,   Math.min(1, dt * 16)),
          THREE.MathUtils.lerp(meshPos.z, targetZ, Math.min(1, dt * 16)),
        );
      }
      rp.mesh.rotation.y = Math.PI - rp.yaw;

      // Make health bars always face the local player (PlaneGeometry doesn't auto-billboard)
      const camX = this.localPos.x;
      const camZ = this.localPos.z;
      const hbgWorld = rp.healthBarBg.getWorldPosition(new THREE.Vector3());
      const hbWorld  = rp.healthBar.getWorldPosition(new THREE.Vector3());
      rp.healthBarBg.lookAt(camX, hbgWorld.y, camZ);
      rp.healthBar.lookAt(camX, hbWorld.y, camZ);

      if (rp.usingFbx && rp.charInstance) {
        const newAnimState = this._determineAnimState(rp, dt);
        this._applyAnimState(rp, newAnimState);
        rp.charInstance.update(dt);
      }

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

      const bodyCenter = new THREE.Vector3(
        rp.position.x,
        rp.position.y - PLAYER_FEET_OFFSET * 0.5,
        rp.position.z,
      );
      const headCenter = new THREE.Vector3(
        rp.position.x,
        rp.position.y - PLAYER_FEET_OFFSET * 0.1,
        rp.position.z,
      );
      const toBody = bodyCenter.clone().sub(origin);
      const along = toBody.dot(dir.normalize());
      if (along < 0 || along > maxDist) continue;

      const headDist = ray.distanceToPoint(headCenter);
      const bodyDist = ray.distanceToPoint(bodyCenter);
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
    for (const [id, stat] of this.playerStats) {
      entries.push({ id, name: stat.name, kills: stat.kills, deaths: stat.deaths, isLocal: id === this.localId });
    }
    return entries.sort((a, b) => b.kills - a.kills);
  }

  isConnected(): boolean { return this.connected; }
  getLocalId(): string { return this.localId; }
}
