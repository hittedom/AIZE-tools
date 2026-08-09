const ZOMBIES = {
  normal: { cost: 50, hp: 270, speed: 0.0045, attack: 1 }, imp: { cost: 50, hp: 70, speed: 0.0045, attack: 1 }, cone: { cost: 75, hp: 640, speed: 0.0045, attack: 1 },
  bucket: { cost: 125, hp: 1370, speed: 0.0045, attack: 1 }, pole: { cost: 75, hp: 500, speed: 0.006, attack: 1.1 },
  bungee: { cost: 125, hp: 450, speed: 0.0045, attack: 1 }, digger: { cost: 125, hp: 370, speed: 0.0045, attack: 1 },
  ladder: { cost: 150, hp: 1000, speed: 0.0048, attack: 1 }, football: { cost: 175, hp: 1670, speed: 0.008, attack: 1.2 },
  dancer: { cost: 350, hp: 500, speed: 0.004, attack: 1 }
};
const PLANTS = {
  "0": { empty: true }, ".": { empty: true }, "-": { empty: true }, "_": { hp: 300, damage: 0.2 },
  "1": { hp: 300, damage: 0.22 }, "2": { hp: 300, damage: 0 }, "3": { hp: 4000, damage: 0 },
  "5": { hp: 300, damage: 0.22, slow: true }, "7": { hp: 300, damage: 0.44 },
  pea: { hp: 300, damage: 0.22 }, sunflower: { hp: 300, damage: 0 }, wallnut: { hp: 4000, damage: 0 },
  snowpea: { hp: 300, damage: 0.22, slow: true }, repeater: { hp: 300, damage: 0.44 },
  kernel: { hp: 300, damage: 0.18 }, star: { hp: 300, damage: 0.3 }, magnet: { hp: 300, damage: 0 }
};

function hash(text) {
  let value = 2166136261;
  for (const char of text) value = Math.imul(value ^ char.charCodeAt(0), 16777619);
  return value >>> 0;
}

function profile(code) {
  const key = String(code).toLowerCase();
  return PLANTS[key] ?? { hp: 300, damage: (hash(key) % 28) / 100 };
}

export class SimulatorAdapter {
  constructor(seed = 1) { this.seed = seed + 1; this.speedMultiplier = 1; }
  random() { this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0; return this.seed / 0x100000000; }

  async start(formation) {
    this.formation = structuredClone(formation); this.timeCs = 0; this.sun = formation.initialSun;
    this.zombies = []; this.completed = new Set(); this.plants = [];
    formation.plants.forEach((row, rowIndex) => row.forEach((code, colIndex) => {
      const data = profile(code);
      if (!data.empty) this.plants.push({ row: rowIndex + 1, col: colIndex + 1, code, hp: data.hp, maxHp: data.hp, damage: data.damage, slow: data.slow, alive: true, memoryAddress: 0x400000 + (rowIndex * 5 + colIndex) * 0x14c });
    }));
  }

  async attach(formation) {
    if (!this.formation) return this.start(formation);
    this.formation.targetRows = structuredClone(formation.targetRows);
    return { ok: true, sun: this.sun };
  }

  async placePlants(formation) {
    const sunBefore = this.sun;
    this.formation ??= structuredClone(formation);
    this.formation.plants = structuredClone(formation.plants);
    this.plants = [];
    formation.plants.forEach((row, rowIndex) => row.forEach((code, colIndex) => {
      const data = profile(code);
      if (!data.empty) this.plants.push({ row: rowIndex + 1, col: colIndex + 1, code, hp: data.hp, maxHp: data.hp, damage: data.damage, slow: data.slow, alive: true, memoryAddress: 0x400000 + (rowIndex * 5 + colIndex) * 0x14c });
    }));
    return { ok: true, sun: sunBefore };
  }

  async spawn(zombies) {
    const prepared = zombies.map((item) => ({ ...item, ...(ZOMBIES[item.type] ?? ZOMBIES.normal) }));
    const cost = prepared.reduce((sum, item) => sum + item.cost, 0);
    if (cost > this.sun) return { ok: false, reason: `??????? ${cost}??? ${this.sun}` };
    if (prepared.some((item) => this.zombies.some((existing) => existing.id === item.id))) return { ok: false, reason: "?? id ???" };
    this.sun -= cost;
    this.zombies.push(...prepared.map((item, index) => ({ ...item, x: item.x ?? item.col ?? 8.8, alive: true, poleLanded: item.type !== "pole", spawnedAtCs: this.timeCs, memoryAddress: 0x500000 + (this.zombies.length + index) * 0x15c })));
    return { ok: true, cost };
  }

  async step(cs) {
    for (let tick = 0; tick < cs; tick += 1) {
      this.timeCs += 1;
      for (const zombie of this.zombies) {
        if (!zombie.alive) continue;
        if (zombie.type === "pole" && this.timeCs - zombie.spawnedAtCs >= 100) zombie.poleLanded = true;
        const rowPlants = this.plants.filter((plant) => plant.alive && plant.row === zombie.row && plant.col <= Math.ceil(zombie.x)).sort((a, b) => b.col - a.col);
        const target = rowPlants[0];
        const incoming = this.plants.filter((plant) => plant.alive && plant.row === zombie.row && plant.col < zombie.x).reduce((sum, plant) => sum + plant.damage, 0);
        zombie.hp -= incoming * (0.9 + this.random() * 0.2);
        if (zombie.hp <= 0) { zombie.alive = false; continue; }
        if (target && zombie.x <= target.col + 0.35) {
          target.hp -= zombie.attack;
          if (target.hp <= 0) target.alive = false;
        } else {
          const slowed = this.plants.some((plant) => plant.alive && plant.row === zombie.row && plant.slow);
          zombie.x -= zombie.speed * (slowed ? 0.55 : 1);
        }
        if (zombie.x <= 0) { zombie.alive = false; this.completed.add(zombie.row); }
      }
    }
  }

  async snapshot() {
    const targetRowsCompleted = this.formation.targetRows.filter((row) => this.completed.has(row));
    return {
      timeCs: this.timeCs, sun: this.sun,
      plants: this.plants.map(({ damage, slow, maxHp, ...plant }) => ({ ...plant })),
      zombies: this.zombies.map(({ cost, speed, attack, ...zombie }) => ({ ...zombie })),
      targetRowsCompleted, goalReached: targetRowsCompleted.length === this.formation.targetRows.length
    };
  }
  async setSun(sun) {
    if (!Number.isInteger(sun) || sun < 0) throw new Error("Sun must be a non-negative integer");
    this.sun = sun;
    if (this.formation) this.formation.initialSun = sun;
    return { ok: true, sun };
  }
  async advanceRound() {
    this.endlessRound = (this.endlessRound ?? 1) + 1;
    return { ok: true, completedRound: this.endlessRound - 1, nextRound: this.endlessRound, nextBoardBrains: 5, giftDue: false, giftClaimed: true };
  }
  async extractFormation() {
    if (!this.formation) throw new Error("?????????????? IZE_ADAPTER=rpc ????");
    return structuredClone(this.formation);
  }
  async gameSpeedStatus() {
    const frameDurationMs = Math.max(1, Math.round(10 / this.speedMultiplier));
    return { multiplier: this.speedMultiplier, frameDurationMs, actualMultiplier: 10 / frameDurationMs };
  }
  async setGameSpeed(multiplier) {
    if (!Number.isInteger(multiplier) || multiplier < 1 || multiplier > 10) throw new Error("Game speed multiplier must be 1-10");
    this.speedMultiplier = multiplier;
    return this.gameSpeedStatus();
  }
  async close() {}
}
