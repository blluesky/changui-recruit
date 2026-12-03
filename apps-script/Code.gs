/**
 * 창의미래교육 구인 - 저장 서버 (Google Apps Script)
 * 화면은 깃허브 페이지가 보여주고, 공고와 신청서는 여기서 구글 드라이브에 저장합니다.
 */
const TZ = 'Asia/Seoul';
const MAX_FILE = 10 * 1024 * 1024; // 10MB
const TYPES = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  hwp: 'application/x-hwp',
  hwpx: 'application/hwp+zip',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png'
};
const JOB_COLS = ['id', 'title', 'place', 'work', 'pay', 'count', 'deadline', 'detail', 'status', 'created', 'folderId'];
const APP_COLS = ['id', 'created', 'jobId', 'jobTitle', 'name', 'phone', 'fileName', 'fileId', 'status', 'memo'];
const JOB_HEAD = ['공고ID', '제목', '근무지', '근무시간', '급여', '모집인원', '마감일', '상세내용', '상태', '등록일', '폴더ID'];
const APP_HEAD = ['신청ID', '신청일시', '공고ID', '공고제목', '이름', '전화번호', '이력서파일', '파일ID', '상태', '메모'];
const JOB_STATUS = ['공개', '비공개', '마감'];
const APP_STATUS = ['신규', '연락완료', '합격', '불합격'];

/* ───────── 최초 1회 실행 ───────── */
// 이미 설치돼 있으면 아무것도 바꾸지 않습니다.
// 비밀번호를 잊었을 때: 프로젝트 설정 > 스크립트 속성에서 ADMIN_HASH 를 지우고 다시 실행하세요.
function setup() {
  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('FOLDER_ID')) {
    const root = DriveApp.createFolder('구인신청 서류함');
    const ss = SpreadsheetApp.create('구인신청 목록');
    const jobs = ss.getSheets()[0].setName('공고');
    const apps = ss.insertSheet('신청자');
    jobs.getRange(1, 1, 1, JOB_HEAD.length).setValues([JOB_HEAD]);
    apps.getRange(1, 1, 1, APP_HEAD.length).setValues([APP_HEAD]);
    jobs.setFrozenRows(1);
    apps.setFrozenRows(1);
    DriveApp.getFileById(ss.getId()).moveTo(root);
    p.setProperties({ FOLDER_ID: root.getId(), SHEET_ID: ss.getId() });
  }
  if (!p.getProperty('ADMIN_HASH')) {
    const pw = Utilities.getUuid().replace(/-/g, '').slice(0, 14);
    savePassword_(pw);
    Logger.log('관리자 비밀번호: ' + pw + '  (로그인 후 바꾸세요)');
  } else {
    Logger.log('이미 설치되어 있습니다.');
  }
}

/* ───────── 홈페이지와 연결 ───────── */
// 화면은 깃허브 페이지에 있고, 여기는 저장만 맡습니다.
function doGet() {
  return json_({ ok: true, data: '구인신청 서버가 켜져 있습니다.' });
}

// 아래에 적힌 기능만 밖에서 부를 수 있습니다.
function doPost(e) {
  const allowed = {
    listOpenJobs: listOpenJobs, submitApplication: submitApplication,
    adminLogin: adminLogin, adminLogout: adminLogout, adminData: adminData,
    adminSaveJob: adminSaveJob, adminDeleteJob: adminDeleteJob,
    adminSaveApp: adminSaveApp, adminDeleteApp: adminDeleteApp, adminChangePassword: adminChangePassword
  };
  return json_(api_(function () {
    const q = JSON.parse(e.postData.contents);
    if (!Object.prototype.hasOwnProperty.call(allowed, q.fn) || !Array.isArray(q.args)) fail_('잘못된 요청입니다.');
    const r = allowed[q.fn].apply(null, q.args);
    if (!r.ok) fail_(r.error, r.code);
    return r.data;
  }));
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

/* ───────── 방문자용 ───────── */
function listOpenJobs() {
  return api_(function () {
    return rows_('공고', JOB_COLS).filter(isOpen_).reverse().map(function (j) {
      return { id: j.id, title: j.title, place: j.place, work: j.work, pay: j.pay, count: j.count, deadline: j.deadline, detail: j.detail };
    });
  });
}

function submitApplication(d) {
  return api_(function () {
    d = d || {};
    if (d.website) return true; // 자동 입력 로봇 차단용 숨은 칸
    const name = text_(d.name, 30);
    const phone = phone_(d.phone);
    if (name.length < 2) fail_('이름을 2글자 이상 입력해 주세요.');
    if (!phone) fail_('전화번호를 다시 확인해 주세요. 예: 010-1234-5678');
    if (d.agree !== true) fail_('개인정보 수집·이용에 동의해 주세요.');

    const job = find_('공고', JOB_COLS, d.jobId);
    if (!job || !isOpen_(job)) fail_('마감되었거나 없는 공고입니다.');
    const file = checkFile_(d.file);

    withLock_(function () {
      const c = CacheService.getScriptCache();
      const n = Number(c.get('submits') || 0);
      if (n >= 100) fail_('신청이 몰리고 있습니다. 10분 뒤에 다시 시도해 주세요.');
      c.put('submits', String(n + 1), 600);
    });

    let saved = null;
    if (file) {
      const safeName = name.replace(/[\\\/:*?"<>|]/g, '');
      const blob = Utilities.newBlob(file.bytes, file.type, safeName + '_' + phone + '_' + file.name);
      saved = DriveApp.getFolderById(job.folderId).createFile(blob);
    }
    try {
      withLock_(function () {
        append_('신청자', APP_COLS, {
          id: Utilities.getUuid(), created: now_(), jobId: job.id, jobTitle: job.title, name: name, phone: phone,
          fileName: file ? file.name : '', fileId: saved ? saved.getId() : '', status: '신규', memo: ''
        });
      });
    } catch (err) {
      if (saved) saved.setTrashed(true); // 목록 저장에 실패하면 파일만 남지 않게 정리
      throw err;
    }
    return true;
  });
}

/* ───────── 관리자용 ───────── */
function adminLogin(pw) {
  return api_(function () {
    const c = CacheService.getScriptCache();
    const n = Number(c.get('fails') || 0);
    if (n >= 10) fail_('로그인에 여러 번 실패했습니다. 10분 뒤에 다시 시도해 주세요.');
    if (!PropertiesService.getScriptProperties().getProperty('ADMIN_HASH')) {
      fail_('아직 설치되지 않았습니다. 편집기에서 setup 을 실행해 주세요.');
    }
    if (!checkPassword_(pw)) {
      c.put('fails', String(n + 1), 600);
      fail_('비밀번호가 맞지 않습니다.');
    }
    c.remove('fails');
    return newSession_();
  });
}

function adminLogout(token) {
  return api_(function () {
    CacheService.getScriptCache().remove('sess_' + text_(token, 100));
    return true;
  });
}

function adminData(token) {
  return admin_(token, function () {
    const p = PropertiesService.getScriptProperties();
    return {
      jobs: rows_('공고', JOB_COLS).reverse().map(function (j) { j.open = isOpen_(j); return j; }),
      apps: rows_('신청자', APP_COLS).reverse(),
      folderUrl: 'https://drive.google.com/drive/folders/' + p.getProperty('FOLDER_ID'),
      sheetUrl: 'https://docs.google.com/spreadsheets/d/' + p.getProperty('SHEET_ID')
    };
  });
}

function adminSaveJob(token, d) {
  return admin_(token, function () {
    d = d || {};
    const j = {
      title: text_(d.title, 100), place: text_(d.place, 100), work: text_(d.work, 100), pay: text_(d.pay, 100),
      count: text_(d.count, 30), deadline: text_(d.deadline, 10), detail: text_(d.detail, 5000), status: text_(d.status, 10)
    };
    if (!j.title) fail_('제목을 입력해 주세요.');
    if (j.deadline && !/^\d{4}-\d{2}-\d{2}$/.test(j.deadline)) fail_('마감일을 다시 확인해 주세요.');
    if (JOB_STATUS.indexOf(j.status) < 0) fail_('상태를 다시 선택해 주세요.');
    return withLock_(function () {
      if (d.id) {
        update_('공고', JOB_COLS, d.id, j);
        return true;
      }
      const root = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('FOLDER_ID'));
      j.id = Utilities.getUuid().slice(0, 8);
      j.created = now_();
      j.folderId = root.createFolder(j.title).getId();
      append_('공고', JOB_COLS, j);
      return true;
    });
  });
}

function adminDeleteJob(token, id) {
  return admin_(token, function () {
    return withLock_(function () {
      const job = find_('공고', JOB_COLS, id);
      if (!job) fail_('이미 삭제된 공고입니다.');
      const used = rows_('신청자', APP_COLS).some(function (a) { return a.jobId === job.id; });
      if (used) fail_('신청자가 있는 공고는 삭제할 수 없습니다. 상태를 "마감"으로 바꿔 주세요.');
      DriveApp.getFolderById(job.folderId).setTrashed(true);
      remove_('공고', JOB_COLS, id);
      return true;
    });
  });
}

function adminSaveApp(token, id, status, memo) {
  return admin_(token, function () {
    if (APP_STATUS.indexOf(status) < 0) fail_('상태를 다시 선택해 주세요.');
    return withLock_(function () {
      update_('신청자', APP_COLS, id, { status: status, memo: text_(memo, 1000) });
      return true;
    });
  });
}

function adminDeleteApp(token, id) {
  return admin_(token, function () {
    return withLock_(function () {
      const a = find_('신청자', APP_COLS, id);
      if (!a) fail_('이미 삭제된 신청입니다.');
      if (a.fileId) DriveApp.getFileById(a.fileId).setTrashed(true);
      remove_('신청자', APP_COLS, id);
      return true;
    });
  });
}

function adminChangePassword(token, oldPw, newPw) {
  return admin_(token, function () {
    if (!checkPassword_(oldPw)) fail_('현재 비밀번호가 맞지 않습니다.');
    if (String(newPw || '').length < 10) fail_('새 비밀번호는 10글자 이상이어야 합니다.');
    savePassword_(newPw); // 다른 곳의 로그인은 모두 풀립니다.
    return newSession_();
  });
}

/* ───────── 내부 함수 (_ 로 끝나면 밖에서 호출 불가) ───────── */
function api_(fn) {
  try {
    return { ok: true, data: fn() };
  } catch (e) {
    if (e && e.userMessage) return { ok: false, error: e.userMessage, code: e.code || '' };
    console.error(e && e.stack ? e.stack : e);
    return { ok: false, error: '처리 중 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요.' };
  }
}

function admin_(token, fn) {
  return api_(function () {
    const t = text_(token, 100);
    const v = t && CacheService.getScriptCache().get('sess_' + t);
    if (!v || v !== PropertiesService.getScriptProperties().getProperty('ADMIN_HASH')) {
      fail_('로그인이 필요합니다.', 'login');
    }
    return fn();
  });
}

function fail_(msg, code) {
  const e = new Error(msg);
  e.userMessage = msg;
  e.code = code;
  throw e;
}

function newSession_() {
  const token = Utilities.getUuid() + Utilities.getUuid();
  const h = PropertiesService.getScriptProperties().getProperty('ADMIN_HASH');
  CacheService.getScriptCache().put('sess_' + token, h, 21600); // 6시간
  return token;
}

function hash_(pw, salt) {
  return Utilities.base64Encode(Utilities.computeHmacSha256Signature(String(pw || ''), salt, Utilities.Charset.UTF_8));
}

function savePassword_(pw) {
  const salt = Utilities.getUuid();
  PropertiesService.getScriptProperties().setProperty('ADMIN_HASH', salt + ':' + hash_(pw, salt));
}

function checkPassword_(pw) {
  const s = String(PropertiesService.getScriptProperties().getProperty('ADMIN_HASH') || '');
  const i = s.indexOf(':');
  return i > 0 && hash_(pw, s.slice(0, i)) === s.slice(i + 1);
}

function checkFile_(f) {
  if (!f) return null;
  let name = text_(f.name, 300).replace(/[\\\/:*?"<>|]/g, '_');
  const dot = name.lastIndexOf('.');
  const ext = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(TYPES, ext)) {
    fail_('PDF, 한글(hwp, hwpx), 워드(doc, docx), 사진(jpg, png) 파일만 올릴 수 있습니다.');
  }
  name = name.slice(0, Math.min(dot, 100)) + '.' + ext;
  const data = String(f.data || '');
  if (data.length > MAX_FILE * 4 / 3 + 4) fail_('파일은 10MB까지 올릴 수 있습니다.');
  if (!data) fail_('빈 파일은 올릴 수 없습니다.');
  return { name: name, type: TYPES[ext], bytes: Utilities.base64Decode(data) };
}

function phone_(v) {
  const n = String(v || '').replace(/[^0-9]/g, '');
  const m = /^(02)(\d{3,4})(\d{4})$/.exec(n) || /^(0\d{2})(\d{3,4})(\d{4})$/.exec(n);
  return m ? m[1] + '-' + m[2] + '-' + m[3] : '';
}

function text_(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }
function now_() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'); }
function isOpen_(j) { return j.status === '공개' && (!j.deadline || j.deadline >= now_().slice(0, 10)); }

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) fail_('이용자가 많습니다. 잠시 뒤 다시 시도해 주세요.');
  try {
    const r = fn();
    SpreadsheetApp.flush();
    return r;
  } finally {
    lock.releaseLock();
  }
}

function sheet_(name) {
  const id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) fail_('아직 설치되지 않았습니다. 편집기에서 setup 을 실행해 주세요.');
  return SpreadsheetApp.openById(id).getSheetByName(name);
}

// 앞에 ' 를 붙여 글자로 저장합니다. (전화번호 앞 0 유지, 수식 실행 방지)
function cell_(v) { return v ? "'" + v : ''; }

function rows_(name, cols) {
  const s = sheet_(name);
  const n = s.getLastRow() - 1;
  if (n < 1) return [];
  return s.getRange(2, 1, n, cols.length).getDisplayValues().map(function (r, i) {
    const o = { row_: i + 2 };
    cols.forEach(function (c, k) { o[c] = String(r[k]); });
    return o;
  }).filter(function (o) { return o.id; });
}

function find_(name, cols, id) {
  return rows_(name, cols).filter(function (o) { return o.id === String(id); })[0] || null;
}

function append_(name, cols, o) {
  const s = sheet_(name);
  s.getRange(s.getLastRow() + 1, 1, 1, cols.length).setValues([cols.map(function (c) { return cell_(o[c]); })]);
}

function update_(name, cols, id, patch) {
  const o = find_(name, cols, id);
  if (!o) fail_('찾을 수 없습니다. 새로고침해 주세요.');
  sheet_(name).getRange(o.row_, 1, 1, cols.length).setValues([cols.map(function (c) {
    return cell_(c in patch ? patch[c] : o[c]);
  })]);
}

function remove_(name, cols, id) {
  const o = find_(name, cols, id);
  if (o) sheet_(name).deleteRow(o.row_);
}
