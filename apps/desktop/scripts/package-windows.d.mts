export function escapePowerShellSingleQuoted(value: string): string;
export function assertEmbeddedFrontendAssets(binaryBytes: Buffer): void;
export function buildPortableReadme(productName: string, version: string): string;
export function buildLatestManifest(options: {
  version: string;
  signature: string;
  setupName: string;
  existingManifest?: {
    version?: string;
    notes?: string;
    pub_date?: string;
    platforms?: Record<string, { signature: string; url: string }>;
  } | null;
  repoOwner?: string;
  repoName?: string;
  pubDate?: string;
}): {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, { signature: string; url: string }>;
};
export function packageWindowsArtifacts(options: {
  version: string;
  productName?: string;
  nsisSource: string;
  sigSource?: string;
  binarySource: string;
  existingLatestJsonPath?: string;
  outDir: string;
  repoOwner?: string;
  repoName?: string;
}): Array<{
  file: string;
  size: number;
  sha256: string;
}>;
