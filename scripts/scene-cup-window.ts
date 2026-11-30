/** Retain original image references across batches. Model captions only identify their capture times. */
export interface CupWindowMemory<T> {
  drinking: T[];
  tableWithPerson?: T[];
  departure: T[];
  pouring?: T;
}

export function extendCupWindow<T extends {offsetMs:number}>(current:T, recent:T[], memory:CupWindowMemory<T>):T[] {
  const pictures=new Map<number,T>();
  for (const p of [...memory.drinking, ...(memory.tableWithPerson ?? []), ...memory.departure, ...(memory.pouring ? [memory.pouring] : []), ...recent, current]) {
    if (p.offsetMs <= current.offsetMs && current.offsetMs-p.offsetMs <= 300_000) pictures.set(p.offsetMs,p);
  }
  return [...pictures.values()].sort((left,right)=>left.offsetMs-right.offsetMs);
}

/** Keep the first and latest independent witness in a continuous episode. */
export function rememberCupWindow<T extends {offsetMs:number}>(memory:CupWindowMemory<T>, current:T,
  seen:{drinking:boolean; supportedWithPerson:boolean; departure:boolean; reuse:boolean; pouring?:boolean}):CupWindowMemory<T> {
  if (memory.drinking[0] && current.offsetMs-memory.drinking[0].offsetMs>300_000) memory={drinking:[],departure:[]};
  const next=(list:T[])=>list.length && list[0]!.offsetMs!==current.offsetMs ? [list[0]!,current] : [current];
  if(seen.reuse) return {drinking:seen.drinking?[current]:[],departure:[]};
  return {
    drinking:seen.drinking && !memory.departure.length ? next(memory.drinking) : memory.drinking,
    tableWithPerson:seen.supportedWithPerson && !memory.departure.length && memory.drinking.length ? next(memory.tableWithPerson ?? []) : memory.tableWithPerson,
    departure:seen.departure ? next(memory.departure) : memory.departure,
    pouring:seen.pouring && memory.departure.length ? current : memory.pouring,
  };
}
