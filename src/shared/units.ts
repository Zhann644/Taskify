import type { BackendPreference } from './types';

export interface UnitManifest {
  name?: string;
  description?: string;
  command?: string | string[];
  cwd?: string;
  env?: Record<string, string>;
  shell?: boolean;
  timeout?: string | number;
  cols?: number;
  rows?: number;
  backend?: BackendPreference;
  attach?: boolean;
}

export interface UnitSummary {
  key: string;
  name: string;
  description?: string;
  timeout?: string | number;
  source: string;
}

export interface UnitDetail {
  key: string;
  name: string;
  description?: string;
  source: string;
  manifest: UnitManifest;
  command: string[];
  cwd: string | null;
  shell: boolean;
  commandWasString: boolean;
  timeoutMs: number | null;
}
