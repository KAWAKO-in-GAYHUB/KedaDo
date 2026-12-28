import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_OWNER = 'KAWAKO-in-GAYHUB';
const REPO_NAME = 'KedaDo';

const REQUIRED_EMBEDDED_MARKERS = [
  'index.html',
  'quick-add.html',
  'widget.html',
  'icon.png',
  'assets/main-',
];

export function assertEmbeddedFrontendAssets(binaryBytes) {
  const missing = REQUIRED_EMBEDDED_MARKERS.filter(
    (marker) => !binaryBytes.includes(Buffer.from(marker, 'ascii')),
  );
  if (missing.length > 0) {
    throw new Error(
      `macOS 主程序未内嵌前端静态资源（缺少 ${missing.join(', ')}）。请使用 npm -w @kedado/desktop run build:macos（tauri build）构建`,
    );
  }
}

export function buildMacosManifest({
  version,
  signature,
  updaterArchiveName,
  existingManifest = null,
  repoOwner = REPO_OWNER,
  repoName = REPO_NAME,
  pubDate = new Date().toISOString(),
}) {
  const trimmedSig = String(signature ?? '').trim();
  if (!trimmedSig) {
    throw new Error('签名内容为空，无法生成 macOS latest.json');
  }
  const basePlatforms =
    existingManifest &&
    existingManifest.version === version &&
    existingManifest.platforms &&
    typeof existingManifest.platforms === 'object'
      ? { ...existingManifest.platforms }
      : {};

  return {
    version,
    notes:
      existingManifest &&
      existingManifest.version === version &&
      typeof existingManifest.notes === 'string' &&
      existingManifest.notes.trim()
        ? existingManifest.notes
        : `KedaDo v${version} 桌面端更新包`,
    pub_date: pubDate,
    platforms: {
      ...basePlatforms,
      'darwin-aarch64': {
        signature: trimmedSig,
        url: `https://github.com/${repoOwner}/${repoName}/releases/download/v${version}/${updaterArchiveName}`,
      },
    },
  };
}

export function packageMacosArtifacts({
  version,
  dmgSource,
  updaterArchiveSource,
  sigSource,
  binarySource,
  existingLatestJsonPath,
  outDir,
  repoOwner = REPO_OWNER,
  repoName = REPO_NAME,
}) {
  if (!existsSync(dmgSource)) {
    throw new Error(
      `找不到 macOS DMG 安装包：${dmgSource}\n请先执行 npm -w @kedado/desktop run build:macos`,
    );
  }
  if (!existsSync(binarySource)) {
    throw new Error(`找不到 macOS 桌面端主程序：${binarySource}`);
  }
  assertEmbeddedFrontendAssets(readFileSync(binarySource));

  mkdirSync(outDir, { recursive: true });

  const dmgName = `KedaDo-Desktop-v${version}-macos-arm64.dmg`;
  const updaterArchiveName = `KedaDo-Desktop-v${version}-macos-arm64.app.tar.gz`;
  const updaterSigName = `${updaterArchiveName}.sig`;
  const dmgDest = join(outDir, dmgName);
  const updaterArchiveDest = join(outDir, updaterArchiveName);
  const updaterSigDest = join(outDir, updaterSigName);
  const macosManifestDest = join(outDir, 'latest.macos.json');
  const latestJsonDest = join(outDir, 'latest.json');
  const checksumDest = join(outDir, 'SHA256SUMS-macos-arm64.txt');

  // 每次打包前先清理可能残留的旧清单与签名包，避免缺签时误传陈旧文件
  for (const stale of [
    updaterArchiveDest,
    updaterSigDest,
    macosManifestDest,
    latestJsonDest,
    checksumDest,
  ]) {
    rmSync(stale, { force: true });
  }

  copyFileSync(dmgSource, dmgDest);
  const outputs = [dmgDest];

  if (
    updaterArchiveSource &&
    sigSource &&
    existsSync(updaterArchiveSource) &&
    existsSync(sigSource)
  ) {
    copyFileSync(updaterArchiveSource, updaterArchiveDest);
    copyFileSync(sigSource, updaterSigDest);
    outputs.push(updaterArchiveDest, updaterSigDest);

    const signature = readFileSync(sigSource, 'utf8');
    const singleManifest = buildMacosManifest({
      version,
      signature,
      updaterArchiveName,
      repoOwner,
      repoName,
    });
    writeFileSync(
      macosManifestDest,
      JSON.stringify(singleManifest, null, 2) + '\n',
      'utf8',
    );
    outputs.push(macosManifestDest);

    let existingManifest = null;
    if (existingLatestJsonPath && existsSync(existingLatestJsonPath)) {
      existingManifest = JSON.parse(readFileSync(existingLatestJsonPath, 'utf8'));
    }
    const mergedManifest = buildMacosManifest({
      version,
      signature,
      updaterArchiveName,
      existingManifest,
      repoOwner,
      repoName,
    });
    writeFileSync(
      latestJsonDest,
      JSON.stringify(mergedManifest, null, 2) + '\n',
      'utf8',
    );
    outputs.push(latestJsonDest);
  }

  const results = outputs.map((file) => {
    const bytes = readFileSync(file);
    return {
      file,
      size: statSync(file).size,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  });

  const sumLines = results
    .filter((r) => !r.file.endsWith('.json'))
    .map((r) => `${r.sha256}  ${r.file.split(/[\\/]/).pop()}`);
  writeFileSync(checksumDest, sumLines.join('\n') + '\n', 'utf8');

  return results;
}

function findFirstMatch(dir, predicate) {
  if (!existsSync(dir)) return null;
  const hit = readdirSync(dir).find(predicate);
  return hit ? join(dir, hit) : null;
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const desktopDir = resolve(__dirname, '..');
  const tauriDir = join(desktopDir, 'src-tauri');
  const conf = JSON.parse(readFileSync(join(tauriDir, 'tauri.conf.json'), 'utf8'));
  const version = conf.version;
  const productName = conf.productName || 'KedaDo';
  const targetTriple = process.env.MACOS_TARGET || 'aarch64-apple-darwin';
  const releaseDir = join(tauriDir, 'target', targetTriple, 'release');
  const bundleDir = join(releaseDir, 'bundle');
  const dmgDir = join(bundleDir, 'dmg');
  const macosBundleDir = join(bundleDir, 'macos');

  const dmgSource =
    findFirstMatch(dmgDir, (name) => name.endsWith('.dmg')) ||
    join(dmgDir, `${productName}_${version}_aarch64.dmg`);
  const updaterArchiveSource =
    findFirstMatch(macosBundleDir, (name) => name.endsWith('.app.tar.gz')) ||
    join(macosBundleDir, `${productName}.app.tar.gz`);
  const sigSource = `${updaterArchiveSource}.sig`;
  const binarySource = join(
    macosBundleDir,
    `${productName}.app`,
    'Contents',
    'MacOS',
    'kedado',
  );
  const outDir = join(releaseDir, 'release-assets');
  const existingLatestJsonPath = process.env.EXISTING_LATEST_JSON || '';

  if (!existsSync(sigSource)) {
    console.warn(
      `警告：未找到签名文件 ${sigSource}，本次仅打包 DMG（配置 TAURI_SIGNING_PRIVATE_KEY 后会自动生成 updater 更新包与 latest.json）`,
    );
  }

  const results = packageMacosArtifacts({
    version,
    dmgSource,
    updaterArchiveSource,
    sigSource,
    binarySource,
    existingLatestJsonPath,
    outDir,
  });

  for (const r of results) {
    const mb = (r.size / (1024 * 1024)).toFixed(2);
    console.log(
      `${r.file}\n  size: ${mb} MB (${r.size} bytes)\n  sha256: ${r.sha256}`,
    );
  }
}
