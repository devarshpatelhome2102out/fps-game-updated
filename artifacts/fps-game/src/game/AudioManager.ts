export class AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private volume = 0.7;
  private enabled = true;
  private ambientSource: AudioBufferSourceNode | null = null;
  private footstepTimer = 0;
  private footstepInterval = 0;

  init() {
    if (this.ctx) return;
    try {
      this.ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;
      this.masterGain.connect(this.ctx.destination);
      this.startAmbient();
    } catch {
      this.enabled = false;
    }
  }

  resume() {
    if (this.ctx?.state === "suspended") this.ctx.resume();
  }

  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.masterGain) this.masterGain.gain.setTargetAtTime(this.volume, this.ctx!.currentTime, 0.05);
  }

  getVolume() { return this.volume; }

  private get ac(): AudioContext { return this.ctx!; }

  private noise(duration: number, gain: GainNode) {
    const buf = this.ac.createBuffer(1, Math.floor(this.ac.sampleRate * duration), this.ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = this.ac.createBufferSource();
    src.buffer = buf;
    src.connect(gain);
    return src;
  }

  /** Adds a decaying echo tail — makes guns sound like they exist in a physical space */
  private addEcho(node: AudioNode, mg: GainNode, delayTime: number, gain: number) {
    if (!this.ctx) return;
    const d = this.ctx.createDelay(1.0);
    d.delayTime.value = delayTime;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    node.connect(d); d.connect(g); g.connect(mg);
  }

  playGunshot(weaponType = "ar") {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    this.resume();
    const now = this.ac.currentTime;

    switch (weaponType) {
      case "sniper":
        this.playSniperShot(now);
        break;
      case "smg":
        this.playSMGShot(now);
        break;
      case "shotgun":
        this.playShotgunBlast(now);
        break;
      case "pistol":
        this.playPistolShot(now);
        break;
      default:
        this.playARShot(now);
    }
  }

  private playARShot(now: number) {
    const mg = this.masterGain!;

    const osc = this.ac.createOscillator();
    const oscGain = this.ac.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(200, now);
    osc.frequency.exponentialRampToValueAtTime(45, now + 0.10);
    oscGain.gain.setValueAtTime(1.0, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(oscGain); oscGain.connect(mg);
    osc.start(now); osc.stop(now + 0.14);
    // Echo tails — makes the crack bounce off surfaces
    this.addEcho(oscGain, mg, 0.11, 0.22);
    this.addEcho(oscGain, mg, 0.24, 0.10);

    const ng = this.ac.createGain();
    const hpf = this.ac.createBiquadFilter();
    hpf.type = "highpass"; hpf.frequency.value = 3200;
    ng.gain.setValueAtTime(0.9, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    ng.connect(hpf); hpf.connect(mg);
    const ns = this.noise(0.06, ng);
    ns.start(now); ns.stop(now + 0.06);
    this.addEcho(ng, mg, 0.13, 0.18);

    const sg = this.ac.createGain();
    const bpf = this.ac.createBiquadFilter();
    bpf.type = "bandpass"; bpf.frequency.value = 1200; bpf.Q.value = 0.6;
    sg.gain.setValueAtTime(0.55, now);
    sg.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    const ns2 = this.noise(0.11, sg);
    sg.connect(bpf); bpf.connect(mg);
    ns2.start(now); ns2.stop(now + 0.11);
  }

  private playSniperShot(now: number) {
    const mg = this.masterGain!;

    const osc = this.ac.createOscillator();
    const oscGain = this.ac.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(80, now);
    osc.frequency.exponentialRampToValueAtTime(22, now + 0.28);
    oscGain.gain.setValueAtTime(1.4, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.32);
    osc.connect(oscGain); oscGain.connect(mg);
    osc.start(now); osc.stop(now + 0.32);
    // Long echo tails — sniper sounds enormous in open space
    this.addEcho(oscGain, mg, 0.20, 0.38);
    this.addEcho(oscGain, mg, 0.44, 0.18);
    this.addEcho(oscGain, mg, 0.70, 0.08);

    const ng = this.ac.createGain();
    const hpf = this.ac.createBiquadFilter();
    hpf.type = "highpass"; hpf.frequency.value = 1800;
    ng.gain.setValueAtTime(1.2, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    ng.connect(hpf); hpf.connect(mg);
    const ns = this.noise(0.09, ng);
    ns.start(now); ns.stop(now + 0.09);

    const body = this.ac.createGain();
    const lpf = this.ac.createBiquadFilter();
    lpf.type = "lowpass"; lpf.frequency.value = 600;
    body.gain.setValueAtTime(0.9, now + 0.02);
    body.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
    const ns2 = this.noise(0.36, body);
    body.connect(lpf); lpf.connect(mg);
    ns2.start(now + 0.02); ns2.stop(now + 0.38);
    this.addEcho(body, mg, 0.22, 0.30);

    // Bolt-action cycling click — the distinctive mechanical sound after firing
    const boltT = now + 0.30;
    const boltG = this.ac.createGain();
    const boltBpf = this.ac.createBiquadFilter();
    boltBpf.type = "bandpass"; boltBpf.frequency.value = 2800; boltBpf.Q.value = 5;
    boltG.gain.setValueAtTime(0.001, boltT);
    boltG.gain.linearRampToValueAtTime(0.5, boltT + 0.01);
    boltG.gain.exponentialRampToValueAtTime(0.001, boltT + 0.045);
    const boltNs = this.noise(0.055, boltG);
    boltG.connect(boltBpf); boltBpf.connect(mg);
    boltNs.start(boltT); boltNs.stop(boltT + 0.06);
    // Second clunk of bolt closing
    const bolt2T = boltT + 0.09;
    const bolt2G = this.ac.createGain();
    const bolt2Bpf = this.ac.createBiquadFilter();
    bolt2Bpf.type = "bandpass"; bolt2Bpf.frequency.value = 1400; bolt2Bpf.Q.value = 3;
    bolt2G.gain.setValueAtTime(0.001, bolt2T);
    bolt2G.gain.linearRampToValueAtTime(0.38, bolt2T + 0.008);
    bolt2G.gain.exponentialRampToValueAtTime(0.001, bolt2T + 0.04);
    const bolt2Ns = this.noise(0.05, bolt2G);
    bolt2G.connect(bolt2Bpf); bolt2Bpf.connect(mg);
    bolt2Ns.start(bolt2T); bolt2Ns.stop(bolt2T + 0.05);
  }

  private playSMGShot(now: number) {
    const mg = this.masterGain!;

    const osc = this.ac.createOscillator();
    const oscGain = this.ac.createGain();
    osc.type = "square";
    osc.frequency.setValueAtTime(320, now);
    osc.frequency.exponentialRampToValueAtTime(60, now + 0.06);
    oscGain.gain.setValueAtTime(0.55, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(oscGain); oscGain.connect(mg);
    osc.start(now); osc.stop(now + 0.07);

    const ng = this.ac.createGain();
    const hpf = this.ac.createBiquadFilter();
    hpf.type = "highpass"; hpf.frequency.value = 4000;
    ng.gain.setValueAtTime(0.65, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    ng.connect(hpf); hpf.connect(mg);
    const ns = this.noise(0.04, ng);
    ns.start(now); ns.stop(now + 0.04);
  }

  private playShotgunBlast(now: number) {
    const mg = this.masterGain!;

    const osc = this.ac.createOscillator();
    const oscGain = this.ac.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(120, now);
    osc.frequency.exponentialRampToValueAtTime(25, now + 0.22);
    oscGain.gain.setValueAtTime(1.6, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(oscGain); oscGain.connect(mg);
    osc.start(now); osc.stop(now + 0.26);
    this.addEcho(oscGain, mg, 0.16, 0.30);
    this.addEcho(oscGain, mg, 0.34, 0.14);

    const ng = this.ac.createGain();
    const bpf = this.ac.createBiquadFilter();
    bpf.type = "bandpass"; bpf.frequency.value = 800; bpf.Q.value = 0.4;
    ng.gain.setValueAtTime(1.4, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    const ns = this.noise(0.18, ng);
    ng.connect(bpf); bpf.connect(mg);
    ns.start(now); ns.stop(now + 0.18);
    this.addEcho(ng, mg, 0.18, 0.22);

    const crack = this.ac.createGain();
    const hpf2 = this.ac.createBiquadFilter();
    hpf2.type = "highpass"; hpf2.frequency.value = 3500;
    crack.gain.setValueAtTime(1.0, now);
    crack.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    const ns2 = this.noise(0.05, crack);
    crack.connect(hpf2); hpf2.connect(mg);
    ns2.start(now); ns2.stop(now + 0.05);
  }

  private playPistolShot(now: number) {
    const mg = this.masterGain!;

    const osc = this.ac.createOscillator();
    const oscGain = this.ac.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(260, now);
    osc.frequency.exponentialRampToValueAtTime(55, now + 0.09);
    oscGain.gain.setValueAtTime(1.1, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(oscGain); oscGain.connect(mg);
    osc.start(now); osc.stop(now + 0.12);
    this.addEcho(oscGain, mg, 0.09, 0.20);
    this.addEcho(oscGain, mg, 0.20, 0.09);

    const ng = this.ac.createGain();
    const hpf = this.ac.createBiquadFilter();
    hpf.type = "highpass"; hpf.frequency.value = 2800;
    ng.gain.setValueAtTime(0.8, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    ng.connect(hpf); hpf.connect(mg);
    const ns = this.noise(0.05, ng);
    ns.start(now); ns.stop(now + 0.05);

    const mid = this.ac.createGain();
    const bpf = this.ac.createBiquadFilter();
    bpf.type = "bandpass"; bpf.frequency.value = 1000; bpf.Q.value = 0.8;
    mid.gain.setValueAtTime(0.65, now);
    mid.gain.exponentialRampToValueAtTime(0.001, now + 0.10);
    const ns2 = this.noise(0.10, mid);
    mid.connect(bpf); bpf.connect(mg);
    ns2.start(now); ns2.stop(now + 0.10);
  }

  playReload() {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    this.resume();
    const now = this.ac.currentTime;

    const click1G = this.ac.createGain();
    click1G.gain.setValueAtTime(0.5, now);
    click1G.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    const bpf1 = this.ac.createBiquadFilter();
    bpf1.type = "bandpass"; bpf1.frequency.value = 1800; bpf1.Q.value = 3;
    const ns1 = this.noise(0.07, click1G);
    click1G.connect(bpf1); bpf1.connect(this.masterGain); ns1.start(now);

    const click2G = this.ac.createGain();
    click2G.gain.setValueAtTime(0.65, now + 1.1);
    click2G.gain.exponentialRampToValueAtTime(0.001, now + 1.20);
    const bpf2 = this.ac.createBiquadFilter();
    bpf2.type = "bandpass"; bpf2.frequency.value = 2400; bpf2.Q.value = 2;
    const ns3 = this.noise(0.10, click2G);
    click2G.connect(bpf2); bpf2.connect(this.masterGain); ns3.start(now + 1.1);

    const cGain = this.ac.createGain();
    cGain.gain.setValueAtTime(0.4, now + 1.55);
    cGain.gain.exponentialRampToValueAtTime(0.001, now + 1.70);
    const bpf3 = this.ac.createBiquadFilter();
    bpf3.type = "bandpass"; bpf3.frequency.value = 1200; bpf3.Q.value = 1.5;
    const ns4 = this.noise(0.15, cGain);
    cGain.connect(bpf3); bpf3.connect(this.masterGain); ns4.start(now + 1.55);
  }

  playHit() {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    this.resume();
    const now = this.ac.currentTime;
    const g = this.ac.createGain();
    const bpf = this.ac.createBiquadFilter();
    bpf.type = "bandpass"; bpf.frequency.value = 1600; bpf.Q.value = 1;
    g.gain.setValueAtTime(0.3, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    g.connect(bpf); bpf.connect(this.masterGain);
    const ns = this.noise(0.05, g);
    ns.start(now); ns.stop(now + 0.05);
  }

  playDamage() {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    this.resume();
    const now = this.ac.currentTime;
    const osc = this.ac.createOscillator();
    const g = this.ac.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(80, now + 0.15);
    g.gain.setValueAtTime(0.2, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(g); g.connect(this.masterGain);
    osc.start(now); osc.stop(now + 0.15);
  }

  playPickup(isAmmo = false) {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    this.resume();
    const now = this.ac.currentTime;
    const freq1 = isAmmo ? 880 : 660;
    const freq2 = isAmmo ? 1100 : 880;
    for (let i = 0; i < 2; i++) {
      const osc = this.ac.createOscillator();
      const g = this.ac.createGain();
      osc.type = "sine";
      osc.frequency.value = i === 0 ? freq1 : freq2;
      g.gain.setValueAtTime(0.18, now + i * 0.07);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.12);
      osc.connect(g); g.connect(this.masterGain);
      osc.start(now + i * 0.07); osc.stop(now + i * 0.07 + 0.12);
    }
  }

  playKillStreak(level: 1 | 2 | 3) {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    this.resume();
    const now = this.ac.currentTime;
    const master = this.masterGain;
    const notes = level === 1 ? [440, 550, 660] : level === 2 ? [440, 550, 660, 770, 880] : [440, 550, 660, 770, 880, 1100];
    notes.forEach((freq, i) => {
      const osc = this.ac.createOscillator();
      const g = this.ac.createGain();
      osc.type = "triangle";
      osc.frequency.value = freq;
      g.gain.setValueAtTime(0.14, now + i * 0.06);
      g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.06 + 0.1);
      osc.connect(g); g.connect(master);
      osc.start(now + i * 0.06); osc.stop(now + i * 0.06 + 0.1);
    });
  }

  updateFootsteps(dt: number, isMoving: boolean, isSprinting: boolean) {
    if (!isMoving) { this.footstepTimer = 0; return; }
    this.footstepInterval = isSprinting ? 0.28 : 0.42;
    this.footstepTimer += dt;
    if (this.footstepTimer >= this.footstepInterval) {
      this.footstepTimer = 0;
      this.playFootstep();
    }
  }

  private playFootstep() {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    this.resume();
    const now = this.ac.currentTime;
    const g = this.ac.createGain();
    const lpf = this.ac.createBiquadFilter();
    lpf.type = "lowpass";
    lpf.frequency.value = 400 + Math.random() * 200;
    g.gain.setValueAtTime(0.08 + Math.random() * 0.04, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
    g.connect(lpf); lpf.connect(this.masterGain);
    const ns = this.noise(0.06, g);
    ns.start(now); ns.stop(now + 0.06);
  }

  private startAmbient() {
    if (!this.enabled || !this.ctx || !this.masterGain) return;
    const sampleRate = this.ac.sampleRate;
    const duration = 8;
    const buf = this.ac.createBuffer(1, sampleRate * duration, sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < data.length; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.012;
    }
    const src = this.ac.createBufferSource();
    src.buffer = buf;
    src.loop = true;

    const lpf = this.ac.createBiquadFilter();
    lpf.type = "lowpass"; lpf.frequency.value = 280;

    const ambGain = this.ac.createGain();
    ambGain.gain.value = 0.4;

    src.connect(lpf); lpf.connect(ambGain); ambGain.connect(this.masterGain);
    src.start();
    this.ambientSource = src;
  }

  dispose() {
    this.ambientSource?.stop();
    this.ctx?.close();
    this.ctx = null;
  }
}
