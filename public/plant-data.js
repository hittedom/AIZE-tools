export const PLANTS = [
  { code: "0", name: "空位", icon: "·", image: null },
  { code: "1", name: "豌豆射手", icon: "豌", image: "/assets/plants/cards/1.png" },
  { code: "h", name: "向日葵", icon: "日", image: "/assets/plants/cards/h.png" },
  { code: "o", name: "坚果", icon: "坚", image: "/assets/plants/cards/o.png" },
  { code: "t", name: "土豆雷", icon: "雷", image: "/assets/plants/cards/t.png" },
  { code: "b", name: "寒冰射手", icon: "冰", image: "/assets/plants/cards/b.png" },
  { code: "z", name: "大嘴花", icon: "嘴", image: "/assets/plants/cards/z.png" },
  { code: "2", name: "双发射手", icon: "双", image: "/assets/plants/cards/2.png" },
  { code: "p", name: "小喷菇", icon: "喷", image: "/assets/plants/cards/p.png" },
  { code: "d", name: "大喷菇", icon: "大", image: "/assets/plants/cards/d.png" },
  { code: "x", name: "胆小菇", icon: "胆", image: "/assets/plants/cards/x.png" },
  { code: "w", name: "窝瓜", icon: "瓜", image: "/assets/plants/cards/w.png" },
  { code: "3", name: "三线射手", icon: "三", image: "/assets/plants/cards/3.png" },
  { code: "_", name: "地刺", icon: "刺", image: "/assets/plants/cards/spike.png" },
  { code: "j", name: "火炬树桩", icon: "火", image: "/assets/plants/cards/j.png" },
  { code: "l", name: "裂荚射手", icon: "裂", image: "/assets/plants/cards/l.png" },
  { code: "5", name: "杨桃", icon: "星", image: "/assets/plants/cards/5.png" },
  { code: "c", name: "磁力菇", icon: "磁", image: "/assets/plants/cards/c.png" },
  { code: "y", name: "玉米投手", icon: "玉", image: "/assets/plants/cards/y.png" },
  { code: "s", name: "叶子保护伞", icon: "伞", image: "/assets/plants/cards/s.png" }
];

export const PLANT_BY_CODE = new Map(PLANTS.map((plant) => [plant.code, plant]));

export const ZOMBIES = [
  { value: "imp", label: "小鬼僵尸", cost: 50, hp: 70 },
  { value: "cone", label: "路障僵尸", cost: 75, hp: 640 },
  { value: "pole", label: "撑杆僵尸", cost: 75, hp: 500 },
  { value: "bucket", label: "铁桶僵尸", cost: 125, hp: 1370 },
  { value: "bungee", label: "蹦极僵尸", cost: 125, hp: 450 },
  { value: "digger", label: "矿工僵尸", cost: 125, hp: 370 },
  { value: "ladder", label: "扶梯僵尸", cost: 150, hp: 1000 },
  { value: "football", label: "橄榄球僵尸", cost: 175, hp: 1670 },
  { value: "dancer", label: "舞王僵尸", cost: 350, hp: 500 }
];

export const TRIGGERS = [
  { value: "immediate", label: "立即放置" },
  { value: "node_placed", label: "某节点已放置" },
  { value: "node_finished", label: "某节点僵尸全部死亡" },
  { value: "node_delay", label: "某节点放置后经过一段时间" },
  { value: "node_hp_lte", label: "某节点僵尸血量低于阈值" },
  { value: "node_x_lte", label: "某节点到达指定格位置" },
  { value: "node_pole_landed", label: "\u67d0\u8282\u70b9\u6491\u6746\u8df3\u8dc3\u843d\u5730" },
  { value: "plant_dead", label: "指定植物死亡" },
  { value: "plant_alive", label: "指定植物存活" },
  { value: "plant_hp_lte", label: "指定植物血量低于阈值" },
  { value: "plant_ize_sun_remaining_lte", label: "指定向日葵剩余阳光低于阈值" },
  { value: "plant_ize_sun_remaining_gte", label: "指定向日葵剩余阳光高于阈值" },
  { value: "plant_magnet_sucking", label: "磁力菇正在吸铁" },
  { value: "plant_magnet_countdown_lte", label: "磁力菇激活后剩余时间低于阈值" },
  { value: "plant_attack_slowest", label: "指定植物攻击前摇最慢时" },
  { value: "plant_stack", label: "植物栈位" },
  { value: "zombie_stack", label: "僵尸栈位" },
  { value: "node_metal_present", label: "关联僵尸仍穿戴铁器" },
  { value: "node_metal_removed", label: "关联僵尸铁器已被吸走" },
  { value: "row_completed", label: "某一路已通过" },
  { value: "row_not_completed", label: "某一路未通过" },
  { value: "sun_gte", label: "阳光达到阈值" }
];
