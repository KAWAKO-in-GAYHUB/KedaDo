export function assertEmbeddedFrontendAssets(binaryBytes: Buffer): void;
export function buildMacosManifest(options: {
  version: string;
  signature: string;
  updaterArchiveName: string;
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
export function packageMacosArtifacts(options: {
  version: string;
  dmgSource: string;
  updaterArchiveSource?: string;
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
