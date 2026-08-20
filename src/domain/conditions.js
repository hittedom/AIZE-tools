export function evaluateCondition(condition, snapshot) {
  switch (condition.kind) {
    case "all": return condition.conditions.every((item) => evaluateCondition(item, snapshot));
    case "any": return condition.conditions.some((item) => evaluateCondition(item, snapshot));
    case "not": return !evaluateCondition(condition.condition, snapshot);
    case "sun.gte": return snapshot.sun >= condition.value;
    case "sun.lte": return snapshot.sun <= condition.value;
    case "time.gte": return snapshot.timeCs >= condition.value;
    case "goal.reached": return snapshot.goalReached;
    case "board.clear": return snapshot.zombies.every((zombie) => !zombie.alive);
    case "row.completed": return (snapshot.targetRowsCompleted ?? []).includes(condition.row);
    case "row.not_completed": return !(snapshot.targetRowsCompleted ?? []).includes(condition.row);
    default: return evaluateEntityCondition(condition, snapshot);
  }
}

export const PVZ_GRID_CELL_PX = 80;

export function zombieGridToPixel(grid) {
  return Number(grid) * PVZ_GRID_CELL_PX;
}

export function zombiePixelToGrid(pixel) {
  return Number(pixel) / PVZ_GRID_CELL_PX;
}

function evaluateEntityCondition(condition, snapshot) {
  if (condition.kind === "plant.magnet.any.countdown.lte") {
    return snapshot.plants.some((plant) => plant.code === "c" && plant.alive && Number.isFinite(plant.stateCountdownCs) && plant.stateCountdownCs > 0 && plant.stateCountdownCs <= condition.value);
  }
  if (condition.kind.startsWith("plant.")) {
    const plant = snapshot.plants.find((item) => item.row === condition.row && item.col === condition.col);
    if (condition.kind === "plant.dead") return !plant || !plant.alive;
    if (condition.kind === "plant.alive") return Boolean(plant?.alive);
    if (condition.kind === "plant.hp.lte") return !plant || plant.hp <= condition.value;
    if (condition.kind === "plant.ize.sun.remaining.lte" || condition.kind === "plant.ize.sun.remaining.gte") {
      const remainingSun = remainingIzeSun(plant);
      if (remainingSun === null) return false;
      return condition.kind.endsWith(".lte") ? remainingSun <= condition.value : remainingSun >= condition.value;
    }
    if (condition.kind === "plant.magnet.sucking") return plant?.magnetState === "sucking";
    if (condition.kind === "plant.magnet.countdown.lte") return Boolean(plant?.alive) && Number.isFinite(plant.stateCountdownCs) && plant.stateCountdownCs > 0 && plant.stateCountdownCs <= condition.value;
    if (condition.kind === "plant.attack.slowest") return Boolean(plant?.alive && plant.attackSlowest);
    if (condition.kind === "plant.memory.before" || condition.kind === "plant.memory.after") {
      const otherPlant = snapshot.plants.find((item) => item.row === condition.otherRow && item.col === condition.otherCol);
      if (!plant?.alive || !otherPlant?.alive || !Number.isFinite(plant.memoryAddress) || !Number.isFinite(otherPlant.memoryAddress)) return false;
      return condition.kind === "plant.memory.before" ? plant.memoryAddress < otherPlant.memoryAddress : plant.memoryAddress > otherPlant.memoryAddress;
    }
  }
  if (condition.kind.startsWith("zombie.")) {
    const zombie = snapshot.zombies.find((item) => item.id === condition.id);
    if (condition.kind === "zombie.memory.before") {
      const otherZombie = snapshot.zombies.find((item) => item.id === condition.otherId);
      return Boolean(zombie?.alive && otherZombie?.alive && Number.isFinite(zombie.memoryAddress) && Number.isFinite(otherZombie.memoryAddress) && zombie.memoryAddress < otherZombie.memoryAddress);
    }
    if (condition.kind === "zombie.spawned") return Boolean(zombie);
    if (condition.kind === "zombie.dead") return !zombie || !zombie.alive;
    if (condition.kind === "zombie.alive") return Boolean(zombie?.alive);
    if (condition.kind === "zombie.hp.lte") return Boolean(zombie) && zombie.hp <= condition.value;
    if (condition.kind === "zombie.spawn.elapsed.gte") return Boolean(zombie) && snapshot.timeCs - zombie.spawnedAtCs >= condition.value;
    if (condition.kind === "zombie.metal.present") return Boolean(zombie?.alive) && zombie.hasMetal === true;
    if (condition.kind === "zombie.metal.removed") return Boolean(zombie?.alive) && zombie.hasMetal === false;
    if (condition.kind === "zombie.pole.landed") return Boolean(zombie?.alive) && zombie.poleLanded === true;
    if (condition.kind === "zombie.grid.lte") return Boolean(zombie?.alive) && zombie.x <= zombieGridToPixel(condition.value);
    if (condition.kind === "zombie.grid.gte") return Boolean(zombie?.alive) && zombie.x >= zombieGridToPixel(condition.value);
    if (condition.kind === "zombie.x.lte") return Boolean(zombie?.alive) && zombie.x <= condition.value;
    if (condition.kind === "zombie.x.gte") return Boolean(zombie?.alive) && zombie.x >= condition.value;
  }
  return false;
}

export function remainingIzeSun(plant) {
  if (!plant?.alive || String(plant.code).toLowerCase() !== "h" || !Number.isFinite(plant.hp) || plant.hp <= 0) return null;
  return (Math.floor(plant.hp / 40) + 1) * 25;
}
