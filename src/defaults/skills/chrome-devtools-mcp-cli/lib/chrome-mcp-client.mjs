import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

function resolveChromeDevtoolsMcpRoot() {
  const fromEnv = process.env.CHROME_DEVTOOLS_MCP_ROOT;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  return null;
}

async function loadMcpSdk() {
  const root = resolveChromeDevtoolsMcpRoot();
  const candidates = [];
  if (root) {
    candidates.push(path.join(root, 'node_modules'));
  }
  candidates.push(path.join(os.homedir(), '.deeptask', 'skills', 'chrome-devtools-mcp-cli', 'node_modules'));
  let lastErr;
  for (const nodeModules of candidates) {
    const pkg = path.join(nodeModules, '@modelcontextprotocol', 'sdk', 'package.json');
    if (!fs.existsSync(pkg)) continue;
    try {
      const require = createRequire(pkg);
      const clientPath = require.resolve('@modelcontextprotocol/sdk/dist/esm/client/index.js');
      const stdioPath = require.resolve('@modelcontextprotocol/sdk/dist/esm/client/stdio.js');
      const [{ Client }, { StdioClientTransport }] = await Promise.all([
        import(pathToFileURL(clientPath).href),
        import(pathToFileURL(stdioPath).href),
      ]);
      return { Client, StdioClientTransport, mcpRoot: root };
    } catch (err) {
      lastErr = err;
    }
  }
  try {
    const [{ Client }, { StdioClientTransport }] = await Promise.all([
      import('@modelcontextprotocol/sdk/client/index.js'),
      import('@modelcontextprotocol/sdk/client/stdio.js'),
    ]);
    return { Client, StdioClientTransport, mcpRoot: root };
  } catch (err) {
    lastErr = err;
  }
  throw new Error(
    'Unable to load @modelcontextprotocol/sdk. Set CHROME_DEVTOOLS_MCP_ROOT to a chrome-devtools-mcp checkout, or install @modelcontextprotocol/sdk. Last error: ' +
      (lastErr && lastErr.message ? lastErr.message : String(lastErr))
  );
}

function resolveMcpServerEntry(mcpRoot) {
  if (mcpRoot) {
    const built = path.join(mcpRoot, 'build', 'src', 'index.js');
    if (fs.existsSync(built)) return ['node', built];
  }
  return ['npx', '-y', 'chrome-devtools-mcp@latest'];
}

export const DEFAULT_PORT = Number(process.env.CHROME_MCP_DEBUG_PORT || 9222);
export const DEFAULT_PROFILE =
  process.env.CHROME_MCP_PROFILE || path.join(os.tmpdir(), 'chrome-devtools-mcp-profile');
export const DEFAULT_CHROME_BIN = process.env.CHROME_BIN || 'google-chrome';
export const DEFAULT_ENV = {
  ...process.env,
  DISPLAY: process.env.DISPLAY || ':0',
  ...(process.env.XAUTHORITY ? { XAUTHORITY: process.env.XAUTHORITY } : {}),
  ...(process.env.PULSE_SERVER ? { PULSE_SERVER: process.env.PULSE_SERVER } : {}),
};

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function probeChrome(port = DEFAULT_PORT, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return await res.json();
    } catch {}
    await sleep(100);
  }
  return null;
}

export async function ensureChrome({
  port = DEFAULT_PORT,
  profile = DEFAULT_PROFILE,
  env = DEFAULT_ENV,
  url = 'about:blank',
  chromeBin = DEFAULT_CHROME_BIN,
} = {}) {
  const existing = await probeChrome(port, 1200);
  if (existing) return { reused: true, pid: null, version: existing, port, profile };
  fs.mkdirSync(profile, { recursive: true });
  const child = spawn(chromeBin, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--restore-last-session',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=Translate,AutofillServerCommunication',
    '--new-window',
    url,
  ], { env, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  child.unref();
  const deadline = Date.now() + 15000;
  let version = null;
  while (Date.now() < deadline && !version) {
    version = await probeChrome(port, 800);
  }
  if (!version) throw new Error(`Chrome remote debugging port ${port} not ready`);
  return { reused: false, pid: child.pid, version, port, profile };
}

export async function makeChromeMcpClient({
  port = DEFAULT_PORT,
  env = DEFAULT_ENV,
  name = 'deeptask-chrome-browser-agent',
} = {}) {
  const { Client, StdioClientTransport, mcpRoot } = await loadMcpSdk();
  const [command, ...baseArgs] = resolveMcpServerEntry(mcpRoot);
  const transport = new StdioClientTransport({
    command,
    args: [
      ...baseArgs,
      '--browserUrl',
      `http://127.0.0.1:${port}`,
      '--no-category-emulation',
    ],
    env,
  });
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(transport);
  return client;
}

export function toolText(result) {
  return result?.content?.map((item) => item.text || '').join('\n') || '';
}

export function extractJsonFromToolText(result) {
  const text = toolText(result);
  const match = text.match(/```json\n([\s\S]*?)\n```/);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

export async function callTool(client, name, args = {}, { log = null, limit = 4000 } = {}) {
  const result = await client.callTool({ name, arguments: args });
  if (log) log(`- ${name}: ${JSON.stringify(result).slice(0, limit)}`);
  return result;
}

export async function evaluate(client, functionSource, options = {}) {
  return await callTool(client, 'evaluate_script', { function: functionSource }, options);
}

export async function getPageState(client) {
  const result = await evaluate(client, `() => ({
    title: document.title,
    url: location.href,
    text: document.body?.innerText?.slice(0, 12000) || '',
    activeElement: document.activeElement ? {
      tag: document.activeElement.tagName,
      text: document.activeElement.innerText || document.activeElement.value || '',
      aria: document.activeElement.getAttribute('aria-label') || '',
    } : null,
    inputs: [...document.querySelectorAll('input, textarea, [contenteditable="true"]')].slice(0, 30).map((el, index) => ({
      index,
      tag: el.tagName,
      type: el.getAttribute('type') || '',
      aria: el.getAttribute('aria-label') || '',
      placeholder: el.getAttribute('placeholder') || '',
      text: el.value || el.innerText || '',
    })),
    buttons: [...document.querySelectorAll('button, [role="button"], a')].slice(0, 80).map((el, index) => ({
      index,
      tag: el.tagName,
      role: el.getAttribute('role') || '',
      text: (el.innerText || el.getAttribute('aria-label') || el.title || '').trim().slice(0, 160),
      href: el.href || '',
    })),
  })`);
  return extractJsonFromToolText(result);
}

export async function clickByText(client, text, { exact = false } = {}) {
  const needle = String(text).toLowerCase();
  const result = await evaluate(client, `(needle, exact) => {
    const candidates = [...document.querySelectorAll('button, [role="button"], a, input, textarea, [contenteditable="true"]')];
    const hit = candidates.find(el => {
      const s = (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').trim().toLowerCase();
      return exact ? s === needle : s.includes(needle);
    });
    if (!hit) return { ok: false, reason: 'not_found', needle };
    hit.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = hit.getBoundingClientRect();
    hit.click();
    return { ok: true, text: (hit.innerText || hit.value || hit.getAttribute('aria-label') || '').slice(0, 200), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
  }`, { });
  // Chrome MCP passes the source only; wrap runtime args directly to avoid schema drift.
  return await evaluate(client, `() => {
    const needle = ${JSON.stringify(needle)};
    const exact = ${JSON.stringify(exact)};
    const candidates = [...document.querySelectorAll('button, [role="button"], a, input, textarea, [contenteditable="true"]')];
    const hit = candidates.find(el => {
      const s = (el.innerText || el.value || el.getAttribute('aria-label') || el.title || '').trim().toLowerCase();
      return exact ? s === needle : s.includes(needle);
    });
    if (!hit) return { ok: false, reason: 'not_found', needle };
    hit.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = hit.getBoundingClientRect();
    hit.click();
    return { ok: true, text: (hit.innerText || hit.value || hit.getAttribute('aria-label') || '').slice(0, 200), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
  }`);
}

export async function fillFirstInput(client, text) {
  return await evaluate(client, `() => {
    const value = ${JSON.stringify(text)};
    const candidates = [...document.querySelectorAll('textarea, [contenteditable="true"], input[type="text"], input:not([type])')]
      .filter(el => {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return rect.width > 20 && rect.height > 10 && style.visibility !== 'hidden' && style.display !== 'none' && !el.disabled && !el.readOnly;
      });
    const score = (el) => {
      const rect = el.getBoundingClientRect();
      const hint = ((el.placeholder || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.className || '')).toLowerCase();
      let s = 0;
      if (el.tagName === 'TEXTAREA') s += 100;
      if (el.isContentEditable) s += 90;
      if (hint.includes('帮') || hint.includes('message') || hint.includes('chat') || hint.includes('输入')) s += 40;
      if (hint.includes('搜索') || hint.includes('search')) s -= 80;
      s += Math.min(40, rect.width / 20);
      s += Math.min(20, rect.y / 50);
      return s;
    };
    const el = candidates.sort((a, b) => score(b) - score(a))[0];
    if (!el) return { ok: false, reason: 'no_input', candidates: candidates.length };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    el.focus();
    if (el.isContentEditable) {
      document.execCommand('selectAll', false, null);
      document.execCommand('insertText', false, value);
    } else {
      const setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value')?.set;
      if (setter) setter.call(el, value); else el.value = value;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return { ok: true, tag: el.tagName, aria: el.getAttribute('aria-label') || '', placeholder: el.getAttribute('placeholder') || '', score: score(el), valueLength: value.length };
  }`);
}

export async function clickCss(client, selector) {
  return await evaluate(client, `() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return { ok: false, reason: 'not_found', selector: ${JSON.stringify(selector)} };
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const rect = el.getBoundingClientRect();
    el.click();
    return { ok: true, selector: ${JSON.stringify(selector)}, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
  }`);
}

export async function withBrowserAgent(task, options = {}) {
  const chrome = await ensureChrome(options);
  const client = await makeChromeMcpClient(options);
  try {
    return await task({ client, chrome });
  } finally {
    await client.close().catch(() => {});
  }
}
