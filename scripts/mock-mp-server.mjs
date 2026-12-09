/**
 * mock-mp-server.mjs — 本地假公众号后台，用来在没有账号的情况下验证上传链路
 *
 * 模拟两个东西：
 *   GET  /mock.html                 后台页面（提供同源环境，让 page.evaluate 能发 fetch）
 *   POST /cgi-bin/uploadimg2cdn     上传接口，返回假 mmbiz 链接
 *
 * 它会把收到的字节数记下来，用来验证「本地图 -> base64 -> Blob -> FormData」这条链没损坏数据。
 *
 * 用法：node src/mock-mp-server.mjs [port]
 * 然后另开一个终端跑 upload-wechat.mjs --mock
 */

import { createServer } from 'http';
import { createHash } from 'crypto';

const port = Number(process.argv[2] || 8899);
const log = [];

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>mock mp</title></head>
<body><h1>Mock 公众号后台</h1><p>用于验证上传链路，不是真实后台。</p></body></html>`;

const server = createServer((req, res) => {
  const u = new URL(req.url, `http://127.0.0.1:${port}`);

  if (req.method === 'GET' && u.pathname === '/mock.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE);
    return;
  }

  if (req.method === 'POST' && u.pathname === '/cgi-bin/uploadimg2cdn') {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const hash = createHash('md5').update(body).digest('hex').slice(0, 16);
      const token = u.searchParams.get('token') || '';

      // 记录一笔，附上收到的字节数，方便核对传输没丢数据
      log.push({ bytes: body.length, hash, token, at: new Date().toISOString() });

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        base_resp: { ret: 0, err_msg: 'ok' },
        url: `https://mmbiz.qpic.cn/mock/${hash}/0?wx_fmt=jpeg`,
        cdn_url: `https://mmbiz.qpic.cn/mock/${hash}/0?wx_fmt=jpeg`,
        content_url: `https://mmbiz.qpic.cn/mock/${hash}/0?wx_fmt=jpeg`,
        file_id: hash,
      }));
    });
    return;
  }

  // 顺便暴露日志，方便自动化断言
  if (req.method === 'GET' && u.pathname === '/__log') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(log, null, 2));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404');
});

server.listen(port, '127.0.0.1', () => {
  console.log(`mock 后台已启动 http://127.0.0.1:${port}/mock.html`);
});
