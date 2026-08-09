import { AppError } from "./errors.js";

const COSTS = {
  imp: 50, xg: 50,
  cone: 75, conehead: 75, lz: 75,
  pole: 75, pole_vaulting: 75, cg: 75,
  bucket: 125, buckethead: 125, tt: 125,
  bungee: 125, bj: 125, xt: 125,
  digger: 125, kg: 125,
  ladder: 150, tz: 150,
  football: 175, gl: 175,
  dancer: 350, dancing: 350, ww: 350
};

export function zombieCost(type) {
  const cost = COSTS[type];
  if (cost === undefined) throw new AppError("ZOMBIE_TYPE", `Unsupported zombie type: ${type}`);
  return cost;
}

export function zombieBatchCost(zombies) {
  return zombies.reduce((total, zombie) => total + zombieCost(zombie.type), 0);
}
