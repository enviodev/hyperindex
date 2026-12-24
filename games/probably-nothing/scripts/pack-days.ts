export interface DayTaken { [k:string]: any; day: string; noonBlock: number; blocks: any[] }
export const packDays = (taken: DayTaken[]) => new Map<string,string>();
