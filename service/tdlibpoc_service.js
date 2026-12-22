var fs = require('fs');
var spawn = require('child_process').spawn;
var Service = require('webos-service');
var pkgInfo = require('./package.json');
var service = new Service(pkgInfo.name);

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

function textOf(msg) {
  if (!msg || !msg.content) return '';
  var c = msg.content;
  if (c['@type'] === 'messageText' && c.text) return c.text.text || '';
  if (c.caption && c.caption.text) return '[' + c['@type'].replace('message', '') + '] ' + c.caption.text;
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
    text: textOf(msg)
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
