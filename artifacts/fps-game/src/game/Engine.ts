import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { InputManager } from "./InputManager";
import { Player } from "./Player";
import { Map as GameMap } from "./Map";
import { EnemyManager } from "./EnemyManager";
import { BulletTracer } from "./BulletTracer";
import { HUD } from "./HUD";
import { AudioManager } from "./AudioManager";
import { PickupManager } from "./PickupManager";
import { WeaponDropManager } from "./WeaponDropManager";
import { MultiplayerManager } from "./MultiplayerManager";
import type { PrimaryWeaponType, WeaponType } from "./Player";
import { CharacterLoader } from "./CharacterLoader";

export class Engine {
  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private clock: THREE.Clock;
  private input: InputManager;
  player: Player;
  private gameMap: GameMap;
  private enemyManager: EnemyManager;
  private bulletTracer: BulletTracer;
  private hud: HUD;
  private audio: AudioManager;
  private pickups: PickupManager;
  private weaponDrops: WeaponDropManager;
  private mp: MultiplayerManager;
  private running = false;
  private animFrameId = 0;
  private canvas: HTMLCanvasElement;

  private _fps = 0;
  private _fpsFrames = 0;
  private _fpsAccum = 0;
  getFPS(): number { return this._fps; }

  private interactPressed = false;
  private nearbyDrop = false;
  private multiplayerMode = false;

  onKill:            ((totalKills: number, headshot: boolean) => void) | null = null;
  onPickup:          ((type: "health" | "ammo") => void) | null = null;
  onPauseRequested:  (() => void) | null = null;
  onHitConfirm:      ((amount: number, headshot: boolean, killed: boolean) => void) | null = null;
  onLocalPlayerDied: (() => void) | null = null;
  onHitDirection:    ((angle: number) => void) | null = null;
  onMultiKill:       ((count: number) => void) | null = null;
  onAssist:          ((major: boolean) => void) | null = null;
  onChatToggle:      (() => void) | null = null;
  onWeaponPickup:    ((type: WeaponType) => void) | null = null;
  onNearbyDrop:      ((has: boolean) => void) | null = null;
  onChatMessage:     ((name: string, text: string) => void) | null = null;
  onPlayerCountChanged: ((count: number) => void) | null = null;
  onBoundaryDeath:   (() => void) | null = null;
  onKillFeed:        ((killerName: string, victimName: string, isLocalKiller: boolean) => void) | null = null;
  onLoadProgress:    ((mapPct: number, charPct: number) => void) | null = null;
  onFullyLoaded:     (() => void) | null = null;

  private _mapId: "warehouse" | "supermarket" = "warehouse";
  private _mapLoaded  = false;
  private _charLoaded = false;
  private _mapPct     = 0;
  private _charPct    = 0;
  getMapId(): "warehouse" | "supermarket" { return this._mapId; }

  private prevKills = 0;
  private multiKillQueue: number[] = [];
  private readonly MULTI_KILL_WINDOW = 2.5;
  private deadReported = false;
  private boundaryDeathReported = false;

  constructor(canvas: HTMLCanvasElement, hud: HUD, audio: AudioManager) {
    this.canvas = canvas;
    this.hud    = hud;
    this.audio  = audio;

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(canvas.clientWidth, canvas.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.2;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x6a9fc8);
    this.scene.fog = new THREE.FogExp2(0x9abcd0, 0.0008);

    this.camera = new THREE.PerspectiveCamera(75, canvas.clientWidth / canvas.clientHeight, 0.1, 600);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new UnrealBloomPass(
      new THREE.Vector2(canvas.clientWidth, canvas.clientHeight), 0.22, 0.40, 0.60,
    ));
    this.composer.addPass(new OutputPass());

    this.clock        = new THREE.Clock();
    this.input        = new InputManager(canvas);
    this.gameMap      = new GameMap(this.scene);
    this.player       = new Player(this.camera, this.input, this.gameMap);
    this.bulletTracer = new BulletTracer(this.scene);
    this.enemyManager = new EnemyManager(this.scene, this.player, this.gameMap);
    this.enemyManager.setTracer(this.bulletTracer);
    this.pickups      = new PickupManager(this.scene);
    this.weaponDrops  = new WeaponDropManager(this.scene);
    this.mp           = new MultiplayerManager(this.scene);
    this.hud.setPlayer(this.player);
    this.hud.setEnemyManager(this.enemyManager);

    this.player.onShoot       = () => {
      this.audio.playGunshot(this.player.weaponType);
      if (this.multiplayerMode) {
        const dir = new THREE.Vector3();
        this.camera.getWorldDirection(dir);
        this.mp.sendShoot(this.player.position.clone(), dir);

        // Check if bullet hits a remote player
        const hit = this.mp.checkBulletHit(this.camera.position.clone(), dir, 200);
        if (hit) {
          const dmg = this.player.getWeaponDamage();
          const amount = hit.headshot ? dmg.headshot : dmg.body;
          this.mp.sendHit(hit.id, amount, hit.headshot);
          const killed = false; // server/target determines death
          this.onHitConfirm?.(amount, hit.headshot, killed);
        }
      }
    };
    this.player.onReloadStart = () => this.audio.playReload();
    this.player.onFootstep    = (moving, sprinting, dt) => this.audio.updateFootsteps(dt, moving, sprinting);

    this.player.onInteract = () => {
      if (!this.interactPressed) {
        this.interactPressed = true;
        const drop = this.weaponDrops.checkPickup(this.player.position);
        if (drop) {
          this.player.addPickedUpWeapon(drop.weaponType);
          this.player.switchWeapon(drop.weaponType);
          this.weaponDrops.remove(drop);
          this.onWeaponPickup?.(drop.weaponType);
        }
      }
    };

    this.pickups.setOnPickup((type) => {
      this.audio.playPickup(type === "ammo");
      this.onPickup?.(type);
    });

    this.input.onEscapePressed = () => { this.onPauseRequested?.(); };
    this.input.onChatToggle    = () => { this.onChatToggle?.(); };

    this.enemyManager.onKillDetails = (headshot: boolean) => {
      this.audio.playHit();
      const kills = this.player.kills;
      const now = performance.now() / 1000;
      this.multiKillQueue.push(now);
      const cutoff = now - this.MULTI_KILL_WINDOW;
      this.multiKillQueue = this.multiKillQueue.filter(t => t > cutoff);
      const mkCount = this.multiKillQueue.length;
      if (mkCount >= 2) this.onMultiKill?.(mkCount);
      this.onKill?.(kills, headshot);
    };

    this.enemyManager.onEnemyKilled = (pos, weaponType) => {
      this.weaponDrops.drop(pos, weaponType);
    };

    this.enemyManager.onPlayerHit = (enemyPos: THREE.Vector3) => {
      const dx = enemyPos.x - this.player.position.x;
      const dz = enemyPos.z - this.player.position.z;
      const worldAngle = Math.atan2(dx, -dz);
      const relAngle = worldAngle - this.player.yaw;
      this.onHitDirection?.(relAngle);
    };

    this.enemyManager.onAssist = (major: boolean) => { this.onAssist?.(major); };

    // Multiplayer callbacks
    this.mp.onYouHit = (amount, headshot, _attackerId) => {
      this.player.takeDamage(amount);
      this.onHitDirection?.(Math.random() * Math.PI * 2);
      if (this.player.isDead() && !this.deadReported) {
        this.deadReported = true;
        this.mp.sendDead(_attackerId);
        this.mp.recordLocalDeath();
        this.player.deaths++;          // keep HUD K/D in sync
        this.onLocalPlayerDied?.();
      }
    };

    this.mp.onChatMessage = (name, text) => { this.onChatMessage?.(name, text); };
    this.mp.onPlayerCountChanged = (count) => { this.onPlayerCountChanged?.(count); };
    this.mp.onPlayerKilled = (killerName, victimName, isLocalKiller) => {
      if (isLocalKiller) {
        this.mp.recordLocalKill();
        this.player.kills++;           // keep HUD K/D in sync
        this.onKill?.(this.player.kills, false);
      }
      this.onKillFeed?.(killerName, victimName, isLocalKiller);
    };

    this.gameMap.onProgress = (pct) => {
      this._mapPct = pct;
      this.onLoadProgress?.(this._mapPct, this._charPct);
    };
    this.gameMap.onLoaded = () => {
      this._mapLoaded = true;
      this._mapPct = 1;
      this.onLoadProgress?.(1, this._charPct);
      this._checkFullyLoaded();
    };

    CharacterLoader.get().preload(
      () => {
        this._charLoaded = true;
        this._charPct = 1;
        this.onLoadProgress?.(this._mapPct, 1);
        this._checkFullyLoaded();
      },
      (pct) => {
        this._charPct = pct;
        this.onLoadProgress?.(this._mapPct, this._charPct);
      },
    );

    this.setupLighting();
    this.buildSkyDome();
    this.player.init();

    window.addEventListener("resize", this.onResize);
  }

  startMap(mapId: "warehouse" | "supermarket") {
    this._mapId = mapId;
    const base = (import.meta as any).env?.BASE_URL ?? "/";
    const url = mapId === "supermarket"
      ? `/api/maps/supermarket.glb`
      : `${base}map.glb`;
    this.gameMap.build(url);
  }

  setChatActive(active: boolean) { this.input.chatActive = active; }

  sendChat(text: string) { this.mp.sendChat(text); }

  connectMultiplayer(room: string, playerName: string, mapHint: "warehouse" | "supermarket" = "warehouse") {
    this.multiplayerMode = true;
    this.deadReported = false;
    this.boundaryDeathReported = false;
    this.mp.onMapReceived = (mapId) => {
      this.startMap(mapId as "warehouse" | "supermarket");
    };
    this.mp.connect(room, playerName, mapHint);
  }

  getMultiplayerManager(): MultiplayerManager { return this.mp; }

  getMpLeaderboard() {
    return this.multiplayerMode ? this.mp.getLeaderboardData() : null;
  }

  private setupLighting() {
    // Daylight sky hemisphere: sky blue above, neutral green-grey ground below
    const hemi = new THREE.HemisphereLight(0xd6eaff, 0x8aab78, 1.0);
    this.scene.add(hemi);

    // Primary sun: overhead midday white light
    const sun = new THREE.DirectionalLight(0xffffff, 2.8);
    sun.position.set(-60, 100, -40);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    sun.shadow.camera.near   = 1;
    sun.shadow.camera.far    = 420;
    sun.shadow.camera.left   = -140;
    sun.shadow.camera.right  =  140;
    sun.shadow.camera.top    =  140;
    sun.shadow.camera.bottom = -140;
    sun.shadow.bias          = -0.0003;
    sun.shadow.normalBias    = 0.02;
    this.scene.add(sun);

    // Cool sky fill from opposite side
    const fill = new THREE.DirectionalLight(0xc8ddff, 0.55);
    fill.position.set(70, 40, 30);
    this.scene.add(fill);

    // Soft rim light
    const rim = new THREE.DirectionalLight(0xffffff, 0.25);
    rim.position.set(15, 18, 90);
    this.scene.add(rim);

    // Neutral ambient so shadowed areas aren't too dark
    const ambient = new THREE.AmbientLight(0x505860, 0.5);
    this.scene.add(ambient);
  }

  private buildSkyDome() {
    const c = document.createElement("canvas");
    c.width = 512; c.height = 512;
    const ctx  = c.getContext("2d")!;

    // Daytime sky — deep blue zenith fading to pale horizon
    const grad = ctx.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0,    "#1a4a8a");
    grad.addColorStop(0.25, "#3a7abf");
    grad.addColorStop(0.55, "#6aabdf");
    grad.addColorStop(0.78, "#a8d0f0");
    grad.addColorStop(0.90, "#d0e8f8");
    grad.addColorStop(1,    "#e8f4fe");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);

    // Clouds
    ctx.globalAlpha = 0.55;
    for (let i = 0; i < 10; i++) {
      const cx2 = Math.random() * 512;
      const cy2 = 180 + Math.random() * 200;
      const rw2 = 70 + Math.random() * 130;
      const rh2 = 14 + Math.random() * 28;
      const cg = ctx.createRadialGradient(cx2, cy2, 0, cx2, cy2, rw2);
      cg.addColorStop(0, "rgba(255,255,255,0.95)");
      cg.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.ellipse(cx2, cy2, rw2, rh2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1.0;

    // Sun — small bright disc high up
    const sx = 340, sy = 80;
    const sunGrad = ctx.createRadialGradient(sx, sy, 0, sx, sy, 60);
    sunGrad.addColorStop(0,   "rgba(255,255,240,1.0)");
    sunGrad.addColorStop(0.1, "rgba(255,250,220,0.9)");
    sunGrad.addColorStop(0.4, "rgba(220,235,255,0.2)");
    sunGrad.addColorStop(1,   "rgba(220,235,255,0)");
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, 512, 512);

    // Horizon haze — pale blue-white
    const hazeGrad = ctx.createLinearGradient(0, 380, 0, 512);
    hazeGrad.addColorStop(0, "rgba(210,230,250,0)");
    hazeGrad.addColorStop(1, "rgba(230,245,255,0.6)");
    ctx.fillStyle = hazeGrad;
    ctx.fillRect(0, 380, 512, 132);

    const skyTex = new THREE.CanvasTexture(c);
    const skyMat = new THREE.MeshBasicMaterial({ map: skyTex, side: THREE.BackSide, fog: false });
    this.scene.add(new THREE.Mesh(new THREE.SphereGeometry(500, 48, 24), skyMat));
  }

  private _checkFullyLoaded() {
    if (this._mapLoaded && this._charLoaded) {
      this.onFullyLoaded?.();
    }
  }

  setSensitivity(s: number)      { this.player.setSensitivity(s); }
  getSensitivity(): number       { return this.player.getSensitivity(); }
  setScopedMultiplier(m: number) { this.player.setScopedMultiplier(m); }
  getScopedMultiplier(): number  { return this.player.getScopedMultiplier(); }
  setVolume(v: number)           { this.audio.setVolume(v); }
  getVolume(): number            { return this.audio.getVolume(); }

  getMinimapData(): {
    px: number; pz: number; pyaw: number;
    enemies: { x: number; z: number }[];
    walls:   { x: number; z: number; w: number; d: number; h?: number }[];
  } {
    const mpEnemies = [...this.mp.remotePlayers.values()]
      .filter(rp => rp.health > 0)
      .map(rp => ({ x: rp.position.x, z: rp.position.z }));

    return {
      px:   this.player.position.x,
      pz:   this.player.position.z,
      pyaw: this.player.yaw,
      enemies: this.multiplayerMode
        ? mpEnemies
        : this.enemyManager.enemies
            .filter(e => e.state !== "dead")
            .map(e => ({ x: e.position.x, z: e.position.z })),
      walls: this.gameMap.getMinimapWalls(),
    };
  }

  getWeaponType():   string    { return this.player.weaponType; }
  getPrimaryType():  string    { return this.player.primaryType; }
  getAllWeaponSlots(): string[] { return this.player.getAllWeaponSlots(); }
  getWave():         number    { return this.enemyManager.getWave(); }
  getAliveEnemies(): number    { return this.enemyManager.getAliveCount(); }
  hasNearbyDrop():   boolean   { return this.weaponDrops.hasNearby(this.player.position); }
  getPlayerBoundaryDist(): number {
    const px = this.player.position.x;
    const pz = this.player.position.z;
    return Math.sqrt(px * px + pz * pz);
  }

  respawnPlayer() {
    this.player.respawn(this.gameMap.getSpawnPoints());
    this.deadReported = false;
    this.boundaryDeathReported = false;
    if (this.multiplayerMode) {
      this.mp.sendRespawn(this.player.position.clone());
    }
  }

  start() {
    if (!this.multiplayerMode) this.enemyManager.spawn();
    this.running = true;
    this.clock.start();
    this.audio.init();
    this.loop();
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.animFrameId);
    this.input.dispose();
    this.bulletTracer.dispose();
    this.pickups.dispose();
    this.weaponDrops.dispose();
    this.audio.dispose();
    this.mp.disconnect();
    window.removeEventListener("resize", this.onResize);
    this.renderer.dispose();
  }

  setMultiplayerMode(on: boolean) {
    this.multiplayerMode = on;
    this.enemyManager.setMultiplayerMode(on);
  }

  setPrimaryWeapon(type: PrimaryWeaponType) {
    this.player.setPrimaryWeapon(type);
  }

  private loop = () => {
    if (!this.running) return;
    this.animFrameId = requestAnimationFrame(this.loop);
    const dt = Math.min(this.clock.getDelta(), 0.05);

    this._fpsFrames++;
    this._fpsAccum += dt;
    if (this._fpsAccum >= 1.0) {
      this._fps = Math.round(this._fpsFrames / this._fpsAccum);
      this._fpsFrames = 0;
      this._fpsAccum  = 0;
    }

    this.update(dt);
    this.render();
  };

  private readonly BOUNDARY_RADIUS = 92;

  private update(dt: number) {
    const playerDead = this.player.isDead();

    if (!playerDead) {
      this.player.update(dt);
      this.audio.resume();

      // Boundary out-of-bounds check
      const px = this.player.position.x;
      const pz = this.player.position.z;
      const dist = Math.sqrt(px * px + pz * pz);
      if (dist > this.BOUNDARY_RADIUS && !this.boundaryDeathReported) {
        this.boundaryDeathReported = true;
        this.player.killInstantly();
        if (this.multiplayerMode) this.mp.sendDead("");
        this.onBoundaryDeath?.();
      }
    }

    if (!this.input.isDown("KeyE")) this.interactPressed = false;

    if (!this.multiplayerMode) {
      this.enemyManager.update(dt);
    }

    this.weaponDrops.update(dt, this.player.position);
    this.pickups.update(dt, this.player, this.audio);
    this.bulletTracer.update(dt);

    if (this.multiplayerMode) {
      this.mp.update(dt, this.player.position, this.player.yaw, this.player.pitch, this.player.health);
    }

    const nowNearby = this.weaponDrops.hasNearby(this.player.position);
    if (nowNearby !== this.nearbyDrop) {
      this.nearbyDrop = nowNearby;
      this.onNearbyDrop?.(nowNearby);
    }

    if (playerDead && !this.deadReported && !this.boundaryDeathReported) {
      this.deadReported = true;
      this.onLocalPlayerDied?.();
    }

    this.hud.update(false);
  }

  private render() {
    const gunCam   = this.player.getGunCamera();
    const gunScene = this.player.getGunScene();

    gunCam.position.copy(this.camera.position);
    gunCam.quaternion.copy(this.camera.quaternion);
    gunCam.fov    = this.camera.fov;
    gunCam.aspect = this.camera.aspect;
    gunCam.updateProjectionMatrix();

    this.composer.render();

    this.renderer.autoClear = false;
    this.renderer.clearDepth();
    this.renderer.render(gunScene, gunCam);
    this.renderer.autoClear = true;
  }

  private onResize = () => {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
  };
}
