type Profile = { name: string; warehouse: string };

export function warehouseFor(profiles: Profile[], name: string) {
  const byName = new Map(profiles.map(p => [p.name, p.warehouse]));
  return byName.get(name);
}
