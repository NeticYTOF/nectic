import { T, define, resource } from './common.js';

// A file is supplied as bytes, never as a server path or caller-supplied URL.
const base64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

async function upload({ args, client, checkOwner, fetchImpl }) {
  const { channel, filename, content_base64, title, thread_ts } = args;
  const bytes = Buffer.from(content_base64, 'base64');
  let owner = checkOwner();
  if (!owner.ok) return { ok: false, error: owner.error.code };
  const ticket = await client.files.getUploadURLExternal({ filename, length: bytes.length });
  if (ticket?.ok !== true) return { ok: false, error: ticket?.error };
  let url;
  try { url = new URL(ticket.upload_url); } catch { return { ok: false, error: 'invalid_upload_ticket' }; }
  if (url.origin !== 'https://files.slack.com' || url.username || url.password ||
      !url.pathname.startsWith('/upload/') || typeof ticket.file_id !== 'string' || !ticket.file_id) {
    return { ok: false, error: 'invalid_upload_ticket' };
  }
  owner = checkOwner();
  if (!owner.ok) return { ok: false, error: owner.error.code };
  const transfer = await fetchImpl(url, {
    method: 'POST', body: bytes, redirect: 'error', signal: AbortSignal.timeout(20000),
    headers: { 'content-type': 'application/octet-stream' }
  });
  await transfer.body?.cancel();
  if (transfer.status !== 200) return { ok: false, error: 'upload_transfer_failed' };
  owner = checkOwner();
  if (!owner.ok) return { ok: false, error: owner.error.code };
  return client.files.completeUploadExternal({
    channel_id: channel, files: [{ id: ticket.file_id, title: title ?? filename }],
    ...(thread_ts ? { thread_ts } : {})
  });
}

export const files = resource('files', [
  define('files_upload', ['files', 'upload'], {
    channel: T.STRING, filename: T.STRING, content_base64: T.STRING
  }, { title: T.STRING, thread_ts: T.STRING }, {
    custom: (args) => {
      if (!args.filename.trim() || args.filename.length > 255 || /[\x00-\x1f/\\]/.test(args.filename)) return 'Invalid filename';
      if (!args.content_base64 || !base64.test(args.content_base64)) return 'File contents must be non-empty base64';
      if (!args.channel.trim() || (args.thread_ts !== undefined && !/^\d+\.\d+$/.test(args.thread_ts))) return 'Invalid channel or thread';
    },
    execute: upload
  }),
  define('files_list', ['files', 'list'], {}, {
    channel: T.STRING, user: T.STRING, ts_from: T.STRING, ts_to: T.STRING,
    types: T.STRING, filter: T.STRING, count: T.INT, page: T.INT,
    show_files_hidden_by_limit: T.BOOL
  }),
  define('files_info', ['files', 'info'], { file: T.STRING }, {
    count: T.INT, page: T.INT, cursor: T.STRING, limit: T.INT
  }),
  define('files_delete', ['files', 'delete'], { file: T.STRING }),
  define('files_comments_add', ['files', 'comments', 'add'], {
    file: T.STRING, comment: T.STRING
  }, {}, { unsupported: 'Slack retired file comment creation; use a thread reply instead' }),
  define('files_comments_edit', ['files', 'comments', 'edit'], {
    file: T.STRING, id: T.STRING, comment: T.STRING
  }, {}, { unsupported: 'Slack retired file comment editing' }),
  define('files_comments_delete', ['files', 'comments', 'delete'], {
    file: T.STRING, id: T.STRING
  })
]);
