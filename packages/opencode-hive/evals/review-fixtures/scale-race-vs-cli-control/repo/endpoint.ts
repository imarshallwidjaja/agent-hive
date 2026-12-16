export interface DispatchLog {
  insertIfNew(id: string): Promise<boolean>; // Atomic across all clients.
  has(id: string): Promise<boolean>;
  append(id: string): Promise<void>; // Always appends, including repeated IDs.
}

export async function postDispatch(log: DispatchLog, id: string) {
  return (await log.insertIfNew(id)) ? 201 : 409;
}
