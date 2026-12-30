/**
 * Admission Hub Pro — Complete Backend (Google Apps Script)
 * ---------------------------------------------------------
 * Sheet Column Layout (1-based) — পুরনো সব ডাটা ১০০% সুরক্ষিত থাকবে:
 *   1-10   : Basic Student Info (ID, Name, Father, Mother, DOB, HSC, SSC, Reg, Mobile, Default Pay)
 *   11-46  : 9 Core Universities x 4 Columns (DU, RU, JU, Medical, JnU, GST, Agri, BUP, CU)
 *   47     : Detailed Uni & Docs Data (JSON)
 *   48     : Extra Universities Data (JSON)
 *   49     : Student Secret Key
 *   50     : Encrypted Portal Token
 *   51     : Status ("Active" | "Trashed")
 *   52     : Trashed At
 *   53     : Portal Settings (JSON)
 *            e.g. { showPasswords, fileLinkEnabled, filePasswordRequired, fileToken, fileKey,
 *                   autoRotateFileLink, fileRotateMinutes, fileTokenUpdatedAt }
 *   54     : Updated At
 *   55-58  : SUST (Shahjalal University of Science & Technology) x 4 Columns
 *            (নতুন কলামগুলো শেষে যোগ করা হয়েছে যাতে পুরনো ১-৫৪ কলামের কোনো ডাটা নষ্ট না হয়)
 *
 * নির্দেশনা:
 * ১. কোড পেস্ট করে Save করুন।
 * ২. এডিটরের উপরে ফাংশন ড্রপডাউন থেকে `updateHeadersSafely` সিলেক্ট করে একবার Run করুন।
 * ৩. (ঐচ্ছিক) লিংক স্বয়ংক্রিয়ভাবে ব্যাকগ্রাউন্ডে পরিবর্তনের জন্য Triggers থেকে `rotateExpiredFileTokens`
 *    ফাংশনে প্রতি ৫ বা ১০ মিনিটের Time-driven trigger সেট করতে পারেন।
 * ৪. Deploy > Manage deployments > Edit > Version: New version > Deploy করুন।
 */

// ======================== CONFIGURATION ========================
const ADMIN_PIN = "12345678";                       // <-- এখানে আপনার নিজের গোপন অ্যাডমিন পিন বসান (ডিপ্লয় করার আগে অবশ্যই পরিবর্তন করুন)
const DRIVE_FOLDER_NAME = "Admission_Manager_Documents"; // Google Drive-এ ডকুমেন্ট রাখার মূল ফোল্ডারের নাম
const SHEET_NAME = "Students";                      // গুগল শিটের ট্যাবের নাম (না থাকলে প্রথম শিট ব্যবহার হবে)
const DEFAULT_ADMIN_WHATSAPP = "8801XXXXXXXXX";     // <-- এখানে আপনার WhatsApp নাম্বার দিন (880 সহ)

const MAX_FAILS = 8;                                // ভুল পিন/কী সর্বোচ্চ চেষ্টা
const LOCK_MINUTES = 5;                             // লক থাকার সময় (মিনিট)
const CACHE_TTL = 120;                              // ক্যাশ মেয়াদ (সেকেন্ড)
const CACHE_KEY = "ADM_DATA_PRO_V2";
const TRASH_KEEP_DAYS = 30;
const MAX_ZIP_BYTES = 15 * 1024 * 1024;             // ZIP সর্বোচ্চ সাইজ (১৫ মেগাবাইট)
const MASK = "••••••";
const TZ = "Asia/Dhaka";

const TOTAL_COLS = 58;
const C = {
  RICH: 47,
  EXTRA: 48,
  KEY: 49,
  TOKEN: 50,
  STATUS: 51,
  TRASHED_AT: 52,
  PORTAL: 53,
  UPDATED: 54
};

// প্রথম ৯টি বিশ্ববিদ্যালয় কলাম ১১–৪৬, এরপর SUST কলাম ৫৫–৫৮
const UNIS = [
  { key: "du",   prefix: "DU",      color: "#dcfce7" },
  { key: "ru",   prefix: "RU",      color: "#fef9c3" },
  { key: "ju",   prefix: "JU",      color: "#f3e8ff" },
  { key: "med",  prefix: "Medical", color: "#fee2e2" },
  { key: "jnu",  prefix: "JnU",     color: "#ccfbf1" },
  { key: "gst",  prefix: "GST",     color: "#ffedd5" },
  { key: "agri", prefix: "Agri",    color: "#ecfccb" },
  { key: "bup",  prefix: "BUP",     color: "#e0e7ff" },
  { key: "cu",   prefix: "CU",      color: "#fce7f3" },
  { key: "sust", prefix: "SUST",    color: "#cffafe" }
];

// ০-ভিত্তিক (0-based) কলাম ইনডেক্স নির্ণয় (পুরনো ১-৫৪ কলাম অক্ষত রাখার জন্য)
function getUniColStart0(idx) {
  if (idx < 9) return 10 + idx * 4;
  return 54 + (idx - 9) * 4;
}

// বন্ধুদের দ্রুত মেসেজ পাঠানোর টেমপ্লেট (ভ্যারিয়েবল: {name}, {id}, {uni}, {unit}, {link}, {key}, {fileLink}, {fileKey}, {fileBlock})
const DEFAULT_TEMPLATES = [
  {
    id: "portal",
    title: "পোর্টাল লিংক ও সিক্রেট কী",
    body: "🎓 ভর্তি আবেদন ও অ্যাডমিট কার্ড পোর্টাল\nস্বাগতম {name}!\n\n📌 তোমার ব্যক্তিগত পোর্টাল (সব তথ্য, পাসওয়ার্ড ও ডকুমেন্ট):\n🔗 পোর্টাল লিংক: {link}\n🔑 সিক্রেট কী: {key}{fileBlock}"
  },
  {
    id: "admit",
    title: "অ্যাডমিট কার্ড আপলোড হয়েছে",
    body: "আসসালামু আলাইকুম {name} 🎓\n\n{uni} {unit}-এর অ্যাডমিট কার্ড পোর্টালে আপলোড করা হয়েছে ✅\nনিজের সব তথ্য ও ডকুমেন্ট দেখতে:\n🔗 পোর্টাল লিংক: {link}\n🔑 সিক্রেট কী: {key}{fileBlock}"
  },
  {
    id: "applied",
    title: "আবেদন সম্পন্ন হয়েছে",
    body: "আসসালামু আলাইকুম {name} ✅\n\n{uni} {unit}-এর আবেদন ও পেমেন্ট সফলভাবে সম্পন্ন হয়েছে।\nসব তথ্য পোর্টালে আপডেট করা আছে:\n🔗 পোর্টাল লিংক: {link}\n🔑 সিক্রেট কী: {key}{fileBlock}"
  },
  {
    id: "shop",
    title: "দোকানদারের জন্য প্রিন্ট লিংক",
    body: "🖨️ শুধুমাত্র ফাইল প্রিন্ট লিংক ({name})\nদোকানদারকে এই লিংক দিন (এতে কোনো পাসওয়ার্ড বা ব্যক্তিগত তথ্য দেখা যাবে না):\n🔗 ফাইল লিংক: {fileLink}\n🔑 ফাইল পাসওয়ার্ড: {fileKey}"
  },
  {
    id: "result",
    title: "ফল প্রকাশ হয়েছে",
    body: "আসসালামু আলাইকুম {name} 📢\n\n{uni} {unit}-এর ভর্তি পরীক্ষার ফলাফল প্রকাশিত হয়েছে। পোর্টাল থেকে রোল/আইডি নিয়ে রেজাল্ট দেখে নাও:\n🔗 পোর্টাল লিংক: {link}\n🔑 সিক্রেট কী: {key}"
  }
];

// ======================== BASIC HELPERS ========================
function str(v) {
  return v === null || v === undefined ? "" : String(v);
}

function nowStr() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm:ss");
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getDataSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(SHEET_NAME) || ss.getSheets()[0];
}

function ensureColumns(sheet) {
  const max = sheet.getMaxColumns();
  if (max < TOTAL_COLS) {
    sheet.insertColumnsAfter(max, TOTAL_COLS - max);
  }
}

function normalizeRow(row) {
  const r = (row || []).map(str);
  while (r.length < TOTAL_COLS) r.push("");
  return r.slice(0, TOTAL_COLS);
}

function parseJson(text, fallback) {
  try {
    const v = JSON.parse(text);
    return v === null || v === undefined ? fallback : v;
  } catch (e) {
    return fallback;
  }
}

function parsePortalSettings(text) {
  const s = parseJson(text, {});
  const rawMin = parseInt(s.fileRotateMinutes, 10);
  const rotateMinutes = (!isNaN(rawMin) && rawMin >= 1 && rawMin <= 10080) ? rawMin : 30;
  return {
    showPasswords: s.showPasswords !== false,
    fileLinkEnabled: s.fileLinkEnabled === true,
    filePasswordRequired: s.filePasswordRequired !== false, // ডিফল্টভাবে পাসওয়ার্ড চালু থাকবে
    fileToken: str(s.fileToken).trim(),
    fileKey: str(s.fileKey).trim(),
    autoRotateFileLink: s.autoRotateFileLink === true,
    fileRotateMinutes: rotateMinutes,
    fileTokenUpdatedAt: str(s.fileTokenUpdatedAt).trim()
  };
}

function isTrashed(row) {
  return str(row[C.STATUS - 1]).trim() === "Trashed";
}

function randomChars(alphabet, len) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    Utilities.getUuid() + Utilities.getUuid() + Math.random() + new Date().getTime()
  );
  let out = "";
  for (let i = 0; i < len; i++) {
    const b = (bytes[i % bytes.length] + 256) % 256;
    out += alphabet[b % alphabet.length];
  }
  return out;
}

function generateToken() {
  return randomChars("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", 28);
}

function generateKey() {
  return randomChars("ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789", 10);
}

function safeName(s) {
  return str(s)
    .replace(/[\\\/:*?"<>|\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "file";
}

// ======================== CHUNKED CACHE ========================
function cacheGetBig(key) {
  try {
    const c = CacheService.getScriptCache();
    const n = Number(c.get(key + "_n") || 0);
    if (!n) return null;
    const keys = [];
    for (let i = 0; i < n; i++) keys.push(key + "_" + i);
    const parts = c.getAll(keys);
    let s = "";
    for (let i = 0; i < n; i++) {
      const p = parts[key + "_" + i];
      if (p === null || p === undefined) return null;
      s += p;
    }
    return s;
  } catch (e) {
    return null;
  }
}

function cachePutBig(key, text, ttl) {
  try {
    const size = 30000;
    const n = Math.ceil(text.length / size);
    if (n > 30) return;
    const obj = {};
    obj[key + "_n"] = String(n);
    for (let i = 0; i < n; i++) {
      obj[key + "_" + i] = text.substr(i * size, size);
    }
    CacheService.getScriptCache().putAll(obj, ttl);
  } catch (e) {}
}

function invalidateCache() {
  try {
    CacheService.getScriptCache().remove(CACHE_KEY + "_n");
  } catch (e) {}
}

// ======================== CHUNKED PROPERTIES (SETTINGS) ========================
function propSetBig(key, text) {
  const p = PropertiesService.getScriptProperties();
  const size = 2000;
  const n = Math.max(1, Math.ceil(text.length / size));
  const oldN = Number(p.getProperty(key + "_n") || 0);
  const obj = {};
  obj[key + "_n"] = String(n);
  for (let i = 0; i < n; i++) {
    obj[key + "_" + i] = text.substr(i * size, size);
  }
  p.setProperties(obj, false);
  for (let i = n; i < oldN; i++) {
    p.deleteProperty(key + "_" + i);
  }
}

function propGetBig(key) {
  const p = PropertiesService.getScriptProperties();
  const n = Number(p.getProperty(key + "_n") || 0);
  if (!n) return null;
  let s = "";
  for (let i = 0; i < n; i++) {
    s += p.getProperty(key + "_" + i) || "";
  }
  return s;
}

// ======================== 1. SAFE HEADER FORMATTER ========================
function updateHeadersSafely() {
  const sheet = getDataSheet();
  ensureColumns(sheet);

  const basicHeaders = [
    "Student ID", "Student Name", "Father's Name", "Mother's Name", "Date of Birth",
    "HSC Roll", "SSC Roll", "Registration No", "Personal Mobile", "Default Payment No"
  ];

  const allHeaders = [...basicHeaders];
  // প্রথম ৯টি বিশ্ববিদ্যালয় (কলাম ১১–৪৬)
  UNIS.slice(0, 9).forEach(u => {
    allHeaders.push(`${u.prefix} - Applied Mobile`);
    allHeaders.push(`${u.prefix} - Payment & OTP`);
    allHeaders.push(`${u.prefix} - Application ID`);
    allHeaders.push(`${u.prefix} - Password`);
  });

  // সিস্টেম কলাম (৪৭–৫৪)
  allHeaders.push("Detailed Uni & Docs Data (JSON)"); // 47
  allHeaders.push("Extra Universities Data (JSON)");  // 48
  allHeaders.push("Student Secret Key");              // 49
  allHeaders.push("Encrypted Portal Token");          // 50
  allHeaders.push("Status");                          // 51
  allHeaders.push("Trashed At");                      // 52
  allHeaders.push("Portal Settings (JSON)");          // 53
  allHeaders.push("Updated At");                      // 54

  // অতিরিক্ত কোর বিশ্ববিদ্যালয় (SUST: কলাম ৫৫–৫৮)
  UNIS.slice(9).forEach(u => {
    allHeaders.push(`${u.prefix} - Applied Mobile`);
    allHeaders.push(`${u.prefix} - Payment & OTP`);
    allHeaders.push(`${u.prefix} - Application ID`);
    allHeaders.push(`${u.prefix} - Password`);
  });

  const headerRange = sheet.getRange(1, 1, 1, allHeaders.length);
  headerRange.setValues([allHeaders]);
  headerRange.setFontWeight("bold");
  headerRange.setHorizontalAlignment("center");
  headerRange.setVerticalAlignment("middle");
  headerRange.setWrap(true);
  sheet.setRowHeight(1, 40);

  sheet.getRange(1, 1, 1, 10).setBackground("#dbeafe");
  let colIndex = 11;
  UNIS.slice(0, 9).forEach(u => {
    sheet.getRange(1, colIndex, 1, 4).setBackground(u.color);
    colIndex += 4;
  });
  sheet.getRange(1, 47, 1, 8).setBackground("#e2e8f0");
  let extraColIndex = 55;
  UNIS.slice(9).forEach(u => {
    sheet.getRange(1, extraColIndex, 1, 4).setBackground(u.color);
    extraColIndex += 4;
  });

  sheet.setFrozenRows(1);
  sheet.setFrozenColumns(2);
  sheet.getRange(1, 1, sheet.getMaxRows(), allHeaders.length).setNumberFormat("@");

  // পুরনো সব শিক্ষার্থীর রো-তে Status ফাঁকা থাকলে Active বসিয়ে দেবে (কোনো ডাটা কাটবে না)
  const last = sheet.getLastRow();
  if (last > 1) {
    const range = sheet.getRange(2, C.STATUS, last - 1, 1);
    const vals = range.getDisplayValues().map(r => [str(r[0]).trim() || "Active"]);
    range.setValues(vals);
  }
  invalidateCache();
}

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu("Admission Hub")
      .addItem("হেডার সেটআপ / আপডেট (৫৮ কলাম)", "updateHeadersSafely")
      .addItem("মেয়াদোত্তীর্ণ দোকান লিংক রোটেট করুন", "rotateExpiredFileTokens")
      .addItem("পুরনো ট্র্যাশ পরিষ্কার করুন", "purgeOldTrash")
      .addToUi();
  } catch (e) {}
}

// ======================== 2. AUTHENTICATION ========================
function checkAdmin(pin) {
  const cache = CacheService.getScriptCache();
  const failKey = "fail_admin";
  const fails = Number(cache.get(failKey) || 0);

  if (fails >= MAX_FAILS) {
    return {
      ok: false,
      res: { status: "locked", message: `অনেকবার ভুল পিন দেওয়া হয়েছে। ${LOCK_MINUTES} মিনিট পরে চেষ্টা করুন।` }
    };
  }
  if (str(pin) === ADMIN_PIN) {
    cache.remove(failKey);
    return { ok: true };
  }
  cache.put(failKey, String(fails + 1), LOCK_MINUTES * 60);
  return { ok: false, res: { status: "unauthorized", message: "ভুল অ্যাডমিন পিন!" } };
}

function checkStudentKey(token, savedKey, providedKey) {
  const cache = CacheService.getScriptCache();
  const failKey = "fail_tok_" + token;
  const fails = Number(cache.get(failKey) || 0);

  if (fails >= MAX_FAILS) {
    return {
      ok: false,
      res: { status: "locked", message: `অনেকবার ভুল কী দেওয়া হয়েছে। ${LOCK_MINUTES} মিনিট পরে চেষ্টা করুন।` }
    };
  }
  if (savedKey && providedKey === savedKey) {
    cache.remove(failKey);
    return { ok: true };
  }
  cache.put(failKey, String(fails + 1), LOCK_MINUTES * 60);
  return { ok: false, res: { status: "unauthorized", message: "ভুল সিক্রেট কী! আবার চেষ্টা করুন।" } };
}

// ======================== 3. SHEET LOOKUPS ========================
function getIdMap(sheet) {
  const map = {};
  const last = sheet.getLastRow();
  if (last < 2) return map;
  const vals = sheet.getRange(2, 1, last - 1, 1).getDisplayValues();
  vals.forEach((r, i) => {
    const id = str(r[0]).trim();
    if (id) map[id] = i + 2;
  });
  return map;
}

function nextStudentId(idMap) {
  const nums = Object.keys(idMap).map(Number).filter(n => !isNaN(n));
  const max = nums.length ? Math.max.apply(null, nums) : 0;
  return String(max + 1).padStart(2, "0");
}

function readRow(sheet, rowNum) {
  return normalizeRow(sheet.getRange(rowNum, 1, 1, TOTAL_COLS).getDisplayValues()[0]);
}

function findRowByToken(sheet, token) {
  const last = sheet.getLastRow();
  if (!token || last < 2) return 0;
  const tokens = sheet.getRange(2, C.TOKEN, last - 1, 1).getDisplayValues();
  for (let i = 0; i < tokens.length; i++) {
    if (str(tokens[i][0]).trim() === token) return i + 2;
  }
  return 0;
}

function findRowByFileToken(sheet, fileToken) {
  const last = sheet.getLastRow();
  if (!fileToken || last < 2) return 0;
  const portals = sheet.getRange(2, C.PORTAL, last - 1, 1).getDisplayValues();
  for (let i = 0; i < portals.length; i++) {
    const s = parsePortalSettings(portals[i][0]);
    if (s.fileToken && s.fileToken === fileToken) return i + 2;
  }
  return 0;
}

// ======================== 4. SETTINGS (UNI LINKS & TEMPLATES) ========================
function loadSettings() {
  const links = parseJson(propGetBig("UNI_LINKS"), {});
  const templates = parseJson(propGetBig("MSG_TEMPLATES"), null);
  const wa = PropertiesService.getScriptProperties().getProperty("ADMIN_WHATSAPP") || DEFAULT_ADMIN_WHATSAPP;
  return {
    uniLinks: links,
    templates: Array.isArray(templates) && templates.length ? templates : DEFAULT_TEMPLATES,
    defaultTemplates: DEFAULT_TEMPLATES,
    adminWhatsApp: wa
  };
}

function cleanUrl(u) {
  let s = str(u).trim();
  if (!s) return "";
  if (!/^https?:\/\//i.test(s) && /^[a-z0-9-]+(\.[a-z0-9-]+)+([\/?#].*)?$/i.test(s)) {
    s = "https://" + s;
  }
  return /^https?:\/\//i.test(s) ? s.slice(0, 800) : "";
}

function handleSaveSettings(data) {
  const props = PropertiesService.getScriptProperties();

  if (data.uniLinks && typeof data.uniLinks === "object") {
    const clean = {};
    UNIS.forEach(u => {
      const l = data.uniLinks[u.key] || {};
      clean[u.key] = {
        apply: cleanUrl(l.apply),
        admit: cleanUrl(l.admit),
        info: cleanUrl(l.info),
        bg: cleanUrl(l.bg) // বিশ্ববিদ্যালয় কার্ডের ব্যাকগ্রাউন্ড ছবির URL
      };
    });
    propSetBig("UNI_LINKS", JSON.stringify(clean));
  }

  if (Array.isArray(data.templates)) {
    const clean = data.templates.slice(0, 20).map((t, i) => ({
      id: str(t.id).trim().slice(0, 30) || "tpl" + i,
      title: str(t.title).trim().slice(0, 60) || "টেমপ্লেট " + (i + 1),
      body: str(t.body).slice(0, 1500)
    }));
    propSetBig("MSG_TEMPLATES", JSON.stringify(clean));
  }

  if (data.adminWhatsApp !== undefined) {
    const num = str(data.adminWhatsApp).replace(/[^\d]/g, "");
    if (num) props.setProperty("ADMIN_WHATSAPP", num);
  }
  return { status: "success", settings: loadSettings() };
}

// ======================== 5. READ HANDLERS ========================
function handleGetData(data) {
  if (data.force !== true) {
    const cached = cacheGetBig(CACHE_KEY);
    if (cached) {
      return ContentService.createTextOutput('{"status":"success","cached":true,"data":' + cached + "}")
        .setMimeType(ContentService.MimeType.JSON);
    }
  }
  const sheet = getDataSheet();
  ensureColumns(sheet);
  const last = sheet.getLastRow();
  const values = last < 1 ? [] : sheet.getRange(1, 1, last, TOTAL_COLS).getDisplayValues();
  const text = JSON.stringify(values);
  cachePutBig(CACHE_KEY, text, CACHE_TTL);
  return ContentService.createTextOutput('{"status":"success","cached":false,"data":' + text + "}")
    .setMimeType(ContentService.MimeType.JSON);
}

function portalWelcome(token) {
  token = str(token).trim();
  if (!token) return { status: "error", message: "Invalid portal link!" };
  const sheet = getDataSheet();
  const rowNum = findRowByToken(sheet, token);
  if (!rowNum) return { status: "error", message: "Portal link not found or expired!" };
  const row = readRow(sheet, rowNum);
  if (isTrashed(row)) return { status: "error", message: "Portal link not found or expired!" };
  return { status: "success", studentName: row[1], studentId: row[0] };
}

function maskRow(row, showPasswords) {
  const r = normalizeRow(row);
  if (!showPasswords) {
    UNIS.forEach((u, i) => {
      const idx = getUniColStart0(i) + 3;
      if (r[idx]) r[idx] = MASK;
    });
    const rich = parseJson(r[C.RICH - 1], {});
    Object.keys(rich).forEach(k => {
      if (rich[k] && rich[k].pass) rich[k].pass = MASK;
    });
    r[C.RICH - 1] = JSON.stringify(rich);

    const extras = parseJson(r[C.EXTRA - 1], []);
    if (Array.isArray(extras)) {
      extras.forEach(ex => {
        if (ex && ex.pass) ex.pass = MASK;
      });
    }
    r[C.EXTRA - 1] = JSON.stringify(extras);
  }
  for (let i = C.KEY - 1; i < C.UPDATED; i++) r[i] = "";
  return r;
}

function authorizePortal(token, key) {
  token = str(token).trim();
  key = str(key).trim();
  if (!token || !key) {
    return { ok: false, res: { status: "unauthorized", message: "Token or Secret Key missing." } };
  }

  const sheet = getDataSheet();
  const rowNum = findRowByToken(sheet, token);
  if (!rowNum) {
    return { ok: false, res: { status: "error", message: "Student record not found." } };
  }

  const row = readRow(sheet, rowNum);
  if (isTrashed(row)) {
    return { ok: false, res: { status: "error", message: "Student record not found." } };
  }

  const savedKey = str(row[C.KEY - 1]).trim();
  if (!savedKey) {
    return { ok: false, res: { status: "unauthorized", message: "Secret Key has not been configured yet." } };
  }

  const chk = checkStudentKey(token, savedKey, key);
  if (!chk.ok) return { ok: false, res: chk.res };
  return { ok: true, row: row };
}

function portalData(token, key) {
  const auth = authorizePortal(token, key);
  if (!auth.ok) return auth.res;
  const settings = parsePortalSettings(auth.row[C.PORTAL - 1]);
  const s = loadSettings();
  return {
    status: "success",
    student: maskRow(auth.row, settings.showPasswords),
    showPasswords: settings.showPasswords,
    portalSettings: settings,
    uniLinks: s.uniLinks,
    adminWhatsApp: s.adminWhatsApp
  };
}

// প্রাইভেট Google Drive ফাইল স্টুডেন্ট পোর্টালে নিরাপদে দেখার/ডাউনলোডের জন্য
function getStudentPortalFile(token, key, fileId) {
  const auth = authorizePortal(token, key);
  if (!auth.ok) return auth.res;
  const targetId = str(fileId).trim();
  if (!targetId) return { status: "error", message: "ফাইল আইডি পাওয়া যায়নি।" };
  const docs = collectDocs(auth.row);
  const matched = docs.find(d => d.id === targetId);
  if (!matched) {
    return { status: "unauthorized", message: "এই ফাইলটিতে আপনার এক্সেস নেই।" };
  }
  try {
    const file = DriveApp.getFileById(targetId);
    const blob = file.getBlob();
    return {
      status: "success",
      name: blob.getName() || matched.label || "document",
      mimeType: blob.getContentType() || "application/octet-stream",
      base64: Utilities.base64Encode(blob.getBytes())
    };
  } catch (e) {
    return { status: "error", message: "ফাইল লোড করা যায়নি: " + e.toString() };
  }
}

// ======================== 5B. FILE LINK (দোকানদার / প্রিন্ট-অনলি ও অটো-রোটেট) ========================
function checkAndRotateFileTokenIfExpired(sheet, rowNum, settings) {
  if (!settings.fileLinkEnabled || settings.filePasswordRequired || !settings.autoRotateFileLink) {
    return { rotated: false, settings: settings };
  }
  const mins = Math.max(1, parseInt(settings.fileRotateMinutes, 10) || 30);
  const lastTs = settings.fileTokenUpdatedAt ? Date.parse(settings.fileTokenUpdatedAt) : 0;
  if (!lastTs || isNaN(lastTs)) {
    return { rotated: false, settings: settings };
  }
  if (Date.now() < lastTs + mins * 60000) {
    return { rotated: false, settings: settings };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const freshRow = readRow(sheet, rowNum);
    const fresh = parsePortalSettings(freshRow[C.PORTAL - 1]);
    const freshTs = fresh.fileTokenUpdatedAt ? Date.parse(fresh.fileTokenUpdatedAt) : 0;
    if (!fresh.fileLinkEnabled || fresh.filePasswordRequired || !fresh.autoRotateFileLink) {
      return { rotated: false, settings: fresh };
    }
    if (!freshTs || Date.now() < freshTs + (fresh.fileRotateMinutes || 30) * 60000) {
      return { rotated: false, settings: fresh };
    }
    fresh.fileToken = generateToken();
    fresh.fileTokenUpdatedAt = new Date().toISOString();
    const cell = sheet.getRange(rowNum, C.PORTAL);
    cell.setNumberFormat("@");
    cell.setValue(JSON.stringify(fresh));
    const updCell = sheet.getRange(rowNum, C.UPDATED);
    updCell.setNumberFormat("@");
    updCell.setValue(nowStr());
    invalidateCache();
    return { rotated: true, settings: fresh };
  } finally {
    lock.releaseLock();
  }
}

// Apps Script Time-driven trigger-এর জন্য সহায়ক ফাংশন
function rotateExpiredFileTokens() {
  const sheet = getDataSheet();
  ensureColumns(sheet);
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const portals = sheet.getRange(2, C.PORTAL, last - 1, 1).getDisplayValues();
  let rotatedCount = 0;
  for (let i = 0; i < portals.length; i++) {
    const s = parsePortalSettings(portals[i][0]);
    if (s.fileLinkEnabled && !s.filePasswordRequired && s.autoRotateFileLink) {
      const res = checkAndRotateFileTokenIfExpired(sheet, i + 2, s);
      if (res.rotated) rotatedCount++;
    }
  }
  return rotatedCount;
}

function authorizeFilePortal(fileToken, fileKey) {
  fileToken = str(fileToken).trim();
  fileKey = str(fileKey).trim();
  if (!fileToken) {
    return { ok: false, res: { status: "unauthorized", message: "ফাইল লিংক টোকেন দেওয়া হয়নি।" } };
  }
  const sheet = getDataSheet();
  const rowNum = findRowByFileToken(sheet, fileToken);
  if (!rowNum) {
    return { ok: false, res: { status: "error", message: "ফাইল লিংকটি পাওয়া যায়নি বা মেয়াদ শেষ হয়ে পরিবর্তন করা হয়েছে!" } };
  }
  const row = readRow(sheet, rowNum);
  if (isTrashed(row)) {
    return { ok: false, res: { status: "error", message: "ফাইল লিংকটি পাওয়া যায়নি!" } };
  }
  const settings = parsePortalSettings(row[C.PORTAL - 1]);
  if (!settings.fileLinkEnabled) {
    return { ok: false, res: { status: "error", message: "এই ফাইল লিংকটি বর্তমানে বন্ধ (OFF) আছে।" } };
  }

  // অটো-রোটেট যাচাই (শুধুমাত্র পাসওয়ার্ড OFF থাকলে)
  const rot = checkAndRotateFileTokenIfExpired(sheet, rowNum, settings);
  if (rot.rotated) {
    return {
      ok: false,
      res: {
        status: "expired",
        message: "এই লিংকটির নির্ধারিত মেয়াদ শেষ হয়ে গেছে এবং স্বয়ংক্রিয়ভাবে নতুন লিংক তৈরি হয়েছে। অনুগ্রহ করে নতুন লিংক সংগ্রহ করুন।"
      }
    };
  }

  if (settings.filePasswordRequired) {
    if (!fileKey) {
      return { ok: false, res: { status: "unauthorized", message: "এই ফাইলগুলো দেখতে পাসওয়ার্ড দিন।" } };
    }
    if (!settings.fileKey) {
      return { ok: false, res: { status: "unauthorized", message: "ফাইল লিংকের পাসওয়ার্ড সেট করা হয়নি।" } };
    }
    const chk = checkStudentKey("file_" + fileToken, settings.fileKey, fileKey);
    if (!chk.ok) return { ok: false, res: chk.res };
    return { ok: true, row: row, rowNum: rowNum, settings: settings, printOnly: false };
  }

  // পাসওয়ার্ড OFF মোড — সরাসরি এক্সেস, তবে কঠোর Print-Only সিকিউরিটি
  return { ok: true, row: row, rowNum: rowNum, settings: settings, printOnly: true };
}

function filePortalWelcome(fileToken) {
  fileToken = str(fileToken).trim();
  if (!fileToken) return { status: "error", message: "অকার্যকর ফাইল লিংক!" };
  const sheet = getDataSheet();
  const rowNum = findRowByFileToken(sheet, fileToken);
  if (!rowNum) return { status: "error", message: "ফাইল লিংকটি পাওয়া যায়নি বা মেয়াদ শেষ হয়ে পরিবর্তন করা হয়েছে!" };
  const row = readRow(sheet, rowNum);
  if (isTrashed(row)) return { status: "error", message: "ফাইল লিংকটি পাওয়া যায়নি!" };
  const settings = parsePortalSettings(row[C.PORTAL - 1]);
  if (!settings.fileLinkEnabled) {
    return { status: "error", message: "এই ফাইল লিংকটি বর্তমানে বন্ধ (OFF) আছে।" };
  }
  const rot = checkAndRotateFileTokenIfExpired(sheet, rowNum, settings);
  if (rot.rotated) {
    return {
      status: "expired",
      message: "এই লিংকটির নির্ধারিত মেয়াদ শেষ হয়ে গেছে এবং স্বয়ংক্রিয়ভাবে নতুন লিংক তৈরি হয়েছে। অনুগ্রহ করে নতুন লিংক সংগ্রহ করুন।"
    };
  }
  return {
    status: "success",
    studentName: row[1],
    studentId: row[0],
    requirePassword: settings.filePasswordRequired !== false,
    printOnly: settings.filePasswordRequired === false,
    autoRotateFileLink: settings.autoRotateFileLink === true,
    fileRotateMinutes: settings.fileRotateMinutes || 30,
    fileTokenUpdatedAt: settings.fileTokenUpdatedAt || ""
  };
}

function filePortalData(fileToken, fileKey) {
  const auth = authorizeFilePortal(fileToken, fileKey);
  if (!auth.ok) return auth.res;

  const rich = parseJson(auth.row[C.RICH - 1], {});
  const extras = parseJson(auth.row[C.EXTRA - 1], []);
  const appliedUnis = [];
  const unappliedUnis = [];
  let docIdx = 0;

  UNIS.forEach((u, i) => {
    const base = getUniColStart0(i);
    const o = rich[u.key] || {};
    const appId = o.id || str(auth.row[base + 2]).trim();
    const pass = o.pass || str(auth.row[base + 3]).trim();
    const note = o.note || "";
    const units = Array.isArray(o.units) ? o.units : [];
    const rawDocs = Array.isArray(o.docs) ? o.docs : [];

    const mappedDocs = [];
    rawDocs.forEach(d => {
      const id = d.fileId || extractFileId(d.viewUrl || d.previewUrl || d.downloadUrl);
      if (id) {
        mappedDocs.push({ index: docIdx++, label: d.label || "Document" });
      }
    });

    const isApplied = !!(appId || pass || note || units.length > 0 || mappedDocs.length > 0);
    if (isApplied) {
      appliedUnis.push({
        key: u.key,
        name: u.prefix,
        units: units,
        docs: mappedDocs
      });
    } else {
      unappliedUnis.push({ key: u.key, name: u.prefix });
    }
  });

  if (Array.isArray(extras)) {
    extras.forEach(ex => {
      const rawDocs = Array.isArray(ex.docs) ? ex.docs : [];
      const mappedDocs = [];
      rawDocs.forEach(d => {
        const id = d.fileId || extractFileId(d.viewUrl || d.previewUrl || d.downloadUrl);
        if (id) {
          mappedDocs.push({ index: docIdx++, label: d.label || "Document" });
        }
      });
      appliedUnis.push({
        key: "extra",
        name: ex.uniName || "অতিরিক্ত বিশ্ববিদ্যালয়",
        units: ex.units ? [str(ex.units)] : [],
        docs: mappedDocs
      });
    });
  }

  const s = loadSettings();
  return {
    status: "success",
    studentName: auth.row[1],
    studentId: auth.row[0],
    printOnly: auth.printOnly === true,
    requirePassword: auth.settings.filePasswordRequired !== false,
    autoRotateFileLink: auth.settings.autoRotateFileLink === true,
    fileRotateMinutes: auth.settings.fileRotateMinutes || 30,
    fileTokenUpdatedAt: auth.settings.fileTokenUpdatedAt || "",
    appliedUnis: appliedUnis,
    unappliedUnis: unappliedUnis,
    uniLinks: s.uniLinks || {}
  };
}

function getPrintFile(fileToken, fileKey, docIndex) {
  const auth = authorizeFilePortal(fileToken, fileKey);
  if (!auth.ok) return auth.res;
  const docs = collectDocs(auth.row);
  const idx = parseInt(docIndex, 10);
  if (isNaN(idx) || idx < 0 || idx >= docs.length) {
    return { status: "error", message: "ফাইলটি পাওয়া যায়নি।" };
  }
  try {
    const file = DriveApp.getFileById(docs[idx].id);
    const blob = file.getBlob();
    return {
      status: "success",
      name: blob.getName() || docs[idx].label || "document",
      mimeType: blob.getContentType() || "application/octet-stream",
      base64: Utilities.base64Encode(blob.getBytes())
    };
  } catch (e) {
    return { status: "error", message: "ফাইল লোড করা যায়নি: " + e.toString() };
  }
}

function filePortalZip(fileToken, fileKey, docIndices) {
  const auth = authorizeFilePortal(fileToken, fileKey);
  if (!auth.ok) return auth.res;
  // পাসওয়ার্ড OFF (প্রিন্ট-অনলি) মোডে ZIP ডাউনলোড কঠোরভাবে বন্ধ
  if (!auth.settings.filePasswordRequired) {
    return {
      status: "error",
      message: "প্রিন্ট-অনলি মোডে (পাসওয়ার্ড ছাড়া লিংকে) ZIP ডাউনলোড নিষিদ্ধ। শুধুমাত্র প্রিন্ট করা যাবে।"
    };
  }
  return buildZip(auth.row, docIndices);
}

function updateStudentFileSettings(data) {
  const auth = authorizePortal(data.token, data.key);
  if (!auth.ok) return auth.res;
  const sheet = getDataSheet();
  const rowNum = findRowByToken(sheet, str(data.token).trim());
  if (!rowNum) return { status: "error", message: "Student record not found." };

  const newKey = data.fileKey !== undefined ? str(data.fileKey).trim() : undefined;
  if (newKey !== undefined && newKey && newKey.length < 4) {
    return { status: "error", message: "ফাইল পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে।" };
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const freshRow = readRow(sheet, rowNum);
    const current = parsePortalSettings(freshRow[C.PORTAL - 1]);

    const nextPassReq = typeof data.filePasswordRequired === "boolean"
      ? data.filePasswordRequired
      : current.filePasswordRequired;

    const nextRotateEnabled = (!nextPassReq && typeof data.autoRotateFileLink === "boolean")
      ? data.autoRotateFileLink
      : (nextPassReq ? false : current.autoRotateFileLink);

    const parsedMins = parseInt(data.fileRotateMinutes, 10);
    const nextRotateMins = (!isNaN(parsedMins) && parsedMins >= 1 && parsedMins <= 10080)
      ? parsedMins
      : (current.fileRotateMinutes || 30);

    const regen = data.regenerateFileToken === true || !current.fileToken;
    const turnedOnRotate = (!current.autoRotateFileLink && nextRotateEnabled);
    const minsChanged = (nextRotateMins !== current.fileRotateMinutes);

    const updated = {
      showPasswords: current.showPasswords,
      fileLinkEnabled: typeof data.fileLinkEnabled === "boolean" ? data.fileLinkEnabled : current.fileLinkEnabled,
      filePasswordRequired: nextPassReq,
      fileToken: regen ? generateToken() : current.fileToken,
      fileKey: (newKey && newKey.length >= 4) ? newKey : (current.fileKey || generateKey()),
      autoRotateFileLink: nextRotateEnabled,
      fileRotateMinutes: nextRotateMins,
      fileTokenUpdatedAt: (regen || turnedOnRotate || minsChanged || !current.fileTokenUpdatedAt)
        ? new Date().toISOString()
        : current.fileTokenUpdatedAt
    };

    const cell = sheet.getRange(rowNum, C.PORTAL);
    cell.setNumberFormat("@");
    cell.setValue(JSON.stringify(updated));

    const updCell = sheet.getRange(rowNum, C.UPDATED);
    updCell.setNumberFormat("@");
    updCell.setValue(nowStr());

    invalidateCache();
    return { status: "success", portalSettings: updated };
  } finally {
    lock.releaseLock();
  }
}

// ======================== 6. ZIP DOWNLOADER ========================
function extractFileId(url) {
  const s = str(url);
  let m = s.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (m) return m[1];
  m = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return m ? m[1] : "";
}

function collectDocs(row) {
  const list = [];
  const rich = parseJson(row[C.RICH - 1], {});
  UNIS.forEach(u => {
    const o = rich[u.key] || {};
    (o.docs || []).forEach(d => {
      const id = d.fileId || extractFileId(d.viewUrl || d.previewUrl || d.downloadUrl);
      if (id) list.push({ uni: u.prefix, label: d.label || "Document", id: id });
    });
  });
  const extras = parseJson(row[C.EXTRA - 1], []);
  if (Array.isArray(extras)) {
    extras.forEach(ex => {
      (ex.docs || []).forEach(d => {
        const id = d.fileId || extractFileId(d.viewUrl || d.previewUrl || d.downloadUrl);
        if (id) list.push({ uni: ex.uniName || "Extra", id: id, label: d.label || "Document" });
      });
    });
  }
  return list;
}

function extFromMime(mime) {
  const m = str(mime).toLowerCase();
  if (m.indexOf("pdf") !== -1) return ".pdf";
  if (m.indexOf("jpeg") !== -1 || m.indexOf("jpg") !== -1) return ".jpg";
  if (m.indexOf("png") !== -1) return ".png";
  if (m.indexOf("webp") !== -1) return ".webp";
  if (m.indexOf("word") !== -1 || m.indexOf("document") !== -1) return ".docx";
  return "";
}

function buildZip(row, docIndices) {
  const allDocs = collectDocs(row);
  let docs = allDocs;
  if (Array.isArray(docIndices) && docIndices.length > 0) {
    const allowed = {};
    docIndices.forEach(function (n) {
      const idx = parseInt(n, 10);
      if (!isNaN(idx) && idx >= 0 && idx < allDocs.length) allowed[idx] = true;
    });
    docs = allDocs.filter(function (_, i) { return !!allowed[i]; });
  }
  if (!docs.length) {
    return { status: "error", message: "নির্বাচিত কোনো ফাইল পাওয়া যায়নি।" };
  }

  const rootFolder = safeName((row[1] || "Student") + (row[0] ? " (#" + row[0] + ")" : ""));
  const blobs = [];
  const used = {};
  const failed = [];
  let total = 0;

  for (let i = 0; i < docs.length; i++) {
    const d = docs[i];
    try {
      const file = DriveApp.getFileById(d.id);
      total += file.getSize();
      if (total > MAX_ZIP_BYTES) {
        return {
          status: "error",
          message: "ফাইলগুলোর মোট সাইজ ১৫ MB-এর বেশি। দয়া করে আলাদা আলাদা ডাউনলোড করুন।"
        };
      }
      const blob = file.getBlob();
      const orig = file.getName() || "";
      const extMatch = orig.match(/\.([A-Za-z0-9]{1,5})$/);
      const ext = extMatch ? "." + extMatch[1].toLowerCase() : extFromMime(blob.getContentType());
      const uniFolder = safeName(d.uni || "General_Docs");
      const base = safeName(d.label || "Document");
      let fileName = base + ext;
      let fullPath = rootFolder + "/" + uniFolder + "/" + fileName;
      let n = 2;
      while (used[fullPath.toLowerCase()]) {
        fileName = base + "_" + n + ext;
        fullPath = rootFolder + "/" + uniFolder + "/" + fileName;
        n++;
      }
      used[fullPath.toLowerCase()] = true;
      blobs.push(blob.setName(fullPath));
    } catch (e) {
      failed.push(d.label);
    }
  }

  if (!blobs.length) {
    return { status: "error", message: "ফাইল পড়া যায়নি। ড্রাইভে ফাইল আছে কিনা দেখুন।" };
  }

  const zipName = safeName(row[1] || "Student") + "_Documents.zip";
  const zip = Utilities.zip(blobs, zipName);
  return {
    status: "success",
    fileName: zipName,
    count: blobs.length,
    failed: failed,
    base64: Utilities.base64Encode(zip.getBytes())
  };
}

function adminZip(data) {
  const sheet = getDataSheet();
  const rowNum = getIdMap(sheet)[str(data.studentId).trim()];
  if (!rowNum) return { status: "error", message: "শিক্ষার্থী পাওয়া যায়নি।" };
  return buildZip(readRow(sheet, rowNum));
}

function portalZip(token, key) {
  const auth = authorizePortal(token, key);
  if (!auth.ok) return auth.res;
  return buildZip(auth.row);
}

// ======================== 7. HTTP ENTRYPOINTS (doGet / doPost) ========================
function doGet(e) {
  const p = e && e.parameter ? e.parameter : {};
  const action = p.action || "";

  if (action === "getData") {
    return jsonResponse({ status: "error", message: "Use POST for admin data." });
  }
  if (action === "getPortalWelcome") return jsonResponse(portalWelcome(p.token));
  if (action === "getStudentPortal") return jsonResponse(portalData(p.token, p.key));
  if (action === "getFilePortalWelcome") return jsonResponse(filePortalWelcome(p.fileToken));

  try {
    return HtmlService.createHtmlOutputFromFile("index")
      .setTitle("Admission Hub Pro")
      .addMetaTag("viewport", "width=device-width, initial-scale=1");
  } catch (err1) {
    try {
      return HtmlService.createHtmlOutputFromFile("adm-hub")
        .setTitle("Admission Hub Pro")
        .addMetaTag("viewport", "width=device-width, initial-scale=1");
    } catch (err2) {
      return ContentService.createTextOutput("Admission Hub Pro API is running.");
    }
  }
}

const WRITE_ACTIONS = {
  saveStudent: true,
  setStudentAccess: true,
  trashStudent: true,
  restoreStudent: true,
  purgeStudent: true,
  emptyTrash: true,
  bulkTrash: true,
  bulkRestore: true,
  bulkPurge: true,
  bulkGenerateAccess: true,
  importStudents: true,
  restoreBackup: true,
  saveSettings: true,
  deleteDriveFile: true
};

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    const action = data.action;

    // পাবলিক রুট (স্টুডেন্ট পোর্টাল ও দোকানদার/ফাইল লিংক)
    if (action === "getPortalWelcome") return jsonResponse(portalWelcome(data.token));
    if (action === "getStudentPortal") return jsonResponse(portalData(data.token, data.key));
    if (action === "getStudentPortalFile") return jsonResponse(getStudentPortalFile(data.token, data.key, data.fileId));
    if (action === "portalZip") return jsonResponse(portalZip(data.token, data.key));
    if (action === "getFilePortalWelcome") return jsonResponse(filePortalWelcome(data.fileToken));
    if (action === "getFilePortalData") return jsonResponse(filePortalData(data.fileToken, data.fileKey));
    if (action === "getPrintFile") return jsonResponse(getPrintFile(data.fileToken, data.fileKey, data.docIndex));
    if (action === "filePortalZip") return jsonResponse(filePortalZip(data.fileToken, data.fileKey, data.docIndices));
    if (action === "updateStudentFileSettings") return jsonResponse(updateStudentFileSettings(data));

    // অ্যাডমিন ভেরিফিকেশন
    const auth = checkAdmin(data.pin);
    if (!auth.ok) return jsonResponse(auth.res);

    if (action === "verify") return jsonResponse({ status: "success" });
    if (action === "getData") return handleGetData(data);
    if (action === "getSettings") return jsonResponse({ status: "success", settings: loadSettings() });
    if (action === "downloadZip") return jsonResponse(adminZip(data));
    if (action === "uploadFile") return jsonResponse(handleUploadFile(data));

    if (!WRITE_ACTIONS[action]) {
      return jsonResponse({ status: "error", message: "Unknown action" });
    }

    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      let result;
      switch (action) {
        case "saveStudent":        result = handleSaveStudent(data); break;
        case "setStudentAccess":   result = handleSetAccess(data); break;
        case "trashStudent":       result = handleTrash([str(data.studentId)]); break;
        case "bulkTrash":          result = handleTrash(data.ids || []); break;
        case "restoreStudent":     result = handleRestore([str(data.studentId)]); break;
        case "bulkRestore":        result = handleRestore(data.ids || []); break;
        case "purgeStudent":       result = handlePurge([str(data.studentId)]); break;
        case "bulkPurge":          result = handlePurge(data.ids || []); break;
        case "emptyTrash":         result = handleEmptyTrash(); break;
        case "bulkGenerateAccess": result = handleBulkAccess(data); break;
        case "importStudents":     result = handleImport(data); break;
        case "restoreBackup":      result = handleRestoreBackup(data); break;
        case "saveSettings":       result = handleSaveSettings(data); break;
        case "deleteDriveFile":    result = handleDeleteDriveFile(data); break;
        default:                   result = { status: "error", message: "Unknown action" };
      }
      invalidateCache();
      return jsonResponse(result);
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({ status: "error", message: err.toString() });
  }
}

// ======================== 8. WRITE & FILE HANDLERS ========================
function handleUploadFile(data) {
  const mainFolder = getOrCreateFolder(DRIVE_FOLDER_NAME);
  const studentFolder = getOrCreateSubFolder(mainFolder, (data.studentName || "General_Student").trim());
  const targetFolder = getOrCreateSubFolder(studentFolder, (data.uniName || "General_Docs").trim());

  const decoded = Utilities.base64Decode(data.base64Data);
  const blob = Utilities.newBlob(decoded, data.mimeType, data.fileName);
  const file = targetFolder.createFile(blob);

  const isPrivate = data.privateFile === true;
  if (!isPrivate) {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }

  const fileId = file.getId();
  return {
    status: "success",
    fileId: fileId,
    isPrivate: isPrivate,
    label: data.docLabel || data.fileName,
    viewUrl: "https://drive.google.com/file/d/" + fileId + "/view",
    previewUrl: "https://drive.google.com/file/d/" + fileId + "/preview",
    downloadUrl: "https://drive.google.com/uc?export=download&id=" + fileId
  };
}

function handleDeleteDriveFile(data) {
  const fileId = str(data.fileId).trim();
  if (!fileId) return { status: "error", message: "File ID দেওয়া হয়নি।" };
  try {
    DriveApp.getFileById(fileId).setTrashed(true);
    return { status: "success" };
  } catch (e) {
    return { status: "error", message: "ড্রাইভ ফাইল ট্র্যাশে পাঠানো যায়নি: " + e.toString() };
  }
}

function buildStudentRow(data, studentId, keep) {
  const row = [
    studentId,
    data.name || "",
    data.father || "",
    data.mother || "",
    data.dob || "",
    data.hscRoll || "",
    data.sscRoll || "",
    data.regNo || "",
    data.mobile || "",
    data.bkash || ""
  ];

  const rich = data.richUniData || {};
  // প্রথম ৯টি বিশ্ববিদ্যালয় (কলাম ১১–৪৬)
  UNIS.slice(0, 9).forEach(u => {
    const o = rich[u.key] || {};
    const unitsTag = (o.units && o.units.length) ? `[Units: ${o.units.join(", ")}]` : "";
    const payAndOtp = [
      unitsTag,
      o.payMob ? "Pay: " + o.payMob : "",
      o.otp ? "OTP: " + o.otp : ""
    ].filter(Boolean).join(" | ");

    row.push(o.applied || "");
    row.push(payAndOtp);
    row.push(o.id || "");
    row.push(o.pass || "");
  });

  // কলাম ৪৭–৫৪
  row.push(JSON.stringify(rich));
  row.push(JSON.stringify(data.extraUnis || []));
  row.push(keep.key || "");
  row.push(keep.token || "");
  row.push(keep.status || "Active");
  row.push(keep.trashedAt || "");
  row.push(keep.portal || JSON.stringify({ showPasswords: true, filePasswordRequired: true }));
  row.push(nowStr());

  // অতিরিক্ত কোর বিশ্ববিদ্যালয় (SUST: কলাম ৫৫–৫৮)
  UNIS.slice(9).forEach(u => {
    const o = rich[u.key] || {};
    const unitsTag = (o.units && o.units.length) ? `[Units: ${o.units.join(", ")}]` : "";
    const payAndOtp = [
      unitsTag,
      o.payMob ? "Pay: " + o.payMob : "",
      o.otp ? "OTP: " + o.otp : ""
    ].filter(Boolean).join(" | ");

    row.push(o.applied || "");
    row.push(payAndOtp);
    row.push(o.id || "");
    row.push(o.pass || "");
  });

  return normalizeRow(row);
}

function writeRowAt(sheet, rowNum, row) {
  if (rowNum > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), rowNum - sheet.getMaxRows());
  }
  const range = sheet.getRange(rowNum, 1, 1, TOTAL_COLS);
  range.setNumberFormat("@");
  range.setValues([row]);
}

function appendRows(sheet, rows) {
  if (!rows.length) return;
  const start = sheet.getLastRow() + 1;
  const end = start + rows.length - 1;
  if (end > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), end - sheet.getMaxRows());
  }
  const range = sheet.getRange(start, 1, rows.length, TOTAL_COLS);
  range.setNumberFormat("@");
  range.setValues(rows);
}

function handleSaveStudent(data) {
  const sheet = getDataSheet();
  ensureColumns(sheet);
  if (!str(data.name).trim()) {
    return { status: "error", message: "শিক্ষার্থীর নাম দিতে হবে।" };
  }

  const idMap = getIdMap(sheet);
  let studentId = str(data.studentId).trim();
  let keep = {};
  let rowNum = 0;

  if (studentId) {
    rowNum = idMap[studentId];
    if (!rowNum) {
      return { status: "error", message: "এই ID-র শিক্ষার্থী পাওয়া যায়নি। পেজ রিফ্রেশ করুন।" };
    }
    const ex = sheet.getRange(rowNum, C.KEY, 1, 6).getDisplayValues()[0];
    keep = {
      key: ex[0],
      token: ex[1],
      status: ex[2] || "Active",
      trashedAt: ex[3],
      portal: ex[4]
    };
  } else {
    studentId = nextStudentId(idMap);
  }

  const row = buildStudentRow(data, studentId, keep);
  if (rowNum) writeRowAt(sheet, rowNum, row);
  else appendRows(sheet, [row]);

  return { status: "success", id: studentId };
}

function handleSetAccess(data) {
  const sheet = getDataSheet();
  ensureColumns(sheet);
  const rowNum = getIdMap(sheet)[str(data.studentId).trim()];
  if (!rowNum) return { status: "error", message: "শিক্ষার্থী পাওয়া যায়নি।" };

  const key = str(data.shareKey).trim();
  const token = str(data.portalToken).trim();
  let changed = false;

  if (key && token) {
    const range = sheet.getRange(rowNum, C.KEY, 1, 2);
    range.setNumberFormat("@");
    range.setValues([[key, token]]);
    changed = true;
  }

  const currentPortal = parsePortalSettings(sheet.getRange(rowNum, C.PORTAL).getDisplayValue());
  let portalChanged = false;
  if (typeof data.showPasswords === "boolean") {
    currentPortal.showPasswords = data.showPasswords;
    portalChanged = true;
  }
  if (typeof data.fileLinkEnabled === "boolean") {
    currentPortal.fileLinkEnabled = data.fileLinkEnabled;
    portalChanged = true;
  }
  if (typeof data.filePasswordRequired === "boolean") {
    currentPortal.filePasswordRequired = data.filePasswordRequired;
    portalChanged = true;
  }
  if (data.regenerateFileToken === true) {
    currentPortal.fileToken = generateToken();
    currentPortal.fileTokenUpdatedAt = new Date().toISOString();
    portalChanged = true;
  } else if (data.fileToken !== undefined && str(data.fileToken).trim()) {
    const newTok = str(data.fileToken).trim();
    if (newTok !== currentPortal.fileToken) {
      currentPortal.fileToken = newTok;
      currentPortal.fileTokenUpdatedAt = new Date().toISOString();
    }
    portalChanged = true;
  }
  if (data.fileKey !== undefined && str(data.fileKey).trim()) {
    currentPortal.fileKey = str(data.fileKey).trim();
    portalChanged = true;
  }
  if (typeof data.autoRotateFileLink === "boolean") {
    const nextRotate = currentPortal.filePasswordRequired ? false : data.autoRotateFileLink;
    if (nextRotate && (!currentPortal.autoRotateFileLink || !currentPortal.fileTokenUpdatedAt)) {
      currentPortal.fileTokenUpdatedAt = new Date().toISOString();
    }
    currentPortal.autoRotateFileLink = nextRotate;
    portalChanged = true;
  }
  if (data.fileRotateMinutes !== undefined) {
    const mins = parseInt(data.fileRotateMinutes, 10);
    if (!isNaN(mins) && mins >= 1 && mins <= 10080) {
      if (mins !== currentPortal.fileRotateMinutes) {
        currentPortal.fileTokenUpdatedAt = new Date().toISOString();
      }
      currentPortal.fileRotateMinutes = mins;
      portalChanged = true;
    }
  }
  if (data.resetRotateTimer === true) {
    currentPortal.fileTokenUpdatedAt = new Date().toISOString();
    portalChanged = true;
  }

  if (portalChanged) {
    const cell = sheet.getRange(rowNum, C.PORTAL);
    cell.setNumberFormat("@");
    cell.setValue(JSON.stringify(currentPortal));
    changed = true;
  }
  if (!changed) return { status: "error", message: "কিছু পরিবর্তন করার নেই।" };
  return { status: "success", portalSettings: currentPortal };
}

function handleTrash(ids) {
  const sheet = getDataSheet();
  ensureColumns(sheet);
  const idMap = getIdMap(sheet);
  const stamp = nowStr();
  let count = 0;
  ids.forEach(id => {
    const rowNum = idMap[str(id).trim()];
    if (!rowNum) return;
    const range = sheet.getRange(rowNum, C.STATUS, 1, 2);
    range.setNumberFormat("@");
    range.setValues([["Trashed", stamp]]);
    count++;
  });
  return { status: "success", count: count };
}

function handleRestore(ids) {
  const sheet = getDataSheet();
  const idMap = getIdMap(sheet);
  let count = 0;
  ids.forEach(id => {
    const rowNum = idMap[str(id).trim()];
    if (!rowNum) return;
    const range = sheet.getRange(rowNum, C.STATUS, 1, 2);
    range.setNumberFormat("@");
    range.setValues([["Active", ""]]);
    count++;
  });
  return { status: "success", count: count };
}

function deleteRows(sheet, rowNums) {
  const sorted = rowNums.slice().sort((a, b) => b - a);
  sorted.forEach(r => {
    if (r > 1) sheet.deleteRow(r);
  });
  return sorted.length;
}

function handlePurge(ids) {
  const sheet = getDataSheet();
  const idMap = getIdMap(sheet);
  const rows = [];
  ids.forEach(id => {
    const r = idMap[str(id).trim()];
    if (r) rows.push(r);
  });
  return { status: "success", count: deleteRows(sheet, rows) };
}

function handleEmptyTrash() {
  const sheet = getDataSheet();
  const last = sheet.getLastRow();
  if (last < 2) return { status: "success", count: 0 };
  const statuses = sheet.getRange(2, C.STATUS, last - 1, 1).getDisplayValues();
  const rows = [];
  statuses.forEach((s, i) => {
    if (str(s[0]).trim() === "Trashed") rows.push(i + 2);
  });
  return { status: "success", count: deleteRows(sheet, rows) };
}

function purgeOldTrash() {
  const sheet = getDataSheet();
  const last = sheet.getLastRow();
  if (last < 2) return 0;
  const vals = sheet.getRange(2, C.STATUS, last - 1, 2).getDisplayValues();
  const limit = Date.now() - TRASH_KEEP_DAYS * 24 * 60 * 60 * 1000;
  const rows = [];
  vals.forEach((v, i) => {
    if (str(v[0]).trim() !== "Trashed") return;
    const t = new Date(str(v[1]).replace(" ", "T") + "+06:00").getTime();
    if (!isNaN(t) && t < limit) rows.push(i + 2);
  });
  const n = deleteRows(sheet, rows);
  invalidateCache();
  return n;
}

function handleBulkAccess(data) {
  const sheet = getDataSheet();
  ensureColumns(sheet);
  const idMap = getIdMap(sheet);
  const force = data.force === true;
  const out = [];

  (data.ids || []).forEach(id => {
    const rowNum = idMap[str(id).trim()];
    if (!rowNum) return;
    const row = readRow(sheet, rowNum);
    if (isTrashed(row)) return;

    let key = str(row[C.KEY - 1]).trim();
    let token = str(row[C.TOKEN - 1]).trim();
    if (force || !key || !token) {
      key = generateKey();
      token = generateToken();
      const range = sheet.getRange(rowNum, C.KEY, 1, 2);
      range.setNumberFormat("@");
      range.setValues([[key, token]]);
    }
    out.push({
      studentId: row[0],
      name: row[1],
      mobile: row[8],
      key: key,
      token: token
    });
  });
  return { status: "success", items: out };
}

function handleImport(data) {
  const sheet = getDataSheet();
  ensureColumns(sheet);
  const idMap = getIdMap(sheet);
  const list = Array.isArray(data.students) ? data.students : [];
  const rows = [];
  let skipped = 0;
  let nextNum = Number(nextStudentId(idMap));

  list.forEach(s => {
    if (!str(s.name).trim()) {
      skipped++;
      return;
    }
    const id = String(nextNum++).padStart(2, "0");
    rows.push(buildStudentRow({
      name: s.name,
      father: s.father,
      mother: s.mother,
      dob: s.dob,
      hscRoll: s.hscRoll,
      sscRoll: s.sscRoll,
      regNo: s.regNo,
      mobile: s.mobile,
      bkash: s.bkash,
      richUniData: {},
      extraUnis: []
    }, id, {}));
  });

  appendRows(sheet, rows);
  return { status: "success", imported: rows.length, skipped: skipped };
}

function handleRestoreBackup(data) {
  const sheet = getDataSheet();
  ensureColumns(sheet);
  const idMap = getIdMap(sheet);
  const overwrite = data.mode === "overwrite";
  const rows = Array.isArray(data.rows) ? data.rows : [];
  const toAppend = [];
  let added = 0, updated = 0, skipped = 0;
  let nextNum = Number(nextStudentId(idMap));

  rows.forEach(raw => {
    if (!Array.isArray(raw)) {
      skipped++;
      return;
    }
    const row = normalizeRow(raw);
    if (!row[1]) {
      skipped++;
      return;
    }
    if (!row[C.STATUS - 1]) row[C.STATUS - 1] = "Active";
    let id = row[0].trim();

    if (id && idMap[id]) {
      if (idMap[id] < 0) {
        skipped++;
        return;
      }
      if (overwrite) {
        writeRowAt(sheet, idMap[id], row);
        updated++;
      } else {
        skipped++;
      }
      return;
    }
    if (!id) {
      id = String(nextNum++).padStart(2, "0");
      row[0] = id;
    } else {
      nextNum = Math.max(nextNum, Number(id) + 1 || nextNum);
    }
    idMap[id] = -1;
    toAppend.push(row);
    added++;
  });

  appendRows(sheet, toAppend);
  return { status: "success", added: added, updated: updated, skipped: skipped };
}

// ======================== 9. GOOGLE DRIVE HELPERS ========================
function getOrCreateFolder(name) {
  const folders = DriveApp.getFoldersByName(name);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(name);
}

function getOrCreateSubFolder(parent, name) {
  const folders = parent.getFoldersByName(name);
  return folders.hasNext() ? folders.next() : parent.createFolder(name);
}
