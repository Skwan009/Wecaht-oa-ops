/**
 * registration.mjs — 判断本 Skill 能不能被模型自动调用
 *
 * 抽成独立模块有两个原因：
 *   1. doctor.mjs 顶层会跑完体检再退出，import 它等于把整个体检跑一遍
 *   2. 这段逻辑纯输入纯输出，好测
 *
 * DSH 的规则（从 app.asar 里的 skill-filesystem provider 读出来的）：
 *   · 只扫 ~/.dsh/skills/ 下的子目录，每个子目录要有 SKILL.md
 *   · 调用策略写在 SKILL.md 的 front-matter 里：
 *       disable-model-invocation: true  → 模型看不见它
 *       user-invocable: false           → 只能由模型调，不能人工敲 /name
 *   · front-matter 里出现旧字段名（disableModelInvocation / modelInvocable /
 *     userInvocable）会让 DSH **整个忽略这个 skill**，只在日志里 warn 一句
 */

import { existsSync, readFileSync } from 'fs';
import { join } from 'path';

/** front-matter 里这几个字段名 DSH 不认，写了就等于把整个 skill 作废 */
export const LEGACY_INVOCATION_KEYS = ['disableModelInvocation', 'modelInvocable', 'userInvocable'];

/**
 * @param {object} opts
 * @param {Record<string,string>} opts.frontmatter  SKILL.md 的 front-matter（扁平键值）
 * @param {string} opts.skillName                    skill 名（目录名要一致）
 * @param {string} opts.dshSkillsDir                 DSH 的 skill 根目录
 * @param {string} [opts.wbHome]                     workbuddy 旧版配置根，只用来提示
 * @param {string} [opts.skillRoot]                  本 Skill 实际所在目录，用于给 mklink 命令
 * @returns {{ status: 'ok'|'warn'|'fail', reason: string, lines: Array<{level: string, msg: string}> }}
 */
export function judgeRegistration({ frontmatter = {}, skillName, dshSkillsDir, wbHome, skillRoot }) {
  const lines = [];
  const installed = join(dshSkillsDir, skillName);

  if (!existsSync(join(installed, 'SKILL.md'))) {
    lines.push({ level: 'fail', msg: `${installed} 里没有 SKILL.md，模型看不到这个 Skill` });
    lines.push({ level: 'info', msg: 'DSH 只扫 ~/.dsh/skills/，放别处不会被加载' });
    if (skillRoot) {
      lines.push({ level: 'info', msg: `建个目录联接即可：mklink /J "${installed}" "${skillRoot}"` });
    }
    return { status: 'fail', reason: '不在 DSH 的 skill 目录', lines };
  }
  lines.push({ level: 'ok', msg: `已装在 ${installed}` });

  const legacy = LEGACY_INVOCATION_KEYS.filter((k) => Object.hasOwn(frontmatter, k));
  if (legacy.length) {
    lines.push({ level: 'fail', msg: `front-matter 用了旧字段名：${legacy.join('、')}` });
    lines.push({ level: 'info', msg: 'DSH 会因此整个忽略本 Skill。改成 disable-model-invocation / user-invocable' });
    return { status: 'fail', reason: 'front-matter 旧字段名', lines };
  }

  if (/^(true|1|yes|on)$/i.test(frontmatter['disable-model-invocation'] || '')) {
    lines.push({ level: 'fail', msg: 'front-matter 写了 disable-model-invocation: true' });
    lines.push({ level: 'info', msg: `删掉这一行，否则只有人工敲 /${skillName} 才触发` });
    return { status: 'fail', reason: '被 front-matter 禁止模型调用', lines };
  }
  lines.push({ level: 'ok', msg: 'front-matter 允许模型调用' });

  let status = 'ok';
  if (/^(false|0|no|off)$/i.test(frontmatter['user-invocable'] || '')) {
    lines.push({ level: 'warn', msg: `front-matter 写了 user-invocable: false，人工敲 /${skillName} 不会触发` });
    status = 'warn';
  }

  // workbuddy（旧版）另有自己的开关，不影响 DSH，但同名目录被两边共用时值得提一句
  if (wbHome) {
    const wbSettings = join(wbHome, 'settings.json');
    if (existsSync(wbSettings)) {
      try {
        const s = JSON.parse(readFileSync(wbSettings, 'utf-8'));
        if ((s?.skillOverrides || {})[skillName] === 'user-invocable-only') {
          lines.push({ level: 'info', msg: 'workbuddy 的 settings.json 仍把它设成手动调用（只影响 workbuddy，不影响 DSH）' });
        }
      } catch { /* 读不动就算了，跟 DSH 无关 */ }
    }
  }

  return { status, reason: '就绪', lines };
}
