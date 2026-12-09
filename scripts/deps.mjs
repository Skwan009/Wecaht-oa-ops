/**
 * deps.mjs — 依赖解析（让 Skill 在任何 Agent 环境里都能跑）
 *
 * 本 Skill 只需要两个外部依赖：
 *   marked      —— Markdown 解析，随 Skill 自带（node_modules/marked）
 *   playwright  —— 截图、图片 canvas 处理、浏览器上传。体积大（含 ~300MB 浏览器），不带进 Skill
 *
 * 所以 playwright 按下面的顺序找，找到哪个用哪个：
 *   1. 环境变量 WECHAT_OPS_PLAYWRIGHT 指向某个 node_modules 目录
 *   2. 本 Skill 自己的 node_modules
 *   3. 全局 npm root
 *   4. 同级 skill 的 node_modules（很多人机器上已经装了 playwright）
 *   5. npx playwright 的缓存位置
 *
 * 全找不到时，需要 playwright 的功能降级跳过，其余功能照常工作。
 */

import { createRequire } from 'module';
import {
  existsSync,
  readdirSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
  unlinkSync,
  closeSync,
  rmSync,
} from 'fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { homedir, tmpdir } from 'os';
import { execSync, spawn } from 'child_process';
import http from 'http';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SKILL_ROOT = dirname(HERE);

// 轻量读取 config.yaml 中的 paths 段，避免与 config.mjs 循环依赖
function readYamlPaths() {
  const out = {};
  const cfgPath = process.env.WECHAT_OPS_CONFIG || join(SKILL_ROOT, 'config.yaml');
  if (!existsSync(cfgPath)) return out;
  try {
    const lines = readFileSync(cfgPath, 'utf-8').replace(/^\uFEFF/, '').split(/\r?\n/);
    let inPaths = false;
    for (const raw of lines) {
      const line = raw.replace(/(^|\s)#.*$/, '').replace(/\s+$/, '');
      if (!line.trim()) continue;
      if (/^paths:\s*$/.test(line)) { inPaths = true; continue; }
      if (inPaths) {
        if (!/^\s+/.test(line)) { inPaths = false; continue; }
        const m = line.trim().match(/^([^:]+):\s*(.*)$/);
        if (m) out[m[1].trim()] = m[2].trim().replace(/^["']|["']$/g, '');
      }
    }
  } catch {}
  return out;
}

const YAML_PATHS = readYamlPaths();
const FALLBACK_PW_DIR = process.platform === 'win32' ? 'D:/msPlaywright' : '';
const MS_PLAYWRIGHT_DIR =
  process.env.PLAYWRIGHT_BROWSERS_PATH || YAML_PATHS.playwrightDir || FALLBACK_PW_DIR;

if (!process.env.PLAYWRIGHT_BROWSERS_PATH && MS_PLAYWRIGHT_DIR && existsSync(MS_PLAYWRIGHT_DIR)) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = MS_PLAYWRIGHT_DIR;
}

const ACCOUNT_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * 解析公众号账号的 profile / calibration / session 路径。
 * - 默认账号且未显式外置 accountsDir 时，自动兼容现有 Skill 目录下的 .wechat-profile 与 .calibration，不丢登录态。
 * - 指定 --account <name>（非 default）或配置 WECHAT_OPS_HOME / config.yaml paths.accountsDir 时，自动按账号隔离。
 */
export function resolveAccountPaths(account = 'default') {
  const name = account || 'default';
  if (!ACCOUNT_NAME_RE.test(name)) {
    throw new Error(`账号名不合法：${name}（仅允许字母、数字、下划线、连字符，长度 1-64）`);
  }
  const explicitBase = process.env.WECHAT_OPS_HOME || YAML_PATHS.accountsDir || '';
  if (name === 'default' && !explicitBase) {
    const calibrationDir = join(SKILL_ROOT, '.calibration');
    return {
      account: name,
      profileDir: join(SKILL_ROOT, '.wechat-profile'),
      calibrationDir,
      sessionFile: join(calibrationDir, 'session.json'),
    };
  }
  const baseDir = resolve(explicitBase || join(homedir(), '.wechat-ops'));
  const accDir = join(baseDir, 'accounts', name);
  const calibrationDir = join(accDir, 'calibration');
  return {
    account: name,
    profileDir: join(accDir, 'browser-profile'),
    calibrationDir,
    sessionFile: join(calibrationDir, 'session.json'),
  };
}

// ── 进程级 Profile 并发锁（防多脚本并行操作同一浏览器 Profile 撞锁）──
const ACTIVE_LOCKS = new Set();
let lockCleanupRegistered = false;

function registerLockCleanup() {
  if (lockCleanupRegistered) return;
  lockCleanupRegistered = true;
  const cleanup = () => {
    for (const lf of ACTIVE_LOCKS) {
      try { unlinkSync(lf); } catch {}
    }
    ACTIVE_LOCKS.clear();
  };
  process.once('exit', cleanup);
  process.once('SIGINT', () => { cleanup(); process.exit(130); });
  process.once('SIGTERM', () => { cleanup(); process.exit(143); });
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

export async function acquireProfileLock(profileDir, { waitTimeoutMs = 30000, staleMs = 10 * 60 * 1000 } = {}) {
  const absDir = resolve(profileDir);
  mkdirSync(absDir, { recursive: true });
  const lockFile = join(absDir, '.browser.lock');
  registerLockCleanup();

  const deadline = Date.now() + waitTimeoutMs;
  while (true) {
    try {
      const fd = openSync(lockFile, 'wx');
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now(), profileDir: absDir }), 'utf-8');
      } finally {
        closeSync(fd);
      }
      ACTIVE_LOCKS.add(lockFile);
      return lockFile;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let stale = false;
      let holderPid = null;
      try {
        const info = JSON.parse(readFileSync(lockFile, 'utf-8'));
        holderPid = info?.pid;
        if (!isPidAlive(holderPid) || Date.now() - Number(info?.createdAt || 0) > staleMs) {
          stale = true;
        }
      } catch {
        stale = true;
      }
      if (stale) {
        try { unlinkSync(lockFile); } catch {}
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`浏览器 Profile "${absDir}" 正被另一进程占用（PID ${holderPid}），请等待其结束后再串行执行`);
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

export function releaseProfileLock(lockFile) {
  if (!lockFile) return;
  ACTIVE_LOCKS.delete(lockFile);
  try { unlinkSync(lockFile); } catch {}
}

/**
 * 自动解析 Chromium 可执行文件路径（兼容 Windows / macOS / Linux）
 */
export function resolveChromiumExecutablePath() {
  if (process.env.CHROMIUM_EXECUTABLE_PATH && existsSync(process.env.CHROMIUM_EXECUTABLE_PATH)) {
    return process.env.CHROMIUM_EXECUTABLE_PATH;
  }
  const searchDir = process.env.PLAYWRIGHT_BROWSERS_PATH || MS_PLAYWRIGHT_DIR;
  if (searchDir && existsSync(searchDir)) {
    try {
      const dirs = readdirSync(searchDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && d.name.startsWith('chromium-'))
        .map((d) => d.name)
        .sort()
        .reverse();
      const relCandidates =
        process.platform === 'win32'
          ? [join('chrome-win64', 'chrome.exe'), join('chrome-win', 'chrome.exe')]
          : process.platform === 'darwin'
          ? [
              join('chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
              join('chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
            ]
          : [join('chrome-linux', 'chrome')];
      for (const dir of dirs) {
        for (const rel of relCandidates) {
          const candidate = join(searchDir, dir, rel);
          if (existsSync(candidate)) return candidate;
        }
      }
    } catch {}
  }
  return undefined;
}

function waitForCdpEndpoint(port, timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolvePort, rejectPort) => {
    const poll = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/json/version', timeout: 1500 }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          try {
            const info = JSON.parse(body);
            if (info && info.webSocketDebuggerUrl) return resolvePort(info);
          } catch {}
          retry();
        });
      });
      req.on('error', retry);
      req.on('timeout', () => {
        req.destroy();
        retry();
      });
    };
    const retry = () => {
      if (Date.now() - start > timeoutMs) {
        rejectPort(new Error(`CDP 端口 ${port} 启动超时`));
      } else {
        setTimeout(poll, 250);
      }
    };
    poll();
  });
}

async function launchCdpBrowser(rawChromium, userDataDir, opts = {}, isPersistent = false) {
  const executablePath = opts.executablePath || resolveChromiumExecutablePath();
  if (!executablePath) {
    throw new Error('未找到 D:/msPlaywright 下的 Chromium 可执行文件');
  }
  const headless = Boolean(opts.headless);
  const tempDir = userDataDir || join(tmpdir(), `wechat-ops-cdp-${Date.now()}-${Math.floor(Math.random() * 1000)}`);
  mkdirSync(tempDir, { recursive: true });

  const port = 9400 + Math.floor(Math.random() * 450);
  const logFile = join(tempDir, 'cdp-launch.log');
  const logFd = openSync(logFile, 'a');
  const vp = opts.viewport || { width: 1280, height: 860 };
  const extraArgs = Array.isArray(opts.args) ? opts.args : [];
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${tempDir}`,
    `--window-size=${vp.width},${vp.height}`,
    '--lang=zh-CN',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-blink-features=AutomationControlled',
    '--no-sandbox',
    ...extraArgs.filter((a) => !a.startsWith('--remote-debugging-port') && !a.startsWith('--user-data-dir')),
    ...(headless ? ['--headless=new'] : []),
    'about:blank',
  ];

  const child = spawn(executablePath, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    windowsHide: headless,
  });
  child.unref();

  await waitForCdpEndpoint(port, 15000);
  const browser = await rawChromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const cleanup = async () => {
    try {
      await browser.close();
    } catch {}
    if (child && child.pid) {
      try {
        process.kill(child.pid);
      } catch {}
    }
    if (!isPersistent && !userDataDir) {
      try {
        rmSync(tempDir, { recursive: true, force: true });
      } catch {}
    }
  };

  if (isPersistent) {
    const ctx = browser.contexts()[0] || (await browser.newContext({ viewport: vp, locale: opts.locale || 'zh-CN' }));
    ctx.close = cleanup;
    return ctx;
  }

  const origClose = browser.close.bind(browser);
  browser.close = async () => {
    try {
      await origClose();
    } catch {}
    await cleanup();
  };
  return browser;
}

function wrapChromiumWithMsPlaywright(pw) {
  if (!pw || !pw.chromium || pw._msPlaywrightWrapped) return pw;
  const rawChromium = pw.chromium;
  const defaultExecPath = resolveChromiumExecutablePath();

  const mergeLaunchOpts = (opts = {}) => {
    const baseArgs = ['--no-sandbox', '--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'];
    const userArgs = Array.isArray(opts.args) ? opts.args : [];
    const mergedArgs = [...new Set([...baseArgs, ...userArgs])];
    return {
      ...opts,
      ...(defaultExecPath && !opts.executablePath ? { executablePath: defaultExecPath } : {}),
      args: mergedArgs,
    };
  };

  const wrappedChromium = Object.create(rawChromium);

  wrappedChromium.launch = async function (opts = {}) {
    const finalOpts = mergeLaunchOpts(opts);
    if (process.env.WECHAT_OPS_CDP === '1') {
      return launchCdpBrowser(rawChromium, null, finalOpts, false);
    }
    try {
      return await rawChromium.launch(finalOpts);
    } catch (err) {
      if (err?.code === 'EPERM' || String(err?.message || '').includes('EPERM')) {
        return launchCdpBrowser(rawChromium, null, finalOpts, false);
      }
      throw err;
    }
  };

  wrappedChromium.launchPersistentContext = async function (userDataDir, opts = {}) {
    const lockFile = userDataDir ? await acquireProfileLock(userDataDir) : null;
    const finalOpts = mergeLaunchOpts(opts);
    let ctx;
    try {
      if (process.env.WECHAT_OPS_CDP === '1') {
        ctx = await launchCdpBrowser(rawChromium, userDataDir, finalOpts, true);
      } else {
        try {
          ctx = await rawChromium.launchPersistentContext(userDataDir, finalOpts);
        } catch (err) {
          if (err?.code === 'EPERM' || String(err?.message || '').includes('EPERM')) {
            ctx = await launchCdpBrowser(rawChromium, userDataDir, finalOpts, true);
          } else {
            throw err;
          }
        }
      }
    } catch (err) {
      releaseProfileLock(lockFile);
      throw err;
    }

    if (lockFile && ctx) {
      const origClose = ctx.close.bind(ctx);
      ctx.close = async (...a) => {
        try {
          return await origClose(...a);
        } finally {
          releaseProfileLock(lockFile);
        }
      };
      if (typeof ctx.on === 'function') {
        ctx.on('close', () => releaseProfileLock(lockFile));
      }
    }
    return ctx;
  };

  wrappedChromium.executablePath = () => defaultExecPath || rawChromium.executablePath();

  const wrappedPw = Object.create(pw);
  wrappedPw.chromium = wrappedChromium;
  wrappedPw._msPlaywrightWrapped = true;
  return wrappedPw;
}

let cached = null;
let cachedFrom = '';

function tryLoad(nmDir) {
  if (!nmDir || !existsSync(join(nmDir, 'playwright'))) return null;
  try {
    const req = createRequire(join(nmDir, '_') + '.js');
    const pw = req('playwright');
    return pw && pw.chromium ? pw : null;
  } catch {
    return null;
  }
}

function globalNpmRoot() {
  try {
    return execSync('npm root -g', { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 8000 }).trim();
  } catch {
    return null;
  }
}

/** 扫描同级 skill 目录，找别人已经装好的 playwright */
function siblingCandidates() {
  const out = [];
  const parent = join(SKILL_ROOT, '..');
  try {
    for (const name of readdirSync(parent)) {
      if (name === 'wechat-oa-ops') continue;
      const base = join(parent, name);
      out.push(join(base, 'cli', 'node_modules'));
      out.push(join(base, 'node_modules'));
    }
  } catch { /* 目录不可读就跳过 */ }
  return out;
}

/**
 * @param {object} opt { required: boolean }
 * @returns playwright 模块，或 null（required=false 时）
 */
export function loadPlaywright({ required = false } = {}) {
  if (cached) return cached;

  // 强制跳过（用于在无浏览器环境里验证降级路径）
  if (process.env.WECHAT_OPS_NO_PLAYWRIGHT === '1') return null;

  const candidates = [
    process.env.WECHAT_OPS_PLAYWRIGHT,
    join(SKILL_ROOT, 'node_modules'),
    ...siblingCandidates(),
    globalNpmRoot(),
  ].filter(Boolean);

  for (const dir of candidates) {
    const rawPw = tryLoad(dir);
    if (rawPw) {
      const pw = wrapChromiumWithMsPlaywright(rawPw);
      cached = pw;
      cachedFrom = dir;
      return pw;
    }
  }

  if (required) {
    const msg = [
      '找不到 playwright。截图、图片压缩、浏览器上传这三项需要它。',
      '',
      '安装（任选其一）：',
      '  1) 在 Skill 目录里装：',
      `     cd "${SKILL_ROOT}" && npm install playwright && npx playwright install chromium`,
      '  2) 复用机器上已有的：',
      '     set WECHAT_OPS_PLAYWRIGHT=D:\\path\\to\\node_modules',
      '',
      '只做 Markdown 渲染和发文自检的话不需要 playwright，那两步可以直接跑。',
    ].join('\n');
    throw new Error(msg);
  }
  return null;
}

/** 当前 playwright 来自哪里（排错用） */
export function playwrightSource() {
  return cachedFrom || null;
}

/** marked 随 Skill 自带，这里只做一次存在性检查 */
export function assertMarked() {
  try {
    createRequire(join(SKILL_ROOT, '_') + '.js').resolve('marked');
    return true;
  } catch {
    return false;
  }
}
