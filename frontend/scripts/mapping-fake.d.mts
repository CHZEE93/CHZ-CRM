import type { MappingItem } from '../src/api/generated';

export const TRACE: string;
export function defaultMappings(): MappingItem[];

export interface FakeResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}
export interface MappingFake {
  items: MappingItem[];
  log: { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; body?: unknown }[];
  force(method: string, response: FakeResponse): void;
  touch(id: string, patch?: Partial<MappingItem>): void;
  handle(request: { method: string; url: string; headers?: Record<string, string>; body?: string }): FakeResponse;
}
export function createMappingFake(options?: { items?: MappingItem[]; manage?: boolean }): MappingFake;
