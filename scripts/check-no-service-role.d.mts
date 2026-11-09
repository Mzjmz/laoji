export type BundleRule = 'service-role-key' | 'service-role-jwt' | 'supabase-call';

export type BundleHit = {
  file: string;
  line: number;
  rule: BundleRule;
};

export function scanText(file: string, text: string): BundleHit[];
export function scanDir(dir: string): BundleHit[];
