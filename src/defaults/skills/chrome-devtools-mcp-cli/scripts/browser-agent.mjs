#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { ensureChrome, makeChromeMcpClient, callTool, evaluate, getPageState, fillFirstInput, clickByText, clickCss, sleep, extractJsonFromToolText, toolText } from '../lib/chrome-mcp-client.mjs';
import { findUploadTarget } from '../lib/upload-target.mjs';

const usage = `Usage:
  browser-agent.mjs state
  browser-agent.mjs open <url>
  browser-agent.mjs snapshot
  browser-agent.mjs eval <js-function-source>
  browser-agent.mjs fill <text>
  browser-agent.mjs click-text <text>
  browser-agent.mjs click-css <selector>
  browser-agent.mjs press <key>
  browser-agent.mjs upload <file-path> <exact-accessible-name>
  browser-agent.mjs run-json <json-file>

The upload command only selects the file. It never submits the surrounding form.
`;

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log(usage);
    return;
  }

  let uploadFilePath = null;
  let uploadAccessibleName = null;
  if (cmd === 'upload') {
    uploadFilePath = path.resolve(args[0] || '');
    uploadAccessibleName = args.slice(1).join(' ').trim();
    if (!args[0] || !uploadAccessibleName) {
      throw new Error('usage: browser-agent.mjs upload <file-path> <exact-accessible-name>');
    }
    const stat = fs.statSync(uploadFilePath, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw new Error(`upload file does not exist: ${uploadFilePath}`);
  }

  const chrome = await ensureChrome();
  const client = await makeChromeMcpClient({ name: 'kilo-generic-browser-agent' });
  try {
    const out = { chrome };
    if (cmd === 'state') out.state = await getPageState(client);
    else if (cmd === 'open') out.result = await callTool(client, 'navigate_page', { url: args[0] });
    else if (cmd === 'snapshot') out.result = await callTool(client, 'take_snapshot');
    else if (cmd === 'eval') out.result = extractJsonFromToolText(await evaluate(client, args.join(' '))) ?? await evaluate(client, args.join(' '));
    else if (cmd === 'fill') out.result = await fillFirstInput(client, args.join(' '));
    else if (cmd === 'click-text') out.result = await clickByText(client, args.join(' '));
    else if (cmd === 'click-css') out.result = await clickCss(client, args.join(' '));
    else if (cmd === 'press') out.result = await callTool(client, 'press_key', { key: args.join(' ') });
    else if (cmd === 'upload') {
      const snapshot = await callTool(client, 'take_snapshot');
      const target = findUploadTarget(toolText(snapshot), uploadAccessibleName);
      const result = await callTool(client, 'upload_file', {
        uid: target.uid,
        filePath: uploadFilePath,
      });
      if (result?.isError) throw new Error(`upload_file failed: ${toolText(result)}`);
      out.upload = { filePath: uploadFilePath, target, result };
    } else if (cmd === 'run-json') {
      const steps = JSON.parse(fs.readFileSync(args[0], 'utf-8'));
      out.steps = [];
      for (const step of steps) {
        if (step.sleep) await sleep(step.sleep);
        if (step.open) out.steps.push(await callTool(client, 'navigate_page', { url: step.open }));
        if (step.fill) out.steps.push(await fillFirstInput(client, step.fill));
        if (step.clickText) out.steps.push(await clickByText(client, step.clickText));
        if (step.clickCss) out.steps.push(await clickCss(client, step.clickCss));
        if (step.press) out.steps.push(await callTool(client, 'press_key', { key: step.press }));
        if (step.eval) out.steps.push(extractJsonFromToolText(await evaluate(client, step.eval)));
        if (step.snapshot) out.steps.push(await callTool(client, 'take_snapshot'));
      }
    } else throw new Error(`unknown command: ${cmd}`);
    console.log(JSON.stringify(out, null, 2));
  } finally {
    await client.close().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
