var fs = require('fs');
var http = require('http');
var path = require('path');
var spawn = require('child_process').spawn;
var Service = require('webos-service');
var pkgInfo = require('./package.json');
var service = new Service(pkgInfo.name);
var MEDIA_PORT = 17532;
var mediaServer = null;

var SERVICE_DIR = '/media/developer/apps/usr/palm/services/com.juanan.tdlibpoc.service';
var DB_DIR = SERVICE_DIR + '/tddb';
var CREDENTIALS_PATHS = [
  DB_DIR + '/credentials.json',
  SERVICE_DIR + '/credentials.json',
  '/tmp/tdlibpoc/credentials.json'
];
var BRIDGE_PATH = SERVICE_DIR + '/bin/tdbridge';

var child = null;
var buffer = '';
var lastStart = 0;
var reqSeq = 1;
var pending = {};
var state = {
  status: 'idle',
  auth: '',
  link: '',
  error: ''
};

function resetState(status) {
  state.status = status || 'idle';
  state.auth = '';
  state.link = '';
  state.error = '';
}

function stopChild() {
  if (child !== null) {
    try { child.stdin.end(); } catch (e) {}
    try { child.kill(); } catch (e) {}
    child = null;
  }
}

function ensureDir(dir) {
  var parts = dir.split('/');
  var current = '';
  for (var i = 1; i < parts.length; i++) {
    current += '/' + parts[i];
    if (parts[i] && !fs.existsSync(current)) {
      fs.mkdirSync(current, 0755);
    }
  }
}

function readCredentialsFile() {
  for (var i = 0; i < CREDENTIALS_PATHS.length; i++) {
    try {
      var raw = fs.readFileSync(CREDENTIALS_PATHS[i], 'utf8');
      if (i > 0) {
        try { fs.writeFileSync(CREDENTIALS_PATHS[0], raw, {mode: parseInt('0600', 8)}); } catch (e) {}
      }
      return raw;
    } catch (e) {}
  }
  var readError = new Error('read');
  readError.code = 21;
  throw readError;
}

function loadCredentials() {
  var raw = readCredentialsFile();
  var creds;
  try {
    creds = JSON.parse(raw);
  } catch (e) {
    var parseError = new Error('parse');
    parseError.code = 22;
    throw parseError;
  }
  var id = String(creds.apiId);
  if (!/^[1-9][0-9]{0,9}$/.test(id)) {
    var idError = new Error('apiId');
    idError.code = 23;
    throw idError;
  }
  if (!/^[0-9a-f]{32}$/.test(creds.apiHash)) {
    var hashError = new Error('apiHash');
    hashError.code = 24;
    throw hashError;
  }
  return {apiId: parseInt(id, 10), apiHash: creds.apiHash};
}

function sendRequest(request) {
  if (child === null || child.stdin === null) {
    return false;
  }
  child.stdin.write(JSON.stringify(request) + '\n');
  return true;
}

function nextExtra(prefix) {
  reqSeq += 1;
  return prefix + ':' + reqSeq;
}

function safeParse(line) {
  return JSON.parse(line.replace(/([\[:,]\s*)(-?\d{16,})(?=[\s,\}\]])/g, '$1"$2"'));
}

function isIntString(v) {
  return /^-?\d{1,20}$/.test(String(v));
}

function request(request, timeoutMs, cb) {
  var extra = request['@extra'] || nextExtra('r');
  request['@extra'] = extra;
  pending[extra] = {cb: cb, timer: setTimeout(function() {
    delete pending[extra];
    cb({ok: false, error: 'timeout'});
  }, timeoutMs || 8000)};
  if (!sendRequest(request)) {
    clearTimeout(pending[extra].timer);
    delete pending[extra];
    cb({ok: false, error: 'bridge unavailable'});
  }
}

function requestRaw(json, extra, timeoutMs, cb) {
  pending[extra] = {cb: cb, timer: setTimeout(function() {
    delete pending[extra];
    cb({ok: false, error: 'timeout'});
  }, timeoutMs || 8000)};
  if (child === null || child.stdin === null) {
    clearTimeout(pending[extra].timer);
    delete pending[extra];
    cb({ok: false, error: 'bridge unavailable'});
    return;
  }
  child.stdin.write(json + '\n');
}

function handleLine(line) {
  var event;
  try {
    event = safeParse(line);
  } catch (e) {
    return;
  }
  var extra = event['@extra'];
  if (extra && pending[extra]) {
    var p = pending[extra];
    delete pending[extra];
    clearTimeout(p.timer);
    if (event['@type'] === 'error') {
      p.cb({ok: false, error: event.message || 'error', code: event.code || 0});
    } else {
      p.cb({ok: true, data: event});
    }
  }
  var auth = event.authorization_state;
  if (auth && auth['@type']) {
    state.auth = auth['@type'];
    if (auth['@type'] === 'authorizationStateWaitOtherDeviceConfirmation') {
      state.link = auth.link || '';
      state.status = 'waiting_for_confirmation';
    } else if (auth['@type'] === 'authorizationStateReady') {
      state.status = 'ready';
      state.link = '';
    } else if (auth['@type'] === 'authorizationStateWaitPassword') {
      state.status = 'wait_password';
    } else if (auth['@type'] === 'authorizationStateWaitPhoneNumber') {
      state.status = 'wait_phone';
    } else if (auth['@type'] === 'authorizationStateClosed') {
      stopChild();
      resetState('logged_out');
    }
  }
  if (event['@type'] === 'ok' && event['@extra'] === 'logout') {
    stopChild();
    resetState('logged_out');
  }
  if (event['@type'] === 'error' && event.message && !extra) {
    state.error = String(event.message).slice(0, 200);
  }
}

function respondError(message, code) {
  return {
    returnValue: false,
    errorText: message,
    errorCode: code
  };
}

function ensureReady(message) {
  if (child === null || state.status !== 'ready') {
    message.respond(respondError('Not ready', 409));
    return false;
  }
  return true;
}

function ensureMediaServer() {
  if (mediaServer) return;
  mediaServer = http.createServer(function(req, res) {
    try {
      var u = req.url || '';
      var m = /^\/media\?file_id=(\d+)$/.exec(u);
      if (!m) { res.statusCode = 404; res.end('not found'); return; }
      var fileId = parseInt(m[1], 10);
      request({'@type':'getFile','file_id': fileId}, 5000, function(r) {
        if (!r.ok || !r.data || !r.data.local) { res.statusCode = 404; res.end('not found'); return; }
        var local = r.data.local;
        var p = local.path || '';
        var done = !!local.is_downloading_completed;
        if (!done || !p) { res.statusCode = 404; res.end('not ready'); return; }
        var base = path.resolve(DB_DIR);
        var full = path.resolve(p);
        if (full.indexOf(base + path.sep) !== 0 && full !== base) { res.statusCode = 403; res.end('forbidden'); return; }
        fs.stat(full, function(err, st) {
          if (err || !st.isFile()) { res.statusCode = 404; res.end('not found'); return; }
          var total = st.size;
          var ext = (path.extname(full) || '').toLowerCase();
          var type = 'application/octet-stream';
          if (ext === '.jpg' || ext === '.jpeg') type = 'image/jpeg';
          else if (ext === '.png') type = 'image/png';
          else if (ext === '.webp') type = 'image/webp';
          else if (ext === '.gif') type = 'image/gif';
          else if (ext === '.mp4' || ext === '.m4v') type = 'video/mp4';
          else if (ext === '.mov') type = 'video/quicktime';
          else if (ext === '.webm') type = 'video/webm';
          var range = req.headers && req.headers.range;
          if (range && /^bytes=/.test(String(range))) {
            var parts = String(range).replace(/bytes=/, '').split('-');
            var start = parseInt(parts[0], 10);
            var end = parts[1] ? parseInt(parts[1], 10) : total - 1;
            if (isNaN(start)) start = 0;
            if (isNaN(end) || end >= total) end = total - 1;
            if (start > end || start >= total) {
              res.statusCode = 416; res.setHeader('Content-Range', 'bytes */' + total); res.end(); return;
            }
            res.statusCode = 206;
            res.setHeader('Content-Type', type);
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + total);
            res.setHeader('Content-Length', String(end - start + 1));
            if (req.method === 'HEAD') { res.end(); return; }
            fs.createReadStream(full, {start: start, end: end}).pipe(res);
          } else {
            res.statusCode = 200;
            res.setHeader('Content-Type', type);
            res.setHeader('Accept-Ranges', 'bytes');
            res.setHeader('Content-Length', String(total));
            if (req.method === 'HEAD') { res.end(); return; }
            fs.createReadStream(full).pipe(res);
          }
        });
      });
    } catch (e) {
      try { res.statusCode = 500; res.end('error'); } catch (e2) {}
    }
  });
  mediaServer.listen(MEDIA_PORT, '127.0.0.1');
}

function waitForFile(fileId, cb, tries) {
  var n = typeof tries === 'number' ? tries : 40;
  request({'@type':'getFile','file_id': fileId}, 5000, function(r) {
    if (!r.ok || !r.data) { cb({ok:false, error:'getFile failed'}); return; }
    var local = r.data.local || {};
    if (local.is_downloading_completed && local.path) { cb({ok:true, path: local.path}); return; }
    if (n <= 0) { cb({ok:false, error:'timeout'}); return; }
    setTimeout(function() { waitForFile(fileId, cb, n - 1); }, 500);
  });
}

function pickPhotoFile(photo) {
  if (!photo || !photo.sizes || !photo.sizes.length) return null;
  var best = photo.sizes[photo.sizes.length - 1];
  for (var i = 0; i < photo.sizes.length; i++) {
    var s = photo.sizes[i];
    if (s.type === 'y' || s.type === 'x' || s.type === 'w') { best = s; break; }
  }
  return best && best.photo ? best.photo : (photo.sizes[photo.sizes.length - 1].photo || null);
}

function fileInfo(f) {
  if (!f) return null;
  return {id: f.id, size: f.expected_size || f.size || 0, local_path: (f.local && f.local.path) || '', completed: !!(f.local && f.local.is_downloading_completed)};
}

function miniOf(c) {
  var m = c && (c.photo && c.photo.minithumbnail || c.video && c.video.minithumbnail || c.animation && c.animation.minithumbnail || c.document && c.document.minithumbnail);
  return (m && m.data) ? m.data : '';
}

function mediaOf(msg) {
  var c = msg && msg.content;
  if (!c) return null;
  var mini = miniOf(c);
  if (c['@type'] === 'messagePhoto') {
    var pf = pickPhotoFile(c.photo);
    return pf ? {kind:'photo', file: fileInfo(pf), minithumbnail: mini} : null;
  }
  if (c['@type'] === 'messageVideo' && c.video) {
    return {kind:'video', file: fileInfo(c.video.video), mime: c.video.mime_type || 'video/mp4', minithumbnail: mini, w: c.video.width || 0, h: c.video.height || 0};
  }
  if (c['@type'] === 'messageAnimation' && c.animation) {
    return {kind:'video', file: fileInfo(c.animation.animation), mime: c.animation.mime_type || 'video/mp4', minithumbnail: mini, w: c.animation.width || 0, h: c.animation.height || 0};
  }
  return null;
}

function captionOf(msg) {
  if (!msg || !msg.content) return '';
  var c = msg.content;
  if (c['@type'] === 'messageText' && c.text) return c.text.text || '';
  if (c.caption && c.caption.text) return c.caption.text || '';
  return '';
}

function textOf(msg) {
  var cap = captionOf(msg);
  if (cap) return cap;
  var c = msg && msg.content;
  if (!c) return '';
  if (c['@type'] === 'messagePhoto') return '[Foto]';
  if (c['@type'] === 'messageVideo') return '[Video]';
  if (c['@type'] === 'messageAnimation') return '[Animación]';
  return '[' + (c['@type'] || 'message').replace('message', '') + ']';
}

function mapChat(chat) {
  var last = '';
  var date = 0;
  if (chat.last_message) {
    last = textOf(chat.last_message);
    date = chat.last_message.date || 0;
  }
  return {
    id: chat.id,
    title: chat.title || 'Chat',
    unread: chat.unread_count || 0,
    last: last,
    date: date
  };
}

function mapMessage(msg) {
  return {
    id: msg.id,
    date: msg.date || 0,
    is_outgoing: !!msg.is_outgoing,
    text: captionOf(msg),
    media: mediaOf(msg)
  };
}

service.register('start', function(message) {
  if (child !== null && state.status !== 'logged_out' && state.status !== 'stopped' && state.status !== 'idle') {
    message.respond({
      returnValue: true,
      status: state.status,
      alreadyRunning: true
    });
    return;
  }
  if (child !== null) {
    stopChild();
  }

  var now = Date.now();
  if (now - lastStart < 2000) {
    message.respond(respondError('Too many requests', 429));
    return;
  }
  lastStart = now;

  var creds;
  try {
    creds = loadCredentials();
  } catch (e) {
    message.respond(respondError('Configuration unavailable', e.code || 2));
    return;
  }

  if (!fs.existsSync(BRIDGE_PATH)) {
    message.respond(respondError('Bridge unavailable', 3));
    return;
  }

  ensureDir(DB_DIR);
  ensureDir(DB_DIR + '/files');

  var env = {};
  for (var key in process.env) {
    if (process.env.hasOwnProperty(key)) {
      env[key] = process.env[key];
    }
  }
  env.TD_VERBOSITY = '0';

  state = {
    status: 'connecting',
    auth: '',
    link: '',
    error: ''
  };
  buffer = '';

  try {
    child = spawn(BRIDGE_PATH, [], {cwd: DB_DIR, env: env});
  } catch (e) {
    child = null;
    message.respond(respondError('Unable to start bridge', 4));
    return;
  }

  child.stdout.on('data', function(data) {
    buffer += data.toString();
    var lines = buffer.split('\n');
    buffer = lines.pop();
    for (var i = 0; i < lines.length; i++) {
      if (lines[i]) {
        handleLine(lines[i]);
      }
    }
  });

  child.on('exit', function() {
    child = null;
    if (state.status !== 'stopped') {
      state.status = 'stopped';
    }
  });

  sendRequest({
    '@type': 'setTdlibParameters',
    use_test_dc: false,
    database_directory: DB_DIR,
    files_directory: DB_DIR + '/files',
    database_encryption_key: '',
    use_file_database: true,
    use_chat_info_database: true,
    use_message_database: true,
    use_secret_chats: false,
    api_id: creds.apiId,
    api_hash: creds.apiHash,
    system_language_code: 'es',
    device_model: 'webOS TV',
    system_version: '4.10.0',
    application_version: '0.1',
    '@extra': 'init'
  });
  sendRequest({'@type': 'getAuthorizationState', '@extra': 'auth'});
  sendRequest({'@type': 'requestQrCodeAuthentication', other_user_ids: [], '@extra': 'qr'});

  message.respond({
    returnValue: true,
    status: state.status
  });
});

service.register('getState', function(message) {
  message.respond({
    returnValue: true,
    status: state.status,
    auth: state.auth,
    link: state.link,
    error: state.error
  });
});

service.register('logout', function(message) {
  if (child === null) {
    resetState('logged_out');
    message.respond({returnValue: true, status: state.status});
    return;
  }
  sendRequest({'@type': 'logOut', '@extra': 'logout'});
  state.status = 'logging_out';
  state.link = '';
  message.respond({returnValue: true, status: state.status});
});

service.register('getChats', function(message) {
  if (!ensureReady(message)) return;
  request({'@type':'loadChats','chat_list':{'@type':'chatListMain'},'limit':20}, 8000, function() {
    request({'@type':'getChats','chat_list':{'@type':'chatListMain'},'limit':30}, 8000, function(r) {
      if (!r.ok) { message.respond(respondError('Unable to load chats', 5)); return; }
      var ids = (r.data.chat_ids || []).slice(0, 30);
      var out = [];
      var i = 0;
      function next() {
        if (i >= ids.length) { message.respond({returnValue:true, chats: out}); return; }
        var id = String(ids[i++]);
        if (!isIntString(id)) { next(); return; }
        var extra = nextExtra('chat');
        var json = '{"@type":"getChat","chat_id":' + id + ',"@extra":"' + extra + '"}';
        requestRaw(json, extra, 5000, function(cr) {
          if (cr.ok && cr.data) out.push(mapChat(cr.data));
          next();
        });
      }
      next();
    });
  });
});

service.register('getChatHistory', function(message) {
  if (!ensureReady(message)) return;
  var chatId = String(message.payload && message.payload.chat_id || '');
  var fromId = String((message.payload && message.payload.from_message_id) || '0');
  if (!isIntString(chatId) || !isIntString(fromId)) { message.respond(respondError('chat_id required', 400)); return; }
  var extra = nextExtra('hist');
  var json = '{"@type":"getChatHistory","chat_id":' + chatId + ',"from_message_id":' + fromId + ',"offset":0,"limit":30,"only_local":false,"@extra":"' + extra + '"}';
  requestRaw(json, extra, 10000, function(r) {
    if (!r.ok) { message.respond(respondError('Unable to load messages', 6)); return; }
    var msgs = (r.data.messages || []).map(mapMessage).reverse();
    message.respond({returnValue:true, messages: msgs});
  });
});

service.register('sendMessage', function(message) {
  if (!ensureReady(message)) return;
  var chatId = String(message.payload && message.payload.chat_id || '');
  var text = String(message.payload && message.payload.text || '').trim();
  if (!isIntString(chatId) || !text) { message.respond(respondError('bad request', 400)); return; }
  if (text.length > 4000) text = text.slice(0, 4000);
  var extra = nextExtra('send');
  var safeText = JSON.stringify(text);
  var json = '{"@type":"sendMessage","chat_id":' + chatId + ',"message_thread_id":0,"reply_to":null,"options":null,"reply_markup":null,"input_message_content":{"@type":"inputMessageText","text":{"@type":"formattedText","text":' + safeText + ',"entities":[]},"link_preview_options":null,"clear_draft":false},"@extra":"' + extra + '"}';
  requestRaw(json, extra, 10000, function(r) {
    if (!r.ok) { message.respond(respondError('Unable to send', 7)); return; }
    message.respond({returnValue:true, message: mapMessage(r.data)});
  });
});

service.register('getMedia', function(message) {
  if (!ensureReady(message)) return;
  var fileId = parseInt(message.payload && message.payload.file_id, 10);
  if (!fileId || fileId < 1) { message.respond(respondError('bad request', 400)); return; }
  ensureMediaServer();
  request({'@type':'downloadFile','file_id': fileId,'priority':1,'offset':0,'limit':0,'synchronous':false}, 10000, function(r) {
    if (!r.ok) { message.respond(respondError('download failed', 8)); return; }
    waitForFile(fileId, function(w) {
      if (!w.ok) { message.respond(respondError('media not ready', 9)); return; }
      message.respond({returnValue:true, url: 'http://127.0.0.1:' + MEDIA_PORT + '/media?file_id=' + fileId});
    }, 60);
  });
});

service.register('stop', function(message) {
  if (child !== null) {
    child.kill();
    child = null;
  }
  state.status = 'stopped';
  message.respond({
    returnValue: true,
    status: state.status
  });
});
