import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import { clone as skeletonClone } from "three/examples/jsm/utils/SkeletonUtils.js";

export type AnimState =
  | "idle"
  | "walk"
  | "walkBack"
  | "run"
  | "runBack"
  | "strafe"
  | "strafeRight"
  | "fire"
  | "die"
  | "jump"
  | "jumpBack"
  | "startWalk"
  | "stopWalk"
  | "startWalkBack"
  | "stopWalkBack";

const ANIM_FILES: Record<AnimState, string> = {
  idle:          "/animations/rifle aiming idle.fbx",
  walk:          "/animations/walking.fbx",
  walkBack:      "/animations/walking backwards.fbx",
  run:           "/animations/rifle run.fbx",
  runBack:       "/animations/run backwards.fbx",
  strafe:        "/animations/strafe.fbx",
  strafeRight:   "/animations/strafe (2).fbx",
  fire:          "/animations/firing rifle.fbx",
  die:           "/animations/walking to dying.fbx",
  jump:          "/animations/jump forward.fbx",
  jumpBack:      "/animations/jump backward.fbx",
  startWalk:     "/animations/start walking.fbx",
  stopWalk:      "/animations/stop walking.fbx",
  startWalkBack: "/animations/start walking backwards.fbx",
  stopWalkBack:  "/animations/walk backwards stop.fbx",
};

export const CHARACTER_TARGET_HEIGHT = 1.8;

export class CharacterInstance {
  readonly group: THREE.Group;
  private mixer: THREE.AnimationMixer;
  private actions = new Map<AnimState, THREE.AnimationAction>();
  private currentAction: THREE.AnimationAction | null = null;
  private currentState: AnimState | null = null;
  readonly yOffset: number;

  private transitionQueue: AnimState | null = null;
  private transitionStates: Set<AnimState> = new Set([
    "startWalk", "stopWalk", "startWalkBack", "stopWalkBack", "jump", "jumpBack",
  ]);

  constructor(
    group: THREE.Group,
    clips: Map<AnimState, THREE.AnimationClip>,
    yOffset: number,
  ) {
    this.group = group;
    this.yOffset = yOffset;
    this.mixer = new THREE.AnimationMixer(group);

    for (const [state, clip] of clips) {
      const action = this.mixer.clipAction(clip);
      const isOnce = state === "die" || this.transitionStates.has(state);
      if (isOnce) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = state === "die";
      }
      this.actions.set(state, action);
    }

    this.mixer.addEventListener("finished", (e) => {
      const finishedAction = e.action as THREE.AnimationAction;
      for (const [s, a] of this.actions) {
        if (a === finishedAction && this.transitionQueue && s !== "die") {
          this._playDirect(this.transitionQueue, 0.1);
          this.transitionQueue = null;
          break;
        }
      }
    });
  }

  setState(state: AnimState, crossfade = 0.2) {
    if (this.currentState === state) return;

    const WALK_TO_RUN_TRANSITIONS: Partial<Record<AnimState, AnimState>> = {
      walk: "startWalk",
      walkBack: "startWalkBack",
    };
    const STOP_TRANSITIONS: Partial<Record<AnimState, AnimState>> = {
      idle: "stopWalk",
    };

    const prevState = this.currentState;

    if (state === "idle" && (prevState === "walk" || prevState === "run")) {
      const trans = this.actions.get("stopWalk");
      if (trans) {
        this.transitionQueue = "idle";
        this._playDirect("stopWalk", crossfade);
        return;
      }
    }

    if (state === "walk" && prevState === "idle") {
      const trans = this.actions.get("startWalk");
      if (trans) {
        this.transitionQueue = "walk";
        this._playDirect("startWalk", crossfade);
        return;
      }
    }

    if (state === "walkBack" && prevState === "idle") {
      const trans = this.actions.get("startWalkBack");
      if (trans) {
        this.transitionQueue = "walkBack";
        this._playDirect("startWalkBack", crossfade);
        return;
      }
    }

    if (state === "idle" && prevState === "walkBack") {
      const trans = this.actions.get("stopWalkBack");
      if (trans) {
        this.transitionQueue = "idle";
        this._playDirect("stopWalkBack", crossfade);
        return;
      }
    }

    void WALK_TO_RUN_TRANSITIONS;
    void STOP_TRANSITIONS;

    this.transitionQueue = null;
    this._playDirect(state, crossfade);
  }

  private _playDirect(state: AnimState, crossfade: number) {
    const next = this.actions.get(state);
    if (!next) return;
    next.reset().play();
    if (this.currentAction && this.currentAction !== next) {
      this.currentAction.crossFadeTo(next, crossfade, true);
    }
    this.currentAction = next;
    this.currentState = state;
  }

  getState(): AnimState | null {
    return this.currentState;
  }

  update(dt: number) {
    this.mixer.update(dt);
  }

  dispose() {
    this.mixer.stopAllAction();
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          (obj.material as THREE.Material).dispose();
        }
      }
    });
  }
}

export class CharacterLoader {
  private static _inst: CharacterLoader | null = null;

  private template: THREE.Group | null = null;
  private clips = new Map<AnimState, THREE.AnimationClip>();
  private _yOffset = 0;
  private _ready = false;
  private _failed = false;
  private _started = false;
  private _callbacks: Array<() => void> = [];
  private _progressCallbacks: Array<(pct: number) => void> = [];

  private _loadedCount = 0;
  private _totalCount = 0;

  static get(): CharacterLoader {
    if (!this._inst) this._inst = new CharacterLoader();
    return this._inst;
  }

  get ready() { return this._ready; }
  get failed() { return this._failed; }
  get yOffset() { return this._yOffset; }
  get loadProgress(): number {
    return this._totalCount > 0 ? this._loadedCount / this._totalCount : 0;
  }

  preload(onDone?: () => void, onProgress?: (pct: number) => void) {
    if (this._ready) {
      onDone?.();
      onProgress?.(1);
      return;
    }
    if (onDone) this._callbacks.push(onDone);
    if (onProgress) this._progressCallbacks.push(onProgress);
    if (this._started) return;
    this._started = true;

    const animCount = Object.keys(ANIM_FILES).length;
    this._totalCount = 1 + animCount;

    const loader = new FBXLoader();
    loader.load(
      "/animations/Ch15_nonPBR.fbx",
      (fbx) => {
        fbx.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
        });

        fbx.updateWorldMatrix(true, true);
        const box = new THREE.Box3().setFromObject(fbx);
        const rawH = box.max.y - box.min.y;
        const scale = rawH > 0 ? CHARACTER_TARGET_HEIGHT / rawH : 0.01;
        fbx.scale.setScalar(scale);
        fbx.updateWorldMatrix(true, true);

        const box2 = new THREE.Box3().setFromObject(fbx);
        this._yOffset = -box2.min.y;

        this.template = fbx;
        this._loadedCount++;
        this._fireProgress();
        this._loadAnims();
      },
      undefined,
      () => {
        this._failed = true;
        this._ready = true;
        this._loadedCount = this._totalCount;
        this._fireProgress();
        this._fire();
      },
    );
  }

  private _fireProgress() {
    const pct = this._totalCount > 0 ? this._loadedCount / this._totalCount : 0;
    this._progressCallbacks.forEach((cb) => cb(pct));
  }

  private _loadAnims() {
    const loader = new FBXLoader();
    const entries = Object.entries(ANIM_FILES) as [AnimState, string][];
    let left = entries.length;

    const done = () => {
      this._loadedCount++;
      this._fireProgress();
      if (--left === 0) {
        this._ready = true;
        this._fire();
      }
    };

    for (const [state, file] of entries) {
      loader.load(
        file,
        (anim) => {
          const clip = anim.animations[0];
          if (clip) {
            clip.name = state;
            this.clips.set(state, clip);
          }
          done();
        },
        undefined,
        done,
      );
    }
  }

  private _fire() {
    this._callbacks.forEach((cb) => cb());
    this._callbacks = [];
  }

  create(): CharacterInstance | null {
    if (!this._ready || !this.template) return null;
    const group = skeletonClone(this.template) as THREE.Group;
    return new CharacterInstance(group, this.clips, this._yOffset);
  }
}
