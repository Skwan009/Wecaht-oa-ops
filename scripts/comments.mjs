#!/usr/bin/env node
/**
 * comments.mjs — 公众号留言拉取、精选与半自动回复工具
 *
 * 架构与 analytics.mjs 同源：复用已登录浏览器会话 + 页内 fetch（不碰官方付费 API），
 * 自动受 deps.mjs 的 Profile 并发锁保护，支持 --account 多公众号隔离。
 *
 * 安全纪律：
 *   - list 为纯只读操作
 *   - elect（精选）与 reply（回复）默认 dry-run 预览，必须显式传入 --confirm 才会真正提交
 *
 * 用法：
 *   node scripts/comments.mjs list [--limit 20] [--unreplied] [--account default] [--headful]
 *   node scripts/comments.mjs elect --content-id <cid> --comment-id <id> [--confirm] [--account default]
 *   node scripts/comments.mjs reply --content-id <cid> --comment-id <id> --content "谢谢反馈！" [--confirm] [--account default]
 */

import { parseArgs, emit, log } from './ops-data.mjs';
import {
  MP_ORIGIN as MP,
  MP_FETCH_SCRIPT as FETCH_SCRIPT,
  withMpSessionPage,
  inspectMpResponse,
} from './lib/mp-session.mjs';

async function withSessionPage(account, headful, fn) {
  return withMpSessionPage({ account, headful }, ({ page, token }) => fn(page, token));
}

export function normalizeCommentItem(raw) {
  return {
    commentId: String(raw.comment_id ?? raw.id ?? ''),
    contentId: String(raw.content_id ?? raw.comment_content_id ?? ''),
    articleTitle: String(raw.title ?? raw.article_title ?? ''),
    nickName: String(raw.nick_name ?? raw.nickname ?? '匿名读者'),
    content: String(raw.content ?? '').trim(),
    isElected: Boolean(raw.is_elected ?? raw.elected ?? raw.status === 1),
    hasReply: Array.isArray(raw.reply?.reply_list)
      ? raw.reply.reply_list.length > 0
      : Boolean(raw.reply_content || raw.has_reply),
    likeNum: Number(raw.like_num ?? raw.elected_like_num ?? 0),
    createTime: raw.create_time
      ? new Date(Number(raw.create_time) * 1000).toISOString().slice(0, 16).replace('T', ' ')
      : '',
  };
}

async function cmdList(opts) {
  const limit = Math.max(1, Number(opts.limit || 20));
  const unrepliedOnly = Boolean(opts.unreplied);
  const account = opts.account || 'default';

  const res = await withSessionPage(account, Boolean(opts.headful), async (page, token) => {
    const url = `${MP}/misc/appmsgcomment?action=list_latest_comment&begin=0&count=${limit}&filtertype=0&day=0&type=2&token=${token}&lang=zh_CN&f=json&ajax=1`;
    return await page.evaluate(FETCH_SCRIPT, { url, method: 'GET' });
  });

  const verdict = inspectMpResponse(res);
  if (!verdict.ok) {
    emit({
      ok: false,
      account,
      sessionExpired: verdict.sessionExpired,
      error: verdict.reason,
      next: verdict.sessionExpired
        ? `请重新扫码登录：node scripts/cli.mjs login${account !== 'default' ? ` --account ${account}` : ''}`
        : undefined,
      rawHint: { status: res.status, ret: verdict.ret, head: res.head },
    }, 1);
    return;
  }

  const list =
    res.json?.comment_list?.comment ||
    res.json?.comment ||
    res.json?.list ||
    [];
  let items = Array.isArray(list) ? list.map(normalizeCommentItem) : [];
  if (unrepliedOnly) items = items.filter((x) => !x.hasReply);

  emit({
    ok: true,
    account,
    totalFetched: Array.isArray(list) ? list.length : 0,
    returned: items.length,
    unrepliedCount: items.filter((x) => !x.hasReply).length,
    items,
  }, 0);
}

async function cmdElect(opts) {
  const cid = opts['content-id'];
  const id = opts['comment-id'];
  if (!cid || !id) {
    emit({ ok: false, error: '必须同时提供 --content-id 与 --comment-id' }, 1);
    return;
  }
  if (!opts.confirm) {
    emit({
      ok: true,
      dryRun: true,
      action: 'elect',
      contentId: cid,
      commentId: id,
      message: '预览模式未提交。确认要精选该留言请追加 --confirm',
    });
    return;
  }
  const account = opts.account || 'default';
  const res = await withSessionPage(account, Boolean(opts.headful), async (page, token) => {
    const url = `${MP}/misc/appmsgcomment?action=elect_comment&token=${token}&lang=zh_CN&f=json&ajax=1`;
    const body = new URLSearchParams({
      content_id: String(cid),
      comment_id: String(id),
      is_elected: '1',
    }).toString();
    return await page.evaluate(FETCH_SCRIPT, { url, method: 'POST', body });
  });
  const ok = res.status === 200 && (res.json?.base_resp?.ret === 0 || res.json?.ret === 0);
  emit({ ok, action: 'elect', contentId: cid, commentId: id, response: res.json || res.head }, ok ? 0 : 1);
}

async function cmdReply(opts) {
  const cid = opts['content-id'];
  const id = opts['comment-id'];
  const content = String(opts.content || '').trim();
  if (!cid || !id || !content) {
    emit({ ok: false, error: '必须提供 --content-id、--comment-id 与 --content' }, 1);
    return;
  }
  if (content.length > 600) {
    emit({ ok: false, error: `回复内容过长（${content.length}/600 字）` }, 1);
    return;
  }
  if (!opts.confirm) {
    emit({
      ok: true,
      dryRun: true,
      action: 'reply',
      contentId: cid,
      commentId: id,
      content,
      message: '预览模式未发送。确认要回复该留言请追加 --confirm',
    });
    return;
  }
  const account = opts.account || 'default';
  const res = await withSessionPage(account, Boolean(opts.headful), async (page, token) => {
    const url = `${MP}/misc/appmsgcomment?action=reply_comment&token=${token}&lang=zh_CN&f=json&ajax=1`;
    const body = new URLSearchParams({
      content_id: String(cid),
      comment_id: String(id),
      content,
    }).toString();
    return await page.evaluate(FETCH_SCRIPT, { url, method: 'POST', body });
  });
  const ok = res.status === 200 && (res.json?.base_resp?.ret === 0 || res.json?.ret === 0);
  emit({ ok, action: 'reply', contentId: cid, commentId: id, content, response: res.json || res.head }, ok ? 0 : 1);
}

const isDirect = process.argv[1] && process.argv[1].endsWith('comments.mjs');
if (isDirect) {
  const argv = process.argv.slice(2);
  const sub = argv[0];
  const opts = parseArgs(argv.slice(1), { unreplied: 'bool', confirm: 'bool', headful: 'bool' });
  try {
    switch (sub) {
      case 'list':
        await cmdList(opts);
        break;
      case 'elect':
        await cmdElect(opts);
        break;
      case 'reply':
        await cmdReply(opts);
        break;
      default:
        emit({
          ok: false,
          error: '未知子命令',
          usage: [
            'node scripts/comments.mjs list [--limit 20] [--unreplied] [--account default]',
            'node scripts/comments.mjs elect --content-id <cid> --comment-id <id> [--confirm]',
            'node scripts/comments.mjs reply --content-id <cid> --comment-id <id> --content "回复" [--confirm]',
          ],
        }, 1);
    }
  } catch (e) {
    log('comments 执行失败：', e.message);
    emit({ ok: false, error: e.message }, 1);
  }
}
