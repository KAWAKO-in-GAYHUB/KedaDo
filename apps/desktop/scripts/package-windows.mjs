import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_OWNER = 'KAWAKO-in-GAYHUB';
const REPO_NAME = 'KedaDo';

export function escapePowerShellSingleQuoted(value) {
  return String(value).replace(/'/g, "''");
}

export function buildPortableReadme(productName, version) {
  return [
    `刻答清单（${productName}）Windows 便携版 v${version}`,
    '',
    '使用说明：',
    `1. 将压缩包解压到固定目录（建议不要放在临时或「下载」目录）后，运行 ${productName}.exe。`,
    '2. 本软件为离线优先设计，本地数据库保存在 %APPDATA%\\KedaDo\\kedado.db，云端 API Key 保存在 Windows 凭据管理器。',
    '3. 便携版未在开始菜单注册应用标识（AUMID），系统交互式通知按钮（完成打卡 / 稍后提醒）、开机自启路径稳定性以及软件内一键自动更新可能受限；如需完整体验，推荐改用安装版（*-setup.exe）。',
    '4. 若未安装 WebView2 Runtime（常见于部分精简版 Win10），请改用安装版自动引导安装，或前往微软官网安装 Evergreen WebView2 Runtime。',
    '',
  ].join('\r\n');
}

export function buildLatestManifest({
  version,
  signature,
  setupName,
  existingManifest = null,
  repoOwner = REPO_OWNER,
  repoName = REPO_NAME,
  pubDate = new Date().toISOString(),
}) {
  const trimmedSig = String(signature ?? '').trim();
  if (!trimmedSig) {
    throw new Error('签名内容为空，无法生成 latest.json');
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
        : `KedaDo v${version} Windows 桌面端更新包`,
    pub_date: pubDate,
    platforms: {
      ...basePlatforms,
      'windows-x86_64': {
        signature: trimmedSig,
        url: `https://github.com/${repoOwner}/${repoName}/releases/download/v${version}/${setupName}`,
      },
    },
  };
}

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
      `主程序未内嵌前端静态资源（缺少 ${missing.join(', ')}）。请使用 npm -w @kedado/desktop run build:windows（tauri build）构建，勿直接运行 cargo build --release`,
    );
  }
}

export function packageWindowsArtifacts({
  version,
  productName = 'KedaDo',
  nsisSource,
  sigSource,
  binarySource,
  existingLatestJsonPath,
  outDir,
  repoOwner = REPO_OWNER,
  repoName = REPO_NAME,
}) {
  if (!existsSync(nsisSource)) {
    throw new Error(`找不到 NSIS 安装包：${nsisSource}\n请先执行 npm -w @kedado/desktop run build:windows`);
  }
  if (!existsSync(binarySource)) {
    throw new Error(`找不到桌面端主程序：${binarySource}`);
  }
  assertEmbeddedFrontendAssets(readFileSync(binarySource));

  const stageDir = join(outDir, `_portable_stage_${version}`);
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });

  const setupName = `KedaDo-Desktop-v${version}-windows-x64-setup.exe`;
  const portableName = `KedaDo-Desktop-v${version}-windows-x64-portable.zip`;
  const setupDest = join(outDir, setupName);
  const portableDest = join(outDir, portableName);
  const latestJsonDest = join(outDir, 'latest.json');

  // 每次打包前先清理可能残留的旧 latest.json，避免缺签时误传陈旧清单
  rmSync(latestJsonDest, { force: true });

  copyFileSync(nsisSource, setupDest);
  copyFileSync(binarySource, join(stageDir, `${productName}.exe`));
  writeFileSync(
    join(stageDir, '使用说明.txt'),
    '\uFEFF' + buildPortableReadme(productName, version),
    'utf8',
  );

  rmSync(portableDest, { force: true });
  if (process.platform === 'win32') {
    const stageGlob = escapePowerShellSingleQuoted(join(stageDir, '*'));
    const escapedDest = escapePowerShellSingleQuoted(portableDest);
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$ProgressPreference = 'SilentlyContinue'; Compress-Archive -Path '${stageGlob}' -DestinationPath '${escapedDest}' -CompressionLevel Optimal -Force`,
      ],
      { stdio: 'inherit' },
    );
  } else {
    execFileSync('zip', ['-rq', portableDest, '.'], {
      cwd: stageDir,
      stdio: 'inherit',
    });
  }
  rmSync(stageDir, { recursive: true, force: true });

  const outputs = [setupDest, portableDest];
  if (sigSource && existsSync(sigSource)) {
    let existingManifest = null;
    if (existingLatestJsonPath && existsSync(existingLatestJsonPath)) {
      existingManifest = JSON.parse(readFileSync(existingLatestJsonPath, 'utf8'));
    }
    const manifest = buildLatestManifest({
      version,
      signature: readFileSync(sigSource, 'utf8'),
      setupName,
      existingManifest,
      repoOwner,
      repoName,
    });
    writeFileSync(latestJsonDest, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    outputs.push(latestJsonDest);
  }

  return outputs.map((file) => {
    const bytes = readFileSync(file);
    return {
      file,
      size: statSync(file).size,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const desktopDir = resolve(__dirname, '..');
  const tauriDir = join(desktopDir, 'src-tauri');
  const conf = JSON.parse(readFileSync(join(tauriDir, 'tauri.conf.json'), 'utf8'));
  const version = conf.version;
  const productName = conf.productName || 'KedaDo';
  const releaseDir = join(tauriDir, 'target', 'release');
  const nsisSource = join(releaseDir, 'bundle', 'nsis', `${productName}_${version}_x64-setup.exe`);
  const sigSource = `${nsisSource}.sig`;
  const binarySource = join(releaseDir, 'kedado.exe');
  const outDir = join(releaseDir, 'release-assets');
  const existingLatestJsonPath = process.env.EXISTING_LATEST_JSON || '';

  if (!existsSync(sigSource)) {
    console.warn(`警告：未找到签名文件 ${sigSource}，已清理旧 latest.json（需设置 TAURI_SIGNING_PRIVATE_KEY 后重新构建）`);
  }

  const results = packageWindowsArtifacts({
    version,
    productName,
    nsisSource,
    sigSource,
    binarySource,
    existingLatestJsonPath,
    outDir,
  });

  for (const r of results) {
    const mb = (r.size / (1024 * 1024)).toFixed(2);
    console.log(`${r.file}\n  size: ${mb} MB (${r.size} bytes)\n  sha256: ${r.sha256}`);
  }
}
